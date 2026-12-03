/**
 * v3 F15 (ADR 0090): splitting an age table (one of its parts) into parts at year boundaries.
 *
 * THE PLAN (`planSplit`, read-only: one read of the table) proposes cut years so that every part sits comfortably below
 * the split size with room to grow (about `targetRows` rows or `targetBytes`, whichever comes first), and shows each
 * part's range, row count and estimated size. The owner may move a cut to any other year before approving; the plan is
 * then worked out again from those cuts. A year never spans two parts: a row belongs to the part holding its start
 * year (a range row by its first year). A row LegendKeeper's write format cannot carry to another document (an
 * `unsupported` block, an inline icon) is never moved: the first cut falls after it.
 *
 * THE JOB (`runSplit`) is ordered so that a stop at any point loses nothing and leaves no duplicate behind:
 *
 * 1. `create`: each new part's document made on the chronology page (found again by its name when resuming);
 * 2. `fill`: each new part written once, whole: the age heading, one sentence naming its range and pointing to the
 *    first part, and the table (its header and its rows, copied whole with their ids);
 * 3. `verify`: every new part read back, every row exactly as copied;
 * 4. `links`: the timeline events of the moved rows pointed at their new part, and the bridge's own links and
 *    table-only marks moved with them;
 * 5. `main`: a Main row per new part (its range in the Age cell, its count, its table, the age's one timeline), and
 *    the source's Main row given its range and its count;
 * 6. `settings`: the confirmed chronology settings given the new parts;
 * 7. `remove`: only now the moved rows deleted from the source, each one compared with its copy first (a row changed
 *    in the source since it was copied is copied again, never lost);
 * 8. `rename`: the source named with its range.
 *
 * Every versioned write carries the If-Match of the read just before it (or the write before it); nothing deletes a
 * block holding `unsupported` content; while a split is running or stopped its age's automation and row tools wait.
 */
import { createHash } from 'node:crypto';
import type { Calendar, DateTextStyle } from '../calendar/index.js';
import { mintClientId } from '../jobs/ids.js';
import { blocksForWrite } from '../lk/spec-fields.js';
import {
  ageStartKcy,
  ageStartText,
  blockBytes,
  documentBytes,
  kb,
  partMainLabel,
  partOfDocument,
  partsOf,
  partTableName,
  rangeWords,
  yearText,
} from './parts.js';
import type { AgeConfig, AgePart, ChronologyConfig } from './settings.js';
import { readAgeTable, type AgeRow, type AgeTable } from './table.js';

type Obj = Record<string, unknown>;

export const SPLIT_TOOL = 'chronology_split' as const;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);

export class SplitError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Obj = {},
  ) {
    super(message);
  }
}

/** The sizes a plan aims for (the registry's settings). */
export interface SplitSizes {
  readonly splitBytes: number;
  readonly targetBytes: number;
  readonly targetRows: number;
}

/** LegendKeeper refuses a request body over 1 MB: a part's whole-document write must stay under it, with margin. */
export const PART_HARD_LIMIT_BYTES = 900 * 1024;

/**
 * Why a row's block cannot be copied to another document (null: it can). An `unsupported` block is echoed back only by
 * its id, in its own document; an inline icon (a run with no text, mention or break) is never sent; and a field the
 * write format drops would be lost in the copy.
 */
export function uncopyable(block: unknown): string | null {
  let why: string | null = null;
  const walk = (v: unknown, depth: number): void => {
    if (why || depth > 200) return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    if (!isObj(v)) return;
    if (v.kind === 'unsupported') {
      why = 'it holds a block LegendKeeper’s API cannot write (an unsupported block)';
      return;
    }
    if (Array.isArray(v.content))
      for (const r of v.content as unknown[])
        if (
          isObj(r) &&
          typeof r.kind !== 'string' &&
          typeof r.text !== 'string' &&
          !isObj(r.mention) &&
          r.break !== true
        ) {
          why = 'it holds an inline icon, which LegendKeeper’s API cannot write';
          return;
        }
    for (const x of Object.values(v)) if (typeof x === 'object' && x !== null) walk(x, depth + 1);
  };
  walk(block, 0);
  if (why) return why;
  const w = blocksForWrite([block]);
  if (w.dropped.length > 0)
    return `its ${w.dropped.map((d) => d.field).join(', ')} would be lost in the copy (the write format does not take ${w.dropped.length === 1 ? 'it' : 'them'})`;
  return null;
}

/** A row's block as the copy writes it (and as copies are compared). */
export const rowWriteShape = (block: unknown): Obj => blocksForWrite([block]).blocks[0] as Obj;

const sameBlock = (a: unknown, b: unknown): boolean =>
  JSON.stringify(rowWriteShape(a)) === JSON.stringify(rowWriteShape(b));

// ============================================================================================ the plan

/** One part the split makes. Index 0 is the source document (it keeps its id and everything above its table). */
export interface PlannedPart {
  readonly index: number;
  readonly fromKcy: number | null;
  readonly toKcy: number | null;
  readonly range: string;
  /** The document's name (`Fourth Arkonan Age - Table (4A 1 to 4A 380)`) and its Main row's Age cell. */
  readonly name: string;
  readonly label: string;
  readonly rows: number;
  /** Its estimated size as LegendKeeper's limit applies (the source's own other content counted in part 0). */
  readonly bytes: number;
  readonly first: { readonly date: string; readonly description: string } | null;
  readonly last: { readonly date: string; readonly description: string } | null;
  readonly rowIds: readonly string[];
  /** Why this part is not comfortable (past the split size, or too big to write), or null. */
  readonly warning: string | null;
}

/** A year (with rows) a cut may be moved to: a new part starting with it. */
export interface CutChoice {
  readonly kcy: number;
  readonly year: string;
  readonly rows: number;
}

export interface SplitPlan {
  readonly age: string;
  readonly source: {
    readonly tableDocumentId: string;
    readonly name: string;
    readonly range: string | null;
    readonly rows: number;
    readonly bytes: number;
    readonly version: string | null;
    readonly partIndex: number;
  };
  /** The cut years (KCY, and as the tables write them): each starts a new part. */
  readonly cuts: readonly { readonly kcy: number; readonly year: string }[];
  /** True when the cuts are the plan's own (none given). */
  readonly proposed: boolean;
  readonly parts: readonly PlannedPart[];
  /** Every year with rows, for moving a cut. */
  readonly years: readonly CutChoice[];
  /** Rows that stay in the first part whatever the cuts (their content cannot be copied), and why. */
  readonly kept: readonly { readonly rowId: string; readonly date: string; readonly why: string }[];
  /** Why the plan cannot be approved as it is (empty: it can). */
  readonly problems: readonly string[];
  /** What running it costs, at most (reads and writes; the event writes only for moved rows with an event). */
  readonly estimate: { readonly reads: number; readonly writes: number };
  /** The plan the owner approves: its source, its version and its cuts. */
  readonly planKey: string;
  readonly sizes: SplitSizes;
}

/** The sentence a later part opens with, as runs (a mention of the first part's document). */
export function partSentence(o: {
  readonly ageName: string;
  readonly range: string;
  readonly resourceId: string;
  readonly firstDocumentId: string;
  readonly firstName: string;
}): Obj[] {
  return [
    {
      text: `This part of the ${o.ageName} table holds the events from ${o.range}. The age’s introduction, its Source Boundaries and its Unresolved Material are in `,
    },
    { mention: { resourceId: o.resourceId, documentId: o.firstDocumentId, text: o.firstName } },
    { text: '.' },
  ];
}

/** The age heading a later part opens with: the source's first heading (its words), else the age's name. */
function headingOf(sourceBlocks: readonly unknown[], ageName: string, tableIndex: number): Obj {
  const h = sourceBlocks.slice(0, tableIndex).find((b) => isObj(b) && b.kind === 'heading') as
    Obj | undefined;
  const copy = h && !uncopyable(h) ? rowWriteShape(h) : null;
  const level = copy && typeof copy.level === 'number' ? copy.level : 1;
  const text = copy && Array.isArray(copy.content) ? (copy.content as Obj[]) : [{ text: ageName }];
  return { kind: 'heading', level, content: text };
}

/**
 * A later part's blocks: the age heading, its sentence, and the table (the source table's own fields, a new header row
 * with the source's header cells, and the rows given, copied whole). Fresh ids for everything but the rows.
 */
export function partBlocks(o: {
  readonly sourceBlocks: readonly unknown[];
  readonly table: AgeTable;
  readonly rows: readonly Obj[];
  readonly ageName: string;
  readonly range: string;
  readonly resourceId: string;
  readonly firstDocumentId: string;
  readonly firstName: string;
  /** Ids to use (stable across a resume): heading, sentence, table, header row. */
  readonly ids: {
    readonly heading: string;
    readonly sentence: string;
    readonly table: string;
    readonly header: string;
  };
}): Obj[] {
  const reId = (b: unknown): unknown => {
    if (Array.isArray(b)) return b.map(reId);
    if (!isObj(b)) return b;
    const out: Obj = {};
    for (const [k, v] of Object.entries(b))
      out[k] = k === 'id' && typeof v === 'string' ? mintClientId(8) : reId(v);
    return out;
  };
  const header = { ...(reId(rowWriteShape(o.table.table.header.block)) as Obj), id: o.ids.header };
  const tableShape = rowWriteShape(o.table.table.block);
  const { children: _c, id: _i, ...tableFields } = tableShape;
  return [
    { ...headingOf(o.sourceBlocks, o.ageName, o.table.table.index), id: o.ids.heading },
    {
      id: o.ids.sentence,
      kind: 'paragraph',
      content: partSentence(o),
    },
    { ...tableFields, id: o.ids.table, kind: 'table', children: [header, ...o.rows.map(rowWriteShape)] },
  ];
}

/** The start year (KCY) a row is placed by: its own, or (a date that cannot be read) the row before it's. */
function rowYears(rows: readonly AgeRow[], from: number | null): (number | null)[] {
  let prev: number | null = from;
  return rows.map((r) => {
    const k = r.eventDate ? r.eventDate.kcy.start : prev;
    prev = k;
    return k;
  });
}

/**
 * Plans a split of one part of an age (default: the age's largest part). `cuts`: the owner's cut years (a year as the
 * tables write it, `4A 381`, or its KCY); none: the plan proposes its own.
 */
export function planSplit(o: {
  readonly config: ChronologyConfig;
  readonly calendar: Calendar;
  readonly age: AgeConfig;
  readonly part: AgePart;
  /** The part's document as read (`getDocumentBlocks`). */
  readonly read: unknown;
  readonly sizes: SplitSizes;
  readonly cuts?: readonly (string | number)[];
  /** Moved rows that have a timeline event (for the estimate); default every moved row. */
  readonly pairedRows?: ReadonlySet<string>;
}): SplitPlan {
  const { config: c, calendar: cal, age, part } = o;
  const style: DateTextStyle = c.style.date;
  const at = partOfDocument(age, part.tableDocumentId);
  if (!at)
    throw new SplitError('PART_NOT_FOUND', `${part.tableDocumentId} is not one of the ${age.name} tables.`);
  const read = o.read as { blocks?: unknown; version?: unknown } | undefined;
  const blocks = Array.isArray(read?.blocks) ? (read.blocks as unknown[]) : null;
  const name = partTableName(c, age.name, part);
  if (!blocks)
    throw new SplitError('CHRONOLOGY_CHANGED', `“${name}” could not be read; nothing was planned.`);
  const table = readAgeTable(blocks, cal.parser, style, c.columns);
  if (!table || table.table.id === null)
    throw new SplitError(
      'CHRONOLOGY_CHANGED',
      `“${name}” has no chronology table (with a block id); nothing was planned.`,
    );
  const problems: string[] = [];
  const rows = table.rows;
  const bytes = documentBytes(blocks);
  const rowBytes = rows.map((r) => blockBytes(r.row.block) + 1);
  const overhead0 = Math.max(0, bytes - rowBytes.reduce((a, b) => a + b, 0));
  const years = rowYears(rows, part.fromKcy);
  const words = (kcy: number) => yearText(cal, age, kcy, style) ?? `KCY ${kcy}`;
  const firstWords =
    part.fromKcy !== null
      ? words(part.fromKcy)
      : (ageStartText(cal, age, style) ?? words(years.find((y) => y !== null) ?? 0));
  // A later part's own overhead: its heading, sentence and an empty table.
  const later = documentBytes(
    partBlocks({
      sourceBlocks: blocks,
      table,
      rows: [],
      ageName: age.name,
      range: rangeWords('4A 1,000,000', '4A 1,000,000'),
      resourceId: c.resourceId ?? '',
      firstDocumentId: partsOf(age)[0]!.tableDocumentId,
      firstName: name,
      ids: { heading: 'xxxxxxxx', sentence: 'xxxxxxxx', table: 'xxxxxxxx', header: 'xxxxxxxx' },
    }),
  );
  const unreadable = rows.filter((r, i) => r.id === null || years[i] === null);
  if (unreadable.length > 0)
    problems.push(
      `${unreadable.length} row${unreadable.length === 1 ? '' : 's'} of “${name}” ${unreadable.length === 1 ? 'has' : 'have'} no block id or no year the bridge can place before ${unreadable.length === 1 ? 'it' : 'them'} (${unreadable
        .slice(0, 3)
        .map((r) => `row ${r.index + 1}, “${r.dateText}”`)
        .join('; ')}): fix ${unreadable.length === 1 ? 'it' : 'them'} first.`,
    );
  const kept = rows.flatMap((r) => {
    const why = uncopyable(r.row.block);
    return why && r.id ? [{ rowId: r.id, date: r.dateText, why, kcy: years[r.index] ?? null }] : [];
  });
  const floor = kept.reduce<number | null>(
    (m, k) => (k.kcy !== null && (m === null || k.kcy > m) ? k.kcy : m),
    null,
  );

  // Every year with rows, in order, with its rows' bytes.
  const byYear = new Map<number, { rows: number; bytes: number }>();
  rows.forEach((r, i) => {
    const y = years[i];
    if (y === null || y === undefined) return;
    const e = byYear.get(y) ?? { rows: 0, bytes: 0 };
    e.rows++;
    e.bytes += rowBytes[i]!;
    byYear.set(y, e);
  });
  const ordered = [...byYear.entries()].sort((a, b) => a[0] - b[0]);
  const choices: CutChoice[] = ordered.map(([kcy, e]) => ({ kcy, year: words(kcy), rows: e.rows }));

  // The cuts: the owner's, else the plan's own (greedy, by year, never before a row that must stay).
  let cuts: number[] = [];
  const given = o.cuts !== undefined && o.cuts.length > 0;
  if (given) {
    for (const x of o.cuts) {
      if (typeof x === 'number') {
        cuts.push(x);
        continue;
      }
      try {
        const d = cal.parser.parse(x, style);
        if (d.detail !== 1) problems.push(`The cut “${x}” is not a whole year (give it as “4A 381”).`);
        cuts.push(d.kcy.start);
      } catch (e) {
        problems.push(
          `The cut “${x}” is not a year of the calendar (${e instanceof Error ? e.message : String(e)}).`,
        );
      }
    }
    cuts = [...new Set(cuts)].sort((a, b) => a - b);
  } else {
    const limitBytes = Math.min(o.sizes.targetBytes, o.sizes.splitBytes);
    let cur = { rows: 0, bytes: overhead0 };
    for (const [kcy, e] of ordered) {
      const over = cur.rows + e.rows > o.sizes.targetRows || cur.bytes + e.bytes > limitBytes;
      if (cur.rows > 0 && over && (floor === null || kcy > floor)) {
        cuts.push(kcy);
        cur = { rows: 0, bytes: later };
      }
      cur.rows += e.rows;
      cur.bytes += e.bytes;
    }
  }
  // The first part starts with the age's first year (a cut there, or before it, makes an empty part).
  const lo = part.fromKcy ?? ageStartKcy(cal, age);
  const hi = part.toKcy;
  for (const k of cuts) {
    if ((lo !== null && k <= lo) || (hi !== null && k > hi))
      problems.push(
        `The cut ${words(k)} is outside “${name}” (${part.range ?? `${firstWords} onwards`}): a cut starts a new part inside it.`,
      );
    if (floor !== null && k <= floor)
      problems.push(
        `The cut ${words(k)} would move a row whose content cannot be copied to another document (${kept
          .filter((x) => x.kcy !== null && x.kcy >= k)
          .slice(0, 2)
          .map((x) => `“${x.date}”: ${x.why}`)
          .join('; ')}): cut after ${words(floor)}.`,
      );
  }
  if (cuts.length === 0)
    problems.push(
      given
        ? 'No cut was given: give at least one year where a new part starts.'
        : `“${name}” fits in one part (${rows.length} rows, ${kb(bytes)}): there is nothing to split.`,
    );

  // The parts.
  const bounds: { from: number | null; to: number | null }[] = [];
  for (let i = 0; i <= cuts.length; i++)
    bounds.push({
      from: i === 0 ? lo : cuts[i - 1]!,
      to: i === cuts.length ? hi : cuts[i]! - 1,
    });
  const parts: PlannedPart[] = bounds.map((b, i) => {
    const mine = rows.filter((_, j) => {
      const y = years[j];
      if (y === null || y === undefined) return i === 0;
      return (b.from === null || i === 0 || y >= b.from) && (b.to === null || y <= b.to);
    });
    const range = rangeWords(i === 0 ? firstWords : words(b.from!), b.to === null ? null : words(b.to));
    const size = (i === 0 ? overhead0 : later) + mine.reduce((n, r) => n + rowBytes[r.index]!, 0);
    const warning =
      size > PART_HARD_LIMIT_BYTES
        ? `about ${kb(size)}: too big to write in one request (LegendKeeper refuses a body over 1 MB); move a cut`
        : size > o.sizes.splitBytes
          ? `about ${kb(size)}: past the split size of ${kb(o.sizes.splitBytes)}; move a cut`
          : null;
    if (warning && size > PART_HARD_LIMIT_BYTES) problems.push(`The part ${range} is ${warning}.`);
    if (mine.length === 0 && cuts.length > 0)
      problems.push(`The part ${range} would hold no rows: move the cut.`);
    const f = mine[0];
    const l = mine[mine.length - 1];
    return {
      index: i,
      fromKcy: i === 0 ? part.fromKcy : b.from,
      toKcy: b.to,
      range,
      name: partTableName(c, age.name, { range }),
      label: partMainLabel(age.name, { range }),
      rows: mine.length,
      bytes: size,
      first: f ? { date: f.dateText, description: f.description.slice(0, 120) } : null,
      last: l ? { date: l.dateText, description: l.description.slice(0, 120) } : null,
      rowIds: mine.flatMap((r) => (r.id ? [r.id] : [])),
      warning,
    };
  });
  const moved = parts.slice(1).flatMap((p) => p.rowIds);
  const paired = o.pairedRows ? moved.filter((id) => o.pairedRows!.has(id)).length : moved.length;
  const n = parts.length - 1;
  const version = typeof read?.version === 'string' ? read.version : null;
  return {
    age: age.name,
    source: {
      tableDocumentId: part.tableDocumentId,
      name,
      range: part.range,
      rows: rows.length,
      bytes,
      version,
      partIndex: at.index,
    },
    cuts: cuts.map((k) => ({ kcy: k, year: words(k) })),
    proposed: !given,
    parts,
    years: choices,
    kept: kept.map(({ rowId, date, why }) => ({ rowId, date, why })),
    problems,
    // Reads: the plan's own, each new part twice (fill, verify), the source three times, the Main table twice, the
    // timeline's events (50 a page) and the page's documents. Writes: per new part a create, a fill and a Main row;
    // the source's Main row (two cells); an event per moved row with one; a delete per moved row; the rename.
    estimate: {
      reads: 1 + 2 * n + 3 + 2 + Math.ceil(Math.max(1, rows.length) / 50) + 1,
      writes: 3 * n + 2 + paired + moved.length + 1,
    },
    planKey: sha({ age: age.name, source: part.tableDocumentId, version, cuts }),
    sizes: o.sizes,
  };
}

/** Whether two blocks are the same row as the copy writes it. */
export const sameRow = sameBlock;
