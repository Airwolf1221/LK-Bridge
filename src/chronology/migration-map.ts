/**
 * v3 F14 (ADR 0084, Part A, D1): the chronology's MIGRATION MAP. A stored, permanent table: one entry per chronology row,
 * giving the row's date and KCY before a calendar migration and now.
 *
 * - **Built from snapshots only**, never a LegendKeeper request: "before" is a full snapshot the owner picks (the last
 *   one before the migration), "now" the newest complete full snapshot with the change snapshots after it laid over (the
 *   audits' own rule), both read through the snapshot page index (`snapshot_pieces`: each document piece's hash, by
 *   page) and the store.
 * - **Rows are joined by row id across documents**, never by document id (the Fourth Age's copy, `jhk6xcal` →
 *   `pwezhnyw`, kept its row ids).
 * - **Old dates are read structurally** (`readDateShape`): the current engine cannot read a date its compressed eras no
 *   longer hold. The current engine reads every NEW date and gives every new KCY (`kcyTargetOf`, the chronology check's
 *   own decision).
 * - One ACTIVE map per project; a rebuild replaces it (the previous map is kept, with its id on the new one), a discard
 *   ends it. Once built, the snapshot's expiry no longer matters.
 */
import { createHash } from 'node:crypto';
import type { Db } from '../db/open.js';
import {
  compareShapeEnds,
  precisionsOf,
  readDateShape,
  readQualifiedKcy,
  shapeKey,
  type Calendar,
  type DateShape,
  type KcyValue,
  type ShapeEnd,
  type ShapePrecision,
} from '../calendar/index.js';
import { readCell, type DateReading } from '../consistency/dates.js';
import type { ChronologyConfig } from './settings.js';
import { kcyTargetOf, readAgeTable } from './table.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A row of the map. A side that is null: the row is not on that side (deleted or replaced; added). */
export interface MapRow {
  readonly rowId: string;
  readonly age: string;
  readonly oldDocumentId: string | null;
  readonly newDocumentId: string | null;
  readonly oldDateText: string | null;
  /** The old Date cell read structurally (null: unreadable, or no old row). */
  readonly oldShape: StoredShape | null;
  readonly oldKcyText: string | null;
  readonly oldKcy: KcyValue | null;
  readonly newDateText: string | null;
  readonly newShape: StoredShape | null;
  /** The current engine's reading of the new Date cell (null: unreadable, or no new row). */
  readonly newReading: Pick<DateReading, 'start' | 'end' | 'precision' | 'shape' | 'approximate'> | null;
  readonly newKcyText: string | null;
  /** The engine's KCY for the new date (the value the chronology check holds the cell to). */
  readonly newKcy: KcyValue | null;
  readonly oldDescription: string | null;
  readonly newDescription: string | null;
  readonly descriptionChanged: boolean;
}

/** A date's structure as the map keeps it (its ends and precision; the tokens are not kept). */
export interface StoredShape {
  readonly text: string;
  readonly precision: ShapePrecision;
  readonly start: ShapeEnd;
  readonly end: ShapeEnd | null;
}

export interface MapCounts {
  readonly mapped: number;
  readonly dateChanged: number;
  readonly kcyOnly: number;
  readonly onlyBefore: number;
  readonly onlyNow: number;
  readonly descriptionChanged: number;
  /** Rows whose old Date cell the structural reader could not read (their date cannot be compared). */
  readonly oldUnreadable: number;
}

export interface StoredMap {
  readonly id: string;
  readonly projectId: string;
  readonly state: 'active' | 'replaced' | 'discarded';
  readonly before: { readonly snapshotId: string; readonly takenAt: number };
  readonly now: { readonly snapshotId: string; readonly takenAt: number; readonly baseSnapshotId: string };
  readonly previousMapId: string | null;
  readonly counts: MapCounts;
  readonly notes: readonly string[];
  readonly builtBy: string;
  readonly builtAt: number;
  readonly endedAt: number | null;
}

/** A row's end, for a look-up: which row, and which end of its date (a range's start and end each count). */
export interface KeyHit {
  readonly row: MapRow;
  readonly end: 'start' | 'end';
}

/** The derived look-ups (computed on load, cached by the map's id). */
export interface MapLookups {
  /** The rows whose OLD date has a key, at each precision (a year key collects every row in that year). */
  readonly byOldKey: ReadonlyMap<string, readonly KeyHit[]>;
  /** The same for NEW dates. */
  readonly byNewKey: ReadonlyMap<string, readonly KeyHit[]>;
  /** The rows whose OLD KCY value is a number (a range's start and end each count). */
  readonly byOldKcy: ReadonlyMap<number, readonly KeyHit[]>;
  /** Every row with a readable old date, in old calendar order (for bounding rows). */
  readonly oldOrder: readonly KeyHit[];
  /** v3 F14.2: every row with a readable NEW date (a current row), in the map's order (for a span holding one). */
  readonly newRows: readonly KeyHit[];
}

export const shapeOf = (s: DateShape | null): StoredShape | null =>
  s ? { text: s.text, precision: s.precision, start: s.start, end: s.end } : null;

/** A cell's date structure: the first date-shaped text in it, read structurally. */
export function cellShape(cal: Calendar, text: string): StoredShape | null {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t === '') return null;
  const starts = [0, ...[...t.matchAll(/\s+/gu)].map((m) => m.index + m[0].length)];
  for (const i of starts) {
    const s = readDateShape(cal.parser, t.slice(i));
    if (s) return shapeOf(s);
  }
  return null;
}

/** Whether two structures are the same date (each end at the precision written). */
export function sameShape(a: StoredShape | null, b: StoredShape | null): boolean {
  if (!a || !b) return false;
  if (a.precision !== b.precision) return false;
  if (shapeKey(a.start, a.precision) !== shapeKey(b.start, b.precision)) return false;
  if ((a.end === null) !== (b.end === null)) return false;
  return a.end === null || shapeKey(a.end, a.precision) === shapeKey(b.end!, b.precision);
}

/** A row's date changed: by structure where both sides read, else by its text (spaces and case aside). */
export function dateChanged(r: MapRow): boolean {
  if (r.oldDateText === null || r.newDateText === null) return false;
  if (r.oldShape && r.newShape) return !sameShape(r.oldShape, r.newShape);
  const t = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  return t(r.oldDateText) !== t(r.newDateText);
}

const kcyEqual = (a: KcyValue | null, b: KcyValue | null) =>
  a !== null && b !== null && a.start === b.start && (a.end ?? a.start) === (b.end ?? b.start);

export function countsOf(rows: readonly MapRow[]): MapCounts {
  let mapped = 0;
  let date = 0;
  let kcyOnly = 0;
  let onlyBefore = 0;
  let onlyNow = 0;
  let desc = 0;
  let oldUnreadable = 0;
  for (const r of rows) {
    const before = r.oldDateText !== null;
    const now = r.newDateText !== null;
    if (before && !now) onlyBefore++;
    if (now && !before) onlyNow++;
    if (before && !r.oldShape) oldUnreadable++;
    if (!before || !now) continue;
    mapped++;
    if (r.descriptionChanged) desc++;
    if (dateChanged(r)) date++;
    else if (!kcyEqual(r.oldKcy, r.newKcy) && (r.oldKcy !== null || r.newKcy !== null)) kcyOnly++;
  }
  return {
    mapped,
    dateChanged: date,
    kcyOnly,
    onlyBefore,
    onlyNow,
    descriptionChanged: desc,
    oldUnreadable,
  };
}

// ============================================================================================ reading the two sides

/** An age table document as a snapshot holds it: its age, id and blocks. */
export interface TableDocument {
  readonly age: string;
  readonly documentId: string;
  readonly blocks: readonly unknown[];
}

interface SideRow {
  readonly rowId: string;
  readonly age: string;
  readonly documentId: string;
  readonly dateText: string;
  readonly kcyText: string;
  readonly description: string;
  readonly shape: StoredShape | null;
  readonly reading: MapRow['newReading'];
  readonly kcy: KcyValue | null;
}

function sideRows(
  cal: Calendar,
  config: ChronologyConfig,
  docs: readonly TableDocument[],
  now: boolean,
): SideRow[] {
  const out: SideRow[] = [];
  for (const d of docs) {
    const t = readAgeTable(d.blocks, cal.parser, config.style.date, config.columns);
    if (!t) continue;
    for (const r of t.rows) {
      if (!r.id) continue;
      let reading: SideRow['reading'] = null;
      let kcy: KcyValue | null;
      if (now) {
        const c = readCell(cal, r.dateText, config.style.date);
        if (c.ok) {
          const x = c.reading;
          reading = {
            start: x.start,
            end: x.end,
            precision: x.precision,
            shape: x.shape,
            approximate: x.approximate,
          };
        }
        const k = kcyTargetOf(r);
        kcy = k.ok ? k.value : null;
      } else {
        const q = readQualifiedKcy(r.kcyText);
        kcy = q.kind === 'value' ? { start: q.start, end: q.end } : null;
      }
      out.push({
        rowId: r.id,
        age: d.age,
        documentId: d.documentId,
        dateText: r.dateText,
        kcyText: r.kcyText,
        description: r.description,
        shape: cellShape(cal, r.dateText),
        reading,
        kcy,
      });
    }
  }
  return out;
}

const tidy = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();

/** The map's rows: the two sides joined by row id (never by document id). */
export function joinRows(
  cal: Calendar,
  config: ChronologyConfig,
  before: readonly TableDocument[],
  now: readonly TableDocument[],
): MapRow[] {
  const b = new Map(sideRows(cal, config, before, false).map((r) => [r.rowId, r]));
  const n = new Map(sideRows(cal, config, now, true).map((r) => [r.rowId, r]));
  const ids = [...new Set([...b.keys(), ...n.keys()])];
  return ids.map((id): MapRow => {
    const o = b.get(id) ?? null;
    const w = n.get(id) ?? null;
    return {
      rowId: id,
      age: w?.age ?? o!.age,
      oldDocumentId: o?.documentId ?? null,
      newDocumentId: w?.documentId ?? null,
      oldDateText: o?.dateText ?? null,
      oldShape: o?.shape ?? null,
      oldKcyText: o?.kcyText ?? null,
      oldKcy: o?.kcy ?? null,
      newDateText: w?.dateText ?? null,
      newShape: w?.shape ?? null,
      newReading: w?.reading ?? null,
      newKcyText: w?.kcyText ?? null,
      newKcy: w?.kcy ?? null,
      oldDescription: o?.description ?? null,
      newDescription: w?.description ?? null,
      descriptionChanged: o !== null && w !== null && tidy(o.description) !== tidy(w.description),
    };
  });
}

// ============================================================================================ look-ups

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
};

/** The look-ups of a map's rows (D1's derived tables). */
export function lookupsOf(rows: readonly MapRow[]): MapLookups {
  const byOldKey = new Map<string, KeyHit[]>();
  const byNewKey = new Map<string, KeyHit[]>();
  const byOldKcy = new Map<number, KeyHit[]>();
  const order: KeyHit[] = [];
  const newRows: KeyHit[] = [];
  const index = (m: Map<string, KeyHit[]>, row: MapRow, s: StoredShape) => {
    for (const [end, e] of [
      ['start', s.start],
      ['end', s.end],
    ] as const) {
      if (!e) continue;
      const seen = new Set<string>();
      for (const p of precisionsOf(e)) {
        const k = shapeKey(e, p);
        if (seen.has(k)) continue;
        seen.add(k);
        // A row is listed once under a key, even when both ends of its range fall in it (its start's end then).
        if (!(m.get(k) ?? []).some((h) => h.row === row)) push(m, k, { row, end });
      }
    }
  };
  for (const r of rows) {
    if (r.oldDateText !== null && r.oldShape) {
      index(byOldKey, r, r.oldShape);
      order.push({ row: r, end: 'start' });
    }
    if (r.newDateText !== null && r.newShape) {
      index(byNewKey, r, r.newShape);
      newRows.push({ row: r, end: 'start' });
    }
    if (r.oldKcy) {
      push(byOldKcy, r.oldKcy.start, { row: r, end: 'start' });
      if (r.oldKcy.end !== null && r.oldKcy.end !== r.oldKcy.start)
        push(byOldKcy, r.oldKcy.end, { row: r, end: 'end' });
    }
  }
  order.sort((a, b) => compareShapeEnds(a.row.oldShape!.start, b.row.oldShape!.start));
  return { byOldKey, byNewKey, byOldKcy, oldOrder: order, newRows };
}

// ============================================================================================ the store

export class MigrationMaps {
  private readonly cache = new Map<string, { rows: MapRow[]; lookups: MapLookups }>();

  constructor(
    private readonly db: Db,
    private readonly now: () => number,
  ) {}

  /** The newest applied bridge write to one of these documents (the write journal), or null. */
  lastWrite(projectId: string, documentIds: readonly string[]): number | null {
    if (documentIds.length === 0) return null;
    const r = this.db
      .prepare(
        `SELECT MAX(at) AS at FROM write_journal WHERE project_id = ? AND outcome = 'applied'
           AND document_id IN (${documentIds.map(() => '?').join(', ')})`,
      )
      .get(projectId, ...documentIds) as { at: number | null } | undefined;
    return r?.at ?? null;
  }

  active(projectId: string): StoredMap | null {
    const r = this.db
      .prepare(
        `SELECT * FROM chronology_migration_maps WHERE project_id = ? AND state = 'active' ORDER BY built_at DESC LIMIT 1`,
      )
      .get(projectId) as Obj | undefined;
    return r ? mapOf(r) : null;
  }

  get(projectId: string, id: string): StoredMap | null {
    const r = this.db
      .prepare('SELECT * FROM chronology_migration_maps WHERE project_id = ? AND id = ?')
      .get(projectId, id) as Obj | undefined;
    return r ? mapOf(r) : null;
  }

  list(projectId: string, limit = 20): StoredMap[] {
    return (
      this.db
        .prepare(
          'SELECT * FROM chronology_migration_maps WHERE project_id = ? ORDER BY built_at DESC LIMIT ?',
        )
        .all(projectId, limit) as Obj[]
    ).map(mapOf);
  }

  rows(mapId: string): MapRow[] {
    return this.loaded(mapId).rows;
  }

  lookups(mapId: string): MapLookups {
    return this.loaded(mapId).lookups;
  }

  private loaded(mapId: string): { rows: MapRow[]; lookups: MapLookups } {
    let c = this.cache.get(mapId);
    if (!c) {
      const rows = (
        this.db
          .prepare('SELECT * FROM chronology_migration_rows WHERE map_id = ? ORDER BY row_id')
          .all(mapId) as Obj[]
      ).map(rowOf);
      c = { rows, lookups: lookupsOf(rows) };
      if (this.cache.size > 8) this.cache.clear();
      this.cache.set(mapId, c);
    }
    return c;
  }

  /** Stores a built map as the project's active one (the previous active map is kept, replaced). One transaction. */
  save(
    projectId: string,
    o: {
      readonly before: StoredMap['before'];
      readonly now: StoredMap['now'];
      readonly rows: readonly MapRow[];
      readonly notes: readonly string[];
      readonly actor: string;
    },
  ): StoredMap {
    const t = this.now();
    const prev = this.active(projectId);
    const id = `cmm_${createHash('sha1')
      .update(`${projectId}|${o.before.snapshotId}|${o.now.snapshotId}|${t}`)
      .digest('hex')
      .slice(0, 16)}`;
    const counts = countsOf(o.rows);
    const j = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));
    this.db.transaction(() => {
      if (prev)
        this.db
          .prepare(`UPDATE chronology_migration_maps SET state = 'replaced', ended_at = ? WHERE id = ?`)
          .run(t, prev.id);
      this.db
        .prepare(
          `INSERT INTO chronology_migration_maps (id, project_id, state, before_snapshot_id, before_taken_at, now_snapshot_id,
             now_taken_at, now_base_snapshot_id, previous_map_id, counts, notes, built_by, built_at)
           VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          projectId,
          o.before.snapshotId,
          o.before.takenAt,
          o.now.snapshotId,
          o.now.takenAt,
          o.now.baseSnapshotId,
          prev?.id ?? null,
          JSON.stringify(counts),
          JSON.stringify(o.notes),
          o.actor,
          t,
        );
      const ins = this.db.prepare(
        `INSERT INTO chronology_migration_rows (map_id, row_id, age, old_document_id, new_document_id, old_date_text,
           old_shape, old_kcy_text, old_kcy, new_date_text, new_shape, new_reading, new_kcy_text, new_kcy, old_description,
           new_description, description_changed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of o.rows)
        ins.run(
          id,
          r.rowId,
          r.age,
          r.oldDocumentId,
          r.newDocumentId,
          r.oldDateText,
          j(r.oldShape),
          r.oldKcyText,
          j(r.oldKcy),
          r.newDateText,
          j(r.newShape),
          j(r.newReading),
          r.newKcyText,
          j(r.newKcy),
          r.oldDescription,
          r.newDescription,
          r.descriptionChanged ? 1 : 0,
        );
    })();
    return this.get(projectId, id)!;
  }

  /** Ends the project's active map (it is kept, discarded). False when there is none. */
  discard(projectId: string, id: string): boolean {
    const r = this.db
      .prepare(
        `UPDATE chronology_migration_maps SET state = 'discarded', ended_at = ? WHERE project_id = ? AND id = ? AND state = 'active'`,
      )
      .run(this.now(), projectId, id);
    this.cache.delete(id);
    return r.changes > 0;
  }
}

const parse = <T>(v: unknown): T | null => (typeof v === 'string' && v !== '' ? (JSON.parse(v) as T) : null);

function mapOf(r: Obj): StoredMap {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    state: r.state as StoredMap['state'],
    before: { snapshotId: String(r.before_snapshot_id), takenAt: Number(r.before_taken_at) },
    now: {
      snapshotId: String(r.now_snapshot_id),
      takenAt: Number(r.now_taken_at),
      baseSnapshotId: String(r.now_base_snapshot_id),
    },
    previousMapId: (r.previous_map_id as string | null) ?? null,
    counts: parse<MapCounts>(r.counts)!,
    notes: parse<string[]>(r.notes) ?? [],
    builtBy: String(r.built_by),
    builtAt: Number(r.built_at),
    endedAt: (r.ended_at as number | null) ?? null,
  };
}

function rowOf(r: Obj): MapRow {
  return {
    rowId: String(r.row_id),
    age: String(r.age),
    oldDocumentId: (r.old_document_id as string | null) ?? null,
    newDocumentId: (r.new_document_id as string | null) ?? null,
    oldDateText: (r.old_date_text as string | null) ?? null,
    oldShape: parse<StoredShape>(r.old_shape),
    oldKcyText: (r.old_kcy_text as string | null) ?? null,
    oldKcy: parse<KcyValue>(r.old_kcy),
    newDateText: (r.new_date_text as string | null) ?? null,
    newShape: parse<StoredShape>(r.new_shape),
    newReading: parse<MapRow['newReading'] & object>(r.new_reading),
    newKcyText: (r.new_kcy_text as string | null) ?? null,
    newKcy: parse<KcyValue>(r.new_kcy),
    oldDescription: (r.old_description as string | null) ?? null,
    newDescription: (r.new_description as string | null) ?? null,
    descriptionChanged: Number(r.description_changed) === 1,
  };
}

/** Blocks of a document piece (`{ blocks }`), or null. */
export const blocksOfPiece = (piece: unknown): unknown[] | null =>
  isObj(piece) && Array.isArray(piece.blocks) ? (piece.blocks as unknown[]) : null;
