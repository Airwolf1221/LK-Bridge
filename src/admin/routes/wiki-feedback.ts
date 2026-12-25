/**
 * W4d.4 (ADR 0131): the Feedback page's routes. The feedback log (src/wiki/feedback.ts) is for the bridge's tools, never
 * canon, so the owner may change it in the live wiki while it is a shadow too, as with a finding's dismissal.
 *
 * - `GET /wiki/feedback?project=&status=&kind=&tool=&item=&offset=&limit=`: the entries, newest first, with the
 *   count of each status and `open` (observed and reproduced: what waits for the owner). `status` may be `open` (those
 *   and fixed, waiting for a retest).
 * - `GET /wiki/feedback/:entry`: one entry: its report, its items (each with its words and where it opens in the
 *   reader) and its notes.
 * - `POST /wiki/feedback/:entry/note` `{text, status?, fixedIn?, seen?}`: the owner's note, and a status change if one
 *   is given (any status; fixed needs the version it was fixed in). DASH-8b (#394): `seen`, the status the owner saw
 *   when choosing; changed since, the note and status are refused (409) with the status now.
 * - W4f (ADR 0135): `POST /wiki/feedback/:entry/changes/:change/undo`: undoes a status change or edit an agent made on
 *   the owner's instruction (the values before it come back, recorded as an undo; refused when they changed again since).
 *   The note takes `of` for a duplicate.
 * - `POST /wiki/feedback/brief` `{entries}`: the entries as Markdown for a build brief ("Copy for a build brief").
 *   DASH-11: or `{filter: {status, kind, tool, item}}`: every entry the list's filter matches, newest first, up to
 *   `BRIEF_MAX`, with `count` (in the brief) and `leftOut` (matching, but past the limit) so the page can say so.
 * - OPS5 (ADR 0148): `GET /wiki/feedback/export`: the log's export on Google Drive (the settings, the file's link, when
 *   it was last written and uploaded, the last error, and whether Drive is connected); `POST
 *   /wiki/feedback/export/upload` `{confirm}`: "Upload now", a request to the off-site runner as the Off-site copy page's
 *   buttons make.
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
import { OffsiteError } from '../../offsite/service.js';
import { AdminHttpError } from '../http.js';
import { redactDeep } from '../redact.js';
import { confirmBody, parseInput, type Register } from './util.js';
import { liveWiki } from './wiki-target.js';

const LARGE = { maxString: 20_000, maxItems: 2000, maxKeys: 400, maxDepth: 24 } as const;
/** DASH-11: the most entries one brief holds, from a filter (the list's pages are 100). */
export const BRIEF_MAX = 500;

type ListFilter = {
  status?: FeedbackStatus | 'open' | 'todo';
  kind?: FeedbackKind;
  tool?: string;
  item?: string;
};

/** The list's filter from a query or a brief's body, checked: status (todo, open or one), kind, tool and item. */
function listFilter(q: Record<string, unknown>): ListFilter {
  const str = (k: string) => {
    const v = q[k];
    return typeof v === 'string' && v !== '' ? v : undefined;
  };
  const status = str('status');
  const kind = str('kind');
  if (
    status !== undefined &&
    status !== 'open' &&
    status !== 'todo' &&
    !FEEDBACK_STATUSES.includes(status as FeedbackStatus)
  )
    throw new AdminHttpError(
      400,
      'INVALID',
      `status is todo, open or one of ${FEEDBACK_STATUSES.join(', ')}.`,
    );
  if (kind !== undefined && !FEEDBACK_KINDS.includes(kind as FeedbackKind))
    throw new AdminHttpError(400, 'INVALID', `kind is one of ${FEEDBACK_KINDS.join(', ')}.`);
  const tool = str('tool');
  const item = str('item');
  return {
    ...(status ? { status: status as FeedbackStatus | 'open' | 'todo' } : {}),
    ...(kind ? { kind: kind as FeedbackKind } : {}),
    ...(tool ? { tool } : {}),
    ...(item ? { item } : {}),
  };
}

export const registerWikiFeedback: Register = (api, ctx) => {
  /** W4f (ADR 0135): the live wiki's log, the only one. */
  const log = (q: { project?: string }) => {
    const { svc, slug } = liveWiki(ctx, q.project);
    return { slug, feedback: new Feedback(svc, slug, { secrets: () => credentialValues(process.env) }) };
  };
  const fail = (e: unknown): never => {
    if (e instanceof WikiError)
      throw new AdminHttpError(
        e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
        e.code,
        e.message,
        // DASH-8b (#394): a refused status says what it is now.
        e.code === 'CONFLICT' && e.details && typeof e.details === 'object'
          ? { details: e.details }
          : undefined,
      );
    throw e;
  };

  api.get('/wiki/feedback', (req) => {
    const q = req.query as Record<string, string | undefined>;
    const t = log(q);
    const filter = listFilter(q);
    try {
      return redactDeep(
        {
          slug: t.slug,
          ...t.feedback.list({
            ...filter,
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

  // OPS5 (ADR 0148): the export on Google Drive. Nothing here reads the wiki, so it answers with the wiki closed too.
  api.get('/wiki/feedback/export', async () => {
    const rt = ctx.deps.runtime;
    if (!rt.feedbackExport || !rt.offsite)
      throw new AdminHttpError(
        503,
        'FEEDBACK_EXPORT_UNAVAILABLE',
        'The feedback export is not running in this bridge.',
      );
    const x = rt.feedbackExport.status();
    const offsite = rt.offsite;
    const c = offsite.configured();
    const st = offsite.store.state();
    const pending = (await offsite.pendingRequestsList()).some((r) => r.kind === 'feedback_upload');
    return {
      ...x,
      link: x.state.driveLink,
      drive: {
        ready: c.ready && st.connection === 'connected',
        connection: st.connection,
        missing: c.missing,
        brokenReason: st.brokenReason,
      },
      uploadRequested: pending,
    };
  });

  api.post('/wiki/feedback/export/upload', async (req) => {
    parseInput(confirmBody, req.body);
    const rt = ctx.deps.runtime;
    if (!rt.feedbackExport || !rt.offsite)
      throw new AdminHttpError(
        503,
        'FEEDBACK_EXPORT_UNAVAILABLE',
        'The feedback export is not running in this bridge.',
      );
    if (!rt.feedbackExport.status().enabled)
      throw new AdminHttpError(
        409,
        'FEEDBACK_EXPORT_OFF',
        'The feedback log’s export is off (FEEDBACK_DRIVE_EXPORT on the Settings page).',
      );
    try {
      const name = await rt.offsite.request('feedback_upload');
      rt.policy.store.audit('owner', 'feedback.export_upload_requested', name, undefined, undefined);
      return {
        ok: true,
        requested: name,
        message: 'Requested: the off-site runner uploads it within a minute or so.',
      };
    } catch (e) {
      if (e instanceof OffsiteError) throw new AdminHttpError(e.status, e.code, e.message);
      throw e;
    }
  });

  api.post('/wiki/feedback/brief', (req) => {
    const t = log(req.query as { project?: string; wiki?: string });
    const body = (req.body ?? {}) as { entries?: unknown; filter?: unknown };
    if (body.filter !== undefined && body.entries === undefined) {
      if (!body.filter || typeof body.filter !== 'object' || Array.isArray(body.filter))
        throw new AdminHttpError(400, 'INVALID', 'filter is the list’s filter: {status, kind, tool, item}.');
      const filter = listFilter(body.filter as Record<string, unknown>);
      try {
        const entries: string[] = [];
        let total = 0;
        for (let offset = 0; entries.length < BRIEF_MAX; offset += 200) {
          const page = t.feedback.list({
            ...filter,
            offset,
            limit: Math.min(200, BRIEF_MAX - entries.length),
          });
          total = page.total;
          entries.push(...page.entries.map((e) => e.entry));
          if (page.entries.length === 0 || offset + page.entries.length >= total) break;
        }
        if (!entries.length) throw new AdminHttpError(400, 'INVALID', 'No entry matches the filter.');
        return {
          markdown: t.feedback.brief(entries),
          count: entries.length,
          leftOut: Math.max(0, total - entries.length),
        };
      } catch (e) {
        return fail(e);
      }
    }
    if (
      !Array.isArray(body.entries) ||
      body.entries.length === 0 ||
      body.entries.length > 100 ||
      !body.entries.every((e) => typeof e === 'string')
    )
      throw new AdminHttpError(400, 'INVALID', 'entries is a list of 1 to 100 entries (FB-001 …).');
    try {
      return { markdown: t.feedback.brief(body.entries), count: body.entries.length, leftOut: 0 };
    } catch (e) {
      return fail(e);
    }
  });

  api.get('/wiki/feedback/:entry', (req) => {
    const t = log(req.query as { project?: string; wiki?: string });
    try {
      return redactDeep({ ...t.feedback.read((req.params as { entry: string }).entry) }, LARGE);
    } catch (e) {
      return fail(e);
    }
  });

  api.post('/wiki/feedback/:entry/note', (req) => {
    const t = log(req.query as { project?: string; wiki?: string });
    const entry = (req.params as { entry: string }).entry;
    const body = (req.body ?? {}) as {
      text?: unknown;
      status?: unknown;
      fixedIn?: unknown;
      of?: unknown;
      seen?: unknown;
    };
    if (typeof body.text !== 'string' || !body.text.trim())
      throw new AdminHttpError(400, 'INVALID', 'text is your note (a status change needs one too).');
    if (body.status !== undefined && !FEEDBACK_STATUSES.includes(body.status as FeedbackStatus))
      throw new AdminHttpError(400, 'INVALID', `status is one of ${FEEDBACK_STATUSES.join(', ')}.`);
    if (body.seen !== undefined && !FEEDBACK_STATUSES.includes(body.seen as FeedbackStatus))
      throw new AdminHttpError(
        400,
        'INVALID',
        `seen is the status you saw, one of ${FEEDBACK_STATUSES.join(', ')}.`,
      );
    if (body.fixedIn !== undefined && typeof body.fixedIn !== 'string')
      throw new AdminHttpError(400, 'INVALID', 'fixedIn is the version it was fixed in.');
    if (body.of !== undefined && typeof body.of !== 'string')
      throw new AdminHttpError(400, 'INVALID', 'of is the entry it duplicates (FB-…).');
    try {
      const r = t.feedback.note(
        entry,
        {
          text: body.text,
          ...(body.status ? { status: body.status as FeedbackStatus } : {}),
          ...(body.fixedIn ? { fixedIn: body.fixedIn } : {}),
          ...(body.of ? { of: body.of } : {}),
          ...(body.seen ? { seen: body.seen as FeedbackStatus } : {}),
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

  api.post('/wiki/feedback/:entry/changes/:change/undo', (req) => {
    const t = log(req.query as { project?: string; wiki?: string });
    const p = req.params as { entry: string; change: string };
    const change = Number(p.change);
    if (!Number.isInteger(change) || change < 1)
      throw new AdminHttpError(400, 'INVALID', 'change is a number.');
    try {
      const r = t.feedback.undo(p.entry, change, {
        author: 'owner',
        build: ctx.deps.version,
        toolsHash: null,
      });
      return { ...r, message: `Undone: ${r.entry} is as it was before that change.` };
    } catch (e) {
      return fail(e);
    }
  });
};
