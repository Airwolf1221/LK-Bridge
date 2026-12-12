/**
 * I1 (ADR 0094, Part 2): agents sweep the repository for inconsistencies in free prose. Five tools, all on the
 * bridge's own data (the consistency world, the full-text index of the snapshots, the inconsistency tables): no
 * LegendKeeper request, no budget.
 *
 * - `inconsistency_sweep_queue` (read): the next subjects due for checking (never checked, or a passage changed since),
 *   with a cursor;
 * - `inconsistency_subject_context` (read): a subject's authority pages, every passage that mentions it, its retired
 *   descriptions, and the owner's decisions and earlier reports on it;
 * - `inconsistency_report` (write): one inconsistency, from evidence, deduplicated, capped per run;
 * - `inconsistency_mark_checked` (read): marks subjects checked at the digest read, so the queue moves on;
 * - `inconsistency_decisions` (read): the owner's decisions (not a conflict, not now, answered, fixed).
 *
 * I1.3 (ADR 0102): a report may cite any current-canon passage as a side (the page that withdraws or decides, wherever
 * it is), and may act on the owner's answer to a question (`answering`: the corrections the answer awaits, basis owner).
 *
 * No tool edits a page, decides or fixes, at any scope: the owner does, on the Inconsistencies page.
 *
 * I1.2 (ADR 0097): a report has a kind and a decided side with its basis (questions have their own cap); agents
 * declare retired descriptions (`inconsistency_declare_retired`, write) and find candidates by diffing an earlier
 * snapshot (`inconsistency_retired_candidates`, read); `inconsistency_prioritise` (read) puts subjects at the front;
 * `legacy_dates` (read) and `legacy_date_set_kind` (write) list the legacy era dates and set their kind of current canon.
 */
import * as z from 'zod';
import { BASES, InconsistencyError, REPORT_KINDS } from '../../inconsistencies/store.js';
import { legacyView, type LegacyDates } from '../../inconsistencies/legacy-scan.js';
import {
  CONTEXT_MAX,
  INCLUDABLE,
  MARK_MAX,
  QUEUE_MAX,
  type Inconsistencies,
} from '../../inconsistencies/service.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import {
  CONTEXT_MAX_CHARS,
  EXPLANATION_MAX_CHARS,
  QUESTION_MAX_CHARS,
  REPLACEMENT_TERM_MAX_CHARS,
  RETIRED_TERM_MAX_CHARS,
} from '../../inconsistencies/limits.js';
import { errorResult, projectArg, render, withProject, type ToolDeps } from './shape.js';

const subjectArg = z
  .string()
  .min(1)
  .max(300)
  .describe(
    'The subject: its key from the queue (page:<identity page id>, name:<key>, owner:<page id>), its identity page id, or its name; a current owner page (a polity, place, institution, event or conflict) by its page id, owner:<page id> or its name.',
  );
const runArg = z
  .string()
  .min(1)
  .max(64)
  .optional()
  .describe(
    'Your sweep run’s label (the per-run cap counts by it); default: your connection and today’s date.',
  );

const HINT: Readonly<Record<string, string>> = {
  REPORT_CAP_REACHED:
    'Stop reporting in this run: mark what you checked and tell the person how far you got.',
  DUPLICATE_REPORT:
    'Already reported or decided by the owner: do not report it again; move on (if the owner answered it, file its corrections with answering).',
  DUPLICATE_OF_RULE: 'The nightly retired-description check already reports it: move on.',
  DECIDED_BY_OWNER: 'The owner decided this passage: never report it again.',
  PASSAGE_NOT_FOUND:
    'Read inconsistency_subject_context again and use its passage ids (a page changed); a passage from another page: pass its pageId with it.',
  PASSAGE_NOT_CANON:
    'Cite only current canon (an Authoritative page outside the archives and governance pages, not a pre-rewrite section).',
  NOT_ANSWERED:
    'Read ownerAnswers in inconsistency_subject_context: only an answered question awaiting corrections is answered this way.',
  NOT_AWAITING:
    'Name only the losing passages the answer still awaits (ownerAnswers[].awaitingCorrection); the rest are corrected.',
  OTHER_SUBJECT: 'The answered question is about another subject: report under that subject.',
  SUBJECT_AMBIGUOUS: 'Pass the subject’s key (page:<id>) from the queue.',
  SUBJECT_NOT_FOUND: 'Take subjects from inconsistency_sweep_queue.',
  INVALID_CURSOR: 'Call inconsistency_sweep_queue without a cursor.',
  CONSISTENCY_NOT_CONFIGURED:
    'The pack’s consistency rules are not approved for this project; tell the person.',
  INCONSISTENCIES_UNAVAILABLE: 'The inconsistency sweep is not running on this bridge; tell the person.',
  QUESTION_CAP_REACHED:
    'Ask no more questions in this run: report what you can decide, mark what you checked.',
  SAME_PERSON: 'Two names of one person are no conflict: do not report it.',
  POSSIBLE_TOTAL:
    'Check whether one figure is the total of the other side’s; report again with notATotal: true only if both count the same thing.',
  NEWER_UNPROVEN:
    'Read the passages’ changedAt in inconsistency_subject_context; decide on another basis or ask a question.',
  VALID_UNPROVEN:
    'Read the passages’ dates in the context (valid, invalid, legacy); decide on another basis or ask.',
  CANON_DATE_UNPROVEN: 'Read the passages’ dates in the context; decide on another basis or ask.',
  CONSENSUS_UNPROVEN:
    'Consensus needs the decided side on two or more Authoritative pages, more than the losing side.',
  OWNER_UNPROVEN:
    'Basis owner: the decided side is on the subject’s authority pages; otherwise choose another basis or ask.',
  TERM_TOO_GENERIC: 'Retire the description itself, not a generic word.',
  TERM_IS_A_NAME:
    'A current page goes by that name: do not retire it. Retire the description itself, or ask the owner to rename the page first.',
  NOT_A_DROP_IN:
    'Leave replacementTerm out (or give a short name-like phrase) and put the account in explanation.',
  QUESTION_TOO_LONG: `Ask one sentence of at most ${QUESTION_MAX_CHARS} characters; put the background in context (at most ${CONTEXT_MAX_CHARS}) and the evidence in the passages.`,
  CONTEXT_TOO_LONG: `Keep context to ${CONTEXT_MAX_CHARS} characters: the passages carry the evidence, so name only what the owner needs to answer.`,
  BASIS_NOT_CANON: 'Name Authoritative pages of current canon as the basis.',
};

export function inconsistencyTools(deps: ToolDeps) {
  const call = (
    project: string | undefined,
    access: 'read' | 'write',
    fn: (s: Inconsistencies, projectId: string) => unknown,
  ) =>
    withProject(deps, project, access, async (pd) => {
      try {
        const s = pd.services?.inconsistencies;
        if (!s)
          throw new InconsistencyError(
            503,
            'INCONSISTENCIES_UNAVAILABLE',
            'The inconsistency sweep is not running.',
          );
        return render(await fn(s, pd.project.id), pd);
      } catch (e) {
        const code = (e as { code?: unknown }).code;
        if (e instanceof InconsistencyError || (e instanceof Error && e.name === 'ConsistencyError'))
          return errorResult(
            {
              code: typeof code === 'string' ? code : 'ERROR',
              message: e.message,
              ...((e as { details?: object }).details ?? {}),
              ...(typeof code === 'string' && HINT[code] ? { hint: HINT[code] } : {}),
            },
            pd,
          );
        throw e;
      }
    });
  // Listed as arkona_consistency is (CR-2026-11-R4, LD-01): while the APPROVED pack version has consistency rules, whose
  // attribution and scope the sweep reads.
  const packs = () => deps.services?.packs;
  const listed = () =>
    (packs()?.toolListed('arkona') ?? false) && packs()?.approvedRules('arkona')?.consistency !== undefined;
  const legacy = (): LegacyDates => {
    const l = deps.services?.legacyDates;
    if (!l)
      throw new InconsistencyError(
        503,
        'LEGACY_UNAVAILABLE',
        'The legacy-date scan is not running on this bridge.',
      );
    return l;
  };
  const who = (ctx: { principal?: { principalId: string; label: string } }) => {
    const p = ctx.principal;
    if (!p) throw new InconsistencyError(401, 'NO_PRINCIPAL', 'This connection has no identity to record.');
    return { principalId: p.principalId, label: p.label };
  };

  return [
    defineTool({
      name: 'inconsistency_sweep_queue',
      title: 'Inconsistency sweep: the next subjects due',
      access: 'read',
      listed,
      annotations: READ_ANNOTATIONS,
      description: `The next subjects (current Main CANON characters, the subjects of the owner's retired descriptions, and the owner pages that were prioritised or reported) due for an inconsistency check: never checked, or a passage that mentions them changed since they were last checked. Each with its key, its digest (pass it back to inconsistency_mark_checked), how many passages mention it and why it is due. Pages through every subject with cursor (nextCursor; null at the end). Read get_bridge_guide section "Inconsistency sweeps" first. LegendKeeper request cost is zero.`,
      inputSchema: z.object({
        project: projectArg,
        limit: z.number().int().min(1).max(QUEUE_MAX).default(10),
        cursor: z.string().max(2000).optional(),
      }),
      handler: (a) =>
        call(a.project, 'read', (s, p) =>
          s.queue(p, { limit: a.limit, ...(a.cursor ? { cursor: a.cursor } : {}) }),
        ),
    }),
    defineTool({
      name: 'inconsistency_subject_context',
      title: 'Inconsistency sweep: a subject’s context',
      access: 'read',
      listed,
      annotations: READ_ANNOTATIONS,
      description: `One subject's evidence: its authority pages (its identity page and those the owner named), its retired descriptions, every passage of its authority pages and every sentence elsewhere that names it (from the full-text index of the snapshots: page, lifecycle, section or field, excerpt and a passageId), the owner's answers to questions about it (ownerAnswers: they beat every other rule; file the corrections they await with inconsistency_report's answering), the owner's decisions on it ("Not a conflict" is never to be reported again; "Not now" only once its passages change) and earlier reports. Archived pages, the Legacy Canon Archive, the Design References and pre-rewrite sections are left out (counted in excluded) unless include asks. Paged (limit up to ${CONTEXT_MAX}, offset; nextOffset), quick at any offset. Narrow a large subject with page (one page's passages, by id or name), where (authority or elsewhere) or term (passages holding a word or phrase). LegendKeeper request cost is zero.`,
      inputSchema: z.object({
        project: projectArg,
        subject: subjectArg,
        limit: z.number().int().min(1).max(CONTEXT_MAX).default(200),
        offset: z.number().int().min(0).default(0),
        include: z.array(z.enum(INCLUDABLE)).max(4).optional(),
        page: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe('Only the passages on this page (its id or name).'),
        where: z
          .enum(['authority', 'elsewhere'])
          .optional()
          .describe('Only the authority pages’ passages, or only the rest.'),
        term: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe('Only the passages holding this word or phrase.'),
      }),
      handler: (a) =>
        call(a.project, 'read', (s, p) =>
          s.context(p, a.subject, {
            limit: a.limit,
            offset: a.offset,
            ...(a.include ? { include: a.include } : {}),
            ...(a.page ? { page: a.page } : {}),
            ...(a.where ? { where: a.where } : {}),
            ...(a.term ? { term: a.term } : {}),
          }),
        ),
    }),
    defineTool({
      name: 'inconsistency_report',
      title: 'Report an inconsistency',
      access: 'write',
      listed,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description: `Report ONE inconsistency for the owner's review, from evidence only, with the side you decided and the basis you decided it on. Kinds: "stale" (default; a passage behind the subject's authority page: name authorityPageId, the decided side on it, basis "owner" by default), "authority_outdated" (the authority page itself is behind), "internal" (one page against itself), "unowned" (a subject with no authority page), "question" (you cannot decide: name two or more passages with role "side" and the question; the owner answers on the pane; own cap INCONSISTENCY_QUESTIONS_PER_RUN_MAX). Bases, checked by the bridge: "newer" (by the passages' changedAt), "valid" (the decided side's dates read, the losing side's do not, or are legacy), "canon_date", "consensus" (two or more Authoritative pages), "owner". Decide in the guide's order: identity, valid dates, established over legacy, newer, consensus, else a question. Each passage by its passageId from inconsistency_subject_context, with its role ("decided" or "authority"; "losing" or "stale", carrying its suggested correction, the whole passage rewritten; "side" for a question, with a side label when several passages make one side). A side may be any current-canon passage, wherever it is (the page that withdraws or decides): pass its pageId with it when it is not in the subject's context. Never leave a side without a passage. The owner's answers beat every other rule: to file the corrections an answered question awaits (ownerAnswers), report kind "stale" with answering set to its item (basis owner), each losing passage with its correction. Refused: two names of one person (names), a figure that may be a total of the other side's (48,000 = 2 × 24,000) unless notATotal, a basis the evidence does not bear out, a duplicate, a passage the owner decided, and past the per-run cap (INCONSISTENCY_REPORTS_PER_RUN_MAX). It never changes a page. Your identity is recorded from your connection. LegendKeeper request cost is zero.`,
      inputSchema: z.object({
        project: projectArg,
        subject: subjectArg,
        aspect: z
          .string()
          .min(1)
          .max(120)
          .describe('What is described, briefly: "hair colour", "eye colour", "title".'),
        conflict: z
          .string()
          .min(1)
          .max(1000)
          .describe('What conflicts: what the stale passage says against the authority.'),
        reasoning: z
          .string()
          .min(1)
          .max(4000)
          .describe('Why the authority is right and the passage is stale, from the evidence.'),
        authorityPageId: z.string().min(1).max(64).optional(),
        kind: z.enum(REPORT_KINDS).default('stale'),
        basis: z
          .enum(BASES)
          .optional()
          .describe('What decided it (not for a question). Default for stale: owner; with answering: owner.'),
        answering: z
          .string()
          .min(4)
          .max(64)
          .optional()
          .describe(
            'The answered question (its item, ir:…, from ownerAnswers) this report files corrections for: the owner’s answer decides it.',
          ),
        question: z
          .string()
          .min(1)
          .max(2000)
          .optional()
          .describe(
            `A question: what the owner is asked, in ONE sentence of at most ${QUESTION_MAX_CHARS} characters (the sides are the options; never list them in it). Longer is refused with how to shorten it.`,
          ),
        context: z
          .string()
          .max(2000)
          .optional()
          .describe(
            `A question: what the owner needs to know to answer, at most ${CONTEXT_MAX_CHARS} characters (each side's passage is shown whole beside it). Longer is refused.`,
          ),
        names: z
          .tuple([z.string().min(1).max(200), z.string().min(1).max(200)])
          .optional()
          .describe(
            'A name conflict: the two names set against each other (refused when they are one person).',
          ),
        notATotal: z
          .boolean()
          .optional()
          .describe('The figures count the same thing (no total and its parts).'),
        passages: z
          .array(
            z.object({
              passageId: z.string().min(1).max(40),
              role: z.enum(['decided', 'losing', 'authority', 'stale', 'side']),
              correction: z
                .string()
                .max(4000)
                .optional()
                .describe(
                  'A losing passage: the passage rewritten as it should read (a question’s side: how it would read if the owner decides against it).',
                ),
              pageId: z
                .string()
                .min(1)
                .max(64)
                .optional()
                .describe(
                  'The page the passage is on, when it is not in the subject’s context (any current canon).',
                ),
              side: z
                .string()
                .min(1)
                .max(80)
                .optional()
                .describe('A question: the side this passage belongs to (one label per side).'),
            }),
          )
          .min(2)
          .max(20),
        run: runArg,
      }),
      handler: (a, ctx) =>
        call(a.project, 'write', async (s, p) => {
          const r = await s.report(p, who(ctx), {
            subject: a.subject,
            aspect: a.aspect,
            conflict: a.conflict,
            reasoning: a.reasoning,
            ...(a.authorityPageId ? { authorityPageId: a.authorityPageId } : {}),
            passages: a.passages,
            kind: a.kind,
            ...(a.basis ? { basis: a.basis } : {}),
            ...(a.question ? { question: a.question } : {}),
            ...(a.context ? { context: a.context } : {}),
            ...(a.names ? { names: a.names } : {}),
            ...(a.notATotal ? { notATotal: true } : {}),
            ...(a.run ? { run: a.run } : {}),
            ...(a.answering ? { answering: a.answering } : {}),
          });
          return {
            recorded: {
              id: r.id,
              subject: r.subject,
              aspect: r.aspect,
              kind: r.kind,
              basis: r.basis,
              run: r.run,
              state: r.state,
              ...(r.linkedItem ? { answering: r.linkedItem } : {}),
            },
            note: 'Recorded for the owner’s review on the Inconsistencies page; no page was changed.',
          };
        }),
    }),
    defineTool({
      name: 'inconsistency_mark_checked',
      title: 'Inconsistency sweep: mark subjects checked',
      access: 'read',
      listed,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: `Marks up to ${MARK_MAX} subjects checked, each at the digest you read (from the queue or the context), recording you and your run, so the queue moves on. A subject whose passages changed after you read them stays due (dueAgain). It changes no page and no report. LegendKeeper request cost is zero.`,
      inputSchema: z.object({
        project: projectArg,
        subjects: z
          .array(z.object({ subject: subjectArg, digest: z.string().min(1).max(40).optional() }))
          .min(1)
          .max(MARK_MAX),
        run: runArg,
      }),
      handler: (a, ctx) =>
        call(a.project, 'read', async (s, p) => ({
          marked: await s.markChecked(p, who(ctx), a.subjects, a.run),
        })),
    }),
    defineTool({
      name: 'inconsistency_decisions',
      title: 'Inconsistencies: the owner’s decisions',
      access: 'read',
      listed,
      annotations: READ_ANNOTATIONS,
      description:
        'The owner’s decisions on inconsistencies (the nightly rules’ findings and agents’ reports): intentional, shown as “Not a conflict” (both stand, with the owner’s note: never report it again, nor anything like it on the same passage), not_now (closed for now: report it again only once its passages change), answered (the owner answered a question: the owner’s words and the corrections it awaits; they beat every other rule) and fixed. Filter by subject (key or name) and decision. LegendKeeper request cost is zero.',
      inputSchema: z.object({
        project: projectArg,
        subject: z.string().min(1).max(300).optional(),
        decision: z
          .enum(['intentional', 'not_now', 'answered', 'dismissed', 'fixing', 'fixed', 'fix_failed'])
          .optional(),
      }),
      handler: (a) =>
        call(a.project, 'read', (s, p) =>
          s.agentDecisions(p, {
            ...(a.subject ? { subject: a.subject } : {}),
            ...(a.decision ? { decision: a.decision } : {}),
          }),
        ),
    }),
    defineTool({
      name: 'inconsistency_declare_retired',
      title: 'Declare a retired description',
      access: 'write',
      listed,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description: `Declare a description of a subject retired (I1.2): the subject, the retired terms ("blonde", "blue-violet eyes"), what replaces them (replacementTerm: a drop-in that can stand where the term stood, the only text a Fix substitutes; explanation: what replaced it, for reading), and your basis: the Authoritative pages that now say otherwise, and what changed on them. Declare one whenever you rewrite a subject's description, so the nightly audit finds every page still using the old terms. Recorded with your identity; the owner lists, edits, disables or removes it on the Inconsistencies page. Terms on the stoplist (RETIRED_TERM_STOPLIST) or shorter than RETIRED_TERM_MIN_LENGTH are refused, and so is a term that is the name or an alias of a current page (TERM_IS_A_NAME). It changes no page. LegendKeeper request cost is zero.`,
      inputSchema: z.object({
        project: projectArg,
        subject: subjectArg,
        terms: z.array(z.string().min(1).max(RETIRED_TERM_MAX_CHARS)).min(1).max(20),
        replacementTerm: z
          .string()
          .max(REPLACEMENT_TERM_MAX_CHARS)
          .optional()
          .describe(
            'A drop-in that can stand where the retired term stood, word for word ("copper-auburn", "Mehrana al-Azraq", "Qishen"): at most 4 words, no sentence punctuation. The ONLY text a Fix substitutes. Leave it out when nothing can stand in the term’s place.',
          ),
        explanation: z
          .string()
          .max(EXPLANATION_MAX_CHARS)
          .optional()
          .describe(
            'What replaced the terms, for the owner and agents (a sentence or two). Never pasted into prose.',
          ),
        replacement: z
          .string()
          .max(EXPLANATION_MAX_CHARS)
          .optional()
          .describe(
            'Before I1.4: one field for both. Read as explanation (and as replacementTerm when it is a drop-in).',
          ),
        basis: z.object({
          pages: z.array(z.string().min(1).max(64)).min(1).max(10),
          change: z.string().min(1).max(1000).describe('What changed on those pages (the rewrite).'),
        }),
        aliases: z.array(z.string().min(1).max(200)).max(20).optional(),
      }),
      handler: (a, ctx) =>
        call(a.project, 'write', async (s, p) => {
          const d = await s.declareRetired(p, who(ctx), {
            subject: a.subject,
            terms: a.terms,
            ...(a.replacementTerm !== undefined ? { replacementTerm: a.replacementTerm } : {}),
            ...(a.explanation !== undefined ? { explanation: a.explanation } : {}),
            ...(a.replacement !== undefined ? { replacement: a.replacement } : {}),
            basis: a.basis,
            ...(a.aliases ? { aliases: a.aliases } : {}),
          });
          return {
            declared: {
              id: d.id,
              subject: d.subject,
              terms: d.terms,
              replacementTerm: d.replacementTerm,
              explanation: d.explanation,
              basis: d.basis,
            },
            note: 'Recorded; the nightly audit finds what still uses the terms. No page was changed.',
          };
        }),
    }),
    defineTool({
      name: 'inconsistency_retired_candidates',
      title: 'Retired-description candidates',
      access: 'read',
      listed,
      annotations: READ_ANNOTATIONS,
      description: `Candidates for retired descriptions of a subject: the words an earlier snapshot of its authority pages used that they no longer use (whole sentences gone, and their words nowhere on the pages now), past the stoplist. since: an ISO date (the newest snapshot at or before it); default the earliest kept. Declare the real ones with inconsistency_declare_retired. LegendKeeper request cost is zero.`,
      inputSchema: z.object({
        project: projectArg,
        subject: subjectArg,
        since: z.string().max(40).optional(),
      }),
      handler: (a) =>
        call(a.project, 'read', (s, p) =>
          s.retiredCandidates(p, a.subject, a.since ? { since: a.since } : {}),
        ),
    }),
    defineTool({
      name: 'inconsistency_prioritise',
      title: 'Inconsistency sweep: put subjects first',
      access: 'read',
      listed,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: `Puts up to ${MARK_MAX} subjects at the front of the sweep queue (until they are next marked checked), with why: a subject whose authority you just rewrote, or one the person asked about. A current owner page (a polity, place, institution, event or conflict) can be prioritised as well as a character: it then joins the queue. It changes no page. LegendKeeper request cost is zero.`,
      inputSchema: z.object({
        project: projectArg,
        subjects: z.array(subjectArg).min(1).max(MARK_MAX),
        reason: z.string().max(500).default(''),
      }),
      handler: (a, ctx) =>
        call(a.project, 'read', async (s, p) => ({
          prioritised: await s.prioritise(p, a.subjects, a.reason, who(ctx)),
        })),
    }),
    defineTool({
      name: 'legacy_dates',
      title: 'Legacy era dates in current canon',
      access: 'read',
      listed,
      annotations: READ_ANNOTATIONS,
      description: `The legacy era dates (1E–4E, the archive's eras) still standing on current-canon pages: each with its passage, its conversion through the calendar engine (LEGACY_ERA_MAP; an ambiguous one with its candidates), the canon check against the nearest current date (match, mismatch), and its kind: "provenance" (where a text came from: the clean-up's) or "claim" (when something happened: a suggestion the owner accepts on the Inconsistencies page). Filter by kind and state. Set one's kind with legacy_date_set_kind. LegendKeeper request cost is zero.`,
      inputSchema: z.object({
        project: projectArg,
        kind: z.enum(['provenance', 'claim']).optional(),
        state: z.enum(['open', 'accepted', 'rejected', 'fixing', 'gone', 'all']).default('open'),
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      }),
      handler: (a) =>
        call(a.project, 'read', async (_s, p) => {
          const l = legacy();
          if (l.scannedAt(p) === null) await l.scan(p);
          l.settle(p);
          const rows = l.rows(p, {
            ...(a.kind ? { kind: a.kind } : {}),
            ...(a.state === 'all' ? {} : { states: a.state === 'open' ? ['open', 'fix_failed'] : [a.state] }),
          });
          return {
            dates: rows.slice(a.offset, a.offset + a.limit).map(legacyView),
            total: rows.length,
            nextOffset: a.offset + a.limit < rows.length ? a.offset + a.limit : null,
          };
        }),
    }),
    defineTool({
      name: 'legacy_date_set_kind',
      title: 'Reclassify a legacy date',
      access: 'write',
      listed,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        'Reclassifies one legacy era date as "provenance" (where a text came from: the clean-up removes or archives it) or "claim" (when something happened: the owner is offered its conversion), with your reason. Kept across scans, recorded with your identity. It changes no page. LegendKeeper request cost is zero.',
      inputSchema: z.object({
        project: projectArg,
        key: z.string().min(1).max(40),
        kind: z.enum(['provenance', 'claim']),
        reason: z.string().min(1).max(1000),
      }),
      handler: (a, ctx) =>
        call(a.project, 'write', (_s, p) =>
          legacyView(legacy().reclassify(p, a.key, a.kind, a.reason, who(ctx).principalId)),
        ),
    }),
  ];
}
