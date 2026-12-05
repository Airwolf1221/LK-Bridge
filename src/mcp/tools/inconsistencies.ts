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
 * - `inconsistency_decisions` (read): the owner's decisions (intentional, dismissed, fixed), never reported again.
 *
 * No tool edits a page, decides or fixes, at any scope: the owner does, on the Inconsistencies page.
 */
import * as z from 'zod';
import { InconsistencyError } from '../../inconsistencies/store.js';
import {
  CONTEXT_MAX,
  INCLUDABLE,
  MARK_MAX,
  QUEUE_MAX,
  type Inconsistencies,
} from '../../inconsistencies/service.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { errorResult, projectArg, render, withProject, type ToolDeps } from './shape.js';

const subjectArg = z
  .string()
  .min(1)
  .max(300)
  .describe(
    'The subject: its key from the queue (page:<identity page id>, name:<key>), its identity page id, or its name.',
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
  DUPLICATE_REPORT: 'Already reported or decided by the owner: do not report it again; move on.',
  DUPLICATE_OF_RULE: 'The nightly retired-description check already reports it: move on.',
  DECIDED_BY_OWNER: 'The owner decided this passage: never report it again.',
  PASSAGE_NOT_FOUND: 'Read inconsistency_subject_context again and use its passage ids (a page changed).',
  SUBJECT_AMBIGUOUS: 'Pass the subject’s key (page:<id>) from the queue.',
  SUBJECT_NOT_FOUND: 'Take subjects from inconsistency_sweep_queue.',
  INVALID_CURSOR: 'Call inconsistency_sweep_queue without a cursor.',
  CONSISTENCY_NOT_CONFIGURED:
    'The pack’s consistency rules are not approved for this project; tell the person.',
  INCONSISTENCIES_UNAVAILABLE: 'The inconsistency sweep is not running on this bridge; tell the person.',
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
      description: `The next subjects (current Main CANON characters, and the subjects of the owner's retired descriptions) due for an inconsistency check: never checked, or a passage that mentions them changed since they were last checked. Each with its key, its digest (pass it back to inconsistency_mark_checked), how many passages mention it and why it is due. Pages through every subject with cursor (nextCursor; null at the end). Read get_bridge_guide section "Inconsistency sweeps" first. LegendKeeper request cost is zero.`,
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
      description: `One subject's evidence: its authority pages (its identity page and those the owner named), its retired descriptions, every passage of its authority pages and every sentence elsewhere that names it (from the full-text index of the snapshots: page, lifecycle, section or field, excerpt and a passageId), the owner's decisions on it (intentional and dismissed items are never to be reported again) and earlier reports. Archived pages, the Legacy Canon Archive, the Design References and pre-rewrite sections are left out (counted in excluded) unless include asks. Paged (limit up to ${CONTEXT_MAX}, offset; nextOffset). LegendKeeper request cost is zero.`,
      inputSchema: z.object({
        project: projectArg,
        subject: subjectArg,
        limit: z.number().int().min(1).max(CONTEXT_MAX).default(200),
        offset: z.number().int().min(0).default(0),
        include: z.array(z.enum(INCLUDABLE)).max(4).optional(),
      }),
      handler: (a) =>
        call(a.project, 'read', (s, p) =>
          s.context(p, a.subject, {
            limit: a.limit,
            offset: a.offset,
            ...(a.include ? { include: a.include } : {}),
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
      description: `Report ONE inconsistency for the owner's review, from evidence only: the subject, the aspect described ("hair colour"), what conflicts, your reasoning, the authority page, and the passages involved by their passageId from inconsistency_subject_context, each with its role: at least one "authority" passage (on the authority page, which is Authoritative) and at least one "stale" passage carrying its suggested correction (the whole passage rewritten). Recorded beside the pages; it never changes a page (no tool fixes: the owner fixes, or marks it intentional, on the Inconsistencies page). Refused when it matches an open, intentional or dismissed item (the same stale passages and aspect), a passage the owner decided, or one the retired-description check already reports; and past the per-run cap (INCONSISTENCY_REPORTS_PER_RUN_MAX). Your identity is recorded from your connection. LegendKeeper request cost is zero.`,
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
        authorityPageId: z.string().min(1).max(64),
        passages: z
          .array(
            z.object({
              passageId: z.string().min(1).max(40),
              role: z.enum(['authority', 'stale']),
              correction: z
                .string()
                .max(4000)
                .optional()
                .describe('A stale passage only: the passage rewritten as it should read.'),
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
            authorityPageId: a.authorityPageId,
            passages: a.passages,
            ...(a.run ? { run: a.run } : {}),
          });
          return {
            recorded: { id: r.id, subject: r.subject, aspect: r.aspect, run: r.run, state: r.state },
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
        'The owner’s decisions on inconsistencies (the nightly rules’ findings and agents’ reports): intentional (with the owner’s note: never report it again, nor anything like it on the same passage), dismissed (never report it again) and fixed. Filter by subject (key or name) and decision. LegendKeeper request cost is zero.',
      inputSchema: z.object({
        project: projectArg,
        subject: z.string().min(1).max(300).optional(),
        decision: z.enum(['intentional', 'dismissed', 'fixed']).optional(),
      }),
      handler: (a) =>
        call(a.project, 'read', (s, p) =>
          s.agentDecisions(p, {
            ...(a.subject ? { subject: a.subject } : {}),
            ...(a.decision ? { decision: a.decision } : {}),
          }),
        ),
    }),
  ];
}
