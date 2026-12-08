/**
 * I1.2 (ADR 0096, part 8): the current-canon clean-up's detection and its checks, pure (no database, no LegendKeeper).
 *
 * - `detectPage`: a page's design history in current canon. **Sections** by their heading (`CLEANUP_HEADING_PATTERNS`;
 *   a matched section takes every block under it, nested sections too, and a matched section nested in an unmatched
 *   one is found on its own); **sentences** and **clauses** by phrase (`CLEANUP_PHRASE_PATTERNS`: phrases, never lone
 *   words, so "the former Caliph" stays). A clause is the part of a sentence that holds the phrase when the rest stands
 *   without it (a bracket, or a part between semicolons). Each finding scores its words; the page's total is their sum.
 * - `uniqueItems`: what a removal could lose: names, dates, figures and quoted terms.
 * - `checkAccounting`: every item accounted for as `superseded`, `present` or `moved`, or the removal is refused.
 */
import { createHash } from 'node:crypto';
import type { TextUnit } from '../appraisal/extract.js';
import { passageSentences } from '../inconsistencies/service.js';
import { normHash, normText, wordsOf } from '../inconsistencies/text.js';

export type FindingKind = 'section' | 'sentence' | 'clause' | 'legacy_date';

export interface CleanupFinding {
  readonly key: string;
  readonly kind: FindingKind;
  readonly documentId: string | null;
  /** The block the sentence or clause stands in (a section: its heading's). */
  readonly blockId: string | null;
  /** A section's heading and every block under it, in order. */
  readonly blockIds: readonly string[];
  /** A section's heading text. */
  readonly heading: string | null;
  readonly section: string | null;
  readonly text: string;
  /** The pattern that matched. */
  readonly phrase: string | null;
  readonly words: number;
  readonly score: number;
  readonly textHash: string;
}

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
const keyOf = (pageId: string, kind: string, text: string, where: string | null) =>
  `cf${sha1([pageId, kind, normHash(text), where ?? ''].join('\u0001')).slice(0, 16)}`;

const lastOf = (path: string | null) => (path ? (path.split(' > ').pop() ?? path) : '');
const within = (section: string | null, path: string) =>
  section !== null && (section === path || section.startsWith(`${path} > `));

/** The part of a sentence the phrase stands in, when the rest of the sentence stands without it; else null. */
export function clauseOf(sentence: string, at: number, len: number): string | null {
  // A bracket holding the phrase: "(the former 3E 588 date)".
  const open = sentence.lastIndexOf('(', at);
  const close = sentence.indexOf(')', at + len);
  if (open >= 0 && close > open && sentence.lastIndexOf(')', at) < open) {
    const rest = `${sentence.slice(0, open)}${sentence.slice(close + 1)}`;
    if (wordsOf(rest) >= 3) return sentence.slice(open, close + 1);
  }
  // A part between semicolons.
  const parts = sentence.split(/(?<=;)\s+/u);
  if (parts.length > 1) {
    let start = 0;
    for (const p of parts) {
      const i = sentence.indexOf(p, start);
      start = i + p.length;
      if (i <= at && at + len <= i + p.length) {
        const rest = sentence.replace(p, '');
        return wordsOf(rest) >= 3 ? p : null;
      }
    }
  }
  return null;
}

export interface DetectOptions {
  readonly headings: readonly RegExp[];
  readonly phrases: readonly RegExp[];
}

/** A page's findings (see the module's note), in the page's order. */
export function detectPage(pageId: string, units: readonly TextUnit[], o: DetectOptions): CleanupFinding[] {
  const out: CleanupFinding[] = [];
  const sections: string[] = [];
  for (const h of units) {
    if (h.unit !== 'heading' || !h.section) continue;
    if (sections.some((p) => within(h.section, p))) continue; // nested in a section already found
    const own = lastOf(h.section);
    const re = o.headings.find((r) => r.test(own));
    if (!re) continue;
    sections.push(h.section);
    const members = units.filter(
      (u) => u.documentId === h.documentId && within(u.section, h.section!) && u.blockId !== null,
    );
    const blockIds = [...new Set(members.map((u) => u.blockId!))];
    const text = members
      .filter((u) => u.unit !== 'heading' || u === h)
      .map((u) => u.text)
      .join('\n');
    const words = wordsOf(text);
    out.push({
      key: keyOf(pageId, 'section', text, h.section),
      kind: 'section',
      documentId: h.documentId,
      blockId: h.blockId,
      blockIds,
      heading: own,
      section: h.section,
      text,
      phrase: re.source,
      words,
      score: words,
      textHash: normHash(text),
    });
  }
  for (const u of units) {
    if (u.unit !== 'text') continue;
    if (sections.some((p) => within(u.section, p))) continue;
    for (const s of passageSentences(u.text)) {
      let hit: { re: RegExp; at: number; len: number } | null = null;
      for (const re of o.phrases) {
        const m = new RegExp(re.source, re.flags.replace('g', '')).exec(s);
        if (m) {
          hit = { re, at: m.index, len: m[0].length };
          break;
        }
      }
      if (!hit) continue;
      const clause = clauseOf(s, hit.at, hit.len);
      const text = clause ?? s;
      const words = wordsOf(text);
      out.push({
        key: keyOf(pageId, clause ? 'clause' : 'sentence', text, u.blockId),
        kind: clause ? 'clause' : 'sentence',
        documentId: u.documentId,
        blockId: u.blockId,
        blockIds: u.blockId ? [u.blockId] : [],
        heading: null,
        section: u.section,
        text,
        phrase: hit.re.source,
        words,
        score: words,
        textHash: normHash(text),
      });
    }
  }
  return out;
}

// ============================================================================================ unique content

export type ItemKind = 'name' | 'date' | 'figure' | 'quoted';
export interface UniqueItem {
  readonly kind: ItemKind;
  readonly text: string;
}

/** Capitalised words that open sentences and name no one. */
const NOT_NAMES = new Set([
  'a',
  'an',
  'the',
  'it',
  'its',
  'this',
  'that',
  'these',
  'those',
  'he',
  'she',
  'they',
  'his',
  'her',
  'their',
  'in',
  'on',
  'at',
  'as',
  'but',
  'and',
  'or',
  'when',
  'after',
  'before',
  'under',
  'until',
  'since',
  'while',
  'some',
  'many',
  'there',
  'here',
  'what',
  'which',
  'who',
  'where',
  'why',
  'how',
  'if',
  'then',
  'thus',
  'so',
  'for',
  'from',
  'with',
  'by',
  'of',
  'to',
  'no',
  'not',
  'all',
  'each',
  'every',
  'both',
  'one',
  'once',
  'also',
  'later',
  'earlier',
  'during',
  'former',
  'formerly',
  'originally',
  'previously',
  'note',
]);
const CONNECT = String.raw`(?:\s+(?:al-|bin\s+|bint\s+|ibn\s+|von\s+|van\s+|de\s+|of\s+(?:the\s+)?|the\s+)?)`;
const NAME = new RegExp(String.raw`\p{Lu}[\p{L}'’-]+(?:${CONNECT}\p{Lu}[\p{L}'’-]+)*`, 'gu');
const DATE =
  /\b(?:\p{Lu}[\p{L}'’-]+\s+\d{1,2}(?:st|nd|rd|th)?,\s*)?(?:[1-5][AE]|AA)\s+\d{1,3}(?:,\d{3})*(?:\s*[–—-]\s*(?:(?:[1-5][AE]|AA)\s+)?\d{1,3}(?:,\d{3})*)?\b/gu;
const FIGURE = /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+(?:\.\d+)?\b/gu;
const QUOTED = /[“"‘]([^”"’]{2,120})[”"’]/gu;

/** What a removal could lose (each once, in order): names, dates, figures and quoted terms. */
export function uniqueItems(text: string): UniqueItem[] {
  const out: UniqueItem[] = [];
  const seen = new Set<string>();
  const push = (kind: ItemKind, t: string) => {
    const k = `${kind}:${normText(t)}`;
    if (normText(t) === '' || seen.has(k)) return;
    seen.add(k);
    out.push({ kind, text: t.trim() });
  };
  const spans: [number, number][] = [];
  for (const m of text.matchAll(DATE)) {
    push('date', m[0]);
    spans.push([m.index, m.index + m[0].length]);
  }
  for (const m of text.matchAll(FIGURE))
    if (!spans.some(([a, b]) => m.index >= a && m.index < b)) push('figure', m[0]);
  for (const m of text.matchAll(QUOTED)) push('quoted', m[1]!);
  for (const m of text.matchAll(NAME)) {
    const words = m[0].split(/\s+/u);
    // A lone capitalised word that opens a sentence (or is a common word) names nothing.
    while (words.length > 0 && NOT_NAMES.has(words[0]!.toLowerCase())) words.shift();
    if (words.length === 0) continue;
    const t = words.join(' ');
    const before = text.slice(0, m.index).trimEnd();
    const opens = before === '' || /[.!?:]$/u.test(before);
    if (words.length === 1 && opens && m[0] === t) continue;
    if (/^(?:[1-5][AE]|AA)$/u.test(t)) continue;
    push('name', t);
  }
  return out;
}

export type Accounted = 'superseded' | 'present' | 'moved';
export interface AccountingEntry {
  readonly item: string;
  readonly as: Accounted;
  /** `present`: where it still stands (a page id; default: this page). `moved`: the page it moves to. */
  readonly where?: string | undefined;
  /** `superseded`: what supersedes it (the current text or page). */
  readonly note?: string | undefined;
}

export interface AccountingCheck {
  readonly items: readonly (UniqueItem & {
    readonly as: Accounted | null;
    readonly verified: boolean;
    readonly why?: string;
  })[];
  readonly unaccounted: readonly UniqueItem[];
  readonly unverified: readonly { item: string; why: string }[];
  readonly moved: readonly string[];
  readonly ok: boolean;
}

/**
 * Every item the removal loses accounted for: `superseded` (with a note of what supersedes it), `present` (verified:
 * it still stands on the page once the text is gone, or on the current-canon page named), `moved` (to the page named:
 * a proposal only). `present` is checked by `stands` (the page's remaining text, or another page through the index).
 */
export function checkAccounting(
  removed: string,
  entries: readonly AccountingEntry[],
  stands: (item: string, where: string | undefined) => boolean,
): AccountingCheck {
  const items = uniqueItems(removed);
  const byKey = new Map(entries.map((e) => [normText(e.item), e]));
  const unaccounted: UniqueItem[] = [];
  const unverified: { item: string; why: string }[] = [];
  const moved: string[] = [];
  const shown = items.map((it) => {
    const e = byKey.get(normText(it.text));
    if (!e) {
      unaccounted.push(it);
      return { ...it, as: null, verified: false };
    }
    if (e.as === 'present') {
      const ok = stands(it.text, e.where);
      if (!ok) unverified.push({ item: it.text, why: `“${it.text}” is not found where you said it stands` });
      return { ...it, as: e.as, verified: ok, ...(ok ? {} : { why: 'not found there' }) };
    }
    if (e.as === 'superseded' && (!e.note || e.note.trim() === '')) {
      unverified.push({ item: it.text, why: `say what supersedes “${it.text}” (note)` });
      return { ...it, as: e.as, verified: false, why: 'no note' };
    }
    if (e.as === 'moved') {
      if (!e.where) {
        unverified.push({ item: it.text, why: `name the page “${it.text}” moves to (where)` });
        return { ...it, as: e.as, verified: false, why: 'no page' };
      }
      moved.push(it.text);
    }
    return { ...it, as: e.as, verified: true };
  });
  return {
    items: shown,
    unaccounted,
    unverified,
    moved,
    ok: unaccounted.length === 0 && unverified.length === 0,
  };
}
