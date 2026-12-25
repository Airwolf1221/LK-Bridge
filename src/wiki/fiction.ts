/**
 * W4b.1 (ADR 0120): fiction in the wiki, the service behind the fiction tools (src/mcp/tools/wiki-fiction.ts). It reads
 * stories (src/wiki/narrative.ts: narrative documents with their fields as data) and plans the operations of a change;
 * the tools apply them as revisions (on Review, revertible), so nothing here writes.
 *
 * Today's behaviour, on the wiki: a story with its map and acts; a chapter plan made or updated in its place; a chapter
 * saved as a revision of its document (new, or revised in place), its dateline written from the in-world date, its prose
 * read back word for word, the Drafting Gate kept (a plan's open questions, or its own gate, refuse the save unless
 * overridden with a reason that is recorded); a chapter inserted or moved, renumbering every later chapter and plan in
 * one revision without touching prose; the context a chapter needs as of its date; and the check of a saved chapter
 * against canon at its date.
 */
import { Dashes } from './dashes.js';
import { plainText, type BlockContent } from './content.js';
import type { DateSpec, Range } from './dates.js';
import { textDate } from './written-dates.js';
import { blocksToMarkdown } from './markdown.js';
import { LifeSpans, calendarWordsOf } from './checks/live.js';
import { NameDictionary, nameContext, namesIn, normName } from './checks/names.js';
import {
  actName,
  chapterName,
  datelineOf,
  gateOf,
  narrativeDoc,
  planName,
  storiesOf,
  storyDocuments,
  storyFolder,
  STORY_MAP_NAME,
  type GateState,
  type Narrative,
  type NarrativeDoc,
} from './narrative.js';
import type { WikiService } from './service.js';
import { WikiError, type FactRow } from './store.js';

export const MAIN_CONTINUITY = 'Main CANON';

/** A story, read whole: its map, then each act with its plans and chapters, in order. */
export interface StoryView {
  readonly story: { uid: string; title: string; continuity: string; span?: string; status?: string };
  readonly acts: readonly { uid: string; act: number; title?: string; name: string; span?: string }[];
  readonly chapters: readonly ChapterLine[];
  readonly hasActs: boolean;
}

/** One chapter position: its plan, its chapter, or both. */
export interface ChapterLine {
  readonly number: number;
  readonly act?: number;
  readonly title?: string;
  readonly plan?: { uid: string; name: string; date?: string; gate: GateState['state']; status?: string };
  readonly chapter?: {
    uid: string;
    name: string;
    dateline?: string;
    status?: string;
    pov?: string;
    override?: string;
  };
}

/** What an operation list of the fiction tools does, with what the result should say. */
export interface Planned {
  readonly ops: unknown[];
  readonly summary: string;
  readonly notes: string[];
}

const words = (s: string) => s.replace(/\s+/g, ' ').trim();

export class Fiction {
  constructor(
    readonly svc: WikiService,
    readonly wiki: string,
  ) {}

  private get w() {
    return this.svc.wiki(this.wiki);
  }

  private get db() {
    return this.svc.db;
  }

  private cal() {
    return this.svc.calendar(this.wiki);
  }

  private name(uid: string): string {
    try {
      return this.svc.store.follow(this.svc.store.entity(uid)).display_name;
    } catch {
      return uid;
    }
  }

  private when(d: DateSpec | undefined): string | undefined {
    if (!d) return undefined;
    return datelineOf(this.cal(), { date: d }) ?? undefined;
  }

  // ------------------------------------------------------------------------------------------------- reading

  /** The wiki's stories and life maps. */
  stories(): {
    uid: string;
    role: 'story' | 'lifeMap';
    title: string;
    continuity: string;
    chapters: number;
    plans: number;
  }[] {
    return storiesOf(this.db, this.w.id).map((s) => {
      const docs = s.narrative.role === 'story' ? storyDocuments(this.db, this.w.id, s.uid) : [];
      return {
        uid: s.uid,
        role: s.narrative.role as 'story' | 'lifeMap',
        title: s.narrative.title ?? s.name,
        continuity: s.narrative.continuity ?? MAIN_CONTINUITY,
        chapters: docs.filter((d) => d.narrative.role === 'chapter').length,
        plans: docs.filter((d) => d.narrative.role === 'plan').length,
      };
    });
  }

  /** The continuities the wiki knows: Main CANON and every one a story or a life map is in. */
  continuities(): string[] {
    const out = new Set([MAIN_CONTINUITY]);
    for (const s of storiesOf(this.db, this.w.id))
      if (s.narrative.continuity) out.add(s.narrative.continuity);
    return [...out];
  }

  /** A story by its document's uid, or by its title (in a continuity, when two share a title). */
  story(ref: string, continuity?: string): NarrativeDoc {
    if (/^d_[0-9a-z]{16}$/.test(ref)) {
      const d = narrativeDoc(this.db, ref);
      if (!d || d.narrative.role !== 'story')
        throw new WikiError('NOT_FOUND', `${ref} is not a story (a story's own document).`);
      return d;
    }
    const want = normName(ref);
    const hits = storiesOf(this.db, this.w.id).filter(
      (s) =>
        s.narrative.role === 'story' &&
        normName(s.narrative.title ?? '') === want &&
        (!continuity || normName(s.narrative.continuity ?? '') === normName(continuity)),
    );
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1)
      throw new WikiError(
        'INVALID',
        `“${ref}” is a story in ${hits.length} continuities (${hits.map((h) => h.narrative.continuity).join(', ')}): name the continuity.`,
      );
    const known = this.stories()
      .filter((s) => s.role === 'story')
      .map((s) => `${s.title} (${s.continuity})`);
    throw new WikiError(
      'NOT_FOUND',
      `No story “${ref}”${continuity ? ` in ${continuity}` : ''}. ${known.length ? `The stories: ${known.join('; ')}.` : 'There are no stories yet: wiki_story create makes one.'}`,
    );
  }

  /** A story's documents in order. */
  docs(story: NarrativeDoc): NarrativeDoc[] {
    return storyDocuments(this.db, this.w.id, story.uid);
  }

  view(story: NarrativeDoc): StoryView {
    const docs = this.docs(story);
    const acts = docs.filter((d) => d.narrative.role === 'act');
    const byNumber = new Map<number, { plan?: NarrativeDoc; chapter?: NarrativeDoc }>();
    for (const d of docs) {
      if (d.narrative.role !== 'plan' && d.narrative.role !== 'chapter') continue;
      const n = d.narrative.number!;
      const e = byNumber.get(n) ?? {};
      if (d.narrative.role === 'plan') e.plan = d;
      else e.chapter = d;
      byNumber.set(n, e);
    }
    const chapters: ChapterLine[] = [...byNumber.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([number, { plan, chapter }]) => {
        const act = chapter?.narrative.act ?? plan?.narrative.act;
        const title = chapter?.narrative.title ?? plan?.narrative.title;
        const g = plan ? gateOf(this.db, plan) : null;
        const pd = this.when(plan?.narrative.date);
        const dl = chapter ? (datelineOf(this.cal(), chapter.narrative) ?? undefined) : undefined;
        return {
          number,
          ...(act !== undefined ? { act } : {}),
          ...(title ? { title } : {}),
          ...(plan
            ? {
                plan: {
                  uid: plan.uid,
                  name: plan.name,
                  ...(pd ? { date: pd } : {}),
                  gate: g!.state,
                  ...(plan.narrative.status ? { status: plan.narrative.status } : {}),
                },
              }
            : {}),
          ...(chapter
            ? {
                chapter: {
                  uid: chapter.uid,
                  name: chapter.name,
                  ...(dl ? { dateline: dl } : {}),
                  ...(chapter.narrative.status ? { status: chapter.narrative.status } : {}),
                  ...(chapter.narrative.pov ? { pov: this.name(chapter.narrative.pov) } : {}),
                  ...(chapter.narrative.override ? { override: chapter.narrative.override } : {}),
                },
              }
            : {}),
        };
      });
    const span = this.when(story.narrative.date);
    return {
      story: {
        uid: story.uid,
        title: story.narrative.title ?? story.name,
        continuity: story.narrative.continuity ?? MAIN_CONTINUITY,
        ...(span ? { span } : {}),
        ...(story.narrative.status ? { status: story.narrative.status } : {}),
      },
      acts: acts.map((a) => {
        const s = this.when(a.narrative.date);
        return {
          uid: a.uid,
          act: a.narrative.act!,
          ...(a.narrative.title ? { title: a.narrative.title } : {}),
          name: a.name,
          ...(s ? { span: s } : {}),
        };
      }),
      chapters,
      hasActs: acts.length > 0,
    };
  }

  /** A plan or a chapter by uid, or by number in a story. */
  find(
    o: { story?: string; continuity?: string; number?: number; document?: string },
    role: 'plan' | 'chapter',
  ): { story: NarrativeDoc; doc: NarrativeDoc | null } {
    if (o.document) {
      const d = narrativeDoc(this.db, o.document);
      if (!d || (d.narrative.role !== 'plan' && d.narrative.role !== 'chapter'))
        throw new WikiError('NOT_FOUND', `${o.document} is not a chapter or a chapter plan.`);
      const story = this.story(d.narrative.story!);
      if (d.narrative.role === role) return { story, doc: d };
      // The other of the pair: a chapter's plan, a plan's chapter.
      const other = this.docs(story).find(
        (x) => x.narrative.role === role && x.narrative.number === d.narrative.number,
      );
      return { story, doc: other ?? null };
    }
    if (!o.story || o.number === undefined)
      throw new WikiError('INVALID', 'Name the chapter (its document, d_…) or the story and the number.');
    const story = this.story(o.story, o.continuity);
    return {
      story,
      doc: this.docs(story).find((x) => x.narrative.role === role && x.narrative.number === o.number) ?? null,
    };
  }

  // ---------------------------------------------------------------------------------------------------- acts

  /**
   * The act a chapter number belongs to: chapter numbers run across the story, so each act holds a run of them. An act
   * fits `n` when every number in earlier acts is below it and every number in later acts above it. Null: the story has
   * no acts. Refused when the given act does not fit, or when several fit and none is given.
   */
  actFor(
    docs: readonly NarrativeDoc[],
    n: number,
    given?: number,
    ignore?: ReadonlySet<string>,
  ): number | null {
    const acts = docs
      .filter((d) => d.narrative.role === 'act')
      .map((d) => d.narrative.act!)
      .sort((a, b) => a - b);
    if (!acts.length) {
      if (given !== undefined)
        throw new WikiError('INVALID', `This story has no acts, so a chapter cannot be in Act ${given}.`);
      return null;
    }
    const numbers = (a: number) =>
      docs
        .filter(
          (d) =>
            (d.narrative.role === 'plan' || d.narrative.role === 'chapter') &&
            d.narrative.act === a &&
            !ignore?.has(d.uid),
        )
        .map((d) => d.narrative.number!);
    const fits = (a: number) =>
      acts.filter((x) => x < a).every((x) => numbers(x).every((m) => m < n)) &&
      acts.filter((x) => x > a).every((x) => numbers(x).every((m) => m > n));
    if (given !== undefined) {
      if (!acts.includes(given)) throw new WikiError('NOT_FOUND', `This story has no Act ${given}.`);
      if (!fits(given))
        throw new WikiError(
          'INVALID',
          `Chapter ${n} cannot be in Act ${given}: chapter numbers run across the story, and Act ${given}'s place in that order does not hold ${n}.`,
        );
      return given;
    }
    const ok = acts.filter(fits);
    if (ok.length === 1) return ok[0]!;
    // Several fit (a boundary between acts): the one that already holds a neighbouring number.
    const holding = ok.filter((a) => numbers(a).some((m) => Math.abs(m - n) <= 1));
    if (holding.length === 1) return holding[0]!;
    throw new WikiError(
      'INVALID',
      ok.length
        ? `Chapter ${n} could be in Act ${ok.join(' or Act ')}: say which (act).`
        : `No act can hold Chapter ${n} in its place: say which act (act), after moving chapters if need be.`,
    );
  }

  // -------------------------------------------------------------------------------------------------- writes

  /** The headings of an existing document of a role (the template for a new one), or none. */
  private skeleton(role: 'story' | 'act' | 'plan'): BlockContent[] {
    const r = this.db
      .prepare<[number, string], { id: number }>(
        `SELECT id FROM documents WHERE wiki_id = ? AND kind = 'narrative' AND deleted = 0
            AND json_extract(narrative, '$.role') = ? ORDER BY id LIMIT 1`,
      )
      .get(this.w.id, role);
    if (!r) return [];
    return this.db
      .prepare<[number], { content: string }>(
        'SELECT content FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position, id',
      )
      .all(r.id)
      .map((b) => JSON.parse(b.content) as BlockContent)
      .filter((c) => c.type === 'heading' && !/\d/.test(plainText(c)))
      .map((c) => ({ ...c, frames: [] }))
      .map((c) => {
        const { frames: _f, ...rest } = c;
        return rest;
      });
  }

  private skeletonOps(document: string, role: 'story' | 'act' | 'plan', prefix: string): unknown[] {
    return this.skeleton(role).map((content, i) => ({
      op: 'insert_block',
      ref: `$${prefix}h${i}`,
      document,
      ...(i > 0 ? { after: `$${prefix}h${i - 1}` } : {}),
      content,
    }));
  }

  /** A story: its document (the map), and each act's document, in one revision. */
  createStory(o: {
    continuity: string;
    title: string;
    acts?: readonly string[];
    span?: DateSpec;
    principal?: readonly string[];
    newContinuity?: boolean;
  }): Planned & { story: string; acts: string[] } {
    const known = this.continuities();
    const continuity = known.find((c) => normName(c) === normName(o.continuity)) ?? o.continuity.trim();
    if (!known.includes(continuity) && !o.newContinuity)
      throw new WikiError(
        'NOT_FOUND',
        `No continuity “${o.continuity}” yet (the wiki has: ${known.join(', ')}). A new AU's first story starts it: say newContinuity: true, only when the owner has said so.`,
      );
    const title = words(o.title);
    if (
      storiesOf(this.db, this.w.id).some(
        (s) =>
          s.narrative.role === 'story' &&
          normName(s.narrative.title ?? '') === normName(title) &&
          normName(s.narrative.continuity ?? '') === normName(continuity),
      )
    )
      throw new WikiError('INVALID', `${continuity} already has a story “${title}”.`);
    const folder = storyFolder(continuity, title);
    const story = this.svc.store.uid('d');
    const ops: unknown[] = [
      {
        op: 'create_document',
        ref: '$story',
        kind: 'narrative',
        name: STORY_MAP_NAME,
        folder,
        uid: story,
        narrative: {
          role: 'story',
          continuity,
          title,
          ...(o.span ? { date: o.span } : {}),
          ...(o.principal?.length ? { principal: [...new Set(o.principal)] } : {}),
          status: 'Planning',
        },
      },
      ...this.skeletonOps('$story', 'story', 's'),
    ];
    const acts: string[] = [];
    (o.acts ?? []).forEach((t, i) => {
      const uid = this.svc.store.uid('d');
      acts.push(uid);
      ops.push(
        {
          op: 'create_document',
          ref: `$act${i + 1}`,
          kind: 'narrative',
          name: actName(i + 1),
          folder,
          uid,
          narrative: { role: 'act', story, act: i + 1, title: words(t), status: 'Planning' },
        },
        ...this.skeletonOps(`$act${i + 1}`, 'act', `a${i + 1}`),
      );
    });
    return {
      ops,
      story,
      acts,
      summary: `Story: “${title}” in ${continuity}${acts.length ? `, ${acts.length} acts` : ''}`,
      notes: [
        acts.length
          ? 'Chapter numbers run across the whole story: Act 1 holds the first chapters, Act 2 the next.'
          : 'A story without acts: its plans and chapters belong to the story directly.',
      ],
    };
  }

  /** A chapter plan made, or updated in place. */
  plan(o: {
    story: NarrativeDoc;
    number: number;
    act?: number;
    title?: string;
    date?: DateSpec | null;
    pov?: string | null;
    gate?: 'open' | 'closed';
    status?: string;
    questions?: readonly {
      question: string;
      sides?: readonly string[] | undefined;
      context?: string | undefined;
    }[];
  }): Planned & { plan: string; created: boolean } {
    const docs = this.docs(o.story);
    const existing = docs.find((d) => d.narrative.role === 'plan' && d.narrative.number === o.number);
    const chapter = docs.find((d) => d.narrative.role === 'chapter' && d.narrative.number === o.number);
    const act = this.actFor(
      docs,
      o.number,
      o.act ?? existing?.narrative.act ?? chapter?.narrative.act,
      existing ? new Set([existing.uid]) : undefined,
    );
    const folder = o.story.folder;
    const ops: unknown[] = [];
    let uid: string;
    const fields = (base: Narrative | null): Narrative => {
      const n: Record<string, unknown> = {
        ...(base ?? {}),
        role: 'plan',
        story: o.story.uid,
        number: o.number,
      };
      if (act !== null) n.act = act;
      else delete n.act;
      if (o.title) n.title = words(o.title);
      if (o.date === null) delete n.date;
      else if (o.date) n.date = o.date;
      if (o.pov === null) delete n.pov;
      else if (o.pov) n.pov = o.pov;
      if (o.gate) n.gate = o.gate;
      else if (!base) n.gate = 'open';
      if (o.status) n.status = o.status;
      else if (!base) n.status = 'Planned';
      if (chapter && !n.chapter) n.chapter = chapter.uid;
      return n as Narrative;
    };
    if (existing) {
      uid = existing.uid;
      ops.push({ op: 'update_document', document: uid, narrative: fields(existing.narrative) });
    } else {
      uid = this.svc.store.uid('d');
      ops.push(
        {
          op: 'create_document',
          ref: '$plan',
          kind: 'narrative',
          name: planName(o.number),
          folder,
          uid,
          narrative: fields(null),
        },
        ...this.skeletonOps('$plan', 'plan', 'p'),
      );
      if (chapter && !chapter.narrative.plan)
        ops.push({
          op: 'update_document',
          document: chapter.uid,
          narrative: { ...chapter.narrative, plan: uid },
        });
    }
    (o.questions ?? []).forEach((q, i) =>
      ops.push({
        op: 'open_question',
        ref: `$q${i + 1}`,
        text: q.question,
        items: [uid],
        ...(q.sides?.length ? { sides: [...q.sides] } : {}),
        ...(q.context ? { context: q.context } : {}),
      }),
    );
    const notes: string[] = [];
    if (!existing)
      notes.push(
        'A new plan’s Question Gate starts open: ask its questions (questions here, or wiki_ask about the plan) and the owner’s answers open the way to drafting; or close it (gate: closed) once they are settled in conversation.',
      );
    if (o.questions?.length)
      notes.push(
        `${o.questions.length} question${o.questions.length === 1 ? '' : 's'} for the owner on the plan: the gate stays open until ${o.questions.length === 1 ? 'it is' : 'they are'} answered.`,
      );
    return {
      ops,
      plan: uid,
      created: !existing,
      summary: `${existing ? 'Plan updated' : 'Plan'}: Chapter ${o.number} of “${o.story.narrative.title}”`,
      notes,
    };
  }

  /** A dateline the agent wrote first in the prose (it is replaced): the first line, when it reads as a date. */
  private ownDateline(prose: string): boolean {
    const first = prose.replace(/^\s+/, '').split('\n')[0] ?? '';
    if (/^<!--/.test(first) || first.length > 120) return false;
    const line = first
      .replace(/^[*_]+|[*_]+$/g, '')
      .split(/\s+[·•|—–-]\s+/)[0]!
      .trim();
    if (!line || !/\d/.test(line)) return false;
    return 'date' in textDate(this.cal(), line);
  }

  /**
   * A chapter saved: new (its document made, linked both ways with its plan) or revised in place (the same document;
   * name it). The dateline is the first block, written from the in-world date and the place; an agent's own first-line
   * dateline is replaced. The Drafting Gate refuses the save while the plan's gate is open, unless overridden.
   */
  save(o: {
    story: NarrativeDoc;
    number: number;
    chapter?: string;
    title?: string;
    act?: number;
    date: DateSpec;
    place?: string | null;
    pov?: string;
    present?: readonly string[];
    locations?: readonly string[];
    status?: string;
    markdown: string;
    override?: string;
  }): Planned & {
    chapter: string;
    created: boolean;
    dateline: string;
    prose: string;
    gate: GateState | null;
  } {
    const docs = this.docs(o.story);
    const existing = docs.find((d) => d.narrative.role === 'chapter' && d.narrative.number === o.number);
    if (existing && o.chapter !== existing.uid)
      throw new WikiError(
        'INVALID',
        `Chapter ${o.number} of “${o.story.narrative.title}” exists (${existing.name}, ${existing.uid}). To revise it in place, read it (wiki_read) and pass chapter: ${existing.uid}; for a new chapter here, insert it first (wiki_chapter_insert).`,
      );
    if (!existing && o.chapter) {
      const other = narrativeDoc(this.db, o.chapter);
      throw new WikiError(
        'INVALID',
        other?.narrative.role === 'chapter'
          ? `${o.chapter} is Chapter ${other.narrative.number}, not ${o.number}: renumber with wiki_chapter_move.`
          : `${o.chapter} is not a chapter of this story.`,
      );
    }
    const plan = docs.find((d) => d.narrative.role === 'plan' && d.narrative.number === o.number) ?? null;
    // A new chapter takes its plan's working title unless given one.
    const title = o.title ? words(o.title) : (existing?.narrative.title ?? plan?.narrative.title);
    if (!title) throw new WikiError('INVALID', 'A new chapter needs its title (its plan has none).');
    const act = this.actFor(
      docs,
      o.number,
      o.act ?? existing?.narrative.act ?? plan?.narrative.act,
      existing ? new Set([existing.uid]) : undefined,
    );
    // The Drafting Gate.
    const gate = plan ? gateOf(this.db, plan) : null;
    const notes: string[] = [];
    if (gate?.state === 'open') {
      if (!o.override)
        throw new WikiError(
          'GATE_OPEN',
          `The Drafting Gate: Chapter ${o.number}'s plan has its Question Gate open (${gate.why}) Nothing was saved. Settle the questions first, or save with overrideGate: {reason} (the reason is recorded on the chapter and on Review).`,
          { questions: gate.questions.filter((q) => q.state === 'open') },
        );
      notes.push(
        `Saved with the Drafting Gate overridden: “${o.override}” (recorded on the chapter and on Review).`,
      );
    } else if (!plan)
      notes.push(`There is no Chapter ${o.number} Plan, so the Drafting Gate had nothing to check.`);
    const narrative: Record<string, unknown> = {
      ...(existing?.narrative ?? {}),
      role: 'chapter',
      story: o.story.uid,
      number: o.number,
      title,
      date: o.date,
    };
    if (act !== null) narrative.act = act;
    else delete narrative.act;
    if (o.place === null) delete narrative.place;
    else if (o.place) narrative.place = words(o.place);
    if (o.pov) narrative.pov = o.pov;
    if (o.present) narrative.present = [...new Set(o.present)];
    if (o.locations) narrative.locations = [...new Set(o.locations)];
    if (o.status) narrative.status = o.status;
    if (plan) narrative.plan = plan.uid;
    if (gate?.state === 'open' && o.override) narrative.override = words(o.override).slice(0, 500);
    else delete narrative.override;
    notes.push(...this.orderNotes(docs, o.number, o.date, o.story));
    const dateline = datelineOf(this.cal(), narrative)!;
    // The prose without the agent's own dateline; the dateline as its own first block.
    let prose = o.markdown.replace(/^\s+/, '');
    if (this.ownDateline(prose)) {
      prose = prose.replace(/^[^\n]*\n?/, '').replace(/^\s+/, '');
      notes.push('The dateline you wrote first was replaced by the one made from the in-world date.');
    }
    if (!prose.trim()) throw new WikiError('INVALID', 'The chapter has no prose.');
    const ops: unknown[] = [];
    let uid: string;
    if (existing) {
      uid = existing.uid;
      const blocks = this.svc.document(uid).blocks;
      // Keep the dateline block (its uid) when it is the first block and reads as a date.
      const first = blocks[0];
      const keep =
        first && first.content.type === 'paragraph' && this.ownDateline(first.text) ? first.uid : null;
      const md = `${keep ? `<!-- ${keep} -->\n` : ''}${dateline}\n\n${prose}`;
      const plan2 = this.svc.planMarkdown(this.wiki, { document: uid, markdown: md, section: uid });
      ops.push(
        {
          op: 'update_document',
          document: uid,
          name: chapterName(o.number, title),
          narrative,
        },
        ...plan2.ops,
      );
    } else {
      uid = this.svc.store.uid('d');
      ops.push({
        op: 'create_document',
        ref: '$chapter',
        kind: 'narrative',
        name: chapterName(o.number, title),
        folder: o.story.folder,
        uid,
        narrative,
      });
      ops.push(...this.svc.planMarkdownNew(this.wiki, '$chapter', `${dateline}\n\n${prose}`, 'c').ops);
      if (plan)
        ops.push({
          op: 'update_document',
          document: plan.uid,
          narrative: { ...plan.narrative, chapter: uid, status: 'Drafted' },
        });
    }
    return {
      ops,
      chapter: uid,
      created: !existing,
      dateline,
      prose,
      gate,
      summary: `Chapter ${o.number} of “${o.story.narrative.title}”: ${existing ? 'revised' : 'saved'}${narrative.override ? ' (Drafting Gate overridden)' : ''}`,
      notes,
    };
  }

  /**
   * W7a.4 (ADR 0145, decision 5, question 8; ported from the old narrative audit): a chapter dated certainly before the
   * chapter before it, or certainly after the one after it, or outside its story's span. Notes on the save, never a
   * refusal: a story may tell things out of order (a flashback), and the date is the agent's to correct.
   */
  private orderNotes(
    docs: readonly NarrativeDoc[],
    number: number,
    date: DateSpec,
    story: NarrativeDoc,
  ): string[] {
    const store = this.svc.store;
    const range = (d: DateSpec | undefined) => {
      if (!d) return null;
      try {
        return store.positionsOf(this.w.id, { start: null, end: null, value: d }).value;
      } catch {
        return null;
      }
    };
    const own = range(date);
    if (!own) return [];
    const notes: string[] = [];
    const chapter = (n: number) =>
      docs.find((d) => d.narrative.role === 'chapter' && d.narrative.number === n) ?? null;
    const before = chapter(number - 1);
    const b = range(before?.narrative.date);
    if (before && b && own.hi <= b.lo)
      notes.push(
        `Chapter ${number} is dated ${this.when(date)}, before Chapter ${number - 1} (${this.when(before.narrative.date)}). If it is not a flashback, correct the date.`,
      );
    const after = chapter(number + 1);
    const a = range(after?.narrative.date);
    if (after && a && a.hi <= own.lo)
      notes.push(
        `Chapter ${number} is dated ${this.when(date)}, after Chapter ${number + 1} (${this.when(after.narrative.date)}). If that is not a flashback, correct one of the dates.`,
      );
    const span = range(story.narrative.date);
    if (span && (own.hi <= span.lo || own.lo >= span.hi))
      notes.push(
        `Chapter ${number} is dated ${this.when(date)}, outside its story’s span (${this.when(story.narrative.date)}): correct the chapter’s date, or the story’s span.`,
      );
    return notes;
  }

  /**
   * The chapter's prose read back from the wiki after a save, block by block, against what was sent: word for word.
   * The dateline block is set aside.
   */
  readBack(chapter: string, prose: string): { matches: boolean; blocks: number; differences: string[] } {
    const dashes = new Dashes();
    const want = this.svc
      .planMarkdownNew(this.wiki, '$x', prose.replace(/^<!--[^\n]*-->\s*$/gm, ''))
      .ops.filter((o) => o.op === 'insert_block')
      .map((o) =>
        words(
          plainText(
            dashes.block((o as { content: BlockContent }).content, { kind: 'narrative', name: chapter }),
          ),
        ),
      );
    const got = this.svc
      .document(chapter)
      .blocks.slice(1)
      .map((b) => words(b.text));
    const differences: string[] = [];
    const n = Math.max(want.length, got.length);
    for (let i = 0; i < n && differences.length < 5; i++)
      if (want[i] !== got[i])
        differences.push(
          `block ${i + 1}: sent “${(want[i] ?? '(nothing)').slice(0, 80)}”, stored “${(got[i] ?? '(nothing)').slice(0, 80)}”`,
        );
    return { matches: differences.length === 0, blocks: got.length, differences };
  }

  /**
   * Renumbering: every plan and chapter's new number (and act), as operations that change only names and fields, never
   * prose. Applied in an order that never makes two documents share a name.
   */
  private renumberOps(
    changes: readonly { doc: NarrativeDoc; number: number; act: number | null }[],
  ): unknown[] {
    const nameFor = (d: NarrativeDoc, n: number) =>
      d.narrative.role === 'plan' ? planName(n) : chapterName(n, d.narrative.title ?? 'Untitled');
    const real = changes.filter(
      (c) => c.number !== c.doc.narrative.number || c.act !== (c.doc.narrative.act ?? null),
    );
    const op = (c: (typeof real)[number], name: string) => {
      const n: Record<string, unknown> = { ...c.doc.narrative, number: c.number };
      if (c.act !== null) n.act = c.act;
      else delete n.act;
      return { op: 'update_document', document: c.doc.uid, name, narrative: n };
    };
    // A two-step move through a temporary name for each document, so names never clash midway.
    return [
      ...real.map((c) => op(c, `${nameFor(c.doc, c.number)} (renumbering ${c.doc.uid})`)),
      ...real.map((c) => ({ op: 'update_document', document: c.doc.uid, name: nameFor(c.doc, c.number) })),
    ];
  }

  /** A chapter inserted at `at`: every plan and chapter from `at` on moves up one; the new chapter's plan is made. */
  insert(o: { story: NarrativeDoc; at: number; act?: number; title: string }): Planned & { plan: string } {
    const docs = this.docs(o.story);
    const numbered = docs.filter((d) => d.narrative.role === 'plan' || d.narrative.role === 'chapter');
    const max = Math.max(0, ...numbered.map((d) => d.narrative.number!));
    if (o.at > max + 1)
      throw new WikiError('INVALID', `The story's chapters end at ${max}: insert at ${max + 1} at most.`);
    const atNow = numbered.find((d) => d.narrative.number === o.at);
    const before = numbered.find((d) => d.narrative.number === o.at - 1);
    const hasActs = docs.some((d) => d.narrative.role === 'act');
    let act: number | null = null;
    if (hasActs) {
      act = o.act ?? atNow?.narrative.act ?? before?.narrative.act ?? null;
      if (act === null) act = this.actFor(docs, o.at);
      const acts = docs.filter((d) => d.narrative.role === 'act').map((d) => d.narrative.act!);
      if (!acts.includes(act!)) throw new WikiError('NOT_FOUND', `This story has no Act ${act}.`);
      // It must sit at the edge of, or inside, its act's run once the rest have moved up.
      const lowerActs = numbered.filter((d) => (d.narrative.act ?? 0) > act! && d.narrative.number! < o.at);
      const higherActs = numbered.filter((d) => (d.narrative.act ?? 0) < act! && d.narrative.number! >= o.at);
      if (lowerActs.length || higherActs.length)
        throw new WikiError(
          'INVALID',
          `Chapter ${o.at} cannot be in Act ${act}: chapter numbers run across the story, and that place belongs to another act.`,
        );
    } else if (o.act !== undefined)
      throw new WikiError('INVALID', `This story has no acts, so a chapter cannot be in Act ${o.act}.`);
    const shifted = numbered
      .filter((d) => d.narrative.number! >= o.at)
      .map((d) => ({ doc: d, number: d.narrative.number! + 1, act: d.narrative.act ?? null }));
    const uid = this.svc.store.uid('d');
    const ops: unknown[] = [
      ...this.renumberOps(shifted),
      {
        op: 'create_document',
        ref: '$plan',
        kind: 'narrative',
        name: planName(o.at),
        folder: o.story.folder,
        uid,
        narrative: {
          role: 'plan',
          story: o.story.uid,
          number: o.at,
          ...(act !== null ? { act } : {}),
          title: words(o.title),
          gate: 'open',
          status: 'Planned',
        },
      },
      ...this.skeletonOps('$plan', 'plan', 'p'),
    ];
    return {
      ops,
      plan: uid,
      summary: `Chapter inserted at ${o.at} of “${o.story.narrative.title}”${shifted.length ? `; ${shifted.length} plans and chapters renumbered` : ''}`,
      notes: [
        `${shifted.length} plan${shifted.length === 1 ? '' : 's'} and chapter${shifted.length === 1 ? '' : 's'} renumbered (names and numbers only; prose never changes). The new chapter's plan is made, its Question Gate open; write the chapter with wiki_chapter_save once it is closed.`,
      ],
    };
  }

  /** Chapter `from` (and its plan) moved to `to`, every plan and chapter between renumbered; into another act if need be. */
  move(o: { story: NarrativeDoc; from: number; to: number; act?: number }): Planned {
    const docs = this.docs(o.story);
    const numbered = docs.filter((d) => d.narrative.role === 'plan' || d.narrative.role === 'chapter');
    const moving = numbered.filter((d) => d.narrative.number === o.from);
    if (!moving.length)
      throw new WikiError('NOT_FOUND', `“${o.story.narrative.title}” has no Chapter ${o.from}.`);
    const max = Math.max(...numbered.map((d) => d.narrative.number!));
    if (o.to < 1 || o.to > max) throw new WikiError('INVALID', `Move to a number from 1 to ${max}.`);
    const hasActs = docs.some((d) => d.narrative.role === 'act');
    const others = numbered.filter((d) => d.narrative.number !== o.from);
    const changes: { doc: NarrativeDoc; number: number; act: number | null }[] = [];
    for (const d of others) {
      const n = d.narrative.number!;
      let m = n;
      if (o.from < o.to && n > o.from && n <= o.to) m = n - 1;
      if (o.from > o.to && n >= o.to && n < o.from) m = n + 1;
      changes.push({ doc: d, number: m, act: d.narrative.act ?? null });
    }
    let act: number | null = null;
    if (hasActs) {
      const occupant = numbered.find((d) => d.narrative.number === o.to && d.narrative.number !== o.from);
      act = o.act ?? occupant?.narrative.act ?? moving[0]!.narrative.act ?? null;
      // Check the act holds the new place, against the others' new numbers.
      const after = docs
        .filter((d) => d.narrative.role === 'act')
        .concat(
          changes.map((c) => ({
            ...c.doc,
            narrative: { ...c.doc.narrative, number: c.number },
          })),
        );
      act = this.actFor(after, o.to, act ?? undefined);
    } else if (o.act !== undefined)
      throw new WikiError('INVALID', `This story has no acts, so a chapter cannot be in Act ${o.act}.`);
    for (const d of moving) changes.push({ doc: d, number: o.to, act });
    const ops = this.renumberOps(changes);
    return {
      ops,
      summary: `Chapter ${o.from} of “${o.story.narrative.title}” moved to ${o.to}${act !== null && act !== moving[0]!.narrative.act ? ` (into Act ${act})` : ''}`,
      notes: [
        `${ops.length / 2} plan${ops.length === 2 ? '' : 's'} and chapter${ops.length === 2 ? '' : 's'} renumbered (names and numbers only; prose never changes).`,
      ],
    };
  }

  // ---------------------------------------------------------------------------------------- context and check

  private range(d: DateSpec): Range {
    return this.svc.asOfRange(this.wiki, d);
  }

  /** An entity's state at a date, compactly: names, identity facts, lives, relationships and events then. */
  private stateAt(uid: string, d: DateSpec) {
    const a = this.svc.asOf(this.wiki, uid, d);
    const brief = (fs: typeof a.facts) =>
      fs
        .filter((f) => f.property !== 'name')
        .slice(0, 30)
        .map((f) => ({
          property: f.property,
          value:
            typeof f.value === 'object' && f.value !== null && 'name' in f.value
              ? (f.value as { name: string }).name
              : typeof f.value === 'object' && f.value !== null && 'text' in f.value
                ? (f.value as { text: string }).text
                : f.value,
          truth: f.truth,
          ...(f.canon !== 'established' ? { canon: f.canon } : {}),
          ...(f.reason ? { reason: f.reason } : {}),
        }));
    return {
      entity: uid,
      name: a.entity.currentName,
      type: a.entity.type,
      namesThen: a.names.map((n) => (n.truth === 'true' ? n.name : `${n.name} (${n.truth})`)),
      facts: brief(a.facts),
      ...(a.incarnations.length
        ? { lives: a.incarnations.map((l) => ({ life: l.name, facts: brief(l.facts) })) }
        : {}),
      ...(a.relationships.length
        ? {
            relationships: a.relationships.slice(0, 12).map((r) => ({
              relationship: r.name,
              phases: r.phases.map((p) => `${typeof p.value === 'string' ? p.value : ''} (${p.truth})`),
            })),
          }
        : {}),
      ...(a.events.length ? { eventsThen: a.events.slice(0, 12).map((e) => `${e.date}: ${e.name}`) } : {}),
      openQuestions: this.svc
        .questions(this.wiki, { state: 'open', limit: 200 })
        .questions.filter((q) => q.items.includes(uid))
        .slice(0, 10)
        .map((q) => ({ question: q.question, text: q.text })),
    };
  }

  /** Dated events near a date (a year either side), in order: the chronology around a chapter. */
  private eventsAround(d: DateSpec, limit = 15): string[] {
    const r = this.range(d);
    // About a year either side (this is a window, not a date). W4g.2 (ADR 0138): the calendar's own year (its months'
    // days, of the calendar's own day), never an Earth year of 365 days.
    const cal = this.cal();
    const year = cal.definition.months.reduce((n, m) => n + m.length, 0) * cal.perDay;
    const lo = r.lo - year;
    const hi = r.hi + year;
    return this.db
      .prepare<[number, number, number, number], { name: string; value_date: string }>(
        `SELECT e.display_name AS name, f.value_date FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE f.wiki_id = ? AND f.property = 'date' AND f.deleted = 0 AND e.deleted = 0 AND e.type_key = 'event'
            AND f.value_lo < ? AND f.value_hi > ? ORDER BY f.value_lo LIMIT ?`,
      )
      .all(this.w.id, hi, lo, limit)
      .map((x) => `${this.when(JSON.parse(x.value_date) as DateSpec) ?? 'undated'}: ${x.name}`);
  }

  /** A heading's section of a document as Markdown (null: no such section). */
  private sectionOf(document: string, heading: RegExp): string | null {
    const blocks = this.svc.document(document).blocks;
    const i = blocks.findIndex((b) => b.content.type === 'heading' && heading.test(b.text));
    if (i < 0) return null;
    const level = (blocks[i]!.content as { level: number }).level;
    let end = i + 1;
    while (end < blocks.length) {
      const c = blocks[end]!.content;
      if (c.type === 'heading' && c.level <= level) break;
      end++;
    }
    return blocksToMarkdown(blocks.slice(i, end), this.svc.markdownContext());
  }

  /** The last few blocks of a document, as Markdown (a previous chapter's closing state). */
  private closing(document: string, n = 4): string {
    const blocks = this.svc.document(document).blocks;
    return blocksToMarkdown(blocks.slice(Math.max(1, blocks.length - n)), this.svc.markdownContext());
  }

  /**
   * The smallest sufficient canon for drafting one chapter, as of its in-world date (or its plan's planned date): its
   * POV, characters present and locations as they stood then, the events around the date, the plan's canon constraints
   * and Question Gate, and the previous chapter's closing state. Narrative documents are labelled as narrative: they are
   * never canon evidence.
   */
  context(o: { story?: string; continuity?: string; number?: number; document?: string; date?: DateSpec }) {
    const { story, doc: chapter } = this.find(o, 'chapter');
    const number =
      chapter?.narrative.number ?? o.number ?? narrativeDoc(this.db, o.document ?? '')?.narrative.number;
    const plan =
      this.docs(story).find((d) => d.narrative.role === 'plan' && d.narrative.number === number) ?? null;
    const date = o.date ?? chapter?.narrative.date ?? plan?.narrative.date;
    const who = [
      ...new Set([
        ...(chapter?.narrative.pov
          ? [chapter.narrative.pov]
          : plan?.narrative.pov
            ? [plan.narrative.pov]
            : []),
        ...(chapter?.narrative.present ?? []),
      ]),
    ];
    const where = chapter?.narrative.locations ?? [];
    const prev = this.docs(story)
      .filter((d) => d.narrative.role === 'chapter' && d.narrative.number! < (number ?? 0))
      .pop();
    const prevPlan = prev
      ? this.docs(story).find(
          (d) => d.narrative.role === 'plan' && d.narrative.number === prev.narrative.number,
        )
      : null;
    const g = plan ? gateOf(this.db, plan) : null;
    return {
      story: { uid: story.uid, title: story.narrative.title, continuity: story.narrative.continuity },
      number,
      ...(chapter ? { chapter: { uid: chapter.uid, name: chapter.name } } : {}),
      ...(date
        ? { asOf: this.when(date) }
        : {
            asOf: null,
            note: 'Neither the chapter nor its plan has a date: name one (date) to read canon as of it.',
          }),
      canon: date
        ? {
            evidence: 'canon: the wiki’s facts as they stood at the date',
            people: who.map((u) => this.stateAt(u, date)),
            places: where.map((u) => this.stateAt(u, date)),
            eventsAround: this.eventsAround(date),
          }
        : null,
      ...(plan
        ? {
            plan: {
              evidence: 'narrative: the plan (never canon evidence)',
              uid: plan.uid,
              ...(plan.narrative.title ? { title: plan.narrative.title } : {}),
              questionGate: { state: g!.state, why: g!.why, questions: g!.questions },
              canonConstraints: this.sectionOf(plan.uid, /canon constraints?/i),
              closingState: this.sectionOf(plan.uid, /closing state/i),
            },
          }
        : {}),
      ...(prev
        ? {
            previous: {
              evidence: 'narrative: the chapter before (never canon evidence)',
              uid: prev.uid,
              name: prev.name,
              closing: this.closing(prev.uid),
              ...(prevPlan ? { plannedClosingState: this.sectionOf(prevPlan.uid, /closing state/i) } : {}),
            },
          }
        : {}),
      next: 'Settle the Question Gate (wiki_ask about the plan; the owner answers), draft, wiki_chapter_save, then wiki_chapter_check.',
    };
  }

  /** The lives of a person (or the entity itself), with their existence. */
  private alive(
    uid: string,
    r: Range,
    spans: LifeSpans,
  ): { state: 'alive' | 'not yet born' | 'dead' | 'possibly' | 'unknown'; why?: string } {
    const e = this.svc.store.follow(this.svc.store.entity(uid));
    const lives = this.db
      .prepare<[number], { id: number }>(
        'SELECT id FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
      )
      .all(e.id)
      .map((x) => x.id);
    const ids = lives.length ? lives : [e.id];
    let known = false;
    const verdicts: ReturnType<typeof LifeSpans.judge>[] = [];
    for (const id of ids) {
      const ex = spans.existence(id);
      if (!ex) continue;
      known = true;
      const j = LifeSpans.judge(r, ex);
      if (!j) return { state: 'alive' };
      verdicts.push(j);
    }
    if (!known) return { state: 'unknown', why: 'no birth or death is recorded' };
    const certain = verdicts.filter((v) => v!.truth === 'false');
    if (certain.length === verdicts.length) {
      const v = certain[certain.length - 1]!;
      return v.side === 'before'
        ? { state: 'not yet born', why: `born ${v.bound.date}` }
        : { state: 'dead', why: `died ${v.bound.date} (recorded)` };
    }
    const v = verdicts.find((x) => x!.truth !== 'false')!;
    return {
      state: 'possibly',
      why: `${v.side === 'before' ? 'born' : 'died'} ${v.bound.date}${v.truth === 'unresolved' ? ' (unresolved)' : ''}: the dates are not precise enough to say`,
    };
  }

  /**
   * A saved chapter against canon at its in-world date. Read-only. Each item is labelled: Contradicts canon, Not in
   * canon (candidate) or Unestablished in canon.
   */
  check(o: { story?: string; continuity?: string; number?: number; document?: string }) {
    const { story, doc: chapter } = this.find(o, 'chapter');
    if (!chapter) throw new WikiError('NOT_FOUND', 'Name a saved chapter.');
    const n = chapter.narrative;
    const items: { label: string; what: string; detail: string; entity?: string; block?: string }[] = [];
    const add = (
      label: string,
      what: string,
      detail: string,
      extra: { entity?: string; block?: string } = {},
    ) => items.length < 200 && items.push({ label, what, detail, ...extra });
    if (!n.date)
      add(
        'Unestablished in canon',
        'date',
        'The chapter has no in-world date: it cannot be read against canon.',
      );
    const r = n.date ? this.range(n.date) : null;
    const spans = new LifeSpans(this.svc.store, this.w.id);
    const blocks = this.svc.document(chapter.uid).blocks.slice(1);
    // Who the prose names: its mentions (entities), by block.
    const mentioned = new Map<string, string>();
    for (const b of blocks)
      for (const m of mentionsIn(b.content)) {
        try {
          const e = this.svc.store.follow(this.svc.store.entity(m));
          if (!mentioned.has(e.uid)) mentioned.set(e.uid, b.uid);
        } catch {
          add('Contradicts canon', 'mention', `A mention points at ${m}, which is gone.`, { block: b.uid });
        }
      }
    const text = blocks.map((b) => b.text).join('\n');
    const present = (n.present ?? []).map((u) => this.svc.store.follow(this.svc.store.entity(u)).uid);
    const people = new Set([...present, ...(n.pov ? [n.pov] : [])]);
    for (const [uid] of mentioned) if (this.svc.store.entity(uid).type_key === 'character') people.add(uid);
    if (r)
      for (const uid of people) {
        const a = this.alive(uid, r, spans);
        const name = this.name(uid);
        if (a.state === 'not yet born' || a.state === 'dead')
          add(
            'Contradicts canon',
            name,
            `${name} is ${a.state === 'dead' ? 'dead' : 'not yet born'} at the chapter's date (${a.why}).`,
            { entity: uid },
          );
        else if (a.state === 'possibly')
          add('Unestablished in canon', name, `${name} may not be alive at the chapter's date (${a.why}).`, {
            entity: uid,
          });
      }
    // Characters present against the prose, both ways.
    const namesOf = (uid: string) => {
      const e = this.svc.store.entity(uid);
      return [
        e.display_name,
        ...this.db
          .prepare<[number], { value_text: string }>(
            "SELECT value_text FROM facts WHERE subject_id = ? AND property IN ('name', 'alias') AND deleted = 0 AND value_text IS NOT NULL",
          )
          .all(e.id)
          .map((x) => x.value_text),
      ];
    };
    const inProse = (uid: string) =>
      mentioned.has(uid) ||
      namesOf(uid).some((nm) => {
        const first = nm.split(/\s+/)[0]!;
        return new RegExp(`(^|[^\\p{L}])${escapeRe(first)}([^\\p{L}]|$)`, 'u').test(text);
      });
    for (const uid of present)
      if (!inProse(uid))
        add(
          'Unestablished in canon',
          this.name(uid),
          `${this.name(uid)} is listed as present but the prose never names them.`,
          { entity: uid },
        );
    for (const [uid, block] of mentioned)
      if (this.svc.store.entity(uid).type_key === 'character' && !people.has(uid))
        add(
          'Unestablished in canon',
          this.name(uid),
          `The prose names ${this.name(uid)}, who is not in the characters present.`,
          { entity: uid, block },
        );
    // Locations that are gone.
    for (const u of n.locations ?? []) {
      const e = this.svc.store.entity(u);
      if (e.deleted && e.redirect_id === null)
        add('Contradicts canon', e.display_name, `The location ${e.display_name} has been deleted.`, {
          entity: u,
        });
    }
    // Ages written in the prose against the birth recorded.
    if (n.date && 'year' in n.date)
      for (const b of blocks)
        for (const m of b.text.matchAll(/([^.!?]*?)\b(?:aged\s+(\d{1,3})|(\d{1,3})[- ]years?[- ]old)\b/giu)) {
          const age = Number(m[2] ?? m[3]);
          const sentence = m[0];
          for (const uid of people) {
            if (!namesOf(uid).some((nm) => sentence.includes(nm.split(/\s+/)[0]!))) continue;
            const born = this.bornYear(uid);
            if (born === null) continue;
            const y = (n.date as { year: number }).year;
            const lo = y - born.hi - 1;
            const hi = y - born.lo;
            if (age < lo || age > hi)
              add(
                'Contradicts canon',
                this.name(uid),
                `The prose says ${this.name(uid)} is ${age}; born ${born.text}, they are ${lo === hi ? lo : `${Math.max(0, lo)} to ${hi}`} at the chapter's date.`,
                { entity: uid, block: b.uid },
              );
          }
        }
    // Names in the prose that are no entity (new-lore candidates), or only a stub.
    const dict = new NameDictionary(this.db, this.w.id);
    const ctx = nameContext(this.db, this.w.id, dict, calendarWordsOf(this.svc.store, this.w.id));
    const seen = new Set<string>();
    for (const b of blocks) {
      for (const h of namesIn(b.content, ctx)) {
        if (seen.has(h.norm)) continue;
        seen.add(h.norm);
        const found = dict.lookup(h.name);
        if (!found.length)
          add(
            'Not in canon (candidate)',
            h.name,
            `“${h.name}” names nothing in the wiki: new lore? Offer it to the owner (wiki_promote_from_chapter) only if they want it.`,
            { block: b.uid },
          );
        else if (found.every((e) => this.svc.isStub(e.id)))
          add(
            'Unestablished in canon',
            h.name,
            `“${h.name}” is only a stub in the wiki (${found.map((e) => e.uid).join(', ')}).`,
            { block: b.uid, entity: found[0]!.uid },
          );
      }
      for (const m of mentionsIn(b.content)) {
        try {
          const e = this.svc.store.follow(this.svc.store.entity(m));
          if (this.svc.isStub(e.id) && !seen.has(`stub:${e.uid}`)) {
            seen.add(`stub:${e.uid}`);
            add('Unestablished in canon', e.display_name, `${e.display_name} is only a stub in the wiki.`, {
              block: b.uid,
              entity: e.uid,
            });
          }
        } catch {
          /* reported above */
        }
      }
    }
    const counts = items.reduce<Record<string, number>>(
      (c, i) => ({ ...c, [i.label]: (c[i.label] ?? 0) + 1 }),
      {},
    );
    return {
      story: story.narrative.title,
      chapter: { uid: chapter.uid, name: chapter.name, ...(n.date ? { asOf: this.when(n.date) } : {}) },
      ...(story.narrative.continuity && normName(story.narrative.continuity) !== normName(MAIN_CONTINUITY)
        ? {
            continuity: `${story.narrative.continuity}: the wiki holds one canon; an AU's differences are in its story's documents, not in facts, so this reads the main canon.`,
          }
        : {}),
      counts,
      items,
      rule: 'Read-only: nothing was changed. New lore becomes canon only when the owner asks (wiki_promote_from_chapter).',
    };
  }

  /** A person's (or a life's) birth year range, from the first born fact of any life. */
  private bornYear(uid: string): { lo: number; hi: number; text: string } | null {
    const e = this.svc.store.follow(this.svc.store.entity(uid));
    const f = this.db
      .prepare<[number, number], FactRow>(
        `SELECT * FROM facts WHERE property = 'born' AND deleted = 0 AND value_kind = 'date'
           AND (subject_id = ? OR subject_id IN (SELECT id FROM entities WHERE person_id = ?)) ORDER BY value_lo LIMIT 1`,
      )
      .get(e.id, e.id);
    if (!f?.value_date) return null;
    const d = JSON.parse(f.value_date) as DateSpec;
    if (!('year' in d)) return null;
    const tol = d.kind === 'approximate' && d.tolerance.unit === 'years' ? d.tolerance.amount : 0;
    return { lo: d.year - tol, hi: d.year + tol, text: this.when(d) ?? String(d.year) };
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The entities a block's content mentions (uids), in order. */
export function mentionsIn(c: BlockContent): string[] {
  const out: string[] = [];
  JSON.stringify(c, (_k, v: unknown) => {
    if (v && typeof v === 'object' && (v as { type?: unknown }).type === 'mention') {
      const e = (v as { entity?: unknown }).entity;
      if (typeof e === 'string') out.push(e);
    }
    return v;
  });
  return out;
}
