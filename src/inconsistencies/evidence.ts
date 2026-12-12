/**
 * I1.2 (ADR 0097, part 2): the evidence a sweep's context gives each passage, and what the bridge checks a report's
 * decided side by.
 *
 * - **changedAt** (`changedAtOf`): when the passage's words were first seen, walking the page's snapshots back from the
 *   newest while they hold them. When every snapshot holds them, the snapshots do not reach back far enough: null, with
 *   the earliest snapshot (it stood then already). Words no snapshot holds yet are newer than every snapshot.
 * - **dates** (`datesOf`): each date read by the calendar engine, marked `valid`, `invalid` (date-shaped, refused by the
 *   calendar: "Camue 51st" in a 50-day month), `legacy` (the archive's eras, with the conversion) or, I1.4, `partial`
 *   (a day and month with no year to read it by).
 * - **identity** (`identityIndex`): every name a character goes by (its names, aliases, Canonical Display Name, the
 *   names inside a titled alias, and the names it had before a recorded rename), so two names of one person are never
 *   reported as two people.
 * - **sums** (`possibleTotal`): a figure that is a multiple or a sum of the other side's (48,000 = 2 × 24,000) may be a
 *   total, not a contradiction.
 */
import { isSharedOffice } from '../config/canon-defaults.js';
import type { World } from '../consistency/service.js';
import { dateShapedStarts, readLeading } from '../consistency/dates.js';
import type { EraMapEntry } from '../config/canon-defaults.js';
import { nameKeyOf } from '../packs/naming/namesakes.js';
import { MAIN } from '../consistency/service.js';
import { convertLegacy, findLegacyDates } from './legacy.js';
import { normText } from './text.js';

/** One state of a page's piece (a document, or the sidebar), newest first; text null when it was gone or missing. */
export interface HistoryState {
  readonly takenAt: number;
  readonly text: string | null;
}

export type PieceHistory = (
  projectId: string,
  pageId: string,
  ref: { readonly documentId: string | null },
) => Promise<readonly HistoryState[]>;

export interface ChangedAt {
  /** When its words were first seen (ISO), or null. */
  readonly changedAt: string | null;
  /** With null: the earliest snapshot, which already held them (the snapshots do not reach back further). */
  readonly earliestSnapshot?: string;
  /** No snapshot holds them yet: newer than every snapshot. */
  readonly afterSnapshots?: true;
  /** No snapshot of the piece at all. */
  readonly noHistory?: true;
}

const iso = (t: number) => new Date(t).toISOString();

export function changedAtOf(text: string, states: readonly HistoryState[]): ChangedAt {
  return changedAtIn(text, normalisedHistory(states));
}

/** A piece's states with their text normalised once (C1.1: never once per passage). */
export interface NormState {
  readonly takenAt: number;
  /** ` ${normText(text)} `, or null for a state where the piece was gone. */
  readonly norm: string | null;
}

export function normalisedHistory(states: readonly HistoryState[]): NormState[] {
  return states.map((s) => ({ takenAt: s.takenAt, norm: s.text === null ? null : ` ${normText(s.text)} ` }));
}

/**
 * `changedAtOf` on states already normalised. C1.1 (ADR 0099, addendum 10): a large subject's deep offsets read
 * thousands of passages on long pages; normalising every snapshot of the page for every passage made a page of the
 * context take minutes, so a page's history is normalised once and kept.
 */
export function changedAtIn(text: string, states: readonly NormState[]): ChangedAt {
  if (states.length === 0) return { changedAt: null, noHistory: true };
  const k = ` ${normText(text)} `;
  let run = 0;
  for (const s of states) {
    if (s.norm === null || !s.norm.includes(k)) break;
    run++;
  }
  if (run === 0) return { changedAt: null, afterSnapshots: true };
  if (run === states.length)
    return { changedAt: null, earliestSnapshot: iso(states[states.length - 1]!.takenAt) };
  return { changedAt: iso(states[run - 1]!.takenAt) };
}

/**
 * A comparable instant for "newer": words after every snapshot are newest; words first seen at a snapshot, that
 * snapshot; words that stood since the earliest snapshot, just before it. Null when nothing is known.
 */
export function changeKey(c: ChangedAt): number | null {
  if (c.afterSnapshots) return Number.POSITIVE_INFINITY;
  if (c.changedAt) return Date.parse(c.changedAt);
  if (c.earliestSnapshot) return Date.parse(c.earliestSnapshot) - 1;
  return null;
}

/**
 * I1.4 (ADR 0103, part 4): `partial` is a day and month with no year to read it by (no year follows it, none comes from
 * a range, and no earlier date of the passage gives one). It is not an error: it is never counted as a refused date.
 */
export type DateStatus = 'valid' | 'invalid' | 'legacy' | 'partial';
export interface DateMark {
  readonly text: string;
  readonly status: DateStatus;
  /** A legacy date's conversion through the engine (its text), or why there is none. */
  readonly converted?: string;
  readonly why?: string;
  /** I1.4: the full date the calendar read, when the text alone does not hold its year ("Kusha 3rd, 4A 5"). */
  readonly read?: string;
  /** I1.4: where its year came from: the range it starts, or the nearest earlier date of the passage (inferred). */
  readonly yearFrom?: 'range' | 'inferred';
  /** I1.4: a style note that does not make the date invalid ("no comma before the year"). */
  readonly style?: string;
}

/** A day of a month at the start of a text: "Camue 33rd", "Kusha 3rd" (the month is a word or two). */
const MONTH_DAY = /^(\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)?\s+\d{1,3}(?:st|nd|rd|th))\b/u;
/** A second day after a dash: "–18th" of "Jehet 11th–18th". */
const DAY_RANGE = /^\s*[–—-]\s*(\d{1,3}(?:st|nd|rd|th))\b/u;
/** What joins the two dates of a range: "to", "until", "till", "through" or a dash. */
const RANGE_JOIN = /^\s*(?:to|until|till|through|[–—-])\s+/iu;
/** The year of a date: a comma (or, against the style, none) and spaces before it. */
const YEAR_JOIN = /^(,?)\s+/u;

interface Read {
  readonly at: number;
  readonly end: number;
  readonly text: string;
  readonly precision: string;
}

/**
 * Every date of a text, marked (see the module's note). I1.4 (ADR 0103, part 4): a day and month without a year takes
 * the year of the range it starts ("Camue 33rd to Kusha 17th, 4A 5", "Jehet 11th–18th, 4A 424"), of a year that
 * follows without the comma ("Azaakh 22nd 4A 518", valid with a style note), or of the nearest earlier date of the
 * passage (marked inferred); with none it is `partial`, never invalid. A start inside a date already read (the year of
 * "Azaakh 22nd, 4A 518") is not read again.
 */
export function datesOf(w: World, text: string, map: readonly EraMapEntry[]): DateMark[] {
  const out: DateMark[] = [];
  const cal = w.cal;
  if (!cal) return out;
  const starts = dateShapedStarts(cal, text);
  const reads = new Map<number, Read | null>();
  const readAt = (at: number): Read | null => {
    if (!reads.has(at)) {
      const r = readLeading(cal, text.slice(at), w.style);
      reads.set(
        at,
        r.ok
          ? { at, end: at + r.reading.text.length, text: r.reading.text, precision: r.reading.precision }
          : null,
      );
    }
    return reads.get(at)!;
  };
  /** The year text of a date read at `r`: the last year-only start inside it (or the reading itself). */
  const yearOf = (r: Read): string | null => {
    if (r.precision === 'year') return r.text;
    for (const a of [...starts].reverse()) {
      if (a <= r.at || a >= r.end) continue;
      const y = readAt(a);
      if (y && y.precision === 'year') return y.text;
    }
    return null;
  };
  /** A start reading a year at exactly `at` (after a day and month). */
  const yearAt = (at: number): Read | null => {
    if (!starts.includes(at)) return null;
    const y = readAt(at);
    return y && y.precision === 'year' ? y : null;
  };
  const check = (dayMonth: string, year: string): { ok: true; text: string } | { ok: false; why: string } => {
    const full = `${dayMonth}, ${year}`;
    const r = readLeading(cal, full, w.style);
    return r.ok && r.reading.text === full
      ? { ok: true, text: full }
      : { ok: false, why: r.ok ? 'not read whole' : r.reason };
  };
  let covered = -1;
  const done: Read[] = [];
  for (const at of starts) {
    if (at < covered) continue;
    const r = readAt(at);
    if (r) {
      out.push({ text: r.text, status: 'valid' });
      done.push(r);
      covered = r.end;
      continue;
    }
    const rest = text.slice(at);
    const md = MONTH_DAY.exec(rest);
    if (md) {
      const dayMonth = md[1]!;
      let after = at + dayMonth.length;
      // "Jehet 11th–18th, 4A 424": the second day of the same month.
      const dr = DAY_RANGE.exec(text.slice(after));
      let second: string | null = null;
      if (dr) {
        second = dayMonth.replace(/\d{1,3}(?:st|nd|rd|th)$/u, dr[1]!);
        after += dr[0].length;
      }
      const yj = YEAR_JOIN.exec(text.slice(after));
      const y = yj ? yearAt(after + yj[0].length) : null;
      if (y) {
        const a = check(dayMonth, y.text);
        const b = second ? check(second, y.text) : a;
        const shown = text.slice(at, y.end);
        const style = yj![1] === '' ? 'no comma before the year' : undefined;
        if (a.ok && b.ok)
          out.push({
            text: shown,
            status: 'valid',
            read: second ? `${a.text} to ${b.text}` : a.text,
            ...(second ? { yearFrom: 'range' as const } : {}),
            ...(style ? { style } : {}),
          });
        else out.push({ text: shown, status: 'invalid', why: !a.ok ? a.why : (b as { why: string }).why });
        done.push({ at, end: y.end, text: shown, precision: 'day' });
        covered = y.end;
        continue;
      }
      // "Camue 33rd to Kusha 17th, 4A 5": the year of the date that ends the range.
      if (!second) {
        const j = RANGE_JOIN.exec(text.slice(after));
        const end = j ? readAt(after + j[0].length) : null;
        const ey = end && end.precision !== 'year' && starts.includes(end.at) ? yearOf(end) : null;
        if (ey) {
          const a = check(dayMonth, ey);
          out.push(
            a.ok
              ? { text: dayMonth, status: 'valid', read: a.text, yearFrom: 'range' }
              : { text: dayMonth, status: 'invalid', why: a.why },
          );
          continue;
        }
      }
      // No year of its own: the nearest earlier date of the passage, else partial.
      const before = [...done]
        .reverse()
        .map(yearOf)
        .find((x): x is string => !!x);
      if (before) {
        const a = check(dayMonth, before);
        const b = second ? check(second, before) : a;
        const shown = second ? text.slice(at, after) : dayMonth;
        out.push(
          a.ok && b.ok
            ? {
                text: shown,
                status: 'valid',
                read: second ? `${a.text} to ${b.text}` : a.text,
                yearFrom: 'inferred',
              }
            : { text: shown, status: 'invalid', why: !a.ok ? a.why : (b as { why: string }).why },
        );
      } else
        out.push({
          text: second ? text.slice(at, after) : dayMonth,
          status: 'partial',
          why: 'a day and month with no year, and no earlier date in the passage to take one from',
        });
      covered = after;
      continue;
    }
    const shown = rest
      .split(/[;.]\s|,\s(?=\p{Ll})/u)[0]!
      .slice(0, 60)
      .trim();
    out.push({
      text: shown,
      status: 'invalid',
      why: (readLeading(cal, rest, w.style) as { reason: string }).reason,
    });
  }
  for (const x of findLegacyDates(text, map)) {
    const c = convertLegacy(w.cal, map, x);
    out.push({
      text: x.text,
      status: 'legacy',
      ...(c.ok && !c.ambiguous ? { converted: c.converted.text } : { why: c.ok ? c.why : c.why }),
    });
  }
  return out;
}

export type IdentityVia = 'name' | 'alias' | 'display name' | 'title' | 'rename';
export interface IdentityHit {
  readonly subjectKey: string;
  readonly subject: string;
  readonly via: IdentityVia;
}

export interface Rename {
  readonly subjectId: string;
  readonly oldName: string;
  readonly newName: string;
}

/** Every name of every current Main character, with how it names them (see the module's note). */
export function identityIndex(w: World, renames: readonly Rename[]): Map<string, IdentityHit[]> {
  const out = new Map<string, IdentityHit[]>();
  const add = (text: string | null | undefined, hit: IdentityHit) => {
    if (!text || !w.nameValue(text)) return;
    const k = nameKeyOf(text);
    if (k === '') return;
    const list = out.get(k) ?? [];
    if (!list.some((h) => h.subjectKey === hit.subjectKey)) list.push(hit);
    out.set(k, list);
  };
  const titles = w.compiled.words.titles;
  for (const c of w.characters) {
    const id = c.identity.id;
    if (w.continuityOf(id) !== MAIN) continue;
    const subject = c.subject && w.nameValue(c.subject) ? c.subject : c.identity.name;
    const h = (via: IdentityVia): IdentityHit => ({ subjectKey: `page:${id}`, subject, via });
    add(c.subject, h('name'));
    for (const n of c.names.full) add(n, h(n === c.subject ? 'name' : 'display name'));
    if (c.names.given && c.names.surname) {
      add(`${c.names.given} ${c.names.surname}`, h('name'));
      add(`${c.names.surname} ${c.names.given}`, h('name'));
    }
    for (const a of c.names.aliases) {
      add(a, h('alias'));
      // A titled alias ("Shahbanu Purandukht Khshathra"): the name inside it names them too.
      const ws = a.split(/\s+/u);
      let i = 0;
      while (i < ws.length - 1 && (titles.has(nameKeyOf(ws[i]!)) || isSharedOffice(ws[i]!))) i++;
      // "Valide Sultan Nurbanu": a two-word office.
      if (i === 0 && ws.length > 2 && isSharedOffice(`${ws[0]} ${ws[1]}`)) i = 2;
      if (i > 0) add(ws.slice(i).join(' '), h('title'));
    }
  }
  for (const r of renames) {
    const now = [...(w.names.get(nameKeyOf(r.newName)) ?? [])];
    const id = w.byIdentity.has(r.subjectId) ? r.subjectId : now.length === 1 ? now[0]! : null;
    if (!id) continue;
    const c = w.byIdentity.get(id)!;
    add(r.oldName, { subjectKey: `page:${id}`, subject: c.subject || c.identity.name, via: 'rename' });
  }
  return out;
}

/** The subjects a name resolves to (none, one, or several when names are shared). */
export function resolveIdentity(
  index: ReadonlyMap<string, readonly IdentityHit[]>,
  name: string,
): IdentityHit[] {
  // C1.1 (ADR 0099, addendum 9): an office several people hold never resolves to one person.
  if (isSharedOffice(name)) return [];
  return [...(index.get(nameKeyOf(name)) ?? [])];
}

const FIGURE = /\b\d{1,3}(?:,\d{3})+\b|\b\d{2,}\b/gu;
const figures = (texts: readonly string[]) =>
  [
    ...new Set(texts.flatMap((t) => [...t.matchAll(FIGURE)].map((m) => Number(m[0].replace(/,/g, ''))))),
  ].filter((n) => n > 0);

/**
 * A figure of one side that is a multiple (2–10 ×) or the sum of two figures of the other: it may be a total, not a
 * contradiction ("48,000" against "24,000": two hosts of 24,000). Null when there is none.
 */
export function possibleTotal(
  decided: readonly string[],
  losing: readonly string[],
): { total: number; parts: number[]; how: string } | null {
  const a = figures(decided);
  const b = figures(losing);
  const show = (n: number) => n.toLocaleString('en-GB');
  for (const [xs, ys] of [
    [a, b],
    [b, a],
  ] as const) {
    for (const x of xs)
      for (const y of ys) {
        if (x === y) continue;
        for (let k = 2; k <= 10; k++)
          if (x === y * k) return { total: x, parts: [y], how: `${show(x)} = ${k} × ${show(y)}` };
      }
    for (const x of xs)
      for (let i = 0; i < ys.length; i++)
        for (let j = i + 1; j < ys.length; j++)
          if (x === ys[i]! + ys[j]!)
            return {
              total: x,
              parts: [ys[i]!, ys[j]!],
              how: `${show(x)} = ${show(ys[i]!)} + ${show(ys[j]!)}`,
            };
  }
  return null;
}

const CAPS = /\p{Lu}[\p{L}'’-]*(?:\s+(?:(?:al|bin|bint|ibn|von|van|de|of|the)\s+|al-)?\p{Lu}[\p{L}'’-]*)*/gu;

/** The names of a text that resolve to a character (the longest run of capitalised words first). */
export function namesIn(
  index: ReadonlyMap<string, readonly IdentityHit[]>,
  text: string,
): { name: string; resolvesTo: IdentityHit[] }[] {
  const out: { name: string; resolvesTo: IdentityHit[] }[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(CAPS)) {
    const ws = m[0].split(/\s+/u);
    const used = new Array<boolean>(ws.length).fill(false);
    for (let len = Math.min(ws.length, 6); len >= 1; len--)
      for (let a = 0; a + len <= ws.length; a++) {
        if (used.slice(a, a + len).some(Boolean)) continue;
        const name = ws.slice(a, a + len).join(' ');
        const hits = index.get(nameKeyOf(name));
        if (!hits || hits.length === 0) continue;
        for (let k = a; k < a + len; k++) used[k] = true;
        if (seen.has(nameKeyOf(name))) continue;
        seen.add(nameKeyOf(name));
        out.push({ name, resolvesTo: [...hits] });
      }
  }
  return out;
}
