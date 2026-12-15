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
import { TrialWiki } from './trial.js';
import { backToShadow, markPrimary, type WikiMode } from './mode.js';
import { startupPasses } from './startup.js';
import { Thumbnails } from './images/thumbs.js';
import { ArtImports, DEFAULT_ART_LIMITS, type ArtImportLimits } from './images/art-import.js';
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
  /** W3a (ADR 0113): the trial wiki's file (WIKI_TRIAL_DB_PATH). */
  readonly trialDbPath?: string;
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
  readonly assetHosts: readonly string[] | null;
  /** W3a (ADR 0113): the trial wiki (a copy agents may write to while the live wiki is a shadow), or null. */
  readonly trial: TrialWiki | null;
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
  const trial =
    o.trialDbPath !== undefined && o.trialDbPath !== ':memory:'
      ? new TrialWiki(o.trialDbPath, o.bridgeDbPath !== ':memory:' ? { bridgeDbPath: o.bridgeDbPath } : {})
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
  return {
    wiki: () => current,
    attach: (svc) => {
      current = svc;
      if (!svc) return;
      // W3b (ADR 0114): the first start in primary is recorded; a start in shadow after primary says what it found.
      if ((o.mode ?? 'shadow') === 'primary') markPrimary(svc.db, (o.now ?? Date.now)());
      else {
        const back = backToShadow(svc.db);
        if (back.cleared.length)
          o.log?.info({ wikis: back.cleared }, 'wiki back in shadow mode: no revision since it was primary');
        if (back.needRestore.length)
          o.log?.warn(
            { wikis: back.needRestore },
            'wiki started in shadow mode after primary revisions: restore the wiki backup from before the switch-over (npm run wiki:switchover says so)',
          );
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
      startupPasses(svc, o.log, lk ? { bridge: lk } : {});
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
                "SELECT COUNT(*) AS n FROM questions WHERE state = 'open' AND became_point IS NULL",
              ),
            },
            'wiki: unresolved points and questions (the import’s unresolved material became points)',
          );
      } catch (e) {
        o.log?.warn({ err: e instanceof Error ? e.message : String(e) }, 'wiki: counting points failed');
      }
    },
    sync,
    imageDir: o.imageDir ?? null,
    imageServing: o.imageServing ?? 'bridge',
    thumbs,
    imageConcurrency,
    art,
    assetHosts: o.assetHosts ?? null,
    trial,
    mode: o.mode ?? 'shadow',
    close: async () => {
      sync?.stop();
      await sync?.idle();
      trial?.close();
      readOnly?.close();
      readOnly = null;
      reader = null;
    },
  };
}
