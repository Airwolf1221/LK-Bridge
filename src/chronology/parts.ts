/**
 * v3 F15 (ADR 0090): multi-table chronology ages. An age is an ordered list of PARTS, each a table document holding the
 * rows whose start year lies in its whole-year range; together they cover the age and the last one is open-ended. An
 * age never split is one part with no range (today's behaviour). Every chronology path reads and writes through these
 * helpers: which part a row belongs to (by its start year, ranges included), which part a document is, the names a
 * part's document and Main row carry, every part's table read in order, and a document's size as LegendKeeper's limit
 * applies to it.
 *
 * The timeline stays one per age: its events link to the part that holds their row.
 */
import type { Calendar, DateParser, DateTextStyle } from '../calendar/index.js';
import { blocksForWrite } from '../lk/spec-fields.js';
import type { AgeConfig, AgePart, ChronologyConfig } from './settings.js';
import { noTableMessage, readAgeTable, type AgeRow, type AgeTable } from './table.js';

/** An age's parts in calendar order (an age never split, or built before F15: one part, its own table). */
export function partsOf(age: AgeConfig): readonly AgePart[] {
  if (age.parts && age.parts.length > 0) return age.parts;
  return [
    {
      tableDocumentId: age.tableDocumentId,
      mainRowId: age.mainRowId,
      fromKcy: null,
      toKcy: null,
      range: null,
    },
  ];
}

/** Whether the age has been split (two or more parts). */
export const isSplit = (age: AgeConfig): boolean => partsOf(age).length > 1;

/** Every table document of an age, in order. */
export const tableDocumentIds = (age: AgeConfig): string[] => partsOf(age).map((p) => p.tableDocumentId);

/** Every table document of every age. */
export const allTableDocumentIds = (c: Pick<ChronologyConfig, 'ages'>): string[] =>
  c.ages.flatMap(tableDocumentIds);

/** The part holding a start year (KCY): the first part whose range contains it (ends open on both sides). */
export function partForKcy(age: AgeConfig, kcy: number): AgePart {
  const ps = partsOf(age);
  for (const p of ps) {
    if (p.fromKcy !== null && kcy < p.fromKcy) continue;
    if (p.toKcy !== null && kcy > p.toKcy) continue;
    return p;
  }
  // Before the first part's start is impossible (it has none); past every end only if the last part were closed.
  return kcy < (ps[0]!.toKcy ?? Infinity) ? ps[0]! : ps[ps.length - 1]!;
}

/** The part of a row by its start year, or null when its date cannot be read. */
export function partForRow(age: AgeConfig, row: Pick<AgeRow, 'eventDate'>): AgePart | null {
  return row.eventDate ? partForKcy(age, row.eventDate.kcy.start) : null;
}

/** The part a table document is (and its position), or null. */
export function partOfDocument(
  age: AgeConfig,
  documentId: string,
): { readonly part: AgePart; readonly index: number } | null {
  const ps = partsOf(age);
  const i = ps.findIndex((p) => p.tableDocumentId === documentId);
  return i < 0 ? null : { part: ps[i]!, index: i };
}

/** The age and part a table document belongs to, or null. */
export function ageOfTableDocument(
  c: Pick<ChronologyConfig, 'ages'>,
  documentId: string,
): { readonly age: AgeConfig; readonly part: AgePart; readonly index: number } | null {
  for (const age of c.ages) {
    const hit = partOfDocument(age, documentId);
    if (hit) return { age, ...hit };
  }
  return null;
}

/** The age whose Main row this is (any part's), and the part. */
export function ageOfMainRow(
  c: Pick<ChronologyConfig, 'ages'>,
  rowId: string,
): { readonly age: AgeConfig; readonly part: AgePart } | null {
  for (const age of c.ages)
    for (const part of partsOf(age)) if (part.mainRowId === rowId) return { age, part };
  return null;
}

/** A part's range in words: `4A 1 to 4A 380`, or `4A 381 onwards` for the open last part. Never a dash. */
export function rangeWords(first: string, last: string | null): string {
  return last === null ? `${first} onwards` : `${first} to ${last}`;
}

/** The name of a part's table document: `<Age> - Table`, or `<Age> - Table (<range>)` once split. */
export function partTableName(
  c: Pick<ChronologyConfig, 'names'>,
  ageName: string,
  part: Pick<AgePart, 'range'>,
): string {
  const base = `${ageName}${c.names.tableSuffix}`;
  return part.range ? `${base} (${part.range})` : base;
}

/** A part's Main row Age cell: the age's name, with the range once split (`Fourth Arkonan Age (4A 1 to 4A 380)`). */
export function partMainLabel(ageName: string, part: Pick<AgePart, 'range'>): string {
  return part.range ? `${ageName} (${part.range})` : ageName;
}

/** A part named in messages: `the Fourth Arkonan Age table`, or `the Fourth Arkonan Age table (4A 1 to 4A 380)`. */
export function partWords(age: Pick<AgeConfig, 'name'>, part: Pick<AgePart, 'range'>): string {
  return part.range ? `the ${age.name} table (${part.range})` : `the ${age.name} table`;
}

/** The year (as the tables write it, `4A 380`) of a KCY in the age's era, or null when the era has no such year. */
export function yearText(
  cal: Calendar,
  age: Pick<AgeConfig, 'eraId'>,
  kcy: number,
  style: Pick<DateTextStyle, 'yearGrouping'>,
): string | null {
  try {
    const hit = cal.engine.yearsOfKcy(kcy).find((y) => y.era.id === age.eraId);
    return hit ? cal.engine.formatTable(hit.from, 1, style) : null;
  } catch {
    return null;
  }
}

/** A part's range words from its KCY bounds (`fromKcy` null: the age's first row's year, or `firstKcy`). */
export function rangeOf(
  cal: Calendar,
  age: Pick<AgeConfig, 'eraId'>,
  fromKcy: number,
  toKcy: number | null,
  style: Pick<DateTextStyle, 'yearGrouping'>,
): string {
  const first = yearText(cal, age, fromKcy, style) ?? `KCY ${fromKcy}`;
  const last = toKcy === null ? null : (yearText(cal, age, toKcy, style) ?? `KCY ${toKcy}`);
  return rangeWords(first, last);
}

/** The first year of an age's era as the tables write it (`4A 1`), or null when the era is not in the calendar. */
export function ageStartText(
  cal: Calendar,
  age: Pick<AgeConfig, 'eraId'>,
  style: Pick<DateTextStyle, 'yearGrouping'>,
): string | null {
  const era = cal.engine.eras.find((e) => e.id === age.eraId);
  if (!era) return null;
  try {
    return cal.engine.formatTable(era.startsAt, 1, style);
  } catch {
    return null;
  }
}

/** The first year (KCY) of an age's era, or null. */
export function ageStartKcy(cal: Calendar, age: Pick<AgeConfig, 'eraId'>): number | null {
  const era = cal.engine.eras.find((e) => e.id === age.eraId);
  return era ? cal.engine.eraKcyRange(era)[0] : null;
}

/**
 * A part's range read back from its words (`4A 1 to 4A 380`, `4A 381 onwards`): the KCY of its first and last years
 * (null last: open-ended), or null when either year cannot be read as a year of the calendar.
 */
export function parseRange(
  parser: DateParser,
  range: string,
  style?: DateTextStyle,
): { readonly fromKcy: number; readonly toKcy: number | null } | null {
  const t = range.replace(/\s+/g, ' ').trim();
  const open = /^(.+?) onwards$/i.exec(t);
  const closed = open ? null : /^(.+?) to (.+)$/i.exec(t);
  const year = (x: string): number | null => {
    try {
      const d = style ? parser.parse(x, style) : parser.parse(x);
      return d.detail === 1 ? d.kcy.start : null;
    } catch {
      return null;
    }
  };
  if (open) {
    const f = year(open[1]!);
    return f === null ? null : { fromKcy: f, toKcy: null };
  }
  if (closed) {
    const f = year(closed[1]!);
    const l = year(closed[2]!);
    return f === null || l === null || l < f ? null : { fromKcy: f, toKcy: l };
  }
  return null;
}

/**
 * A table document's name read as an age's table: `<Age> - Table` (range null) or `<Age> - Table (<range>)`; null when
 * it is not a table's name.
 */
export function readTableName(
  name: string,
  tableSuffix: string,
): { readonly age: string; readonly range: string | null } | null {
  const n = name.trim();
  const low = n.toLowerCase();
  const suf = tableSuffix.toLowerCase();
  if (low.endsWith(suf)) {
    const age = n.slice(0, n.length - tableSuffix.length).trim();
    return age ? { age, range: null } : null;
  }
  const m = /^(.*)\(([^()]+)\)$/.exec(n);
  if (!m) return null;
  const head = m[1]!.trimEnd();
  if (!head.toLowerCase().endsWith(suf.trimEnd())) return null;
  const age = head.slice(0, head.length - suf.trimEnd().length).trim();
  const range = m[2]!.trim();
  return age && range ? { age, range } : null;
}

/** A Main row's Age cell read as an age's part: `<Age>` (range null) or `<Age> (<range>)`. */
export function readMainLabel(label: string): { readonly age: string; readonly range: string | null } {
  const m = /^(.*\S)\s*\(([^()]+)\)$/.exec(label.trim());
  return m ? { age: m[1]!.trim(), range: m[2]!.trim() } : { age: label.trim(), range: null };
}

/** A part found by its document's name (the lookup), before the owner confirms it. */
export interface NamedPart<D> {
  readonly doc: D;
  readonly range: string | null;
  readonly fromKcy: number | null;
  readonly toKcy: number | null;
  /** The document is named `<Age> - Table` (no range): the age's first part, its range shown from its neighbours. */
  readonly plain: boolean;
}

/**
 * An age's parts from its table documents' names (the lookup): `<Age> - Table` alone is an age never split; parts named
 * `<Age> - Table (<range>)` are put in calendar order and must meet year to year, the last open-ended. A document still
 * named `<Age> - Table` beside ranged parts is the first part (a split between its last two steps). Null, with the
 * problem pushed, when they do not make a valid split.
 */
export function partsFromNames<D extends { readonly name: string }>(
  cal: Calendar,
  era: { readonly id: string } | null,
  tables: readonly { readonly doc: D; readonly range: string | null }[],
  c: { readonly style: { readonly date: DateTextStyle } },
  problems: string[],
): NamedPart<D>[] | null {
  const plain = tables.filter((t) => t.range === null);
  const ranged = tables.filter((t) => t.range !== null);
  if (ranged.length === 0)
    return plain.length === 1
      ? [{ doc: plain[0]!.doc, range: null, fromKcy: null, toKcy: null, plain: true }]
      : null;
  if (plain.length > 1) {
    problems.push(`Two documents are named “${plain[0]!.doc.name}”.`);
    return null;
  }
  const read: { doc: D; range: string; fromKcy: number; toKcy: number | null }[] = [];
  for (const t of ranged) {
    const r = parseRange(cal.parser, t.range!, c.style.date);
    if (!r) {
      problems.push(
        `“${t.doc.name}”: its range “${t.range}” is not two years of the calendar (write it as “4A 1 to 4A 380”, or “4A 381 onwards” for the last part).`,
      );
      return null;
    }
    read.push({ doc: t.doc, range: t.range!, ...r });
  }
  read.sort((a, b) => a.fromKcy - b.fromKcy);
  const words = (kcy: number) =>
    (era ? yearText(cal, { eraId: era.id }, kcy, c.style.date) : null) ?? `KCY ${kcy}`;
  const out: NamedPart<D>[] = [];
  if (plain.length === 1) {
    const to = read[0]!.fromKcy - 1;
    const first = (era ? ageStartText(cal, { eraId: era.id }, c.style.date) : null) ?? words(to);
    out.push({
      doc: plain[0]!.doc,
      range: rangeWords(first, words(to)),
      fromKcy: null,
      toKcy: to,
      plain: true,
    });
  }
  read.forEach((p, i) =>
    out.push({
      doc: p.doc,
      range: p.range,
      fromKcy: out.length === 0 && i === 0 ? null : p.fromKcy,
      toKcy: p.toKcy,
      plain: false,
    }),
  );
  for (let i = 0; i < out.length - 1; i++) {
    const a = out[i]!;
    const b = out[i + 1]!;
    if (a.toKcy === null || b.fromKcy === null || b.fromKcy !== a.toKcy + 1) {
      problems.push(
        `“${a.doc.name}” and “${b.doc.name}” do not meet year to year (each part starts the year after the one before ends).`,
      );
      return null;
    }
  }
  if (out[out.length - 1]!.toKcy !== null) {
    problems.push(`“${out[out.length - 1]!.doc.name}”: the last part is open-ended (“… onwards”).`);
    return null;
  }
  return out;
}

// ============================================================================================ size

/**
 * The size of a table document as LegendKeeper's limit applies to it (ADR 0090 decision 2): the UTF-8 bytes of its
 * blocks in the write shape, as a whole-document write (`replaceDocumentBlocks`) sends them, `{"blocks":[…]}`. The API
 * contract publishes no measure for `422 DOCUMENT_TOO_LARGE`; the one published limit is the 1 MB request body (`413`),
 * and a document's whole-document write is its blocks. Bytes, not characters: every non-ASCII character (`–`, `’`)
 * counts as LegendKeeper's body limit counts it.
 */
export function documentBytes(blocks: readonly unknown[]): number {
  return Buffer.byteLength(JSON.stringify({ blocks: blocksForWrite(blocks).blocks }), 'utf8');
}

/** A block's own share of the size (its write shape, as one element of `blocks`). */
export function blockBytes(block: unknown): number {
  return Buffer.byteLength(JSON.stringify(blocksForWrite([block]).blocks[0] ?? null), 'utf8');
}

/** Bytes as the dashboard shows them: `822.8 KB` (decimal thousands: KB here is 1,024 bytes, as the Settings page). */
export function kb(bytes: number): string {
  return `${(bytes / 1024).toLocaleString('en-GB', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} KB`;
}

// ============================================================================================ reading every part

/** One part as read: its blocks (null: not read), its table (null: none), its size. */
export interface PartRead {
  readonly part: AgePart;
  readonly index: number;
  readonly read: unknown;
  readonly blocks: readonly unknown[] | null;
  readonly table: AgeTable | null;
  readonly bytes: number | null;
  /** Why the part's table could not be used, or null. */
  readonly problem: string | null;
}

/** Every part of an age, read in order, and their rows together (each row knowing its part and document). */
export interface AgeParts {
  readonly age: AgeConfig;
  readonly parts: readonly PartRead[];
  /** Every readable part's rows, in calendar (part) order. */
  readonly rows: readonly AgeRow[];
  /** Whether every part was read and holds a table. */
  readonly complete: boolean;
}

export type PartsReader = (op: string, params: { path?: Record<string, string> }) => Promise<unknown>;

/** Reads every part of an age (one request a part). */
export async function readAgeParts(o: {
  readonly read: PartsReader;
  readonly resourceId: string;
  readonly age: AgeConfig;
  readonly parser: DateParser;
  readonly style?: DateTextStyle;
  readonly columns?: { event: string; date: string; kcy: string };
  /** Only these parts (by table document); default every part. */
  readonly only?: ReadonlySet<string>;
}): Promise<AgeParts> {
  const parts: PartRead[] = [];
  const rows: AgeRow[] = [];
  let complete = true;
  const ps = partsOf(o.age);
  for (let index = 0; index < ps.length; index++) {
    const part = ps[index]!;
    if (o.only && !o.only.has(part.tableDocumentId)) continue;
    const read = await o.read('getDocumentBlocks', {
      path: { resourceId: o.resourceId, documentId: part.tableDocumentId },
    });
    const blocks =
      read !== null && typeof read === 'object' && Array.isArray((read as { blocks?: unknown }).blocks)
        ? ((read as { blocks: unknown[] }).blocks as readonly unknown[])
        : null;
    const table = blocks
      ? readAgeTable(blocks, o.parser, o.style, o.columns, { documentId: part.tableDocumentId, part: index })
      : null;
    const label = part.range ? `${o.age.name} (${part.range})` : o.age.name;
    const problem = table
      ? null
      : noTableMessage(
          label,
          part.tableDocumentId,
          read,
          o.columns ?? { event: 'Historical Event', date: 'Date', kcy: 'KCY' },
        );
    if (!table) complete = false;
    else rows.push(...table.rows);
    parts.push({
      part,
      index,
      read,
      blocks,
      table,
      bytes: blocks ? documentBytes(blocks) : null,
      problem,
    });
  }
  return { age: o.age, parts, rows, complete };
}

/** The document a row is in (its part's; the age's first table for a row read before F15). */
export const rowDocument = (age: AgeConfig, row: Pick<AgeRow, 'documentId'>): string =>
  row.documentId ?? age.tableDocumentId;

/** A row named in messages: `row 12`, or `row 12 of the 4A 381 onwards part` for a split age. */
export function rowWords(age: AgeConfig, row: Pick<AgeRow, 'index' | 'documentId'>): string {
  const hit = partOfDocument(age, rowDocument(age, row));
  return hit?.part.range ? `row ${row.index + 1} of the ${hit.part.range} part` : `row ${row.index + 1}`;
}

/**
 * The age as ONE of its parts: its `tableDocumentId` and `mainRowId` the part's (every list of parts kept). The code
 * that writes one table (a row inserted, moved, deleted; a count; an event's link) works on such a view, and a row read
 * from that one document belongs to it.
 */
export function partView(age: AgeConfig, part: AgePart): AgeConfig {
  return {
    ...age,
    tableDocumentId: part.tableDocumentId,
    mainRowId: part.mainRowId,
    parts: partsOf(age),
  };
}

/** The view of the part a row's start year belongs to (the age's own first part for a row that cannot be read). */
export function viewForKcy(age: AgeConfig, kcy: number | null): AgeConfig {
  return kcy === null ? partView(age, partsOf(age)[0]!) : partView(age, partForKcy(age, kcy));
}

/** The part of a view (the part whose table document it writes). */
export const viewPart = (view: AgeConfig): AgePart =>
  partOfDocument(view, view.tableDocumentId)?.part ?? partsOf(view)[0]!;
