/**
 * W2a (ADR 0105): the wiki's shadow period, as JSON for the owner (no dashboard page yet), behind the owner session
 * like every admin route. Read-only: neither route writes the wiki or the bridge, nor makes a LegendKeeper request.
 *
 * - `GET /wiki/shadow?project=`: the shadow comparison report: the newest snapshots against the wiki, page by page
 *   (matching exactly, or differing with the first difference), and the last import's mentions, facts, unclassified
 *   pages and what was not imported.
 * - `GET /wiki/sync`: the shadow sync's latest runs (re-imports after change snapshots, drift checks after full ones).
 */
import { sourceOf } from '../../audits/reader.js';
import { shadowCompare } from '../../wiki/import/shadow.js';
import { reportJson } from '../../wiki/import/report.js';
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

  api.get('/wiki/sync', () => {
    wiki();
    return {
      enabled: (rt.wiki?.sync ?? null) !== null,
      runs: (rt.wiki?.sync?.recent() ?? []).map((r) => reportJson(r)),
    };
  });
};
