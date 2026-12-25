/**
 * W3a (ADR 0113; design 5D): the wiki's write tools. Every change is a revision: one tool call is wrapped in a revision
 * of its own and applied at once, or added to a draft the agent opened (`wiki_revision`), previewed and applied as one.
 * Results are short: the revision, what it changed in words, and the project's budget line.
 *
 * While the wiki is a shadow of LegendKeeper it refuses every write from agents. W4f (ADR 0135): there is one wiki (the
 * trial wiki of W3a is gone), so no tool takes a choice of wiki.
 *
 * Authors are recorded on each revision: `mcp:<connection>/<profile>` for an agent, `owner` for the dashboard.
 */
import * as z from 'zod';
import type { McpToolContext, McpToolProvider } from '../server.js';
import { Dashes, replaceDashes } from '../../wiki/dashes.js';
import { refsIn, type SplitFollowUp, type WikiService } from '../../wiki/service.js';
import type { WikiCalendar } from '../../wiki/dates.js';
import { EVENT_TITLE_UNDATED, opSchema, type ApplyResult } from '../../wiki/revisions.js';
import { recurringSpecSchema } from '../../wiki/recurring.js';
import { AGENT_BIN_MAX, binImages, binPreview } from '../../wiki/images/bin.js';
import { WikiError } from '../../wiki/store.js';
import {
  mayChangeDraft,
  openDrafts,
  takeoversOf,
  touchDraft,
  type Asker,
  type ConnectionGone,
} from '../../wiki/holders.js';
import { stripMarks, withReadMarks } from '../../wiki/read-marks.js';
import { defineTool } from './define.js';
import { legendKeeperSentences } from './lk-draft-access.js';
import { errorResult, projectArg, render, withProject, type ToolDeps } from './shape.js';
import { dateOf, wikiCall, type Ctx } from './wiki.js';
import type { WikiMode } from '../../wiki/mode.js';
import { enrichmentTopic, TYPES_GUIDE, typesTopic } from '../../wiki/schema-guide.js';
import { NAME_KINDS } from '../../wiki/name-kind.js';
import { normName } from '../../wiki/checks/names.js';
import { wikiFictionTools } from './wiki-fiction.js';
import { wikiEnrichmentTool } from './wiki-enrichment.js';
import { wikiSweepTool } from './wiki-sweep.js';
import { wikiCollectionTool } from './wiki-collection.js';
import { wikiTimelineTool } from './wiki-timeline.js';
import { wikiMapTool } from './wiki-map.js';
import { wikiFeedbackTool } from './wiki-feedback.js';
import { wikiTypeTool } from './wiki-type.js';
import { isForm, LONG_PERIOD_NOTE } from '../../wiki/period-heading.js';

const operationGuide = [
  'For add or replace, give each operation as an object with op and its arguments. ? marks optional arguments. List names and lives from earliest to latest.',
  ...opSchema.options.map(({ shape }) => {
    const args = Object.entries<z.ZodType>(shape)
      .filter(([key]) => key !== 'op')
      .map(([key, field]) => key + (field.isOptional() ? '?' : ''));
    return `${shape.op.value} {${args.join(', ')}}`;
  }),
].join('\n');

export const SHADOW_REFUSAL =
  'The wiki is a shadow of LegendKeeper: it takes no writes from agents until the owner switches it to primary.';

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const ref = (what: string) => z.string().min(1).max(300).describe(what);
const date = (what: string, max = 100) => z.string().min(1).max(max).describe(what);

const revisionArg = ref(
  'A draft revision (r_…) from wiki_revision open: the change is added to it instead of applied at once.',
).optional();
/** TOOL-5: files a change applied at once under a workstream (an enrichment run's, so it raises no checks). */
const workstreamArg = ref('A workstream (w_…) to file it under.').optional();
const summaryArg = z
  .string()
  .min(1)
  .max(300)
  .optional()
  .describe('What the change is, in a few words (shown on the Review page).');

const markdownEdit = z.object({
  document: ref('The document (d_…) the Markdown edits, as wiki_read gave it.'),
  markdown: z
    .string()
    .min(1)
    .max(400_000)
    .describe(
      'Annotated Markdown as wiki_read gives it: keep each block’s anchor line <!-- b_… --> on the block it names (an edit); a block written without one is new (an insert); in a section edit a block whose anchor is missing is deleted; a new order moves blocks. Mentions [[Entity|words]] by name or uid; fact references {{f_…|…}} keep the fact (the value is regenerated).',
    ),
  section: ref(
    'A heading block (b_…): the Markdown replaces its section whole (blocks of it left out are deleted). The document’s own uid: the whole document.',
  ).optional(),
  block: ref('The block the Markdown replaces, when it is one block written without its anchor.').optional(),
  after: ref('Where new blocks go when no anchor in the Markdown places them: after this block.').optional(),
  before: ref('… or before this block.').optional(),
  // WRITE-6 (issue #304): a heading swapped for a passage, or a passage for a heading, is refused without it.
  allowTypeChange: z.boolean().optional().describe('Heading may become passage, or back.'),
});

/** W3b (ADR 0114): how each proper name in the prose is resolved (the names check). */
const namesArg = z
  .array(
    z
      .object({
        name: z.string().min(1).max(200).describe('The name as the prose writes it.'),
        entity: ref('Link it to this entity (uid, address or name): its words become mentions.').optional(),
        stub: z
          .string()
          .min(1)
          .max(60)
          .optional()
          .describe(
            'Make it a new stub of this type (character, place, …), in the same revision, and link it.',
          ),
        notEntity: z
          .string()
          .min(1)
          .max(300)
          .optional()
          .describe(
            'It is not an entity: why. Remembered for the wiki, unless an entity holds the name: then it settles this revision only.',
          ),
        blocks: z
          .array(z.string().regex(/^b_[0-9a-z]{16}(?:[ \t]*@\d+)?$/))
          .min(1)
          .max(500)
          .optional()
          .describe(
            'With entity or stub: blocks whose words already hold the name, linked in place (nothing else in them changes).',
          ),
      })
      .strict(),
  )
  .max(100)
  .optional()
  .describe(
    'Every proper name in prose you add or change must be a mention, or resolved here: entity (link), stub (a new entity, linked) or notEntity (with the reason). A preview lists the names still open, with the entities each might be.',
  );

const valueArg = z
  .union([
    z.string().min(1).max(2000),
    z.number(),
    z.object({ entity: ref('An entity by uid, address or name.') }).strict(),
    z
      .object({
        date: date(
          'A date in the world’s calendar. For a duration with an unknown end, write “ongoing from A, confirmed through B”.',
          240,
        ),
      })
      .strict(),
    z.object({ enum: z.string().min(1) }).strict(),
    z
      .object({ recurring: z.union([z.string().min(1).max(200), recurringSpecSchema]) })
      .strict()
      .describe(
        'A recurring date in words or parts. For multi-year cycles use every=year, interval ≥ 2, optional anchorYear (KCY), month id and day. Leave out a day (or weekday) that is not known.',
      ),
  ])
  .describe('Text, a number, {entity}, {date}, {enum} or {recurring}.');

const factArg = z
  .object({
    fact: ref('An existing fact (f_…) to change or retract; absent: a new fact.').optional(),
    property: z.string().min(1).max(60).optional().describe('The field (a new fact needs it).'),
    value: valueArg.optional(),
    nameKind: z
      .enum(NAME_KINDS)
      .nullable()
      .optional()
      .describe('Name facts only. Set from evidence, or null to clear.'),
    role: z.string().min(1).max(200).nullable().optional(),
    start: date('When it began to hold.').nullable().optional(),
    end: date('When it stopped holding.').nullable().optional(),
    status: z.enum(['established', 'deduction', 'unresolved']).optional(),
    sources: z.array(ref('A fact a deduction follows from.')).max(20).optional(),
    rulings: z
      .array(ref('A ruling (ru_…) recorded with wiki_ruling.'))
      .max(20)
      .optional()
      .describe('The owner’s rulings the change rests on (an image’s authority needs one).'),
    point: ref(
      'The unresolved point (u_…) an unresolved fact cites: what is not established (wiki_entity lists its points).',
    )
      .nullable()
      .optional(),
    pointText: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe('Or record a new unresolved point on the entity with these words, and cite it.'),
    question: ref(
      'Before points: a question (q_…) an unresolved fact waited on. It cites the point the question is about (one is recorded with its words if it has none). Prefer point.',
    )
      .nullable()
      .optional(),
    note: z.string().min(1).max(500).nullable().optional(),
    side: z
      .union([z.string().min(1).max(200), z.object({ entity: ref('The side as an entity.') }).strict()])
      .nullable()
      .optional()
      .describe(
        'A participant’s side: words, or {entity}; null removes it. With role attacker, defender or mediator.',
      ),
    retract: z.literal(true).optional().describe('Retract the fact (it stays in history).'),
  })
  .strict();

/** The author recorded on a revision an agent makes. */
export function authorOf(ctx: McpToolContext | undefined): string {
  if (ctx?.principal) return `mcp:${ctx.principal.label}/${ctx.principal.profile}`;
  if (ctx?.caller) return `mcp:${ctx.caller.label ?? ctx.caller.clientId}`;
  return 'mcp';
}

/** W4c.5 (ADR 0126): who made a revision and with which tool, for Review. */
export function authorshipOf(ctx: McpToolContext | undefined) {
  const principalId = ctx?.principal?.principalId ?? ctx?.caller?.principalId;
  return {
    author: authorOf(ctx),
    ...(principalId ? { principalId } : {}),
    ...(ctx?.tool ? { tool: ctx.tool } : {}),
  };
}

/** W3b.2, TOOL-10 (brief #343): names still unlinked; a one-step link with wiki_edit needs the blocks. */
export const ALSO_UNLINKED_NOTE =
  'Information only, not refused: these names were in the block’s words before and are still not linked. Where entities lists the entity a name already finds, link it in one step: wiki_edit with names: [{name, entity}] and blocks: [the block]; without blocks it links nothing.';

/** TOOL-10 (brief #343): the operations that can, on their own, change nothing (and then make no revision). */
const MAY_CHANGE_NOTHING: ReadonlySet<string> = new Set([
  'resolve_name',
  'change_collection',
  'change_map',
  'change_feature',
  'change_timeline',
  'change_field',
  'change_type',
]);

const CHANGES_SHOWN = 12;
/** WRITE-1 (ADR 0164): the new marks a write's answer gives, at most. */
const MARKS_SHOWN = 100;
// FB-081, FB-093: keep recorded and withdrawn points visible in long revisions.
function shownChanges(changes: string[], limit: number) {
  return changes.filter((line, i) => i < limit || /^(Recorded|Withdrew) point u_/.test(line));
}

export function wikiWriteTools(
  deps: ToolDeps,
  wiki: () => WikiService | null,
  o: { mode?: WikiMode; sweepCap?: () => number; enrichmentCap?: () => number } = {},
): McpToolProvider[] {
  // W3b (ADR 0114): in primary the wiki holds the canon and takes the writes; in shadow they are refused.
  const primary = o.mode === 'primary';
  // TOOL-9 (brief #342, ADR 0170): a draft is its connection's; one whose connection was removed may be taken over.
  const gone: ConnectionGone = (id) => deps.principalNames?.([id]).get(id)?.type === 'removed';
  const askerOf = (ctx: McpToolContext | undefined): Asker => ({
    author: authorOf(ctx),
    principalId: authorshipOf(ctx).principalId,
  });
  // WRITE-1 (ADR 0164): a uid may come with its read's mark (`f_…@48213`); the call's operations are based on what
  // was read at that mark (src/wiki/read-marks.ts).
  const write = (a: { project?: string | undefined }, fn: (c: Ctx) => unknown) => {
    const marks = stripMarks(a);
    return primary
      ? wikiCall(deps, wiki, a.project, (c) => withReadMarks(marks, () => fn(c)), { access: 'write' })
      : withProject(deps, a.project, 'write', (pd) =>
          errorResult({ code: 'WIKI_SHADOW', message: SHADOW_REFUSAL }, pd),
        );
  };

  /** W4b.1: a read by a write tool (the wiki, the only one). */
  const readWritten = (a: { project?: string | undefined }, fn: (c: Ctx) => unknown) => {
    stripMarks(a);
    return wikiCall(deps, wiki, a.project, fn, { access: 'read' });
  };

  /** Applies operations at once (a revision of their own), or adds them to a draft. */
  const run = (
    c: Ctx,
    ctx: McpToolContext | undefined,
    ops: readonly unknown[],
    o: { revision?: string | undefined; summary?: string | undefined; workstream?: string | undefined },
  ) => {
    if (o.revision && o.workstream)
      throw new WikiError(
        'INVALID',
        'A draft keeps the workstream it was opened with: leave workstream out.',
      );
    if (o.revision) {
      c.svc.revisionOf(c.slug, o.revision);
      mayChangeDraft(c.svc, c.slug, o.revision, askerOf(ctx), { action: 'add to', gone });
      const had = new Set(c.svc.draftRefs(o.revision).map((r) => r.ref));
      const n = c.svc.addOperations(o.revision, ops, {
        principalId: authorshipOf(ctx).principalId,
        guardTypes: true,
      });
      touchDraft(c.svc, c.slug, o.revision, askerOf(ctx));
      // W3b amendment: what this call created, by the local ref later calls in the draft can name it by.
      const made = Object.fromEntries(Object.entries(n.refs).filter(([r]) => !had.has(r)));
      return {
        revision: o.revision,
        added: ops.length,
        operations: n.operations,
        ...(n.newTags ? { newTags: n.newTags } : {}),
        ...(Object.keys(made).length ? { refs: made } : {}),
        ...longPeriodOf(c, ops),
        applied: false,
        next: 'name what it created by its ref (or its name) in later calls with this revision; then wiki_revision preview, then apply',
      };
    }
    const who = {
      ...authorshipOf(ctx),
      ...(o.summary ? { summary: o.summary } : {}),
      ...(o.workstream ? { workstream: o.workstream } : {}),
    };
    // TOOL-10 (brief #343): a link that links nothing, or a collection, map, timeline or type change that changes
    // nothing, makes no revision: tried first, keeping nothing, and answered applied: false. Other operations (a
    // ruling, a contest settled, a point) change something even where Review has no words for it, so always apply.
    if (ops.length && ops.every((x) => MAY_CHANGE_NOTHING.has((x as { op?: string }).op ?? ''))) {
      if (c.svc.changesNothing(c.slug, who, ops))
        return {
          applied: false,
          changes: [],
          why: ops.every((x) => (x as { op?: string }).op === 'resolve_name')
            ? 'Nothing was linked: the names are not in the words of the blocks given (give blocks: the passages that hold them), or are linked already. No revision was made.'
            : 'It changes nothing: what was sent is what is there already. No revision was made.',
        };
    }
    const r = c.svc.edit(
      c.slug,
      who,
      ops,
      // WRITE-6 (issue #304): an agent's edit swapping a heading for a passage, or back, by mistake is refused.
      true,
    );
    return { ...applied(c, r), ...longPeriodOf(c, ops) };
  };

  /**
   * UI-4, part 5 (ADR 0134): a nudge, never a refusal. An image's undated period longer than a form is saved, and the
   * answer says in a line that it will not group pictures.
   */
  const longPeriodOf = (c: Ctx, ops: readonly unknown[]) => {
    const long = ops.some((o) => {
      const op = o as {
        op?: unknown;
        property?: unknown;
        fact?: unknown;
        value?: unknown;
        start?: unknown;
        end?: unknown;
      };
      const text = (op.value as { text?: unknown } | undefined)?.text;
      if (op.op !== 'set_fact' || typeof text !== 'string' || isForm(text)) return false;
      let stored: { property: string; start_date: string | null; end_date: string | null } | null = null;
      try {
        if (typeof op.fact === 'string' && /^f_/.test(op.fact)) stored = c.svc.store.fact(op.fact);
      } catch {
        stored = null; // Not a stored fact (the edit says so itself).
      }
      if ((op.property ?? stored?.property) !== 'period') return false;
      const start = op.start !== undefined ? op.start : stored?.start_date;
      const end = op.end !== undefined ? op.end : stored?.end_date;
      return start == null && end == null;
    });
    return long ? { periodNote: LONG_PERIOD_NOTE } : {};
  };

  const applied = (c: Ctx, r: ApplyResult) => {
    const v = c.svc.revisionInWords(r.revision);
    const restored = c.svc.revertInWords(r);
    const changes = shownChanges(v.changes, CHANGES_SHOWN);
    return {
      revision: r.revision,
      ...(r.newTags ? { newTags: r.newTags } : {}),
      applied: true,
      state: v.state,
      housekeeping: v.housekeeping,
      ...(restored ? { restored } : {}),
      // W4a (ADR 0119, L3): a revert of several together is one revision; these are what it reverted.
      ...(r.revert?.together ? { revertedTogether: r.revert.together } : {}),
      ...(findingsBesideOverlaps(r).length
        ? {
            findings: findingsBesideOverlaps(r).map((f) => ({ finding: f.uid, kind: f.kind, text: f.text })),
            findingsNote:
              'Live checks found these after it applied: put them right with another revision, or ask the owner.',
          }
        : {}),
      ...(r.resolved?.length ? { resolvedFindings: r.resolved.map((f) => f.uid) } : {}),
      ...overlapsOf(r),
      ...alsoUnlinkedOf(r),
      ...toLinkOf(c.svc.splitFollowUpOf(r.revision)),
      changes,
      ...(v.changes.length > changes.length ? { more: v.changes.length - changes.length } : {}),
      ...(Object.keys(r.refs).length ? { created: r.refs } : {}),
      ...(r.revert?.questions.length ? { questions: r.revert.questions } : {}),
      // W4h (ADR 0147, FB-062): the questions the reverted revision asked: withdrawn, or kept because answered.
      ...(r.revert?.withdrawn?.length ? { questionsWithdrawn: r.revert.withdrawn } : {}),
      ...(r.revert?.notWithdrawn?.length ? { questionsKept: r.revert.notWithdrawn.map((q) => q.why) } : {}),
      ...newMarks(c, r.revision),
      revert: `wiki_revert ${r.revision} undoes it`,
    };
  };

  /**
   * WRITE-1 (ADR 0164): the marks of what an applied write changed, so the author's next edit from the same read is
   * not refused because of its own last one.
   */
  const newMarks = (c: Ctx, revision: string) => {
    const m = c.svc.marksOf(revision);
    if (!m.marks.length) return {};
    const shown = m.marks.slice(0, MARKS_SHOWN);
    return {
      marks: shown,
      ...(m.marks.length > shown.length ? { moreMarks: m.marks.length - shown.length } : {}),
      // TOOL-11: shorter (it was about 40 tokens on every write); wiki_guide topic markdown says how an anchor's @N works.
      marksNote: `Editing again from the same read: anchor these <!-- b_… @${m.mark} --> (compared with what they say now).`,
    };
  };

  /**
   * W5a (ADR 0133, FB-014): the entities a draft creates (its own and those of this call's operations), by `$ref`, which
   * a `[[$ref|words]]` mention may name; FB-141: each with its name, by which a mention may name it too (a first life
   * none: it shares its person's name).
   */
  const entityLocals = (c: Ctx, revision: string | undefined, ops: readonly unknown[] = []) => {
    const out = new Map<string, string | null>();
    if (revision)
      for (const r of c.svc.draftRefs(revision))
        if (r.kind === 'entity') out.set(r.ref, r.type === 'incarnation' ? null : (r.name ?? null));
    for (const o of ops) {
      const x = o as { op?: string; ref?: string; firstLife?: string; name?: string; type?: string };
      if (x.op !== 'create_entity') continue;
      if (x.ref) out.set(x.ref, x.type === 'incarnation' ? null : (x.name ?? null));
      if (x.firstLife) out.set(x.firstLife, null);
    }
    return out;
  };

  /**
   * An entity by uid, address or name; in a draft (W3b amendment) also one an earlier call in the same draft created,
   * named by its `$ref` or its name.
   */
  const entityOf = (c: Ctx, x: string, revision?: string) => {
    if (!revision && x.startsWith('$'))
      throw new WikiError(
        'INVALID',
        `${x} is a local ref: it means something only inside the draft that made it (give revision).`,
      );
    // FB-141: as a Markdown mention finds it: an existing uid or address first, a name the draft and the wiki share
    // refused as ambiguous.
    return c.svc.resolveInDraft(c.slug, x, revision ? entityLocals(c, revision) : undefined);
  };
  /** A document by uid; in a draft also one created earlier in it (its `$ref`). */
  const documentOf = (c: Ctx, x: string, revision?: string) => {
    if (revision && x.startsWith('$')) {
      if (c.svc.draftRefs(revision).some((r) => r.ref === x && r.kind === 'document')) return x;
      throw new WikiError('NOT_FOUND', `This draft has made no document ${x}.`);
    }
    return x;
  };
  /** A local ref no operation of the draft uses yet, from a name (`$salahad-desert`, `$salahad-desert-2`, …). */
  const freshRef = (c: Ctx, revision: string | undefined, name: string, taken: Set<string>) => {
    const base =
      '$' +
      (name
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, '-')
        .replace(/^-+|-+$/gu, '')
        .slice(0, 40) || 'new');
    if (revision) for (const r of c.svc.draftRefs(revision)) taken.add(r.ref);
    let ref = base;
    for (let n = 2; taken.has(ref); n++) ref = `${base}-${n}`;
    taken.add(ref);
    return ref;
  };
  const dateSpec = (c: Ctx, x: string | null | undefined) =>
    x === undefined ? undefined : x === null ? null : dateOf(c.svc, c.slug, x);
  const value = (c: Ctx, v: z.infer<typeof valueArg>, revision?: string) =>
    typeof v === 'string'
      ? { text: v }
      : typeof v === 'number'
        ? { number: v }
        : 'entity' in v
          ? { entity: entityOf(c, v.entity, revision) }
          : 'date' in v
            ? { date: dateOf(c.svc, c.slug, v.date) }
            : 'recurring' in v
              ? { recurring: v.recurring }
              : { enum: v.enum };

  /**
   * W5a (FB-018): raw operations take the value forms wiki_set_facts takes: a value written as text or a number, and a
   * date in words (`{date: "Jehet 3rd, 3A 91"}`, a start or end in words) are read here into the forms the store keeps.
   */
  const DATED = new Set(['start', 'end', 'nameStart']);
  const rawOps = (c: Ctx, ops: readonly unknown[]): unknown[] =>
    ops.map((o) => {
      if (!o || typeof o !== 'object' || Array.isArray(o)) return o;
      const x = { ...(o as Record<string, unknown>) };
      for (const k of Object.keys(x))
        if (DATED.has(k) && typeof x[k] === 'string') x[k] = dateOf(c.svc, c.slug, x[k]);
      if ('value' in x) {
        const v = x.value;
        if (typeof v === 'string') x.value = { text: v };
        else if (typeof v === 'number') x.value = { number: v };
        else if (v && typeof v === 'object' && 'date' in v && typeof v.date === 'string')
          x.value = { date: dateOf(c.svc, c.slug, (v as { date: string }).date) };
      }
      return x;
    });

  /**
   * FB-039: an end known only to come before a date (“before Umbaeos 10th, 4A 303”: a reign ended by the state's end) is
   * an end that fell somewhere between the start and that date: as of a date after it the fact no longer holds; between,
   * it possibly does. Never the bound itself as the end. It needs the start.
   */
  const endWords = (
    startText: string | null | undefined,
    endText: string | null | undefined,
    stored?: { fact: string; start: string | null },
  ) => {
    const m = typeof endText === 'string' ? /^\s*(?:before|by|no later than)\s+(.+)$/iu.exec(endText) : null;
    if (!m) return endText;
    // W4h (ADR 0147, FB-068): on an existing fact, a call that sends no start reads the end against the stored one.
    const start = typeof startText === 'string' ? startText : stored?.start;
    if (typeof start !== 'string')
      throw new WikiError(
        'INVALID',
        `An end “${endText}” needs the start${stored ? `, and ${stored.fact} has none` : ''}: it is read as ending somewhere between the start and ${m[1]}. Give start, or write the end as “between A and ${m[1]}”.`,
      );
    return `between ${start} and ${m[1]}`;
  };
  /** FB-068: the start an existing fact holds, in words (none for a new fact, or a draft's `$ref`). */
  const storedStart = (c: Ctx, fact: string | undefined) => {
    if (!fact || !/^f_/.test(fact)) return undefined;
    const row = c.svc.store.fact(fact);
    return { fact, start: row.start_date ? c.svc.factView(row).start : null };
  };

  const factOps = (c: Ctx, subject: string, facts: z.infer<typeof factArg>[], revision?: string) => {
    const taken = new Set<string>();
    return facts.flatMap((f): unknown[] => {
      if (f.retract) {
        if (!f.fact) throw new WikiError('INVALID', 'Retracting needs the fact (f_…).');
        // W4g (ADR 0136, FB-044): the fact must be the entity's (or its person's, or one of its lives').
        return [{ op: 'retract_fact', fact: f.fact, of: subject }];
      }
      const start = dateSpec(c, f.start);
      const end = dateSpec(
        c,
        endWords(f.start, f.end, f.start === undefined ? storedStart(c, f.fact) : undefined),
      );
      // W4c.6 (ADR 0127): a new unresolved point, recorded in the same revision and cited.
      const point = f.pointText ? freshRef(c, revision, 'point', taken) : undefined;
      const recorded = f.pointText
        ? [
            {
              op: 'record_point',
              ref: point,
              entity:
                f.fact && /^f_/.test(f.fact)
                  ? c.svc.store.uidOf('entity', c.svc.store.fact(f.fact).subject_id)
                  : subject,
              text: f.pointText,
              ...(f.fact ? { items: [f.fact] } : {}),
            },
          ]
        : [];
      return [
        ...recorded,
        {
          op: 'set_fact',
          ...(f.fact ? { fact: f.fact, of: subject } : { subject }),
          ...(f.property ? { property: f.property } : {}),
          ...(f.value !== undefined ? { value: value(c, f.value, revision) } : {}),
          ...(f.nameKind !== undefined ? { nameKind: f.nameKind } : {}),
          ...(f.role !== undefined ? { role: f.role } : {}),
          ...(start !== undefined ? { start } : {}),
          ...(end !== undefined ? { end } : {}),
          ...(f.status ? { status: f.status } : {}),
          ...(f.sources ? { sources: f.sources } : {}),
          // TOOL-10 (brief #343): the ruling an image's authority must cite, as the refusal says.
          ...(f.rulings ? { rulings: f.rulings } : {}),
          ...(point ? { point } : f.point !== undefined ? { point: f.point } : {}),
          ...(f.question !== undefined && !point && f.point === undefined ? { question: f.question } : {}),
          ...(f.note !== undefined ? { note: f.note } : {}),
          ...(f.side !== undefined
            ? {
                side:
                  f.side === null
                    ? null
                    : typeof f.side === 'string'
                      ? { text: f.side }
                      : { entity: entityOf(c, f.side.entity, revision) },
              }
            : {}),
        },
      ];
    });
  };

  /**
   * W4d.1 (ADR 0128, item 4; BR-004, BR-014): new blocks get local refs no other operation of the revision uses: those
   * of the draft (`revision`), and those of the other edits and operations of the same call (`taken`, shared).
   */

  const markdownOps = (
    c: Ctx,
    e: z.infer<typeof markdownEdit>,
    revision?: string,
    taken: Set<string> = new Set(),
    also: readonly unknown[] = [],
    asRead = true,
  ) => {
    if (revision) for (const r of c.svc.draftRefsUsed(revision)) taken.add(r);
    const plan = c.svc.planMarkdown(
      c.slug,
      {
        document: e.document,
        markdown: e.markdown,
        ...(e.section !== undefined ? { section: e.section } : {}),
        ...(e.block !== undefined ? { block: e.block } : {}),
        ...(e.after !== undefined ? { after: e.after } : {}),
        ...(e.before !== undefined ? { before: e.before } : {}),
      },
      taken,
      entityLocals(c, revision, also),
      // WRITE-1 (ADR 0164): the agent's text is compared with what it read; a description is written whole (below).
      asRead,
    );
    // WRITE-6 (issue #304): the edit's own say-so that a heading may become a passage, or a passage a heading.
    if (!e.allowTypeChange) return plan;
    return {
      ...plan,
      ops: plan.ops.map((o) => (o.op === 'edit_block' ? { ...o, allowTypeChange: true } : o)),
    };
  };

  /** W3b: the names' resolve_name operations (and a stub's create_entity before it). */
  const nameOps = (
    c: Ctx,
    names: z.infer<typeof namesArg>,
    revision?: string,
    taken = new Set<string>(),
  ): unknown[] =>
    (names ?? []).flatMap((n): unknown[] => {
      const chosen = [n.entity, n.stub, n.notEntity].filter((x) => x !== undefined).length;
      if (chosen !== 1)
        throw new WikiError('INVALID', `Name “${n.name}”: give exactly one of entity, stub or notEntity.`);
      if (n.notEntity !== undefined) {
        if (n.blocks) throw new WikiError('INVALID', `Name “${n.name}”: blocks go with entity or stub.`);
        return [{ op: 'resolve_name', name: n.name, notEntity: n.notEntity }];
      }
      const inPlace = n.blocks ? { blocks: n.blocks } : {};
      if (n.stub !== undefined) {
        const ref = freshRef(c, revision, n.name, taken);
        return [
          { op: 'create_entity', ref, type: n.stub, name: n.name },
          { op: 'resolve_name', name: n.name, entity: ref, ...inPlace },
        ];
      }
      return [{ op: 'resolve_name', name: n.name, entity: entityOf(c, n.entity!, revision), ...inPlace }];
    });

  /** W3b: what a preview says of the names still open and the findings the checks would raise. */
  const previewChecks = (r: ApplyResult) => ({
    ...(r.names?.length
      ? {
          namesToResolve: r.names.map((n) => ({
            name: n.name,
            sentence: n.sentence,
            ...(n.candidates.length ? { mayBe: n.candidates } : {}),
          })),
        }
      : {}),
    ...alsoUnlinkedOf(r),
    ...(findingsBesideOverlaps(r).length
      ? { findings: findingsBesideOverlaps(r).map((f) => `${f.kind}: ${f.text}`) }
      : {}),
    ...overlapsOf(r),
  });

  /**
   * TOOL-11: an overlap is said once. The overlap finding the live checks raise for an overlapWarning (the same words)
   * is left out of findings, and the warning carries its uid as `finding`.
   */
  const overlapFinding = (r: ApplyResult, text: string) =>
    r.findings?.find((f) => f.kind === 'overlap' && f.text === text);
  const findingsBesideOverlaps = (r: ApplyResult) =>
    (r.findings ?? []).filter((f) => !(f.kind === 'overlap' && r.overlaps?.some((o) => o.text === f.text)));

  /** W4d.1 (ADR 0128, item 5): one-at-a-time facts left overlapping: a warning, never a refusal. */
  const overlapsOf = (r: ApplyResult) => ({
    ...(r.replacements ? { replacements: r.replacements } : {}),
    ...(r.overlaps?.length
      ? {
          overlapWarnings: r.overlaps.map((o) => {
            const f = overlapFinding(r, o.text);
            return { facts: o.facts, days: o.days, text: o.text, ...(f?.uid ? { finding: f.uid } : {}) };
          }),
        }
      : {}),
    // WRITE-2: a document or question named for a page merged away, put on the page that survives.
    ...(r.followed?.length ? { followedMerge: r.followed.map((f) => f.words) } : {}),
    // FB-146 (issue #271): a correction's loose ends: work through saysOld, read dependsOn.
    ...(r.looseEnds ? { looseEnds: r.looseEnds } : {}),
    // TOOL-3: a rename's other half: the life the person's name was borne in (or the life's person), or why not.
    ...(r.lifeNames?.length ? { lifeNames: r.lifeNames.map((n) => n.words) } : {}),
    // MERGE-1: a span's own first or last date, folded into it by a merge of events.
    ...(r.spanFolds?.length ? { datesKeptOnce: r.spanFolds } : {}),
    // WRITE-5: what cited a retracted fact, moved to its twin or named to check.
    ...(r.retractions?.length ? { retractions: r.retractions } : {}),
    // W4h (ADR 0147, FB-060): a name whose words a longer name of the same call took, never a refusal.
    ...(r.taken?.length
      ? { namesTaken: r.taken.map((t) => `“${t.name}” in ${t.block}: taken by “${t.by}” in the same call`) }
      : {}),
    ...namesSaid(r),
  });

  /**
   * FB-137: what the names phase did besides: the names the bridge linked to the one entity their block already links
   * (rule 4), the names given an entity that linked nothing (rule 1: never said to be linked), and the “not an entity”
   * that held for this revision only because an entity holds the name (rule 3).
   */
  const namesSaid = (r: ApplyResult) => ({
    ...(r.linkedByBridge?.length
      ? {
          linkedByBridge: r.linkedByBridge
            .slice(0, 30)
            .map((l) => `“${l.name}” in ${l.block}: linked to ${l.entity}, which the block already links`),
        }
      : {}),
    ...(r.notLinked?.length
      ? {
          notLinked: r.notLinked.map(
            (l) =>
              `“${l.name}” was not linked to ${l.entity}: it is not in plain words in the prose this revision adds or changes (to link words already there, give blocks)`,
          ),
        }
      : {}),
    ...(r.notEntityOnce?.length
      ? {
          notEntityOnce: r.notEntityOnce.map(
            (n) =>
              `“${n.name}”: for this revision only: ${n.holder.name} (${n.holder.uid}, ${n.holder.type}) holds this name`,
          ),
        }
      : {}),
  });

  /** W3b.2: after a split, the mentions and unlinked text that name the new entity, to link in a later edit. */
  const toLinkOf = (list: readonly SplitFollowUp[] | undefined) =>
    list?.length
      ? {
          toLink: list.map((x) => ({
            entity: x.entity,
            name: x.name,
            mentionsOf: `${x.left.name} (${x.left.uid}) whose words name ${x.name}: ${x.mentions.length}`,
            mentions: x.mentions,
            unlinkedText: x.unlinkedText,
            ...(x.truncated ? { more: 'more unlinked text than shown: wiki_impact lists it' } : {}),
          })),
          toLinkNote:
            'After the split: these mentions still point at the entity the document left, and this text names the new entity without a link. Re-point or link them in a later edit (wiki_edit; [[New name|words]]).',
        }
      : {};

  /** W3b.2: names already in an edited block's words and still unlinked: information, never refused. */
  const alsoUnlinkedOf = (r: ApplyResult) =>
    r.alsoUnlinked?.length
      ? {
          alsoUnlinked: r.alsoUnlinked.slice(0, 20).map((a) => ({
            block: a.block,
            names: a.names,
            ...(a.entities?.length ? { entities: a.entities } : {}),
          })),
          alsoUnlinkedNote: ALSO_UNLINKED_NOTE,
        }
      : {};

  const revision = defineTool({
    name: 'wiki_revision',
    title: 'A revision of the wiki: open, add, preview, apply',
    access: 'write',
    // TOOL-11: names is explained in full on wiki_edit.
    briefArgs: {
      names:
        'Every proper name in prose you add must be a mention, or resolved here: entity, stub or notEntity, each as wiki_edit’s names explains.',
    },
    description:
      'A revision groups changes so they apply together or not at all. action open (summary, workstream) gives a draft; add puts operations or annotated Markdown edits in it (each checked as it is added; the other write tools take revision too, and return the $ref of what they create, which later calls in the draft can name, as can its name); remove takes operation index out, replace puts operations in its place; preview says in words what it would do, what it would change and what depends on it, keeping nothing; apply applies it (refused, naming the one block or fact and showing it now, if another change touched what it read); abandon gives it up; show reads any revision (a draft: its operations, numbered; none: your drafts). A draft is its connection’s (takeOver). A single change needs none of this: the write tools apply it at once. Operations lists each with its arguments.',
    inputSchema: z.object({
      action: z.enum(['open', 'add', 'remove', 'replace', 'preview', 'apply', 'abandon', 'show']),
      revision: ref('The revision (r_…); every action but open.').optional(),
      index: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe('remove, replace: the operation’s number, as show lists them (from 1).'),
      summary: summaryArg,
      workstream: ref('A workstream (w_…) the revision belongs to (open).').optional(),
      operations: z.array(z.record(z.string(), z.unknown())).max(500).optional().describe(operationGuide),
      markdown: z.array(markdownEdit).max(50).optional().describe('Annotated Markdown edits (add).'),
      names: namesArg,
      takeOver: z
        .literal(true)
        .optional()
        .describe(
          'add, remove, replace, apply, abandon: carry on another connection’s draft, untouched for a day or whose connection was removed (recorded on it). Anyone may show and preview a draft.',
        ),
      project: projectArg,
    }),
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      takes: {
        open: ['summary', 'workstream'],
        add: ['revision', 'operations', 'markdown', 'names', 'takeOver'],
        remove: ['revision', 'index', 'takeOver'],
        replace: ['revision', 'index', 'operations', 'takeOver'],
        preview: ['revision'],
        apply: ['revision', 'takeOver'],
        abandon: ['revision', 'takeOver'],
        show: ['revision'],
      },
    },
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        if (a.action === 'open') {
          const r = c.svc.openRevision(c.slug, {
            ...authorshipOf(ctx),
            ...(a.summary ? { summary: a.summary } : {}),
            ...(a.workstream ? { workstream: a.workstream } : {}),
          });
          return { revision: r, state: 'draft', next: 'add operations or markdown, then preview and apply' };
        }
        // TOOL-9: a draft lost when the chat was shortened: show without a revision lists this connection's open drafts.
        if (a.action === 'show' && !a.revision)
          return {
            ...openDrafts(c.svc, c.slug, authorshipOf(ctx).principalId),
            next: 'show one with its revision',
          };
        if (!a.revision) throw new WikiError('INVALID', `${a.action} needs the revision (r_…).`);
        const rev = c.svc.revisionOf(c.slug, a.revision);
        // TOOL-9 (ADR 0170): only the draft's connection (or the owner) changes or ends it; takeOver for a stale one.
        const verbs = {
          add: 'add to',
          remove: 'change',
          replace: 'change',
          apply: 'apply',
          abandon: 'abandon',
        };
        const held =
          a.action in verbs
            ? mayChangeDraft(c.svc, c.slug, a.revision, askerOf(ctx), {
                action: verbs[a.action as keyof typeof verbs],
                takeOver: a.takeOver,
                gone,
              })
            : {};
        const took = held.takenOver ? { takenOver: held.takenOver } : {};
        const touched = <T>(x: T): T => {
          touchDraft(c.svc, c.slug, a.revision!, askerOf(ctx));
          return x;
        };
        switch (a.action) {
          case 'add': {
            const taken = refsIn(a.operations ?? []);
            const ops = [
              ...rawOps(c, a.operations ?? []),
              ...(a.markdown ?? []).flatMap(
                (e) => markdownOps(c, e, a.revision, taken, a.operations ?? []).ops,
              ),
              ...nameOps(c, a.names, a.revision),
            ];
            if (!ops.length) throw new WikiError('INVALID', 'Nothing to add: give operations or markdown.');
            const had = new Set(c.svc.draftRefs(a.revision).map((r) => r.ref));
            const n = c.svc.addOperations(a.revision, ops, {
              principalId: authorshipOf(ctx).principalId,
              guardTypes: true,
            });
            const made = Object.fromEntries(Object.entries(n.refs).filter(([r]) => !had.has(r)));
            return touched({
              revision: a.revision,
              added: ops.length,
              operations: n.operations,
              ...(n.newTags ? { newTags: n.newTags } : {}),
              ...(Object.keys(made).length ? { refs: made } : {}),
              ...took,
            });
          }
          case 'remove':
          case 'replace': {
            if (a.index === undefined)
              throw new WikiError(
                'INVALID',
                `${a.action} needs index (the operation’s number, as show lists them).`,
              );
            if (a.action === 'replace' && !a.operations?.length)
              throw new WikiError('INVALID', 'replace needs operations: what goes in the operation’s place.');
            const n = c.svc.changeOperation(
              c.slug,
              a.revision,
              a.index,
              a.action === 'remove' ? null : rawOps(c, a.operations!),
              authorshipOf(ctx).principalId,
              true,
            );
            return touched({
              revision: a.revision,
              [a.action === 'remove' ? 'removed' : 'replaced']: a.index,
              operations: n.operations,
              now: c.svc.operationsInWords(a.revision),
              // FB-040: a draft that already failed may be repaired a step at a time; what still fails is said.
              ...(n.stillFails ? { stillFails: n.stillFails } : {}),
              ...took,
            });
          }
          case 'preview': {
            const p = c.svc.previewInWords(a.revision);
            const wouldChange = shownChanges(p.changes, 40);
            return {
              revision: a.revision,
              operations: p.operations ?? [],
              wouldChange,
              ...(p.changes.length > wouldChange.length
                ? { more: p.changes.length - wouldChange.length }
                : {}),
              housekeeping: p.housekeeping,
              dependsOnIt: p.impact,
              ...(Object.keys(p.result.refs).length
                ? {
                    created: p.result.refs,
                    uids: 'the uids apply will make: they were chosen as each operation was added',
                  }
                : {}),
              ...(p.result.newTags ? { newTags: p.result.newTags } : {}),
              ...previewChecks(p.result),
              ...toLinkOf(p.toLink),
              // W4g (ADR 0136, FB-047): each block as it will be stored, read back from the stored form.
              ...(p.stored?.length
                ? {
                    asStored: p.stored.slice(0, 20),
                    ...(p.stored.length > 20 ? { asStoredMore: p.stored.length - 20 } : {}),
                  }
                : {}),
              kept: 'nothing (a preview)',
            };
          }
          case 'apply':
            return { ...applied(c, c.svc.apply(a.revision, authorshipOf(ctx).principalId)), ...took };
          case 'abandon':
            c.svc.abandon(c.slug, a.revision);
            return { revision: a.revision, state: 'abandoned', ...took };
          case 'show': {
            const v = c.svc.revisionInWords(a.revision);
            const changes = shownChanges(v.changes, 40);
            const takeovers = takeoversOf(c.svc, rev);
            return {
              ...v,
              ...(takeovers.length ? { takenOver: takeovers } : {}),
              ...(v.state === 'draft' ? { next: 'preview says what the operations would change' } : {}),
              changes,
              ...(v.changes.length > changes.length ? { more: v.changes.length - changes.length } : {}),
            };
          }
        }
        return null;
      }),
  });

  const edit = defineTool({
    name: 'wiki_edit',
    title: 'Edit a wiki document as annotated Markdown or change tags',
    access: 'write',
    description:
      'Edits a document by sending back annotated Markdown as wiki_read gave it: one block, a run of blocks, a section (section: its heading) or the whole document (section: the document). Kept anchors are edits, blocks without one inserts, a new order moves, and in a section edit a left-out block is deleted. A mention names its entity by any name it has had; a name that means more than one entity, or none, is refused with the candidates (write the uid). To link names only, leave markdown out and give names with blocks. To write a description, give entity and description text, or give description as the entity and markdown as its whole text (at most 1,000 characters). documentOrder sets an entity’s document order or returns it to automatic, only when the owner asked. Applied at once as a revision of its own unless revision is given.',
    inputSchema: markdownEdit.extend({
      // R2.2 (ADR 0152): a description is named by its entity instead.
      document: markdownEdit.shape.document.optional(),
      // W4h (ADR 0147, FB-066): optional when names are given, so a call may only link names in place.
      markdown: markdownEdit.shape.markdown.optional(),
      entity: ref('The entity whose description or tags to change.').optional(),
      description: z
        .string()
        .min(1)
        .max(400000)
        .optional()
        .describe(
          'With entity, the whole description as Markdown. Alternatively give the entity here and the text in markdown. One to three sentences, at most 1,000 characters.',
        ),
      tags: z
        .object({
          add: z.array(z.string().trim().min(1)).optional(),
          remove: z.array(z.string().trim().min(1)).optional(),
        })
        .strict()
        .optional()
        .describe('With entity, add or remove loose groupings. Check wiki_search tags first.'),
      documentOrder: z
        .object({
          entity: ref('The entity whose documents these are.'),
          documents: z
            .array(ref('A document (d_…).'))
            .min(1)
            .max(500)
            .optional()
            .describe('Every live document of the entity, in the order the owner gave.'),
          automatic: z
            .literal(true)
            .optional()
            .describe('Back to the automatic order (a Core document first, then A–Z).'),
        })
        .optional()
        .describe(
          'Only when the owner asked for it in this conversation: the order of an entity’s documents (its page’s tabs), set by hand or returned to automatic.',
        ),
      names: namesArg,
      summary: summaryArg,
      revision: revisionArg,
      workstream: workstreamArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        if (a.tags) {
          if (
            !a.entity ||
            a.document ||
            a.markdown !== undefined ||
            a.description !== undefined ||
            a.documentOrder ||
            a.names
          )
            throw new WikiError('INVALID', 'Give tags with entity alone.');
          const entity = entityOf(c, a.entity, a.revision);
          const ops = [
            ...(a.tags.add ?? []).map((tag) => ({ op: 'add_tag', entity, tag })),
            ...(a.tags.remove ?? []).map((tag) => ({ op: 'remove_tag', entity, tag })),
          ];
          if (!ops.length) throw new WikiError('INVALID', 'Give tags to add or remove.');
          return run(c, ctx, ops, a);
        }
        if (
          a.entity !== undefined &&
          (a.description === undefined || a.markdown !== undefined || a.document !== undefined)
        )
          throw new WikiError('INVALID', 'With entity, give the description text in description alone.');
        const description = a.entity ?? a.description;
        const markdown = a.entity !== undefined ? a.description : a.markdown;
        if (a.document)
          for (const n of a.names ?? [])
            for (const uid of n.blocks ?? []) {
              const b = c.svc.store.block(uid);
              const doc = c.svc.store.document(b.document_id);
              if (doc.deleted || b.deleted || doc.wiki_id !== c.svc.wiki(c.slug).id)
                throw new WikiError('NOT_FOUND', `No block ${uid}.`);
              if (doc.uid !== a.document)
                throw new WikiError(
                  'INVALID',
                  `Block ${uid} belongs to “${doc.name}” (${doc.uid}). Choose a block in ${a.document}.`,
                );
            }
        const names = nameOps(c, a.names, a.revision);
        // R2.2 (ADR 0152, part 8): document order, on the owner's instruction only.
        const order = a.documentOrder
          ? [
              {
                op: 'order_documents',
                entity: entityOf(c, a.documentOrder.entity, a.revision),
                ...(a.documentOrder.documents ? { documents: a.documentOrder.documents } : {}),
                ...(a.documentOrder.automatic ? { automatic: true } : {}),
              },
            ]
          : [];
        if (description !== undefined && a.document !== undefined)
          throw new WikiError('INVALID', 'Give document or description, not both.');
        if (markdown === undefined) {
          if (!names.length && !order.length)
            throw new WikiError(
              'INVALID',
              'Give markdown (the document’s blocks as wiki_read gave them), or names with blocks to link names in place.',
            );
          const done = run(c, ctx, [...order, ...names], a);
          return {
            ...done,
            ...(order.length || done.applied === false
              ? {}
              : { note: 'No Markdown: only the names were applied.' }),
          };
        }
        // R2.2 (ADR 0152, part 8): a description, written whole; made (its own kind of document) when it has none.
        if (description !== undefined) {
          const who = entityOf(c, description, a.revision);
          const had = who.startsWith('$')
            ? undefined
            : c.svc.db
                .prepare<[string], { uid: string }>(
                  `SELECT d.uid FROM documents d JOIN entities e ON e.id = d.entity_id
                    WHERE e.uid = ? AND d.kind = 'description' AND d.deleted = 0`,
                )
                .get(who);
          if (had) {
            // A description is sent whole, without anchors: it is not text read with wiki_read.
            const plan = markdownOps(
              c,
              { document: had.uid, section: had.uid, markdown },
              a.revision,
              new Set(),
              [],
              false,
            );
            return run(c, ctx, [...plan.ops, ...order, ...names], a);
          }
          const taken = new Set<string>();
          const doc = freshRef(c, a.revision, 'description', taken);
          const ops: unknown[] = [
            { op: 'create_document', ref: doc, entity: who, name: 'Description', description: true },
            ...c.svc.planMarkdownNew(
              c.slug,
              doc,
              markdown,
              `${doc.slice(1)}_`,
              entityLocals(c, a.revision, []),
            ).ops,
          ];
          return run(c, ctx, [...ops, ...order, ...names], a);
        }
        if (a.document === undefined)
          throw new WikiError('INVALID', 'Name the document (d_…), or the entity whose description this is.');
        const plan = markdownOps(c, { ...a, document: a.document, markdown }, a.revision);
        if (plan.ops.length === 0) {
          if (!names.length)
            return {
              applied: false,
              changes: [],
              note: 'Nothing changed: the Markdown says what the document already says.',
            };
          // W4h (ADR 0147, FB-066): names are never dropped because the Markdown changed nothing.
          return {
            ...run(c, ctx, names, a),
            note: 'The Markdown said what the document already says; the names were applied.',
          };
        }
        return {
          planned: {
            edited: plan.edited.length,
            inserted: plan.inserted,
            deleted: plan.deleted.length,
            moved: plan.moved.length,
            unchanged: plan.unchanged,
          },
          ...run(c, ctx, [...plan.ops, ...order, ...names], a),
        };
      }),
  });

  const setFacts = defineTool({
    name: 'wiki_set_facts',
    title: 'Set facts of a wiki entity',
    access: 'write',
    description:
      'Sets, changes or retracts facts of one entity: each with its property, value (text, number, {entity}, {date}, or {recurring}: “every year on Azah 16th”, “every 13 years in Azah”, or “every year in Azah” when the day is not known), role (and a participant’s side: words or {entity}), the dates it holds from and until, and its canon (established, a deduction citing its sources, or unresolved citing an unresolved point: point, or pointText to record one). Dates are written in the world’s calendar. Applied at once unless revision is given.',
    inputSchema: z.object({
      entity: ref('The entity (uid, address or name) the new facts are about.'),
      facts: z.array(factArg).min(1).max(100),
      summary: summaryArg,
      revision: revisionArg,
      workstream: workstreamArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => run(c, ctx, factOps(c, entityOf(c, a.entity, a.revision), a.facts, a.revision), a)),
  });

  const create = defineTool({
    name: 'wiki_create',
    title: 'Create a wiki entity',
    access: 'write',
    // TOOL-11: explained in full on wiki_set_facts and wiki_edit; listed here without the repeat.
    briefArgs: {
      facts: 'The facts, each as wiki_set_facts’ facts takes them (it explains every field).',
      names:
        'Every proper name in prose you add must be a mention, or resolved here: entity, stub or notEntity, each as wiki_edit’s names explains.',
    },
    description:
      'Creates an entity of a type (character, place, polity, event, …) with its name (and when it was first so called), optionally its description (what it is, in one to three sentences), facts and documents (each written as annotated Markdown without anchors). A character gets its first life. Applied at once unless revision is given; created gives the new uids.',
    inputSchema: z.strictObject({
      type: z.string().min(1).max(60),
      name: z.string().min(1).max(300),
      image: ref(
        'For a map: its approved_reference base image. This records that the image depicts the new map.',
      ).optional(),
      place: ref('For a map with an image: the place it shows.').optional(),
      places: z
        .array(ref('A place the map shows.'))
        .optional()
        .describe('For a map with an image, main place first.'),
      nameFrom: date('When it was first so called.').optional(),
      person: ref('For an incarnation: the person (a character) it is a life of.').optional(),
      facts: z.array(factArg).max(100).optional(),
      documents: z
        .array(z.object({ name: z.string().min(1).max(200), markdown: z.string().max(400_000).optional() }))
        .max(20)
        .optional(),
      description: z
        .string()
        .min(1)
        .max(4000)
        .optional()
        .describe(
          'What it is, in one to three sentences (at most 1,000 characters), as annotated Markdown without anchors, written from canon only (wiki_guide topic descriptions).',
        ),
      distinct: z
        .boolean()
        .optional()
        .describe(
          'It is a different entity from an existing one with the same or a nearly identical name (otherwise such a name is refused, naming the existing entity).',
        ),
      names: namesArg,
      summary: summaryArg,
      revision: revisionArg,
      workstream: workstreamArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        const taken = new Set<string>();
        const me = freshRef(c, a.revision, a.name, taken);
        const ops: unknown[] = [
          {
            op: 'create_entity',
            ref: me,
            type: a.type,
            name: a.name,
            ...(a.nameFrom ? { nameStart: dateOf(c.svc, c.slug, a.nameFrom) } : {}),
            ...(a.person ? { person: entityOf(c, a.person, a.revision) } : {}),
            ...(a.distinct ? { distinct: true } : {}),
          },
          ...factOps(c, me, a.facts ?? [], a.revision),
        ];
        if (a.place && a.places) throw new WikiError('INVALID', 'Give either place or places.');
        if ((a.image || a.place || a.places) && a.type !== 'map')
          throw new WikiError('INVALID', 'Only a map takes image, place or places.');
        if ((a.place || a.places) && !a.image)
          throw new WikiError('INVALID', 'Give the image with the place when starting a map.');
        if (a.image) {
          const image = entityOf(c, a.image, a.revision);
          // A new entity cannot already be the subject depicted by the chosen image.
          ops.push(
            { op: 'link', from: image, property: 'depicts', to: me },
            {
              op: 'create_map',
              map: me,
              image,
              places: (a.places ?? (a.place ? [a.place] : [])).map((p) => entityOf(c, p, a.revision)),
            },
          );
        }
        // R2.2 (ADR 0152, part 8): its description, its own kind of document.
        if (a.description?.trim()) {
          const doc = freshRef(c, a.revision, `${a.name} description`, taken);
          ops.push(
            { op: 'create_document', ref: doc, entity: me, name: 'Description', description: true },
            ...c.svc.planMarkdownNew(
              c.slug,
              doc,
              a.description,
              `${doc.slice(1)}_d_`,
              entityLocals(c, a.revision, ops),
            ).ops,
          );
        }
        (a.documents ?? []).forEach((d, i) => {
          const doc = freshRef(c, a.revision, `${a.name} ${d.name}`, taken);
          ops.push({ op: 'create_document', ref: doc, entity: me, name: d.name });
          if (d.markdown?.trim())
            ops.push(
              ...c.svc.planMarkdownNew(
                c.slug,
                doc,
                d.markdown,
                `${doc.slice(1)}_${i}_`,
                entityLocals(c, a.revision, ops),
              ).ops,
            );
        });
        ops.push(...nameOps(c, a.names, a.revision, taken));
        const result = run(c, ctx, ops, a);
        return a.type === 'map' && !a.image
          ? {
              ...result,
              mapNote:
                'This entity has no map yet. Once applied, use wiki_map action start with map, image (an approved reference depicting it) and optional places.',
            }
          : result;
      }),
  });

  const rename = defineTool({
    name: 'wiki_rename',
    title: 'Rename a wiki entity from a date, or a document',
    access: 'write',
    description:
      'Gives an entity a new name from a date in the world (entity, name, from): the name in use ends there and nothing earlier is rewritten (its old names still find it). retrospective: true for a name others gave later (a posthumous regnal number, “Mehrana I al-Khalid”): dated from when it came into use, never a name lived under, ending none. correction: true corrects the current name in place, for a name that was never an in-world name (an imported page title, a typo): no from, no new name, the old words kept as neither a former name nor an alias; a real change of name still needs from. An image’s or an event’s name is a catalogue title: no from, no name history; the old title becomes an alias. Or renames a document (document, name): a title, not dated. Applied at once unless revision is given.',
    inputSchema: z.object({
      entity: ref('The entity (uid, address or name).').optional(),
      document: ref('Or the document (d_…, or a $ref made earlier in the draft) to retitle.').optional(),
      name: z.string().min(1).max(300),
      nameKind: z.enum(NAME_KINDS).optional(),
      from: date('An entity: when the new name begins (in the world’s calendar).').optional(),
      retrospective: z
        .literal(true)
        .optional()
        .describe('An entity: a name given later by others, never lived under (W4d.3).'),
      correction: z
        .literal(true)
        .optional()
        .describe(
          'An entity: corrects the current name in place (never an in-world name: an imported page title, a typo). Not with from or retrospective (FB-133).',
        ),
      summary: summaryArg,
      revision: revisionArg,
      workstream: workstreamArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        if ((a.entity === undefined) === (a.document === undefined))
          throw new WikiError(
            'INVALID',
            'Rename either an entity (entity, name, from) or a document (document, name).',
          );
        if (a.document !== undefined && a.nameKind)
          throw new WikiError('INVALID', 'A document title has no nameKind.');
        if (a.document !== undefined)
          return run(
            c,
            ctx,
            [{ op: 'update_document', document: documentOf(c, a.document, a.revision), name: a.name }],
            a,
          );
        const target = entityOf(c, a.entity!, a.revision);
        // W4g.2 (FB-055): an image's name is a catalogue title: undated, no name history.
        const type = /^e_/.test(target) ? c.svc.store.entity(target).type_key : null;
        const image = type === 'image';
        // FB-144: so is an event's: retitled in place, undated, the old title kept as an alias.
        const event = type === 'event' && !a.retrospective;
        // FB-133: a correction changes the current name where it stands; it never dates a new one.
        if (a.correction) {
          if (a.from || a.retrospective)
            throw new WikiError(
              'INVALID',
              'correction changes the current name in place: give no from and no retrospective. A real change of name is a rename from a date, without correction.',
            );
          return run(
            c,
            ctx,
            [
              {
                op: 'rename_entity',
                entity: target,
                name: a.name,
                correction: true as const,
                ...(a.nameKind ? { nameKind: a.nameKind } : {}),
              },
            ],
            a,
          );
        }
        if (event && a.from) throw new WikiError('INVALID', EVENT_TITLE_UNDATED);
        if (!a.from && !image && !event)
          throw new WikiError(
            'INVALID',
            'An entity’s new name needs from: when it begins, in the world’s calendar.',
          );
        return run(
          c,
          ctx,
          [
            {
              op: 'rename_entity',
              entity: target,
              name: a.name,
              ...(a.from && !image ? { start: dateOf(c.svc, c.slug, a.from) } : {}),
              ...(a.nameKind ? { nameKind: a.nameKind } : {}),
              ...(a.retrospective ? { retrospective: true as const } : {}),
            },
          ],
          a,
        );
      }),
  });

  const rehome = defineTool({
    name: 'wiki_rehome',
    title: 'Move a wiki document to another entity',
    access: 'write',
    description:
      'Moves a document to another entity, keeping its uid; to may be an existing entity (in a draft, also one created earlier in it, by its $ref or name) or a new one ({type, name}: created in the same revision, as when a region is split out of a polity; a name the draft already creates is that entity, not a second one). facts: the facts the document owns move with it (move, the default) or stay with the entity they describe (keep). The entity it leaves keeps its tags, links and questions: to fold a whole entity in as documents, use wiki_merge as documents. Into a new entity, the result lists (toLink) the mentions and unlinked text that name it. Revertible.',
    inputSchema: z.object({
      document: ref('The document (d_…).'),
      to: z.union([
        ref('An entity (uid, address or name).'),
        z
          .object({
            type: z.string().min(1),
            name: z.string().min(1).max(300),
            distinct: z.boolean().optional(),
          })
          .strict(),
      ]),
      facts: z.enum(['move', 'keep']).optional(),
      summary: summaryArg,
      revision: revisionArg,
      workstream: workstreamArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        const ops: unknown[] = [];
        let to: string;
        if (typeof a.to === 'string') to = entityOf(c, a.to, a.revision);
        else {
          // One way to create an entity: a name this draft already creates is that entity.
          const already = a.revision
            ? c.svc
                .draftRefs(a.revision)
                .find(
                  (r) =>
                    r.kind === 'entity' &&
                    r.name &&
                    normName(r.name) === normName((a.to as { name: string }).name),
                )
            : undefined;
          if (already && !a.to.distinct) to = already.ref;
          else {
            to = freshRef(c, a.revision, a.to.name, new Set());
            ops.push({
              op: 'create_entity',
              ref: to,
              type: a.to.type,
              name: a.to.name,
              ...(a.to.distinct ? { distinct: true } : {}),
            });
          }
        }
        ops.push({
          op: 'rehome_document',
          document: documentOf(c, a.document, a.revision),
          to,
          facts: a.facts ?? 'move',
        });
        return run(c, ctx, ops, a);
      }),
  });

  const merge = defineTool({
    name: 'wiki_merge',
    title: 'Merge one wiki entity into another, or fold it in as documents',
    access: 'write',
    description:
      'as entity (the default) merges from into into: two records of one thing. Its documents (a clashing name is told apart), facts (duplicates collapse; two different values of a one-at-a-time field are contested, never chosen), names (aliases of into unless already its own), references with their words, links, tags, depictions, relationship participation, and question and ruling scope; from becomes a redirect. Different types only with allowTypeChange. as documents folds from in: it was a part of into, not another name for it (a polity’s government pages). Its documents move, each titled by from’s name less into’s, with its facts; references, links, tags and questions follow; its uid and addresses redirect to into, but its names are not added to into’s. Any types; check wiki_impact or preview first. Revertible (wiki_revert restores both, later edits kept).',
    inputSchema: z.object({
      from: ref('The entity merged or folded away (uid, address or name; in a draft also its $ref).'),
      into: ref('The entity that remains.'),
      as: z
        .enum(['entity', 'documents'])
        .optional()
        .describe(
          'entity: the same thing recorded twice (the default). documents: a part of into, folded in as its documents.',
        ),
      allowTypeChange: z.boolean().optional(),
      preview: z
        .boolean()
        .optional()
        .describe('Say what the merge or fold would change and what depends on it. Changes nothing.'),
      summary: summaryArg,
      revision: revisionArg,
      workstream: workstreamArg,
      project: projectArg,
    }),
    annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true },
    handler: (a, ctx) =>
      write(a, (c) => {
        if (a.preview && a.revision)
          throw new WikiError(
            'INVALID',
            'preview is for a merge on its own: in a draft, wiki_revision preview says what the whole draft would change. Nothing was done.',
          );
        const from = entityOf(c, a.from, a.revision);
        const into = entityOf(c, a.into, a.revision);
        if (from === into && a.from.trim() !== a.into.trim()) {
          const prior = c.svc.whereabouts(c.slug, a.from.trim());
          if (prior?.how === 'merged' && prior.into?.uid === into && prior.revision)
            throw new WikiError(
              'INVALID',
              `${prior.name} was already merged into ${prior.into.name} by ${prior.revision}.`,
            );
        }
        const ops = [
          a.as === 'documents'
            ? { op: 'fold_entity', from, into }
            : { op: 'merge_entities', from, into, ...(a.allowTypeChange ? { allowTypeChange: true } : {}) },
        ];
        // TOOL-1: as wiki_delete's preview, what it would do; nothing is kept, not even a draft.
        if (a.preview) {
          const p = c.svc.previewEdit(c.slug, authorshipOf(ctx), ops);
          const wouldChange = shownChanges(p.changes, CHANGES_SHOWN);
          return {
            preview: true,
            applied: false,
            operations: p.operations ?? [],
            wouldChange,
            ...(p.changes.length > wouldChange.length ? { more: p.changes.length - wouldChange.length } : {}),
            dependsOnIt: p.impact,
            ...previewChecks(p.result),
            next: 'call again without preview to apply it',
          };
        }
        return run(c, ctx, ops, a);
      }),
  });

  const remove = defineTool({
    name: 'wiki_delete',
    title: 'Delete an emptied wiki entity, or retire a document',
    access: 'write',
    description:
      'Only when the owner has said so in this conversation. Delete an entity after rehoming, folding or retiring its documents; its description, facts and points go with it (check others’ points with wiki_impact). References to it need redirect (to another entity) or plainText (mentions kept as words). Retire a document (preview first: what it changes, what only it reaches); history kept; typed links follow redirect, facts go to factsTo or the entity. Images (images, or an image as entity) go to the bin: taken off everything that uses them, deleted for good when the wait ends; they need ownerWords, the owner’s words asking; preview first; a map’s base image is refused. Retire art no longer canon instead. Revertible (an image until it goes).',
    inputSchema: z.object({
      entity: ref(
        'The entity (uid, address or name); with documentName, the entity whose document is retired.',
      ).optional(),
      document: ref('The document to retire (d_…).').optional(),
      documentName: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe('With entity: which of its documents to retire.'),
      redirect: ref(
        'For an entity: the entity what refers to it should lead to. For a document: another document (d_…) or the entity itself, for links to it.',
      ).optional(),
      factsTo: ref(
        'For a document: another document of the entity (d_…) for the facts it owns (default: the entity).',
      ).optional(),
      plainText: z
        .literal(true)
        .optional()
        .describe(
          'For an entity, instead of redirect: delete it although things refer to it, keeping their words as plain text (mentions unlinked; facts and open questions naming it withdrawn; links, collection entries and lanes removed). Only when the owner said so in this conversation.',
        ),
      images: z
        .array(ref('An image (uid, address or name).'))
        .min(1)
        .max(AGENT_BIN_MAX)
        .optional()
        .describe(
          'FB-140: images to put in the bin (1 to 50), each taken off everything that uses it and deleted for good when its wait ends. Needs ownerWords.',
        ),
      ownerWords: z
        .string()
        .trim()
        .min(1)
        .max(2000)
        .optional()
        .describe(
          'For images: the owner’s own words in this conversation asking for them to be deleted (quoted exactly). Without them nothing is deleted.',
        ),
      preview: z
        .boolean()
        .optional()
        .describe(
          'For a document: say what retiring it would do; for images: what each is used by and when it would go. Changes nothing.',
        ),
      summary: summaryArg,
      revision: revisionArg,
      project: projectArg,
    }),
    annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true },
    handler: (a, ctx) =>
      write(a, (c) => {
        let doc: string | undefined =
          a.document !== undefined ? documentOf(c, a.document, a.revision) : undefined;
        if (doc === undefined && a.documentName !== undefined) {
          if (a.entity === undefined)
            throw new WikiError('INVALID', 'documentName goes with entity: the entity whose document it is.');
          const e = c.svc.entity(c.slug, a.entity);
          const want = a.documentName.toLowerCase();
          const d = e.documents.find((x) => x.name.toLowerCase() === want);
          if (!d)
            throw new WikiError(
              'NOT_FOUND',
              `${e.name} has no document “${a.documentName}” (it has: ${e.documents.map((x) => x.name).join(', ') || 'none'}).`,
            );
          doc = d.uid;
        }
        if (doc !== undefined) {
          const redirect =
            a.redirect === undefined
              ? undefined
              : /^d_/.test(a.redirect) || a.redirect.startsWith('$')
                ? documentOf(c, a.redirect, a.revision)
                : entityOf(c, a.redirect, a.revision);
          const factsTo = a.factsTo !== undefined ? documentOf(c, a.factsTo, a.revision) : undefined;
          if (a.preview) {
            const p = c.svc.retirePreview(c.slug, {
              document: doc,
              ...(redirect !== undefined ? { redirect } : {}),
              ...(factsTo !== undefined ? { factsTo } : {}),
            });
            return { preview: true, applied: false, ...p };
          }
          return run(
            c,
            ctx,
            [
              {
                op: 'retire_document',
                document: doc,
                ...(redirect !== undefined ? { redirect } : {}),
                ...(factsTo !== undefined ? { facts: { to: factsTo } } : {}),
              },
            ],
            a,
          );
        }
        // FB-140 (ADR 0162): an image goes to the bin, always (never delete_entity, which would keep its file for ever).
        const imageUid = (x: string): string | null => {
          if (x.startsWith('$')) return null;
          try {
            const e = c.svc.store.follow(c.svc.store.entity(entityOf(c, x)));
            return e.type_key === 'image' ? e.uid : null;
          } catch {
            return null;
          }
        };
        const single = a.images === undefined && a.entity !== undefined ? imageUid(a.entity) : null;
        if (a.images !== undefined || single !== null) {
          if (a.revision !== undefined)
            throw new WikiError(
              'INVALID',
              'Images go to the bin in a revision of their own: call wiki_delete with images, without revision.',
            );
          if (a.redirect !== undefined || a.plainText || a.factsTo !== undefined || a.document !== undefined)
            throw new WikiError(
              'INVALID',
              'An image in the bin is taken off everything that uses it: redirect, plainText, factsTo and document do not apply.',
            );
          const refs = single !== null ? [single] : (a.images ?? []).map((x) => entityOf(c, x));
          const p = binPreview(c.svc, c.slug, refs);
          const said = (ms: number) =>
            new Date(ms).toLocaleDateString('en-GB', {
              day: 'numeric',
              month: 'long',
              year: 'numeric',
              timeZone: 'UTC',
            });
          const listed = p.images.map((i) => ({
            image: i.uid,
            name: i.name,
            ...(i.approvedReference ? { approvedReference: true } : {}),
            usedBy: i.uses.map((u) => u.words),
            ...(i.refused ? { refused: i.refused } : {}),
            ...(i.fromLegendKeeper
              ? { legendKeeper: 'The frozen LegendKeeper snapshot may still hold the original.' }
              : {}),
          }));
          if (a.preview)
            return {
              preview: true,
              applied: false,
              images: listed,
              ...(p.approvedReference ? { approvedReference: p.approvedReference } : {}),
              goes: `${said(p.goes)} (in ${p.days} days), unless reverted before then`,
              drive: 'Once it is deleted for good, its copy on Drive goes too, at the next off-site run.',
              ...(a.ownerWords
                ? {}
                : { ownerWords: 'Needed to apply: the owner’s own words asking for it.' }),
            };
          const refused = p.images.filter((i) => i.refused);
          if (refused.length)
            throw new WikiError('IN_USE', `Nothing was deleted: ${refused.map((i) => i.refused).join(' ')}`, {
              refused: refused.map((i) => ({ image: i.uid, why: i.refused })),
            });
          const r = binImages(c.svc, c.slug, refs, {
            ...authorshipOf(ctx),
            agent: true,
            ...(a.ownerWords !== undefined ? { ownerWords: a.ownerWords } : {}),
            ...(a.summary ? { summary: a.summary } : {}),
          });
          return {
            applied: true,
            ...(r.revisions.length === 1 ? { revision: r.revisions[0] } : { revisions: r.revisions }),
            inBin: r.images.map((i) => ({
              image: i.uid,
              name: i.name,
              revision: i.revision,
              takenOff: i.takenOff,
              goes: said(i.goes),
            })),
            revert:
              'Each image is a revision of its own: wiki_revert it to take that image out of the bin while it waits. Once deleted for good, nothing brings it back.',
            drive: 'Once it is deleted for good, its copy on Drive goes too, at the next off-site run.',
          };
        }
        if (a.entity === undefined)
          throw new WikiError('INVALID', 'Name an entity to delete, or a document to retire.');
        if (a.preview || a.factsTo !== undefined)
          throw new WikiError('INVALID', 'preview and factsTo go with a document to retire.');
        if (a.plainText && a.redirect !== undefined)
          throw new WikiError('INVALID', 'redirect or plainText, not both.');
        return run(
          c,
          ctx,
          [
            {
              op: 'delete_entity',
              entity: entityOf(c, a.entity, a.revision),
              ...(a.redirect ? { redirect: entityOf(c, a.redirect, a.revision) } : {}),
              // R2.2 (ADR 0152, part 8): the owner's plain-text choice (R2.1, part 4).
              ...(a.plainText ? { plain: true } : {}),
            },
          ],
          a,
        );
      }),
  });

  const revert = defineTool({
    name: 'wiki_revert',
    title: 'Revert a wiki revision',
    access: 'write',
    description:
      'Reverts an applied revision (a revert too: reverting a revert is safe, and brings entities back with their uids): a new revision that puts back what it changed, keeping later edits where they touched other words; where a later edit changed the same thing, an open question with both versions is left for the owner, naming the later revision in the way. together reverts those as well, newest first, all or none, as one revision (one entry on Review, reverted back as a unit). The result says what it restored.',
    inputSchema: z.object({
      revision: ref('The applied revision (r_…).'),
      together: z
        .array(ref('A later revision (r_…) to revert with it.'))
        .max(20)
        .optional()
        .describe('Later revisions to revert with it, all or none (newest first).'),
      summary: summaryArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        c.svc.revisionOf(c.slug, a.revision);
        const o = { ...authorshipOf(ctx), ...(a.summary ? { summary: a.summary } : {}) };
        if (a.together?.length) {
          // W4a (ADR 0119, L3): one revision for them all, which reverts as a unit.
          return applied(c, c.svc.revertTogether(c.slug, [a.revision, ...a.together], o));
        }
        return applied(c, c.svc.revert(c.slug, a.revision, o));
      }),
  });

  const workstream = defineTool({
    name: 'wiki_workstream',
    title: 'A workstream: the hand-off of a piece of work',
    access: 'write',
    description:
      'A workstream holds a piece of work across conversations: list them (state open, the default, closed or all; most recently active first, paged: each with its id, name, revision count and last activity), open one (title), record a creative decision agreed in conversation (decide), show it (current decisionRecords with ids, retiredDecisions separately, revisions and hand-off), retire a decision on the owner’s instruction (retire, decisionId from show), close it when its work is done (close, with a hand-off summary: what was done, what is left, its last verified revision), or reopen it on purpose (reopen). A closed workstream takes no new revision until reopened.',
    inputSchema: z.object({
      action: z.enum(['list', 'open', 'decide', 'retire', 'show', 'close', 'reopen']),
      state: z
        .enum(['open', 'closed', 'all'])
        .optional()
        .describe('list: open (the default), closed or all.'),
      revisionAfter: z
        .string()
        .min(1)
        .optional()
        .describe('show: pass next.revisionAfter for older revisions.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe('list: streams (50). show: revisions (10).'),
      offset: z.number().int().min(0).max(100_000).optional().describe('list: from which (default 0).'),
      title: z.string().min(1).max(200).optional(),
      workstream: ref('The workstream (w_…).').optional(),
      decision: z.string().min(1).max(1000).optional(),
      decisionId: z.number().int().positive().optional().describe('retire: id from show’s decisionRecords.'),
      summary: z
        .string()
        .min(1)
        .max(1000)
        .optional()
        .describe('close or reopen: the hand-off (what was done and is left) or why it reopens.'),
      project: projectArg,
    }),
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      takes: {
        list: ['state', 'offset', 'limit'],
        open: ['title'],
        decide: ['workstream', 'decision'],
        retire: ['workstream', 'decisionId'],
        show: ['workstream', 'limit', 'revisionAfter'],
        close: ['workstream', 'summary'],
        reopen: ['workstream', 'summary'],
      },
    },
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        if (a.action === 'list') {
          const r = c.svc.workstreams(c.slug, {
            ...(a.state ? { state: a.state } : {}),
            ...(a.offset !== undefined ? { offset: a.offset } : {}),
            ...(a.limit !== undefined ? { limit: a.limit } : {}),
          });
          const offset = a.offset ?? 0;
          return {
            total: r.total,
            offset,
            workstreams: r.workstreams.map((x) => ({
              ...x,
              lastActivity: new Date(x.lastActivity).toISOString(),
            })),
            ...(offset + r.workstreams.length < r.total
              ? { next: { offset: offset + r.workstreams.length } }
              : {}),
          };
        }
        if (a.action === 'open') {
          if (!a.title) throw new WikiError('INVALID', 'open needs a title.');
          const dashes = new Dashes();
          const workstream = c.svc.workstream(c.slug, a.title, authorOf(ctx), dashes);
          return {
            workstream,
            state: 'active',
            ...(dashes.replacements.length ? { replacements: dashes.replacements } : {}),
            summary: replaceDashes(a.title.trim()).out,
          };
        }
        if (!a.workstream) throw new WikiError('INVALID', `${a.action} needs the workstream (w_…).`);
        if (a.action === 'decide') {
          if (!a.decision) throw new WikiError('INVALID', 'decide needs the decision.');
          return c.svc.changeWorkstream(
            c.slug,
            a.workstream,
            { action: 'decide', decision: a.decision },
            authorOf(ctx),
          );
        }
        if (a.action === 'retire') {
          if (!a.decisionId) throw new WikiError('INVALID', 'retire needs the decisionId from show.');
          return c.svc.changeWorkstream(
            c.slug,
            a.workstream,
            { action: 'retire', decisionId: a.decisionId },
            authorOf(ctx),
          );
        }
        if (a.action === 'close' || a.action === 'reopen')
          return c.svc.changeWorkstream(
            c.slug,
            a.workstream,
            { action: a.action, ...(a.summary ? { summary: a.summary } : {}) },
            authorOf(ctx),
          );
        return c.svc.workstreamView(c.slug, a.workstream, {
          limit: a.limit ?? 10,
          ...(a.revisionAfter ? { after: a.revisionAfter } : {}),
        });
      }),
  });

  const ask = defineTool({
    name: 'wiki_ask',
    title: 'Ask the owner a question',
    access: 'write',
    description:
      'Leaves the owner an open question (on the dashboard’s Wiki questions page, where they answer it; the answer comes back in wiki_open_questions): the question (at most 200 characters), the sides to choose between (each at most 80), and the context they need (at most 300), naming the entities, facts or blocks it is about. Ask rather than guess. A question is for what the owner must decide; what is merely not established is an unresolved point (record_point). When the work needs a point settled, ask about it (point): the owner’s answer can settle it. The same question about the same pages is refused while one is open, and once answered (with the answer) unless context says what has changed since.',
    inputSchema: z.object({
      question: z.string().min(1).max(200),
      sides: z.array(z.string().min(1).max(80)).max(6).optional(),
      context: z.string().min(1).max(300).optional(),
      about: z
        .array(
          ref(
            'An entity, fact or block uid, or a document (d_…: a chapter plan, whose Question Gate it holds open).',
          ),
        )
        .max(20)
        .optional(),
      point: ref(
        'The unresolved point (u_…) the question asks the owner to settle; its entity is what it is about unless about says.',
      ).optional(),
      revision: revisionArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        const r = run(
          c,
          ctx,
          [
            {
              op: 'open_question',
              ref: '$q',
              text: a.question,
              ...(a.point ? { point: a.point } : {}),
              ...(a.about ? { items: a.about.map((x) => (/^[efbd]_/.test(x) ? x : entityOf(c, x))) } : {}),
              ...(a.sides ? { sides: a.sides } : {}),
              ...(a.context ? { context: a.context } : {}),
            },
          ],
          { revision: a.revision, summary: `Question: ${a.question.slice(0, 80)}` },
        );
        // W4h (ADR 0147, FB-062): what a revert does to a question, and no more.
        // An opening “this …” can leave the owner guessing even when the context names other people.
        const vague =
          /^(?:(?:did|does|do|is|was|has|had|can|could|would|should|will|when did|why did)\s+)?this\s+\p{L}+/iu.test(
            a.question.trim(),
          ) && !/\bthis\s+\p{L}+\s+(?:of|called|named)\s+\S/iu.test(a.question);
        return {
          ...r,
          ...('revert' in r
            ? {
                revert: `wiki_revert ${r.revision} withdraws the question while it is open; once the owner has answered, a new question can correct it`,
              }
            : {}),
          ...(vague
            ? { warning: 'Name the subject in the question itself. “This” may be unclear to the owner.' }
            : {}),
        };
      }),
  });

  const ruling = defineTool({
    name: 'wiki_ruling',
    title: 'Record the owner’s ruling',
    access: 'write',
    description:
      'Records a ruling the owner made in this conversation: what was decided (summary), the owner’s own words, the day, and its scope (entities and facts); a later ruling may supersede an earlier one. Only for the owner’s explicit decisions, never an inference.',
    inputSchema: z.object({
      summary: z.string().min(1).max(300),
      words: z.string().min(1).max(2000).describe('The owner’s words, as they said them.'),
      decidedOn: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('The day (YYYY-MM-DD); default today.'),
      scope: z.array(ref('An entity or fact.')).max(50).optional(),
      supersedes: ref('An earlier ruling (ru_…).').optional(),
      revision: revisionArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) =>
        run(
          c,
          ctx,
          [
            {
              op: 'create_ruling',
              ref: '$ruling',
              summary: a.summary,
              words: a.words,
              decidedOn: a.decidedOn ?? new Date(deps.now?.() ?? Date.now()).toISOString().slice(0, 10),
              ...(a.scope ? { scope: a.scope.map((x) => (/^[ef]_/.test(x) ? x : entityOf(c, x))) } : {}),
              ...(a.supersedes ? { supersedes: a.supersedes } : {}),
            },
          ],
          { revision: a.revision, summary: `Ruling: ${a.summary.slice(0, 80)}` },
        ),
      ),
  });

  const guide = defineTool({
    name: 'wiki_guide',
    title: 'How to write to the wiki (read-only)',
    access: 'read',
    description:
      'The short wiki guide: finding, reading before writing, editing by block or section, resolving names, revisions and $ refs, regrouping (rehome, merge, fold-in), canon statuses, dates and time, findings and questions, workstreams, the order of enrichment (with type: that type’s checklist and fields), the nightly sweep, fiction (stories and chapters), the wiki’s types with their fields (types), identifying art (gallery), importing and placing it (art), timelines (timelines), likely duplicate events (same-event), and maps (maps). Start with overview.',
    inputSchema: z.object({
      topic: z.enum(['types', ...Object.keys(WIKI_GUIDE)]).optional(),
      type: z
        .string()
        .min(1)
        .max(60)
        .optional()
        .describe(
          'topic types: one type’s page (its key, e.g. character). topic enrichment: that type’s checklist and fields.',
        ),
      page: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe('topic enrichment with type: a later page, when the answer gives next.'),
      project: projectArg,
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (a, ctx) => {
      // W4d.3 (ADR 0130): the types topic is read from the wiki writes go to (its own type records).
      if (a.topic === 'types')
        return readWritten({ project: a.project }, (c) => ({
          topic: 'types',
          guide: TYPES_GUIDE,
          ...typesTopic(c.svc.store, c.svc.wiki(c.slug).id, a.type),
        }));
      // E1 (ADR 0146): a type's own enrichment page, read from the wiki writes go to (its checklist and its fields).
      if (a.topic === 'enrichment' && a.type) {
        const type = a.type;
        return readWritten({ project: a.project }, (c) =>
          enrichmentTopic(c.svc.store, c.svc.wiki(c.slug).id, type, a.page),
        );
      }
      return withProject(deps, a.project, 'read', (pd) => {
        const topic = a.topic ?? 'overview';
        // W6.0 (ADR 0166), W6.0b (ADR 0167): a profile that may read or draft in LegendKeeper is told so.
        const legendKeeper =
          topic === 'overview'
            ? legendKeeperSentences(deps.settings, ctx.principal?.profile, ctx.scope)
            : null;
        return render(
          {
            topic,
            guide: topic === 'time' ? timeGuide(wiki, pd.project.name) : WIKI_GUIDE[topic],
            ...(legendKeeper !== null ? { legendKeeper } : {}),
            topics: [...Object.keys(WIKI_GUIDE), 'types'],
          },
          pd,
        );
      });
    },
  });

  return [
    revision,
    edit,
    setFacts,
    create,
    rename,
    rehome,
    merge,
    remove,
    revert,
    workstream,
    ask,
    ruling,
    guide,
    // W4b.1 (ADR 0120): fiction in the wiki.
    ...wikiFictionTools(deps, {
      write,
      read: readWritten,
      run,
      entityOf,
      factOps,
      nameOps,
      freshRef,
      factArg,
      namesArg,
    }),
    // W4b.2 (ADR 0121): the nightly sweep.
    wikiSweepTool(deps, { write }, o.sweepCap ?? (() => 50)),
    // W4c.3 (ADR 0124): the owner's collections.
    wikiCollectionTool(deps, { write, read: readWritten, run, entityOf }),
    // W4d.4 (ADR 0131): the feedback log, for the tools (never canon).
    wikiFeedbackTool(deps, wiki),
    // W4f (ADR 0135): type changes, only when the owner asks.
    wikiTypeTool(deps, { write, run }),
    // W5b.1 (ADR 0140): timelines, and the owner's saved ones.
    wikiTimelineTool(deps, { write, read: readWritten, run, entityOf }),
    // W5c.2 (ADR 0143): maps for agents.
    wikiMapTool(deps, { write, read: readWritten, run, entityOf }),
    wikiEnrichmentTool({ write, read: readWritten }, o.enrichmentCap),
  ];
}

/**
 * CAL-2 (#306): where the time topic gives the calendar's lengths. The topic is answered with the wiki's own calendar in
 * its place ({@link timeGuide}), so a change to the calendar (CAL-1's 768-day year) reaches agents at once.
 */
export const CALENDAR_LENGTHS = '⟨the calendar’s lengths⟩';

/**
 * CAL-2 (#306): one short sentence of a calendar's lengths, read from its definition: the day's hours, minutes and
 * seconds, the year's days and months, the week's days, and, when a year is a whole number of weeks, that a date keeps
 * its weekday every year. A month that comes only in some years, or a leap day, makes the year's length vary:
 * the sentence then gives the usual year, says so, and never claims the weekday holds.
 */
export function calendarLengths(world: string, cal: WikiCalendar): string {
  const def = cal.definition;
  const hours = def.hoursInDay;
  const seconds = cal.perMinute;
  const every = def.months.filter((m) => (m.interval ?? 1) <= 1);
  const days = every.reduce((n, m) => n + m.length, 0);
  const varies = every.length < def.months.length || (def.leapDays ?? []).length > 0;
  const week = (def.weekdays ?? []).length;
  const keeps =
    week > 0 &&
    !varies &&
    (def.weekResetsEachMonth === true ? every.every((m) => m.length % week === 0) : days % week === 0);
  const day = `${world}’s day: ${hours} hours (0–${hours - 1}) of ${def.minutesInHour} minutes${seconds > 1 ? ` of ${seconds} seconds` : ''}`;
  const year = `year: ${days} days in ${every.length} months${varies ? ' (some years more)' : ''}`;
  const weekText = week > 0 ? `; week: ${week} days${keeps ? ' (dates keep their weekday)' : ''}` : '';
  return `${day}; ${year}${weekText}.`;
}

/** CAL-2 (#306): the time topic with the wiki's calendar's lengths; without a wiki, without that sentence. */
function timeGuide(wiki: () => WikiService | null, slug: string): string {
  const text = WIKI_GUIDE.time!;
  let sentence = '';
  try {
    const svc = wiki();
    if (svc) sentence = calendarLengths(svc.wiki(slug).name, svc.calendar(slug));
  } catch {
    // No wiki for this project (or no calendar): the rest of the topic still holds.
  }
  return sentence ? text.replace(CALENDAR_LENGTHS, sentence) : text.replace(` ${CALENDAR_LENGTHS}`, '');
}

export const WIKI_GUIDE: Record<string, string> = {
  overview:
    'The wiki is the world’s canon: entities (people, places, polities…) with documents of prose and dated facts. Find (wiki_search, wiki_entity), read before you write (wiki_read), see an entity’s art before describing how it looks (wiki_image: approved reference art is canon for appearance), then write: wiki_edit for prose, wiki_set_facts for facts, wiki_create, wiki_rename, wiki_rehome, wiki_merge, wiki_delete. Each write is a revision, applied at once or grouped in a draft you preview first; every one can be reverted, and the owner sees it on the Wiki review page. Every proper name in new prose must be resolved. Every entity should have a description: topic descriptions. Live checks run after each revision and leave findings; ask the owner (wiki_ask) rather than guess. A point records what isn’t established; a question asks the owner to decide. Never invent past a point; ask when the work needs it settled. Work that spans conversations goes in a workstream. Fiction (stories, chapter plans, chapters) lives in the wiki too: topic fiction. The nightly review is wiki_sweep: topic nightly. Before a fact on a type you have not used, read topic types (its fields, from the wiki). A tool that does wrong or gets in the way goes in the feedback log (wiki_feedback; topic feedback), never in canon. Topics: finding, markdown, names, descriptions, revisions, operations, structure, canon, time, order, findings, same-event, workstreams, enrichment, nightly, fiction, types, feedback, timelines, gallery, art, maps.',
  finding:
    'wiki_search finds passages and facts by any name an entity has ever had (earlier ones marked formerly), words in a fact’s value, note or role (matchedIn says which), and open unresolved points; facts about artwork come last. Before saying a name or phrase is used nowhere else, check every list, and page any that more names. stubs: false leaves stubs out. With type and no text, wiki_search lists entities by name. Use {type: "event", missing: "category"} for uncategorised events. A current fact has no end date and has not been deleted. For a life field, {type: "character", missing: "culture"} lists each character once if any life lacks a current culture. total counts all matches. Pass next as after with the same filters until next is null. wiki_entity takes a uid or any name and gives the entity as of a date (asOf; default the world’s present): the facts true then, the names it went by, a person’s lives. wiki_as_of says which facts hold at a date and why; wiki_why says why a fact stands (the rulings it cites, what a deduction follows from, every revision that changed it); wiki_impact shows what depends on an entity, fact or block, plus the text naming it without a link. Pages imported from LegendKeeper (its tagging standards, tool guides) that name its withdrawn tools (arkona_*, write_page, lk_api_*) are history: never look for those tools; this guide says how to work now.',
  markdown:
    'Separators: a spaced hyphen ( - ). The wiki replaces em dashes and spaced en dashes, keeps ranges (1990–1995) and fenced code, and escapes dialogue lines. Read wiki_read first. Keep each <!-- b_… @N --> anchor (@N: when you read it, as in f_…@N) with its JSON attributes. Each anchor belongs to the passage below it. A passage changed since your read refuses the edit, shown as it stands: redo it there. Edit a block (block: b_…) or section (section: heading or whole document). Kept anchors edit changed words, unanchored blocks are new, reordering moves blocks and omissions in section edits delete them. Mentions: [[Entity name|words written]] or [[e_…|words]]; [[Name]] alone when the words are the name; |follow makes the words follow renames. Mention words are plain text. Never nest, overlap or escape mentions. For an ambiguous or unknown name use a candidate’s uid. Fact references {{f_…|value}} keep the fact; the value is regenerated. Containers are block quotes opened by > [!NOTE] (a callout; also INFO, WARNING, …), > **▸ Title** (an expand) or > **Secret**; a new block written inside one continues it. A table read by rows (<!-- b_… rows 3–40 of 900 -->) is edited by those rows only. A part of a block read by character cannot be edited. An image: ![caption](e_… the image’s uid), a paragraph of its own (topic art). A timeline, on a line of its own: ::timeline {"timeline":"tl_…","caption":"…"} (a saved one) or {"lanes":["e:Name","all:type=person"],"from":"5A 800","to":"5A 900"}. A map likewise: ::map {"map":"e_…","caption":"…","date":"4A 300"} (topic maps).',
  names:
    'Separators: a spaced hyphen ( - ) (topic markdown). Set nameKind on a name fact (wiki_set_facts or wiki_rename) only from evidence, never spelling. An event’s title is undated (wiki_rename, no from; the old one becomes an alias); names it bore in the world for a time are dated aliases. Personal and unset names are checked against the given name and surname held that day in that life (on the person without lives); regnal, title and assumed are not. naming_culture governs names, falling back to culture (belonging). Mention ([[…]]) each new or changed proper name, or resolve it in the revision with names: [{name, entity}] (link it), {name, stub: type} (a new stub, linked: a named figure) or {name, notEntity: reason} (a month, a title, a phrase; kept for the wiki unless an entity holds the name: then this revision only). A name its block already links to one entity is linked for you. Preview lists unresolved names with candidates (best first, with why); apply refuses them. Unchanged names are advisory (alsoUnlinked). Re-pointing mentions changes no prose. A possessive ends a name (Alvina Su’s name is two people), but one inside a name stays (Tarihm’s Honour). Ranks, document labels (Biography), adjectives (Tianluan) and Ages are not asked about. A new entity named near an existing one is refused (distinct: true if it is another). After a split, toLink lists what to link in a later edit. To link a name already in blocks, never resend them: names {name, entity, blocks: [b_…]} links it in place (wiki_edit, no markdown), keeping its bold; a call’s longest names go first.',
  // R2.2 (ADR 0152, part 8).
  descriptions:
    'Every entity should have a description: what it is, in one to three sentences, at most 1,000 characters, shown at the top of its page, in search and in lists, and in a link’s preview. Write it from canon only: the entity’s own documents and facts, or for a stub what the passages mentioning it say (wiki_entity, wiki_impact, wiki_search). Say what it is first (“A desert polity of the Third Age, ruled from Ashar.”), then what most marks it. No design history (how the owner or the import made it), and no date or claim canon does not hold; when canon says too little, write none and leave it. It is prose like any other: mentions and the names check, live checks, a revision with Revert. wiki_entity gives it (description: its text, document and blocks; null when none). Write it with wiki_edit (entity and description text, or description as the entity and markdown as the text, with revision to stage it in a draft) or with wiki_create (description). A person has one, and each life may have its own (the page shows the person’s, the open life’s beneath it). An entity with a description is no longer a stub. Enrichment writes the description first; the nightly sweep gives one to an entity it reviews without one, if canon says enough.',
  revisions:
    'wiki_revision open → add (operations or markdown edits; the other write tools take revision) → preview → apply. add checks each operation at once (field names, value kinds, refs) and adds nothing if one fails; remove or replace one by its number (index). show lists a draft’s operations in words. The high-level tools return the refs of what they create in the draft ($desert), and later calls may name it by that ref or by its name. preview says what would change in words, what depends on it, the uids apply will make, and whether it is housekeeping (formatting, whitespace, link targets or spelling only: decided by the wiki from what changed, never claimed). On a conflict (another change touched a block or fact the revision read) nothing is applied, in preview or apply: the error shows the block as it is now; re-read it and redo the edit. wiki_revert undoes a revision; reverting a revert is safe and brings entities back with their original uids. If a later revision is in the way, the result names it: revert it first, or both at once (together). If another writer made an entity your draft creates, remove what you no longer want (allowed while the draft fails; stillFails says what does) and replace the create_entity with use_entity {ref, entity}. A correction (a date, name or one-at-a-time value that was wrong; not a succession) gives looseEnds: work through saysOld (words still saying the old) before calling it finished, resolving one that is right as it is with wiki_findings resolve and a reason; read dependsOn. wiki_impact item r_… lists them in full.',
  operations:
    'Operations (wiki_revision add): create_entity {type, name, ref}, rename_entity {entity, name, start (an image or an event: none); correction: true corrects the current name in place, no start}, retype {entity, type, fields: {old: new}}, set_fact {fact|subject, property, value, start, end, status, sources, point}, retract_fact {fact}, create_document {entity, name, ref}, update_document {document, name, scope}, insert_block {document, after|before, content, ref} (neither: first if empty), edit_block {block, content, allowTypeChange}, delete_block {block}, move_block {block, after|before}, resolve_name {name, entity|notEntity}, open_question {text, items, sides, context, point}, answer_question {question, answer, ruling, settles}, record_point {entity, text, items, ref}, edit_point {point, text}, narrow_point {point, items, text}, settle_point {point, settlement, ruling}, create_ruling {summary, words, decidedOn, scope}, rehome_document {document, to, facts}, merge_entities {from, into, allowTypeChange}, fold_entity {from, into}, delete_entity {entity, redirect}, retire_document {document, redirect, facts: {to}}, add_tag and remove_tag {entity, tag}, set_link {from, rel: depends_on|related, to|document, remove}. Lives, order, images and type changes: topic operations-model. $ref: what an earlier op made (ref: "$desert", then to: "$desert"). A block’s content is a node, never a string: {"type": "paragraph", "content": [{"type":"text","text":"Words."},{"type":"mention","entity":"e_…","words":"Name"}]}. Prose: prefer wiki_edit.',
  'operations-model':
    'More operations (wiki_revision add). order_names {entity, field, names: [earliest … latest]}: values known in order, not dated (topic order). order_lives {person, lives: [earliest … latest]}: renumbers a person’s lives (every life once; nothing else changes), when the first was recorded after a later one; the reader and as-of answers follow. retype into a type with lives makes the entity a person whose first life takes its names and life facts. set_fact side {text}|{entity} on an event’s participant: whose side it was on (role attacker, defender or mediator; null removes it). Images (topic gallery): add_image_note {image, region, text}, edit_image_note, delete_image_note {note}, link_images {from, rel, to, position}, unlink_images; an image’s name is an undated title (wiki_rename, no from). Types (wiki_type, owner’s ask only, with ownerWords): add_type, add_field, change_field, remove_field, change_type, convert_field {type, field, types, map: [{value, entity}|{value, stub: type}]}: a text field (a culture, a species) made entities. Preview it first (wiki_type preview: true): each value with the entity proposed (by name or alias, singular or plural), the unmatched and the ambiguous (never guessed); refused while a value is unmapped; one revision, reverted exactly; prose untouched.',
  structure:
    'Tags are loose groupings that types and facts do not cover. Never substitute a tag for a typed fact. Check wiki_search tags:true or tag, then wiki_edit with entity and tags {add, remove}. Rehome (wiki_rehome) moves a document to another entity, keeping its uid; to {type, name} creates that entity in the same revision; its facts move (the default) or stay. Merge (wiki_merge) says two entities are one: documents, facts, names (as aliases), references (their words kept), links, tags, questions and rulings all go to the target, and the merged uid redirects; Kulu Menkhet’s pages are one person, so they merge. Fold-in (wiki_merge as: documents) says an entity was only ever a page of another: its documents and their facts move, references and links redirect, its uid and addresses redirect, but its names are not added; each document takes its distinguishing title (Devlet’s Census, for example). wiki_delete, only when the owner said so in this conversation, removes an entity with no documents (references need redirect or plainText), or retires a document (preview first; kept in history). Links to it need a redirect (a document, or the entity); its facts move (factsTo, else the entity); findings resolve. Check wiki_impact first. Places nest by contained_in (a fact: the region a place lies in), not by documents; control and sovereignty are separate, dated facts. All of these are revertible. Collections (wiki_collection) are the owner’s lists and saved queries, not structure: read them freely; make or change one only when the owner asked in this conversation.',
  canon:
    'A fact has a status. established: the owner wrote or said it (the default). deduction: a necessary deduction from established facts; give its sources, and a finding opens if they change. unresolved: explicitly not established; it cites an unresolved point (point, or pointText to record one with wiki_set_facts). A point records what isn’t established about an entity (its words, the facts or blocks it concerns where known); a question asks the owner to decide (wiki_ask). They are different things: never open a question just to record that something is unknown, and never invent past a point. When the work needs a point settled, ask about it (wiki_ask with point): the owner’s answer can settle it. Name the subject in the question itself. Points are recorded, reworded (edit_point also corrects settled wording without reopening it), narrowed to the facts or blocks they concern (narrow_point) and settled with what settled them (settle_point: the owner’s ruling, or what canon now establishes) in revisions, each revertible; wiki_entity lists them. Never present a guess as established. A ruling (wiki_ruling) records the owner’s decision, made in this conversation, with its words and the records it settles; an answer the owner marks as settling canon becomes one.',
  time: `Use the world’s calendar at known precision: “3A 91”, “Surion, 3A 91”, “Surion 17th, 3A 91”, with time “Surion 17th, 3A 91, 14:30” (or “14:30:15”); calendar_date reads and orders them (never assume the months’ order). ${CALENDAR_LENGTHS} Recurring: “every year on Azah 16th”, “every week on Naelia, 08:00–20:00”, “every 13 years on Azah 18th (anchor 3A 91)”; day unknown: “every year”, “every year in Azah”, “every month”, “every week”. Omit unknown anchors. Fact dates limit it. A span lasted from one date to another (“Surion 17th - 27th, 3A 91”: true throughout), while “between A and B” is one moment known only to fall between them. Dates read back as input: “c. 3A 91 (± 5 years)”, “unknown (by 3A 91)” or “by 3A 91”, “at <event>”, “after <event>”, “before <event>”. In wiki_set_facts, a start or event date “after Camue 19th, 4A 628” is unknown, possible only later. An end “unknown after 3A 91” means true through that year, possibly later. Set event order only from prose (“then”, “after the battle”, “following”) or the owner; never guess. Write an event that lasted as a span, never as its beginning alone; a fact’s start and end, a birth and a death are each one moment. An end known only to come before a date is end “before X”: it ended between start and X. An end on a died fact is its last moment dead before resuscitation. The death stays true, and undone. A life ends at its last death without one. Topic order: names in order, periods, overlaps, as-of.`,
  // W4g (ADR 0136): split from time (each topic under 1,600 characters).
  order:
    'A name others gave later (a posthumous regnal number) is retrospective (wiki_rename retrospective: true), never lived under; one recorded as lived under is marked so with wiki_set_facts (role retrospective), reopening the name it ended (end null). Values known in order but not dated: order_names {entity, field (default name; or any one-at-a-time field, a culture), names: [earliest … latest]}; no date is written, and an order the dates contradict is refused. Each by its words or fact uid (in a field of entities, also the entity’s uid). The last not ended is current, earlier ones before it (possibly, at a past date: placed only by the order); names show formerly and also known as. A name, given name or surname is one at a time: a new one ends the old the day before (or put undated ones in order with order_names); names used alongside one another are aliases. An undated fact of a lifelong field (species, soul) holds for its subject’s whole life; any other undated fact holds at the present and possibly before (not dated: known only by the present). A period includes its end day: a fact that ends on Isar 1st holds that day, so a reign that ends as the next begins ends the day before. Two overlapping facts of a one-at-a-time property (a name, a sovereign) are warned of in the preview and raised as an overlap finding at apply, never refused; the same value twice is a duplicate: retract one. As of a date (wiki_entity asOf, wiki_as_of) each fact is true, possibly (its dates may or may not reach the date) or false, and nameAsOf is the name it lived under then.',
  findings:
    'Live checks run after each revision applies: a fact outside its subject’s life, or a birth after a death or twice (lifespan), prose that contradicts an identity fact, says someone was called a name not held at its clause’s date (a later name may refer back) or uses a retired description, and per document dates the calendar refuses and design history (prose), a deduction whose sources changed (deduction), a one-at-a-time field holding two values, or one twice, at once (overlap), a block holding mention syntax as text (mention: repair the mention), events that may be one (same_event: a pair, or an occasion, a day’s events with a participant in common, one finding; topic same-event), and a map feature that disagrees with dated facts (map: topic maps). Only an integrity failure refuses a revision; the rest leave it applied with findings (verified when it has none). wiki_findings lists them by entity, kind or revision: put one right with a revision and it closes on its own; only the owner dismisses one. wiki_open_questions lists the owner’s questions and answers (with the ruling an answer became). Answers not yet carried out are its state to_carry_out, oldest first: carry out exactly what each says and no further, citing the question (q_…) in each revision, then mark it (action mark with answerVersion). Before asking anything with wiki_ask, look for an answer already given about it (state answered). To withdraw your own wrongly worded question, revert the revision that asked it, then ask again. Unresolved points are not questions: wiki_entity lists an entity’s points.',
  workstreams:
    'A workstream is the hand-off between conversations: open one for a piece of work (wiki_workstream open, title), record each creative decision agreed in conversation (decide), and name it when you open a revision (wiki_revision open, workstream). show gives current decisions (decisionRecords with ids), retiredDecisions separately and ten revisions. Pass next.revisionAfter for older revisions. When the owner tells you to retire a decision, use retire with its decisionId. When its work is done, close it (close, with a hand-off summary: what was done, what is left, the last verified revision); reopen it on purpose to do more.',
  // E1 (ADR 0146): with a type, this topic is that type's own page (its checklist and fields: enrichmentTopic).
  enrichment:
    'The order of work: for each entity its description first (topic descriptions). Work wiki_enrichment next by type or workstream until it gives nothing (it says why; skipped and partly done pages wait for a change, or retry). Compare a check’s diff with its passages; resolve as consistent or with fixes. Check new fields and checklist items. Resume from notes. Within six hours on one connection and project, record each handout once, citing every revision made for it (or name its workstream). Note why for partly or skipped. Pages and checks share one cap and recover. Use wiki_enrichment release with handout and reason even after a merge. For a subject’s own checklist, call this topic with its type. Read Mehrana and Yue Bailu fully, making stubs of figures their prose names (names: {name, stub: character}), then the owner’s backlog. Check wiki_impact and link what toLink lists after a split. Never infer a surname. Settle an unresolved point (settle_point) only from canon or the owner’s ruling. Ask (wiki_ask with point) only when needed. Check dates with calendar_date (Kumikas opens the year). Set after with wiki_set_facts only where prose or the owner gives the order. Preview retirement of an entity’s LegendKeeper index (wiki_delete document), link what notReached names and retire once empty or what remains is left on purpose. Retire a document a clean-up emptied too. Plain fixes include pronouns (on the life, dated) where the prose consistently uses them, never guessed, and each event’s category from what it is (a battle: Military). Nightly review: wiki_sweep (topic nightly).',
  nightly:
    'Nightly sweep. Answers first: work wiki_open_questions state to_carry_out, with answeredBefore your run’s start (later ones wait a night). Carry out exactly what each answer says, no further (settle a point, retype, rename or merge: the owner decided it). Cite the question (q_…) in each revision’s summary, then mark it (action mark with answerVersion, carried_out with revisions or nothing_to_change with why). Then wiki_sweep next: pages to review (open loose ends first: raise none; resolve one right as it is with wiki_findings resolve and a reason, or it comes first nightly; then changed ones, then the least recently reviewed), up to the nightly cap; keep the run uid. Read each against canon; one without a description gets one if canon says enough (topic descriptions). A plain fix (a typo, an unlinked name, a fact the prose states and the facts lack, consistent pronouns, a broken link) you apply as a revision. A conflict of canon you raise with wiki_ask, never picking a side; look first for an answer given. What is merely not established is an unresolved point (record_point), not a question; ask about one only when the night needs it settled. Order dates with calendar_date. Images: topic gallery; likely duplicate events: topic same-event. Leave what a retry cannot fix. Then wiki_sweep record: clean, fixed (revisions), asked (questions) or left (a sweep finding; a sweepNotes note reworded: sameAs, else different). Ask for next until done, then wiki_sweep summary. Fiction is not canon evidence. A tool that fails or misleads you: report it with wiki_feedback (topic feedback).',
  feedback:
    'The feedback log is for the bridge’s tools, never canon: a disagreement in canon is wiki_ask; a gap in what is known is an unresolved point. Report (wiki_feedback report) when a tool does something wrong (a defect), loses or changes data it should not (data loss), makes the work needlessly hard (ergonomics), says something the guide or a message does not make clear (documentation), or lacks a type or field the canon needs (schema request). Your own mistake counts only when the error could have been clearer. One issue per entry. Search first: report returns the open entries most like yours and files nothing while any is; add a note to the same issue (note), or report again naming the different ones (differentFrom). Give the smallest reproduction: the tool and its fewest arguments, what happened, what you expected, its effect on canon (none, prevented, or changed with the revisions), the workaround and your confidence; link the items it is about. Never a key, token or password: one is refused. Never change canon to work around a defect without saying so, in the revision’s summary and the report’s workaround. You may set reproduced (a smaller case) or retested (a fix confirmed), with the note as the evidence. Fixed, not a defect, won’t fix, duplicate (of) and edit (title, kind, severity, items) are the owner’s: never on your own judgement, not even after you fixed something yourself; only when the owner asks in this conversation, with ownerWords (their own words). Each is recorded and the owner can undo it.',
  fiction:
    'Stories, acts, chapter plans and chapters are narrative documents whose fields are data (number, act, title, in-world date, place, POV, present, locations, the plan↔chapter link, the Question Gate). Fiction is never canon evidence. Read: wiki_story (a story as acts and chapters in order), wiki_read, wiki_chapter_context (the canon a chapter needs at its date). Look at the art before describing someone: wiki_image (approved reference art first; it is literal canon for appearance, and pinned notes say what in it is canon). Write: wiki_story_create, wiki_chapter_plan (with questions for the owner), wiki_chapter_save (new, or revised in place with chapter: d_…; the tool writes the dateline and reads the prose back), wiki_chapter_insert and wiki_chapter_move (renumbering in one revision; prose untouched). The Drafting Gate: a plan’s gate is open while a question about it is open (or it was left open); the owner’s answers close it, or gate: closed once settled in conversation. Saving past an open gate needs overrideGate: {reason}, recorded on Review. Then wiki_chapter_check. Chapter prose skips the names check, and none of it becomes canon unless the owner asks: wiki_promote_from_chapter writes your canon, citing the chapter. LK-era guides naming arkona_* tools are superseded by this topic.',
  gallery:
    'Images are entities: what each depicts, its outfits and periods are facts; its authority says what it establishes. Authority: approved_reference (the owner’s canon for appearance: describe from it literally), alternative (an approved variant), mood (atmosphere only), unreviewed (no ruling yet: it establishes nothing), retired (no longer canon). Bringing art in and placing it: topic art. Work wiki_image’s queues oldest first: unidentified (depicting nothing) or unreviewed, optionally one batch. For each image you can see, set what it shows (wiki_set_facts; the owner can revert): depicts each person, place or thing shown (couple art depicts both people and their relationship); outfit, an outfit entity worn_by its wearer (a new one a stub: names {name, stub: outfit}); period, a date (start, end; it applies only then) or a form in a few words (vampiric), else left out: never a sentence that it is undated. Never set authority to anything but unreviewed, nor mark a note canon or not canon, without the owner’s ruling in this conversation: record it (wiki_ruling, its scope naming the image or what it depicts) and cite it (rulings); without one it is refused. Set a main portrait (main_portrait on the depicted entity, an approved reference) only when the owner asked in this conversation. Plain notes (add_image_note) need no ruling. Link images with link_images: variant, same_outfit or sequence (ordered). Its artist goes in its credits (artist, source, creditNote), never its title or a caption; never guess one. The owner’s step: the Gallery page’s Unreviewed queue; point them to it.',
  // W5c.2 (ADR 0143).
  maps: 'Facts are canon. Maps illustrate them. Use wiki_map with optional asOf. Read a summary and features by type or group (read), find maps showing an entity (where), inspect a point or pin (at), or list a polity’s regions and places inside (held). Use distance between points or along a path for travel times at the owner’s speeds. For a “no map yet” finding, use wiki_map action start with map and image (an approved_reference depicting it or its main portrait). For a new map, wiki_create type map with image also records depicts. Both take optional places in order, main place first. Each place lists the map. Use wiki_map action places to replace or reorder the list, or [] to clear it. Legacy place means a list of one. Regions show undated geography (containment), control, sovereignty or claims. Political regions are certain at their moment and possibly until the next (at_start). The polity’s dated facts take precedence. Update a feature’s link (link), period or meaning (date), or name (rename). Only the owner draws, moves, styles, hides or deletes features, replaces images or sets scale, speeds and painted images. Map findings flag anachronistic polities or control that conflicts with dated facts. Fix clear link, period or meaning errors. Otherwise ask the owner (wiki_ask). Never change facts to match a map. Embed ::map {"map":"e_…"} on its own line with optional caption, date, centre, zoom and layers (topic markdown).',
  art: 'Bringing art in: wiki_image import, one batch and one revision, on the owner’s Wiki review page and revertible. Each image as base64 (a data: URI is fine) or a public https url; in ChatGPT, an attached file (wiki_image file); from your sandbox, prepare (sha256, bytes, type, name) gives a link and a script: run it, then import images: [{ upload }]. Never a local path as url. A ZIP’s images are named from their file names, folders listed; a folder matching an outfit is only suggested (suggestedOutfit). Credits, per image or batch, only as you were given them: artist (as the artist writes it), source (a public link), creditNote. The artist goes in the credits, never in a name or caption (refused); never guess one. For the batch: depicts, outfit, period. A file the wiki already holds makes no new image: the answer names it, and the choices apply to it only with alsoHeld: true. The answer gives each image’s uid and thumbnail: look before you identify it (topic gallery). Authority stays unreviewed: never set it unless the owner ruled in this conversation (wiki_ruling, its scope naming what is depicted) and you cite the ruling (rulings). Limits per call: WIKI_ART_IMPORT_MAX_IMAGES and WIKI_ART_IMPORT_MAX_BYTES. A running import answers with a jobId: bridge_job_status with wait_seconds. Placing art: wiki_edit ![caption words](the image’s e_ uid), a paragraph of its own. Point the owner to the Gallery page’s Unreviewed queue. Art no longer canon: retire it (authority retired); delete it (wiki_delete) only when the owner says delete.',
  // W5b.2 (ADR 0141): likely duplicate events, for the sweep.
  'same-event':
    'A person is in an event once: as the life it happened in where that is known, with all their roles on it (“role one / role two”); a second entry is refused, and those already there are overlap findings. Likely duplicate events: findings of kind same_event, for the nightly sweep or any agent. A pair: two events whose dates can coincide and whose names are similar, or a point on a span’s first or last date with a similar name (its likely start or end). An occasion: a day’s events joined by a participant in common, names unalike (a coronation’s receptions and pledges): one finding listing every event, its date and participants (wiki_findings group occasions). Never merged automatically. A pair: read both; one event told twice: merge the lesser into the fuller (wiki_merge, after wiki_impact) and it closes; a span’s start or end: merge it in (its date, exactly the span’s first or last, is kept once, not contested), or keep it if it records something of its own. An occasion: read the day’s events together, with the page that tells the day; merge any duplicates among them; then resolve the rest at once: wiki_findings resolve, the reason “different events: …” saying in one sentence what the occasion was and why its events differ. Every pair left in it is remembered, so a later event that day raises only its own pairs; the owner can reopen it on Review. Pairs with similar names inside an occasion stay pairs: settle them first. Cannot tell: ask the owner (wiki_ask about the events) and leave it open. Never merge on names alone, never redate or rename to make a finding go away.',
  // W5b.1 (ADR 0140): timelines.
  timelines:
    'wiki_timeline read draws lanes as data: entities (uid or any name; a person’s lives each a band), a collection (a row per member), a saved timeline (its own lanes and range), or all (every dated event, narrowed by type, participant or text). Events only, except saved rows. Give from and to in any date form. Set after with wiki_set_facts only where prose (“then”, “after the battle”, “following”) or the owner gives the order. Never guess. after means it began after the other ended. Read followedBy on the earlier event. Dates win. wiki_revision add order_day {events: [earliest … latest], ownerWords} only on the owner’s instruction. Each mark has its uid, an event’s category, its date as written and its precision (a day, a month, a year, approximate, between two dates, a span, relative to an event): never read it more precisely than that. truth is true, possibly (with the reason), unresolved or contested (each claim listed). For unplaced items pass a row’s undatedNext as undatedAfter. together lists overlaps. A row with too many marks for the range says so: narrow from and to. Pages of 100 (offset). Saved timelines are the owner’s, like collections: list them freely; save, change (rename, description, lanes, range) or delete only when the owner asks in this conversation, giving ownerWords; change and delete name the version list gave, and an older one is refused. Each is a revision on Review with Revert, not canon. Dates change only through the facts (wiki_set_facts), never through a timeline. To show one in a document: topic markdown.',
};
