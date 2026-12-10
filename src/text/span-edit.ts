/**
 * C1.1 (ADR 0099): the ONE block-level text editor every planner uses (the clean-up, the Inconsistencies Fix, the
 * consistency pick, the chronology prose fix, the audits' line fixes). Arkona's pages bold dates and names, link and
 * mention inside most sentences, so an edit made only inside a single text run left most findings un-actionable; this
 * edits a span of a block's text WHEREVER its marks, links, mentions and line breaks fall.
 *
 * - **The span** is plain text, as a finding holds it, matched against the block's plain-text projection (exactly the
 *   text `placedText` reads: text runs, a line break as a new line, a mention by its label, white space collapsed),
 *   tolerant of white space and of typographic quotes, dashes and ellipses.
 * - **A replacement** is narrowed first to what actually changes (the common start and end of the old and new text are
 *   left exactly as they are, marks, links and mentions included). The new text takes the marks of the text where the
 *   change begins; Markdown with formatting of its own (`**4A 600**`) keeps its own.
 * - **Mentions and links** inside the changed part stay where their display text survives verbatim in the new text;
 *   otherwise they go, and are listed ("removes the mention of X").
 * - **A deletion** removes every node wholly inside the span, trims the text runs it covers in part, keeps the marks of
 *   what survives, and tidies the seam (a double space, an orphaned ", " or "; ", a sentence left without its full stop).
 * - **Inline nodes the bridge cannot write** (an inline icon) are never cut or dropped: a change that would take one
 *   is refused with what is in the way (the dashboard's Edit and apply then holds the block), unless `force` asks for the
 *   best suggestion (the node kept beside the change), as the Edit and apply pre-fill does.
 *
 * Pure functions over LegendKeeper runs and blocks; the planners write the result through the block-by-block path
 * (`planBlockwise`), so unchanged blocks keep their ids and every field.
 */
import { editableInline } from '../markdown/index.js';
import { BOOL_MARKS, canon, mentionLabel } from '../markdown/model.js';
import { parseInlineText } from '../markdown/parse.js';
import { placedText } from './runs.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

// ------------------------------------------------------------------------------------------------ atoms

type Atom =
  | { readonly t: 'c'; readonly ch: string; readonly props: Obj }
  | {
      readonly t: 'n';
      readonly kind: 'mention' | 'break' | 'other';
      readonly node: Obj;
      readonly label: string;
    };

const isTextRun = (r: Obj): boolean => typeof r.text === 'string';

function atomsOf(runs: readonly unknown[]): Atom[] {
  const out: Atom[] = [];
  for (const r of runs) {
    if (!isObj(r)) continue;
    if (isTextRun(r)) {
      const { text, ...props } = r;
      const t = text as string;
      for (let k = 0; k < t.length; k++) out.push({ t: 'c', ch: t[k]!, props });
    } else if (r.break === true) out.push({ t: 'n', kind: 'break', node: r, label: '\n' });
    else if (isObj(r.mention)) out.push({ t: 'n', kind: 'mention', node: r, label: mentionLabel(r.mention) });
    else out.push({ t: 'n', kind: 'other', node: r, label: '' });
  }
  return out;
}

/** Atoms back into runs: neighbouring characters with the same fields make one text run; nodes exactly as they were. */
function runsOf(atoms: readonly Atom[]): Obj[] {
  const out: Obj[] = [];
  let buf = '';
  let props: Obj | null = null;
  let key = '';
  const flush = () => {
    if (props && buf !== '') out.push({ text: buf, ...props });
    buf = '';
    props = null;
  };
  for (const a of atoms) {
    if (a.t === 'n') {
      flush();
      out.push(a.node);
      continue;
    }
    const k = canon(a.props);
    if (props && k !== key) flush();
    if (!props) {
      props = a.props;
      key = k;
    }
    buf += a.ch;
  }
  flush();
  return out;
}

/**
 * The atoms' projection, exactly as `placedText` reads the runs: each character of it with the first and last atom it
 * came from (a collapsed run of white space covers several), and where in a mention's label it falls.
 */
interface Projected {
  readonly text: string;
  /** For each character: the atoms [a, b] it came from, and its place in a mention's label (-1: not in one). */
  readonly at: readonly { readonly a: number; readonly b: number; readonly inLabel: number }[];
}

function project(atoms: readonly Atom[]): Projected {
  const raw: { ch: string; atom: number; inLabel: number }[] = [];
  atoms.forEach((x, i) => {
    if (x.t === 'c') raw.push({ ch: x.ch, atom: i, inLabel: -1 });
    else if (x.kind === 'break') raw.push({ ch: '\n', atom: i, inLabel: -1 });
    else if (x.kind === 'mention')
      for (let k = 0; k < x.label.length; k++) raw.push({ ch: x.label[k]!, atom: i, inLabel: k });
  });
  let text = '';
  const at: { a: number; b: number; inLabel: number }[] = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i]!;
    if (/\s/u.test(r.ch)) {
      let j = i;
      while (j + 1 < raw.length && /\s/u.test(raw[j + 1]!.ch)) j++;
      text += ' ';
      at.push({ a: r.atom, b: raw[j]!.atom, inLabel: r.inLabel });
      i = j;
      continue;
    }
    text += r.ch;
    at.push({ a: r.atom, b: r.atom, inLabel: r.inLabel });
  }
  let s = 0;
  let e = text.length;
  while (s < e && text[s] === ' ') s++;
  while (e > s && text[e - 1] === ' ') e--;
  return { text: text.slice(s, e), at: at.slice(s, e) };
}

// ------------------------------------------------------------------------------------------------ matching

/** One character folded for matching: typographic quotes and dashes as plain ones, every space alike. */
export function foldChar(c: string): string {
  if (/\s/u.test(c)) return ' ';
  if (/[‘’‚‛′`´]/u.test(c)) return "'";
  if (/[“”„‟″«»]/u.test(c)) return '"';
  if (/[‐‑‒–—―−]/u.test(c)) return '-';
  return c;
}

/** Text folded for matching, with where each folded character came from (an ellipsis is three full stops). */
function fold(text: string): { s: string; from: number[] } {
  let s = '';
  const from: number[] = [];
  let space = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '­' || c === '​' || c === '‌' || c === '‍' || c === '﻿') continue;
    const f = c === '…' ? '...' : foldChar(c);
    if (f === ' ') {
      if (space) continue;
      space = true;
    } else space = false;
    for (const x of f) {
      s += x;
      from.push(i);
    }
  }
  return { s, from };
}

/**
 * Every place `target` stands in `text` (the projection), tolerant of white space and typographic differences:
 * `{ at, len }` in `text`'s own characters, in order.
 */
export function findSpans(text: string, target: string): { at: number; len: number }[] {
  const t = fold(target.trim()).s.trim();
  if (t === '') return [];
  const h = fold(text);
  const out: { at: number; len: number }[] = [];
  const push = (i: number, n: number) => {
    const at = h.from[i]!;
    const end = h.from[i + n - 1]! + 1;
    // An ellipsis matched in part counts whole.
    out.push({ at, len: end - at });
  };
  for (let i = h.s.indexOf(t); i >= 0; i = h.s.indexOf(t, i + 1)) push(i, t.length);
  if (out.length > 0) return out;
  // A space the finding has and the page lacks (or the other way round), around punctuation.
  const re = new RegExp(
    [...t]
      .map((c) => (c === ' ' ? '\\s*' : c.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')))
      .join('')
      .replace(/(?:\\s\*)+/gu, '\\s*'),
    'gu',
  );
  for (let m = re.exec(h.s); m; m = re.exec(h.s)) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    push(m.index, m[0].length);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ the edit

export type SpanRefusal =
  'NOT_FOUND' | 'AMBIGUOUS' | 'UNSUPPORTED_INLINE' | 'CUTS_MENTION' | 'BAD_MARKDOWN' | 'CROSSES_BLOCKS';

export interface SpanEditOk {
  readonly ok: true;
  readonly runs: Obj[];
  /** The block's text before and after (as `placedText` reads it). */
  readonly before: string;
  readonly after: string;
  /** What the edit removes besides text: "the mention of X", "the link “Y”". */
  readonly removed: readonly string[];
  /** Nothing is left (no text, no mention, no node): the block can go. */
  readonly empty: boolean;
  /** With `force`: what had to be bent to make the suggestion (the reason an automatic plan stopped). */
  readonly forced: readonly string[];
}

export interface SpanEditRefused {
  readonly ok: false;
  readonly code: SpanRefusal;
  readonly why: string;
}

export type SpanEditResult = SpanEditOk | SpanEditRefused;

export interface SpanEditOptions {
  /** The replacement is inline Markdown: formatting of its own is honoured. */
  readonly markdown?: boolean;
  /** Tidy the seam of a deletion (default true). */
  readonly tidy?: boolean;
  /** Make the best suggestion even where the automatic edit would stop (Edit and apply's pre-fill). */
  readonly force?: boolean;
}

const MARK_KEYS: readonly string[] = [...BOOL_MARKS, 'link', 'color', 'highlight'];
const markKey = (p: Obj): string =>
  canon(
    Object.fromEntries(MARK_KEYS.filter((k) => p[k] !== undefined && p[k] !== false).map((k) => [k, p[k]])),
  );
const isWs = (a: Atom | undefined): boolean => a !== undefined && a.t === 'c' && /\s/u.test(a.ch);
const isBreak = (a: Atom | undefined): boolean => a !== undefined && a.t === 'n' && a.kind === 'break';
const chOf = (a: Atom | undefined): string | null => (a && a.t === 'c' ? a.ch : null);
const sameChar = (a: string, b: string): boolean => a === b || foldChar(a) === foldChar(b);
const withoutLink = (p: Obj): Obj => {
  const { link: _l, ...rest } = p;
  return rest;
};

/** The replacement as atoms, and whether it carries formatting of its own. */
function replacementAtoms(
  replacement: string,
  markdown: boolean,
): { atoms: Atom[]; formatted: boolean } | { why: string } {
  if (!markdown) return { atoms: textAtoms(replacement, {}), formatted: false };
  const parsed = parseInlineText(replacement.replace(/\r?\n/gu, ' '));
  if (parsed.runs === null) return { why: parsed.why };
  const atoms = atomsOf(parsed.runs);
  const formatted = atoms.some((a) => a.t === 'n' || markKey(a.props) !== canon({}));
  if (!formatted)
    return { atoms: textAtoms(atoms.map((a) => (a.t === 'c' ? a.ch : '')).join(''), {}), formatted };
  return { atoms, formatted };
}

function textAtoms(s: string, props: Obj): Atom[] {
  const out: Atom[] = [];
  for (let k = 0; k < s.length; k++) {
    const ch = s[k]!;
    if (ch === '\n') out.push({ t: 'n', kind: 'break', node: { break: true }, label: '\n' });
    else out.push({ t: 'c', ch, props });
  }
  return out;
}

/** How the old atoms and the new ones match at one end: the count of each consumed. */
function matchEnd(
  old: readonly Atom[],
  neu: readonly Atom[],
  formatted: boolean,
  fromEnd: boolean,
  limitOld: number,
  limitNew: number,
): { o: number; n: number } {
  let o = 0;
  let n = 0;
  const O = (i: number) => old[fromEnd ? old.length - 1 - i : i];
  const N = (i: number) => neu[fromEnd ? neu.length - 1 - i : i];
  for (;;) {
    if (o >= limitOld) break;
    const a = O(o)!;
    if (a.t === 'n' && a.kind === 'other') {
      // Invisible in the text: it stays where it is.
      o++;
      continue;
    }
    if (n >= limitNew) break;
    const b = N(n)!;
    if (a.t === 'c' && b.t === 'c') {
      if (!sameChar(a.ch, b.ch)) break;
      if (formatted && markKey(a.props) !== markKey(b.props)) break;
      o++;
      n++;
      continue;
    }
    if (a.t === 'n' && a.kind === 'break' && (isBreak(b) || isWs(b))) {
      o++;
      n++;
      continue;
    }
    if (a.t === 'n' && a.kind === 'mention') {
      if (b.t === 'n' && b.kind === 'mention') {
        if (canon(a.node) !== canon(b.node)) break;
        o++;
        n++;
        continue;
      }
      if (formatted) break;
      // Its label spelt out in the new text: the mention stays.
      const L = a.label.length;
      if (L === 0 || n + L > limitNew) break;
      let ok = true;
      for (let k = 0; k < L && ok; k++) {
        const x = N(fromEnd ? n + L - 1 - k : n + k);
        ok = x !== undefined && x.t === 'c' && sameChar(x.ch, a.label[k]!);
      }
      if (!ok) break;
      o++;
      n += L;
      continue;
    }
    break;
  }
  return { o, n };
}

/** The props new text takes: of the first character changed, else the one before, else the one after. */
function baseProps(atoms: readonly Atom[], from: number, to: number): Obj {
  for (let i = from; i < to; i++) {
    const a = atoms[i]!;
    if (a.t === 'c' && !/\s/u.test(a.ch)) return a.props;
  }
  for (let i = from - 1; i >= 0; i--) {
    const a = atoms[i]!;
    if (a.t === 'c' && !/\s/u.test(a.ch)) return withoutLink(a.props);
    if (a.t === 'n' && a.kind !== 'other') break;
  }
  for (let i = to; i < atoms.length; i++) {
    const a = atoms[i]!;
    if (a.t === 'c' && !/\s/u.test(a.ch)) return withoutLink(a.props);
    if (a.t === 'n' && a.kind !== 'other') break;
  }
  return {};
}

/**
 * Edits the runs: the `len` characters of the projection at `at` become `replacement` (empty: deleted). See the
 * module's note.
 */
export function editRunsAt(
  runs: readonly unknown[],
  at: number,
  len: number,
  replacement: string,
  o: SpanEditOptions = {},
): SpanEditResult {
  const atoms = atomsOf(runs);
  const p = project(atoms);
  const before = p.text;
  if (len <= 0 || at < 0 || at + len > p.text.length)
    return { ok: false, code: 'NOT_FOUND', why: 'the text is not in the block' };
  const forced: string[] = [];
  const rep = replacementAtoms(replacement, o.markdown === true);
  if ('why' in rep)
    return { ok: false, code: 'BAD_MARKDOWN', why: `the new text cannot be read: ${rep.why}` };
  let neu = rep.atoms;
  const deleting = neu.length === 0 || neu.every((a) => isWs(a));
  if (deleting) neu = [];
  const A = p.at[at]!.a;
  const B = p.at[at + len - 1]!.b;
  // A mention the span starts or ends inside.
  const first = p.at[at]!;
  const last = p.at[at + len - 1]!;
  const startCut = first.inLabel > 0;
  const lastAtom = atoms[last.b]!;
  const endCut = last.inLabel >= 0 && lastAtom.t === 'n' && last.inLabel < lastAtom.label.length - 1;
  if (startCut || endCut) {
    const m = (startCut ? atoms[first.a] : lastAtom) as Extract<Atom, { t: 'n' }>;
    if (deleting && !o.force)
      return {
        ok: false,
        code: 'CUTS_MENTION',
        why: `it cuts through the mention of ${m.label}: only part of it would go`,
      };
    if (deleting) forced.push(`the mention of ${m.label} is cut by the span: it is removed whole`);
    else {
      // The whole mention is taken into the change, its label spelt out around the new text.
      if (startCut) {
        const lead = (atoms[first.a] as Extract<Atom, { t: 'n' }>).label.slice(0, first.inLabel);
        neu = [...textAtoms(lead, neu[0]?.t === 'c' ? neu[0].props : {}), ...neu];
      }
      if (endCut) {
        const tail = lastAtom.label.slice(last.inLabel + 1);
        const z = neu[neu.length - 1];
        neu = [...neu, ...textAtoms(tail, z?.t === 'c' ? z.props : {})];
      }
    }
  }
  // Narrow the change to what actually differs.
  const old = atoms.slice(A, B + 1);
  const pre = matchEnd(old, neu, rep.formatted, false, old.length, neu.length);
  const suf = matchEnd(old, neu, rep.formatted, true, old.length - pre.o, neu.length - pre.n);
  const oa = A + pre.o;
  const ob = B + 1 - suf.o; // exclusive
  const mid = neu.slice(pre.n, neu.length - suf.n);
  if (oa >= ob && mid.length === 0 && !deleting)
    return { ok: false, code: 'NOT_FOUND', why: 'the new text is the text as it stands' };
  // Inline nodes the bridge cannot write, inside the part that changes.
  const blocked = atoms.slice(oa, ob).filter((a) => a.t === 'n' && a.kind === 'other');
  if (blocked.length > 0 && !o.force)
    return {
      ok: false,
      code: 'UNSUPPORTED_INLINE',
      why: `it runs over ${blocked.length === 1 ? 'an inline element' : `${blocked.length} inline elements`} the bridge cannot write (an inline icon or embed), which is never cut or dropped`,
    };
  if (blocked.length > 0)
    forced.push('an inline element the bridge cannot write is inside it: it is kept, after the change');
  // The new middle.
  const removed: string[] = [];
  const base = baseProps(atoms, oa, ob);
  let middle: Atom[] = mid.map((a) =>
    a.t === 'c' && !rep.formatted ? { t: 'c', ch: a.ch, props: base } : a,
  );
  const midText = () => middle.map((a) => (a.t === 'c' ? a.ch : '\u0000')).join('');
  // Mentions in the changed part: kept where their label survives verbatim.
  let cursor = 0;
  for (const a of atoms.slice(oa, ob)) {
    if (a.t !== 'n' || a.kind !== 'mention') continue;
    const i = a.label === '' ? -1 : midText().indexOf(a.label, cursor);
    if (i < 0) {
      removed.push(`the mention of ${a.label || 'a page'}`);
      continue;
    }
    middle = [...middle.slice(0, i), a, ...middle.slice(i + a.label.length)];
    cursor = i + 1;
  }
  // Links in the changed part: kept on their text where it survives verbatim.
  const segs: { text: string; props: Obj; whole: boolean }[] = [];
  for (let i = oa; i < ob; i++) {
    const a = atoms[i]!;
    if (a.t !== 'c' || typeof a.props.link !== 'string') continue;
    let j = i;
    let s = '';
    while (j < ob) {
      const x = atoms[j]!;
      if (x.t !== 'c' || x.props.link !== a.props.link) break;
      s += x.ch;
      j++;
    }
    const outerBefore = atoms[i - 1];
    const outerAfter = atoms[j];
    const whole =
      !(i === oa && outerBefore?.t === 'c' && outerBefore.props.link === a.props.link) &&
      !(j === ob && outerAfter?.t === 'c' && outerAfter.props.link === a.props.link);
    segs.push({ text: s.trim(), props: a.props, whole });
    i = j - 1;
  }
  cursor = 0;
  for (const sgm of segs) {
    if (sgm.text === '') continue;
    const i = midText().indexOf(sgm.text, cursor);
    if (i < 0) {
      if (sgm.whole) removed.push(`the link “${sgm.text}”`);
      continue;
    }
    for (let k = i; k < i + sgm.text.length; k++) {
      const x = middle[k]!;
      if (x.t === 'c')
        middle[k] = {
          t: 'c',
          ch: x.ch,
          props: rep.formatted ? { ...x.props, link: sgm.props.link } : sgm.props,
        };
    }
    cursor = i + sgm.text.length;
  }
  if (blocked.length > 0) middle = [...middle, ...blocked];
  if (deleting) {
    for (const a of atoms.slice(oa, ob))
      if (a.t === 'n' && a.kind === 'mention' && !removed.includes(`the mention of ${a.label}`))
        removed.push(`the mention of ${a.label || 'a page'}`);
  }
  let out = [...atoms.slice(0, oa), ...middle, ...atoms.slice(ob)];
  out = tidySeam(
    out,
    oa,
    oa + middle.length,
    deleting && o.tidy !== false,
    deleting ? terminatorOf(atoms.slice(A, B + 1)) : null,
  );
  const outRuns = runsOf(out);
  const after = placedText(outRuns).text;
  const empty = after === '' && !out.some((a) => a.t === 'n' && a.kind !== 'break');
  return { ok: true, runs: outRuns, before, after, removed: [...new Set(removed)], empty, forced };
}

/** The sentence-ending mark a deleted span ended with. */
function terminatorOf(span: readonly Atom[]): string | null {
  const s = span
    .map((a) => (a.t === 'c' ? a.ch : a.t === 'n' && a.kind === 'mention' ? a.label : ' '))
    .join('')
    .trim()
    .replace(/[”’"')\]]+$/u, '');
  const m = /[.!?]$/u.exec(s);
  return m ? m[0] : null;
}

const OPENERS = /[(“‘"'[«]/u;
const CLOSING_PUNCT = /[,.;:!?)\]”’»]/u;

/** The seam of an edit made readable (see the module's note). */
function tidySeam(atomsIn: Atom[], a: number, b: number, deletion: boolean, term: string | null): Atom[] {
  const atoms = [...atomsIn];
  let s = a;
  let e = b; // the new middle is [s, e)
  // White space doubled at either edge of the new text.
  const dropAt = (i: number) => {
    atoms.splice(i, 1);
    if (i < s) s--;
    if (i < e) e--;
  };
  if (!deletion) {
    while (e > s && isWs(atoms[e - 1]) && (isWs(atoms[e]) || e === atoms.length)) dropAt(e - 1);
    while (e > s && isWs(atoms[s]) && (s === 0 || isWs(atoms[s - 1]))) dropAt(s);
    return atoms;
  }
  // A deletion: L is atoms[0, s), R is atoms[s, …).
  const L = () => atoms[s - 1];
  const R = () => atoms[s];
  const visibleR = (): Atom | undefined => {
    for (let i = s; i < atoms.length; i++) {
      const x = atoms[i]!;
      if (isWs(x)) continue;
      if (x.t === 'n' && x.kind === 'other') continue;
      return x;
    }
    return undefined;
  };
  const rEmpty = () => visibleR() === undefined;
  // (a) white space before the seam where the right begins with white space or punctuation, or ends the block.
  while (
    s > 0 &&
    isWs(L()) &&
    (rEmpty() || isWs(R()) || (chOf(R()) !== null && CLOSING_PUNCT.test(chOf(R())!)))
  )
    dropAt(s - 1);
  const visibleL = (): Atom | undefined => {
    for (let i = s - 1; i >= 0; i--) {
      const x = atoms[i]!;
      if (x.t === 'n' && x.kind === 'other') continue;
      return x;
    }
    return undefined;
  };
  // (b) white space after the seam at the block's start, or after white space or a line break.
  const firstR = (): number => {
    let j = s;
    while (
      j < atoms.length &&
      atoms[j]!.t === 'n' &&
      (atoms[j] as Extract<Atom, { t: 'n' }>).kind === 'other'
    )
      j++;
    return j;
  };
  for (let j = firstR(); j < atoms.length && isWs(atoms[j]); j = firstR()) {
    const l = visibleL();
    if (!(l === undefined || isWs(l) || isBreak(l))) break;
    dropAt(j);
  }
  // (g) at the block's start: an orphaned ", " or "; ".
  if (visibleL() === undefined)
    for (
      let j = firstR();
      j < atoms.length && (isWs(atoms[j]) || /[,;:]/u.test(chOf(atoms[j]) ?? ''));
      j = firstR()
    )
      dropAt(j);
  const lc = chOf(L());
  if (s > 0 && lc !== null && /[,;:]/u.test(lc)) {
    const rv = visibleR();
    const rc = chOf(rv);
    if (rc !== null && /[,;:.!?]/u.test(rc))
      dropAt(s - 1); // (c) "A, , B" and "A, ." keep the right one
    else if (rv === undefined)
      atoms[s - 1] = { t: 'c', ch: term ?? '.', props: (L() as Extract<Atom, { t: 'c' }>).props }; // (d) "A; " → "A."
    else if (term && rc !== null && /\p{Lu}/u.test(rc))
      atoms[s - 1] = { t: 'c', ch: term, props: (L() as Extract<Atom, { t: 'c' }>).props }; // (e)
  } else if (s > 0 && term && lc !== null && /[\p{L}\p{N}”’"')\]]/u.test(lc)) {
    // (f) a sentence left without its full stop.
    const rv = visibleR();
    const rc = chOf(rv);
    if (rv === undefined || (rc !== null && /\p{Lu}/u.test(rc)) || (rv.t === 'n' && rv.kind === 'mention')) {
      atoms.splice(s, 0, { t: 'c', ch: term, props: withoutLink((L() as Extract<Atom, { t: 'c' }>).props) });
      s++;
    }
  }
  // (h) two words run together.
  const l2 = L();
  const r2 = R();
  if (
    s > 0 &&
    s < atoms.length &&
    l2 &&
    r2 &&
    !isWs(l2) &&
    !isWs(r2) &&
    !isBreak(l2) &&
    !isBreak(r2) &&
    !(l2.t === 'n' && l2.kind === 'other') &&
    !(r2.t === 'n' && r2.kind === 'other') &&
    !(chOf(l2) !== null && OPENERS.test(chOf(l2)!)) &&
    !(chOf(r2) !== null && CLOSING_PUNCT.test(chOf(r2)!))
  )
    atoms.splice(s, 0, { t: 'c', ch: ' ', props: l2.t === 'c' ? withoutLink(l2.props) : {} });
  return atoms;
}

/** Finds `target` in the runs' text and edits it (see `editRunsAt`). */
export function editRuns(
  runs: readonly unknown[],
  target: string,
  replacement: string,
  o: SpanEditOptions & { readonly occurrence?: number | 'first' } = {},
): SpanEditResult {
  const { text } = placedText(runs);
  const hits = findSpans(text, target);
  if (hits.length === 0)
    return {
      ok: false,
      code: 'NOT_FOUND',
      why: 'the text no longer reads so in its block (the page changed)',
    };
  let hit = hits[0]!;
  if (typeof o.occurrence === 'number') {
    if (!hits[o.occurrence])
      return { ok: false, code: 'NOT_FOUND', why: 'the text no longer stands there in its block' };
    hit = hits[o.occurrence]!;
  } else if (hits.length > 1 && o.occurrence !== 'first' && !o.force)
    return {
      ok: false,
      code: 'AMBIGUOUS',
      why: 'the text stands more than once in its block: which one is meant cannot be told',
    };
  return editRunsAt(runs, hit.at, hit.len, replacement, o);
}

// ------------------------------------------------------------------------------------------------ blocks

/** One text part of a block: a block with its own `content` (a paragraph, a heading, a list item's or a cell's paragraph). */
export interface TextPart {
  readonly blockId: string;
  readonly kind: string;
  readonly runs: readonly unknown[];
}

/** The text parts of a block, in order (the block itself, or the paragraphs inside a list item, a cell, a callout). */
export function textPartsOf(block: unknown): TextPart[] {
  const out: TextPart[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 16 || !isObj(v)) return;
    if (Array.isArray(v.content) && typeof v.id === 'string') {
      out.push({
        blockId: v.id,
        kind: typeof v.kind === 'string' ? v.kind : 'paragraph',
        runs: v.content as unknown[],
      });
      return;
    }
    if (Array.isArray(v.children)) for (const c of v.children as unknown[]) walk(c, depth + 1);
  };
  walk(block, 0);
  return out;
}

export function findBlockIn(list: readonly unknown[], id: string): Obj | null {
  for (const b of list) {
    if (!isObj(b)) continue;
    if (b.id === id) return b;
    if (Array.isArray(b.children)) {
      const hit = findBlockIn(b.children as unknown[], id);
      if (hit) return hit;
    }
  }
  return null;
}

/** The block of `id` and the blocks after it at its level (for a span that runs on into the next block). */
function withNext(list: readonly unknown[], id: string): Obj[] | null {
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (!isObj(b)) continue;
    if (b.id === id) return list.slice(i, i + 3).filter(isObj);
    if (Array.isArray(b.children)) {
      const hit = withNext(b.children as unknown[], id);
      if (hit) return hit;
    }
  }
  return null;
}

/** A block's editable Markdown (its text parts' lines, as the dashboard's Edit and apply holds them). */
export function partMarkdown(runs: readonly unknown[]): string {
  return editableInline(runs).markdown;
}

export interface BlockChange {
  readonly blockId: string;
  /** Before and after as plain text, and as Markdown (the dashboard's preview). */
  readonly before: string;
  readonly after: string;
  readonly beforeMarkdown: string;
  readonly afterMarkdown: string;
  /** The block is left empty and is removed. */
  readonly removedBlock: boolean;
}

export interface SpanPlanOk {
  readonly ok: true;
  /** The new content of each block changed (null: the block is removed). */
  readonly content: ReadonlyMap<string, Obj[] | null>;
  readonly changes: readonly BlockChange[];
  readonly removed: readonly string[];
}

/** Where an automatic plan stopped: why, and the affected blocks as Markdown with the suggestion applied as far as it could be. */
export interface SpanPlanStopped {
  readonly ok: false;
  readonly code: SpanRefusal | 'BLOCK_GONE';
  readonly why: string;
  readonly blocks: readonly {
    readonly blockId: string;
    readonly markdown: string;
    readonly suggested: string;
  }[];
}

export type SpanPlan = SpanPlanOk | SpanPlanStopped;

export interface SpanRequest {
  /** The block the text stands in (or a block holding it: a list item, a table cell, a callout). */
  readonly blockId: string;
  readonly target: string;
  /** Empty: delete. */
  readonly replacement: string;
  readonly markdown?: boolean;
  readonly occurrence?: number | 'first';
}

/**
 * Plans one span edit on a document's body: found in the block's text parts (or running on into the next block), the
 * edit made there, every other block as it was. See the module's note.
 */
export function planSpan(body: readonly unknown[], req: SpanRequest): SpanPlan {
  const block = findBlockIn(body, req.blockId);
  if (!block)
    return {
      ok: false,
      code: 'BLOCK_GONE',
      why: 'its block is no longer on the page (the page changed)',
      blocks: [],
    };
  const parts = textPartsOf(block);
  const stopped = (code: SpanRefusal, why: string, ps: readonly TextPart[]): SpanPlanStopped => ({
    ok: false,
    code,
    why,
    blocks: ps.map((x) => {
      const markdown = partMarkdown(x.runs);
      const forcedEdit = editRuns(x.runs, req.target, req.replacement, {
        ...(req.markdown ? { markdown: true } : {}),
        force: true,
        occurrence: 'first',
      });
      return {
        blockId: x.blockId,
        markdown,
        suggested: forcedEdit.ok ? (forcedEdit.empty ? '' : partMarkdown(forcedEdit.runs)) : markdown,
      };
    }),
  });
  // In one part.
  let ambiguous: TextPart | null = null;
  for (const part of parts) {
    const r = editRuns(part.runs, req.target, req.replacement, {
      ...(req.markdown ? { markdown: true } : {}),
      ...(req.occurrence !== undefined ? { occurrence: req.occurrence } : {}),
    });
    if (r.ok) return planOk(new Map([[part.blockId, { part, r }]]));
    if (r.code === 'AMBIGUOUS') ambiguous ??= part;
    else if (r.code !== 'NOT_FOUND') return stopped(r.code, r.why, [part]);
  }
  if (ambiguous)
    return stopped(
      'AMBIGUOUS',
      'the text stands more than once in its block: which one is meant cannot be told',
      [ambiguous],
    );
  // Across parts: this block's, then the blocks after it.
  const seq = [...parts, ...(withNext(body, req.blockId)?.slice(1).flatMap(textPartsOf) ?? [])];
  for (let k = 0; k + 1 < seq.length; k++) {
    const a = seq[k]!;
    const b = seq[k + 1]!;
    const ta = placedText(a.runs).text;
    const tb = placedText(b.runs).text;
    const joined = `${ta} ${tb}`;
    const hit = findSpans(joined, req.target).find((h) => h.at < ta.length && h.at + h.len > ta.length + 1);
    if (!hit) continue;
    const inA = { at: hit.at, len: ta.length - hit.at };
    const inB = { at: 0, len: hit.at + hit.len - ta.length - 1 };
    const deleting = req.replacement.trim() === '';
    if (!deleting) {
      // Only what changes matters: in one of the two blocks, it is an edit of that block alone.
      const oldText = joined.slice(hit.at, hit.at + hit.len);
      const newText = req.markdown ? null : req.replacement;
      if (newText !== null) {
        let pfx = 0;
        while (pfx < oldText.length && pfx < newText.length && sameChar(oldText[pfx]!, newText[pfx]!)) pfx++;
        let sfx = 0;
        while (
          sfx < oldText.length - pfx &&
          sfx < newText.length - pfx &&
          sameChar(oldText[oldText.length - 1 - sfx]!, newText[newText.length - 1 - sfx]!)
        )
          sfx++;
        const from = hit.at + pfx;
        const to = hit.at + hit.len - sfx;
        const repl = newText.slice(pfx, newText.length - sfx);
        if (to <= ta.length && from < to) {
          const r = editRunsAt(a.runs, from, to - from, repl);
          if (r.ok) return planOk(new Map([[a.blockId, { part: a, r }]]));
          return stopped(r.ok ? 'NOT_FOUND' : r.code, r.ok ? '' : r.why, [a]);
        }
        if (from >= ta.length + 1 && from < to) {
          const r = editRunsAt(b.runs, from - ta.length - 1, to - from, repl);
          if (r.ok) return planOk(new Map([[b.blockId, { part: b, r }]]));
          return stopped(r.ok ? 'NOT_FOUND' : r.code, r.ok ? '' : r.why, [b]);
        }
      }
      return stopped(
        'CROSSES_BLOCKS',
        'the change runs from one paragraph into the next, so the new text cannot be placed in either alone',
        [a, b],
      );
    }
    const ra = inA.len > 0 ? editRunsAt(a.runs, inA.at, inA.len, '') : null;
    const rb = inB.len > 0 ? editRunsAt(b.runs, inB.at, inB.len, '') : null;
    if ((ra && !ra.ok) || (rb && !rb.ok)) {
      const bad = (ra && !ra.ok ? ra : rb) as SpanEditRefused;
      return stopped(bad.code, bad.why, [a, b]);
    }
    const m = new Map<string, { part: TextPart; r: SpanEditOk }>();
    if (ra && ra.ok) m.set(a.blockId, { part: a, r: ra });
    if (rb && rb.ok) m.set(b.blockId, { part: b, r: rb });
    return planOk(m);
  }
  return {
    ok: false,
    code: 'NOT_FOUND',
    why: 'the text no longer reads so in its block (the page changed)',
    blocks: parts.map((x) => ({
      blockId: x.blockId,
      markdown: partMarkdown(x.runs),
      suggested: partMarkdown(x.runs),
    })),
  };
}

function planOk(edits: ReadonlyMap<string, { part: TextPart; r: SpanEditOk }>): SpanPlanOk {
  const content = new Map<string, Obj[] | null>();
  const changes: BlockChange[] = [];
  const removed: string[] = [];
  for (const [id, { part, r }] of edits) {
    content.set(id, r.empty ? null : r.runs);
    changes.push({
      blockId: id,
      before: r.before,
      after: r.empty ? '' : r.after,
      beforeMarkdown: partMarkdown(part.runs),
      afterMarkdown: r.empty ? '' : partMarkdown(r.runs),
      removedBlock: r.empty,
    });
    removed.push(...r.removed);
  }
  return { ok: true, content, changes, removed: [...new Set(removed)] };
}

/**
 * The body with new contents put in (null: the block removed; a container left with no block in it goes too). Every
 * other block exactly as it was.
 */
export function applyContents(body: readonly unknown[], content: ReadonlyMap<string, Obj[] | null>): Obj[] {
  const walk = (list: readonly unknown[], inCell: boolean): Obj[] => {
    const out: Obj[] = [];
    for (const b of list) {
      if (!isObj(b)) continue;
      const id = typeof b.id === 'string' ? b.id : '';
      if (content.has(id)) {
        const c = content.get(id);
        // A table cell keeps its paragraph, empty: a row's cells stay.
        if (c === null && !inCell) continue;
        out.push({ ...b, content: c ?? [] });
        continue;
      }
      if (Array.isArray(b.children)) {
        const kids = walk(b.children as unknown[], b.kind === 'tableCell');
        const had = (b.children as unknown[]).length;
        // A list item, cell or callout whose only text block went: it goes with it (a table cell never: its row keeps it).
        if (had > 0 && kids.length === 0) continue;
        out.push(
          kids.length === had && kids.every((k, i) => k === (b.children as unknown[])[i])
            ? b
            : { ...b, children: kids },
        );
        continue;
      }
      out.push(b);
    }
    return out;
  };
  return walk(body, false);
}

/** For tests and previews: the projection of runs (the text `placedText` reads). */
export function projectionOf(runs: readonly unknown[]): string {
  return project(atomsOf(runs)).text;
}

/** A change at a place of the projection (as `placedText` reads the runs): `len` characters at `at` become `to`. */
export interface PlacedEdit {
  readonly at: number;
  readonly len: number;
  readonly to: string;
  readonly markdown?: boolean;
}

/** Whether a placed edit overlaps one already listed. */
export const placedOverlap = (list: readonly PlacedEdit[], e: PlacedEdit): boolean =>
  list.some((x) => x.at < e.at + e.len && e.at < x.at + x.len);

/**
 * Several placed edits of one run list, made right to left with the shared editor (each place stays as the projection
 * read it). The first that cannot be made stops it: its index, and why.
 */
export function applyPlacedEdits(
  runs: readonly unknown[],
  edits: readonly PlacedEdit[],
): { ok: true; runs: Obj[]; removed: string[] } | { ok: false; index: number; why: string } {
  let cur: Obj[] = runs.filter(isObj);
  const removed: string[] = [];
  const order = edits.map((e, i) => ({ e, i })).sort((a, b) => b.e.at - a.e.at);
  for (const { e, i } of order) {
    const r = editRunsAt(cur, e.at, e.len, e.to, e.markdown ? { markdown: true } : {});
    if (!r.ok) return { ok: false, index: i, why: r.why };
    cur = r.runs;
    removed.push(...r.removed);
  }
  return { ok: true, runs: cur, removed };
}
