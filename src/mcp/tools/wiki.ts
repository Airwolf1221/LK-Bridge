/**
 * W2a (ADR 0105; design topic 5): the wiki's read-only MCP tools. Registered only when WIKI_ENABLED; the same
 * authentication and scopes as every other read tool; no LegendKeeper request, ever (they read the wiki's own
 * database). During the shadow period the wiki is a copy kept in step with LegendKeeper: agents read it and compare it,
 * and write nothing to it (there are no wiki write tools until W3).
 *
 * The wiki for a project is the one whose slug is the project's name (the importer names it so).
 */
import { tagKey, tagIndex } from '../../wiki/tags.js';
import * as z from 'zod';
import { questionFilters, questionOptions } from '../../wiki/question-filter.js';
import type { BlockContent, Frame } from '../../wiki/content.js';
import type { DateSpec } from '../../wiki/dates.js';
import { markdownPage } from '../../wiki/markdown-page.js';
import type { MarkdownContext } from '../../wiki/markdown.js';
import type { WikiService, QuestionView } from '../../wiki/service.js';
import { type FactView } from '../../wiki/service.js';
import { WikiError } from '../../wiki/store.js';
import { writtenDateSpec } from '../../wiki/written-dates.js';
import { viewOf } from '../../wiki/views.js';
import { FINDING_KINDS } from '../../wiki/checks/findings.js';
import type { McpToolProvider } from '../server.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { wikiImageTool } from './wiki-image.js';
import { authorOf } from './wiki-write.js';
import type { ArtImports } from '../../wiki/images/art-import.js';
import type { Thumbnails } from '../../wiki/images/thumbs.js';
import { errorResult, projectArg, render, withProject, type ProjectDeps, type ToolDeps } from './shape.js';
import { markUids, stripMarks } from '../../wiki/read-marks.js';
import { lifeTab, lifeText, LIFE_TEXT_MAX } from '../../wiki/life-tab.js';
import { readDate } from '../../wiki/reader.js';
import { factDetails } from '../../wiki/fact-details.js';

/** The most characters one `wiki_read` call returns (design 5B: never a whole 150,000-character page at once). */
export const WIKI_READ_MAX_CHARS = 40_000;
export const WIKI_READ_DEFAULT_CHARS = 12_000;

const SHADOW_NOTE =
  ' The wiki is a shadow of LegendKeeper (the source of truth); only the import writes to it.';
/** W3b (ADR 0114): in primary the wiki holds the canon. W4f (ADR 0135): there is one wiki, so no note is needed. */
const PRIMARY_NOTE = '';

const ROUTING_NOTE =
  'Made from a LegendKeeper [INDEX] page: routing for the old repository, not a factual owner. Enrichment will retire it (wiki_delete with document; preview first) once what it lists is reached otherwise.';
const ref = (what: string) => z.string().min(1).max(300).describe(what);
const dateArg = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe('A date in the world’s calendar (e.g. "5A 931", "Isar 5A 910"); default: the world’s present.');

export type Ctx = { svc: WikiService; slug: string; pd: ProjectDeps };

/** W4f (ADR 0135): a call on the project's wiki (there is one: the live wiki; the trial wiki is gone). */
export function wikiCall(
  deps: ToolDeps,
  wiki: () => WikiService | null,
  project: string | undefined,
  fn: (c: Ctx) => unknown,
  o: { access: 'read' | 'write' } = { access: 'read' },
) {
  return withProject(deps, project, o.access, (pd) => {
    const svc = wiki();
    if (!svc)
      return errorResult(
        {
          code: 'WIKI_UNAVAILABLE',
          message: 'The wiki is not open here (WIKI_ENABLED is off, or it failed to open).',
        },
        pd,
      );
    const slug = pd.project.name;
    try {
      svc.wiki(slug);
    } catch {
      return errorResult(
        {
          code: 'WIKI_NOT_IMPORTED',
          message: `There is no wiki for ${slug}: only a project whose wiki was imported from LegendKeeper has one, and the import has gone (W7a.3).`,
        },
        pd,
      );
    }
    try {
      const result = fn({ svc, slug, pd });
      return result instanceof Promise ? result.then((value) => render(value, pd)) : render(result, pd);
    } catch (e) {
      if (e instanceof WikiError)
        return errorResult(
          {
            code: e.code,
            message: byNameWords(svc, slug, e) ?? e.message,
            ...(e.code === 'CONFLICT' &&
            e.details &&
            typeof e.details === 'object' &&
            'answerVersion' in e.details
              ? { current: e.details }
              : {}),
            // TOOL-9 (brief #342): an older collection refused shows what changed since the version read.
            ...(e.code === 'CONFLICT' &&
            e.details &&
            typeof e.details === 'object' &&
            'changedSince' in e.details
              ? { changedSince: e.details.changedSince }
              : {}),
          },
          pd,
        );
      if (e instanceof DateArgError) return errorResult({ code: 'INVALID_DATE', message: e.message }, pd);
      throw e;
    }
  });
}

/**
 * TOOL-10 (brief #343): raw operations name an entity by its id. “No entity Kael Dorn”, when Kael Dorn exists, says so
 * and gives his id (or, when the name means several, lists them).
 */
function byNameWords(svc: WikiService, slug: string, e: WikiError): string | null {
  const m = e.code === 'NOT_FOUND' ? /^No entity (.+)\.$/.exec(e.message) : null;
  const name = m?.[1]?.trim();
  if (!name || name.startsWith('$') || /^e_[0-9a-z]{16}$/.test(name)) return null;
  try {
    const uid = svc.resolveMention(slug, name);
    return `Operations name an entity by its id (e_…), not by its name: “${name}” is ${svc.store.entity(uid).display_name} (${uid}). Send ${uid}.`;
  } catch (x) {
    if (x instanceof WikiError && x.code === 'INVALID')
      return `Operations name an entity by its id (e_…), not by its name: ${x.message} Send the id of the one you mean.`;
    return `${e.message} Operations name an entity by its id (e_…): wiki_search finds it.`;
  }
}

export class DateArgError extends Error {}

/** A date argument as a date spec: the text read by the calendar, or the world's present. */
export function dateOf(svc: WikiService, slug: string, text: string | undefined): DateSpec {
  if (text === undefined) {
    const p = svc.present(slug);
    if (!p) throw new DateArgError('This wiki has no present set: name a date.');
    return p.date;
  }
  // W4d.1 (ADR 0128, BR-023): “A – B” is a span, “between A and B” bounded; anything else unreadable is refused in
  // words, never cut short to its first day.
  // W4g (ADR 0136, FB-050): every form the wiki shows a date in reads back, events by name included.
  const r = writtenDateSpec(svc.calendar(slug), text, null, {
    world: svc.wiki(slug).name,
    event: (name) => {
      try {
        const e = svc.store.follow(svc.store.entity(svc.resolveMention(slug, name.trim())));
        return e.type_key === 'event' ? e.uid : null;
      } catch {
        return null;
      }
    },
  });
  if ('why' in r)
    throw new DateArgError(
      `“${text}” is not a date this calendar reads: ${r.why}. Write one day, month or year (“Surion 17th, 3A 91”), a day with its time (“Surion 17th, 3A 91, 14:30”), a span that lasted from one to another (“Surion 17th - 27th, 3A 91”), “between A and B” for a moment known only to fall between them, “c. 3A 91 (± 5 years)”, “unknown (by 3A 91)”, or “at”, “after” or “before” an event.`,
    );
  return r.date;
}

/** The context the Markdown serialiser needs: names and values as they stand now. */
export function markdownContext(svc: WikiService): MarkdownContext {
  return svc.markdownContext();
}

function valueText(v: FactView['value']): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if ('entity' in v) return v.name;
  return v.text;
}

/** A fact, compactly: what an agent reads. */
function factLine(f: FactView & { truth?: string; reason?: string; reasons?: readonly string[] }) {
  const v = f.value;
  // TOOL-4 (brief #337): role, side, note and point as the sweep's handout gives them (src/wiki/fact-details.ts).
  const { nameKind, role, ...details } = factDetails(f);
  return {
    fact: f.fact,
    property: f.property,
    ...(nameKind ? { nameKind } : {}),
    ...(role ? { role } : {}),
    value: typeof v === 'object' && 'entity' in v ? { entity: v.entity, name: v.name } : valueText(v),
    ...(f.start ? { start: f.start } : {}),
    ...(f.end ? { end: f.end } : {}),
    ...(f.canon !== 'established' ? { canon: f.canon } : {}),
    ...(f.truth ? { truth: f.truth } : {}),
    ...(f.reason ? { reason: f.reason } : {}),
    ...details,
  };
}

export function wikiTools(
  deps: ToolDeps,
  wiki: () => WikiService | null,
  o: {
    mode?: 'shadow' | 'primary';
    imageDir?: () => string | null;
    /** W5a.3 (ADR 0139): the gallery's import runner and thumbnails, for wiki_image's import. */
    art?: () => ArtImports | null;
    thumbs?: () => Thumbnails | null;
  } = {},
): McpToolProvider[] {
  const SHADOW = o.mode === 'primary' ? PRIMARY_NOTE : SHADOW_NOTE;
  // WRITE-1 (ADR 0164): a uid sent back with its read's mark is read as the uid.
  const call = (a: { project?: string | undefined }, fn: (c: Ctx) => unknown) => {
    stripMarks(a);
    return wikiCall(deps, wiki, a.project, fn, { access: 'read' });
  };
  /** WRITE-1: a read whose facts and points carry the moment of the read (`f_…@48213`), for a write to compare with. */
  const markedCall = (a: { project?: string | undefined }, fn: (c: Ctx) => unknown) =>
    call(a, (c) => {
      const mark = c.svc.readMark();
      const r = fn(c);
      return r instanceof Promise ? r.then((x: unknown) => markUids(x, mark)) : markUids(r, mark);
    });

  const entity = defineTool({
    name: 'wiki_entity',
    title: 'An entity in the wiki (read-only)',
    access: 'read',
    description: `An entity, found by uid, address or any name it has ever had (a former name is labelled): type, names with dates, its description (null: none), documents with scopes in the page's order (documentOrder; routing: an old [INDEX] page, last), facts as of a date (default the present) with each one's truth and reason (asOf adds nameAsOf), a person’s pronouns (null: none recorded; past its last life, that life’s: pronounsFrom), relationships, typed links, tags, unresolved points, rulings and, apart, open questions naming it. A shared name returns the matches by type with address: ask again by uid or address. An exact name wins; names only beginning with it are also. A folded, merged or deleted uid says what became of it. To follow a person's life, use life: true, not many wiki_as_of calls.${SHADOW} Cost: none.`,
    inputSchema: z.object({
      entity: ref('Entity uid (e_…), address or any name, current or former.'),
      life: z
        .literal(true)
        .optional()
        .describe(
          "FB-147: the person's life told in chapters, one per name borne: each chapter's dates and lines (offices, homes, people, turning points) with their fact uids, open points, and a count of further events. At most 12,000 characters.",
        ),
      lifeFrom: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('With life: the chapter to continue from (the answer gives it as lifeFrom).'),
      questions: z
        .literal('related')
        .optional()
        .describe('Include life and passage matches and three recent answers.'),
      asOf: dateArg,
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: (a) =>
      markedCall(a, ({ svc, slug }) => {
        // W2a.2 (ADR 0107): a name several entities share returns them all, labelled by type. W3b.2 (ADR 0117): exact
        // names win: an entity whose name only begins with it (an image's “Soraya bint al-Noor - Portrait”) is “also”.
        const all = svc.matches(slug, a.entity);
        const primary = all.filter((m) => m.how !== 'also');
        const also = all.filter((m) => m.how === 'also');
        const label = (m: (typeof all)[number]) => ({
          entity: m.uid,
          type: m.type,
          name: m.name,
          address: m.address,
          ...(m.how === 'former' ? { foundBy: 'a former name' } : {}),
          ...(m.how === 'alias' ? { foundBy: 'an alias' } : {}),
          ...(m.how === 'qualified' ? { foundBy: 'its name qualified' } : {}),
        });
        if (primary.length > 1)
          return {
            matches: primary.map(label),
            note: `“${a.entity}” names ${primary.length} entities; ask again by uid or address for one of them.`,
            ...(also.length ? { also: also.map(label) } : {}),
          };
        // W4d.2 (ADR 0129, BR-016): no entity bears the name exactly, only images or names beginning with it: said so,
        // never one of them returned as though it were the answer.
        if (!primary.length && also.length)
          return {
            matches: [],
            note: `No entity is named exactly “${a.entity}”. ${also.length === 1 ? 'This one only begins with it, or is an image or once had it' : `These ${also.length} only begin with it, or are images or once had it`}: ask again by uid or address if one is meant.`,
            also: also.map(label),
          };
        // W3b.2: a uid folded, merged or deleted says so before the entity it now leads to.
        const gone = svc.whereabouts(slug, a.entity);
        const e = svc.entity(slug, primary[0]?.uid ?? a.entity);
        // FB-147: the same chapters as the reader's Life tab, as text.
        if (a.life) {
          const tab = lifeTab(svc, slug, e.uid, readDate(svc, slug, a.asOf ?? null));
          const told = lifeText(tab, a.lifeFrom ?? 0, LIFE_TEXT_MAX);
          return {
            entity: tab.uid,
            name: tab.name,
            asOf: tab.date.text,
            life: told.text,
            ...(told.lifeFrom !== null ? { lifeFrom: told.lifeFrom } : {}),
          };
        }
        const matched = e.names.find((n) => n.name.toLowerCase() === a.entity.toLowerCase());
        const date = dateOf(svc, slug, a.asOf);
        // W4h (ADR 0147, FB-063): every fact of a life is listed with its truth and reason (one no longer holding too);
        // the entity's own facts are those holding, as before.
        const full = svc.asOf(slug, e.uid, date, { includeFalse: true });
        const at = { ...full, facts: full.facts.filter((f) => f.truth !== 'false') };
        const pronouns = svc.pronounsAsOf(at);
        const links = svc.links(slug, e.uid);
        // W4c.6 (ADR 0127): its unresolved points (and its lives'), and apart from them the questions for the owner.
        const points = svc.points(slug, {
          state: 'all',
          entities: [e.uid, ...e.incarnations.map((l) => l.uid)],
        }).points;
        const rulings = svc.rulingsAbout(slug, [e.uid, ...e.incarnations.map((l) => l.uid)]);
        const related = a.questions === 'related';
        const historyFilter = {
          entity: e.uid,
          includeLives: true,
          state: 'answered' as const,
          sort: 'answered' as const,
          direction: 'desc' as const,
        };
        const answers = related ? svc.questions(slug, { ...historyFilter, limit: 3 }) : null;
        const subjects = new Set([e.uid, ...e.incarnations.map((l) => l.uid)]);
        const match = (q: QuestionView) => ({
          question: q.question,
          kind: q.kind,
          text: q.text,
          ...(q.point ? { point: q.point.uid } : {}),
          matches: q.records?.filter((r) => subjects.has(r.uid)).map(({ uid, name }) => ({ uid, name })),
          passages: q.items.filter((i) => i.startsWith('b_')),
        });
        const open = related ? svc.questions(slug, { entity: e.uid, includeLives: true, limit: 50 }) : null;
        const questions = open
          ? open.questions.map(match)
          : svc
              .openQuestions(slug)
              .filter(
                (q) =>
                  q.items.includes(e.uid) ||
                  at.facts.some((f) => q.items.includes(f.fact)) ||
                  points.some((p) => p.questions.some((pq) => pq.question === q.question)),
              )
              .map((q) => {
                const about = points.find((p) => p.questions.some((pq) => pq.question === q.question));
                return {
                  question: q.question,
                  kind: q.kind,
                  text: q.text,
                  ...(about ? { point: about.point } : {}),
                };
              });
        return {
          ...(gone
            ? {
                note: gone.words,
                asked: { entity: gone.uid, name: gone.name, was: gone.how, by: gone.revision },
              }
            : {}),
          entity: e.uid,
          ...(e.after ? { after: e.after } : {}),
          ...(e.followedBy ? { followedBy: e.followedBy } : {}),
          type: e.type,
          name: e.name,
          // W4d.1 (ADR 0128, item 6): asked as of a date, the name it lived under then, beside its present name.
          ...(a.asOf !== undefined
            ? {
                nameAsOf:
                  at.livedName ??
                  (at.names.length
                    ? '(the order of its names gives no date: none is claimed for this one)'
                    : '(no name fact covers that date)'),
                // W5b.1 (ADR 0140, FB-057): each distinct name once (svc.asOf de-duplicates), with its reason when not certain.
                ...(at.names.length > 1
                  ? {
                      namesAsOf: at.names.map(
                        (n) =>
                          `${n.name} (${n.truth}${n.truth !== 'true' && n.reason ? `: ${n.reason}` : ''})`,
                      ),
                    }
                  : {}),
              }
            : {}),
          ...(matched && !matched.current
            ? {
                foundBy: matched.retrospective
                  ? `the retrospective name ${matched.name}${matched.start ? `, in use from ${matched.start}` : ''}`
                  : matched.alsoKnownAs
                    ? `also known as ${matched.name}`
                    : `formerly ${matched.name}`,
              }
            : {}),
          ...(primary[0]?.how === 'alias' ? { foundBy: `the alias ${a.entity}` } : {}),
          ...(also.length
            ? {
                also: also.map(label),
                alsoNote: `Other entities whose names begin with “${a.entity}” (or had it otherwise): ask by uid or full name.`,
              }
            : {}),
          address: e.address,
          // W5a (ADR 0133, FB-001): a retrospective name was never lived under: listed as such, with the date it came
          // into use, never as “formerly”.
          names: e.names.map((n) =>
            n.retrospective
              ? {
                  name: n.name,
                  ...(n.nameKind ? { nameKind: n.nameKind } : {}),
                  retrospective: true,
                  ...(n.start ? { inUseFrom: n.start } : {}),
                }
              : {
                  name: n.name,
                  ...(n.nameKind ? { nameKind: n.nameKind } : {}),
                  // W4f (ADR 0135, FB-028): in an order of names, each after the one before it, no date claimed; a name
                  // with neither a date nor a place in the order is also known as.
                  ...(n.current ? {} : n.alsoKnownAs ? { alsoKnownAs: true } : { formerly: true }),
                  ...(n.after ? { after: n.after } : {}),
                  ...(n.start ? { start: n.start } : {}),
                  ...(n.end ? { end: n.end } : {}),
                },
          ),
          ...(e.person ? { person: e.person } : {}),
          // W4f (ADR 0135): a person's pronouns as of the date (of a life; the latest life's with one), null when none
          // are recorded (the reader then says they/their). Recorded only from prose that consistently uses them.
          // W4h (ADR 0147, FB-063): when no life holds at the date, the last life's as it ended, marked so.
          ...(e.person || e.incarnations.length
            ? {
                pronouns: pronouns.value,
                ...(pronouns.from ? { pronounsFrom: pronouns.from, pronounsLife: pronouns.life } : {}),
              }
            : {}),
          ...(e.incarnations.length ? { incarnations: e.incarnations } : {}),
          // W4a.1: a document made from a LegendKeeper [INDEX] page comes last and is marked routing: it was routing for the
          // old repository, not a factual owner, and enrichment will retire it.
          // R2.2 (ADR 0152, part 8): what it is in a sentence or three (null: none yet; wiki_guide topic descriptions),
          // with its document and blocks to edit; then its documents in the page's order (automatic: Core first, then
          // A–Z; manual: the owner's).
          description: e.description
            ? {
                text: e.description.text,
                document: e.description.document,
                blocks: e.description.blocks.map((b) => ({ block: b.uid, version: b.version, text: b.text })),
              }
            : null,
          documents: e.documents.map((d) => (d.routing ? { ...d, note: ROUTING_NOTE } : d)),
          documentOrder: e.documentOrder,
          asOf: at.date.text,
          facts: at.facts.filter((f) => f.property !== 'name').map(factLine),
          ...(at.incarnations.length
            ? {
                lives: at.incarnations.map((l) => ({
                  uid: l.uid,
                  name: l.name,
                  ordinal: l.ordinal,
                  names: l.facts
                    .filter((f) => f.property === 'name')
                    .map((f) => ({
                      fact: f.fact,
                      name: f.value,
                      ...(f.nameKind ? { nameKind: f.nameKind } : {}),
                      start: f.start,
                      end: f.end,
                      truth: f.truth,
                      ...(f.reason ? { reason: f.reason } : {}),
                    })),
                  facts: l.facts.map(factLine),
                })),
              }
            : {}),
          relationships: at.relationships.map((r) => ({
            uid: r.uid,
            name: r.name,
            ...(r.role ? { role: r.role } : {}),
            participation: r.participation,
          })),
          links,
          tags: svc.tags(slug, e.uid),
          unresolvedPoints: points.map((p) => ({
            point: p.point,
            ...(p.entity.uid !== e.uid ? { on: p.entity.name } : {}),
            text: p.text,
            // W4g (ADR 0136, FB-045): every point says its state, open ones too.
            state: p.state,
            recordedIn: p.recordedIn,
            ...(p.narrowedIn ? { narrowedIn: p.narrowedIn } : {}),
            ...(p.settledIn ? { settledIn: p.settledIn } : {}),
            ...(p.withdrawnIn ? { withdrawnIn: p.withdrawnIn } : {}),
            ...(p.items.length ? { about: p.items } : {}),
            ...(p.settlement ? { settledBy: p.settlement } : {}),
          })),
          // FB-151: the owner's rulings scoped to it (or one of its lives); superseded ones stay listed and say so.
          rulings: rulings.rulings,
          ...(rulings.more ? { moreRulings: rulings.more } : {}),
          openQuestions: questions,
          ...(answers && open
            ? {
                relatedQuestions: {
                  openRemaining: open.total - open.questions.length,
                  answers: answers.questions.map((q) => ({
                    ...match(q),
                    answer: q.answer!.length > 200 ? q.answer!.slice(0, 199) + '…' : q.answer,
                    ruling: q.ruling,
                    carryOut: q.carryOut?.state,
                    answeredAt: q.answeredAt,
                  })),
                  remaining: answers.total - answers.questions.length,
                  historyFilter,
                  note: 'Use wiki_open_questions with historyFilter for details or state open for open matches. A similar answer cannot settle another point.',
                },
              }
            : {}),
        };
      }),
  });

  const read = defineTool({
    name: 'wiki_read',
    title: 'Read a wiki document as annotated Markdown (read-only)',
    access: 'read',
    description: `A wiki document as annotated Markdown, paged: each block after an anchor <!-- b_… --> (its permanent uid), mentions as [[Entity|words written]], fact references as {{f_…|value}}, containers as block quotes. Name a document (d_…), an entity (its first document, or the one named by documentName), a wiki-level document (governance, guide, narrative) by name or by its link wiki:document/d_…, wiki:view/chronology (the generated chronology; page by nextFrom), or a block (b_…; with section true, that heading's section). Pages of at most ${WIKI_READ_MAX_CHARS} characters: pass nextBlock back as from to read on (with nextRow as fromRow, or nextChar as fromChar, when a large block continues; a table comes by ranges of rows under its head).${SHADOW} Cost: none.`,
    inputSchema: z.object({
      document: ref(
        'A document uid (d_… or a wiki:document/d_… link), an entity (uid or any name), a wiki-level document’s name (governance, guide or narrative; “folder › name” where two share a name), or wiki:view/chronology (the generated chronology).',
      ).optional(),
      documentName: z.string().min(1).max(200).optional().describe('With an entity: which of its documents.'),
      block: ref('A block uid (b_…): read from it (or only its section, with section true).').optional(),
      section: z
        .boolean()
        .optional()
        .describe('With block on a heading: stop at the next heading of its level or higher.'),
      from: z
        .string()
        .min(1)
        .max(40)
        .optional()
        .describe('Continue from this block uid (a previous page’s nextBlock).'),
      fromRow: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('With from: continue a large table at this row (a previous page’s nextRow).'),
      fromChar: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('With from: continue a large block at this character (a previous page’s nextChar).'),
      maxChars: z
        .number()
        .int()
        .min(500)
        .max(WIKI_READ_MAX_CHARS)
        .optional()
        .describe(`Characters per page (default ${WIKI_READ_DEFAULT_CHARS}).`),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: (a) =>
      call(a, ({ svc, slug }) => {
        // W2b (ADR 0108): a generated view (wiki:view/chronology): the wiki's chronology, paged by event.
        if (a.document && viewOf(a.document)) {
          const from = a.from === undefined ? 0 : Number(a.from);
          if (!Number.isInteger(from) || from < 0)
            throw new WikiError(
              'INVALID',
              'For the chronology view, from is a number: a previous page’s nextFrom.',
            );
          const v = svc.chronologyView(slug, { offset: from, limit: 100 });
          const end = v.offset + v.events.length;
          return {
            view: v.view,
            href: v.href,
            markdown: [
              `# Chronology (generated from the wiki's dated events; ${v.offset + 1}–${end} of ${v.total})`,
              '',
              ...v.events.map(
                (e) =>
                  `- ${e.date}: [[${e.name}]]${e.participants.length ? ` (${e.participants.join(', ')})` : ''}`,
              ),
              ...(v.undated.count && end >= v.total
                ? [
                    '',
                    `Undated events (${v.undated.count}; not placed on the chronology): ${v.undated.names.join(', ')}${v.undated.count > v.undated.names.length ? ', …' : ''}`,
                  ]
                : []),
            ].join('\n'),
            ...(end < v.total ? { nextFrom: String(end) } : {}),
          };
        }
        let docUid: string | null = null;
        if (a.block) docUid = svc.store.uidOf('document', svc.store.block(a.block).document_id);
        else if (a.document && /^d_[0-9a-z]{16}$/.test(a.document)) docUid = a.document;
        else if (a.document && /^wiki:document\/d_[0-9a-z]{16}$/.test(a.document))
          docUid = a.document.slice('wiki:document/'.length);
        else if (a.document) {
          // W2a.2: a wiki-level document (governance, guide, narrative) by its name, or `folder › name`.
          const want = a.document.toLowerCase();
          const wd = svc
            .wikiDocuments(slug)
            .filter((g) => g.name.toLowerCase() === want || `${g.folder} › ${g.name}`.toLowerCase() === want);
          if (wd.length > 1)
            throw new WikiError(
              'INVALID',
              `“${a.document}” names ${wd.length} documents: ${wd.map((g) => `${g.folder ? `${g.folder} › ` : ''}${g.name} (${g.kind}, ${g.uid})`).join('; ')}.`,
            );
          const gov = wd[0];
          if (gov) docUid = gov.uid;
          else {
            const e = svc.entity(slug, a.document);
            const d = a.documentName
              ? e.documents.find((x) => x.name.toLowerCase() === a.documentName!.toLowerCase())
              : e.documents[0];
            if (!d)
              throw new WikiError(
                'NOT_FOUND',
                a.documentName
                  ? `${e.name} has no document “${a.documentName}” (it has: ${e.documents.map((x) => x.name).join(', ') || 'none'}).`
                  : `${e.name} has no documents.`,
              );
            docUid = d.uid;
          }
        }
        if (!docUid) throw new WikiError('INVALID', 'Name a document, an entity or a block.');
        const doc = svc.document(docUid);
        let blocks = doc.blocks;
        const startAt = a.from ?? a.block;
        const continueAt = {
          ...(a.fromRow !== undefined ? { row: a.fromRow } : {}),
          ...(a.fromChar !== undefined ? { char: a.fromChar } : {}),
        };
        if ((a.fromRow !== undefined || a.fromChar !== undefined) && !a.from)
          throw new WikiError(
            'INVALID',
            'fromRow and fromChar continue a block: pass its uid as from (nextBlock).',
          );
        if (startAt) {
          const i = blocks.findIndex((b) => b.uid === startAt);
          if (i < 0) throw new WikiError('NOT_FOUND', `Block ${startAt} is not in ${doc.name}.`);
          const before = blocks[i - 1];
          blocks = blocks.slice(i);
          if (a.block && a.section && !a.from) {
            const head = blocks[0]!.content;
            if (head.type === 'heading') {
              const end = blocks.findIndex(
                (b, n) => n > 0 && b.content.type === 'heading' && b.content.level <= head.level,
              );
              if (end > 0) blocks = blocks.slice(0, end);
            } else blocks = blocks.slice(0, 1);
          } else if (a.block && !a.section && !a.from) {
            // A block alone, unless the agent pages on with `from`.
            blocks = blocks.slice(0, 1);
          }
          return page(svc, doc, blocks, a.maxChars, before?.content.frames ?? [], continueAt);
        }
        return page(svc, doc, blocks, a.maxChars, []);
      }),
  });

  const search = defineTool({
    name: 'wiki_search',
    title: 'Search the wiki (read-only)',
    access: 'read',
    description: `Full-text search: passages (with block and document), facts (value, note or role: matchedIn says which, and a note or role hit has a snippet), open unresolved points (with entity and snippet), documents whose scope holds the words, and map features. Every name an entity has had counts (earlier ones marked formerly, retrospective ones so). Facts about artwork come after other facts. Each list stops at limit: \`more\` names the lists cut there and the \`offset\` of their next page; a list it does not name is complete. Never report that nothing is left from a list named in \`more\`. With \`type\` and no text: every entity of that type, by name, paged (\`after\` the last uid), optionally only those missing a field. Each result carries its entity's description, short.${SHADOW} Cost: none.`,
    inputSchema: z.object({
      text: z
        .string()
        .min(1)
        .max(300)
        .optional()
        .describe('Words to find (or give type alone to list a type).'),
      type: z.string().min(1).max(60).optional().describe('List the entities of this type (with no text).'),
      missing: z
        .string()
        .min(1)
        .max(100)
        .optional()
        .describe(
          'With type only, list entities lacking a current fact for this field on the entity or, for a life field, on at least one life.',
        ),
      tag: z.string().trim().min(1).optional().describe('List entities with this tag.'),
      tags: z.literal(true).optional().describe('List the wiki’s tags and entity counts.'),
      offset: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Tag and text searches: skip this many of each list (more.offset gives the next page).'),
      showGaps: z
        .boolean()
        .optional()
        .describe(
          'With missing, show each subject or life lacking an unretracted entry without an end date.',
        ),
      continuation: z
        .string()
        .min(1)
        .optional()
        .describe('Resume a type list with the same filters. Renames can move results across the boundary.'),
      after: z.string().min(1).max(40).optional().describe('With type: the last uid of the page before.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe('Hits of each kind (default 20; a type’s page 50).'),
      stubs: z
        .boolean()
        .optional()
        .describe(
          'Include stubs (entities with no prose of their own yet, marked stub: true)? Default true; false leaves them out of browsing.',
        ),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: (a) =>
      markedCall(a, ({ svc, slug }) => {
        if (a.tag || a.tags) {
          if (
            (a.tag && a.tags) ||
            a.type ||
            a.text ||
            a.missing ||
            a.after ||
            a.continuation ||
            a.showGaps ||
            a.stubs !== undefined
          )
            throw new WikiError('INVALID', 'Give tag or tags alone with optional limit and offset.');
          const index = tagIndex(svc.store, svc.wiki(slug).id);
          const offset = a.offset ?? 0,
            end = offset + (a.limit ?? 50);
          const page = <T>(list: T[]) => ({
            total: list.length,
            ...(list.length > end ? { next: { offset: end } } : {}),
            [a.tag ? 'entities' : 'tags']: list.slice(offset, end),
          });
          if (a.tag)
            return page(
              [...(index.get(tagKey(a.tag))?.members.values() ?? [])]
                .map(({ uid, name, type }) => ({ uid, name, type }))
                .sort((a, b) => a.name.localeCompare(b.name, 'en')),
            );
          return page(
            [...index.values()]
              .map((g) => ({ tag: g.tag, count: g.members.size }))
              .sort((a, b) => a.tag.localeCompare(b.tag, 'en')),
          );
        }
        if (a.type !== undefined && a.text === undefined && a.offset !== undefined)
          throw new WikiError('INVALID', 'A type list pages with after or continuation, not offset.');
        if (a.type !== undefined && a.text === undefined)
          return svc.listOfType(slug, a.type, {
            limit: a.limit ?? 50,
            ...(a.showGaps ? { showGaps: true } : {}),
            ...(a.continuation ? { continuation: a.continuation } : {}),
            ...(a.missing !== undefined ? { missing: a.missing } : {}),
            ...(a.after ? { after: a.after } : {}),
            ...(a.stubs === false ? { stubs: false } : {}),
          });
        if (a.missing !== undefined || a.showGaps || a.continuation)
          throw new WikiError('INVALID', 'Give missing or continuation with type and no text.');
        if (a.text === undefined || a.type !== undefined)
          throw new WikiError(
            'INVALID',
            'Give text to search, or type alone to list the entities of a type.',
          );
        const limit = a.limit ?? 20,
          offset = a.offset ?? 0;
        const r = svc.search(slug, a.text, {
          limit,
          ...(offset ? { offset } : {}),
          ...(a.stubs === false ? { stubs: false } : {}),
        });
        // R2.2 (ADR 0152, part 8): each result carries its entity's description, short.
        const uids = [
          ...new Set(
            [
              ...r.blocks.map((b) => b.entity),
              ...r.facts.map((f) => f.subject),
              ...(r.points ?? []).map((p) => p.entity),
            ].filter((u) => u !== null),
          ),
        ];
        const idOf = new Map(uids.map((u) => [u, svc.store.entity(u).id]));
        const short = svc.shortDescriptions([...idOf.values()], 160);
        const described = (u: string | null) => {
          const d = u === null ? undefined : short.get(idOf.get(u)!);
          return d ? { description: d } : {};
        };
        return {
          passages: r.blocks.map((b) => ({ ...b, ...described(b.entity) })),
          facts: r.facts.map((f) => ({
            entity: f.subject,
            entityName: f.entityName,
            ...described(f.subject),
            ...factLine(f),
            ...(f.formerly ? { formerly: true } : {}),
            ...(f.alsoKnownAs ? { alsoKnownAs: true } : {}),
            ...(f.retrospective ? { retrospective: true, ...(f.start ? { inUseFrom: f.start } : {}) } : {}),
            ...(f.stub ? { stub: true } : {}),
            // FB-149 (ADR 0168): where the words were found, and a note's or role's snippet.
            matchedIn: f.matchedIn,
            ...(f.snippet ? { snippet: f.snippet } : {}),
          })),
          ...(r.points
            ? {
                points: r.points.map((p) => ({
                  point: p.point,
                  entity: p.entity,
                  entityName: p.entityName,
                  ...described(p.entity),
                  snippet: p.snippet,
                })),
              }
            : {}),
          ...(r.scopes ? { scopes: r.scopes } : {}),
          ...(r.mapFeatures ? { mapFeatures: r.mapFeatures } : {}),
          // FB-149: the lists cut at the limit, and where their next page starts; absent when every list is complete.
          ...(r.more
            ? {
                more: {
                  ...(r.more.blocks ? { passages: true } : {}),
                  ...(r.more.facts ? { facts: true } : {}),
                  ...(r.more.points ? { points: true } : {}),
                  ...(r.more.scopes ? { scopes: true } : {}),
                  ...(r.more.mapFeatures ? { mapFeatures: true } : {}),
                  offset: offset + limit,
                },
              }
            : {}),
        };
      }),
  });

  const asOf = defineTool({
    name: 'wiki_as_of',
    title: 'An entity as of a date (read-only)',
    access: 'read',
    description: `An entity's state at a date (default the world's present): each fact judged true, possibly (with the reason, e.g. a fact imported without dates is possibly true before the present), unresolved or contested; the names it went by then; a person's lives; relationships with their phases; and, as "events" (each labelled kind "event", not facts), the dated events it or one of its lives took part in within the date's precision window. includeFalse adds the facts that do not hold.${SHADOW} Cost: none.`,
    inputSchema: z.object({
      entity: ref('Entity uid, address or any name, current or former.'),
      date: dateArg,
      includeFalse: z.boolean().optional(),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: (a) =>
      markedCall(a, ({ svc, slug }) => {
        const r = svc.asOf(slug, a.entity, dateOf(svc, slug, a.date), {
          includeFalse: a.includeFalse === true,
        });
        return {
          entity: r.entity,
          date: r.date.text,
          names: r.names,
          facts: r.facts.map(factLine),
          ...(r.incarnations.length
            ? {
                lives: r.incarnations.map((l) => ({
                  uid: l.uid,
                  name: l.name,
                  facts: l.facts.map(factLine),
                })),
              }
            : {}),
          relationships: r.relationships.map((x) => ({ ...x, phases: x.phases.map(factLine) })),
          ...(r.events.length ? { events: r.events } : {}),
        };
      }),
  });

  const impact = defineTool({
    name: 'wiki_impact',
    title: 'What depends on a wiki item (read-only)',
    access: 'read',
    description: `What depends on an entity, fact or block, to a depth (default 3): what a change to it would reach. For an entity: everything pointing at it, its documents and its incarnations (mentions, typed links, facts with it as their value, events it took part in); then, apart, "unlinked text": blocks naming it in words without linking it (full-text search; the name may be another's). "covered" says what was searched, so an empty answer never reads as "nothing depends on this".${SHADOW} Cost: none.`,
    inputSchema: z.object({
      item: ref(
        'An entity (uid or any name), a fact (f_…), a block (b_…), or a revision (r_…): its loose ends (what still says what it corrected, and what to read).',
      ),
      depth: z.number().int().min(1).max(6).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: (a) =>
      call(a, ({ svc, slug }) => {
        const depth = a.depth ?? 3;
        const limit = a.limit ?? 200;
        // FB-146 (issue #271): a revision's loose ends, in full, as things stand now.
        if (/^r_[0-9a-z]{16}$/.test(a.item)) return { item: a.item, looseEnds: svc.looseEnds(slug, a.item) };
        if (!/^[fb]_[0-9a-z]{16}$/.test(a.item)) {
          return svc.entityImpact(svc.entity(slug, a.item).uid, { depth, limit });
        }
        const r = svc.impact(a.item, { depth, limit });
        const what = a.item.startsWith('f_') ? 'fact' : 'block';
        return {
          ...r,
          covered: {
            statement:
              `Searched what depends on this ${what} through the reference index (${what === 'fact' ? 'blocks citing it, deductions using it as a source, facts anchored to it' : 'nothing in the wiki refers to a block by reference, so a block has no dependants to find'}), to depth ${depth}: ` +
              `${r.entries.length} entr${r.entries.length === 1 ? 'y' : 'ies'}${r.truncated ? ' (stopped at the limit: there may be more)' : ''}. ` +
              'Not covered: prose that restates it without citing it.',
            depth,
          },
        };
      }),
  });

  const why = defineTool({
    name: 'wiki_why',
    title: 'Why a wiki fact stands (read-only)',
    access: 'read',
    description: `Why a fact stands: the rulings it cites (the owner's answers and decisions), the facts a deduction follows from, and its history (every revision that changed it; the import's are by "importer").${SHADOW} Cost: none.`,
    inputSchema: z.object({ fact: ref('A fact uid (f_…).'), project: projectArg }),
    annotations: READ_ANNOTATIONS,
    handler: (a) =>
      markedCall(a, ({ svc }) => {
        const r = svc.why(a.fact);
        return {
          fact: factLine(r.fact),
          rulings: r.rulings,
          sources: r.sources.map(factLine),
          history: r.history,
        };
      }),
  });

  const questions = defineTool({
    name: 'wiki_open_questions',
    title: 'List questions and answers or mark an answer',
    access: 'read',
    description: `Paged questions for the owner, with sides, context and named records (for unresolved points see wiki_entity). Answers include rulings, carryOut and warnings about reverted evidence. One question: question (q_…). Or choose state open (default, includes recent answers), answered, all or to_carry_out (outstanding answers, oldest first). Set answeredBefore to your run's start to exclude newer answers. To mark, send action mark, question and the listed answerVersion. For outcome carried_out cite subsequent applied revisions (r_…) that have to do with what the question lists; if none does, say why in reason and the owner sees it as an edit elsewhere. For nothing_to_change give a reason why canon already agrees. The owner can set a mark back. Marking creates no revision.${SHADOW} Cost: none.`,
    inputSchema: z.object({
      action: z.enum(['list', 'mark']).optional().describe('list (the default), or mark an answer.'),
      ...questionFilters.shape,
      answerVersion: z
        .string()
        .min(1)
        .max(150)
        .optional()
        .describe('Required on mark. Copy from the answer you read.'),
      question: z
        .string()
        .min(1)
        .max(100)
        .optional()
        .describe('list: read this one question (q_…), whatever its state; mark: the question.'),
      outcome: z
        .enum(['carried_out', 'nothing_to_change'])
        .optional()
        .describe('mark: carried_out (with revisions) or nothing_to_change (with reason).'),
      revisions: z
        .array(z.string().min(1).max(100))
        .min(1)
        .max(20)
        .optional()
        .describe('mark, carried_out: the applied revisions (r_…) that carried the answer out.'),
      reason: z
        .string()
        .min(1)
        .max(1000)
        .optional()
        .describe(
          'mark: nothing_to_change, why canon already agrees; carried_out, only when the revisions touch nothing the question lists, why they carry it out.',
        ),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).max(100_000).optional(),
      project: projectArg,
    }),
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      default: 'list',
      takes: {
        list: [
          ...(Object.keys(questionFilters.shape) as (keyof typeof questionFilters.shape)[]),
          'question',
          'limit',
          'offset',
        ],
        mark: ['question', 'answerVersion', 'outcome', 'revisions', 'reason'],
      },
    },
    annotations: { ...READ_ANNOTATIONS, readOnlyHint: false, idempotentHint: false },
    handler: (a, ctx) => {
      if (a.action === 'mark')
        return wikiCall(
          deps,
          wiki,
          a.project,
          ({ svc, slug }) => {
            // A write: refused for a connection that may only read (the tool is listed for reading).
            if (ctx?.scope !== undefined && ctx.scope !== 'write' && ctx.scope !== 'propose')
              throw new WikiError(
                'READ_ONLY',
                'Marking an answer writes to the wiki: this connection may only read.',
              );
            if (!a.question || !a.outcome || !a.answerVersion)
              throw new WikiError(
                'INVALID',
                'mark takes question (q_…), answerVersion and outcome: carried_out with revisions (r_…), or nothing_to_change with reason.',
              );
            const q = svc.markAnswer(slug, a.question, {
              answerVersion: a.answerVersion,
              outcome: a.outcome,
              ...(a.revisions ? { revisions: a.revisions } : {}),
              ...(a.reason !== undefined ? { reason: a.reason } : {}),
              author: authorOf(ctx),
            });
            return {
              question: q,
              note: 'Recorded: the answer leaves the to_carry_out queue. The owner sees it on the Questions page and can set it back.',
            };
          },
          { access: 'write' },
        );
      return call(a, ({ svc, slug }) => {
        const offset = a.offset ?? 0;
        const state = a.state ?? 'open';
        const filters = questionOptions(questionFilters.parse(a));
        // TOOL-1: one question by its id, whatever its state (unless a state is given), with its answer if it has one.
        if (a.question !== undefined) {
          const one = svc.questions(slug, { state: 'all', ...filters, uid: a.question, limit: 1 });
          if (!one.questions.length)
            throw new WikiError(
              'NOT_FOUND',
              `${a.question} is not a question of this world${Object.keys(filters).length ? ' that matches the filters given' : ''}.`,
            );
          return { question: one.questions[0] };
        }
        const r = svc.questions(slug, {
          ...filters,
          offset,
          limit: a.limit ?? 50,
        });
        // W3b (ADR 0114): with the open questions, the latest answers, so an agent that asked sees what the owner said.
        const answered =
          state === 'open' ? svc.questions(slug, { ...filters, state: 'answered', limit: 10 }) : null;
        return {
          total: r.total,
          offset,
          questions: r.questions,
          ...(answered && answered.total
            ? { answered: answered.questions, answeredTotal: answered.total }
            : {}),
          ...(state === 'to_carry_out' && r.total
            ? {
                note: 'Carry out exactly what each answer says (wiki_guide topic nightly), citing the question in each revision, then mark it.',
              }
            : {}),
        };
      });
    },
  });

  const findings = defineTool({
    name: 'wiki_findings',
    title: 'List findings or resolve a finding',
    access: 'read',
    description: `List live findings by entity, kind, group, revision or state, newest first. These include facts outside a lifespan, contradictory prose, changed deduction sources, unlinked names, sweep findings and possible duplicate events. A revision can close a finding and the owner can dismiss it. To resolve a sweep finding, give action resolve, finding, reason and the revisions that fixed it. Omit revisions for a tool fix or recheck. For a same_event pair or occasion, use the reason “different events: …” without revisions. A loose_end whose words are right as they are: the reason, without revisions. The decision stands until the owner reopens it. If the events are one, use wiki_merge.${SHADOW} Cost: none.`,
    inputSchema: z.object({
      action: z
        .enum(['list', 'resolve'])
        .optional()
        .describe('list (the default) or resolve (a sweep, same_event or loose_end finding).'),
      finding: z.string().min(1).max(100).optional().describe('resolve: the finding (fi_…).'),
      reason: z.string().min(1).max(1000).optional().describe('resolve: why it is resolved, in a sentence.'),
      revisions: z
        .array(z.string().min(1).max(100))
        .min(1)
        .max(20)
        .optional()
        .describe('resolve, a sweep finding: the applied revisions (r_…) that put it right.'),
      entity: ref('Entity uid (e_…), address or any name.').optional(),
      kind: z
        .enum(FINDING_KINDS)
        .optional()
        .describe(
          'lifespan, prose, deduction, sweep, unlinked_name, name, sequence, same_event or loose_end (identity_copy: retired).',
        ),
      group: z
        .enum(['pairs', 'occasions'])
        .optional()
        .describe('same_event only: pairs, or occasions (each with its events).'),
      revision: z.string().min(1).max(100).optional().describe('The revision (r_…) whose checks found them.'),
      state: z
        .enum(['open', 'resolved', 'dismissed', 'all'])
        .optional()
        .describe('open (the default), resolved, dismissed or all.'),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).max(100_000).optional(),
      project: projectArg,
    }),
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      default: 'list',
      takes: {
        list: ['entity', 'kind', 'group', 'revision', 'state', 'limit', 'offset'],
        resolve: ['finding', 'reason', 'revisions'],
      },
    },
    annotations: { ...READ_ANNOTATIONS, readOnlyHint: false, idempotentHint: false },
    handler: (a, ctx) => {
      if (a.action === 'resolve') {
        return wikiCall(
          deps,
          wiki,
          a.project,
          ({ svc, slug }) => {
            // A write: refused for a connection that may only read (the tool is listed for reading).
            if (ctx?.scope !== undefined && ctx.scope !== 'write' && ctx.scope !== 'propose')
              throw new WikiError(
                'READ_ONLY',
                'Resolving a finding writes to the wiki: this connection may only read.',
              );
            if (!a.finding || !a.reason)
              throw new WikiError(
                'INVALID',
                'resolve takes finding (fi_…) and reason; a sweep finding may include revisions (r_…).',
              );
            const f = svc.resolveFinding(slug, a.finding, a.reason, a.revisions ?? [], authorOf(ctx));
            return {
              finding: f,
              note: f.different
                ? f.occasion
                  ? `Resolved as different events: the occasion's ${f.occasion.pairs} pair${f.occasion.pairs === 1 ? ' is' : 's are'} remembered and never raised again, unless the owner reopens it on Review; a new event on that day raises only its own pairs.`
                  : 'Resolved as different events: the pair is remembered and never raised again, unless the owner reopens it on Review.'
                : f.resolvedWithoutRevision
                  ? 'Resolved without a revision. The reason is recorded.'
                  : 'Resolved: it stays in the list with state resolved, the revisions and the reason.',
            };
          },
          { access: 'write' },
        );
      }
      return call(a, ({ svc, slug }) => {
        const offset = a.offset ?? 0;
        const r = svc.findings(slug, {
          ...(a.entity !== undefined ? { entity: a.entity } : {}),
          ...(a.kind ? { kind: a.kind } : {}),
          ...(a.group ? { group: a.group } : {}),
          ...(a.revision !== undefined ? { revision: a.revision } : {}),
          ...(a.state ? { state: a.state } : {}),
          offset,
          limit: a.limit ?? 50,
        });
        return {
          total: r.total,
          offset,
          findings: r.findings,
          ...(r.total === 0
            ? { note: 'No findings match.' }
            : {
                note: 'Put a finding right with a revision (it then resolves on its own); a sweep finding, resolve it (action resolve) once fixed; only the owner dismisses one.',
              }),
        };
      });
    },
  });

  // W4b.2 (ADR 0121, amendment 1): seeing the wiki's images, from its own store.
  const image = wikiImageTool(deps, wiki, o.imageDir ?? (() => null), {
    ...(o.mode ? { mode: o.mode } : {}),
    ...(o.art ? { art: o.art } : {}),
    ...(o.thumbs ? { thumbs: o.thumbs } : {}),
  });
  return [entity, read, search, asOf, impact, why, questions, findings, image];
}

/** One page of a document's blocks as Markdown, cut at a block boundary within the limit. */
function page(
  svc: WikiService,
  doc: {
    uid: string;
    name: string;
    entity: string | null;
    kind: string;
    narrative?: Record<string, unknown>;
    superseded?: { note: string; tools: readonly string[] };
    scope?: readonly string[];
    blocks: readonly { uid: string; content: BlockContent }[];
  },
  blocks: readonly { uid: string; content: BlockContent }[],
  maxChars: number | undefined,
  previous: readonly Frame[],
  at: { row?: number; char?: number } = {},
) {
  const limit = Math.min(maxChars ?? WIKI_READ_DEFAULT_CHARS, WIKI_READ_MAX_CHARS);
  return {
    document: doc.uid,
    name: doc.name,
    ...(doc.entity ? { entity: doc.entity } : { kind: doc.kind }),
    // FB-035: what the document covers, as wiki_entity lists it (changed with update_document's scope).
    ...(doc.scope?.length ? { scope: doc.scope } : {}),
    // W4b.1 (ADR 0120): a narrative document's place in its story (fiction: never canon evidence); a superseded guide.
    ...(doc.narrative
      ? {
          narrative: {
            ...doc.narrative,
            note: 'Fiction, never canon evidence. wiki_story shows its story; the fiction tools write it (wiki_guide topic fiction).',
          },
        }
      : {}),
    ...(doc.superseded ? { superseded: doc.superseded } : {}),
    // WRITE-1 (ADR 0164): each anchor carries the moment of the read (`<!-- b_… @48213 -->`).
    ...markdownPage(
      { ...markdownContext(svc), readMark: svc.readMark() },
      doc.blocks,
      limit,
      blocks,
      previous,
      at,
    ),
  };
}
