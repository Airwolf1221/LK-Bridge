/**
 * W4b.1 (ADR 0120): the fiction tools, on the wiki. Today's narrative tools (arkona_story_create, arkona_chapter_plan,
 * arkona_chapter_save, arkona_chapter_insert, arkona_chapter_move, arkona_chapter_context, arkona_chapter_check,
 * arkona_promote_from_chapter) rebuilt with the same behaviour: a story is wiki data (src/wiki/narrative.ts), each write
 * a revision on the owner's Review page that Revert undoes, and in shadow they work on the trial wiki.
 *
 * The service behind them is src/wiki/fiction.ts; the write helpers (which wiki, a revision of its own, the result in
 * words) are wiki-write.ts's, handed over as a kit.
 */
import * as z from 'zod';
import type { McpToolContext, McpToolProvider, McpToolResult } from '../server.js';
import { Fiction } from '../../wiki/fiction.js';
import { WikiError } from '../../wiki/store.js';
import { defineTool } from './define.js';
import { projectArg, type ToolDeps } from './shape.js';
import { dateOf, type Ctx } from './wiki.js';

const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;
const READ = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** What wiki-write.ts hands over: its write helpers and argument schemas. */
export interface FictionKit {
  readonly write: (
    a: { project?: string | undefined; wiki?: 'trial' | 'live' | undefined },
    fn: (c: Ctx) => unknown,
  ) => McpToolResult | Promise<McpToolResult>;
  readonly read: (
    a: { project?: string | undefined; wiki?: 'trial' | 'live' | undefined },
    fn: (c: Ctx) => unknown,
  ) => McpToolResult | Promise<McpToolResult>;
  readonly run: (
    c: Ctx,
    ctx: McpToolContext | undefined,
    ops: readonly unknown[],
    o: { revision?: string | undefined; summary?: string | undefined },
  ) => Record<string, unknown>;
  readonly entityOf: (c: Ctx, x: string, revision?: string) => string;
  readonly factOps: (c: Ctx, subject: string, facts: never[], revision?: string) => unknown[];
  readonly nameOps: (c: Ctx, names: never, revision?: string, taken?: Set<string>) => unknown[];
  readonly freshRef: (c: Ctx, revision: string | undefined, name: string, taken: Set<string>) => string;
  readonly factArg: z.ZodType;
  readonly namesArg: z.ZodType;
  readonly wikiArg: z.ZodType<'trial' | 'live' | undefined>;
}

const text = (max: number, what: string) => z.string().min(1).max(max).describe(what);
const numberArg = z.number().int().min(1).max(9999);
const storyArg = text(300, 'The story: its title, or its document (d_…) as wiki_story gives it.');
const continuityArg = text(
  200,
  'The continuity (Main CANON, or an AU), when two stories share a title.',
).optional();
const summaryArg = text(300, 'What the change is, in a few words (shown on the Review page).').optional();
const chapterRef = {
  story: storyArg.optional(),
  continuity: continuityArg,
  number: numberArg.optional().describe('The chapter’s number (with story).'),
  chapter: text(40, 'Or the chapter, or its plan, by document (d_…).').optional(),
};

export function wikiFictionTools(deps: ToolDeps, kit: FictionKit): McpToolProvider[] {
  const { write, read, run, entityOf } = kit;
  const wikiArg = kit.wikiArg.describe(
    'Which wiki: in shadow the trial (the default; the live wiki takes no writes from agents), in primary the live wiki (the default).',
  );
  const fiction = (c: Ctx) => new Fiction(c.svc, c.slug);
  const date = (c: Ctx, t: string) => dateOf(c.svc, c.slug, t);
  const entities = (c: Ctx, xs: readonly string[] | undefined) => xs?.map((x) => entityOf(c, x));

  const story = defineTool({
    name: 'wiki_story',
    title: 'A story in the wiki: its acts, plans and chapters (read-only)',
    access: 'read',
    description:
      'Fiction in the wiki (wiki_guide topic fiction). Without story: the wiki’s stories and life maps, by continuity. With story: the story as acts, then each chapter position in order with its plan (planned date, Question Gate open or closed) and its chapter (dateline, status, POV, any Drafting Gate override), each by document (d_…) for wiki_read. Narrative documents are fiction, never canon evidence. Cost: none (the wiki only).',
    inputSchema: z.object({
      story: storyArg.optional(),
      continuity: continuityArg,
      wiki: wikiArg,
      project: projectArg,
    }),
    annotations: READ,
    handler: (a) =>
      read(a, (c) => {
        const f = fiction(c);
        if (!a.story) {
          const all = f.stories();
          return {
            stories: all.filter((s) => s.role === 'story'),
            lifeMaps: all
              .filter((s) => s.role === 'lifeMap')
              .map(({ uid, title, continuity }) => ({ uid, title, continuity })),
            continuities: f.continuities(),
          };
        }
        return f.view(f.story(a.story, a.continuity));
      }),
  });

  const storyCreate = defineTool({
    name: 'wiki_story_create',
    title: 'Create a story: its map and acts',
    access: 'write',
    description:
      'Makes a story in a continuity: its Story Map (the story’s own document) and, when acts are given, an Act Map for each (Act 1 Map, Act 2 Map, …), in one revision, as narrative documents in the folder “<continuity> › <title>”. A new continuity (an AU) only when the owner has said so (newContinuity: true). New maps take the headings of the wiki’s existing maps. Then plan chapters (wiki_chapter_plan). Applied at once, revertible. Cost: none (the wiki only).',
    inputSchema: z.object({
      continuity: text(200, 'Main CANON, or an existing AU (or a new one, with newContinuity).'),
      title: text(200, 'The story’s title.'),
      acts: z.array(text(150, 'An act’s title.')).max(20).optional().describe('The acts’ titles, in order.'),
      span: text(200, 'The story’s span: a date or range the calendar reads.').optional(),
      principal: z.array(text(300, 'A character (uid, address or name).')).max(50).optional(),
      newContinuity: z.literal(true).optional().describe('Start a new continuity (the owner said so).'),
      summary: summaryArg,
      wiki: wikiArg,
      project: projectArg,
    }),
    annotations: WRITE,
    handler: (a, ctx) =>
      write(a, (c) => {
        const p = fiction(c).createStory({
          continuity: a.continuity,
          title: a.title,
          ...(a.acts ? { acts: a.acts } : {}),
          ...(a.span ? { span: date(c, a.span) } : {}),
          ...(a.principal ? { principal: entities(c, a.principal)! } : {}),
          ...(a.newContinuity ? { newContinuity: true } : {}),
        });
        return {
          ...run(c, ctx, p.ops, { summary: a.summary ?? p.summary }),
          story: p.story,
          ...(p.acts.length ? { acts: p.acts } : {}),
          notes: p.notes,
        };
      }),
  });

  const plan = defineTool({
    name: 'wiki_chapter_plan',
    title: 'Create or update a chapter plan',
    access: 'write',
    description:
      'Makes “Chapter <n> Plan” in its story (and act), or updates the plan of that number: its title, planned date, POV, Question Gate and status, and its questions for the owner. A new plan’s Question Gate starts open, and wiki_chapter_save refuses the chapter until it is closed (the Drafting Gate): the gate is the plan’s own open questions (questions here, or wiki_ask about the plan’s document), so it opens for drafting when the owner has answered them; with no questions, close it (gate: closed) once the plan is settled in conversation. Write the plan’s text with markdown (a new plan) or wiki_edit. Numbers run across the whole story; act is needed only where the number does not say which. Applied at once, revertible. Cost: none (the wiki only).',
    inputSchema: z.object({
      story: storyArg,
      continuity: continuityArg,
      number: numberArg.describe('The chapter’s number.'),
      act: numberArg
        .optional()
        .describe('Its act, when the story has acts and the number does not say which.'),
      title: text(150, 'The chapter’s working title.').optional(),
      plannedDate: text(200, 'The planned in-world date (the calendar reads it).').nullable().optional(),
      pov: text(300, 'The POV character (uid, address or name).').nullable().optional(),
      gate: z.enum(['open', 'closed']).optional().describe('Open or close the Question Gate.'),
      status: text(100, 'Planning status (Planned, Ready, Drafted, …).').optional(),
      questions: z
        .array(
          z
            .object({
              question: z.string().min(1).max(200),
              sides: z.array(z.string().min(1).max(80)).max(6).optional(),
              context: z.string().min(1).max(300).optional(),
            })
            .strict(),
        )
        .max(20)
        .optional()
        .describe('Questions for the owner, about the plan: the gate stays open until they are answered.'),
      markdown: z
        .string()
        .min(1)
        .max(200_000)
        .optional()
        .describe(
          'A new plan’s text (annotated Markdown without anchors), in place of the template’s headings.',
        ),
      summary: summaryArg,
      wiki: wikiArg,
      project: projectArg,
    }),
    annotations: WRITE,
    handler: (a, ctx) =>
      write(a, (c) => {
        const f = fiction(c);
        const s = f.story(a.story, a.continuity);
        const p = f.plan({
          story: s,
          number: a.number,
          ...(a.act !== undefined ? { act: a.act } : {}),
          ...(a.title ? { title: a.title } : {}),
          ...(a.plannedDate !== undefined
            ? { date: a.plannedDate === null ? null : date(c, a.plannedDate) }
            : {}),
          ...(a.pov !== undefined ? { pov: a.pov === null ? null : entityOf(c, a.pov) } : {}),
          ...(a.gate ? { gate: a.gate } : {}),
          ...(a.status ? { status: a.status } : {}),
          ...(a.questions ? { questions: a.questions } : {}),
        });
        let ops = p.ops;
        if (a.markdown) {
          if (!p.created)
            throw new WikiError(
              'INVALID',
              'The plan exists: edit its text with wiki_edit (read it with wiki_read first).',
            );
          // The text in place of the template's headings.
          ops = [
            ...ops.filter((o) => (o as { op: string }).op !== 'insert_block'),
            ...c.svc.planMarkdownNew(c.slug, '$plan', a.markdown, 'pm').ops,
          ];
        }
        return {
          ...run(c, ctx, ops, { summary: a.summary ?? p.summary }),
          plan: p.plan,
          new: p.created,
          notes: p.notes,
        };
      }),
  });

  const save = defineTool({
    name: 'wiki_chapter_save',
    title: 'Save a chapter’s prose',
    access: 'write',
    description:
      'Saves a chapter as a revision of its document. A new number makes “Chapter <n> - <Title>” in its story (and act), linked with its plan both ways; an existing chapter is revised IN PLACE: read it (wiki_read) and pass chapter: its d_… (else refused). The dateline is written by the tool as the first block, from inWorldDate (and place): a dateline you put first is replaced. The Drafting Gate: while the chapter’s plan has its Question Gate open (open questions on the plan, or the gate left open), the save is refused unless overrideGate: {reason}, recorded on the chapter and on Review. The prose is read back from the wiki word for word (readBack). Chapter prose is fiction: it is not held to the names check, and nothing in it becomes canon unless the owner asks (wiki_promote_from_chapter). Next: wiki_chapter_check. Cost: none (the wiki only).',
    inputSchema: z.object({
      story: storyArg,
      continuity: continuityArg,
      number: numberArg.describe('The chapter’s number.'),
      chapter: text(
        40,
        'Revising: the chapter’s document (d_…), as wiki_story or wiki_read gave it.',
      ).optional(),
      title: text(
        150,
        'Its title (a new chapter takes its plan’s working title unless given one; a new title renames it).',
      ).optional(),
      act: numberArg
        .optional()
        .describe('Its act, when the story has acts and the number does not say which.'),
      inWorldDate: text(
        200,
        'The in-world date: exact, or an approximate range (the dateline is written from it).',
      ),
      place: text(200, 'The place, after the date in the dateline.').nullable().optional(),
      pov: text(300, 'The POV character (uid, address or name).').optional(),
      charactersPresent: z.array(text(300, 'A character (uid, address or name).')).max(100).optional(),
      locations: z.array(text(300, 'A place (uid, address or name).')).max(100).optional(),
      status: text(100, 'Draft status (Draft, Revised, Final, …).').optional(),
      markdown: z
        .string()
        .min(1)
        .max(400_000)
        .describe(
          'The prose, in annotated Markdown (wiki_guide markdown), without the dateline. Revising: as wiki_read gave it, anchors kept.',
        ),
      overrideGate: z
        .object({ reason: z.string().trim().min(1).max(500) })
        .strict()
        .optional()
        .describe(
          'Save although the plan’s Question Gate is open: why (recorded on the chapter and on Review).',
        ),
      summary: summaryArg,
      wiki: wikiArg,
      project: projectArg,
    }),
    annotations: WRITE,
    handler: (a, ctx) =>
      write(a, (c) => {
        const f = fiction(c);
        const s = f.story(a.story, a.continuity);
        const p = f.save({
          story: s,
          number: a.number,
          ...(a.chapter ? { chapter: a.chapter } : {}),
          ...(a.title ? { title: a.title } : {}),
          ...(a.act !== undefined ? { act: a.act } : {}),
          date: date(c, a.inWorldDate),
          ...(a.place !== undefined ? { place: a.place } : {}),
          ...(a.pov ? { pov: entityOf(c, a.pov) } : {}),
          ...(a.charactersPresent ? { present: entities(c, a.charactersPresent)! } : {}),
          ...(a.locations ? { locations: entities(c, a.locations)! } : {}),
          ...(a.status ? { status: a.status } : {}),
          markdown: a.markdown,
          ...(a.overrideGate ? { override: a.overrideGate.reason } : {}),
        });
        const summary = a.summary ?? p.summary;
        const r = run(c, ctx, p.ops, {
          summary:
            p.gate?.state === 'open' && a.overrideGate
              ? `${summary}: ${a.overrideGate.reason}`.slice(0, 300)
              : summary,
        });
        const back = f.readBack(p.chapter, p.prose);
        return {
          ...r,
          chapter: p.chapter,
          new: p.created,
          dateline: p.dateline,
          readBack: back.matches
            ? `verified: the ${back.blocks} blocks after the dateline read back word for word`
            : { matches: false, differences: back.differences },
          notes: p.notes,
          next: 'wiki_chapter_check reads it against canon at its date.',
        };
      }),
  });

  const insert = defineTool({
    name: 'wiki_chapter_insert',
    title: 'Insert a chapter and renumber the rest',
    access: 'write',
    description:
      'Makes room for a chapter at position `at`: every chapter and plan numbered `at` or more moves up by one, in ONE revision (their names and numbers; prose never changes), and the new chapter’s plan is made at `at` (Question Gate open; write the chapter with wiki_chapter_save once it is closed). act: needed only where the position does not say which. Applied at once, revertible. Cost: none (the wiki only).',
    inputSchema: z.object({
      story: storyArg,
      continuity: continuityArg,
      at: numberArg.describe('The new chapter’s number.'),
      act: numberArg.optional(),
      title: text(150, 'The new chapter’s working title.'),
      summary: summaryArg,
      wiki: wikiArg,
      project: projectArg,
    }),
    annotations: WRITE,
    handler: (a, ctx) =>
      write(a, (c) => {
        const f = fiction(c);
        const p = f.insert({
          story: f.story(a.story, a.continuity),
          at: a.at,
          ...(a.act !== undefined ? { act: a.act } : {}),
          title: a.title,
        });
        return { ...run(c, ctx, p.ops, { summary: a.summary ?? p.summary }), plan: p.plan, notes: p.notes };
      }),
  });

  const move = defineTool({
    name: 'wiki_chapter_move',
    title: 'Move a chapter to another position or act',
    access: 'write',
    description:
      'Moves chapter `from` (and its plan) to position `to`, renumbering every chapter and plan in between, in ONE revision (names and numbers; prose never changes), into another act when its new position (or act) says so. Applied at once, revertible. Cost: none (the wiki only).',
    inputSchema: z.object({
      story: storyArg,
      continuity: continuityArg,
      from: numberArg.describe('The chapter’s number now.'),
      to: numberArg.describe('Its number after the move.'),
      act: numberArg.optional().describe('The act it moves into, when the position does not say which.'),
      summary: summaryArg,
      wiki: wikiArg,
      project: projectArg,
    }),
    annotations: WRITE,
    handler: (a, ctx) =>
      write(a, (c) => {
        const f = fiction(c);
        if (a.from === a.to) return { applied: false, note: 'It is already there: nothing changed.' };
        const p = f.move({
          story: f.story(a.story, a.continuity),
          from: a.from,
          to: a.to,
          ...(a.act !== undefined ? { act: a.act } : {}),
        });
        return { ...run(c, ctx, p.ops, { summary: a.summary ?? p.summary }), notes: p.notes };
      }),
  });

  const context = defineTool({
    name: 'wiki_chapter_context',
    title: 'What canon a chapter needs, as of its date (read-only)',
    access: 'read',
    description:
      'The smallest sufficient canon for drafting a chapter, as of its in-world date (the chapter’s, else its plan’s planned date, else date): the POV, the characters present and the locations as they stood then (names held then, facts, lives, relationships, events, open questions), the dated events around it, the plan’s canon constraints and closing state with its Question Gate, and the previous chapter’s closing. Each part says whether it is canon or narrative: a plan or a chapter is never canon evidence. Cost: none (the wiki only).',
    inputSchema: z.object({
      ...chapterRef,
      date: text(200, 'Read canon as of this date instead (the calendar reads it).').optional(),
      wiki: wikiArg,
      project: projectArg,
    }),
    annotations: READ,
    handler: (a) =>
      read(a, (c) =>
        fiction(c).context({
          ...(a.story ? { story: a.story } : {}),
          ...(a.continuity ? { continuity: a.continuity } : {}),
          ...(a.number !== undefined ? { number: a.number } : {}),
          ...(a.chapter ? { document: a.chapter } : {}),
          ...(a.date ? { date: date(c, a.date) } : {}),
        }),
      ),
  });

  const check = defineTool({
    name: 'wiki_chapter_check',
    title: 'A saved chapter against canon at its date (read-only)',
    access: 'read',
    description:
      'Reads a SAVED chapter against canon at its in-world date. People: a character not yet born or recorded dead at the date (or possibly so, where the dates are not precise enough), each life of a person read; characters present the prose never names, and characters the prose names who are not listed present. Ages written in the prose (“aged 14”, “a 14-year-old”) against the birth recorded. Names in the prose that are no entity (new-lore candidates) or only a stub; mentions of what is gone; locations deleted. Each item is labelled Contradicts canon, Not in canon (candidate) or Unestablished in canon. It never edits anything: offer candidates to the owner with wiki_promote_from_chapter. Cost: none (the wiki only).',
    inputSchema: z.object({ ...chapterRef, wiki: wikiArg, project: projectArg }),
    annotations: READ,
    handler: (a) =>
      read(a, (c) =>
        fiction(c).check({
          ...(a.story ? { story: a.story } : {}),
          ...(a.continuity ? { continuity: a.continuity } : {}),
          ...(a.number !== undefined ? { number: a.number } : {}),
          ...(a.chapter ? { document: a.chapter } : {}),
        }),
      ),
  });

  const itemArg = z
    .object({
      candidate: text(300, 'The item of wiki_chapter_check it comes from (its name or what).'),
      as: z.enum(['entity', 'facts', 'text']),
      type: text(60, 'as entity: its type (character, place, …).').optional(),
      name: text(300, 'as entity: its name.').optional(),
      entity: text(300, 'as facts or text: the existing entity (uid, address or name).').optional(),
      facts: z
        .array(kit.factArg)
        .max(50)
        .optional()
        .describe('as entity or facts: the facts, as wiki_set_facts takes them.'),
      document: text(
        40,
        'as text: the document (d_…) the Markdown is added to (default: the entity’s first).',
      ).optional(),
      markdown: z
        .string()
        .min(1)
        .max(50_000)
        .optional()
        .describe('as entity or text: prose (annotated Markdown without anchors).'),
    })
    .strict();

  const promote = defineTool({
    name: 'wiki_promote_from_chapter',
    title: 'Make what a chapter invents canon, at the owner’s request',
    access: 'write',
    description:
      'ONLY when the owner has asked for it in this conversation (ownerAsked: their words): turns items of wiki_chapter_check into canon, as ONE revision of ordinary wiki writes: a new entity (as entity: type, name, facts, prose), facts of an existing one (as facts), or prose added to an existing document (as text). YOU write the canon; the chapter’s prose is never copied in as canon by itself. The names check applies to the prose (names), and the revision’s summary and each new fact’s note cite the chapter (“introduced in Chapter n of <story>”); the chapter is never a source of a deduction. Nothing in a chapter becomes canon unless this is called; silence is never acceptance. Applied at once, revertible. Cost: none (the wiki only).',
    inputSchema: z.object({
      ...chapterRef,
      ownerAsked: text(1000, 'The owner’s words asking for this, as they said them in this conversation.'),
      items: z.array(itemArg).min(1).max(20),
      names: kit.namesArg,
      wiki: wikiArg,
      project: projectArg,
    }),
    annotations: WRITE,
    handler: (a, ctx) =>
      write(a, (c) => {
        const f = fiction(c);
        const { story: s, doc: ch } = f.find(
          {
            ...(a.story ? { story: a.story } : {}),
            ...(a.continuity ? { continuity: a.continuity } : {}),
            ...(a.number !== undefined ? { number: a.number } : {}),
            ...(a.chapter ? { document: a.chapter } : {}),
          },
          'chapter',
        );
        if (!ch) throw new WikiError('NOT_FOUND', 'Name a saved chapter.');
        const cite = `introduced in Chapter ${ch.narrative.number} of “${s.narrative.title}”`;
        const taken = new Set<string>();
        const withNote = (facts: unknown[] | undefined) =>
          (facts ?? []).map((x) => {
            const fx = x as { fact?: string; note?: string | null };
            return fx.fact || fx.note !== undefined ? fx : { ...fx, note: cite };
          }) as never[];
        const ops: unknown[] = [];
        for (const it of a.items) {
          if (it.as === 'entity') {
            if (!it.type || !it.name)
              throw new WikiError('INVALID', `${it.candidate}: as entity needs type and name.`);
            const me = kit.freshRef(c, undefined, it.name, taken);
            ops.push(
              { op: 'create_entity', ref: me, type: it.type, name: it.name },
              ...kit.factOps(c, me, withNote(it.facts)),
            );
            if (it.markdown) {
              const doc = kit.freshRef(c, undefined, `${it.name} document`, taken);
              ops.push(
                { op: 'create_document', ref: doc, entity: me, name: it.name },
                ...c.svc.planMarkdownNew(c.slug, doc, it.markdown, `${doc.slice(1)}_`).ops,
              );
            }
            continue;
          }
          if (!it.entity && !it.document)
            throw new WikiError('INVALID', `${it.candidate}: as ${it.as} needs the existing entity.`);
          if (it.as === 'facts') {
            if (!it.facts?.length) throw new WikiError('INVALID', `${it.candidate}: as facts needs facts.`);
            ops.push(...kit.factOps(c, entityOf(c, it.entity!), withNote(it.facts)));
            continue;
          }
          if (!it.markdown) throw new WikiError('INVALID', `${it.candidate}: as text needs markdown.`);
          let doc = it.document;
          if (!doc) {
            const e = c.svc.entity(c.slug, entityOf(c, it.entity!));
            doc = e.documents[0]?.uid;
            if (!doc)
              throw new WikiError(
                'INVALID',
                `${it.candidate}: ${e.name} has no document: name one, or make one.`,
              );
          }
          const blocks = c.svc.document(doc).blocks;
          ops.push(
            // W4d.1 (ADR 0128, item 4): every item's new blocks get refs of their own in the one revision.
            ...c.svc.planMarkdown(
              c.slug,
              {
                document: doc,
                markdown: it.markdown,
                ...(blocks.length ? { after: blocks[blocks.length - 1]!.uid } : {}),
              },
              taken,
            ).ops,
          );
        }
        ops.push(...kit.nameOps(c, a.names as never, undefined, taken));
        const r = run(c, ctx, ops, {
          summary: `Canon ${cite}: ${a.items.map((i) => i.candidate).join(', ')}`.slice(0, 300),
        });
        return { cite, ownerAsked: a.ownerAsked, ...r };
      }),
  });

  return [story, storyCreate, plan, save, insert, move, context, check, promote];
}
