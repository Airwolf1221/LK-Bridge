/**
 * W4d.4 (ADR 0131): the Feedback page's routes. The feedback log (src/wiki/feedback.ts) is for the bridge's tools, never
 * canon, so the owner may change it in the live wiki while it is a shadow too, as with a finding's dismissal. The live
 * wiki's log is the default: agents report there (the trial's is replaced by each clone).
 *
 * - `GET /wiki/feedback?project=&wiki=&status=&kind=&tool=&item=&offset=&limit=`: the entries, newest first, with the
 *   count of each status and `open` (observed and reproduced: what waits for the owner). `status` may be `open` (those
 *   and fixed, waiting for a retest).
 * - `GET /wiki/feedback/:entry`: one entry: its report, its items (each with its words and where it opens in the
 *   reader) and its notes.
 * - `POST /wiki/feedback/:entry/note` `{text, status?, fixedIn?}`: the owner's note, and a status change if one is
 *   given (any status; fixed needs the version it was fixed in).
 * - `POST /wiki/feedback/brief` `{entries}`: the entries as Markdown for a build brief ("Copy for a build brief").
 *
 * Every answer passes the dashboard's redaction. No LegendKeeper request.
 */
import { credentialValues } from '../../config/check.js';
import {
  Feedback,
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
  type FeedbackKind,
  type FeedbackStatus,
} from '../../wiki/feedback.js';
import { WikiError } from '../../wiki/store.js';
import { trialSlug } from '../../wiki/trial.js';
import { AdminHttpError } from '../http.js';
import { redactDeep } from '../redact.js';
import type { Register } from './util.js';

const LARGE = { maxString: 20_000, maxItems: 2000, maxKeys: 400, maxDepth: 24 } as const;

export const registerWikiFeedback: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;
  const log = (q: { project?: string; wiki?: string }) => {
    const p = ctx.project(q.project);
    const which = q.wiki === 'trial' ? 'trial' : 'live';
    const svc = which === 'live' ? rt.wiki?.wiki() : rt.wiki?.trial?.wiki();
    if (!svc)
      throw new AdminHttpError(
        which === 'live' ? 503 : 404,
        which === 'live' ? 'WIKI_UNAVAILABLE' : 'WIKI_NO_TRIAL',
        which === 'live'
          ? 'The wiki is not open in this bridge (WIKI_ENABLED is off).'
          : 'There is no trial wiki yet: clone one from the live wiki.',
      );
    const slug = which === 'live' ? p.name : trialSlug(p.name);
    try {
      svc.wiki(slug);
    } catch {
      throw new AdminHttpError(
        404,
        which === 'live' ? 'WIKI_NOT_IMPORTED' : 'WIKI_NO_TRIAL',
        which === 'live'
          ? `There is no wiki for ${p.name} yet: import it first.`
          : `The trial wiki has no ${slug}.`,
      );
    }
    return {
      which,
      slug,
      feedback: new Feedback(svc, slug, {
        secrets: () => credentialValues(process.env),
        trial: which === 'trial',
      }),
    };
  };
  const fail = (e: unknown): never => {
    if (e instanceof WikiError)
      throw new AdminHttpError(e.code === 'NOT_FOUND' ? 404 : 400, e.code, e.message);
    throw e;
  };

  api.get('/wiki/feedback', (req) => {
    const q = req.query as Record<string, string | undefined>;
    const t = log(q);
    if (
      q.status !== undefined &&
      q.status !== 'open' &&
      !FEEDBACK_STATUSES.includes(q.status as FeedbackStatus)
    )
      throw new AdminHttpError(400, 'INVALID', `status is open or one of ${FEEDBACK_STATUSES.join(', ')}.`);
    if (q.kind !== undefined && !FEEDBACK_KINDS.includes(q.kind as FeedbackKind))
      throw new AdminHttpError(400, 'INVALID', `kind is one of ${FEEDBACK_KINDS.join(', ')}.`);
    try {
      return redactDeep(
        {
          wiki: t.which,
          slug: t.slug,
          ...t.feedback.list({
            ...(q.status ? { status: q.status as FeedbackStatus | 'open' } : {}),
            ...(q.kind ? { kind: q.kind as FeedbackKind } : {}),
            ...(q.tool ? { tool: q.tool } : {}),
            ...(q.item ? { item: q.item } : {}),
            ...(q.offset ? { offset: Number(q.offset) } : {}),
            ...(q.limit ? { limit: Number(q.limit) } : {}),
          }),
        },
        LARGE,
      );
    } catch (e) {
      return fail(e);
    }
  });

  api.post('/wiki/feedback/brief', (req) => {
    const t = log(req.query as { project?: string; wiki?: string });
    const body = (req.body ?? {}) as { entries?: unknown };
    if (
      !Array.isArray(body.entries) ||
      body.entries.length === 0 ||
      body.entries.length > 100 ||
      !body.entries.every((e) => typeof e === 'string')
    )
      throw new AdminHttpError(400, 'INVALID', 'entries is a list of 1 to 100 entries (FB-001 …).');
    try {
      return { markdown: t.feedback.brief(body.entries) };
    } catch (e) {
      return fail(e);
    }
  });

  api.get('/wiki/feedback/:entry', (req) => {
    const t = log(req.query as { project?: string; wiki?: string });
    try {
      return redactDeep(
        { wiki: t.which, ...t.feedback.read((req.params as { entry: string }).entry) },
        LARGE,
      );
    } catch (e) {
      return fail(e);
    }
  });

  api.post('/wiki/feedback/:entry/note', (req) => {
    const t = log(req.query as { project?: string; wiki?: string });
    const entry = (req.params as { entry: string }).entry;
    const body = (req.body ?? {}) as { text?: unknown; status?: unknown; fixedIn?: unknown };
    if (typeof body.text !== 'string' || !body.text.trim())
      throw new AdminHttpError(400, 'INVALID', 'text is your note (a status change needs one too).');
    if (body.status !== undefined && !FEEDBACK_STATUSES.includes(body.status as FeedbackStatus))
      throw new AdminHttpError(400, 'INVALID', `status is one of ${FEEDBACK_STATUSES.join(', ')}.`);
    if (body.fixedIn !== undefined && typeof body.fixedIn !== 'string')
      throw new AdminHttpError(400, 'INVALID', 'fixedIn is the version it was fixed in.');
    try {
      const r = t.feedback.note(
        entry,
        {
          text: body.text,
          ...(body.status ? { status: body.status as FeedbackStatus } : {}),
          ...(body.fixedIn ? { fixedIn: body.fixedIn } : {}),
        },
        { author: 'owner', build: ctx.deps.version, toolsHash: null },
        'owner',
      );
      return {
        ...r,
        message: body.status
          ? `${r.entry} is now ${r.status}; your note is kept with it.`
          : `Your note is kept with ${r.entry}.`,
      };
    } catch (e) {
      return fail(e);
    }
  });
};
