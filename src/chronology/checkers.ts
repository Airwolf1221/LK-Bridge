/**
 * The chronology's checks inside the lock (v2 D1, ADR 0038): the `bridge.expect` and `bridge.verify` document checkers
 * the chronology module registers with the job engine.
 *
 * Before the first write of a chronology job (its three documents locked), each document is read once and judged:
 *
 * - `chronology.table`: the age table is still there with its columns; a row to insert is not there yet and no
 *   identical row (same date and description) has appeared; a row to change or delete is still exactly as planned. The
 *   new row's place is worked out NOW, from the table as it is (calendar order, after the rows of the same date), and
 *   handed to the insert or move that follows (`bindBody`): rows added elsewhere since the plan (another approved
 *   proposal) move nothing.
 * - `chronology.main`: the Main table's row of each age is still that age's, with a count; the new count (one more or
 *   one less than the count NOW; for the count fix, the table's row count, with the count as planned required) is
 *   handed to the write that follows, and what was found is kept for the record.
 *
 * After the writes, `chronology.verify.table` and `chronology.verify.main` read the documents back.
 */
import type { DocumentCheckContext, DocumentCheckResult, RegisteredChecker } from '../jobs/internal-steps.js';
import type { StateDifference } from '../jobs/sidebar-state.js';
import type { Calendar } from '../calendar/index.js';
import { compareStoredBlocks } from '../jobs/verify-blocks.js';
import { withoutVersions } from '../pages/blockwise.js';
import { couldBeRowOf } from './orphan.js';
import {
  anchorFor,
  compareKeys,
  countContent,
  formatCount,
  readAgeTable,
  readMainTable,
  sameDate,
  sameText,
  sortKey,
  type AgeRow,
  type RowTexts,
  type SortKey,
} from './table.js';

type Obj = Record<string, unknown>;

export interface DateRef {
  readonly start: number;
  readonly end: number | null;
  readonly detail: 1 | 2 | 3;
}

export type TableOp =
  | {
      readonly op: 'insert';
      /** The key of the insert's body in the step's result. */
      readonly key: string;
      readonly rowId: string;
      readonly block: Obj;
      readonly sortKey: SortKey;
      readonly date: DateRef;
      readonly description: string;
    }
  | {
      readonly op: 'delete';
      readonly rowId: string;
      readonly texts: RowTexts;
      /**
       * CR-2026-11-R2 (R2-16): the row's whole block as it must still be (a revert: as the job left it), compared as a
       * verify compares blocks (links, marks, inline icons count), not only its words. Absent: the words only.
       */
      readonly block?: Obj;
    }
  /** v2 D1.1: the row must still be exactly this (a repair that writes only the timeline); nothing is written to it. */
  | { readonly op: 'assert'; readonly rowId: string; readonly texts: RowTexts }
  /** v2 E5 hotfix: the table must still have exactly this many rows (the count fix's compare-and-swap). */
  | { readonly op: 'rows'; readonly count: number }
  /**
   * v3 F10 (ADR 0078): the table must still hold exactly these rows, in this order, with these texts (the
   * compare-and-swap of putting rows into calendar order).
   */
  | { readonly op: 'order'; readonly rows: readonly { readonly rowId: string; readonly texts: RowTexts }[] }
  /**
   * v2 E6 (ADR 0048): no row of the table could be this event's own, but the rows in `ignore` as they were (deleting
   * an event without a row).
   */
  | {
      readonly op: 'orphan';
      readonly event: DateRef & { readonly name: string };
      readonly ignore: readonly { readonly rowId: string; readonly texts: RowTexts }[];
      /** ADR 0057 decision 2: the rows whose date cannot be read that may stay (accounted for when it was planned). */
      readonly unreadableKnown?: readonly string[];
    }
  | {
      readonly op: 'replace';
      readonly rowId: string;
      readonly before: RowTexts;
      /** CR-2026-11-R2 (R2-16): the row's whole block as it must still be, when given (see `delete`). */
      readonly block?: Obj;
      /** The key of the move's body (only when the row's date changes, so its place may too). */
      readonly moveKey?: string;
      readonly sortKey: SortKey;
      readonly date: DateRef;
      readonly description: string;
    };

export interface TableCheckInput {
  readonly age: string;
  readonly tableId: string;
  readonly columns: { readonly event: string; readonly date: string; readonly kcy: string };
  readonly ops: readonly TableOp[];
}

export interface MainCheckInput {
  readonly tableId: string;
  readonly columns: {
    readonly age: string;
    readonly count: string;
    readonly table: string;
    readonly timeline: string;
  };
  readonly ops: readonly {
    readonly rowId: string;
    readonly age: string;
    readonly paragraphId: string;
    readonly delta: number;
    /** The key of the count write's body. */
    readonly key: string;
    /** Resuming: the count must still be this (the change's count was not written yet). */
    readonly expectBefore?: number;
  }[];
  /**
   * v3 F15.1: link labels to set (never a target): each Main row's link cell must still be that one paragraph, its first
   * mention still the document planned and its label the one read, inside the lock.
   */
  readonly labels?: readonly {
    readonly rowId: string;
    readonly age: string;
    readonly cell: 'table' | 'timeline';
    readonly paragraphId: string;
    readonly documentId: string;
    readonly from: string;
    readonly to: string;
    readonly cellText: string;
  }[];
  /** The key the verify step's expected counts go under. */
  readonly verifyKey: string;
}

export interface TableVerifyInput {
  readonly tableId: string;
  readonly columns: { readonly event: string; readonly date: string; readonly kcy: string };
  readonly rows: readonly { readonly rowId: string; readonly present: boolean; readonly texts?: RowTexts }[];
}

export interface MainVerifyInput {
  readonly tableId: string;
  readonly columns: MainCheckInput['columns'];
  readonly counts: Readonly<Record<string, string>>;
  /** v3 F15.1: the labels the links must read after the writes (`<rowId>:<cell>`: the label and the document). */
  readonly labels?: Readonly<Record<string, { readonly text: string; readonly documentId: string }>>;
}

const diff = (path: string, expected: unknown, actual: unknown): StateDifference => ({
  path,
  expected,
  actual,
});

/** The checkers, given the project's calendar (the definition the plan used, cached by the module). */
export function chronologyCheckers(calendarOf: (projectId: string) => Calendar | null) {
  const cal = (ctx: DocumentCheckContext): Calendar => {
    const c = calendarOf(ctx.projectId);
    if (!c)
      throw new Error('the chronology’s calendar is not known to the bridge (confirm the chronology again)');
    return c;
  };

  const table = (ctx: DocumentCheckContext): DocumentCheckResult => {
    const input = ctx.input as TableCheckInput;
    const t = readAgeTable(ctx.document.blocks, cal(ctx).parser, undefined, input.columns);
    if (!t || t.table.id !== input.tableId) {
      return {
        differences: [
          diff(`${ctx.label} table`, input.tableId, t ? t.table.id : '(no table with its columns)'),
        ],
      };
    }
    const differences: StateDifference[] = [];
    const bodies: Obj = {};
    const byId = new Map(t.rows.filter((r) => r.id !== null).map((r) => [r.id!, r]));
    const headerId = t.table.header.id;
    const same = (r: AgeRow, texts: RowTexts) =>
      sameText(r.description, texts.description) &&
      r.dateText.trim() === texts.date.trim() &&
      r.kcyText.trim() === texts.kcy.trim();
    // CR-2026-11-R2 (R2-16): the whole row, when the op names the block it must be.
    const sameBlock = (r: AgeRow, block: Obj | undefined) =>
      block === undefined || compareStoredBlocks([block], withoutVersions([r.row.block])).ok;
    const wholeRow = (r: AgeRow) => ({
      description: r.description,
      date: r.dateText,
      kcy: r.kcyText,
      note: 'the row is not as it must be (its links, marks or inline icons differ)',
    });
    const duplicate = (date: DateRef, description: string, except: string | null) =>
      t.rows.find(
        (r) =>
          r.id !== except &&
          r.date !== null &&
          sameDate(r.date, date) &&
          sameText(r.description, description),
      );
    for (const op of input.ops) {
      if (op.op === 'rows') {
        if (t.rows.length !== op.count) differences.push(diff(`${ctx.label} rows`, op.count, t.rows.length));
        continue;
      }
      if (op.op === 'order') {
        const now = t.rows.map((r) => r.id ?? '');
        const want = op.rows.map((r) => r.rowId);
        if (now.length !== want.length || now.some((id, i) => id !== want[i]))
          differences.push(diff(`${ctx.label} row order`, want, now));
        else
          for (const w of op.rows) {
            const r = byId.get(w.rowId);
            if (r && !same(r, w.texts))
              differences.push(
                diff(`${ctx.label} row ${w.rowId}`, w.texts, {
                  description: r.description,
                  date: r.dateText,
                  kcy: r.kcyText,
                }),
              );
          }
        continue;
      }
      if (op.op === 'orphan') {
        for (const r of t.rows) {
          if (!couldBeRowOf(r, op.event)) continue;
          const ok = op.ignore.find((i) => i.rowId === r.id);
          if (ok && same(r, ok.texts)) continue;
          differences.push(
            diff(
              `${ctx.label} row ${r.id ?? r.index + 1}`,
              'no row for the event',
              `${r.dateText} | ${r.description}`,
            ),
          );
        }
        // ADR 0057 decision 2: a row whose date cannot be read, not accounted for when the delete was planned, could be
        // the event's own.
        if (op.unreadableKnown)
          for (const r of t.rows) {
            if (r.eventDate !== null || (r.id !== null && op.unreadableKnown.includes(r.id))) continue;
            if (couldBeRowOf(r, op.event)) continue; // already reported above
            differences.push(
              diff(
                `${ctx.label} row ${r.id ?? r.index + 1}`,
                'no row whose date cannot be read (it could be the event’s own)',
                `${r.dateText} | ${r.description}`,
              ),
            );
          }
        continue;
      }
      if (op.op === 'insert') {
        if (byId.has(op.rowId)) differences.push(diff(`${ctx.label} row ${op.rowId}`, 'absent', 'present'));
        const twin = duplicate(op.date, op.description, null);
        if (twin)
          differences.push(
            diff(`${ctx.label} identical row`, 'none', `${twin.dateText} | ${twin.description}`),
          );
        const anchor = anchorFor(t.rows, op.sortKey);
        const after = anchor?.id ?? headerId;
        if (!after)
          differences.push(diff(`${ctx.label} place`, 'a row id to insert after', '(the rows have no ids)'));
        else bodies[op.key] = { block: op.block, after };
        continue;
      }
      const row = byId.get(op.rowId);
      if (!row) {
        differences.push(diff(`${ctx.label} row ${op.rowId}`, 'present', '(gone)'));
        continue;
      }
      if (op.op === 'delete' || op.op === 'assert') {
        if (!same(row, op.texts))
          differences.push(
            diff(`${ctx.label} row ${op.rowId}`, op.texts, {
              description: row.description,
              date: row.dateText,
              kcy: row.kcyText,
            }),
          );
        else if (op.op === 'delete' && !sameBlock(row, op.block))
          differences.push(diff(`${ctx.label} row ${op.rowId}`, op.texts, wholeRow(row)));
        continue;
      }
      if (!same(row, op.before) || !sameBlock(row, op.block)) {
        differences.push(
          diff(`${ctx.label} row ${op.rowId}`, op.before, {
            description: row.description,
            date: row.dateText,
            kcy: row.kcyText,
          }),
        );
        continue;
      }
      const twin = duplicate(op.date, op.description, op.rowId);
      if (twin)
        differences.push(
          diff(`${ctx.label} identical row`, 'none', `${twin.dateText} | ${twin.description}`),
        );
      if (op.moveKey !== undefined) {
        const anchor = anchorFor(t.rows, op.sortKey, new Set([op.rowId]));
        const after = anchor?.id ?? headerId;
        if (!after)
          differences.push(diff(`${ctx.label} place`, 'a row id to move after', '(the rows have no ids)'));
        else bodies[op.moveKey] = { after };
      }
    }
    return { differences, bodies, observed: { rows: t.rows.length } };
  };

  const main = (ctx: DocumentCheckContext): DocumentCheckResult => {
    const input = ctx.input as MainCheckInput;
    const m = readMainTable(ctx.document.blocks, input.columns);
    if (!m || m.table.id !== input.tableId)
      return { differences: [diff(`${ctx.label} table`, input.tableId, m ? m.table.id : '(no Main table)')] };
    const differences: StateDifference[] = [];
    const bodies: Obj = {};
    const counts: Record<string, { before: number; after: number }> = {};
    const verify: Record<string, string> = {};
    for (const op of input.ops) {
      const row = m.rows.find((r) => r.id === op.rowId);
      if (!row) {
        differences.push(diff(`${ctx.label} row of ${op.age}`, op.rowId, '(gone)'));
        continue;
      }
      if (!sameText(row.age, op.age))
        differences.push(diff(`${ctx.label} row ${op.rowId} age`, op.age, row.age));
      if (row.count === null || !row.countCell) {
        differences.push(diff(`${ctx.label} ${op.age} count`, 'a number', row.countText));
        continue;
      }
      if (row.countCell.paragraphId !== op.paragraphId)
        differences.push(
          diff(`${ctx.label} ${op.age} count cell`, op.paragraphId, row.countCell.paragraphId),
        );
      if (op.expectBefore !== undefined && row.count !== op.expectBefore)
        differences.push(diff(`${ctx.label} ${op.age} count`, op.expectBefore, row.count));
      const after = row.count + op.delta;
      if (after < 0)
        differences.push(diff(`${ctx.label} ${op.age} count`, `at least ${-op.delta}`, row.count));
      const text = formatCount(after, m);
      bodies[op.key] = { content: countContent(row.countCell, text) };
      counts[op.rowId] = { before: row.count, after };
      verify[op.rowId] = text;
    }
    const labelVerify: Record<string, { text: string; documentId: string }> = {};
    for (const op of input.labels ?? []) {
      const row = m.rows.find((r) => r.id === op.rowId);
      if (!row) {
        differences.push(diff(`${ctx.label} row of ${op.age}`, op.rowId, '(gone)'));
        continue;
      }
      const cell = row.row.cells[op.cell === 'table' ? m.columns.table : m.columns.timeline];
      const mention = cell?.runs.find((r) => typeof r.mention === 'object' && r.mention !== null)?.mention as
        Obj | undefined;
      const label =
        typeof mention?.text === 'string'
          ? mention.text
          : typeof mention?.name === 'string'
            ? mention.name
            : '';
      if (!cell || cell.paragraphId !== op.paragraphId || mention?.documentId !== op.documentId)
        differences.push(
          diff(
            `${ctx.label} ${op.age} ${op.cell} link`,
            `the link to ${op.documentId}`,
            mention?.documentId ?? '(none)',
          ),
        );
      else if (label !== op.from || cell.text !== op.cellText)
        differences.push(diff(`${ctx.label} ${op.age} ${op.cell} link label`, op.from, label));
      labelVerify[`${op.rowId}:${op.cell}`] = { text: op.to, documentId: op.documentId };
    }
    bodies[input.verifyKey] = {
      tableId: input.tableId,
      columns: input.columns,
      counts: verify,
      ...(input.labels && input.labels.length > 0 ? { labels: labelVerify } : {}),
    } satisfies MainVerifyInput;
    return { differences, bodies, observed: { counts } };
  };

  const verifyTable = (ctx: DocumentCheckContext): DocumentCheckResult => {
    const input = ctx.input as TableVerifyInput;
    const t = readAgeTable(ctx.document.blocks, cal(ctx).parser, undefined, input.columns);
    if (!t || t.table.id !== input.tableId)
      return { differences: [diff(`${ctx.label} table`, input.tableId, t ? t.table.id : '(none)')] };
    const differences: StateDifference[] = [];
    for (const want of input.rows) {
      const at = t.rows.findIndex((r) => r.id === want.rowId);
      if (!want.present) {
        if (at >= 0) differences.push(diff(`${ctx.label} row ${want.rowId}`, '(deleted)', 'still there'));
        continue;
      }
      if (at < 0) {
        differences.push(diff(`${ctx.label} row ${want.rowId}`, 'present', '(not found)'));
        continue;
      }
      const r = t.rows[at]!;
      if (want.texts) {
        const got = { description: r.description, date: r.dateText, kcy: r.kcyText };
        if (
          !sameText(got.description, want.texts.description) ||
          got.date !== want.texts.date ||
          got.kcy !== want.texts.kcy
        )
          differences.push(diff(`${ctx.label} row ${want.rowId}`, want.texts, got));
      }
      // In calendar order with its readable neighbours.
      if (r.date) {
        const before = t.rows
          .slice(0, at)
          .reverse()
          .find((x) => x.date);
        const next = t.rows.slice(at + 1).find((x) => x.date);
        if (before?.date && compareKeys(sortKey(before.date), sortKey(r.date)) > 0)
          differences.push(
            diff(`${ctx.label} row ${want.rowId} place`, `after ${before.dateText}`, 'before it'),
          );
        if (next?.date && compareKeys(sortKey(r.date), sortKey(next.date)) > 0)
          differences.push(
            diff(`${ctx.label} row ${want.rowId} place`, `before ${next.dateText}`, 'after it'),
          );
      }
    }
    return { differences };
  };

  const verifyMain = (ctx: DocumentCheckContext): DocumentCheckResult => {
    const input = ctx.input as MainVerifyInput | null;
    if (!input) return { differences: [diff(ctx.label, 'the counts to check', '(none worked out)')] };
    const m = readMainTable(ctx.document.blocks, input.columns);
    if (!m || m.table.id !== input.tableId)
      return { differences: [diff(`${ctx.label} table`, input.tableId, m ? m.table.id : '(none)')] };
    const differences: StateDifference[] = [];
    for (const [rowId, text] of Object.entries(input.counts)) {
      const r = m.rows.find((x) => x.id === rowId);
      if (!r) differences.push(diff(`${ctx.label} row ${rowId}`, text, '(gone)'));
      else if (r.countText !== text) differences.push(diff(`${ctx.label} ${r.age} count`, text, r.countText));
    }
    for (const [key, want] of Object.entries(input.labels ?? {})) {
      const [rowId, which] = key.split(':') as [string, 'table' | 'timeline'];
      const r = m.rows.find((x) => x.id === rowId);
      const cell = r?.row.cells[which === 'table' ? m.columns.table : m.columns.timeline];
      const mention = cell?.runs.find((x) => typeof x.mention === 'object' && x.mention !== null)?.mention as
        Obj | undefined;
      const label =
        typeof mention?.text === 'string'
          ? mention.text
          : typeof mention?.name === 'string'
            ? mention.name
            : '';
      if (!r) differences.push(diff(`${ctx.label} row ${rowId}`, want.text, '(gone)'));
      else if (mention?.documentId !== want.documentId)
        differences.push(
          diff(`${ctx.label} ${r.age} ${which} link`, want.documentId, mention?.documentId ?? '(none)'),
        );
      else if (label !== want.text)
        differences.push(diff(`${ctx.label} ${r.age} ${which} link label`, want.text, label));
    }
    return { differences };
  };

  return {
    'chronology.table': table,
    'chronology.main': main,
    'chronology.verify.table': verifyTable,
    'chronology.verify.main': verifyMain,
  } as const;
}

/** v3 F15.1: the registered checker of a part document's place (`document.rank`). */
export const DOCUMENT_RANKS_CHECKER = 'chronology.documentRanks';

export interface DocumentRanksInput {
  readonly resourceId: string;
  /** Each document moved: its rank as read (judged before the write) and the rank it takes (judged after). */
  readonly documents: readonly { readonly id: string; readonly from: string | null; readonly to: string }[];
}

/**
 * A part document still has the rank it was read with (before the writes), and has the rank it was given (after them).
 * LegendKeeper does not version a document's metadata, so this is the compare-and-swap of a move.
 */
export const documentRanksChecker: RegisteredChecker = async (ctx) => {
  const input = ctx.input as DocumentRanksInput;
  const r = await ctx.read('getResource', { path: { resourceId: input.resourceId } });
  const docs = ((r.body as { documents?: unknown } | undefined)?.documents ?? []) as Obj[];
  if (!r.exists) return { differences: [diff(ctx.label, 'the chronology page', '(gone)')] };
  const differences: StateDifference[] = [];
  for (const d of input.documents) {
    const now = docs.find((x) => x.id === d.id);
    if (!now) {
      differences.push(diff(`${ctx.label} document ${d.id}`, 'present', '(gone)'));
      continue;
    }
    const rank = typeof now.rank === 'string' ? now.rank : null;
    const want = ctx.phase === 'expect' ? d.from : d.to;
    if (rank !== want) differences.push(diff(`${ctx.label} document ${d.id} rank`, want, rank));
  }
  return { differences };
};
