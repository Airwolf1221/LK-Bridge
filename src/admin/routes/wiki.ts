/**
 * The wiki's Review and Wiki Questions routes, behind the owner session. W4f (ADR 0135): they work on the live wiki,
 * the only one (the trial wiki of W3a is gone), and the shadow sync's own routes (OPS1's Wiki page: its status, Catch
 * up now, the image completeness report, the shadow comparison) went with that page. No route here makes a
 * LegendKeeper request.
 *
 * - `GET /wiki/revisions?project=&offset=&limit=`: the wiki's revisions, newest first, in words, with the overlap
 *   questions reverts left open (both versions).
 * - `POST /wiki/revisions/:revision/revert?project=`: reverts an applied revision (a revert too), as the owner.
 * - `POST /wiki/questions/:question/settle?project=` `{choice: keep|put_back, seen?}`: settles an overlap question
 *   (WRITE-4: `seen` is the `nowVersion` shown; a passage changed since is refused, 409, with its words now).
 * - W3b (ADR 0114; W3 part 9): `GET /wiki/questions?project=&state=open|answered|all&offset=&limit=`: the wiki's
 *   questions for the owner, every kind, with answers and the rulings they became; `POST
 *   /wiki/questions/:question/answer?project=` `{answer, ruling?: {summary}}`: the owner answers in their own words,
 *   and, when they say it settles canon, the answer becomes a ruling too (one revision by the owner).
 * - W5b.3 (ADR 0144): each answer comes with whether it has been carried out (`carryOut`; `state=to_carry_out`: the
 *   queue, oldest first), and `POST /wiki/questions/:question/to-carry-out?project=`: the owner sets an answer back to
 *   carry out (a record about canon, not a revision, so allowed while the wiki is a shadow too).
 * - W3b (ADR 0114): `GET /wiki/findings?project=&kind=&state=&offset=&limit=`: the live checks' findings (open by
 *   default; the import's identity copies included), and `POST /wiki/findings/:finding/dismiss?project=` `{reason}`:
 *   the owner dismisses one, remembered so it is never raised again. Dismissing changes no record of the wiki, so it is
 *   allowed while the wiki is a shadow too.
 *
 * While the live wiki is a shadow of LegendKeeper it takes no writes from here: its revisions are listed with Revert
 * refused (the import is what changes it).
 */
import * as z from 'zod';
import { dueIndex } from '../../wiki/enrichment-due.js';
import { Enrichment } from '../../wiki/enrichment.js';
import { inferences, clearInferences } from '../../wiki/enrichment-inference.js';
import { questionFilters, questionOptions } from '../../wiki/question-filter.js';
import { FINDING_KINDS, type FindingKind } from '../../wiki/checks/findings.js';
import {
  approveSourcePassage,
  inspectSourceApprovals,
  listSourceApprovals,
  revokeSourcePassage,
} from '../../wiki/checks/source-approvals.js';
import { wikiChanged } from '../../wiki/events.js';
import { WikiError } from '../../wiki/store.js';
import { allFine, fineAsItIs, reviewLooseEnds } from '../../wiki/loose-ends-review.js';
import { workstreamTitleVersion } from '../../wiki/workstreams.js';
import {
  markAllReviewed,
  markReviewed,
  unreviewedCount,
  reviewDetail,
  reviewList,
  revertPreview,
  type ReviewFilter,
} from '../../wiki/review.js';
import { AdminHttpError } from '../http.js';
import type { Register } from './util.js';
import { liveWiki, ownerWritable, requireWritable } from './wiki-target.js';

export const registerWikiReview: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;
  /** W4f (ADR 0135): the live wiki for the request's project (the only one). */
  const target = (q: { project?: string }) => liveWiki(ctx, q.project);
  const reviewTarget = target;
  const wikiFail = (e: unknown): never => {
    if (e instanceof WikiError)
      throw new AdminHttpError(
        e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
        e.code,
        e.message,
        // DASH-8b (#394): a refused change says what it holds now.
        e.code === 'CONFLICT' && e.details && typeof e.details === 'object'
          ? { details: e.details }
          : undefined,
      );
    throw e;
  };
  const isWritable = () => ownerWritable(rt.wiki?.mode);
  const writable = () => requireWritable(rt.wiki?.mode);

  api.get('/wiki/enrichment', async (req) => {
    const q = req.query as {
      project?: string;
      entity?: string;
      type?: string;
      ids?: string;
      checks?: string;
      offset?: string;
    };
    const { svc, slug } = target(q);
    const queue = new Enrichment(svc, slug);
    try {
      if (q.entity) {
        await dueIndex(svc).ensurePage(svc.wiki(slug).id, q.entity);
        return queue.detail(q.entity);
      }
      if (q.checks) {
        const rows = queue.openChecks(q.type, Math.max(0, Number.parseInt(q.offset ?? '0', 10) || 0));
        return { checks: rows.slice(0, 100), more: rows.length > 100 };
      }
      if (q.type) return queue.list(q.type, q.ids?.split(',').slice(0, 100) ?? []);
      return { rows: inferences(svc, slug), writable: isWritable(), holds: queue.ownerHolds() };
    } catch (e) {
      return wikiFail(e);
    }
  });
  const ref = z.string().trim().min(1).max(200);
  const instruction = z.discriminatedUnion('action', [
    z.strictObject({
      action: z.literal('release'),
      entity: ref,
      reservation: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    // FB-119: the connection is the handout's author label, matched exactly (never trimmed).
    z.strictObject({
      action: z.literal('release_connection'),
      connection: z.string().min(1).max(200),
      type: ref.optional(),
    }),
    z.strictObject({
      action: z.literal('flag'),
      entity: ref.optional(),
      type: ref.optional(),
      on: z.boolean(),
      note: z.string().max(600).optional(),
    }),
    z.strictObject({ action: z.literal('clear'), entity: ref.optional(), workstream: ref.optional() }),
  ]);
  api.post('/wiki/enrichment', (req) => {
    const { svc, slug } = target(req.query as { project?: string });
    writable();
    const input = instruction.safeParse(req.body);
    if (!input.success) throw new AdminHttpError(400, 'INVALID', 'Check the target and note.');
    const b = input.data;
    try {
      if (b.action === 'release') return new Enrichment(svc, slug).releaseByOwner(b.entity, b.reservation);
      if (b.action === 'release_connection')
        return new Enrichment(svc, slug).releaseConnection(b.connection, b.type);
      return b.action === 'flag'
        ? new Enrichment(svc, slug).flag(b, b.on, b.note)
        : clearInferences(svc, slug, b);
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.get('/wiki/revisions', (req) => {
    const q = req.query as { project?: string; offset?: string; limit?: string };
    const t = target(q);
    const page = t.svc.reviewPage(t.slug, {
      ...(q.offset ? { offset: Number(q.offset) } : {}),
      ...(q.limit ? { limit: Number(q.limit) } : {}),
    });
    return {
      slug: t.slug,
      writable: isWritable(),
      mode: rt.wiki?.mode ?? 'shadow',
      ...page,
      questions: t.svc.overlapQuestions(t.slug),
    };
  });

  api.post('/wiki/revisions/:revision/revert', (req) => {
    const t = target(req.query as { project?: string });
    writable();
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
      kind?: string;
      notKind?: string;
      state?: string;
      different?: string;
      offset?: string;
      limit?: string;
    };
    const t = target(q);
    if (q.kind !== undefined && !(FINDING_KINDS as readonly string[]).includes(q.kind))
      throw new AdminHttpError(400, 'INVALID', `kind is one of ${FINDING_KINDS.join(', ')}.`);
    if (q.notKind !== undefined && !(FINDING_KINDS as readonly string[]).includes(q.notKind))
      throw new AdminHttpError(400, 'INVALID', `notKind is one of ${FINDING_KINDS.join(', ')}.`);
    if (q.state !== undefined && !['open', 'resolved', 'dismissed', 'all'].includes(q.state))
      throw new AdminHttpError(400, 'INVALID', 'state is open, resolved, dismissed or all.');
    try {
      const r = t.svc.findings(t.slug, {
        ...(q.kind ? { kind: q.kind as FindingKind } : {}),
        // FB-146 (#272): Review's “All kinds” leaves loose ends out; they have a filter of their own.
        ...(q.notKind ? { notKind: q.notKind as FindingKind } : {}),
        ...(q.state ? { state: q.state as 'open' | 'resolved' | 'dismissed' | 'all' } : {}),
        // W5b.2 (ADR 0141): the pairs agents resolved as different events, still remembered (Review's list, with Reopen).
        ...(q.different === '1' || q.different === 'true' ? { different: true } : {}),
        ...(q.offset ? { offset: Number(q.offset) } : {}),
        ...(q.limit ? { limit: Number(q.limit) } : {}),
      });
      return { slug: t.slug, ...r };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.get('/wiki/findings/:finding/source-boundaries', (req) => {
    const { svc, slug } = target(req.query as { project?: string });
    try {
      return {
        passages: inspectSourceApprovals(
          svc.store,
          svc.wiki(slug).id,
          (req.params as { finding: string }).finding,
        ),
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  const decisionReason = z.string().trim().min(1).max(500);
  const sourceApproval = z.strictObject({
    version: z.string().regex(/^[a-f0-9]{64}$/u),
    reason: decisionReason,
  });
  api.post('/wiki/findings/:finding/source-boundaries', (req) => {
    writable();
    const { svc, slug } = target(req.query as { project?: string });
    const body = sourceApproval.safeParse(req.body);
    if (!body.success)
      throw new AdminHttpError(400, 'INVALID', 'Inspect the reference and enter a reason for approving it.');
    try {
      approveSourcePassage(
        svc.store,
        svc.wiki(slug).id,
        (req.params as { finding: string }).finding,
        body.data.version,
        ctx.deps.services.config.owner.username,
        body.data.reason,
      );
      wikiChanged({ wiki: slug, change: 'finding' });
      return { message: 'Approved the source-boundary reference and checked the finding again.' };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.get('/wiki/source-boundary-approvals', (req) => {
    const { svc, slug } = target(req.query as { project?: string });
    return { approvals: listSourceApprovals(svc.store, svc.wiki(slug).id) };
  });

  const sourceRevocation = z.strictObject({ reason: decisionReason });
  api.post('/wiki/source-boundary-approvals/:approval/revoke', (req) => {
    writable();
    const { svc, slug } = target(req.query as { project?: string });
    const id = z.coerce
      .number()
      .int()
      .positive()
      .safeParse((req.params as { approval: string }).approval);
    const body = sourceRevocation.safeParse(req.body);
    if (!id.success || !body.success)
      throw new AdminHttpError(400, 'INVALID', 'Choose an approval and enter a reason for revoking it.');
    try {
      revokeSourcePassage(
        svc.store,
        svc.wiki(slug).id,
        id.data,
        ctx.deps.services.config.owner.username,
        body.data.reason,
      );
      wikiChanged({ wiki: slug, change: 'finding' });
      return { message: 'Revoked the source-boundary approval and checked the document again.' };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.post('/wiki/findings/:finding/dismiss', (req) => {
    const t = target(req.query as { project?: string });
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

  /** FB-146 (#272) `POST /wiki/findings/:finding/fine?project=` `{reason?}`: “Fine as it is” for one loose end, for good. */
  api.post('/wiki/findings/:finding/fine', (req) => {
    const t = target(req.query as { project?: string });
    const uid = (req.params as { finding: string }).finding;
    const reason = (req.body as { reason?: unknown } | undefined)?.reason;
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > 500))
      throw new AdminHttpError(400, 'INVALID', 'reason is text of at most 500 characters.');
    try {
      const f = fineAsItIs(t.svc, t.slug, uid, reason);
      return { finding: f, message: `Fine as it is: ${uid} will not be raised again.` };
    } catch (e) {
      return wikiFail(e);
    }
  });

  // W5b.2 (ADR 0141): the owner reopens a pair an agent resolved as different events; checked again at once.
  api.post('/wiki/findings/:finding/reopen', (req) => {
    const t = target(req.query as { project?: string });
    const uid = (req.params as { finding: string }).finding;
    try {
      const f = t.svc.reopenFinding(t.slug, uid);
      return {
        finding: f,
        message: f.occasion
          ? f.state === 'open'
            ? `Reopened ${uid}: the occasion’s ${f.occasion.events.length} events are listed again, its pairs to decide anew.`
            : `Reopened ${uid}, and checked again: its events no longer form an occasion, so it is resolved.`
          : f.state === 'open'
            ? `Reopened ${uid}: the two events are listed again as likely one.`
            : `Reopened ${uid}, and checked again: the two events are no longer alike, so it is resolved.`,
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.get('/wiki/workstreams', (req) => {
    const q = req.query as { project?: string; state?: string };
    const t = target(q);
    const state = q.state ?? 'open';
    if (state !== 'open' && state !== 'all' && state !== 'closed')
      throw new AdminHttpError(400, 'INVALID', 'Choose open, closed or all.');
    return {
      writable: isWritable(),
      ...t.svc.workstreams(t.slug, { state, openFirst: true, limit: Infinity }),
    };
  });

  api.get('/wiki/workstreams/:uid', (req) => {
    const t = target(req.query as { project?: string });
    try {
      const view = t.svc.workstreamView(t.slug, (req.params as { uid: string }).uid);
      // DASH-8b (#394): the title's version, which the rename form sends back.
      return { writable: isWritable(), ...view, titleVersion: workstreamTitleVersion(view.title) };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.post('/wiki/workstreams', (req) => {
    const t = target(req.query as { project?: string });
    writable();
    const body = z.strictObject({ title: z.string() }).safeParse(req.body);
    if (!body.success) throw new AdminHttpError(400, 'INVALID', 'Enter a title.');
    try {
      return { workstream: t.svc.workstream(t.slug, body.data.title, 'owner') };
    } catch (e) {
      return wikiFail(e);
    }
  });

  const action = z.discriminatedUnion('action', [
    z.strictObject({
      action: z.literal('rename'),
      title: z.string(),
      version: z.string().min(1).max(64).optional(),
    }),
    z.strictObject({ action: z.literal('decide'), decision: z.string() }),
    z.strictObject({ action: z.literal('retire'), decisionId: z.number().int().positive() }),
    z.strictObject({ action: z.literal('close'), summary: z.string() }),
    z.strictObject({ action: z.literal('reopen') }),
  ]);
  api.post('/wiki/workstreams/:uid', (req) => {
    const t = target(req.query as { project?: string });
    writable();
    const uid = (req.params as { uid: string }).uid;
    const body = action.safeParse(req.body);
    if (!body.success)
      throw new AdminHttpError(400, 'INVALID', 'Check the workstream action and its details.');
    try {
      t.svc.changeWorkstream(t.slug, uid, body.data, 'owner');
      return { workstream: uid };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.get('/wiki/questions', (req) => {
    const parsed = questionFilters
      .extend({
        uid: z.string().optional(),
        project: z.string().optional(),
        limit: z.coerce.number().int().positive().max(200).optional(),
        offset: z.coerce.number().int().nonnegative().optional(),
      })
      .safeParse(req.query);
    if (!parsed.success) throw new AdminHttpError(400, 'INVALID', 'Invalid question filters or page.');
    const { uid, project, offset, limit, ...filters } = parsed.data;
    const t = target(project ? { project } : {});
    try {
      return {
        slug: t.slug,
        writable: isWritable(),
        ...(filters.state === 'answered' ? { facets: t.svc.questionFacets(t.slug) } : {}),
        ...t.svc.questions(t.slug, {
          dashboard: true,
          ...questionOptions(filters),
          ...(uid ? { uid } : {}),
          ...(offset ? { offset } : {}),
          ...(limit ? { limit } : {}),
        }),
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.post('/wiki/questions/:question/answer', (req) => {
    const t = target(req.query as { project?: string });
    writable();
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

  // W5b.3 (ADR 0144): the owner sets an answer back to carry out; agents find it in the queue again.
  api.post('/wiki/questions/:question/to-carry-out', (req) => {
    const t = target(req.query as { project?: string });
    const uid = (req.params as { question: string }).question;
    try {
      const body = z
        .object({ reason: z.string().trim().min(1).max(1000), decisionVersion: z.string().min(1).max(100) })
        .safeParse(req.body);
      if (!body.success)
        throw new WikiError(
          'INVALID',
          'Supply the current decision version and a reason of up to 1,000 characters.',
        );
      const question = t.svc.answerToCarryOut(t.slug, uid, body.data.reason, body.data.decisionVersion);
      return {
        question,
        message: `Set back to carry out: agents find ${uid} in the queue again (wiki_open_questions state to_carry_out).`,
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  api.post('/wiki/questions/:question/settle', (req) => {
    const t = target(req.query as { project?: string });
    writable();
    const uid = (req.params as { question: string }).question;
    const body = req.body as { choice?: string; seen?: unknown } | undefined;
    const choice = body?.choice;
    if (choice !== 'keep' && choice !== 'put_back')
      throw new AdminHttpError(400, 'INVALID', 'choice is keep or put_back.');
    // WRITE-4 (ADR 0169): the version of the passage the page showed; a passage changed since is not overwritten.
    const seen = typeof body?.seen === 'string' ? body.seen : undefined;
    try {
      const r = t.svc.settleOverlap(t.slug, uid, choice, 'owner', seen);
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
   * `GET /wiki/review?project=&state=unreviewed|reviewed|all&author=&entity=&offset=&limit=`: the wiki's revisions
   * for Review, newest first, filtered; with the counts, the authors to filter by, the fingerprint "Mark all reviewed"
   * confirms, and the open findings and open questions (linked to Wiki questions).
   */
  api.get('/wiki/review', (req) => {
    const q = req.query as {
      project?: string;
      state?: string;
      author?: string;
      entity?: string;
      offset?: string;
      limit?: string;
      countOnly?: string;
    };
    const t = reviewTarget(q);
    if (q.countOnly === '1') return { counts: { unreviewed: unreviewedCount(t.svc, t.svc.wiki(t.slug).id) } };
    const f = filterOf(q);
    try {
      const list = reviewList(t.svc, t.slug, f, {
        ...(q.offset ? { offset: Number(q.offset) } : {}),
        ...(q.limit ? { limit: Number(q.limit) } : {}),
      });
      return {
        slug: t.slug,
        writable: isWritable(),
        mode: rt.wiki?.mode ?? 'shadow',
        ...list,
        openQuestions: t.svc.questions(t.slug, { state: 'open', limit: 1 }).total,
        // FB-146 (#272): loose ends are listed on their revision and never count in what needs the owner.
        openFindings: t.svc.findings(t.slug, { state: 'open', notKind: 'loose_end', limit: 1 }).total,
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  /** `GET /wiki/review/:revision?project=`: one revision's changes (prose as word diffs, facts as sentences). */
  api.get('/wiki/review/:revision', (req) => {
    const t = reviewTarget(req.query as { project?: string });
    const uid = (req.params as { revision: string }).revision;
    const offset = Number((req.query as { offset?: string }).offset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new AdminHttpError(400, 'INVALID', 'Give a non-negative change offset.');
    try {
      return {
        ...reviewDetail(t.svc, t.slug, uid, offset),
        findings: t.svc.findings(t.slug, { revision: uid, state: 'all', notKind: 'loose_end', limit: 50 })
          .findings,
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  /**
   * FB-146 (#272) `GET /wiki/review/:revision/loose-ends?project=`: what still says the value a revision corrected (its
   * open loose ends), then what is worth reading, worked out now.
   */
  api.get('/wiki/review/:revision/loose-ends', (req) => {
    const t = reviewTarget(req.query as { project?: string });
    const uid = (req.params as { revision: string }).revision;
    try {
      return reviewLooseEnds(t.svc, t.slug, uid);
    } catch (e) {
      return wikiFail(e);
    }
  });

  /** FB-146 (#272) `POST /wiki/review/:revision/loose-ends/fine?project=` `{count, confirm}`: “All fine”, confirmed once. */
  api.post('/wiki/review/:revision/loose-ends/fine', (req) => {
    const t = reviewTarget(req.query as { project?: string });
    const uid = (req.params as { revision: string }).revision;
    const b = (req.body ?? {}) as { count?: unknown; confirm?: unknown };
    if (typeof b.count !== 'number' || !Number.isSafeInteger(b.count) || b.count < 1)
      throw new AdminHttpError(400, 'INVALID', 'count is how many loose ends the list showed.');
    if (b.confirm !== true)
      throw new AdminHttpError(
        400,
        'CONFIRM',
        `Confirm that all ${b.count} loose ends are fine as they are.`,
      );
    try {
      const n = allFine(t.svc, t.slug, uid, b.count);
      return {
        closed: n,
        message: `${n} loose end${n === 1 ? '' : 's'} closed as fine: none will be raised again.`,
      };
    } catch (e) {
      return wikiFail(e);
    }
  });

  /** `POST /wiki/review/mark?project=` `{revisions}`: marks them reviewed. Changes no record of the wiki. */
  api.post('/wiki/review/mark', (req) => {
    const t = reviewTarget(req.query as { project?: string });
    const revs = revisionsOf((req.body as { revisions?: unknown } | undefined)?.revisions);
    try {
      const n = markReviewed(t.svc, t.slug, revs);
      return { marked: n, message: `Marked ${n} revision${n === 1 ? '' : 's'} reviewed.` };
    } catch (e) {
      return wikiFail(e);
    }
  });

  /**
   * `POST /wiki/review/mark-all?project=` `{filter, count, fingerprint, confirm: true}`: marks the filtered set
   * reviewed, as the owner confirmed it; refused if the set changed since (a revision arrived, or one was marked).
   */
  api.post('/wiki/review/mark-all', (req) => {
    const t = reviewTarget(req.query as { project?: string });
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
   * `GET /wiki/revert-preview?project=&revisions=r_…,r_…`: what reverting them (one, or several together) would
   * do now: what goes back, what overlaps a later edit (left as a question), and later work that depends on it. Nothing
   * is changed.
   */
  api.get('/wiki/revert-preview', (req) => {
    const q = req.query as { project?: string; revisions?: string };
    const t = reviewTarget(q);
    const revs = revisionsOf((q.revisions ?? '').split(',').filter(Boolean));
    try {
      return revertPreview(t.svc, t.slug, revs);
    } catch (e) {
      return wikiFail(e);
    }
  });

  /**
   * `POST /wiki/revisions/revert-together?project=` `{revisions}`: reverts several revisions as ONE revision by
   * the owner, all or none (newest first).
   */
  api.post('/wiki/revisions/revert-together', (req) => {
    const t = reviewTarget(req.query as { project?: string });
    writable();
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
