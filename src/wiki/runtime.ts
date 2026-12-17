/**
 * W2a (ADR 0105): the wiki's place in the running bridge. The wiki itself is opened after the app is made
 * (src/server.ts), so the runtime holds a late-bound reference: the `wiki_` read tools and the shadow sync ask it on
 * each call, and answer "not open" until it is attached.
 *
 * The shadow sync (WIKI_SHADOW_SYNC, only with WIKI_ENABLED) reads the bridge's database through its own read-only
 * handle (opened on first use, closed with the runtime), never the runtime's writable one; for an in-memory bridge
 * database (tests only) there is no file to open read-only, and the runtime's handle is read through the same reader,
 * which only selects.
 */
import type { SnapshotSource } from '../audits/reader.js';
import type { Db } from '../db/open.js';
import { ShadowSync, type ShadowSyncOptions } from './import/sync.js';
import { BridgeReader, openBridgeReadOnly } from './import/source.js';
import type { WikiService } from './service.js';
import { markPrimary, shadowRefusal, type WikiMode } from './mode.js';
import { NOT_WITHDRAWN, WikiError } from './store.js';
import { startupPasses } from './startup.js';
import { Thumbnails } from './images/thumbs.js';
import { ArtImports, DEFAULT_ART_LIMITS, type ArtImportLimits } from './images/art-import.js';
import { MapTiler, type TilingProgress } from './maps/tiles.js';
import { runMapFindingsPass } from './maps/findings.js';
import { MAP_IMPORT, runMapImport } from './maps/lk-import.js';
import { onWikiChange } from './events.js';
import { dirname, join } from 'node:path';

export interface WikiRuntimeOptions {
  readonly shadowSync: boolean;
  /** The bridge database's file, or ':memory:'. */
  readonly bridgeDbPath: string;
  /** The runtime's own handle: read (never written) only when the bridge database is in memory. */
  readonly bridgeDb: Db;
  readonly source: (projectId: string) => SnapshotSource;
  /** A project's name (the wiki's slug), or null when the bridge does not know it. */
  readonly projectName: (projectId: string) => string | null;
  readonly log?: { info(o: object, m: string): void; warn(o: object, m: string): void };
  /** W2b: the shadow sync's image pass (ShadowSyncOptions.images). */
  readonly images?: ShadowSyncOptions['images'];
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
  /** W3b (ADR 0114): WIKI_MODE (default shadow). */
  readonly mode?: WikiMode;
  readonly now?: () => number;
}

export interface WikiRuntime {
  /** The open wiki, or null (not enabled, or not attached yet). */
  wiki(): WikiService | null;
  attach(svc: WikiService | null): void;
  readonly sync: ShadowSync | null;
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
  /** W5c.1: resolves when the once-only map import (started at attach) has finished. */
  mapsImported(): Promise<void>;
  readonly assetHosts: readonly string[] | null;
  /** W3b (ADR 0114): who holds the canon (WIKI_MODE, read at start). */
  readonly mode: WikiMode;
  close(): Promise<void>;
}

export function createWikiRuntime(o: WikiRuntimeOptions): WikiRuntime {
  let current: WikiService | null = null;
  let readOnly: Db | null = null;
  let reader: BridgeReader | null = null;
  const bridge = () => {
    if (!reader) {
      if (o.bridgeDbPath === ':memory:') reader = new BridgeReader(o.bridgeDb);
      else {
        readOnly = openBridgeReadOnly(o.bridgeDbPath);
        reader = new BridgeReader(readOnly);
      }
    }
    return reader;
  };
  const sync = o.shadowSync
    ? new ShadowSync({
        wiki: () => current,
        bridge,
        source: o.source,
        slugOf: o.projectName,
        ...(o.log ? { log: o.log } : {}),
        ...(o.images ? { images: o.images } : {}),
      })
    : null;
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
  let mapImport: Promise<void> = Promise.resolve();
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
    attach: (svc) => {
      unlisten?.();
      unlisten = null;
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
      // W4d.1 (ADR 0128): the upgrades not yet run (once each), and the checks run at every start.
      // W5a (ADR 0133): the bridge's database for an upgrade carrying LegendKeeper-era records over (none if it cannot
      // be opened: that upgrade waits for a start that can).
      let lk: { db: Db; slugOf: (id: string) => string | null } | undefined;
      try {
        lk = { db: bridge().db, slugOf: o.projectName };
      } catch (e) {
        o.log?.warn(
          { err: e instanceof Error ? e.message : String(e) },
          'wiki: the bridge database is not readable',
        );
      }
      startupPasses(svc, o.log, {
        ...(lk ? { bridge: lk } : {}),
        ...(o.retiredTrialPath ? { trialPath: o.retiredTrialPath } : {}),
      });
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
              openQuestions: n(
                `SELECT COUNT(*) AS n FROM questions q WHERE state = 'open' AND became_point IS NULL AND ${NOT_WITHDRAWN}`,
              ),
            },
            'wiki: unresolved points and questions (the import’s unresolved material became points)',
          );
      } catch (e) {
        o.log?.warn({ err: e instanceof Error ? e.message : String(e) }, 'wiki: counting points failed');
      }
      // W5c.1 (ADR 0142): the once-only map import, from the kept full snapshot (reading it is async: in the
      // background, each map one revision); then the tiles of every map's images, and again whenever the wiki changes.
      mapImport = runMapImport(svc, o.source, o.log)
        .then(() => {
          // W5c.2 (ADR 0143): the once-only map findings pass, once the import is recorded.
          const r = runMapFindingsPass(svc, MAP_IMPORT);
          if (r) o.log?.info({ ...r }, 'wiki: map findings raised (W5c.2)');
        })
        .catch((e: unknown) => {
          o.log?.warn(
            { err: e instanceof Error ? e.message : String(e) },
            'wiki: the map import failed (it runs again at the next start)',
          );
        })
        .finally(() => syncTiles('start'));
      o.track?.('wiki map import', mapImport);
      unlisten = onWikiChange((c) => {
        if (current && c.wiki && (c.change === 'applied' || c.change === 'reverted')) syncTiles('change');
      });
    },
    sync,
    imageDir: o.imageDir ?? null,
    imageServing: o.imageServing ?? 'bridge',
    thumbs,
    imageConcurrency,
    art,
    tiles,
    mapsImported: () => mapImport,
    assetHosts: o.assetHosts ?? null,
    mode: o.mode ?? 'shadow',
    close: async () => {
      unlisten?.();
      await mapImport;
      tiles?.stop();
      await tiles?.idle();
      sync?.stop();
      await sync?.idle();
      readOnly?.close();
      readOnly = null;
      reader = null;
    },
  };
}
