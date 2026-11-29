/**
 * Text placed in its runs (v3 F4b's consistency pick, CR-2026-11-R4; shared since v3 F14, ADR 0084, by the
 * consistency fix and the chronology prose fix). A block's (or a sidebar field's) runs read as the full-text index reads
 * them, with the run and offset every character came from, so an edit is made in the ONE text run a value stands in,
 * there, and every other run, mark, link and mention is sent back exactly as it was.
 */
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Where a character of a block's (or a field's) text came from: a run, and the offset in its own text (-1: not text). */
export interface Origin {
  readonly run: number;
  readonly off: number;
}

/**
 * Runs' text as the full-text index reads it (a text run's own, a line break as a new line, a mention by its label),
 * whitespace collapsed and trimmed, as the check read it, with the origin of every character kept (the pick edits the
 * run a date stands in, there, and nothing else).
 */
export function placedText(runs: readonly unknown[]): { text: string; origin: Origin[] } {
  const raw: string[] = [];
  const from: Origin[] = [];
  runs.forEach((r, run) => {
    if (!isObj(r)) return;
    if (typeof r.text === 'string') {
      for (let k = 0; k < r.text.length; k++) {
        raw.push(r.text[k]!);
        from.push({ run, off: k });
      }
    } else if (r.break === true) {
      raw.push('\n');
      from.push({ run, off: -1 });
    } else if (isObj(r.mention)) {
      const m = r.mention;
      const label = typeof m.text === 'string' ? m.text : typeof m.name === 'string' ? m.name : '';
      for (let k = 0; k < label.length; k++) {
        raw.push(label[k]!);
        from.push({ run, off: -1 });
      }
    }
  });
  let text = '';
  const origin: Origin[] = [];
  let space = false;
  for (let i = 0; i < raw.length; i++) {
    if (/\s/u.test(raw[i]!)) {
      if (!space) {
        text += ' ';
        origin.push(from[i]!);
      }
      space = true;
      continue;
    }
    space = false;
    text += raw[i]!;
    origin.push(from[i]!);
  }
  let s = 0;
  let e = text.length;
  while (s < e && text[s] === ' ') s++;
  while (e > s && text[e - 1] === ' ') e--;
  return { text: text.slice(s, e), origin: origin.slice(s, e) };
}

/** The one text run `len` characters at `p` stand in, and their place in its own text; null when they cross runs. */
export function oneRun(
  origin: readonly Origin[],
  p: number,
  len: number,
): { run: number; a: number; b: number } | null {
  if (len <= 0 || p < 0 || p + len > origin.length) return null;
  const first = origin[p]!;
  for (let i = p; i < p + len; i++) {
    const o = origin[i]!;
    if (o.off < 0 || o.run !== first.run) return null;
  }
  return { run: first.run, a: first.off, b: origin[p + len - 1]!.off + 1 };
}

export interface RunEdit {
  readonly run: number;
  readonly a: number;
  readonly b: number;
  readonly to: string;
}

/**
 * The runs with these edits made (each in its run's own text, at its place); every other run, and every mark, exactly
 * as it was (the array is copied, never filtered).
 */
export function applyRunEdits(runs: readonly unknown[], edits: readonly RunEdit[]): unknown[] {
  const out = [...runs];
  for (const e of [...edits].sort((x, y) => x.run - y.run || y.a - x.a)) {
    const r = out[e.run];
    if (!isObj(r) || typeof r.text !== 'string') continue; // never: an edit is placed in a text run
    out[e.run] = { ...r, text: `${r.text.slice(0, e.a)}${e.to}${r.text.slice(e.b)}` };
  }
  return out;
}

/** v3 F14 (ADR 0084): a run list that holds text, and the block it is the content of. */
export interface RunsPart {
  readonly blockId: string | null;
  readonly runs: readonly unknown[];
}

/**
 * v3 F14: the run lists a full-text unit's text is made of: a block's own content (a paragraph, a heading, a list item's
 * paragraph), or, for a table row (one unit, its cells joined), each cell's paragraphs in order. A mention never spans
 * two of them.
 */
export function partsOf(block: unknown): RunsPart[] {
  if (!isObj(block)) return [];
  if (Array.isArray(block.content))
    return [{ blockId: typeof block.id === 'string' ? block.id : null, runs: block.content as unknown[] }];
  if (block.kind !== 'tableRow') return [];
  const out: RunsPart[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 16 || !isObj(v)) return;
    if (Array.isArray(v.content)) {
      out.push({ blockId: typeof v.id === 'string' ? v.id : null, runs: v.content as unknown[] });
      return;
    }
    if (Array.isArray(v.children)) for (const c of v.children as unknown[]) walk(c, depth + 1);
  };
  for (const c of Array.isArray(block.children) ? (block.children as unknown[]) : []) walk(c, 0);
  return out;
}

/** Whether `len` characters at `i` stand whole: no letter or digit runs on either side (`4A 10` in `4A 100` does not). */
export function standsAlone(text: string, i: number, len: number): boolean {
  if (i < 0 || len <= 0 || i + len > text.length) return false;
  const before = i > 0 ? text[i - 1]! : '';
  const after = text.slice(i + len, i + len + 2);
  if (/[\p{L}\p{N}]/u.test(before)) return false;
  return !/^(?:[\p{L}\p{N}]|[,.]\p{N})/u.test(after);
}

/** Where each whole occurrence of `needle` starts in `text`, in order. */
export function occurrences(text: string, needle: string): number[] {
  const out: number[] = [];
  if (needle === '') return out;
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1))
    if (standsAlone(text, i, needle.length)) out.push(i);
  return out;
}

/**
 * v3 F14: the `occurrence`-th whole occurrence of `needle` across the parts' placed texts (counted in order, as the
 * check counted it in the unit's text), with its part and its place; null when the parts hold fewer.
 */
export function locate(
  parts: readonly RunsPart[],
  needle: string,
  occurrence: number,
): { readonly part: number; readonly at: number; readonly text: string; readonly origin: Origin[] } | null {
  let n = 0;
  for (let k = 0; k < parts.length; k++) {
    const { text, origin } = placedText(parts[k]!.runs);
    for (const at of occurrences(text, needle)) {
      if (n === occurrence) return { part: k, at, text, origin };
      n++;
    }
  }
  return null;
}
