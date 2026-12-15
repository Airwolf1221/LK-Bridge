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
import { primarySinceOf } from '../../wiki/freeze.js';
import { shadowCompare } from '../../wiki/import/shadow.js';
import { reportJson } from '../../wiki/import/report.js';
import { completenessReport } from '../../wiki/images/completeness.js';
import { trialSlug } from '../../wiki/trial.js';
import { FINDING_KINDS, type FindingKind } from '../../wiki/checks/findings.js';
import { WikiError } from '../../wiki/store.js';
import {
  markAllReviewed,
  markReviewed,
  reviewDetail,
  reviewList,
  revertPreview,
  type ReviewFilter,
} from '../../wiki/review.js';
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
    const status = wikiStatus({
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
    // W4b.2 (ADR 0121): in primary the page shows when the wiki became primary instead of the catch-up.
    const mode = rt.config.wiki.mode;
    return { ...status, mode, primarySince: mode === 'primary' ? primarySinceOf(svc?.db) : null };
  });

  api.get('/wiki/sync', () => {
    wiki();
    return {
      enabled: (rt.wiki?.sync ?? null) !== null,
      runs: (rt.wiki?.sync?.recent() ?? []).map((r) => reportJson(r)),
    };
  });
};

/**
 * W3a (ADR 0113): the trial wiki and the Wiki review page, behind the owner session.
 *
 * - `GET /wiki/trial?project=`: whether a trial is there, its file and slug, and what it holds.
 * - `POST /wiki/trial/clone?project=`: clones the live wiki over the trial (any trial there is thrown away).
 * - `POST /wiki/trial/discard`: throws the trial away.
 * - `GET /wiki/revisions?project=&wiki=trial|live&offset=&limit=`: the wiki's revisions, newest first, in words, with
 *   the overlap questions reverts left open (both versions).
 * - `POST /wiki/revisions/:revision/revert?project=&wiki=`: reverts an applied revision (a revert too), as the owner.
 * - `POST /wiki/questions/:question/settle?project=&wiki=` `{choice: keep|put_back}`: settles an overlap question.
 * - W3b (ADR 0114; W3 part 9): `GET /wiki/questions?project=&wiki=&state=open|answered|all&offset=&limit=`: the
 *   wiki's questions for the owner, every kind, with answers and the rulings they became; `POST
 *   /wiki/questions/:question/answer?project=&wiki=` `{answer, ruling?: {summary}}`: the owner answers in their own
 *   words, and, when they say it settles canon, the answer becomes a ruling too (one revision by the owner).
 * - W3b (ADR 0114): `GET /wiki/findings?project=&wiki=&kind=&state=&offset=&limit=`: the live checks' findings (open by
 *   default; the import's identity copies included), and `POST /wiki/findings/:finding/dismiss?project=&wiki=`
 *   `{reason}`: the owner dismisses one, remembered so it is never raised again. Dismissing changes no record of the
 *   wiki, so it is allowed in the live wiki too.
 *
 * While the live wiki is a shadow of LegendKeeper it takes no writes from here either: its revisions are listed with
 * Revert refused (the import is what changes it). No route here makes a LegendKeeper request.
 */
export const registerWikiReview: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;
  const live = () => {
    const svc = rt.wiki?.wiki();
    if (!svc)
      throw new AdminHttpError(
        503,
        'WIKI_UNAVAILABLE',
        'The wiki is not open in this bridge (WIKI_ENABLED is off).',
      );
    return svc;
  };
  const trialOf = () => {
    const t = rt.wiki?.trial;
    if (!t)
      throw new AdminHttpError(
        503,
        'WIKI_TRIAL_UNAVAILABLE',
        'This bridge has no file for a trial wiki (WIKI_TRIAL_DB_PATH, or the wiki is in memory).',
      );
    return t;
  };
  /** The wiki a request names (`wiki=trial`, the default, or `live`) and its slug for the project. */
  const target = (q: { project?: string; wiki?: string }) => {
    const p = ctx.project(q.project);
    const which = q.wiki === 'live' ? 'live' : 'trial';
    const svc = which === 'live' ? live() : trialOf().wiki();
    const slug = which === 'live' ? p.name : trialSlug(p.name);
    if (!svc)
      throw new AdminHttpError(
        404,
        'WIKI_NO_TRIAL',
        'There is no trial wiki yet: clone one from the live wiki.',
      );
    try {
      svc.wiki(slug);
    } catch {
      throw new AdminHttpError(
        404,
        which === 'live' ? 'WIKI_NOT_IMPORTED' : 'WIKI_NO_TRIAL',
        which === 'live'
          ? `There is no wiki for ${p.name} yet: import it first.`
          : `The trial wiki has no ${slug}: clone it again from the live wiki.`,
      );
    }
    return { svc, slug, which, project: p };
  };
  /** W4c.5 (ADR 0126): Review's wiki when none is named: the live wiki in primary, the trial in shadow. */
  const reviewTarget = (q: { project?: string; wiki?: string }) =>
    target({ ...q, wiki: q.wiki ?? (rt.wiki?.mode === 'primary' ? 'live' : 'trial') });
  const wikiFail = (e: unknown): never => {
    if (e instanceof WikiError)
      throw new AdminHttpError(
        e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
        e.code,
        e.message,
      );
    throw e;
  };
  /** Whether the owner's actions may write this wiki: the trial always; the live wiki once it is primary (W3 part 10). */
  const isWritable = (which: 'live' | 'trial') => which === 'trial' || rt.wiki?.mode === 'primary';
  const writable = (which: 'live' | 'trial') => {
    if (!isWritable(which))
      throw new AdminHttpError(
        409,
        'WIKI_SHADOW',
        'The live wiki is a shadow of LegendKeeper: only the import changes it. Revert in the trial wiki instead.',
      );
  };

  api.get('/wiki/trial', (req) => {
    const p = ctx.project((req.query as { project?: string }).project);
    const t = rt.wiki?.trial ?? null;
    const svc = t?.wiki() ?? null;
    const slug = trialSlug(p.name);
    let held: { entities: number; documents: number; revisions: number } | null = null;
    if (svc)
      try {
        const id = svc.wiki(slug).id;
        const n = (sql: string) => svc.db.prepare<[number], { n: number }>(sql).get(id)!.n;
        held = {
          entities: n('SELECT COUNT(*) AS n FROM entities WHERE wiki_id = ? AND deleted = 0'),
          documents: n('SELECT COUNT(*) AS n FROM documents WHERE wiki_id = ? AND deleted = 0'),
          revisions: n('SELECT COUNT(*) AS n FROM revisions WHERE wiki_id = ?'),
        };
      } catch {
        held = null;
      }
    return {
      available: t !== null,
      exists: held !== null,
      slug,
      path: t?.path ?? null,
      ...(held ? held : {}),
    };
  });

  api.post('/wiki/trial/clone', async (req) => {
    const p = ctx.project((req.query as { project?: string }).project);
    const svc = live();
    try {
      svc.wiki(p.name);
    } catch {
      throw new AdminHttpError(
        404,
        'WIKI_NOT_IMPORTED',
        `There is no wiki for ${p.name} to clone yet: import it first.`,
      );
    }
    const r = await trialOf()
      .clone(svc, p.name)
      .catch((e: unknown) => wikiFail(e));
    return {
      ...r,
      message: `Cloned ${p.name} into the trial wiki ${r.to}: ${r.entities} entities, ${r.documents} documents and ${r.blocks} blocks, in ${r.ms} ms. The live wiki is unchanged.`,
    };
  });

  api.post('/wiki/trial/discard', () => {
    const had = trialOf().discard();
    return {
      discarded: had,
      message: had
        ? 'Threw the trial wiki away. Clone it again from the live wiki when you want one.'
        : 'There was no trial wiki to throw away.',
    };
  });

  api.get('/wiki/revisions', (req) => {
    const q = req.query as { project?: string; wiki?: string; offset?: string; limit?: string };
    const t = target(q);
    const page = t.svc.reviewPage(t.slug, {
      ...(q.offset ? { offset: Number(q.offset) } : {}),
      ...(q.limit ? { limit: Number(q.limit) } : {}),
    });
    return {
      wiki: t.which,
      slug: t.slug,
      writable: isWritable(t.which as 'live' | 'trial'),
      mode: rt.wiki?.mode ?? 'shadow',
      ...page,
      questions: t.svc.overlapQuestions(t.slug),
    };
  });

  api.post('/wiki/revisions/:revision/revert', (req) => {
    const t = target(req.query as { project?: string; wiki?: string });
    writable(t.which as 'live' | 'trial');
    const uid = (req.params as { revision: string }).revision;
    try {
      t.svc.revisionOf(t.slug, uid);
      const r = t.svc.revert(t.slug, uid, { author: 'owner', summary: `Revert ${uid}` });
      const n = r.revert?.restored.length ?? 0;
      const qs = r.revert?.questions ?? [];
      return {
        revision: r.revision,
        reverted: uid,
        restored: n,
        questions: qs,
        message:
          `Reverted ${uid} as ${r.revision}: ${n} record${n === 1 ? '' : 's'} put back` +
          (qs.length
            ? `; ${qs.length} left as a question because a later edit changed the same thing (below, with both versions).`
            : '.'),
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.get('/wiki/findings', (req) => {
    const q = req.query as {
      project?: string;
      wiki?: string;
      kind?: string;
      state?: string;
      offset?: string;
      limit?: string;
    };
    const t = target(q);
    if (q.kind !== undefined && !(FINDING_KINDS as readonly string[]).includes(q.kind))
      throw new AdminHttpError(400, 'INVALID', `kind is one of ${FINDING_KINDS.join(', ')}.`);
    if (q.state !== undefined && !['open', 'resolved', 'dismissed', 'all'].includes(q.state))
      throw new AdminHttpError(400, 'INVALID', 'state is open, resolved, dismissed or all.');
    try {
      const r = t.svc.findings(t.slug, {
        ...(q.kind ? { kind: q.kind as FindingKind } : {}),
        ...(q.state ? { state: q.state as 'open' | 'resolved' | 'dismissed' | 'all' } : {}),
        ...(q.offset ? { offset: Number(q.offset) } : {}),
        ...(q.limit ? { limit: Number(q.limit) } : {}),
      });
      return { wiki: t.which, slug: t.slug, ...r };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.post('/wiki/findings/:finding/dismiss', (req) => {
    const t = target(req.query as { project?: string; wiki?: string });
    const uid = (req.params as { finding: string }).finding;
    const reason = (req.body as { reason?: unknown } | undefined)?.reason;
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > 500))
      throw new AdminHttpError(400, 'INVALID', 'reason is text of at most 500 characters.');
    try {
      const f = t.svc.dismissFinding(t.slug, uid, (reason ?? '').trim());
      return {
        finding: f,
        message: `Dismissed ${uid}${f.reason ? ` (“${f.reason}”)` : ''}: it will not be raised again.`,
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.get('/wiki/questions', (req) => {
    const q = req.query as {
      project?: string;
      wiki?: string;
      state?: string;
      offset?: string;
      limit?: string;
    };
    const t = target(q);
    if (q.state !== undefined && !['open', 'answered', 'all'].includes(q.state))
      throw new AdminHttpError(400, 'INVALID', 'state is open, answered or all.');
    try {
      return {
        wiki: t.which,
        slug: t.slug,
        writable: isWritable(t.which as 'live' | 'trial'),
        ...t.svc.questions(t.slug, {
          ...(q.state ? { state: q.state as 'open' | 'answered' | 'all' } : {}),
          ...(q.offset ? { offset: Number(q.offset) } : {}),
          ...(q.limit ? { limit: Number(q.limit) } : {}),
        }),
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.post('/wiki/questions/:question/answer', (req) => {
    const t = target(req.query as { project?: string; wiki?: string });
    writable(t.which as 'live' | 'trial');
    const uid = (req.params as { question: string }).question;
    const body = (req.body ?? {}) as {
      answer?: unknown;
      ruling?: { summary?: unknown } | null;
      settles?: unknown;
    };
    if (typeof body.answer !== 'string' || !body.answer.trim() || body.answer.length > 2000)
      throw new AdminHttpError(400, 'INVALID', 'answer is your words, at most 2,000 characters.');
    const ruling = body.ruling ?? null;
    if (ruling !== null && (typeof ruling.summary !== 'string' || ruling.summary.length > 300))
      throw new AdminHttpError(400, 'INVALID', 'ruling.summary is text of at most 300 characters.');
    try {
      if (body.settles !== undefined && typeof body.settles !== 'boolean')
        throw new AdminHttpError(400, 'INVALID', 'settles is true or false.');
      const r = t.svc.answerQuestion(t.slug, uid, {
        answer: body.answer,
        ...(ruling ? { ruling: { summary: ruling.summary as string } } : {}),
        ...(body.settles === true ? { settles: true } : {}),
      });
      return {
        revision: r.revision,
        ...(r.ruling ? { ruling: r.ruling } : {}),
        message: r.ruling
          ? `Answered ${uid} (${r.revision}); your words are now ruling ${r.ruling}. Agents see both with wiki_open_questions.`
          : `Answered ${uid} (${r.revision}). Agents see your answer with wiki_open_questions.`,
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.post('/wiki/questions/:question/settle', (req) => {
    const t = target(req.query as { project?: string; wiki?: string });
    writable(t.which as 'live' | 'trial');
    const uid = (req.params as { question: string }).question;
    const choice = (req.body as { choice?: string } | undefined)?.choice;
    if (choice !== 'keep' && choice !== 'put_back')
      throw new AdminHttpError(400, 'INVALID', 'choice is keep or put_back.');
    try {
      const r = t.svc.settleOverlap(t.slug, uid, choice);
      return {
        revision: r.revision,
        message:
          choice === 'keep'
            ? `Kept the later edit (${r.revision}); the question is answered.`
            : `Put the earlier version back (${r.revision}); the question is answered.`,
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  // ------------------------------------------------------------------------ W4c.5 (ADR 0126): Review for the wiki

  const REVISION = /^r_[0-9a-z]{16}$/;
  const filterOf = (q: { state?: string; author?: string; entity?: string }): ReviewFilter => {
    if (q.state !== undefined && !['unreviewed', 'reviewed', 'all'].includes(q.state))
      throw new AdminHttpError(400, 'INVALID', 'state is unreviewed, reviewed or all.');
    if (q.author !== undefined && q.author.length > 200)
      throw new AdminHttpError(400, 'INVALID', 'author is at most 200 characters.');
    if (q.entity !== undefined && q.entity.length > 200)
      throw new AdminHttpError(400, 'INVALID', 'entity is at most 200 characters.');
    return {
      ...(q.state ? { state: q.state as ReviewFilter['state'] & string } : {}),
      ...(q.author ? { author: q.author } : {}),
      ...(q.entity ? { entity: q.entity } : {}),
    };
  };
  const revisionsOf = (v: unknown): string[] => {
    if (
      !Array.isArray(v) ||
      v.length === 0 ||
      v.length > 500 ||
      !v.every((x) => typeof x === 'string' && REVISION.test(x))
    )
      throw new AdminHttpError(400, 'INVALID', 'revisions is a list of 1 to 500 revisions (r_…).');
    return v as string[];
  };

  /**
   * `GET /wiki/review?project=&wiki=&state=unreviewed|reviewed|all&author=&entity=&offset=&limit=`: the wiki's revisions
   * for Review, newest first, filtered; with the counts, the authors to filter by, the fingerprint "Mark all reviewed"
   * confirms, and the open findings and open questions (linked to Wiki questions).
   */
  api.get('/wiki/review', (req) => {
    const q = req.query as {
      project?: string;
      wiki?: string;
      state?: string;
      author?: string;
      entity?: string;
      offset?: string;
      limit?: string;
    };
    const t = reviewTarget(q);
    const f = filterOf(q);
    try {
      const list = reviewList(t.svc, t.slug, f, {
        ...(q.offset ? { offset: Number(q.offset) } : {}),
        ...(q.limit ? { limit: Number(q.limit) } : {}),
      });
      return {
        wiki: t.which,
        slug: t.slug,
        writable: isWritable(t.which as 'live' | 'trial'),
        mode: rt.wiki?.mode ?? 'shadow',
        ...list,
        openQuestions: t.svc.questions(t.slug, { state: 'open', limit: 1 }).total,
        openFindings: t.svc.findings(t.slug, { state: 'open', limit: 1 }).total,
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  /** `GET /wiki/review/:revision?project=&wiki=`: one revision's changes (prose as word diffs, facts as sentences). */
  api.get('/wiki/review/:revision', (req) => {
    const t = reviewTarget(req.query as { project?: string; wiki?: string });
    const uid = (req.params as { revision: string }).revision;
    try {
      return {
        ...reviewDetail(t.svc, t.slug, uid),
        findings: t.svc.findings(t.slug, { revision: uid, state: 'all', limit: 50 }).findings,
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  /** `POST /wiki/review/mark?project=&wiki=` `{revisions}`: marks them reviewed. Changes no record of the wiki. */
  api.post('/wiki/review/mark', (req) => {
    const t = reviewTarget(req.query as { project?: string; wiki?: string });
    const revs = revisionsOf((req.body as { revisions?: unknown } | undefined)?.revisions);
    try {
      const n = markReviewed(t.svc, t.slug, revs);
      return { marked: n, message: `Marked ${n} revision${n === 1 ? '' : 's'} reviewed.` };
    } catch (e) {
      return wikiFail(e);
    }
  });

  /**
   * `POST /wiki/review/mark-all?project=&wiki=` `{filter, count, fingerprint, confirm: true}`: marks the filtered set
   * reviewed, as the owner confirmed it; refused if the set changed since (a revision arrived, or one was marked).
   */
  api.post('/wiki/review/mark-all', (req) => {
    const t = reviewTarget(req.query as { project?: string; wiki?: string });
    const b = (req.body ?? {}) as {
      filter?: { author?: string; entity?: string };
      count?: unknown;
      fingerprint?: unknown;
      confirm?: unknown;
    };
    if (b.confirm !== true) throw new AdminHttpError(400, 'INVALID', 'confirm: true is required.');
    if (typeof b.count !== 'number' || !Number.isInteger(b.count) || b.count < 0)
      throw new AdminHttpError(400, 'INVALID', 'count is the number of revisions you confirmed.');
    if (typeof b.fingerprint !== 'string' || b.fingerprint.length > 64)
      throw new AdminHttpError(400, 'INVALID', 'fingerprint is the one the list gave.');
    const f = filterOf({
      ...(b.filter?.author ? { author: b.filter.author } : {}),
      ...(b.filter?.entity ? { entity: b.filter.entity } : {}),
    });
    try {
      const n = markAllReviewed(t.svc, t.slug, f, { count: b.count, fingerprint: b.fingerprint });
      return { marked: n, message: `Marked ${n} revision${n === 1 ? '' : 's'} reviewed.` };
    } catch (e) {
      return wikiFail(e);
    }
  });

  /**
   * `GET /wiki/revert-preview?project=&wiki=&revisions=r_…,r_…`: what reverting them (one, or several together) would
   * do now: what goes back, what overlaps a later edit (left as a question), and later work that depends on it. Nothing
   * is changed.
   */
  api.get('/wiki/revert-preview', (req) => {
    const q = req.query as { project?: string; wiki?: string; revisions?: string };
    const t = reviewTarget(q);
    const revs = revisionsOf((q.revisions ?? '').split(',').filter(Boolean));
    try {
      return revertPreview(t.svc, t.slug, revs);
    } catch (e) {
      return wikiFail(e);
    }
  });

  /**
   * `POST /wiki/revisions/revert-together?project=&wiki=` `{revisions}`: reverts several revisions as ONE revision by
   * the owner, all or none (newest first).
   */
  api.post('/wiki/revisions/revert-together', (req) => {
    const t = reviewTarget(req.query as { project?: string; wiki?: string });
    writable(t.which as 'live' | 'trial');
    const revs = revisionsOf((req.body as { revisions?: unknown } | undefined)?.revisions);
    try {
      const r = t.svc.revertTogether(t.slug, revs, { author: 'owner' });
      const n = r.revert?.restored.length ?? 0;
      const qs = r.revert?.questions ?? [];
      return {
        revision: r.revision,
        reverted: revs,
        restored: n,
        questions: qs,
        message:
          `Reverted ${revs.join(', ')} together as ${r.revision}: ${n} record${n === 1 ? '' : 's'} put back` +
          (qs.length
            ? `; ${qs.length} left as a question because a later edit changed the same thing.`
            : '.'),
      };
    } catch (e) {
      return wikiFail(e);
    }
  });
};
