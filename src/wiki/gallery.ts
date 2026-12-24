/**
 * W5a (ADR 0133; design topic 7): what the gallery reads. Images are entities (W2b, ADR 0108); what each depicts, its
 * authority, outfits and periods are facts. Here:
 *
 * - As of a date: an image whose period is dated applies only within those dates; an undated one (a form such as
 *   “vampiric”, or none) applies always.
 * - The main portrait: the owner's choice, a dated `main_portrait` fact on the depicted entity naming an approved
 *   reference; as of a date the choice holding then, if its image applies; else the first approved reference that
 *   applies (the entity's own before its lives').
 * - The images depicting an entity, with what the gallery groups them by; and the queues agents work through
 *   (unidentified: nothing depicted; unreviewed: no ruling on its authority), oldest first, paged.
 */
import type { Db } from '../db/open.js';
import type { WikiService } from './service.js';
import { periodsHeading, type PeriodFact, type PeriodHeading } from './period-heading.js';

/** The authority levels, in the order shown; the last two only when asked. */
export const AUTHORITY_ORDER = [
  'approved_reference',
  'alternative',
  'mood',
  'unreviewed',
  'retired',
] as const;
export type AuthorityLevel = (typeof AUTHORITY_ORDER)[number];

export const AUTHORITY_WORDS: Record<AuthorityLevel, string> = {
  approved_reference:
    'Approved reference: the owner’s canon for appearance. Describe from it, literally; pinned notes say what in it is canon.',
  alternative: 'Alternative: an approved variant (another look, angle or moment), not the main reference.',
  mood: 'Mood: atmosphere only; it establishes nothing about appearance.',
  unreviewed: 'Unreviewed: the owner has not ruled on it; it establishes nothing until they do.',
  retired: 'Retired: no longer canon; shown only because it was asked for.',
};

/** A moment or span, in the wiki's minutes (as the reader's as-of dates are). */
export interface Moment {
  readonly lo: number;
  readonly hi: number;
}

export function authorityRank(a: string | null): number {
  const i = AUTHORITY_ORDER.indexOf((a ?? 'unreviewed') as AuthorityLevel);
  return i < 0 ? AUTHORITY_ORDER.indexOf('unreviewed') : i;
}

export function authorityOf(a: string | null): AuthorityLevel {
  return AUTHORITY_ORDER[authorityRank(a)]!;
}

/** Whether an image applies as of `q`: no dated period, or a dated period that may hold then. */
export function imageApplies(db: Db, imageId: number, q: Moment | null): boolean {
  if (!q) return true;
  const dated = db
    .prepare<[number], { start_lo: number; end_hi: number }>(
      `SELECT start_lo, end_hi FROM facts WHERE subject_id = ? AND property = 'period' AND deleted = 0
          AND (start_date IS NOT NULL OR end_date IS NOT NULL)`,
    )
    .all(imageId);
  return !dated.length || dated.some((p) => p.start_lo < q.hi && p.end_hi > q.lo);
}

export interface PortraitAt {
  readonly id: number;
  readonly uid: string;
  readonly name: string;
  readonly sha: string;
  /** The owner chose it (a `main_portrait` fact), rather than the first approved reference. */
  readonly chosen: boolean;
}

/** The main portrait of `ids` (an entity, then its lives) as of `q` (null: regardless of date). */
export function portraitAt(svc: WikiService, ids: readonly number[], q: Moment | null): PortraitAt | null {
  if (!ids.length) return null;
  const marks = ids.map(() => '?').join(', ');
  const approved = (imageId: number) =>
    svc.db
      .prepare<[number], { v: string | null }>(
        "SELECT value_text AS v FROM facts WHERE subject_id = ? AND property = 'authority' AND deleted = 0 ORDER BY id DESC LIMIT 1",
      )
      .get(imageId)?.v === 'approved_reference';
  const file = (imageId: number) =>
    svc.db
      .prepare<[number], { uid: string; name: string; sha: string }>(
        `SELECT e.uid, e.display_name AS name, i.file_sha256 AS sha FROM entities e JOIN images i ON i.entity_id = e.id
          WHERE e.id = ? AND e.deleted = 0`,
      )
      .get(imageId);
  // The owner's choice holding then (the latest begun first; the entity's own before a life's).
  const chosen = svc.db
    .prepare<number[], { value_entity: number; start_lo: number; end_hi: number; own: number }>(
      `SELECT value_entity, start_lo, end_hi, subject_id = ? AS own FROM facts
        WHERE subject_id IN (${marks}) AND property = 'main_portrait' AND deleted = 0 AND value_entity IS NOT NULL
        ORDER BY own DESC, start_lo DESC, id DESC`,
    )
    .all(ids[0]!, ...ids);
  for (const c of chosen) {
    if (q && !(c.start_lo < q.hi && c.end_hi > q.lo)) continue;
    if (!approved(c.value_entity) || !imageApplies(svc.db, c.value_entity, q)) continue;
    const f = file(c.value_entity);
    if (f) return { id: c.value_entity, ...f, chosen: true };
  }
  // Else the first approved reference that applies.
  const refs = svc.db
    .prepare<number[], { id: number; own: number }>(
      `SELECT DISTINCT e.id, MAX(d.value_entity = ?) AS own
         FROM facts d JOIN images i ON i.entity_id = d.subject_id JOIN entities e ON e.id = i.entity_id
        WHERE d.property = 'depicts' AND d.deleted = 0 AND d.value_entity IN (${marks}) AND e.deleted = 0
        GROUP BY e.id ORDER BY own DESC, e.id`,
    )
    .all(ids[0]!, ...ids);
  for (const r of refs) {
    if (!approved(r.id) || !imageApplies(svc.db, r.id, q)) continue;
    const f = file(r.id);
    if (f) return { id: r.id, ...f, chosen: false };
  }
  return null;
}

/** An image as the gallery and wiki_image list it. */
export interface GalleryImage {
  readonly id: number;
  readonly uid: string;
  readonly name: string;
  readonly sha: string;
  readonly width: number;
  readonly height: number;
  readonly authority: AuthorityLevel;
  /** It depicts the entity asked about itself (not only one of its lives). */
  readonly own: boolean;
  /** The life it depicts, when it depicts one of the entity's lives and not the entity itself. */
  readonly life: { uid: string; name: string } | null;
  readonly outfits: readonly { uid: string; name: string }[];
  readonly periods: readonly { text: string; dated: boolean }[];
  /** UI-4: the smaller heading its periods give it under its outfit (src/wiki/period-heading.ts); null: none. */
  readonly period: PeriodHeading | null;
  /** It applies as of the date asked (always, when none was). */
  readonly applies: boolean;
  readonly createdAt: number;
  /** FB-148: its credits (src/wiki/images/credits.ts). */
  readonly artists: readonly string[];
  readonly source: string | null;
  readonly creditNote: string | null;
}

interface Row {
  id: number;
  uid: string;
  name: string;
  sha: string;
  width: number;
  height: number;
  authority: string | null;
  created_at: number;
}

const ROW_SQL = `SELECT e.id, e.uid, e.display_name AS name, i.file_sha256 AS sha, f.width, f.height,
        (SELECT a.value_text FROM facts a WHERE a.subject_id = e.id AND a.property = 'authority' AND a.deleted = 0
          ORDER BY a.id DESC LIMIT 1) AS authority,
        COALESCE((SELECT r.applied_at FROM revisions r WHERE r.id = e.created_rev), 0) AS created_at
   FROM entities e JOIN images i ON i.entity_id = e.id JOIN image_files f ON f.sha256 = i.file_sha256`;

function enrich(svc: WikiService, r: Row, ids: readonly number[], q: Moment | null): GalleryImage {
  const depicted = svc.db
    .prepare<[number], { value_entity: number }>(
      "SELECT value_entity FROM facts WHERE subject_id = ? AND property = 'depicts' AND deleted = 0 AND value_entity IS NOT NULL",
    )
    .all(r.id)
    .map((x) => x.value_entity);
  const own = ids.length > 0 && depicted.includes(ids[0]!);
  const lifeId = own ? undefined : depicted.find((d) => ids.slice(1).includes(d));
  const life = lifeId !== undefined ? svc.store.entity(lifeId) : null;
  const outfits = svc.db
    .prepare<[number], { uid: string; name: string }>(
      `SELECT DISTINCT o.uid, o.display_name AS name FROM facts f JOIN entities o ON o.id = f.value_entity AND o.deleted = 0
        WHERE f.subject_id = ? AND f.property = 'outfit' AND f.deleted = 0 ORDER BY o.display_name`,
    )
    .all(r.id);
  const periodFacts = svc.db
    .prepare<[number], PeriodFact & { dated: number }>(
      `SELECT value_text, start_date, end_date, start_lo, (start_date IS NOT NULL OR end_date IS NOT NULL) AS dated
        FROM facts WHERE subject_id = ? AND property = 'period' AND deleted = 0 ORDER BY start_lo, id`,
    )
    .all(r.id);
  const period = periodFacts.length
    ? periodsHeading(svc.store, svc.store.entity(r.id).wiki_id, periodFacts)
    : null;
  const periods = periodFacts
    .filter((p) => p.value_text !== null)
    .map((p) => ({ text: p.value_text!, dated: p.dated === 1 }));
  // FB-148: its credits, in one query.
  const credits = svc.db
    .prepare<[number], { property: string; value_text: string | null }>(
      `SELECT property, value_text FROM facts WHERE subject_id = ? AND deleted = 0
        AND property IN ('artist', 'source', 'credit_note') AND value_text IS NOT NULL ORDER BY id`,
    )
    .all(r.id);
  const credit = (p: string) => credits.find((c) => c.property === p)?.value_text ?? null;
  return {
    id: r.id,
    uid: r.uid,
    name: r.name,
    sha: r.sha,
    width: r.width,
    height: r.height,
    authority: authorityOf(r.authority),
    own,
    life: life ? { uid: life.uid, name: life.display_name } : null,
    outfits,
    periods,
    period,
    applies: imageApplies(svc.db, r.id, q),
    createdAt: r.created_at,
    artists: credits.filter((c) => c.property === 'artist').map((c) => c.value_text!),
    source: credit('source'),
    creditNote: credit('credit_note'),
  };
}

/**
 * The images depicting `ids` (an entity, then its lives), by authority, then the entity's own before its lives', then
 * oldest first. Couple art is listed for each entity it depicts (the same image, never a copy).
 */
export function imagesDepicting(
  svc: WikiService,
  wikiId: number,
  ids: readonly number[],
  q: Moment | null,
): GalleryImage[] {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(', ');
  const rows = svc.db
    .prepare<number[], Row>(
      `${ROW_SQL}
        WHERE e.deleted = 0 AND e.wiki_id = ? AND e.id IN (
          SELECT d.subject_id FROM facts d WHERE d.property = 'depicts' AND d.deleted = 0 AND d.value_entity IN (${marks}))`,
    )
    .all(wikiId, ...ids);
  return rows
    .map((r) => enrich(svc, r, ids, q))
    .sort(
      (a, b) =>
        authorityRank(a.authority) - authorityRank(b.authority) ||
        Number(b.own) - Number(a.own) ||
        a.id - b.id,
    );
}

/** One image, as the gallery lists it. */
export function galleryImage(svc: WikiService, imageId: number, q: Moment | null): GalleryImage | null {
  const r = svc.db.prepare<[number], Row>(`${ROW_SQL} WHERE e.id = ? AND e.deleted = 0`).get(imageId);
  return r ? enrich(svc, r, [], q) : null;
}

/** The entity and its lives, as the gallery reads them. */
export function selfAndLives(db: Db, entityId: number): number[] {
  return [
    entityId,
    ...db
      .prepare<[number], { id: number }>(
        'SELECT id FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal, id',
      )
      .all(entityId)
      .map((r) => r.id),
  ];
}

export type QueueKind = 'unidentified' | 'unreviewed';

/**
 * A queue agents work through, oldest first: `unidentified` (images depicting nothing) or `unreviewed` (no ruling on
 * their authority). Narrowed to one batch on request (its uid); paged by the last image id of the page before.
 */
export function imageQueue(
  svc: WikiService,
  wikiId: number,
  kind: QueueKind,
  o: { batch?: string; after?: number; limit: number; q?: Moment | null },
): { total: number; images: GalleryImage[]; next: number | null; batch?: { uid: string; name: string } } {
  let batchId: number | null = null;
  let batch: { uid: string; name: string } | undefined;
  if (o.batch) {
    const b = svc.db
      .prepare<[string, number], { id: number; uid: string; name: string }>(
        'SELECT id, uid, name FROM image_batches WHERE uid = ? AND wiki_id = ?',
      )
      .get(o.batch, wikiId);
    if (!b) throw new Error(`NO_BATCH:${o.batch}`);
    batchId = b.id;
    batch = { uid: b.uid, name: b.name };
  }
  const where =
    kind === 'unidentified'
      ? "NOT EXISTS (SELECT 1 FROM facts d WHERE d.subject_id = e.id AND d.property = 'depicts' AND d.deleted = 0)"
      : `COALESCE((SELECT a.value_text FROM facts a WHERE a.subject_id = e.id AND a.property = 'authority' AND a.deleted = 0
            ORDER BY a.id DESC LIMIT 1), 'unreviewed') = 'unreviewed'`;
  const inBatch =
    batchId !== null ? 'AND e.id IN (SELECT image_id FROM image_batch_items WHERE batch_id = ?)' : '';
  const params = (extra: number[]) => [wikiId, ...(batchId !== null ? [batchId] : []), ...extra];
  const total = svc.db
    .prepare<number[], { n: number }>(
      `SELECT COUNT(*) AS n FROM entities e JOIN images i ON i.entity_id = e.id
        WHERE e.deleted = 0 AND e.wiki_id = ? ${inBatch} AND ${where}`,
    )
    .get(...params([]))!.n;
  const rows = svc.db
    .prepare<number[], Row>(
      `${ROW_SQL} WHERE e.deleted = 0 AND e.wiki_id = ? ${inBatch} AND ${where} AND e.id > ? ORDER BY e.id LIMIT ?`,
    )
    .all(...params([o.after ?? 0, o.limit + 1]));
  const page = rows.slice(0, o.limit).map((r) => enrich(svc, r, [], o.q ?? null));
  return {
    total,
    images: page,
    next: rows.length > o.limit ? page[page.length - 1]!.id : null,
    ...(batch ? { batch } : {}),
  };
}
