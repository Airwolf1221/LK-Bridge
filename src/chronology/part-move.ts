/**
 * v3 F15 (ADR 0090): "Propose a fix" for a `row_in_wrong_part`: a row of a split age that sits in a part whose years do
 * not hold its start year is moved to the part that does. The row's block is copied whole (its id, cells, marks and
 * mentions kept) into its part at its calendar place, then deleted where it was; its timeline event's link is pointed
 * at the part now holding it; each part's Main count is set to its rows after the move. The job is the ordinary chronology job
 * (src/chronology/plan.ts): every document locked, `bridge.expect` inside the lock (the row still exactly the block read
 * here), If-Match on every write, `bridge.verify`, the record (resume, never replay).
 */
import { createHash } from 'node:crypto';
import type { Calendar } from '../calendar/index.js';
import { withoutVersions } from '../pages/blockwise.js';
import { matchRowsAndEvents, readEvents, tableUri, uriPointsAt, type CheckReader } from './check.js';
import {
  partForRow,
  partMainLabel,
  partOfDocument,
  partView,
  readAgeParts,
  rowDocument,
  tableDocumentIds,
} from './parts.js';
import { labelEdits, namesOf, readPageDocuments, type LabelEdit } from './main-links.js';
import { rowKey, type WriteContext } from './plan.js';
import type { AgeConfig, ChronologyConfig } from './settings.js';
import {
  currentTableOnly,
  type ChronologyLink,
  type ChronologyTarget,
  type TableOnlyMark,
  type TargetWrite,
} from './store.js';
import { readMainTable, sortKey } from './table.js';

type Obj = Record<string, unknown>;

export const PART_FIX_TOOL = 'chronology_part_fix' as const;

export interface PartMoveRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly details: Obj;
}

export interface PartMovePlan {
  readonly ok: true;
  readonly tool: typeof PART_FIX_TOOL;
  readonly action: 'nothing' | 'move';
  /** The age as the part the row moves to. */
  readonly age: AgeConfig;
  readonly writes: readonly TargetWrite[];
  readonly target: ChronologyTarget;
  readonly ctx: WriteContext;
  readonly requestKey: string;
  readonly summary: string;
  readonly head: Obj;
  readonly markdown: { readonly before: string; readonly after: string };
}

export type PartMoveResult = PartMovePlan | PartMoveRefusal;

const refuse = (code: string, message: string, details: Obj = {}): PartMoveRefusal => ({
  ok: false,
  code,
  message,
  details,
});

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);

/** Plans moving one row of a split age to its part. Throws what `read` throws. */
export async function planPartMove(o: {
  readonly config: ChronologyConfig;
  readonly calendar: Calendar;
  readonly read: CheckReader;
  readonly age: AgeConfig;
  readonly rowId: string;
  readonly links: readonly ChronologyLink[];
  readonly tableOnly?: readonly TableOnlyMark[];
}): Promise<PartMoveResult> {
  const { config: c, calendar: cal, age } = o;
  const rid = c.resourceId!;
  const all = await readAgeParts({
    read: o.read,
    resourceId: rid,
    age,
    parser: cal.parser,
    style: c.style.date,
    columns: c.columns,
  });
  const bad = all.parts.find((p) => p.problem);
  if (bad) return refuse('CHRONOLOGY_CHANGED', `${bad.problem} Nothing was proposed.`);
  const same = all.rows.filter((r) => r.id === o.rowId);
  if (same.length === 0)
    return refuse('ROW_NOT_FOUND', `No table of ${age.name} has a row ${o.rowId}.`, { rowId: o.rowId });
  const row = same.find((r) => r.eventDate && partForRow(age, r)?.tableDocumentId !== rowDocument(age, r));
  if (!row)
    return {
      ok: true,
      tool: PART_FIX_TOOL,
      action: 'nothing',
      age,
      writes: [],
      target: { writes: [] },
      ctx: { tableIds: {}, mainTableId: '', rows: {}, counts: {}, lanes: {}, events: {} },
      requestKey: sha({ tool: PART_FIX_TOOL, age: age.name, row: o.rowId }),
      summary: `${age.name}: the row ${o.rowId} is already in its part`,
      head: { action: 'nothing', age: age.name, rowId: o.rowId },
      markdown: { before: '', after: '' },
    };
  if (same.length > 1)
    return refuse(
      'ROW_IN_TWO_PARTS',
      `The row ${o.rowId} is in two parts of ${age.name} (a split stopped part-way?): finish or resolve the split first. Nothing was proposed.`,
      { rowId: o.rowId },
    );
  const fromDoc = rowDocument(age, row);
  const fromPart = partOfDocument(age, fromDoc)!.part;
  const toPart = partForRow(age, row)!;
  const to = partView(age, toPart);
  const docs = new Set(tableDocumentIds(age));
  const marks = currentTableOnly(
    all.rows,
    (o.tableOnly ?? []).filter((m) => docs.has(m.tableDocumentId)),
  );
  if (marks.current.has(row.id!) || marks.lapsed.some((m) => m.rowId === row.id))
    return refuse(
      'ROW_TABLE_ONLY',
      `The row “${row.dateText}” is marked table-only: clear the mark, move the row, then mark it again. Nothing was proposed.`,
      { rowId: row.id },
    );
  const fromTable = all.parts.find((p) => p.part.tableDocumentId === fromDoc)!.table!;
  const toTable = all.parts.find((p) => p.part.tableDocumentId === toPart.tableDocumentId)!.table!;
  if (fromTable.table.id === null || toTable.table.id === null)
    return refuse('CHRONOLOGY_CHANGED', 'A part’s table has no block id; nothing was proposed.');

  const mainBlocks = (await o.read('getDocumentBlocks', {
    path: { resourceId: rid, documentId: c.mainDocumentId! },
  })) as { blocks?: unknown[] } | undefined;
  const main = readMainTable(mainBlocks?.blocks ?? [], c.columns);
  if (!main || main.table.id === null)
    return refuse(
      'CHRONOLOGY_CHANGED',
      'The Main document has no Main table (with a block id); nothing was proposed.',
    );
  const counts: WriteContext['counts'] = {};
  const before: Record<string, number> = {};
  // v3 F15.1: the two parts' Main rows get their links' labels (their documents' names) in the same job.
  const names = namesOf(await readPageDocuments(o.read, rid));
  const mainLabels: Record<string, readonly LabelEdit[]> = {};
  for (const p of [fromPart, toPart]) {
    const m = main.rows.find((r) => r.id === p.mainRowId);
    if (!m || m.count === null || !m.countCell?.paragraphId)
      return refuse(
        'MAIN_ROW_NOT_FOUND',
        `The Main table's row of ${partMainLabel(age.name, p)} is gone or its count is not a number; nothing was proposed.`,
        { mainRowId: p.mainRowId },
      );
    (counts as Record<string, { paragraphId: string; text: string; age: string }>)[p.mainRowId] = {
      paragraphId: m.countCell.paragraphId,
      text: m.countText,
      age: m.age,
    };
    before[p.mainRowId] = m.count;
    mainLabels[p.mainRowId] = labelEdits(main, new Set([p.mainRowId]), names, rid);
  }

  // The row's event: by the pairing the check makes (a link first).
  const events = (await readEvents(o.read, rid, age.timelineDocumentId)).filter(
    (e) => e.laneId === age.laneId,
  );
  const pairing = matchRowsAndEvents(
    all.rows,
    events,
    o.links.filter((l) => docs.has(l.tableDocumentId)),
    age,
    { tableOnly: marks.current, kcyOf: (m) => cal.engine.kcyOf(m) },
  );
  const event =
    pairing.pairs.find((p) => p.row === row)?.event ??
    pairing.mismatches.find((m) => m.row === row)?.event ??
    null;
  const uri = tableUri(rid, toPart.tableDocumentId);

  const block = withoutVersions([row.row.block])[0]!;
  const texts = { description: row.description, date: row.dateText, kcy: row.kcyText };
  const writes: TargetWrite[] = [
    {
      kind: 'row.insert',
      age: age.name,
      resourceId: rid,
      documentId: toPart.tableDocumentId,
      rowId: row.id!,
      texts,
      block,
    },
    {
      kind: 'row.delete',
      age: age.name,
      resourceId: rid,
      documentId: fromDoc,
      rowId: row.id!,
      texts,
    },
  ];
  if (event && !uriPointsAt(event.uri, rid, toPart.tableDocumentId))
    writes.push({
      kind: 'event.update',
      age: age.name,
      resourceId: rid,
      documentId: age.timelineDocumentId,
      eventId: event.id,
      fields: { uri },
    });
  // Each part's count set to its rows after the move: one more and one fewer when the counts were in step, unchanged
  // when the row was moved by hand (pasted in the app: no count followed it).
  for (const [p, rows] of [
    [toPart, toTable.rows.length + 1],
    [fromPart, fromTable.rows.length - 1],
  ] as const) {
    const delta = rows - before[p.mainRowId]!;
    if (delta !== 0)
      writes.push({
        kind: 'count',
        age: age.name,
        resourceId: rid,
        documentId: c.mainDocumentId!,
        rowId: p.mainRowId,
        delta,
      });
  }
  const link = o.links.find((l) => l.tableDocumentId === fromDoc && l.rowId === row.id);
  const target: ChronologyTarget = {
    writes,
    ...(event
      ? {
          link: {
            age: age.name,
            tableDocumentId: toPart.tableDocumentId,
            rowId: row.id!,
            timelineDocumentId: age.timelineDocumentId,
            eventId: event.id,
            ...(link?.nameTail !== undefined ? { nameTail: link.nameTail } : {}),
          },
        }
      : {}),
    ...(link || event ? { unlink: { tableDocumentId: fromDoc, rowId: row.id! } } : {}),
  };
  const d = row.eventDate!;
  const ctx: WriteContext = {
    tableIds: { [fromDoc]: fromTable.table.id, [toPart.tableDocumentId]: toTable.table.id },
    mainTableId: main.table.id,
    rows: {
      [rowKey(toPart.tableDocumentId, row.id!)]: {
        sortKey: sortKey(d),
        date: { start: d.start, end: d.end, detail: d.detail },
        description: row.description,
      },
    },
    counts,
    mainLabels,
    expectBefore: before,
    lanes: {},
    events: event ? { [event.id]: event.raw } : {},
    rowBlocks: { [rowKey(fromDoc, row.id!)]: block },
  };
  const line = `| ${row.description} | ${row.dateText} | ${row.kcyText} |`;
  const fromLabel = partMainLabel(age.name, fromPart);
  const toLabel = partMainLabel(age.name, toPart);
  return {
    ok: true,
    tool: PART_FIX_TOOL,
    action: 'move',
    age: to,
    writes,
    target,
    ctx,
    requestKey: sha({
      tool: PART_FIX_TOOL,
      age: age.name,
      row: row.id,
      from: fromDoc,
      to: toPart.tableDocumentId,
    }),
    summary: `${age.name}: “${row.dateText}” moved from ${fromLabel} to ${toLabel}`,
    head: {
      action: 'move',
      age: age.name,
      row: { id: row.id, date: row.dateText, description: row.description.slice(0, 200) },
      from: { tableDocumentId: fromDoc, part: fromPart.range },
      to: { tableDocumentId: toPart.tableDocumentId, part: toPart.range },
      event: event ? { id: event.id, name: event.name, uri: { before: event.uri, after: uri } } : null,
      note: 'The row is copied whole (its id, cells, marks and mentions kept) to the part its start year belongs to, then deleted where it was; its event’s link follows it, and each part’s Main count is set to its rows after the move (one more and one fewer when they were in step).',
    },
    markdown: {
      before: [`## ${fromLabel}`, line, '', `## ${toLabel}`].join('\n'),
      after: [`## ${fromLabel}`, '', `## ${toLabel}`, line].join('\n'),
    },
  };
}
