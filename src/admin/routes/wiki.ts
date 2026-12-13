/**
 * W2a (ADR 0105): the wiki's shadow period, as JSON for the owner (no dashboard page yet), behind the owner session
 * like every admin route. The GET routes are read-only: they write neither the wiki nor the bridge, and make no
 * LegendKeeper request.
 *
 * - `GET /wiki/shadow?project=`: the shadow comparison report: the newest snapshots against the wiki, page by page
 *   (matching exactly, or differing with the first difference), and the last import's mentions, facts, unclassified
 *   pages and what was not imported.
 * - `POST /wiki/images/fetch?project=` (W2b.1, ADR 0109): the one route here that writes: the running bridge imports
 *   the wiki again and fetches every image no snapshot holds through the governor (queued behind the sync).
 * - `GET /wiki/status?project=` (OPS1, ADR 0111): the shadow sync in plain words for the Wiki page: on or off, its last
 *   run and snapshot, what is waiting, the catch-up in progress with its progress, the last catch-up's result and the
 *   quick completeness summary. Never a bare 409 or 503: when something is off, `blocked` says what and what to do.
 * - `GET /wiki/sync`: the shadow sync's latest runs (re-imports after change snapshots, drift checks after full ones).
 * - `GET /wiki/images?project=&quick=1`: W2b (ADR 0108), the image completeness report: whether every LegendKeeper image
 *   is held, every image block is filled, every file is present and whole (re-hashed, unless `quick`), and no
 *   LegendKeeper image address is left. `clean` says plainly whether it is; the switch-over (W3) waits for it.
 */
import { sourceOf } from '../../audits/reader.js';
import { shadowCompare } from '../../wiki/import/shadow.js';
import { reportJson } from '../../wiki/import/report.js';
import { completenessReport } from '../../wiki/images/completeness.js';
import { wikiStatus } from '../../wiki/import/status.js';
import { AdminHttpError } from '../http.js';
import type { Register } from './util.js';

export const registerWiki: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;
  const wiki = () => {
    const svc = rt.wiki?.wiki();
    if (!svc)
      throw new AdminHttpError(
        503,
        'WIKI_UNAVAILABLE',
        'The wiki is not open in this bridge (WIKI_ENABLED is off).',
      );
    return svc;
  };

  api.get('/wiki/shadow', async (req) => {
    const svc = wiki();
    const p = ctx.project((req.query as { project?: string }).project);
    try {
      svc.wiki(p.name);
    } catch {
      throw new AdminHttpError(
        404,
        'WIKI_NOT_IMPORTED',
        `There is no wiki for ${p.name} yet: import it first.`,
      );
    }
    if (!rt.snapshots)
      throw new AdminHttpError(
        503,
        'SNAPSHOTS_UNAVAILABLE',
        'The snapshot store is not running in this bridge.',
      );
    return shadowCompare(svc, sourceOf(rt.snapshots), p.id, p.name);
  });

  api.get('/wiki/images', (req) => {
    const svc = wiki();
    const q = req.query as { project?: string; quick?: string };
    const p = ctx.project(q.project);
    try {
      svc.wiki(p.name);
    } catch {
      throw new AdminHttpError(
        404,
        'WIKI_NOT_IMPORTED',
        `There is no wiki for ${p.name} yet: import it first.`,
      );
    }
    const dir = rt.wiki?.imageDir;
    if (!dir)
      throw new AdminHttpError(
        503,
        'WIKI_IMAGES_UNAVAILABLE',
        'The wiki’s image directory is not set in this bridge.',
      );
    const hosts = rt.wiki?.assetHosts;
    return completenessReport(svc.db, p.name, dir, {
      ...(hosts?.length ? { hosts } : {}),
      verifyBytes: q.quick !== '1' && q.quick !== 'true',
    });
  });

  // W2b.1 (ADR 0109): the owner's trigger for images no snapshot holds (added after the last full snapshot): the running
  // bridge imports the wiki again and fetches every missing image through the governor. Its run appears in
  // `GET /wiki/sync`; the completeness report then says whether anything is still missing.
  api.post('/wiki/images/fetch', (req, reply) => {
    wiki();
    const p = ctx.project((req.query as { project?: string }).project);
    const sync = rt.wiki?.sync;
    if (!sync)
      throw new AdminHttpError(
        503,
        'WIKI_SYNC_OFF',
        'The shadow sync is off in this bridge (WIKI_SHADOW_SYNC): it is what fetches images through the governor.',
      );
    const answer = sync.catchUp(p.id);
    if (answer === 'not_imported')
      throw new AdminHttpError(
        409,
        'WIKI_NOT_IMPORTED',
        `There is no imported wiki for ${p.name} with an image directory yet: run the first import first.`,
      );
    void reply.code(202);
    return {
      queued: answer === 'queued',
      already: answer === 'already',
      project: p.name,
      next: 'GET /api/admin/wiki/status for its progress and result (the dashboard’s Wiki page shows them).',
    };
  });

  // OPS1 (ADR 0111): the Wiki page's view. Answers whatever the state: never 503 for the wiki or the sync being off.
  api.get('/wiki/status', (req) => {
    const p = ctx.project((req.query as { project?: string }).project);
    const svc = rt.wiki?.wiki() ?? null;
    const snaps = rt.snapshots;
    const dir = rt.wiki?.imageDir ?? null;
    const hosts = rt.wiki?.assetHosts;
    return wikiStatus({
      project: { id: p.id, name: p.name },
      wiki: svc,
      wikiEnabled: svc !== null || rt.config.wiki.enabled,
      sync: rt.wiki?.sync ?? null,
      imageDir: dir,
      snapshot: (id) => snaps?.index.snapshot(id) ?? null,
      changesAfter: (after) =>
        (snaps?.index.snapshots(p.id, { kind: 'change', limit: 20_000 }) ?? [])
          .filter((s) => s.takenAt > after)
          .map((s) => ({ id: s.id, takenAt: s.takenAt, pages: s.pages })),
      ...(svc && dir
        ? {
            completeness: () =>
              completenessReport(svc.db, p.name, dir, {
                ...(hosts?.length ? { hosts } : {}),
                verifyBytes: false,
              }),
          }
        : {}),
    });
  });

  api.get('/wiki/sync', () => {
    wiki();
    return {
      enabled: (rt.wiki?.sync ?? null) !== null,
      runs: (rt.wiki?.sync?.recent() ?? []).map((r) => reportJson(r)),
    };
  });
};
