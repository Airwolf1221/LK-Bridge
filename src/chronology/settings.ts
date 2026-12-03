/**
 * The chronology's settings per project (v2 D1, PLAN-v2 4.9, ADR 0038), stored in the project's settings under
 * `chronology`, found by naming convention, shown on the dashboard and confirmed by the owner (as C2c confirms the
 * lifecycle indexes). Until confirmed, every chronology tool refuses.
 *
 * What is confirmed: the chronology resource, its calendar, its Main document (and the Main table's row of each age),
 * and per age (each an era of the calendar, by name) its table document, its timeline document and that timeline's one
 * lane. Also how the tables write dates and KCY values, learned from the real rows (never invented).
 */
import * as z from 'zod';
import {
  DEFAULT_DATE_STYLE,
  DEFAULT_KCY_STYLE,
  type DateTextStyle,
  type KcyStyle,
} from '../calendar/index.js';
import { AGE_COLUMNS, MAIN_COLUMNS } from './table.js';

const id = z.string().min(1).max(64);
const text = (max: number) => z.string().trim().min(1).max(max);

/**
 * v3 F15 (ADR 0090): one table document of an age split into parts. Its rows are those whose start year (KCY) lies in
 * `[fromKcy, toKcy]`; the first part's `fromKcy` and the last part's `toKcy` are null (the age's start, open-ended).
 * `range` is the part's whole-year range as its names write it (`4A 1 to 4A 380`, `4A 381 onwards`).
 */
const partSchema = z
  .object({
    tableDocumentId: id,
    mainRowId: id,
    fromKcy: z.number().int().nullable(),
    toKcy: z.number().int().nullable(),
    range: z.string().trim().min(1).max(200),
  })
  .strict();

const ageSchema = z
  .object({
    /** The age's name (an era name of the calendar, the Main table's Age cell, the start of the document names). */
    name: text(200),
    /** The calendar era it is. */
    eraId: id,
    tableDocumentId: id,
    timelineDocumentId: id,
    laneId: id,
    laneName: z.string().max(500),
    /** The Main table's row of this age (its block id). */
    mainRowId: id,
    /**
     * v3 F15 (ADR 0090): an age split into parts, in calendar order (two or more). Absent: one table, `tableDocumentId`
     * and `mainRowId` (the stored form before F15, and every age never split). When present, `tableDocumentId` and
     * `mainRowId` are the first part's.
     */
    parts: z.array(partSchema).min(2).max(50).optional(),
  })
  .strict()
  .superRefine((a, ctx) => {
    if (!a.parts) return;
    const p = a.parts;
    const problem = partsProblem(p);
    if (problem) ctx.addIssue({ code: 'custom', path: ['parts'], message: problem });
    else if (p[0]!.tableDocumentId !== a.tableDocumentId || p[0]!.mainRowId !== a.mainRowId)
      ctx.addIssue({
        code: 'custom',
        path: ['parts'],
        message: 'the first part must be the age’s own table document and Main row',
      });
  });

/**
 * v3 F15 (ADR 0090): why a list of parts is not a valid split, or null: the first part starts with the age (no
 * `fromKcy`), the last is open (no `toKcy`), each next part starts the year after the previous one ends, no two parts
 * share a table document or a Main row.
 */
export function partsProblem(
  p: readonly {
    tableDocumentId: string;
    mainRowId: string;
    fromKcy: number | null;
    toKcy: number | null;
  }[],
): string | null {
  if (p.length === 0) return 'an age has at least one part';
  if (p[0]!.fromKcy !== null) return 'the first part starts with the age (no fromKcy)';
  if (p[p.length - 1]!.toKcy !== null) return 'the last part is open-ended (no toKcy)';
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i]!;
    const b = p[i + 1]!;
    if (a.toKcy === null || b.fromKcy === null) return `part ${i + 1} and part ${i + 2} must meet at a year`;
    if (b.fromKcy !== a.toKcy + 1)
      return `part ${i + 2} must start the year after part ${i + 1} ends (no gap, no overlap)`;
    if (a.fromKcy !== null && a.toKcy < a.fromKcy) return `part ${i + 1} ends before it starts`;
  }
  if (new Set(p.map((x) => x.tableDocumentId)).size !== p.length) return 'two parts share a table document';
  if (new Set(p.map((x) => x.mainRowId)).size !== p.length) return 'two parts share a Main row';
  return null;
}

export const chronologySchema = z
  .object({
    resourceId: id.nullable().optional(),
    calendarId: id.nullable().optional(),
    mainDocumentId: id.nullable().optional(),
    ages: z.array(ageSchema).max(100).optional(),
    style: z
      .object({
        date: z
          .object({ rangeSeparator: z.string().min(1).max(10), yearGrouping: z.string().max(1) })
          .strict(),
        kcy: z
          .object({
            grouping: z.string().max(1),
            minus: z.string().min(1).max(1),
            rangeSeparator: z.string().min(1).max(10),
            sameYearRange: z.enum(['single', 'range']),
          })
          .strict(),
      })
      .strict()
      .optional(),
    /** The names the lookup goes by (the owner's conventions). */
    names: z
      .object({
        resource: text(200),
        mainDocument: text(200),
        // Not trimmed: a suffix is matched with its spaces (` - Table`).
        tableSuffix: z.string().min(1).max(100),
        timelineSuffix: z.string().min(1).max(100),
        laneName: text(200),
      })
      .strict()
      .optional(),
    columns: z
      .object({
        event: text(100),
        date: text(100),
        kcy: text(100),
        age: text(100),
        count: text(100),
        table: text(100),
        timeline: text(100),
      })
      .strict()
      .optional(),
    confirmed: z.boolean().optional(),
    confirmedAt: z.number().optional(),
  })
  .strict();

export type StoredChronology = z.infer<typeof chronologySchema>;
export type StoredAge = z.infer<typeof ageSchema>;

/** v3 F15 (ADR 0090): one table document of an age (an age never split has one, with no range). */
export interface AgePart {
  readonly tableDocumentId: string;
  readonly mainRowId: string;
  /** The first year (KCY) whose rows the part holds; null: from the age's start. */
  readonly fromKcy: number | null;
  /** The last year (KCY) whose rows the part holds; null: open-ended (the last part). */
  readonly toKcy: number | null;
  /** The part's range as its names write it (`4A 1 to 4A 380`, `4A 381 onwards`); null: the age was never split. */
  readonly range: string | null;
}

export interface AgeConfig {
  readonly name: string;
  readonly eraId: string;
  /** The first part's table document (the only one of an age never split). */
  readonly tableDocumentId: string;
  readonly timelineDocumentId: string;
  readonly laneId: string;
  readonly laneName: string;
  /** The first part's Main row. */
  readonly mainRowId: string;
  /**
   * v3 F15 (ADR 0090): the age's table documents in calendar order, always at least one (an age never split: one part,
   * its `tableDocumentId` and `mainRowId`, no range). Every path that reads or writes rows goes through them.
   */
  readonly parts?: readonly AgePart[];
}

export interface ChronologyConfig {
  readonly resourceId: string | null;
  readonly calendarId: string | null;
  readonly mainDocumentId: string | null;
  readonly ages: readonly AgeConfig[];
  readonly style: { readonly date: DateTextStyle; readonly kcy: KcyStyle };
  readonly names: {
    readonly resource: string;
    readonly mainDocument: string;
    readonly tableSuffix: string;
    readonly timelineSuffix: string;
    readonly laneName: string;
  };
  readonly columns: {
    readonly event: string;
    readonly date: string;
    readonly kcy: string;
    readonly age: string;
    readonly count: string;
    readonly table: string;
    readonly timeline: string;
  };
  readonly confirmed: boolean;
  readonly confirmedAt: number | null;
  /** Why the stored value could not be used (the defaults then apply, unconfirmed), or null. */
  readonly problem: string | null;
}

/** The owner's conventions (PLAN-v2 section 2): the names on the test world and Arkona. */
export const DEFAULT_CHRONOLOGY: Omit<ChronologyConfig, 'problem'> = Object.freeze({
  resourceId: null,
  calendarId: null,
  mainDocumentId: null,
  ages: [],
  style: { date: DEFAULT_DATE_STYLE, kcy: DEFAULT_KCY_STYLE },
  names: {
    resource: 'Universal Chronology',
    mainDocument: 'Main',
    tableSuffix: ' - Table',
    timelineSuffix: ' - Timeline',
    laneName: 'Historical Events',
  },
  columns: { ...AGE_COLUMNS, ...MAIN_COLUMNS },
  confirmed: false,
  confirmedAt: null,
});

/** The configuration from a project's stored settings (defaults where absent; the defaults, unconfirmed, if invalid). */
export function chronologyConfigFrom(stored: unknown): ChronologyConfig {
  if (stored === undefined || stored === null) return { ...DEFAULT_CHRONOLOGY, problem: null };
  const r = chronologySchema.safeParse(stored);
  if (!r.success) {
    return {
      ...DEFAULT_CHRONOLOGY,
      problem: `The stored chronology settings are not valid (${r.error.issues
        .slice(0, 2)
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}); they must be confirmed again.`,
    };
  }
  const s = r.data;
  return {
    resourceId: s.resourceId ?? null,
    calendarId: s.calendarId ?? null,
    mainDocumentId: s.mainDocumentId ?? null,
    ages: (s.ages ?? []).map(normaliseAge),
    style: s.style ?? DEFAULT_CHRONOLOGY.style,
    names: s.names ?? DEFAULT_CHRONOLOGY.names,
    columns: s.columns ?? DEFAULT_CHRONOLOGY.columns,
    confirmed: s.confirmed === true,
    confirmedAt: s.confirmedAt ?? null,
    problem: null,
  };
}

/**
 * v3 F15 (ADR 0090): an age with its parts always listed (the backward-compatible reading: an age stored before F15,
 * or never split, is one part, today's table document and Main row).
 */
export function normaliseAge(
  a: Omit<AgeConfig, 'parts'> & { readonly parts?: readonly AgePart[] | undefined },
): AgeConfig {
  const parts: AgePart[] =
    a.parts && a.parts.length > 0
      ? a.parts.map((p) => ({ ...p }))
      : [
          {
            tableDocumentId: a.tableDocumentId,
            mainRowId: a.mainRowId,
            fromKcy: null,
            toKcy: null,
            range: null,
          },
        ];
  return { ...a, tableDocumentId: parts[0]!.tableDocumentId, mainRowId: parts[0]!.mainRowId, parts };
}

/** v3 F15: an age's stored form (no `parts` for an age of one part: exactly the form before F15). */
export function storedAge(a: AgeConfig): StoredAge {
  const { parts, ...rest } = a;
  const ps = parts ?? [];
  if (ps.length <= 1) return { ...rest };
  return {
    ...rest,
    tableDocumentId: ps[0]!.tableDocumentId,
    mainRowId: ps[0]!.mainRowId,
    parts: ps.map((p) => ({
      tableDocumentId: p.tableDocumentId,
      mainRowId: p.mainRowId,
      fromKcy: p.fromKcy,
      toKcy: p.toKcy,
      range: p.range ?? '',
    })),
  };
}

/** The stored form of a configuration. */
export function storedFrom(c: Omit<ChronologyConfig, 'problem'>): StoredChronology {
  return {
    resourceId: c.resourceId,
    calendarId: c.calendarId,
    mainDocumentId: c.mainDocumentId,
    ages: c.ages.map(storedAge),
    style: { date: { ...c.style.date }, kcy: { ...c.style.kcy } },
    names: { ...c.names },
    columns: { ...c.columns },
    confirmed: c.confirmed,
    ...(c.confirmedAt !== null ? { confirmedAt: c.confirmedAt } : {}),
  };
}
