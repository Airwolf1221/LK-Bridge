/**
 * v3 F14 (ADR 0084, Part B, D2 to D5): the chronology PROSE check. After a calendar migration (the owner compressed the
 * Archon, First and Second Arkonan Ages, 28 to 29 November 2026) the chronology's tables are right, but the prose across
 * Main CANON still holds obsolete KCYs, old Age-relative dates and durations that may have changed. This finds them
 * WITHOUT a LegendKeeper request: the text is the appraisal's full-text index (every block and sidebar field of the
 * snapshots, with its document, block, section and lifecycle), dates are read by the calendar engine and the structural
 * reader, and the old-to-new evidence is the stored migration map (src/chronology/migration-map.ts). Its findings live
 * in the audit store (a check converts them, as `checks/consistency.ts` does), so no maintenance work ever again
 * depends on a conversation surviving to the end.
 *
 * Scope (D2): current Main CANON only, by the appraisal's own labels: the Universal Chronology page itself, the Legacy
 * Canon Archive and the Design References, Working and Archived pages, AU and non-current continuities, sections and
 * table rows marked non-current (ADR 0064's rule F) and pages outside the AI REPOSITORY are left out, each counted with
 * its reason.
 *
 * Classification (D4), in this order, every finding with its evidence (row ids, old and new text, the map, its
 * snapshots):
 *
 * 1. `chronology_prose_kcy`: a KCY mention the engine contradicts (the nearest readable date of its sentence), or, with
 *    no readable date, a value outside the calendar's KCY range that every old row of that value maps to one new KCY.
 * 2. `chronology_prose_old_date`: a date whose structural key every old row of the map held, no current row holds, and
 *    whose old rows all land on one new key at the mention's own precision.
 * 3. `chronology_prose_review`: for the author's judgement, with suggestions as text, never an edit.
 * 4. `chronology_prose_unreadable`: date-shaped text neither reader reads, or a fixable mention not in one text run.
 */
import type { Db } from '../db/open.js';
import {
  formatKcy,
  readDateShape,
  rewriteShape,
  shapeKey,
  compareShapeEnds,
  type Calendar,
  type DateShape,
  type DateTextStyle,
  type KcyStyle,
  type KcyValue,
  type ShapeEnd,
  type ShapePrecision,
} from '../calendar/index.js';
import { dateShapedStarts, readLeading, type DateReading } from '../consistency/dates.js';
import { isNonCurrent, sentenceSpans } from '../consistency/extract.js';
import { insideQuotes } from '../packs/rename/text.js';
import { Slicer } from '../observability/slices.js';
import { locate, occurrences, oneRun, partsOf, type RunsPart } from '../text/runs.js';
import type { PageReader } from '../appraisal/reader.js';
import type { OverlayPage } from '../appraisal/overlay.js';
import { lifecycleFrom } from '../lifecycle/settings.js';
import { nameKey } from '../tree/classify.js';
import {
  dateChanged,
  type KeyHit,
  type MapLookups,
  type MigrationMaps,
  type StoredMap,
} from './migration-map.js';
import type { ChronologyConfig } from './settings.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const PROSE_CODES = [
  'chronology_prose_kcy',
  'chronology_prose_old_date',
  'chronology_prose_review',
  'chronology_prose_unreadable',
] as const;
export type ProseCode = (typeof PROSE_CODES)[number];
export const PROSE_FIXABLE: ReadonlySet<string> = new Set([
  'chronology_prose_kcy',
  'chronology_prose_old_date',
]);

/** `CHRONOLOGY_PROSE_DURATION_MIN_YEARS`' default: durations and ages at or above it are listed for review. */
export const DEFAULT_PROSE_DURATION_MIN_YEARS = 1000;

/** Where a mention stands: a block of a document, or a sidebar field. */
export interface ProseUnit {
  readonly documentId: string | null;
  readonly blockId: string | null;
  /** A sidebar field's key (`Temporal Scope`); null for a block. */
  readonly field: string | null;
  readonly kind: 'text' | 'heading' | 'row' | 'fact';
  readonly section: string | null;
}

/** One finding of the prose check, as the audits receive it. */
export interface ProseItem {
  readonly code: ProseCode;
  readonly pageId: string;
  readonly unit: ProseUnit;
  /** The mention's exact text, its offset in the unit's placed text and its occurrence among identical whole texts. */
  readonly text: string;
  readonly offset: number;
  readonly occurrence: number;
  /** The finding's stable key (with the page, document and block): the field, the normalised text, the occurrence. */
  readonly key: string;
  readonly message: string;
  /** The replacement (a fixable finding only). */
  readonly to: string | null;
  readonly evidence: Readonly<Record<string, unknown>>;
}

/** Why a page or a unit is out of scope, as coverage counts it. */
export type ExclusionReason =
  | 'chronology page'
  | 'Legacy Canon Archive'
  | 'Design References'
  | 'Working'
  | 'Archived'
  | 'AU continuity'
  | 'non-current continuity'
  | 'outside the AI REPOSITORY';

export interface ProseCoverage {
  readonly snapshot: { readonly id: string; readonly takenAt: number; readonly ageMs: number } | null;
  readonly map: {
    readonly id: string;
    readonly beforeSnapshotId: string;
    readonly nowSnapshotId: string;
    readonly previousMapId: string | null;
  } | null;
  readonly pagesInScope: number;
  readonly pagesScanned: number;
  readonly units: number;
  readonly excluded: Readonly<Record<string, number>>;
  /** Units left out inside in-scope pages: sections and table rows marked non-current. */
  readonly unitsExcluded: Readonly<Record<string, number>>;
  /** In-scope pages some piece of which the snapshot could not give (a failed read): listed, never guessed. */
  readonly missing: readonly {
    readonly id: string;
    readonly name: string;
    readonly pieces: readonly string[];
  }[];
  readonly counts: Readonly<Record<string, number>>;
  readonly durationMinYears: number;
  /** Rules that did not run, in words (no map: the old-date rules). */
  readonly notes: readonly string[];
}

export interface ProseResult {
  readonly items: readonly ProseItem[];
  readonly coverage: ProseCoverage;
  readonly summary: string;
}

export interface ProseRun extends ProseResult {
  readonly id: number;
  readonly trigger: string;
  readonly startedAt: number;
  readonly finishedAt: number;
}

export interface ProseDeps {
  readonly db: Db;
  readonly maps: MigrationMaps;
  readonly reader: (projectId: string) => Promise<{
    readonly reader: PageReader;
    readonly state: {
      readonly rootId: string | null;
      readonly newestSnapshotId: string;
      readonly newestTakenAt: number;
    };
  }>;
  readonly chronology: {
    config(projectId: string): ChronologyConfig;
    calendar(projectId: string): Calendar | null;
  };
  readonly projectSettings: (projectId: string) => Readonly<Record<string, unknown>>;
  /** The pack's non-current markers (ADR 0064 rule F); null: none. */
  readonly nonCurrentMarkers: (projectId: string) => readonly string[] | null;
  /** The Narratives indexes (their pages are scanned but never fixed); null or empty: none. */
  readonly narrativeRoots: (projectId: string) => readonly string[] | null;
  /** `CHRONOLOGY_PROSE_DURATION_MIN_YEARS`, read on each run. */
  readonly durationMinYears: () => number;
  readonly piece: (sha256: string) => Promise<unknown>;
  readonly now: () => number;
}

// ============================================================================================ mentions

interface DateMention {
  readonly kind: 'date';
  readonly at: number;
  readonly text: string;
  readonly shape: DateShape | null;
  readonly reading: DateReading | null;
  readonly reason: string | null;
}

interface KcyMention {
  readonly kind: 'kcy';
  readonly at: number;
  /** The number (or range) core only: what a fix replaces. */
  readonly text: string;
  /** The whole mention as written (`(1,250,446 KCY)` less its brackets: `1,250,446 KCY`). */
  readonly whole: string;
  readonly value: KcyValue;
  readonly grouping: string;
  readonly minus: string | null;
  readonly separator: string | null;
}

interface DurationMention {
  readonly kind: 'duration';
  readonly at: number;
  readonly text: string;
  readonly years: number;
}

const NUM = String.raw`\d{1,3}(?:,\d{3})+|\d+`;
const SIGN = String.raw`(?:(?<=^|[\s(\[])([-−–])(?=\d))?`;
const RANGE = String.raw`(?:(\s*(?:[-–—]|to)\s*)([-−–](?=\d))?(${NUM}))?`;
/** `1,250,446 KCY`, `(1,250,926 - 1,250,931 KCY)`: the number before the word. */
const KCY_AFTER = new RegExp(String.raw`(?<![\p{L}\p{N},.])${SIGN}(${NUM})${RANGE}(\s*KCY\b)`, 'gu');
/** `KCY 568,429`, `KCY -1,988,119`: the word before the number. */
const KCY_BEFORE = new RegExp(String.raw`\bKCY\s*(?:([-−–])(?=\d))?(${NUM})${RANGE}(?![\p{N}]|,\d)`, 'gu');
const DURATION = new RegExp(
  String.raw`(?<![\p{L}\p{N},.])(${NUM})(?:\s+|-)(years?|centuries|century|millennia|millennium)(\s+old)?\b`,
  'giu',
);

const num = (s: string) => Number(s.replace(/,/g, ''));

function kcyMentions(text: string): KcyMention[] {
  const out: KcyMention[] = [];
  for (const m of text.matchAll(KCY_AFTER)) {
    const sign = m[1];
    const core = `${sign ?? ''}${m[2]!}${m[3] !== undefined ? `${m[3]}${m[4] ?? ''}${m[5]!}` : ''}`;
    const at = m.index + m[0].indexOf(core);
    out.push(kcyOf(at, core, `${core}${m[6]!}`, sign, m[2]!, m[3], m[4], m[5]));
  }
  for (const m of text.matchAll(KCY_BEFORE)) {
    const sign = m[1];
    const core = `${sign ?? ''}${m[2]!}${m[3] !== undefined ? `${m[3]}${m[4] ?? ''}${m[5]!}` : ''}`;
    const at = m.index + m[0].lastIndexOf(core);
    if (out.some((k) => k.at === at)) continue;
    out.push(kcyOf(at, core, m[0], sign, m[2]!, m[3], m[4], m[5]));
  }
  return out.sort((a, b) => a.at - b.at);
}

function kcyOf(
  at: number,
  core: string,
  whole: string,
  sign: string | undefined,
  a: string,
  sep: string | undefined,
  sign2: string | undefined,
  b: string | undefined,
): KcyMention {
  const v1 = sign ? -num(a) : num(a);
  const v2 = b !== undefined ? (sign2 ? -num(b) : num(b)) : null;
  const long = [a, b].find((x) => x !== undefined && x.replace(/,/g, '').length >= 4);
  return {
    kind: 'kcy',
    at,
    text: core,
    whole,
    value: { start: v1, end: v2 },
    grouping: long === undefined ? ',' : long.includes(',') ? ',' : '',
    minus: sign ?? sign2 ?? null,
    separator: sep ?? null,
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const YEARLESS = new WeakMap<Calendar, RegExp>();

/**
 * v3 F14.1: the length of the month and day (or day range) a text begins with when no year or era follows it
 * (`Sarias 25th of the same year`, `Camue 1st the`, `approximately Azah 24th`, `Kumikas 19th–25th`), else null. The
 * migration changed years only, never months or days, so such a date can never be obsolete: it is no finding. A month
 * with a number too large for a day (`Selaphos 636`: a year missing its era) or a day followed by a year or an era the
 * calendar does not hold (`Pahan 1st, 3E 139`) is not yearless.
 */
function yearlessLength(cal: Calendar, rest: string): number | null {
  let re = YEARLESS.get(cal);
  if (!re) {
    const months = cal.engine.definition.months
      .map((m) => m.name)
      .sort((a, b) => b.length - a.length)
      .map(escapeRe)
      .join('|');
    const day = String.raw`(\d{1,3})(?:st|nd|rd|th)?(?![\p{L}\p{N}])`;
    re = new RegExp(
      String.raw`^(?:(?:c\.|ca\.|circa|approx\.|approximately|about|around)\s*)?(${months})\s+${day}(?:\s*(?:[-–—]|to)\s*(?:(${months})\s+)?${day})?`,
      'iu',
    );
    YEARLESS.set(cal, re);
  }
  const m = re.exec(rest);
  if (!m) return null;
  const maxDays = Math.max(...cal.engine.definition.months.map((x) => x.length));
  if (Number(m[2]) > maxDays || (m[4] !== undefined && Number(m[4]) > maxDays)) return null;
  // A year (grouped or not), or an era-like word and a number, after the day: the date has a year.
  if (/^\s*,?\s*(?:(?:of|in)\s+)?(?:[\p{Lu}\d][\p{L}\d]{0,3}\s+)?\d/u.test(rest.slice(m[0].length)))
    return null;
  return m[0].length;
}

function dateMentions(cal: Calendar, text: string, style: DateTextStyle): DateMention[] {
  const out: DateMention[] = [];
  let until = -1;
  for (const at of dateShapedStarts(cal, text)) {
    if (at < until) continue;
    const rest = text.slice(at);
    const shape = readDateShape(cal.parser, rest);
    // v3 F14.1: a comma the form needs, left out (`Camue 20th 4A 90`): the engine reads the date with it put back. A
    // compressed range in a sentence (`Kumikas 19th–25th, 3A 246.`) the engine reads only on its own: the structural
    // reader's text is read once more, exactly.
    const r0 = readLeading(cal, shape?.canonical ?? rest, style);
    const r = !r0.ok && shape ? readLeading(cal, shape.canonical ?? shape.text, style) : r0;
    const reading = r.ok ? r.reading : null;
    const t = shape?.text ?? reading?.text ?? null;
    if (t === null) {
      const yearless = yearlessLength(cal, rest);
      if (yearless !== null) {
        until = at + yearless;
        continue;
      }
      // The date-shaped text: its first word and the number after it (`4A 1,23`), never the words after them.
      const clip = (/^\S+\s+\d(?:[\d,.]*\d)?(?:st|nd|rd|th)?/u.exec(rest)?.[0] ?? rest.slice(0, 40)).trim();
      out.push({
        kind: 'date',
        at,
        text: clip,
        shape: null,
        reading: null,
        reason: r.ok ? 'not a date of the calendar' : r.reason,
      });
      until = at + Math.max(1, clip.length);
      continue;
    }
    out.push({ kind: 'date', at, text: t, shape, reading, reason: null });
    until = at + t.length;
  }
  return out;
}

function durationMentions(text: string, taken: readonly { at: number; len: number }[]): DurationMention[] {
  const out: DurationMention[] = [];
  for (const m of text.matchAll(DURATION)) {
    if (taken.some((t) => m.index < t.at + t.len && t.at < m.index + m[0].length)) continue;
    const n = num(m[1]!);
    const unit = m[2]!.toLowerCase();
    const years = unit.startsWith('centur') ? n * 100 : unit.startsWith('millenn') ? n * 1000 : n;
    out.push({ kind: 'duration', at: m.index, text: m[0], years });
  }
  return out;
}

// ============================================================================================ classification

/** An end's key at a precision no finer than it is written. */
const keyAt = (e: ShapeEnd, p: ShapePrecision) => shapeKey(e, p);

const truncate = (e: ShapeEnd, p: ShapePrecision): ShapeEnd => ({
  ...e,
  month: p === 'year' ? null : e.month,
  day: p === 'day' ? e.day : null,
});

type EndVerdict =
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'none' }
  | { readonly kind: 'obsolete'; readonly to: ShapeEnd; readonly rows: readonly KeyHit[] }
  | { readonly kind: 'several'; readonly rows: readonly KeyHit[]; readonly targets: readonly string[] }
  | { readonly kind: 'both'; readonly old: readonly KeyHit[]; readonly now: readonly KeyHit[] };

const newEndOf = (h: KeyHit): ShapeEnd | null => {
  const s = h.row.newShape;
  if (!s || h.row.newDateText === null) return null;
  return h.end === 'end' ? (s.end ?? s.start) : s.start;
};

const oldEndOf = (h: KeyHit): ShapeEnd | null => {
  const s = h.row.oldShape;
  if (!s || h.row.oldDateText === null) return null;
  return h.end === 'end' ? (s.end ?? s.start) : s.start;
};

const FINENESS: Readonly<Record<ShapePrecision, number>> = { year: 1, month: 2, day: 3 };
const endPrecision = (e: ShapeEnd): ShapePrecision =>
  e.month === null ? 'year' : e.day === null ? 'month' : 'day';
const coarsest = (...ps: ShapePrecision[]): ShapePrecision =>
  ps.reduce((a, b) => (FINENESS[b] < FINENESS[a] ? b : a));

/**
 * v3 F14.1: a row's end moved at a mention's precision: its old and new end differ at the coarsest of that precision
 * and the precisions the two ends are written at. A refinement inside the same year (`Isar - Selaphos, 4A 566` →
 * `Isar 15th - Selaphos 10th, 4A 566`) has not moved at year or month precision; a row deleted (or unreadable) has not
 * moved.
 */
function movedAt(h: KeyHit, p: ShapePrecision): boolean {
  const o = oldEndOf(h);
  const n = newEndOf(h);
  if (!o || !n) return false;
  const q = coarsest(p, endPrecision(o), endPrecision(n));
  return shapeKey(o, q) !== shapeKey(n, q);
}

function judgeEnd(e: ShapeEnd, p: ShapePrecision, look: MapLookups): EndVerdict {
  const k = keyAt(e, p);
  const old = look.byOldKey.get(k) ?? [];
  const now = look.byNewKey.get(k) ?? [];
  if (old.length === 0) return now.length > 0 ? { kind: 'unchanged' } : { kind: 'none' };
  if (now.length > 0) {
    // v3 F14.1: ambiguous only when an old row of the key moved to another key at the mention's precision while a
    // current row holds it. Rows unchanged at that precision (a refinement within the year), and rows deleted, say
    // nothing: the current row's reading stands (the Third, Fourth and Fifth Ages).
    const moved = old.filter((h) => movedAt(h, p));
    return moved.length === 0 ? { kind: 'unchanged' } : { kind: 'both', old: moved, now };
  }
  const targets = new Map<string, ShapeEnd | null>();
  for (const h of old) {
    const n = newEndOf(h);
    targets.set(n ? keyAt(n, p) : `(row ${h.row.rowId} is gone)`, n ? truncate(n, p) : null);
  }
  if (targets.size === 1 && old.every((h) => dateChanged(h.row))) {
    const to = [...targets.values()][0];
    if (to) return { kind: 'obsolete', to, rows: old };
  }
  return { kind: 'several', rows: old, targets: [...targets.keys()] };
}

/** The old rows either side of an end that no row holds (the interval it lies in), or null. */
function bounding(e: ShapeEnd, look: MapLookups): { before: KeyHit; after: KeyHit } | null {
  let before: KeyHit | null = null;
  let after: KeyHit | null = null;
  for (const h of look.oldOrder) {
    const c = compareShapeEnds(h.row.oldShape!.start, e);
    if (c < 0) before = h;
    else if (c > 0) {
      after = h;
      break;
    }
  }
  // An interval of the same age only: a gap between two eras' rows (the Archon Age's last row and a later age's first)
  // says nothing about the dates in it.
  return before &&
    after &&
    before.row.oldShape!.start.era === e.era &&
    after.row.oldShape!.start.era === e.era
    ? { before, after }
    : null;
}

/** v3 F14.1: the eras the migration compressed: those with a map row whose year moved (its start or its end). */
interface CompressedEras {
  readonly indexes: ReadonlySet<number>;
  /** Their abbreviations, in calendar order (for the note). */
  readonly abbrs: readonly string[];
}

function compressedEras(look: MapLookups): CompressedEras {
  const eras = new Map<number, string>();
  for (const h of look.oldOrder) {
    for (const end of ['start', 'end'] as const) {
      const hit: KeyHit = { row: h.row, end };
      const o = oldEndOf(hit);
      if (o && movedAt(hit, 'year')) eras.set(o.eraIndex, o.era);
    }
  }
  const order = [...eras.keys()].sort((a, b) => a - b);
  return { indexes: new Set(order), abbrs: order.map((i) => eras.get(i)!) };
}

/**
 * v3 F14.1: a Temporal Scope reaches into a compressed age: the eras it names (by abbreviation or by name, as words),
 * and every era between the first and the last of them, include one.
 */
function scopeReaches(cal: Calendar, text: string, compressed: CompressedEras): boolean {
  if (compressed.indexes.size === 0) return false;
  const t = text.normalize('NFKC');
  const named: number[] = [];
  for (const e of cal.engine.eras) {
    const words = [e.abbr, e.name].filter((w) => w.trim() !== '').map(escapeRe);
    if (words.length === 0) continue;
    if (new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${words.join('|')})(?![\p{L}\p{N}])`, 'iu').test(t))
      named.push(e.index);
  }
  if (named.length === 0) return false;
  const lo = Math.min(...named);
  const hi = Math.max(...named);
  return [...compressed.indexes].some((i) => i >= lo && i <= hi);
}

const rowView = (h: KeyHit) => ({
  rowId: h.row.rowId,
  age: h.row.age,
  old: h.row.oldDateText,
  new: h.row.newDateText,
  event: (h.row.newDescription ?? h.row.oldDescription ?? '').slice(0, 120),
});

const clip = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const normText = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** The KCY style a target is written in: the original's grouping, minus and range separator, the confirmed rest. */
function styleFor(m: KcyMention, base: KcyStyle): KcyStyle {
  return {
    grouping: m.grouping,
    minus: m.minus ?? base.minus,
    rangeSeparator: m.separator ?? base.rangeSeparator,
    sameYearRange: base.sameYearRange,
  };
}

const sameKcy = (a: KcyValue, b: KcyValue) =>
  a.start === b.start && (a.end ?? a.start) === (b.end ?? b.start);

// ============================================================================================ the service

export class ChronologyProse {
  private readonly running = new Map<string, Promise<ProseRun>>();

  constructor(private readonly d: ProseDeps) {}

  /** The newest run of a project (the Chronology panel and the audit run summary). */
  lastRun(projectId: string): ProseRun | null {
    const r = this.d.db
      .prepare('SELECT * FROM chronology_prose_runs WHERE project_id = ? ORDER BY id DESC LIMIT 1')
      .get(projectId) as Obj | undefined;
    if (!r) return null;
    const coverage = JSON.parse(String(r.coverage)) as ProseCoverage;
    return {
      id: Number(r.id),
      trigger: String(r.trigger),
      items: [],
      coverage,
      summary: String(r.summary),
      startedAt: Number(r.started_at),
      finishedAt: Number(r.finished_at),
    };
  }

  isRunning(projectId: string): boolean {
    return this.running.has(projectId);
  }

  /** One run, recorded (one at a time per project: a second call while one runs gets the same run). */
  run(projectId: string, trigger: string): Promise<ProseRun> {
    const cur = this.running.get(projectId);
    if (cur) return cur;
    const p = (async () => {
      const startedAt = this.d.now();
      const r = await this.compute(projectId);
      const finishedAt = this.d.now();
      const map = r.coverage.map;
      const row = this.d.db
        .prepare(
          `INSERT INTO chronology_prose_runs (project_id, trigger, map_id, snapshot_id, snapshot_taken_at, coverage, counts,
             summary, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          projectId,
          trigger,
          map?.id ?? null,
          r.coverage.snapshot?.id ?? null,
          r.coverage.snapshot?.takenAt ?? null,
          JSON.stringify(r.coverage),
          JSON.stringify(r.coverage.counts),
          r.summary,
          startedAt,
          finishedAt,
        );
      return { ...r, id: Number(row.lastInsertRowid), trigger, startedAt, finishedAt };
    })().finally(() => this.running.delete(projectId));
    this.running.set(projectId, p);
    return p;
  }

  /** The findings and coverage, from the full-text index and the active map. Free: no LegendKeeper request. */
  async compute(projectId: string): Promise<ProseResult> {
    const config = this.d.chronology.config(projectId);
    const cal = this.d.chronology.calendar(projectId);
    const durationMin = this.d.durationMinYears();
    const notes: string[] = [];
    const emptyCoverage = (why: string): ProseResult => {
      const coverage: ProseCoverage = {
        snapshot: null,
        map: null,
        pagesInScope: 0,
        pagesScanned: 0,
        units: 0,
        excluded: {},
        unitsExcluded: {},
        missing: [],
        counts: {},
        durationMinYears: durationMin,
        notes: [why],
      };
      return { items: [], coverage, summary: `The chronology prose check did not run: ${why}` };
    };
    if (!cal)
      return emptyCoverage(
        'the chronology’s calendar is not kept yet (confirm the chronology, or run its check, on the Chronology page).',
      );
    const { reader, state } = await this.d.reader(projectId);
    const map: StoredMap | null = this.d.maps.active(projectId);
    const look = map ? this.d.maps.lookups(map.id) : null;
    if (!map)
      notes.push(
        'No migration map is built: only KCYs were checked against the calendar engine; the old-date rules need a map (build one on the Chronology page).',
      );
    const lifecycle = lifecycleFrom(this.d.projectSettings(projectId));
    const markers = this.d.nonCurrentMarkers(projectId);
    const compiledMarkers = markers
      ? markers
          .map((m) =>
            m
              .normalize('NFKC')
              .toLowerCase()
              .replace(/[\s\p{Pd}_]+/gu, ' ')
              .replace(/^[^\p{L}\p{N}]+/u, '')
              .trim(),
          )
          .filter((m) => m !== '')
      : null;
    const narrative = new Set<string>();
    for (const root of this.d.narrativeRoots(projectId) ?? [])
      for (const p of reader.descendants(root)) narrative.add(p.id);
    const style = config.style.date;
    const kcyStyle = config.style.kcy;
    const firstKcy = cal.engine.kcyOf(cal.engine.minMinute);
    const lastKcy = cal.engine.kcyOf(cal.engine.maxMinute);
    const unitsOf = this.d.db.prepare(
      `SELECT f.unit AS unit, f.text AS text, f.document_id AS document_id, f.block_id AS block_id, f.field AS field,
              f.section AS section
       FROM appraisal_fts_rows r JOIN appraisal_fts f ON f.rowid = r.fts_rowid
       WHERE r.project_id = ? AND r.page_id = ? ORDER BY r.fts_rowid`,
    );
    const excluded: Record<string, number> = {};
    const unitsExcluded: Record<string, number> = {};
    const missing: { id: string; name: string; pieces: string[] }[] = [];
    const items: ProseItem[] = [];
    let inScope = 0;
    let scanned = 0;
    let unitCount = 0;
    const slicer = new Slicer();
    const au = nameKey(lifecycle.continuityTypes.au);
    const nonCurrentType = nameKey(lifecycle.continuityTypes.nonCurrent);
    const continuityField = nameKey(lifecycle.fields.continuityType);
    const temporalField = nameKey(lifecycle.fields.temporalScope);
    // v3 F14.1: the ages the migration compressed (an era with a row whose year moved). A duration is listed only on a
    // page that mentions a date of one of them, or whose Temporal Scope reaches into one; with no map, on every page.
    const compressed = look ? compressedEras(look) : null;
    let durationsWithheld = 0;
    for (const page of reader.all()) {
      if (slicer.due()) await slicer.turn();
      if (page.kind === 'root') continue;
      const why = this.exclusion(page, reader, state.rootId, config);
      const units = (unitsOf.all(projectId, page.id) as Obj[]).map((r) => ({
        unit: String(r.unit),
        text: typeof r.text === 'string' ? r.text : '',
        documentId: (r.document_id as string | null) ?? null,
        blockId: (r.block_id as string | null) ?? null,
        field: (r.field as string | null) ?? null,
        section: (r.section as string | null) ?? null,
      }));
      const continuity = units.find(
        (u) => u.unit === 'fact' && u.field && nameKey(u.field) === continuityField,
      );
      const reason =
        why ??
        (continuity && nameKey(continuity.text) === au
          ? 'AU continuity'
          : continuity && nameKey(continuity.text) === nonCurrentType
            ? 'non-current continuity'
            : null);
      if (reason) {
        excluded[reason] = (excluded[reason] ?? 0) + 1;
        continue;
      }
      inScope++;
      if (page.unreadable.length > 0)
        missing.push({ id: page.id, name: page.rawName, pieces: [...page.unreadable] });
      if (units.length === 0) continue;
      scanned++;
      const isNarrative = narrative.has(page.id);
      const temporal = units.find((u) => u.unit === 'fact' && u.field && nameKey(u.field) === temporalField);
      let touches =
        compressed === null || (temporal !== undefined && scopeReaches(cal, temporal.text, compressed));
      const pageDurations: ProseItem[] = [];
      for (const u of units) {
        if (u.unit !== 'text' && u.unit !== 'heading' && u.unit !== 'row' && u.unit !== 'fact') continue;
        if (u.unit === 'fact' && u.field && nameKey(u.field) === continuityField) continue;
        if (isNonCurrent(u.section, compiledMarkers)) {
          unitsExcluded['non-current section'] = (unitsExcluded['non-current section'] ?? 0) + 1;
          continue;
        }
        if (u.unit === 'row' && isNonCurrent(u.text, compiledMarkers, { row: true })) {
          unitsExcluded['non-current row'] = (unitsExcluded['non-current row'] ?? 0) + 1;
          continue;
        }
        unitCount++;
        const unit: ProseUnit = {
          documentId: u.documentId,
          blockId: u.blockId,
          field: u.unit === 'fact' ? u.field : null,
          kind: u.unit,
          section: u.section,
        };
        const c = await this.classifyUnit({
          projectId,
          page,
          reader,
          unit,
          text: u.text,
          cal,
          style,
          kcyStyle,
          look,
          map,
          firstKcy,
          lastKcy,
          durationMin,
          isNarrative,
          compressed,
        });
        items.push(...c.items);
        pageDurations.push(...c.durations);
        if (c.touches) touches = true;
      }
      if (touches) items.push(...pageDurations);
      else durationsWithheld += pageDurations.length;
    }
    if (durationsWithheld > 0)
      notes.push(
        `${durationsWithheld.toLocaleString('en-GB')} duration${durationsWithheld === 1 ? '' : 's'} not listed: on pages that mention no date of the compressed ages (${[...compressed!.abbrs].join(', ')}), and whose Temporal Scope does not reach into them.`,
      );
    const counts: Record<string, number> = {};
    for (const i of items) counts[i.code] = (counts[i.code] ?? 0) + 1;
    const snapshot = {
      id: state.newestSnapshotId,
      takenAt: state.newestTakenAt,
      ageMs: Math.max(0, this.d.now() - state.newestTakenAt),
    };
    const coverage: ProseCoverage = {
      snapshot,
      map: map
        ? {
            id: map.id,
            beforeSnapshotId: map.before.snapshotId,
            nowSnapshotId: map.now.snapshotId,
            previousMapId: map.previousMapId,
          }
        : null,
      pagesInScope: inScope,
      pagesScanned: scanned,
      units: unitCount,
      excluded,
      unitsExcluded,
      missing,
      counts,
      durationMinYears: durationMin,
      notes,
    };
    return { items, coverage, summary: proseSummary(coverage) };
  }

  /** Why a page is out of scope, or null (the appraisal's labels; never re-derived). */
  private exclusion(
    page: OverlayPage,
    reader: PageReader,
    rootId: string | null,
    config: ChronologyConfig,
  ): ExclusionReason | null {
    if (config.resourceId && page.id === config.resourceId) return 'chronology page';
    const path = reader.path(page.id);
    if (rootId !== null && path.ids[0] !== rootId) return 'outside the AI REPOSITORY';
    const l = reader.labels(page.id);
    if (l.area === 'legacy') return 'Legacy Canon Archive';
    if (l.area === 'design') return 'Design References';
    if (l.lifecycle === 'Working') return 'Working';
    if (l.lifecycle === 'Archived') return 'Archived';
    return null;
  }

  private async classifyUnit(o: {
    readonly projectId: string;
    readonly page: OverlayPage;
    readonly reader: PageReader;
    readonly unit: ProseUnit;
    readonly text: string;
    readonly cal: Calendar;
    readonly style: DateTextStyle;
    readonly kcyStyle: KcyStyle;
    readonly look: MapLookups | null;
    readonly map: StoredMap | null;
    readonly firstKcy: number;
    readonly lastKcy: number;
    readonly durationMin: number;
    readonly isNarrative: boolean;
    readonly compressed: CompressedEras | null;
  }): Promise<{ items: ProseItem[]; durations: ProseItem[]; touches: boolean }> {
    const { text, cal, look, map } = o;
    const dates = dateMentions(cal, text, o.style);
    const kcys = kcyMentions(text);
    const durations = durationMentions(text, [
      ...dates.map((d) => ({ at: d.at, len: d.text.length })),
      ...kcys.map((k) => ({ at: k.at, len: k.whole.length })),
    ]);
    if (dates.length === 0 && kcys.length === 0 && durations.length === 0)
      return { items: [], durations: [], touches: false };
    const touches =
      o.compressed !== null &&
      dates.some(
        (d) =>
          d.shape !== null &&
          (o.compressed!.indexes.has(d.shape.start.eraIndex) ||
            (d.shape.end !== null && o.compressed!.indexes.has(d.shape.end.eraIndex))),
      );
    const out: ProseItem[] = [];
    const sentences = sentenceSpans(text);
    const sentenceOf = (at: number) =>
      sentences.find((s) => at >= s.start && at < s.end) ?? { start: 0, end: text.length, text };
    const mapEvidence = map
      ? { mapId: map.id, snapshots: { before: map.before.snapshotId, now: map.now.snapshotId } }
      : { mapId: null };
    const occurrenceOf = (t: string, at: number) => Math.max(0, occurrences(text, t).indexOf(at));
    const base = (
      code: ProseCode,
      m: { at: number; text: string },
      message: string,
      to: string | null,
      evidence: Obj,
    ): ProseItem => {
      const occurrence = occurrenceOf(m.text, m.at);
      return {
        code,
        pageId: o.page.id,
        unit: o.unit,
        text: m.text,
        offset: m.at,
        occurrence,
        key: `${o.unit.field ?? ''}|${normText(m.text)}|${occurrence}`,
        message,
        to,
        evidence: {
          ...mapEvidence,
          unit: {
            kind: o.unit.kind,
            ...(o.unit.documentId ? { documentId: o.unit.documentId } : {}),
            ...(o.unit.blockId ? { blockId: o.unit.blockId } : {}),
            ...(o.unit.field ? { field: o.unit.field } : {}),
            ...(o.unit.section ? { section: o.unit.section } : {}),
          },
          mention: m.text,
          occurrence,
          offset: m.at,
          context: clip(sentenceOf(m.at).text),
          ...evidence,
        },
      };
    };
    const where = o.unit.field ? `in ${o.unit.field}` : 'in the text';
    // A fixable case is edited only on a Source page, outside a quotation and inside one text run.
    const fixable = async (item: ProseItem): Promise<ProseItem> => {
      if (o.isNarrative)
        return {
          ...item,
          code: 'chronology_prose_review',
          to: null,
          message: `${item.message} A narrative chapter is creative text: it is scanned, never fixed (the suggestion is for its author).`,
          evidence: { ...item.evidence, suggestions: [item.to], why: 'narrative', fixCode: item.code },
        };
      if (insideQuotes(text, item.offset))
        return {
          ...item,
          code: 'chronology_prose_review',
          to: null,
          message: `${item.message} It sits inside quotation marks (an in-world quotation, perhaps): for the author’s judgement.`,
          evidence: { ...item.evidence, suggestions: [item.to], why: 'quotation', fixCode: item.code },
        };
      const split = await this.splitWhy(o, item);
      if (split)
        return {
          ...item,
          code: 'chronology_prose_unreadable',
          to: null,
          message: `“${item.text}” ${where} cannot be edited safely: ${split}. The fix would be “${item.to}”; change it by hand.`,
          evidence: {
            ...item.evidence,
            why: 'split',
            detail: split,
            suggestions: [item.to],
            fixCode: item.code,
          },
        };
      return item;
    };

    // ---------------------------------------------------------------------------------------- dates (rule 2, 3, 4)
    const dateTargets = new Map<DateMention, { to: string; reading: DateReading | null }>();
    for (const d of dates) {
      if (!d.shape && !d.reading) {
        out.push(
          base(
            'chronology_prose_unreadable',
            d,
            `“${d.text}” ${where} looks like a date, but neither the calendar nor the structural reader can read it (${d.reason ?? 'not a date'}).`,
            null,
            { why: 'unreadable', reason: d.reason },
          ),
        );
        continue;
      }
      if (!d.shape || !look) {
        if (!d.reading && !look)
          out.push(
            base(
              'chronology_prose_review',
              d,
              `“${d.text}” ${where} is outside the current calendar; with no migration map it cannot be mapped (build the map on the Chronology page).`,
              null,
              { why: 'outside_calendar_no_map' },
            ),
          );
        continue;
      }
      const s = d.shape;
      const p = s.precision;
      const v1 = judgeEnd(s.start, p, look);
      const v2 = s.end ? judgeEnd(s.end, p, look) : null;
      const verdicts = v2 ? [v1, v2] : [v1];
      const obsolete = verdicts.filter((v) => v.kind === 'obsolete');
      const settled = verdicts.every((v) => v.kind === 'obsolete' || v.kind === 'unchanged');
      if (obsolete.length > 0 && settled) {
        const to = {
          start: v1.kind === 'obsolete' ? v1.to : s.start,
          end: s.end ? (v2 && v2.kind === 'obsolete' ? v2.to : s.end) : null,
        };
        const rows = obsolete.flatMap((v) => (v.kind === 'obsolete' ? v.rows : []));
        const target = rewriteShape(cal.parser, s, to);
        if (target === null) {
          out.push(
            base(
              'chronology_prose_review',
              d,
              `“${d.text}” ${where} is an old date (the map’s rows moved), but its new date cannot be written in the same form: for the author.`,
              null,
              {
                why: 'form',
                rows: rows.map(rowView),
                suggestions: [...new Set(rows.map((h) => h.row.newDateText ?? ''))].filter(Boolean),
              },
            ),
          );
          continue;
        }
        const reread = readLeading(cal, target, o.style);
        dateTargets.set(d, { to: target, reading: reread.ok ? reread.reading : null });
        out.push(
          await fixable(
            base(
              'chronology_prose_old_date',
              d,
              `“${d.text}” ${where} is a date from before the calendar migration: every chronology row that held it now holds ${target} (${rows.length} row${rows.length === 1 ? '' : 's'}).`,
              target,
              { old: d.text, new: target, rows: rows.map(rowView), precision: p },
            ),
          ),
        );
        continue;
      }
      const several = verdicts.find((v) => v.kind === 'several');
      if (several && several.kind === 'several') {
        out.push(
          base(
            'chronology_prose_review',
            d,
            `“${d.text}” ${where} is an old date whose rows moved to different dates: for the author’s judgement.`,
            null,
            {
              why: 'several',
              rows: several.rows.map(rowView),
              suggestions: [...new Set(several.rows.map((h) => h.row.newDateText ?? '(row gone)'))],
            },
          ),
        );
        continue;
      }
      const both = verdicts.find((v) => v.kind === 'both');
      if (both && both.kind === 'both') {
        out.push(
          base(
            'chronology_prose_review',
            d,
            `“${d.text}” ${where} is held by an old row and by a current row with a different event: it could be either.`,
            null,
            {
              why: 'both',
              oldRows: both.old.map(rowView),
              currentRows: both.now.map(rowView),
              suggestions: [...new Set(both.old.map((h) => h.row.newDateText ?? '(row gone)'))],
            },
          ),
        );
        continue;
      }
      // No row holds it (at least one end): an interval, or outside the calendar.
      const free = verdicts.some((v) => v.kind === 'none');
      if (!free) continue;
      const e = v1.kind === 'none' ? s.start : s.end!;
      const b = bounding(e, look);
      // v3 F14.1: an interval between two rows that both moved at the mention's precision; else no suggestion.
      const moved = b !== null && movedAt(b.before, p) && movedAt(b.after, p);
      if (b && moved) {
        out.push(
          base(
            'chronology_prose_review',
            d,
            `“${d.text}” ${where} lies between two chronology rows that moved, and no row holds it: interpolated; check.`,
            null,
            {
              why: 'interpolated',
              rows: [rowView(b.before), rowView(b.after)],
              suggestions: [
                `between ${b.before.row.newDateText ?? '?'} and ${b.after.row.newDateText ?? '?'} (interpolated; check)`,
              ],
            },
          ),
        );
        continue;
      }
      if (!d.reading)
        out.push(
          base(
            'chronology_prose_review',
            d,
            `“${d.text}” ${where} is outside the current calendar’s eras and matches no old row: for the author.`,
            null,
            { why: 'outside_calendar' },
          ),
        );
    }

    // ---------------------------------------------------------------------------------------- KCYs (rule 1, 3)
    for (const k of kcys) {
      const sentence = sentenceOf(k.at);
      const inSentence = dates.filter((d) => d.at >= sentence.start && d.at < sentence.end);
      // The nearest date: the one immediately before the KCY, else the nearest.
      const before = inSentence.filter((d) => d.at + d.text.length <= k.at);
      const nearest =
        before.length > 0
          ? before[before.length - 1]!
          : (inSentence.sort((a, b) => Math.abs(a.at - k.at) - Math.abs(b.at - k.at))[0] ?? null);
      const fixedDate = nearest ? dateTargets.get(nearest) : undefined;
      // A date this run moves is read as its new date (the KCY then follows it, never the old text's reading).
      const reading = fixedDate ? fixedDate.reading : (nearest?.reading ?? null);
      const kStyle = styleFor(k, o.kcyStyle);
      if (reading) {
        const want: KcyValue = {
          start: cal.engine.kcyOf(reading.start),
          end: reading.shape === 'range' ? cal.engine.kcyOf(reading.end) : null,
        };
        if (sameKcy(k.value, want)) continue;
        const to = formatKcy(want, kStyle);
        out.push(
          await fixable(
            base(
              'chronology_prose_kcy',
              k,
              `KCY “${k.text}” ${where} should be ${to}: the date beside it, ${fixedDate ? fixedDate.to : nearest!.text}, is KCY ${formatKcy(want, kStyle)} (the calendar engine).`,
              to,
              {
                old: k.text,
                new: to,
                date: nearest!.text,
                ...(fixedDate ? { dateMovedTo: fixedDate.to } : {}),
                engine: want,
                rows: [],
              },
            ),
          ),
        );
        continue;
      }
      const values = [k.value.start, ...(k.value.end !== null ? [k.value.end] : [])];
      const outside = values.some((v) => v < o.firstKcy || v > o.lastKcy);
      if (!outside) continue;
      if (!look) {
        out.push(
          base(
            'chronology_prose_review',
            k,
            `KCY “${k.text}” ${where} is outside the calendar’s KCY range (${o.firstKcy} to ${o.lastKcy}) and no migration map is built to map it.`,
            null,
            { why: 'kcy_no_map', range: { first: o.firstKcy, last: o.lastKcy } },
          ),
        );
        continue;
      }
      const mapped: (number | null)[] = [];
      const rows: KeyHit[] = [];
      let single = true;
      for (const v of values) {
        const hits = look.byOldKcy.get(v) ?? [];
        rows.push(...hits);
        const news = new Set(
          hits.map((h) => {
            const n = h.row.newKcy;
            if (!n) return null;
            return h.end === 'end' ? (n.end ?? n.start) : n.start;
          }),
        );
        if (hits.length === 0 || news.size !== 1 || news.has(null)) single = false;
        mapped.push(news.size === 1 ? ([...news][0] ?? null) : null);
      }
      if (single && mapped.every((x) => x !== null)) {
        const want: KcyValue = { start: mapped[0]!, end: values.length > 1 ? mapped[1]! : null };
        const to = formatKcy(want, kStyle);
        out.push(
          await fixable(
            base(
              'chronology_prose_kcy',
              k,
              `KCY “${k.text}” ${where} is from before the calendar migration (outside the KCY range ${o.firstKcy} to ${o.lastKcy}): every chronology row of that KCY now has ${to}.`,
              to,
              {
                old: k.text,
                new: to,
                rows: rows.map(rowView),
                range: { first: o.firstKcy, last: o.lastKcy },
              },
            ),
          ),
        );
        continue;
      }
      out.push(
        base(
          'chronology_prose_review',
          k,
          `KCY “${k.text}” ${where} is outside the calendar’s KCY range (${o.firstKcy} to ${o.lastKcy}) and no single new KCY maps it: for the author.`,
          null,
          {
            why: 'kcy_several',
            rows: rows.map(rowView),
            suggestions: [...new Set(rows.map((h) => h.row.newKcyText ?? '(row gone)'))],
          },
        ),
      );
    }

    // ---------------------------------------------------------------------------------------- durations (report only)
    const listed: ProseItem[] = [];
    for (const m of durations) {
      if (m.years < o.durationMin) continue;
      listed.push(
        base(
          'chronology_prose_review',
          m,
          `“${m.text}” ${where}: a duration or age of ${m.years.toLocaleString('en-GB')} years; check it against the compressed chronology (report only; never fixed).`,
          null,
          { why: 'duration', years: m.years },
        ),
      );
    }
    return { items: out, durations: listed, touches };
  }

  /** Why a fixable mention cannot be edited in one text run (the snapshot's runs), or null. */
  private async splitWhy(
    o: { readonly page: OverlayPage; readonly reader: PageReader; readonly unit: ProseUnit },
    item: ProseItem,
  ): Promise<string | null> {
    const parts = await this.partsOfUnit(o.page, o.unit);
    if (!parts) return null; // not in the snapshot's pieces: the fix re-locates it live
    const hit = locate(parts, item.text, item.occurrence);
    if (!hit) return null;
    const where = oneRun(hit.origin, hit.at, item.text.length);
    if (where) return null;
    const chars = hit.origin.slice(hit.at, hit.at + item.text.length);
    if (chars.some((c) => c.off < 0)) {
      const breaks = parts[hit.part]!.runs.some(
        (r, i) => isObj(r) && r.break === true && chars.some((c) => c.run === i),
      );
      return breaks ? 'it spans a line break' : 'it is inside or across a mention';
    }
    return 'it spans more than one text run (formatting or a link changes inside it)';
  }

  private async partsOfUnit(page: OverlayPage, unit: ProseUnit): Promise<RunsPart[] | null> {
    if (unit.field !== null) {
      if (!page.sidebarSha) return null;
      const side = await this.d.piece(page.sidebarSha);
      const props = isObj(side) && Array.isArray(side.properties) ? (side.properties as unknown[]) : [];
      for (const p of props) {
        if (!isObj(p) || !Array.isArray(p.rows)) continue;
        for (const r of p.rows as unknown[])
          if (isObj(r) && r.id === unit.blockId && Array.isArray(r.content))
            return [{ blockId: unit.blockId, runs: r.content as unknown[] }];
      }
      return null;
    }
    const doc = page.documents.find((x) => x.id === unit.documentId);
    if (!doc || !unit.blockId) return null;
    const piece = await this.d.piece(doc.sha256);
    const blocks = isObj(piece) && Array.isArray(piece.blocks) ? (piece.blocks as unknown[]) : [];
    const found = findBlock(blocks, unit.blockId);
    return found ? partsOf(found) : null;
  }
}

/** A block by id anywhere in a tree. */
export function findBlock(list: readonly unknown[], id: string, depth = 0): Obj | null {
  if (depth > 64) return null;
  for (const b of list) {
    if (!isObj(b)) continue;
    if (b.id === id) return b;
    if (Array.isArray(b.children)) {
      const hit = findBlock(b.children as unknown[], id, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

const ago = (ms: number) =>
  ms < 3_600_000 ? `${Math.round(ms / 60_000)} min old` : `${Math.round(ms / 3_600_000)} h old`;

/**
 * The run's summary: never "clean" without what it covered and how old the snapshot is (D5): "No chronology prose
 * findings in 1,402 in-scope pages, as of snapshot … (3 h old); 183 pages excluded (counts by reason)."
 */
export function proseSummary(c: ProseCoverage): string {
  const n = Object.values(c.counts).reduce((a, b) => a + b, 0);
  const excludedTotal = Object.values(c.excluded).reduce((a, b) => a + b, 0);
  const reasons = Object.entries(c.excluded)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v.toLocaleString('en-GB')}`)
    .join(', ');
  const snap = c.snapshot ? `as of snapshot ${c.snapshot.id} (${ago(c.snapshot.ageMs)})` : 'with no snapshot';
  const head =
    n === 0
      ? `No chronology prose findings in ${c.pagesInScope.toLocaleString('en-GB')} in-scope pages`
      : `${n.toLocaleString('en-GB')} chronology prose finding${n === 1 ? '' : 's'} (${PROSE_CODES.filter(
          (k) => c.counts[k],
        )
          .map((k) => `${k.replace('chronology_prose_', '')} ${c.counts[k]}`)
          .join(', ')}) in ${c.pagesInScope.toLocaleString('en-GB')} in-scope pages`;
  const map = c.map ? `map ${c.map.id} (from ${c.map.beforeSnapshotId})` : 'no migration map (KCYs only)';
  const missing = c.missing.length > 0 ? `; ${c.missing.length} in-scope page(s) not fully in the index` : '';
  return `${head}, ${snap}, ${map}; ${excludedTotal.toLocaleString('en-GB')} pages excluded${reasons ? ` (${reasons})` : ''}${missing}.`;
}

/** Whether a stored prose finding carries a fix (its code, and a replacement). */
export const proseFixable = (code: string, evidence: Readonly<Record<string, unknown>>): boolean =>
  PROSE_FIXABLE.has(code) && typeof evidence.new === 'string';
