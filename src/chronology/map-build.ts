/**
 * v3 F14 (ADR 0084, Part A): building the migration map from the snapshots, and what the Chronology page's "Migration
 * map" panel lists. Reads the snapshot page index (`snapshot_pieces`) and the store only: no LegendKeeper request.
 *
 * - The candidates: every full snapshot holding the chronology page, newest first, each with when retention removes it
 *   (a full snapshot is kept `keepFullDays` days, and the latest of its ISO week `keepWeekly` weeks more), so the panel
 *   warns when the chosen one is the oldest still kept or within 7 days of expiry.
 * - "Before": the chosen snapshot's age table documents (by name: `<Age> - Table`).
 * - "Now": the newest complete full snapshot with every later change snapshot laid over (a change snapshot's piece of a
 *   document replaces the full snapshot's), the confirmed ages' table documents.
 */
import { ageOfTableDocument, allTableDocumentIds, partMainLabel, partsOf, readTableName } from './parts.js';
import type { PieceRow, SnapshotRow } from '../snapshots/db.js';
import { isoWeekKey } from '../snapshots/service.js';
import type { Calendar } from '../calendar/index.js';
import type { ChronologyConfig } from './settings.js';
import { blocksOfPiece, joinRows, type MapRow, type StoredMap, type TableDocument } from './migration-map.js';

const DAY = 86_400_000;
/** The panel warns when the chosen snapshot leaves retention within this long. */
export const EXPIRY_WARN_MS = 7 * DAY;

export interface MapSnapshotSource {
  readonly index: {
    snapshots(projectId: string, o: { kind?: 'full' | 'change'; limit?: number }): SnapshotRow[];
    pageHistory(projectId: string, pageId: string, o?: { piece?: string; limit?: number }): PieceRow[];
  };
  piece(sha256: string): Promise<unknown>;
  readonly retention: { readonly keepFullDays: number; readonly keepWeekly: number };
}

export interface MapCandidate {
  readonly snapshotId: string;
  readonly takenAt: number;
  readonly state: 'complete' | 'partial';
  /** When retention removes it (if no newer snapshot changes which one is its week's latest). */
  readonly expiresAt: number;
  readonly oldestKept: boolean;
  readonly expiresSoon: boolean;
  /** The age table documents it holds (by name). */
  readonly tables: readonly { readonly documentId: string; readonly name: string | null }[];
}

/**
 * An age table document: named `<Age> - Table` (or, v3 F15, `<Age> - Table (<range>)`), or one of the confirmed ages'
 * table documents of any part (by id).
 */
const isTable = (r: PieceRow, config: ChronologyConfig) =>
  r.piece === 'document' &&
  r.docType === 'page' &&
  ((typeof r.name === 'string' && readTableName(r.name, config.names.tableSuffix) !== null) ||
    ageOfTableDocument(config, r.ref) !== null);

/** The age a table document is of: the confirmed age holding its id, else its name less the suffix (and range). */
const ageOfDoc = (r: PieceRow, config: ChronologyConfig): string =>
  ageOfTableDocument(config, r.ref)?.age.name ??
  readTableName(r.name ?? r.ref, config.names.tableSuffix)?.age ??
  r.name ??
  r.ref;

/** The full snapshots holding the chronology page, newest first, with their expiry. */
export function mapCandidates(
  src: MapSnapshotSource,
  projectId: string,
  config: ChronologyConfig,
  now: number,
): MapCandidate[] {
  if (!config.resourceId) return [];
  const fulls = src.index.snapshots(projectId, { kind: 'full', limit: 1000 });
  const latestOfWeek = new Map<string, SnapshotRow>();
  for (const f of fulls) {
    if (f.state !== 'complete') continue;
    const k = isoWeekKey(f.takenAt);
    const cur = latestOfWeek.get(k);
    if (!cur || f.takenAt > cur.takenAt) latestOfWeek.set(k, f);
  }
  const rows = src.index.pageHistory(projectId, config.resourceId, { piece: 'document', limit: 20_000 });
  const bySnap = new Map<string, PieceRow[]>();
  for (const r of rows) {
    if (r.kind !== 'full') continue;
    const l = bySnap.get(r.snapshotId) ?? [];
    l.push(r);
    bySnap.set(r.snapshotId, l);
  }
  const held = fulls.filter((f) => (bySnap.get(f.id) ?? []).some((r) => isTable(r, config)));
  const oldest = held.length > 0 ? Math.min(...held.map((f) => f.takenAt)) : null;
  return held
    .sort((a, b) => b.takenAt - a.takenAt)
    .map((f) => {
      const weekly = latestOfWeek.get(isoWeekKey(f.takenAt))?.id === f.id;
      const expiresAt =
        f.takenAt + (src.retention.keepFullDays + (weekly ? src.retention.keepWeekly * 7 : 0)) * DAY;
      return {
        snapshotId: f.id,
        takenAt: f.takenAt,
        state: f.state,
        expiresAt,
        oldestKept: f.takenAt === oldest,
        expiresSoon: expiresAt - now <= EXPIRY_WARN_MS,
        tables: (bySnap.get(f.id) ?? [])
          .filter((r) => isTable(r, config))
          .map((r) => ({ documentId: r.ref, name: r.name })),
      };
    });
}

export class MapBuildError extends Error {
  override readonly name = 'MapBuildError';
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The newest pieces of the chronology page's documents: the newest complete full snapshot, then later changes. */
function nowPieces(
  src: MapSnapshotSource,
  projectId: string,
  resourceId: string,
): { base: SnapshotRow; newest: { id: string; takenAt: number }; docs: Map<string, PieceRow> } {
  const base = src.index
    .snapshots(projectId, { kind: 'full', limit: 100 })
    .filter((s) => s.state === 'complete')
    .sort((a, b) => b.takenAt - a.takenAt)[0];
  if (!base)
    throw new MapBuildError(
      'NO_SNAPSHOT',
      'There is no complete full snapshot yet, so the map has no “now” (the first nightly snapshot makes one).',
    );
  const rows = src.index
    .pageHistory(projectId, resourceId, { piece: 'document', limit: 20_000 })
    .filter((r) => r.takenAt > base.takenAt || r.snapshotId === base.id)
    .sort((a, b) => a.takenAt - b.takenAt);
  const docs = new Map<string, PieceRow>();
  let newest = { id: base.id, takenAt: base.takenAt };
  for (const r of rows) {
    if (r.takenAt >= newest.takenAt) newest = { id: r.snapshotId, takenAt: r.takenAt };
    if (r.piece === 'deleted') docs.clear();
    else if (r.piece === 'document-deleted') docs.delete(r.ref);
    else if (r.piece === 'document') docs.set(r.ref, r);
  }
  return { base, newest, docs };
}

export interface BuiltMap {
  readonly before: StoredMap['before'];
  readonly now: StoredMap['now'];
  readonly rows: MapRow[];
  readonly notes: string[];
}

/** Builds the map's rows from the chosen snapshot and the newest state. Snapshots only. */
export async function buildMigrationMap(
  src: MapSnapshotSource,
  o: {
    /** The newest applied bridge write to one of these documents (the write journal), or null. */
    readonly lastWrite: (documentIds: readonly string[]) => number | null;
    readonly projectId: string;
    readonly config: ChronologyConfig;
    readonly calendar: Calendar;
    readonly beforeSnapshotId: string;
  },
): Promise<BuiltMap> {
  const c = o.config;
  if (!c.resourceId || c.ages.length === 0)
    throw new MapBuildError(
      'CHRONOLOGY_NOT_CONFIGURED',
      'The chronology is not confirmed: confirm it first.',
    );
  const all = src.index.pageHistory(o.projectId, c.resourceId, { piece: 'document', limit: 20_000 });
  const chosen = src.index
    .snapshots(o.projectId, { kind: 'full', limit: 1000 })
    .find((s) => s.id === o.beforeSnapshotId);
  if (!chosen)
    throw new MapBuildError(
      'SNAPSHOT_NOT_FOUND',
      `No full snapshot ${o.beforeSnapshotId} is kept: pick one of those the panel lists.`,
    );
  const read = async (r: PieceRow, age: string): Promise<TableDocument | null> => {
    if (!r.sha256) return null;
    const blocks = blocksOfPiece(await src.piece(r.sha256));
    return blocks ? { age, documentId: r.ref, blocks } : null;
  };
  const notes: string[] = [];
  const before: TableDocument[] = [];
  for (const r of all.filter((x) => x.snapshotId === chosen.id && isTable(x, c))) {
    const d = await read(r, ageOfDoc(r, c));
    if (d) before.push(d);
    else notes.push(`The snapshot’s copy of “${r.name}” could not be read; its rows are not in “before”.`);
  }
  if (before.length === 0)
    throw new MapBuildError(
      'NO_TABLES',
      `The snapshot ${chosen.id} holds no readable age table of the chronology page.`,
    );
  const np = nowPieces(src, o.projectId, c.resourceId);
  const now: TableDocument[] = [];
  for (const a of c.ages) {
    // v3 F15 (ADR 0090): every part of the age.
    for (const p of partsOf(a)) {
      const r = np.docs.get(p.tableDocumentId);
      const d = r ? await read(r, a.name) : null;
      if (d) now.push(d);
      else
        notes.push(
          `The ${partMainLabel(a.name, p)} table (${p.tableDocumentId}) is not in the newest snapshots (gone, or not yet taken): its rows are not in “now”.`,
        );
    }
  }
  // "Now" must be fresher than the latest edit to any age table: a bridge write newer than the snapshot used.
  const tableIds = allTableDocumentIds(c);
  if (tableIds.length > 0) {
    const last = o.lastWrite(tableIds);
    if (last !== null && last > np.newest.takenAt)
      notes.push(
        `A bridge write to an age table (${new Date(last).toISOString()}) is newer than the newest snapshot (${new Date(np.newest.takenAt).toISOString()}): rebuild once its change snapshot is taken.`,
      );
  }
  notes.push(
    `Edits made in the LegendKeeper app after the newest full snapshot (${new Date(np.base.takenAt).toISOString()}) cannot be seen here: if the tables were edited there since, rebuild after the next nightly snapshot.`,
  );
  return {
    before: { snapshotId: chosen.id, takenAt: chosen.takenAt },
    now: { snapshotId: np.newest.id, takenAt: np.newest.takenAt, baseSnapshotId: np.base.id },
    rows: joinRows(o.calendar, c, before, now),
    notes,
  };
}
