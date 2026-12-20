/**
 * W4b.1 (ADR 0120): fiction in the wiki. A story, its acts, its chapter plans and its chapters are wiki-level narrative
 * documents (kind `narrative`), and what made them a story in LegendKeeper (numbers in names, links in sidebars, the
 * dateline as the first line, the Question Gate as a field) is held as data on each document: `DocumentState.narrative`.
 *
 * - **story**: the story's own document (its map: what LegendKeeper called the Story Map), with its continuity (Main
 *   CANON or an AU) and title, and optionally its span and principal characters.
 * - **act**: an act's document (its Act Map), with its number and title, in its story.
 * - **plan**: a chapter plan, with the chapter's number, its act, its planned date, its POV, its Question Gate and the
 *   chapter it became.
 * - **chapter**: a chapter's prose, with its number, title, act, in-world date (the dateline is written from it), place,
 *   POV, characters present, locations, draft status and its plan.
 * - **lifeMap**: a continuity's life or chronology map (an overview of one person's life, outside any story).
 *
 * Every document of a story names the story's document (`story`); the story names nothing. Chapter numbers run across
 * the whole story (Act 1 holds Chapters 1–3, Act 2 holds 4–6). A plan's and a chapter's names are made from their number
 * and title, so a renumbering changes the name and the number in the same revision and never touches the prose.
 *
 * The Question Gate (the Workflow's Drafting Gate): a plan's open questions (wiki questions about the plan's document)
 * hold it open, and answering them opens the way to drafting. A plan with no questions has a gate state of its own: a
 * new plan starts `open` until it is closed, and an imported plan keeps its Question Gate field.
 *
 * Pure apart from the queries at the end; the tools (src/mcp/tools/wiki-fiction.ts) and the reader use them.
 */
import { NOT_WITHDRAWN } from './question-state.js';
import * as z from 'zod';
import { dateSpecSchema, describeDate, type DateSpec, type WikiCalendar } from './dates.js';
import type { Db } from '../db/open.js';

export const NARRATIVE_ROLES = ['story', 'act', 'plan', 'chapter', 'lifeMap'] as const;
export type NarrativeRole = (typeof NARRATIVE_ROLES)[number];

const uid = (k: string) => z.string().regex(new RegExp(`^${k}_[0-9a-z]{16}$`), `a ${k}_ uid`);

export const narrativeSchema = z
  .object({
    role: z.enum(NARRATIVE_ROLES),
    /** The story's document (every role but story and lifeMap). */
    story: uid('d').optional(),
    /** A story's and a life map's continuity: "Main CANON", or an AU's name. */
    continuity: z.string().min(1).max(200).optional(),
    /** A story's, an act's or a chapter's title; a life map's subject in words. */
    title: z.string().min(1).max(200).optional(),
    /** An act's number; a plan's and a chapter's act (absent: the story has no acts). */
    act: z.number().int().min(1).max(999).optional(),
    /** A plan's and a chapter's chapter number (they run across the whole story). */
    number: z.number().int().min(1).max(9999).optional(),
    /** A chapter's in-world date, a plan's planned date, a story's or an act's span. */
    date: dateSpecSchema.optional(),
    /** A chapter's place, after the date in its dateline (in words). */
    place: z.string().min(1).max(200).optional(),
    /** The POV character (entity uid). */
    pov: uid('e').optional(),
    /** A chapter's characters present and locations; a story's principal characters (entity uids). */
    present: z.array(uid('e')).max(200).optional(),
    locations: z.array(uid('e')).max(200).optional(),
    principal: z.array(uid('e')).max(200).optional(),
    /** A life map's person (entity uid), where the import found exactly one. */
    subject: uid('e').optional(),
    /** A chapter's plan, and a plan's chapter. */
    plan: uid('d').optional(),
    chapter: uid('d').optional(),
    /** A plan's own Question Gate state when it has no questions (absent: no gate, as on a plan imported without one). */
    gate: z.enum(['open', 'closed']).optional(),
    /** Planning Status (a story, an act, a plan) or Draft Status (a chapter), as written. */
    status: z.string().min(1).max(100).optional(),
    /** A chapter saved while its plan's Question Gate was open: why (the Drafting Gate overridden, recorded). */
    override: z.string().min(1).max(500).optional(),
  })
  .strict();
export type Narrative = z.infer<typeof narrativeSchema>;

/** A superseded wiki-level document (a LegendKeeper-era guide naming tools the wiki has replaced). */
export const supersededSchema = z
  .object({
    note: z.string().min(1).max(1000),
    /** The old tools it names. */
    tools: z.array(z.string().min(1).max(80)).max(100),
  })
  .strict();
export type Superseded = z.infer<typeof supersededSchema>;

// ---------------------------------------------------------------------------------------------------------- names

export const STORY_MAP_NAME = 'Story Map';
export const actName = (n: number): string => `Act ${n} Map`;
export const planName = (n: number): string => `Chapter ${n} Plan`;
export const chapterName = (n: number, title: string): string => `Chapter ${n} - ${title.trim()}`;
/** A story's documents sit in the folder `<continuity> › <story title>`. */
export const storyFolder = (continuity: string, title: string): string => `${continuity} › ${title}`;

/** The name a narrative document takes from its fields (null: a life map keeps the name it has). */
export function nameOf(n: Narrative): string | null {
  switch (n.role) {
    case 'story':
      return STORY_MAP_NAME;
    case 'act':
      return actName(n.act!);
    case 'plan':
      return planName(n.number!);
    case 'chapter':
      return chapterName(n.number!, n.title ?? 'Untitled');
    case 'lifeMap':
      return null;
  }
}

/** The dateline (the Fiction Writing Reference, 32B): the in-world date as the calendar writes it, then the place. */
export function datelineOf(cal: WikiCalendar, n: Pick<Narrative, 'date' | 'place'>): string | null {
  if (!n.date) return null;
  const d = describeDate(cal, n.date, () => 'an event');
  return n.place ? `${d} · ${n.place}` : d;
}

/** Order within a story: the story's map, then each act's map followed by its plans and chapters, by number. */
export function storyOrder(a: Narrative, b: Narrative): number {
  const rank = (x: Narrative): [number, number, number, number] => {
    switch (x.role) {
      case 'story':
        return [0, 0, 0, 0];
      case 'act':
        return [1, x.act ?? 0, -1, 0];
      case 'plan':
        return [1, x.act ?? 0, x.number ?? 0, 0];
      case 'chapter':
        return [1, x.act ?? 0, x.number ?? 0, 1];
      case 'lifeMap':
        return [2, 0, 0, 0];
    }
  };
  const ra = rank(a);
  const rb = rank(b);
  for (let i = 0; i < 4; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
  return 0;
}

// ----------------------------------------------------------------------------------------------------- the store

/** A narrative document as the queries give it. */
export interface NarrativeDoc {
  readonly id: number;
  readonly uid: string;
  readonly name: string;
  readonly folder: string;
  readonly version: number;
  readonly narrative: Narrative;
}

const parse = (r: {
  id: number;
  uid: string;
  name: string;
  folder: string;
  version: number;
  narrative: string;
}): NarrativeDoc => ({
  id: r.id,
  uid: r.uid,
  name: r.name,
  folder: r.folder,
  version: r.version,
  narrative: JSON.parse(r.narrative) as Narrative,
});

/** Every story of a wiki (their own documents), by continuity then title. */
export function storiesOf(db: Db, wikiId: number): NarrativeDoc[] {
  return db
    .prepare<[number], Parameters<typeof parse>[0]>(
      `SELECT id, uid, name, folder, version, narrative FROM documents
        WHERE wiki_id = ? AND entity_id IS NULL AND kind = 'narrative' AND deleted = 0
          AND json_extract(narrative, '$.role') IN ('story', 'lifeMap')`,
    )
    .all(wikiId)
    .map(parse)
    .sort(
      (a, b) =>
        (a.narrative.continuity ?? '').localeCompare(b.narrative.continuity ?? '') ||
        (a.narrative.role === b.narrative.role ? 0 : a.narrative.role === 'story' ? -1 : 1) ||
        (a.narrative.title ?? a.name).localeCompare(b.narrative.title ?? b.name),
    );
}

/** A story's own documents (its acts, plans and chapters; not the story's), in story order. */
export function storyDocuments(db: Db, wikiId: number, story: string): NarrativeDoc[] {
  return db
    .prepare<[number, string], Parameters<typeof parse>[0]>(
      `SELECT id, uid, name, folder, version, narrative FROM documents
        WHERE wiki_id = ? AND entity_id IS NULL AND kind = 'narrative' AND deleted = 0
          AND json_extract(narrative, '$.story') = ?`,
    )
    .all(wikiId, story)
    .map(parse)
    .sort((a, b) => storyOrder(a.narrative, b.narrative));
}

/** One narrative document by uid (null: not one, or deleted). */
export function narrativeDoc(db: Db, uid: string): NarrativeDoc | null {
  const r = db
    .prepare<[string], Parameters<typeof parse>[0]>(
      `SELECT id, uid, name, folder, version, narrative FROM documents
        WHERE uid = ? AND kind = 'narrative' AND deleted = 0 AND narrative IS NOT NULL`,
    )
    .get(uid);
  return r ? parse(r) : null;
}

/** The open (and the answered) questions about a document. */
export function documentQuestions(
  db: Db,
  documentId: number,
): { uid: string; text: string; state: 'open' | 'answered'; answer: string | null }[] {
  return db
    .prepare<[number], { uid: string; text: string; state: 'open' | 'answered'; answer: string | null }>(
      `SELECT q.uid, q.text, q.state, q.answer FROM question_items i JOIN questions q ON q.id = i.question_id
        WHERE i.item_kind = 'document' AND i.item_id = ? AND q.became_point IS NULL AND ${NOT_WITHDRAWN} ORDER BY q.id`,
    )
    .all(documentId);
}

export interface GateState {
  readonly state: 'open' | 'closed' | 'none';
  /** Why, in words. */
  readonly why: string;
  readonly questions: { uid: string; text: string; state: 'open' | 'answered'; answer?: string }[];
}

/**
 * A plan's Question Gate: open while any question about the plan is open; closed once its questions are all answered;
 * with no questions, the plan's own state (a new plan starts open; an imported plan keeps its field; none: no gate).
 */
export function gateOf(db: Db, plan: NarrativeDoc): GateState {
  const qs = documentQuestions(db, plan.id).map((q) => ({
    uid: q.uid,
    text: q.text,
    state: q.state,
    ...(q.answer !== null ? { answer: q.answer } : {}),
  }));
  const open = qs.filter((q) => q.state === 'open').length;
  if (open)
    return {
      state: 'open',
      why: `${open} question${open === 1 ? '' : 's'} about the plan ${open === 1 ? 'is' : 'are'} still open: the owner answers ${open === 1 ? 'it' : 'them'} on the Wiki questions page.`,
      questions: qs,
    };
  if (qs.length) return { state: 'closed', why: 'every question about the plan is answered.', questions: qs };
  const g = plan.narrative.gate;
  if (g === 'open')
    return {
      state: 'open',
      why: 'the plan’s Question Gate is open: ask the owner its questions (wiki_ask about the plan), or close it once they are settled (wiki_chapter_plan gate: closed).',
      questions: qs,
    };
  if (g === 'closed') return { state: 'closed', why: 'the plan’s Question Gate is closed.', questions: qs };
  return { state: 'none', why: 'the plan has no Question Gate.', questions: qs };
}

/** Narrative fields as JSON for the store (null for none), keys sorted at every depth so equal states compare equal. */
export function narrativeJson(n: Narrative | Superseded | undefined | null): string | null {
  if (!n) return null;
  return JSON.stringify(n, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, (v as Record<string, unknown>)[k]]),
        )
      : v,
  );
}

export type { DateSpec };
