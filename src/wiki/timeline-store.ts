/**
 * W5b.1 (ADR 0140): saved timelines in the store: their shapes, each one's whole state, its changes and their revert.
 * The owner's, as collections are (ADR 0124): made, changed and deleted by revisions that keep the whole state before and
 * after, so a revert puts back exactly what was. Not canon: no canon check runs. A change names the version it was made
 * on, and one made on an older version is refused (`CONFLICT`), never silently overwritten.
 *
 * A saved timeline has a permanent uid (`tl_…`) and a readable address (its slug, from its title; a renamed timeline's
 * earlier slugs still lead to it).
 */
import * as z from 'zod';
import { dateSpecSchema, type DateSpec } from './dates.js';
import { slugify } from './ids.js';
import { canonical, WikiError, type WikiStore } from './store.js';
import type { LaneSpec } from './timeline-lanes.js';

const switchesSchema = z.record(
  z
    .string()
    .regex(/^[a-z][a-z0-9_:]*$/)
    .max(80),
  z.boolean(),
);

export const laneQuerySchema = z
  .object({
    type: z.string().min(1).max(60).optional(),
    species: z.string().min(1).max(200).optional(),
    culture: z.string().min(1).max(200).optional(),
    lifeState: z.string().min(1).max(200).optional(),
    memberOf: z.string().min(1).max(300).optional(),
    hideStubs: z.boolean().optional(),
    text: z.string().min(1).max(200).optional(),
  })
  .strict();

/** A lane as stored and as an operation gives it (src/wiki/timeline-lanes.ts). */
export const laneSpecSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('entity'),
      entity: z.string().min(1).max(300),
      rows: switchesSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('collection'),
      collection: z.string().min(1).max(300),
      rows: switchesSchema.optional(),
    })
    .strict(),
  z.object({ kind: z.literal('query'), query: laneQuerySchema, rows: switchesSchema.optional() }).strict(),
  z
    .object({
      kind: z.literal('all'),
      type: z.string().min(1).max(60).optional(),
      participant: z.string().min(1).max(300).optional(),
      text: z.string().min(1).max(200).optional(),
    })
    .strict(),
]);

/** The most lanes a saved timeline holds. */
export const TIMELINE_LANES_MAX = 20;

/** A saved timeline's whole state, as each change keeps it. */
export interface TimelineState {
  readonly title: string;
  readonly description: string;
  readonly slug: string;
  readonly lanes: readonly LaneSpec[];
  readonly from: DateSpec | null;
  readonly to: DateSpec | null;
  readonly deleted: boolean;
}

export interface TimelineRow {
  id: number;
  uid: string;
  wiki_id: number;
  slug: string;
  former_slugs: string;
  title: string;
  description: string;
  lanes: string;
  range_from: string | null;
  range_to: string | null;
  version: number;
  deleted: number;
  created_rev: number | null;
  updated_rev: number | null;
  created_at: number;
  updated_at: number;
}

/** A saved timeline by uid, or (in a wiki) by its address, an earlier one included. */
export function timelineRow(store: WikiStore, ref: string, wikiId?: number): TimelineRow {
  const db = store.db;
  let r = db.prepare<[string], TimelineRow>('SELECT * FROM timelines WHERE uid = ?').get(ref);
  if (!r && wikiId !== undefined) {
    r =
      db
        .prepare<[number, string], TimelineRow>('SELECT * FROM timelines WHERE wiki_id = ? AND slug = ?')
        .get(wikiId, ref) ??
      db
        .prepare<[number, string], TimelineRow>(
          'SELECT t.* FROM timelines t, json_each(t.former_slugs) s WHERE t.wiki_id = ? AND s.value = ? ORDER BY t.id DESC LIMIT 1',
        )
        .get(wikiId, ref);
  }
  if (!r) throw new WikiError('NOT_FOUND', `No saved timeline ${ref}.`);
  return r;
}

export function timelineStateOf(r: TimelineRow): TimelineState {
  return {
    title: r.title,
    description: r.description,
    slug: r.slug,
    lanes: JSON.parse(r.lanes) as LaneSpec[],
    from: r.range_from ? (JSON.parse(r.range_from) as DateSpec) : null,
    to: r.range_to ? (JSON.parse(r.range_to) as DateSpec) : null,
    deleted: r.deleted === 1,
  };
}

function checkState(s: TimelineState): void {
  if (!s.title.trim()) throw new WikiError('INVALID', 'A saved timeline needs a title.');
  if (s.lanes.length > TIMELINE_LANES_MAX)
    throw new WikiError('INVALID', `A saved timeline has at most ${TIMELINE_LANES_MAX} lanes.`);
  for (const l of s.lanes) laneSpecSchema.parse(l);
  if (s.from) dateSpecSchema.parse(s.from);
  if (s.to) dateSpecSchema.parse(s.to);
}

/** A free readable address for a title in a wiki (`kumikos-reign`, `kumikos-reign-2`), other than this timeline's. */
export function freeTimelineSlug(
  store: WikiStore,
  wikiId: number,
  title: string,
  self: number | null,
): string {
  const base = slugify(title) === 'entity' ? 'timeline' : slugify(title);
  const taken = store.db.prepare<[number, string, number], { n: number }>(
    'SELECT 1 AS n FROM timelines WHERE wiki_id = ? AND slug = ? AND id != ?',
  );
  for (let i = 1; ; i++) {
    const s = i === 1 ? base : `${base}-${i}`;
    if (!taken.get(wikiId, s, self ?? -1)) return s;
  }
}

/**
 * Writes a saved timeline's state as a change of revision `rev` (a new one when `id` is null), keeping its state before
 * and after. Returns its id.
 */
export function writeTimeline(
  store: WikiStore,
  wikiId: number,
  rev: number,
  id: number | null,
  s: TimelineState,
  uid?: string,
): number {
  if (!s.deleted) checkState(s);
  const now = store.now();
  const db = store.db;
  let before: TimelineState | null = null;
  const st = { ...s, title: s.title.trim() };
  if (id === null) {
    id = Number(
      db
        .prepare(
          `INSERT INTO timelines (uid, wiki_id, slug, title, description, lanes, range_from, range_to, version, deleted,
             created_rev, updated_rev, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        )
        .run(
          uid ?? store.uid('tl'),
          wikiId,
          st.slug,
          st.title,
          st.description,
          JSON.stringify(st.lanes),
          st.from ? JSON.stringify(st.from) : null,
          st.to ? JSON.stringify(st.to) : null,
          st.deleted ? 1 : 0,
          rev,
          rev,
          now,
          now,
        ).lastInsertRowid,
    );
  } else {
    const row = db.prepare<[number], TimelineRow>('SELECT * FROM timelines WHERE id = ?').get(id)!;
    before = timelineStateOf(row);
    // An earlier address keeps leading here.
    const former = new Set(JSON.parse(row.former_slugs) as string[]);
    if (row.slug !== st.slug) former.add(row.slug);
    former.delete(st.slug);
    db.prepare(
      `UPDATE timelines SET slug = ?, former_slugs = ?, title = ?, description = ?, lanes = ?, range_from = ?,
         range_to = ?, deleted = ?, version = version + 1, updated_rev = ?, updated_at = ? WHERE id = ?`,
    ).run(
      st.slug,
      JSON.stringify([...former]),
      st.title,
      st.description,
      JSON.stringify(st.lanes),
      st.from ? JSON.stringify(st.from) : null,
      st.to ? JSON.stringify(st.to) : null,
      st.deleted ? 1 : 0,
      rev,
      now,
      id,
    );
  }
  const seq =
    (db
      .prepare<[number], { n: number | null }>(
        'SELECT MAX(seq) AS n FROM timeline_changes WHERE revision_id = ?',
      )
      .get(rev)?.n ?? 0) + 1;
  db.prepare(
    'INSERT INTO timeline_changes (revision_id, seq, timeline_id, before, after) VALUES (?, ?, ?, ?, ?)',
  ).run(rev, seq, id, before ? JSON.stringify(before) : null, JSON.stringify(st));
  return id;
}

/**
 * Undoes what revision `target` did to saved timelines, as changes of revision `rev`: each goes back to its state
 * before, exactly. One changed again since is not overwritten: the revert is refused, naming the later revision.
 */
export function revertTimelines(store: WikiStore, rev: number, target: number): string[] {
  const db = store.db;
  const rows = db
    .prepare<[number], { timeline_id: number; before: string | null; after: string }>(
      'SELECT timeline_id, before, after FROM timeline_changes WHERE revision_id = ? ORDER BY seq DESC',
    )
    .all(target);
  const per = new Map<number, { before: TimelineState | null; after: TimelineState }>();
  for (const r of rows) {
    const cur = per.get(r.timeline_id);
    const before = r.before ? (JSON.parse(r.before) as TimelineState) : null;
    if (cur) cur.before = before;
    else per.set(r.timeline_id, { before, after: JSON.parse(r.after) as TimelineState });
  }
  const restored: string[] = [];
  for (const [id, c] of per) {
    const row = db.prepare<[number], TimelineRow>('SELECT * FROM timelines WHERE id = ?').get(id)!;
    if (canonical(timelineStateOf(row)) !== canonical(c.after)) {
      const later = db
        .prepare<[number, number], { uid: string }>(
          `SELECT DISTINCT r.uid FROM timeline_changes c JOIN revisions r ON r.id = c.revision_id
            WHERE c.timeline_id = ? AND c.revision_id > ? AND r.state IN ('applied', 'verified')
            ORDER BY r.id DESC LIMIT 5`,
        )
        .all(id, target)
        .map((r) => r.uid);
      throw new WikiError(
        'CONFLICT',
        `The saved timeline “${row.title}” has changed since${later.length ? ` (${later.join(', ')})` : ''}: revert ${later.length === 1 ? 'that' : 'those'} first, or together with this one.`,
        { timeline: row.uid, later },
      );
    }
    // Its address back too, unless another timeline has taken it since.
    const goal = c.before ?? { ...c.after, deleted: true };
    const slug = db
      .prepare<[number, string, number], { n: number }>(
        'SELECT 1 AS n FROM timelines WHERE wiki_id = ? AND slug = ? AND id != ?',
      )
      .get(row.wiki_id, goal.slug, id)
      ? freeTimelineSlug(store, row.wiki_id, goal.title, id)
      : goal.slug;
    writeTimeline(store, row.wiki_id, rev, id, { ...goal, slug });
    restored.push(row.uid);
  }
  return restored;
}

/** What a revision did to saved timelines, in words for Review. */
export function timelineChangeWords(store: WikiStore, revisionId: number): string[] {
  const rows = store.db
    .prepare<[number], { before: string | null; after: string }>(
      'SELECT before, after FROM timeline_changes WHERE revision_id = ? ORDER BY seq',
    )
    .all(revisionId);
  const out: string[] = [];
  for (const r of rows) {
    const a = JSON.parse(r.after) as TimelineState;
    const b = r.before ? (JSON.parse(r.before) as TimelineState) : null;
    const t = `the saved timeline “${a.title}”`;
    const lanes = (n: number) => `${n} ${n === 1 ? 'lane' : 'lanes'}`;
    if (!b) {
      out.push(`makes ${t}, ${lanes(a.lanes.length)}`);
      continue;
    }
    if (a.deleted && !b.deleted) {
      out.push(`deletes ${t}`);
      continue;
    }
    if (!a.deleted && b.deleted) {
      out.push(`brings back ${t}`);
      continue;
    }
    const parts: string[] = [];
    if (a.title !== b.title) parts.push(`renamed from “${b.title}”`);
    if (a.description !== b.description) parts.push('its description changed');
    if (canonical(a.lanes) !== canonical(b.lanes))
      parts.push(`its lanes changed (${lanes(b.lanes.length)} to ${lanes(a.lanes.length)})`);
    if (canonical(a.from) !== canonical(b.from) || canonical(a.to) !== canonical(b.to))
      parts.push('its range changed');
    out.push(`changes ${t}${parts.length ? `: ${parts.join(', ')}` : ''}`);
  }
  return out;
}
