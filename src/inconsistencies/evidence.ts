/**
 * I1.2 (ADR 0097, part 2): the evidence a sweep's context gives each passage, and what the bridge checks a report's
 * decided side by.
 *
 * - **changedAt** (`changedAtOf`): when the passage's words were first seen, walking the page's snapshots back from the
 *   newest while they hold them. When every snapshot holds them, the snapshots do not reach back far enough: null, with
 *   the earliest snapshot (it stood then already). Words no snapshot holds yet are newer than every snapshot.
 * - **dates** (`datesOf`): each date read by the calendar engine, marked `valid`, `invalid` (date-shaped, refused by the
 *   calendar: "Camue 51st" in a 50-day month) or `legacy` (the archive's eras, with the conversion).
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
 * `changedAtOf` on states already normalised. C1.1 (ADR 0098, addendum 10): a large subject's deep offsets read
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

export type DateStatus = 'valid' | 'invalid' | 'legacy';
export interface DateMark {
  readonly text: string;
  readonly status: DateStatus;
  /** A legacy date's conversion through the engine (its text), or why there is none. */
  readonly converted?: string;
  readonly why?: string;
}

/** Every date of a text, marked (see the module's note). */
export function datesOf(w: World, text: string, map: readonly EraMapEntry[]): DateMark[] {
  const out: DateMark[] = [];
  if (!w.cal) return out;
  for (const at of dateShapedStarts(w.cal, text)) {
    const r = readLeading(w.cal, text.slice(at), w.style);
    if (r.ok) out.push({ text: r.reading.text, status: 'valid' });
    else {
      const shown = text
        .slice(at)
        .split(/[;.]\s|,\s(?=\p{Ll})/u)[0]!
        .slice(0, 60)
        .trim();
      out.push({ text: shown, status: 'invalid', why: r.reason });
    }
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
  // C1.1 (ADR 0098, addendum 9): an office several people hold never resolves to one person.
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
