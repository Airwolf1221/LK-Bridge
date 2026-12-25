/**
 * W2a (ADR 0105): the wiki's place in the running bridge. The wiki itself is opened after the app is made
 * (src/server.ts), so the runtime holds a late-bound reference: the `wiki_` tools ask it on each call, and answer "not
 * open" until it is attached.
 *
 * W7a.3 (ADR 0145): the shadow sync (which kept the wiki in step with LegendKeeper's snapshots) and the once-only map
 * import have gone with the importer; the wiki is primary, and there is nothing to shadow or import.
 */
import { OPEN_QUESTION } from './question-state.js';
import type { WikiService } from './service.js';
import { markPrimary, shadowRefusal, type WikiMode } from './mode.js';
import { WikiError } from './store.js';
import { startupPasses } from './startup.js';
import { NAMES_LINKS_REPAIRED, namesLinksLogLine, runNamesLinksRepaired } from './names-links-repaired.js';
import { EVENT_TITLES_UNDATED, eventTitlesLogLine, runEventTitlesUndated } from './event-titles-undated.js';
import {
  ENRICHMENT_HANDOUT_EDITS,
  handoutEditsDone,
  handoutEditsLogLine,
  runHandoutEditsMarked,
} from './enrichment-handout-edits.js';
import { Thumbnails } from './images/thumbs.js';
import { ArtImports, DEFAULT_ART_LIMITS, type ArtImportLimits } from './images/art-import.js';
import { MapTiler, type TilingProgress } from './maps/tiles.js';
import { ImageBin, reconcileDeleted } from './images/bin.js';
import { MAP_IMPORT, runMapFindingsPass } from './maps/findings.js';
import { dueIndex } from './enrichment-due.js';
import { onWikiChange } from './events.js';
import type { WikiScope } from './scope-types.js';
import type { CanonSettings } from './checks/canon.js';

/**
 * Performance review, finding 7: whether a change's scope could alter the images a live map uses
 * (a map, an image, or a map's features). A change with no scope recorded - or one too large to
 * itemise in the keys that matter - syncs the tiles as every change used to; a change whose scope
 * touches none of them cannot change the tile set, and the sync (a scan of every map's painted
 * state and of the tiles on disk) is skipped.
 */
export const tilesMayConcern = (scope: WikiScope | undefined): boolean =>
  !scope || scope.maps !== undefined || scope.images !== undefined || scope.features !== undefined;
import { dirname, join } from 'node:path';

export interface WikiRuntimeOptions {
  readonly log?: { info(o: object, m: string): void; warn(o: object, m: string): void };
  /** W2b: the image directory (WIKI_IMAGE_DIR), for the completeness report and serving. */
  readonly imageDir?: string;
  /** W2b: who sends an image's bytes (WIKI_IMAGE_SERVING): the bridge itself, or Caddy after the bridge grants it. */
  readonly imageServing?: 'bridge' | 'caddy';
  /** W5a.2 (ADR 0134): image work at once (WIKI_IMAGE_CONCURRENCY), read each time: thumbnails and art imports. */
  readonly imageConcurrency?: () => number;
  /** W5a.2 (ADR 0134): the art import's limits (UPLOAD_MAX_BYTES, IMAGE_ARCHIVE_*, IMAGE_MAX_*), read at each batch. */
  readonly artLimits?: () => ArtImportLimits;
  /** W5a.2: keeps a running art import for a clean shutdown (the runtime's background runner). */
  readonly track?: (label: string, p: Promise<unknown>) => void;
  /** W2b: LegendKeeper's asset hosts (LK_ASSET_HOSTS), for the completeness report's address scan. */
  readonly assetHosts?: readonly string[];
  /**
   * W4f (ADR 0135): where W3a's trial wiki lived (wiki-trial.db beside the wiki's file, or the retired
   * WIKI_TRIAL_DB_PATH while the env file still names it), for the once-only pass that deletes it.
   */
  readonly retiredTrialPath?: string;
  /** W7a.4 (ADR 0145): LEGACY_ERA_MAP and the clean-up patterns, read each time the canon checks run. */
  readonly canon?: CanonSettings;
  /** Performance review, finding 8: WIKI_RENDER_CACHE_CHARS, read each time the render cache trims itself. */
  readonly renderCacheChars?: () => number;
  /** FB-140 (ADR 0162): WIKI_IMAGE_BIN_DAYS, read each time an image is put in the bin. */
  readonly imageBinDays?: () => number;
  /**
   * FB-140 part 2 (ADR 0162 amendment 1): told the fingerprints of images the bin's job deleted for good, so the off-site
   * copy removes them from Drive (the bridge leaves its runner a request).
   */
  readonly onImagesDeleted?: (shas: readonly string[]) => Promise<unknown> | void;
  /** W3b (ADR 0114): WIKI_MODE (default shadow). */
  readonly mode?: WikiMode;
  readonly now?: () => number;
}

export interface WikiRuntime {
  /** The open wiki, or null (not enabled, or not attached yet). */
  wiki(): WikiService | null;
  attach(svc: WikiService | null): void;
  /** W2b: the image directory (WIKI_IMAGE_DIR), or null. */
  readonly imageDir: string | null;
  readonly imageServing: 'bridge' | 'caddy';
  /** W5a.2 (ADR 0134): the thumbnail maker, when there is an image directory. */
  readonly thumbs: Thumbnails | null;
  /** W5a.2: image work at once (WIKI_IMAGE_CONCURRENCY). */
  readonly imageConcurrency: () => number;
  /** W5a.2 (ADR 0134): the gallery's art import, when there is an image directory. */
  readonly art: ArtImports | null;
  /** W5c.1 (ADR 0142): the maps' tile cutter, when there is an image directory. */
  readonly tiles: MapTiler | null;
  /** FB-140 (ADR 0162): the bin's job, which deletes images for good when they are due, when there is an image directory. */
  readonly bin: ImageBin | null;
  /** FB-140: the server is listening: the bin's job runs once now, then hourly. */
  listening(): void;
  readonly assetHosts: readonly string[] | null;
  /** W3b (ADR 0114): who holds the canon (WIKI_MODE, read at start). */
  readonly mode: WikiMode;
  /** W7a.4 (ADR 0145): the canon checks' settings, as given (null: the built-in defaults). */
  readonly canon: CanonSettings | null;
  close(): Promise<void>;
}

export function createWikiRuntime(o: WikiRuntimeOptions): WikiRuntime {
  let current: WikiService | null = null;
  const imageConcurrency = o.imageConcurrency ?? (() => 2);
  const thumbs = o.imageDir ? new Thumbnails({ dir: o.imageDir, concurrency: imageConcurrency }) : null;
  // Received files wait beside the image directory, never inside it (the off-site sync copies that).
  const art = o.imageDir
    ? new ArtImports({
        uploadDir: join(dirname(o.imageDir), 'wiki-art-uploads'),
        imageDir: o.imageDir,
        concurrency: imageConcurrency,
        limits: o.artLimits ?? (() => DEFAULT_ART_LIMITS),
        thumbs,
        ...(o.track ? { track: o.track } : {}),
        ...(o.now ? { now: o.now } : {}),
      })
    : null;
  // W5c.1 (ADR 0142): tiles cut in the background, for every image a live map uses; old ones taken away.
  const tiles = o.imageDir
    ? new MapTiler({
        dir: o.imageDir,
        db: () => current?.db ?? null,
        ...(o.now ? { now: o.now } : {}),
        ...(o.log ? { log: o.log } : {}),
      })
    : null;
  // FB-140 (ADR 0162): images deleted for good when their wait in the bin is over (once after the server is listening,
  // then hourly). The art import's received files are its staged originals.
  const bin = o.imageDir
    ? new ImageBin({
        dir: o.imageDir,
        stagingDir: join(dirname(o.imageDir), 'wiki-art-uploads'),
        wiki: () => current,
        ...(o.log ? { log: o.log } : {}),
        ...(o.onImagesDeleted ? { onDeleted: o.onImagesDeleted } : {}),
      })
    : null;
  let unlisten: (() => void) | null = null;
  const syncTiles = (why: string) => {
    if (!tiles) return;
    try {
      const r = tiles.sync();
      if (r.queued || r.collected) {
        o.log?.info({ why, ...r }, 'wiki maps: tiles queued and old ones taken away');
        const t0 = Date.now();
        const p = tiles.idle().then(() => {
          const pr: TilingProgress = tiles.progress();
          o.log?.info({ why, ...pr, wallMs: Date.now() - t0 }, 'wiki maps: tiling finished');
        });
        o.track?.('wiki map tiles', p);
      }
    } catch (e) {
      o.log?.warn({ err: e instanceof Error ? e.message : String(e) }, 'wiki maps: queuing tiles failed');
    }
  };
  return {
    wiki: () => current,
    canon: o.canon ?? null,
    attach: (svc) => {
      unlisten?.();
      unlisten = null;
      // PERF-2: the enrichment queue's kept reader holds the old file open; end it before another takes its place.
      if (current && current !== svc) void dueIndex(current).close();
      current = svc;
      if (!svc) return;
      // W3b (ADR 0114): the first start in primary is recorded. W4f (ADR 0135): a start in shadow after primary is
      // refused (the way back to shadow is retired); the server stops, saying why.
      if ((o.mode ?? 'shadow') === 'primary') markPrimary(svc.db, (o.now ?? Date.now)());
      else {
        const refused = shadowRefusal(svc.db);
        if (refused) {
          current = null;
          throw new WikiError('SHADOW_AFTER_PRIMARY', refused);
        }
      }
      // W7a.4 (ADR 0145): the canon checks read the owner's settings (before the passes, which run them too).
      if (o.canon) svc.store.canon = o.canon;
      // Performance review, finding 8: the render cache reads its bound from the store.
      if (o.renderCacheChars) svc.store.renderCacheChars = o.renderCacheChars;
      // FB-140 (ADR 0162): the bin's wait reads its setting.
      if (o.imageBinDays) svc.store.imageBinDays = o.imageBinDays;
      // W4d.1 (ADR 0128): the upgrades not yet run (once each), and the checks run at every start.
      startupPasses(svc, o.log, o.retiredTrialPath ? { trialPath: o.retiredTrialPath } : {});
      // FB-137, FB-139 (issue #263): the once-only links repair, read in steps that give the loop a turn, then written
      // as one revision; it stops, keeping nothing, if this wiki is detached meanwhile.
      void runNamesLinksRepaired(svc, () => current === svc)
        .then((c) => {
          if (c)
            o.log?.info(
              {
                upgrade: NAMES_LINKS_REPAIRED,
                a: c.a,
                b: c.b,
                c: c.c,
                blocks: c.blocks,
                changedSince: c.changedSince,
                revisions: c.revisions,
                readMs: c.readMs,
                writeMs: c.writeMs,
              },
              namesLinksLogLine(c),
            );
        })
        .catch((e: unknown) =>
          o.log?.warn(
            { err: e instanceof Error ? e.message : String(e) },
            `wiki: the ${NAMES_LINKS_REPAIRED} pass failed (nothing of it was kept)`,
          ),
        );
      // FB-144 (issue #270): the once-only event titles pass, read in steps, then written as one revision; it stops,
      // keeping nothing, if this wiki is detached meanwhile.
      void runEventTitlesUndated(svc, () => current === svc)
        .then((c) => {
          if (c)
            o.log?.info(
              {
                upgrade: EVENT_TITLES_UNDATED,
                examined: c.examined,
                titlesUndated: c.titlesUndated,
                formerTitlesAliased: c.formerTitlesAliased,
                repeatsRetracted: c.repeatsRetracted,
                left: c.left,
                changedSince: c.changedSince,
                revisions: c.revisions,
                readMs: c.readMs,
                writeMs: c.writeMs,
              },
              eventTitlesLogLine(c),
            );
        })
        .catch((e: unknown) =>
          o.log?.warn(
            { err: e instanceof Error ? e.message : String(e) },
            `wiki: the ${EVENT_TITLES_UNDATED} pass failed (nothing of it was kept)`,
          ),
        );
      // W4c.6 (ADR 0127): what migration 0017 carried forward, said once at start (the ADR's live counts).
      try {
        const n = (sql: string) => svc.db.prepare<[], { n: number }>(sql).get()!.n;
        const became = n('SELECT COUNT(*) AS n FROM questions WHERE became_point IS NOT NULL');
        if (became)
          o.log?.info(
            {
              becamePoints: became,
              openPoints: n("SELECT COUNT(*) AS n FROM points WHERE state = 'open'"),
              settledPoints: n("SELECT COUNT(*) AS n FROM points WHERE state = 'settled'"),
              openQuestions: n(`SELECT COUNT(*) AS n FROM questions q WHERE ${OPEN_QUESTION}`),
            },
            'wiki: unresolved points and questions (the import’s unresolved material became points)',
          );
      } catch (e) {
        o.log?.warn({ err: e instanceof Error ? e.message : String(e) }, 'wiki: counting points failed');
      }
      // W5c.2 (ADR 0143): the once-only map findings pass, where W5c.1's map import is recorded (W7a.3, ADR 0145: the
      // import itself has gone; it ran on the owner's wiki). Then the tiles of every map's images, and again whenever
      // the wiki changes.
      try {
        const r = runMapFindingsPass(svc, MAP_IMPORT);
        if (r) o.log?.info({ ...r }, 'wiki: map findings raised (W5c.2)');
      } catch (e) {
        o.log?.warn(
          { err: e instanceof Error ? e.message : String(e) },
          'wiki: the map findings pass failed',
        );
      }
      // FB-140 (ADR 0162): an image deleted for good that a restored older database still holds is deleted again (the
      // job does it once the server is listening); every image deleted for good is on the list kept beside the images.
      if (o.imageDir)
        try {
          const r = reconcileDeleted(svc, o.imageDir);
          if (r.again || r.listed || r.unlisted)
            o.log?.info({ ...r }, 'wiki images: images deleted for good, put right after a restore');
        } catch (e) {
          o.log?.warn(
            { err: e instanceof Error ? e.message : String(e) },
            'wiki images: checking the images deleted for good failed',
          );
        }
      const index = dueIndex(svc);
      const failed = (err: unknown) => o.log?.warn({ err }, 'wiki: enrichment update failed');
      // TOOL-5b (issue #401): the once-only pass marking agents' uncited edits to the pages they held as enrichment,
      // read in steps that give the loop a turn; the due state is rebuilt after it (at once when it has run already).
      if (handoutEditsDone(svc)) void index.rebuild(o.log).catch(failed);
      else
        void runHandoutEditsMarked(svc, () => current === svc)
          .then(
            (c) => {
              if (c) o.log?.info({ upgrade: ENRICHMENT_HANDOUT_EDITS, ...c }, handoutEditsLogLine(c));
            },
            (e: unknown) =>
              o.log?.warn(
                { err: e instanceof Error ? e.message : String(e) },
                `wiki: the ${ENRICHMENT_HANDOUT_EDITS} pass failed (nothing of it was kept)`,
              ),
          )
          .then(() => (current === svc ? index.rebuild(o.log) : undefined))
          .catch(failed);
      syncTiles('start');
      unlisten = onWikiChange((c) => {
        if (
          c.change === 'applied' ||
          c.change === 'reverted' ||
          c.change === 'enrichment' ||
          (c.sweep && c.change === 'finding')
        )
          void index.drain().catch(failed);
        if (
          current &&
          c.wiki &&
          (c.change === 'applied' || c.change === 'reverted') &&
          tilesMayConcern(c.scope)
        )
          syncTiles('change');
      });
    },
    imageDir: o.imageDir ?? null,
    imageServing: o.imageServing ?? 'bridge',
    thumbs,
    imageConcurrency,
    art,
    tiles,
    bin,
    listening: () => bin?.start(),
    assetHosts: o.assetHosts ?? null,
    mode: o.mode ?? 'shadow',
    close: async () => {
      unlisten?.();
      // PERF-2: the enrichment queue's kept reader, ended at shutdown.
      if (current) await dueIndex(current).close();
      tiles?.stop();
      await tiles?.idle();
      await bin?.stop();
    },
  };
}
