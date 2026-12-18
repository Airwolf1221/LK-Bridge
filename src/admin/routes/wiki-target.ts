/**
 * W4f (ADR 0135): the wiki a dashboard or reader request works on. There is one: the live wiki, whose slug is the
 * project's name (the trial wiki of W3a is gone, and no route takes a choice of wiki). Its writes are the owner's, and
 * allowed only while the wiki is primary.
 */
import type { WikiService } from '../../wiki/service.js';
import type { WikiMode } from '../../wiki/mode.js';
import { AdminHttpError } from '../http.js';
import type { RouteContext } from './util.js';

export interface WikiTarget {
  readonly svc: WikiService;
  readonly slug: string;
}

/** The live wiki for the request's project: 503 when the wiki is not open here, 404 when it has no wiki yet. */
export function liveWiki(ctx: RouteContext, project: string | undefined): WikiTarget {
  const p = ctx.project(project);
  const svc = ctx.deps.runtime.wiki?.wiki() ?? null;
  if (!svc)
    throw new AdminHttpError(
      503,
      'WIKI_UNAVAILABLE',
      'The wiki is not open in this bridge (WIKI_ENABLED is off).',
    );
  try {
    svc.wiki(p.name);
  } catch {
    throw new AdminHttpError(
      404,
      'WIKI_NOT_IMPORTED',
      `There is no wiki for ${p.name}: only a project whose wiki was imported has one, and the import has gone (W7a.3).`,
    );
  }
  return { svc, slug: p.name };
}

/** Whether the owner may write the wiki from the dashboard and the reader: once it is primary. */
export const ownerWritable = (mode: WikiMode | undefined): boolean => mode === 'primary';

/** Refuses a write while the wiki is a shadow of LegendKeeper (409 `WIKI_SHADOW`). */
export function requireWritable(mode: WikiMode | undefined): void {
  if (!ownerWritable(mode))
    throw new AdminHttpError(
      409,
      'WIKI_SHADOW',
      'The wiki is a shadow of LegendKeeper: only the import changes it until the switch-over.',
    );
}
