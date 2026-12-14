/**
 * W3a (ADR 0113; design 5D): the wiki's write tools. Every change is a revision: one tool call is wrapped in a revision
 * of its own and applied at once, or added to a draft the agent opened (`wiki_revision`), previewed and applied as one.
 * Results are short: the revision, what it changed in words, and the project's budget line.
 *
 * While the live wiki is a shadow of LegendKeeper (W3a has no other mode), the live wiki refuses every write; agents
 * write to the trial wiki (the default here), and every result says plainly that it is the trial.
 *
 * Authors are recorded on each revision: `mcp:<connection>/<profile>` for an agent, `owner` for the dashboard.
 */
import * as z from 'zod';
import type { McpToolContext, McpToolProvider } from '../server.js';
import type { WikiService } from '../../wiki/service.js';
import type { ApplyResult } from '../../wiki/revisions.js';
import { WikiError } from '../../wiki/store.js';
import { defineTool } from './define.js';
import { errorResult, projectArg, render, withProject, type ToolDeps } from './shape.js';
import { dateOf, wikiCall, type Ctx } from './wiki.js';

export const SHADOW_REFUSAL =
  'The live wiki is a shadow of LegendKeeper: it takes no writes from agents yet. Make the change in the trial wiki (wiki: "trial", the default); the owner clones it from the live wiki.';

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const ref = (what: string) => z.string().min(1).max(300).describe(what);
const date = (what: string) => z.string().min(1).max(100).describe(what);

const writeWikiArg = z
  .enum(['trial', 'live'])
  .optional()
  .describe(
    'Which wiki: trial (the default; a copy for trying changes) or live (refused while the live wiki is a shadow of LegendKeeper).',
  );

const revisionArg = ref(
  'A draft revision (r_…) from wiki_revision open: the change is added to it instead of applied at once.',
).optional();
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
});

const valueArg = z
  .union([
    z.string().min(1).max(2000),
    z.number(),
    z.object({ entity: ref('An entity by uid, address or name.') }).strict(),
    z.object({ date: date('A date in the world’s calendar.') }).strict(),
    z.object({ enum: z.string().min(1) }).strict(),
  ])
  .describe('Text, a number, {entity}, {date} or {enum}.');

const factArg = z
  .object({
    fact: ref('An existing fact (f_…) to change or retract; absent: a new fact.').optional(),
    property: z.string().min(1).max(60).optional().describe('The field (a new fact needs it).'),
    value: valueArg.optional(),
    role: z.string().min(1).max(60).nullable().optional(),
    start: date('When it began to hold.').nullable().optional(),
    end: date('When it stopped holding.').nullable().optional(),
    status: z.enum(['established', 'deduction', 'unresolved']).optional(),
    sources: z.array(ref('A fact a deduction follows from.')).max(20).optional(),
    question: ref('The open question an unresolved fact waits on.').nullable().optional(),
    note: z.string().min(1).max(500).nullable().optional(),
    retract: z.literal(true).optional().describe('Retract the fact (it stays in history).'),
  })
  .strict();

/** The author recorded on a revision an agent makes. */
export function authorOf(ctx: McpToolContext | undefined): string {
  if (ctx?.principal) return `mcp:${ctx.principal.label}/${ctx.principal.profile}`;
  if (ctx?.caller) return `mcp:${ctx.caller.label ?? ctx.caller.clientId}`;
  return 'mcp';
}

const CHANGES_SHOWN = 12;

export function wikiWriteTools(
  deps: ToolDeps,
  wiki: () => WikiService | null,
  trial: () => WikiService | null,
): McpToolProvider[] {
  const write = (
    a: { project?: string | undefined; wiki?: 'trial' | 'live' | undefined },
    fn: (c: Ctx) => unknown,
  ) => {
    if ((a.wiki ?? 'trial') === 'live')
      return withProject(deps, a.project, 'write', (pd) =>
        errorResult({ code: 'WIKI_SHADOW', message: SHADOW_REFUSAL }, pd),
      );
    return wikiCall(deps, trial, a.project, fn, { which: 'trial', access: 'write' });
  };

  /** Applies operations at once (a revision of their own), or adds them to a draft. */
  const run = (
    c: Ctx,
    ctx: McpToolContext | undefined,
    ops: readonly unknown[],
    o: { revision?: string | undefined; summary?: string | undefined },
  ) => {
    if (o.revision) {
      c.svc.revisionOf(c.slug, o.revision);
      const n = c.svc.addOperations(o.revision, ops);
      return {
        revision: o.revision,
        added: ops.length,
        operations: n.operations,
        applied: false,
        next: 'wiki_revision preview, then apply',
      };
    }
    const r = c.svc.edit(
      c.slug,
      { author: authorOf(ctx), ...(o.summary ? { summary: o.summary } : {}) },
      ops,
    );
    return applied(c, r);
  };

  const applied = (c: Ctx, r: ApplyResult) => {
    const v = c.svc.revisionInWords(r.revision);
    return {
      revision: r.revision,
      applied: true,
      ...(v.housekeeping ? { housekeeping: true } : {}),
      changes: v.changes.slice(0, CHANGES_SHOWN),
      ...(v.changes.length > CHANGES_SHOWN ? { more: v.changes.length - CHANGES_SHOWN } : {}),
      ...(Object.keys(r.refs).length ? { created: r.refs } : {}),
      ...(r.revert?.questions.length ? { questions: r.revert.questions } : {}),
      revert: `wiki_revert ${r.revision} undoes it`,
    };
  };

  const entityOf = (c: Ctx, x: string) => c.svc.resolveMention(c.slug, x);
  const dateSpec = (c: Ctx, x: string | null | undefined) =>
    x === undefined ? undefined : x === null ? null : dateOf(c.svc, c.slug, x);
  const value = (c: Ctx, v: z.infer<typeof valueArg>) =>
    typeof v === 'string'
      ? { text: v }
      : typeof v === 'number'
        ? { number: v }
        : 'entity' in v
          ? { entity: entityOf(c, v.entity) }
          : 'date' in v
            ? { date: dateOf(c.svc, c.slug, v.date) }
            : { enum: v.enum };

  const factOps = (c: Ctx, subject: string, facts: z.infer<typeof factArg>[]) =>
    facts.map((f) => {
      if (f.retract) {
        if (!f.fact) throw new WikiError('INVALID', 'Retracting needs the fact (f_…).');
        return { op: 'retract_fact', fact: f.fact };
      }
      const start = dateSpec(c, f.start);
      const end = dateSpec(c, f.end);
      return {
        op: 'set_fact',
        ...(f.fact ? { fact: f.fact } : { subject }),
        ...(f.property ? { property: f.property } : {}),
        ...(f.value !== undefined ? { value: value(c, f.value) } : {}),
        ...(f.role !== undefined ? { role: f.role } : {}),
        ...(start !== undefined ? { start } : {}),
        ...(end !== undefined ? { end } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.sources ? { sources: f.sources } : {}),
        ...(f.question !== undefined ? { question: f.question } : {}),
        ...(f.note !== undefined ? { note: f.note } : {}),
      };
    });

  const markdownOps = (c: Ctx, e: z.infer<typeof markdownEdit>) => c.svc.planMarkdown(c.slug, e);

  const revision = defineTool({
    name: 'wiki_revision',
    title: 'A revision of the wiki: open, add, preview, apply',
    access: 'write',
    description:
      'A revision groups changes so they apply together or not at all. action open (summary, workstream) gives a draft; add puts operations or annotated Markdown edits in it (the other write tools take revision too); preview says in words what it would change and what depends on it, keeping nothing; apply applies it (refused, naming the one block or fact and showing it now, if another change touched what it read); abandon gives it up; show reads any revision. A single change needs none of this: the write tools apply it at once. Cost: none (the wiki only).',
    inputSchema: z.object({
      action: z.enum(['open', 'add', 'preview', 'apply', 'abandon', 'show']),
      revision: ref('The revision (r_…); every action but open.').optional(),
      summary: summaryArg,
      workstream: ref('A workstream (w_…) the revision belongs to (open).').optional(),
      operations: z
        .array(z.record(z.string(), z.unknown()))
        .max(500)
        .optional()
        .describe('Raw operations (add): see wiki_guide topic operations.'),
      markdown: z.array(markdownEdit).max(50).optional().describe('Annotated Markdown edits (add).'),
      wiki: writeWikiArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        if (a.action === 'open') {
          const r = c.svc.openRevision(c.slug, {
            author: authorOf(ctx),
            ...(a.summary ? { summary: a.summary } : {}),
            ...(a.workstream ? { workstream: a.workstream } : {}),
          });
          return { revision: r, state: 'draft', next: 'add operations or markdown, then preview and apply' };
        }
        if (!a.revision) throw new WikiError('INVALID', `${a.action} needs the revision (r_…).`);
        c.svc.revisionOf(c.slug, a.revision);
        switch (a.action) {
          case 'add': {
            const ops = [
              ...(a.operations ?? []),
              ...(a.markdown ?? []).flatMap((e) => markdownOps(c, e).ops),
            ];
            if (!ops.length) throw new WikiError('INVALID', 'Nothing to add: give operations or markdown.');
            const n = c.svc.addOperations(a.revision, ops);
            return { revision: a.revision, added: ops.length, operations: n.operations };
          }
          case 'preview': {
            const p = c.svc.previewInWords(a.revision);
            return {
              revision: a.revision,
              wouldChange: p.changes.slice(0, 40),
              ...(p.changes.length > 40 ? { more: p.changes.length - 40 } : {}),
              housekeeping: p.housekeeping,
              ...(p.impact.length ? { dependsOnIt: p.impact } : {}),
              kept: 'nothing (a preview)',
            };
          }
          case 'apply':
            return applied(c, c.svc.apply(a.revision));
          case 'abandon':
            c.svc.abandon(c.slug, a.revision);
            return { revision: a.revision, state: 'abandoned' };
          case 'show': {
            const v = c.svc.revisionInWords(a.revision);
            return {
              ...v,
              changes: v.changes.slice(0, 40),
              ...(v.changes.length > 40 ? { more: v.changes.length - 40 } : {}),
            };
          }
        }
        return null;
      }),
  });

  const edit = defineTool({
    name: 'wiki_edit',
    title: 'Edit a wiki document as annotated Markdown',
    access: 'write',
    description:
      'Edits a document by sending back annotated Markdown as wiki_read gave it: one block, a run of blocks, a section (section: its heading) or the whole document (section: the document). Kept anchors are edits, blocks without one inserts, a new order moves, and in a section edit a left-out block is deleted. A mention names its entity by any name it has had; a name that means more than one entity, or none, is refused with the candidates (write the uid). Applied at once as a revision of its own unless revision is given. Cost: none (the wiki only).',
    inputSchema: markdownEdit.extend({
      summary: summaryArg,
      revision: revisionArg,
      wiki: writeWikiArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        const plan = markdownOps(c, a);
        if (plan.ops.length === 0)
          return {
            applied: false,
            changes: [],
            note: 'Nothing changed: the Markdown says what the document already says.',
          };
        return {
          planned: {
            edited: plan.edited.length,
            inserted: plan.inserted,
            deleted: plan.deleted.length,
            moved: plan.moved.length,
            unchanged: plan.unchanged,
          },
          ...run(c, ctx, plan.ops, a),
        };
      }),
  });

  const setFacts = defineTool({
    name: 'wiki_set_facts',
    title: 'Set facts of a wiki entity',
    access: 'write',
    description:
      'Sets, changes or retracts facts of one entity: each with its property, value (text, number, {entity}, {date}), role, the dates it holds from and until, and its canon (established, a deduction citing its sources, or unresolved on an open question). Dates are written in the world’s calendar. Applied at once unless revision is given. Cost: none (the wiki only).',
    inputSchema: z.object({
      entity: ref('The entity (uid, address or name) the new facts are about.'),
      facts: z.array(factArg).min(1).max(100),
      summary: summaryArg,
      revision: revisionArg,
      wiki: writeWikiArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) => write(a, (c) => run(c, ctx, factOps(c, entityOf(c, a.entity), a.facts), a)),
  });

  const create = defineTool({
    name: 'wiki_create',
    title: 'Create a wiki entity',
    access: 'write',
    description:
      'Creates an entity of a type (character, place, polity, event, …) with its name (and when it was first so called), optionally its facts and documents (each written as annotated Markdown without anchors). A character gets its first life. Applied at once unless revision is given; created gives the new uids. Cost: none (the wiki only).',
    inputSchema: z.object({
      type: z.string().min(1).max(60),
      name: z.string().min(1).max(300),
      nameFrom: date('When it was first so called.').optional(),
      person: ref('For an incarnation: the person (a character) it is a life of.').optional(),
      facts: z.array(factArg).max(100).optional(),
      documents: z
        .array(z.object({ name: z.string().min(1).max(200), markdown: z.string().max(400_000).optional() }))
        .max(20)
        .optional(),
      summary: summaryArg,
      revision: revisionArg,
      wiki: writeWikiArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        const ops: unknown[] = [
          {
            op: 'create_entity',
            ref: '$new',
            type: a.type,
            name: a.name,
            ...(a.nameFrom ? { nameStart: dateOf(c.svc, c.slug, a.nameFrom) } : {}),
            ...(a.person ? { person: entityOf(c, a.person) } : {}),
          },
          ...factOps(c, '$new', a.facts ?? []),
        ];
        (a.documents ?? []).forEach((d, i) => {
          const doc = `$doc${i}`;
          ops.push({ op: 'create_document', ref: doc, entity: '$new', name: d.name });
          if (d.markdown?.trim()) ops.push(...c.svc.planMarkdownNew(c.slug, doc, d.markdown, `d${i}_`).ops);
        });
        return run(c, ctx, ops, a);
      }),
  });

  const rename = defineTool({
    name: 'wiki_rename',
    title: 'Rename a wiki entity from a date',
    access: 'write',
    description:
      'Gives an entity a new name from a date in the world: the name in use ends there and nothing earlier is rewritten (its old names still find it). Applied at once unless revision is given. Cost: none (the wiki only).',
    inputSchema: z.object({
      entity: ref('The entity (uid, address or name).'),
      name: z.string().min(1).max(300),
      from: date('When the new name begins (in the world’s calendar).'),
      summary: summaryArg,
      revision: revisionArg,
      wiki: writeWikiArg,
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
              op: 'rename_entity',
              entity: entityOf(c, a.entity),
              name: a.name,
              start: dateOf(c.svc, c.slug, a.from),
            },
          ],
          a,
        ),
      ),
  });

  const rehome = defineTool({
    name: 'wiki_rehome',
    title: 'Move a wiki document to another entity',
    access: 'write',
    description:
      'Moves a document to another entity, keeping its uid; to may be an existing entity or a new one ({type, name}: created in the same revision, as when a region is split out of a polity). facts: the facts the document owns move with it (move, the default) or stay with the entity they describe (keep). Revertible. Cost: none (the wiki only).',
    inputSchema: z.object({
      document: ref('The document (d_…).'),
      to: z.union([
        ref('An entity (uid, address or name).'),
        z.object({ type: z.string().min(1), name: z.string().min(1).max(300) }).strict(),
      ]),
      facts: z.enum(['move', 'keep']).optional(),
      summary: summaryArg,
      revision: revisionArg,
      wiki: writeWikiArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        const ops: unknown[] = [];
        let to: string;
        if (typeof a.to === 'string') to = entityOf(c, a.to);
        else {
          ops.push({ op: 'create_entity', ref: '$to', type: a.to.type, name: a.to.name });
          to = '$to';
        }
        ops.push({ op: 'rehome_document', document: a.document, to, facts: a.facts ?? 'move' });
        return run(c, ctx, ops, a);
      }),
  });

  const merge = defineTool({
    name: 'wiki_merge',
    title: 'Merge one wiki entity into another',
    access: 'write',
    description:
      'Merges from into into: its documents (a clashing name is told apart), facts (duplicates collapse; two different values of a one-at-a-time field are contested, never chosen), names (aliases of into), references with their words, links, tags, depictions, relationship participation, and question and ruling scope. from becomes a redirect: its addresses and names still lead to into. Different types only with allowTypeChange. Revertible (wiki_revert restores both, later edits kept). Cost: none (the wiki only).',
    inputSchema: z.object({
      from: ref('The entity merged away (uid, address or name).'),
      into: ref('The entity that remains.'),
      allowTypeChange: z.boolean().optional(),
      summary: summaryArg,
      revision: revisionArg,
      wiki: writeWikiArg,
      project: projectArg,
    }),
    annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true },
    handler: (a, ctx) =>
      write(a, (c) =>
        run(
          c,
          ctx,
          [
            {
              op: 'merge_entities',
              from: entityOf(c, a.from),
              into: entityOf(c, a.into),
              ...(a.allowTypeChange ? { allowTypeChange: true } : {}),
            },
          ],
          a,
        ),
      ),
  });

  const revert = defineTool({
    name: 'wiki_revert',
    title: 'Revert a wiki revision',
    access: 'write',
    description:
      'Reverts an applied revision (a revert too): a new revision that puts back what it changed, keeping later edits where they touched other words; where a later edit changed the same thing, an open question with both versions is left for the owner. Cost: none (the wiki only).',
    inputSchema: z.object({
      revision: ref('The applied revision (r_…).'),
      summary: summaryArg,
      wiki: writeWikiArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a, ctx) =>
      write(a, (c) => {
        c.svc.revisionOf(c.slug, a.revision);
        return applied(
          c,
          c.svc.revert(c.slug, a.revision, {
            author: authorOf(ctx),
            ...(a.summary ? { summary: a.summary } : {}),
          }),
        );
      }),
  });

  const workstream = defineTool({
    name: 'wiki_workstream',
    title: 'A workstream: the hand-off of a piece of work',
    access: 'write',
    description:
      'A workstream holds a piece of work across conversations: open one (title), record a creative decision agreed in conversation (decide), or show it (its decisions and revisions). Cost: none (the wiki only).',
    inputSchema: z.object({
      action: z.enum(['open', 'decide', 'show']),
      title: z.string().min(1).max(200).optional(),
      workstream: ref('The workstream (w_…).').optional(),
      decision: z.string().min(1).max(1000).optional(),
      wiki: writeWikiArg,
      project: projectArg,
    }),
    annotations: WRITE_ANNOTATIONS,
    handler: (a) =>
      write(a, (c) => {
        if (a.action === 'open') {
          if (!a.title) throw new WikiError('INVALID', 'open needs a title.');
          return { workstream: c.svc.workstream(c.slug, a.title) };
        }
        if (!a.workstream) throw new WikiError('INVALID', `${a.action} needs the workstream (w_…).`);
        if (a.action === 'decide') {
          if (!a.decision) throw new WikiError('INVALID', 'decide needs the decision.');
          c.svc.decide(a.workstream, a.decision);
        }
        return c.svc.workstreamView(c.slug, a.workstream);
      }),
  });

  const ask = defineTool({
    name: 'wiki_ask',
    title: 'Ask the owner a question',
    access: 'write',
    description:
      'Leaves the owner an open question (on the Questions page): the question (at most 200 characters), the sides to choose between (each at most 80), and the context they need (at most 300), naming the entities, facts or blocks it is about. Ask rather than guess. Cost: none (the wiki only).',
    inputSchema: z.object({
      question: z.string().min(1).max(200),
      sides: z.array(z.string().min(1).max(80)).max(6).optional(),
      context: z.string().min(1).max(300).optional(),
      about: z.array(ref('An entity, fact or block uid.')).max(20).optional(),
      revision: revisionArg,
      wiki: writeWikiArg,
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
              op: 'open_question',
              ref: '$q',
              text: a.question,
              ...(a.about ? { items: a.about.map((x) => (/^[efb]_/.test(x) ? x : entityOf(c, x))) } : {}),
              ...(a.sides ? { sides: a.sides } : {}),
              ...(a.context ? { context: a.context } : {}),
            },
          ],
          { revision: a.revision, summary: `Question: ${a.question.slice(0, 80)}` },
        ),
      ),
  });

  const ruling = defineTool({
    name: 'wiki_ruling',
    title: 'Record the owner’s ruling',
    access: 'write',
    description:
      'Records a ruling the owner made in this conversation: what was decided (summary), the owner’s own words, the day, and its scope (entities and facts); a later ruling may supersede an earlier one. Only for the owner’s explicit decisions, never an inference. Cost: none (the wiki only).',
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
      wiki: writeWikiArg,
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
      'How to write to the wiki: annotated Markdown, revisions, operations, rehome and merge, and the trial wiki. Cost: none.',
    inputSchema: z.object({
      topic: z.enum(['overview', 'markdown', 'revisions', 'operations', 'structure', 'trial']).optional(),
      project: projectArg,
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (a) =>
      withProject(deps, a.project, 'read', (pd) => {
        const topic = a.topic ?? 'overview';
        return render({ topic, guide: WIKI_GUIDE[topic], topics: Object.keys(WIKI_GUIDE) }, pd);
      }),
  });

  return [revision, edit, setFacts, create, rename, rehome, merge, revert, workstream, ask, ruling, guide];
}

export const WIKI_GUIDE: Record<string, string> = {
  overview:
    'Read with wiki_read, wiki_entity and wiki_search; write with wiki_edit (prose, as annotated Markdown), wiki_set_facts (facts), wiki_create, wiki_rename, wiki_rehome, wiki_merge. Each write is a revision: applied at once, or grouped in a draft (wiki_revision open, add, preview, apply). Every revision can be reverted (wiki_revert), and the owner sees each one on the Wiki review page with its author and a diff in words. While the live wiki is a shadow of LegendKeeper, write to the trial wiki (the default). Ask the owner (wiki_ask) rather than guess.',
  markdown:
    'wiki_read gives annotated Markdown: each block after its anchor line <!-- b_… -->, which may carry the block’s attributes as JSON (containers, an image’s file, a shape). Send it back with the anchors kept: a kept anchor is an edit of that block (only if its words changed), a block without an anchor is new, a new order moves blocks, and in a section edit (section: the heading, or the document for all of it) a block left out is deleted. Mentions: [[Entity name|words written]] or [[e_…|words]]; [[Name]] alone when the words are the name; |follow makes the words follow renames. A name that means more than one entity, or none, is refused with the candidates: write the uid. Fact references {{f_…|value}} keep the fact; the value is regenerated. Containers are block quotes opened by > [!NOTE] (a callout; also INFO, WARNING, …), > **▸ Title** (an expand) or > **Secret**; a new block written inside one continues it. A table read by rows (<!-- b_… rows 3–40 of 900 -->) is edited by those rows only. A block read in parts by character cannot be edited from a part.',
  revisions:
    'wiki_revision open → add (operations or markdown edits; the other write tools take revision) → preview (what would change, in words, and what depends on it; nothing kept) → apply. Apply is refused if another change touched a block or fact the revision read since: the error names it and shows it now; read it again and redo the change. Housekeeping (formatting, whitespace, link targets, spelling only) is decided by the wiki from what changed, never claimed.',
  operations:
    'Raw operations (wiki_revision add): create_entity {type, name, ref}, rename_entity {entity, name, start}, set_fact {fact | subject, property, value, start, end, status, sources, question}, retract_fact {fact}, create_document {entity, name, ref}, insert_block {document, after|before, content, ref}, edit_block {block, content}, delete_block {block}, move_block {block, after|before}, open_question {text, items, sides, context}, create_ruling {summary, words, decidedOn, scope}, rehome_document {document, to, facts}, merge_entities {from, into, allowTypeChange}. A later operation may name what an earlier one created by its ref ($name). Prefer wiki_edit for prose.',
  structure:
    'wiki_rehome moves a document to another entity (keeping its uid); to {type, name} creates the entity in the same revision (a region split out of a polity). facts move (the default) or keep. wiki_merge folds one entity into another: documents, facts (duplicates collapse, conflicting single values are contested), names (as aliases), references (their words kept), links, tags, depictions and participation, question and ruling scope; the merged entity redirects. Different types need allowTypeChange. Both are revertible.',
  trial:
    'The trial wiki is a copy of the live wiki (same uids, same images) that the owner clones from the dashboard or with npm run wiki:clone, and can throw away and clone again. Write tools default to it while the live wiki is a shadow of LegendKeeper; read it with wiki: "trial". Nothing written there reaches the live wiki or LegendKeeper, and every result says so.',
};
