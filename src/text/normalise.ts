/**
 * I1.3 (ADR 0102, part 5): every automatic edit's document made into one LegendKeeper accepts, and checked before it is
 * sent.
 *
 * A clean-up proposal (Ayullid Caliphate - Polity: eight headings removed, a bold lead-in trimmed out of a paragraph, a
 * list item cut) failed at LegendKeeper with INVALID_CONTENT: the planned document was schema-valid, but the editor
 * behind the API refuses some shapes a cut can leave behind. So every planner's result (the shared span editor's cuts
 * and replacements, the clean-up's section removals, the owner's Edit and apply, the Fixes) goes through
 * `normaliseEdit`, then `validateEdit`, before anything is written:
 *
 * - **Normalised** (only the blocks the edit changed; every other block exactly as it was): no empty text run, no
 *   formatting on text that is only white space, neighbouring runs with the same formatting joined, no white space
 *   doubled at a seam, none at the start or end of a changed block; a changed paragraph or heading left with nothing
 *   visible goes (a table cell keeps its paragraph, empty); a list item left without its paragraph gives its nested
 *   items to its list (they are re-made with new ids: blocks are never moved block by block), or goes when nothing is
 *   left; a list, quote, callout or expand emptied by the edit goes; a separator (`rule`) left at the start or end of
 *   its container, or beside another, by the edit goes.
 * - **Validated** with the markdown model's own rules (`EDITOR_RULES`, the spec's field limits): only problems the edit
 *   brings (a rule a block already broke on the page is LegendKeeper's own content, as the markdown write treats it).
 *   A problem stops the plan with the block and the reason, for the owner's Edit and apply: nothing is sent.
 *
 * Pure: no LegendKeeper call.
 */
import { mintClientId } from '../jobs/ids.js';
import { BOOL_MARKS, canon, CONTAINER_KINDS, mentionLabel } from '../markdown/model.js';
import { editorProblems, fieldProblems, type LimitProblem } from '../markdown/limits.js';
import type { LkBlock } from '../markdown/types.js';
import { blocksForWrite } from '../lk/spec-fields.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A run's formatting keys: dropped from a run that is only white space. */
const MARKS: readonly string[] = [...BOOL_MARKS, 'link', 'color', 'highlight'];
const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);
/** Containers whose emptying by an edit removes them. */
const DROP_WHEN_EMPTIED = new Set(['bulletList', 'orderedList', 'taskList', 'quote', 'callout', 'expand']);
const TEXT_BLOCKS = new Set(['paragraph', 'heading']);

const isText = (r: Obj): boolean => typeof r.text === 'string';
const blank = (s: string): boolean => /^\s*$/u.test(s);
const idOf = (b: Obj): string | null => (typeof b.id === 'string' ? b.id : null);

/** Whether a block's runs show nothing: only white space (a mention, a line break between words or an inline node shows). */
function showsNothing(runs: readonly unknown[]): boolean {
  return runs.every((r) => {
    if (!isObj(r)) return true;
    if (isText(r)) return blank(r.text as string);
    if (r.break === true) return true;
    if (isObj(r.mention)) return mentionLabel(r.mention).trim() === '';
    return false;
  });
}

/**
 * A changed block's runs tidied (see the module's note). Exported for the span editor's tests; the planners call
 * `normaliseEdit`.
 */
export function tidyRuns(content: readonly unknown[], o: { readonly trim?: boolean } = {}): Obj[] {
  let out: Obj[] = [];
  for (const r of content) {
    if (!isObj(r)) continue;
    if (isText(r)) {
      const text = r.text as string;
      if (text === '') continue;
      if (blank(text)) {
        // Formatting on nothing visible: the editor keeps no mark on white space alone.
        const plain: Obj = {};
        for (const [k, v] of Object.entries(r)) if (!MARKS.includes(k)) plain[k] = v;
        out.push(plain);
        continue;
      }
    }
    out.push(r);
  }
  // Neighbouring text runs with the same fields are one run; white space doubled at their seam goes.
  const merged: Obj[] = [];
  for (const r of out) {
    const prev = merged[merged.length - 1];
    if (prev && isText(prev) && isText(r)) {
      const { text: pt, ...pp } = prev;
      const { text: rt, ...rp } = r;
      let next = rt as string;
      if (/\s$/u.test(pt as string) && /^\s/u.test(next)) next = next.replace(/^\s+/u, '');
      if (canon(pp) === canon(rp)) {
        merged[merged.length - 1] = { ...prev, text: `${pt as string}${next}` };
        continue;
      }
      if (next === '') continue;
      merged.push({ ...r, text: next });
      continue;
    }
    merged.push(r);
  }
  out = merged;
  if (o.trim) {
    // White space at the start and the end of the block's text.
    while (out.length > 0) {
      const f = out[0]!;
      if (!isText(f)) break;
      const t = (f.text as string).replace(/^\s+/u, '');
      if (t === '') {
        out.shift();
        continue;
      }
      out[0] = { ...f, text: t };
      break;
    }
    while (out.length > 0) {
      const l = out[out.length - 1]!;
      if (!isText(l)) break;
      const t = (l.text as string).replace(/\s+$/u, '');
      if (t === '') {
        out.pop();
        continue;
      }
      out[out.length - 1] = { ...l, text: t };
      break;
    }
  }
  return out.filter((r) => !isText(r) || (r.text as string) !== '');
}

/** Every block of a tree by id (with its own fields' fingerprint and its children's ids). */
function indexOf(list: readonly unknown[]): Map<string, { content: string; children: string }> {
  const m = new Map<string, { content: string; children: string }>();
  const walk = (xs: readonly unknown[]) => {
    for (const b of xs) {
      if (!isObj(b)) continue;
      const id = idOf(b);
      if (id)
        m.set(id, {
          content: Array.isArray(b.content) ? canon(b.content) : '',
          children: Array.isArray(b.children)
            ? (b.children as unknown[])
                .filter(isObj)
                .map((c) => idOf(c) ?? '?')
                .join(',')
            : '',
        });
      if (Array.isArray(b.children)) walk(b.children as unknown[]);
    }
  };
  walk(list);
  return m;
}

/** The block with a fresh id on it and on every block inside it. */
function reminted(b: Obj, mint: () => string): Obj {
  const out: Obj = { ...b, ...(typeof b.id === 'string' ? { id: mint() } : {}) };
  if (Array.isArray(b.children))
    out.children = (b.children as unknown[]).filter(isObj).map((c) => reminted(c, mint));
  return out;
}

const holdsUnsupported = (b: Obj): boolean =>
  b.kind === 'unsupported' ||
  (Array.isArray(b.children) && (b.children as unknown[]).some((c) => isObj(c) && holdsUnsupported(c)));

/** Why a normalisation stopped (it would have had to drop or move what it may not). */
export interface NormaliseStop {
  readonly blockId: string;
  readonly why: string;
}

/**
 * The edited document made into one LegendKeeper accepts (see the module's note). `before` is the document as read;
 * only what the edit changed is touched. `mint` gives new block ids (default: the bridge's client ids).
 */
export function normaliseEdit(
  before: readonly unknown[],
  after: readonly unknown[],
  o: { readonly mint?: () => string } = {},
): { after: Obj[]; stopped: NormaliseStop | null } {
  const mint = o.mint ?? (() => mintClientId(8));
  const was = indexOf(before);
  let stopped: NormaliseStop | null = null;
  const contentChanged = (b: Obj): boolean => {
    const id = idOf(b);
    const old = id ? was.get(id) : undefined;
    return !old || (Array.isArray(b.content) && old.content !== canon(b.content));
  };
  const childrenChanged = (b: Obj, kids: readonly Obj[]): boolean => {
    const id = idOf(b);
    const old = id ? was.get(id) : undefined;
    return !old || old.children !== kids.map((c) => idOf(c) ?? '?').join(',');
  };
  /** The blocks a list holds, in place of one of its items whose paragraph went (or null: keep the item as it is). */
  const walk = (list: readonly unknown[], parentKind: string | null): Obj[] => {
    const out: Obj[] = [];
    for (const raw of list) {
      if (!isObj(raw)) continue;
      let b: Obj = raw;
      if (Array.isArray(b.content) && contentChanged(b)) {
        const runs = tidyRuns(b.content as unknown[], { trim: true });
        if (TEXT_BLOCKS.has(String(b.kind)) && showsNothing(runs)) {
          // A table cell keeps its paragraph (its row keeps its cells), empty; anywhere else the block goes.
          if (parentKind === 'tableCell') {
            out.push({ ...b, content: [] });
            continue;
          }
          continue;
        }
        b = { ...b, content: runs };
      }
      if (Array.isArray(b.children) && CONTAINER_KINDS.has(String(b.kind))) {
        const kids = walk(b.children as unknown[], String(b.kind));
        const changed = childrenChanged(b, kids);
        if (b.kind === 'listItem' && changed) {
          const first = kids[0];
          if (!first) continue; // nothing left in it: the item goes
          if (first.kind !== 'paragraph') {
            // Its paragraph went: its nested lists' items take its place in its list (re-made, so nothing moves).
            const nested = kids.filter((k) => LISTS.has(String(k.kind)));
            if (nested.some(holdsUnsupported) || kids.some((k) => !LISTS.has(String(k.kind)))) {
              stopped ??= {
                blockId: idOf(b) ?? '',
                why: 'a list item’s first paragraph would go while it still holds other content, which LegendKeeper cannot hold',
              };
              out.push({ ...b, children: kids });
              continue;
            }
            for (const l of nested)
              for (const item of (l.children as unknown[]).filter(isObj)) out.push(reminted(item, mint));
            continue;
          }
        }
        if (kids.length === 0 && changed && DROP_WHEN_EMPTIED.has(String(b.kind))) continue;
        b =
          kids.length === (b.children as unknown[]).length &&
          kids.every((k, i) => k === (b.children as unknown[])[i])
            ? b
            : { ...b, children: kids };
      }
      out.push(b);
    }
    return dropDanglingRules(out, ruleNeighbours);
  };
  // Where each separator stood on the page as read (its neighbours), to tell one the edit left dangling from the page's own.
  const ruleNeighbours = new Map<string, readonly [string, string]>();
  const mapRules = (list: readonly unknown[]) => {
    const xs = list.filter(isObj);
    xs.forEach((b, i) => {
      const id = idOf(b);
      if (b.kind === 'rule' && id) ruleNeighbours.set(id, neighboursOf(xs, i));
      if (Array.isArray(b.children)) mapRules(b.children as unknown[]);
    });
  };
  mapRules(before);
  const result = walk(after, null);
  return { after: result, stopped };
}

/** A separator left at the start or end of its container, or beside another, by the edit (it was not so before). */
/** A block's neighbours in its list: `^` and `$` at the ends, `rule` for a separator, else the neighbour's id. */
function neighboursOf(xs: readonly Obj[], i: number): readonly [string, string] {
  return [
    i === 0 ? '^' : xs[i - 1]!.kind === 'rule' ? 'rule' : (idOf(xs[i - 1]!) ?? '?'),
    i === xs.length - 1 ? '$' : xs[i + 1]!.kind === 'rule' ? 'rule' : (idOf(xs[i + 1]!) ?? '?'),
  ];
}

function dropDanglingRules(now: Obj[], had: ReadonlyMap<string, readonly [string, string]>): Obj[] {
  if (!now.some((b) => b.kind === 'rule')) return now;
  const out = [...now];
  for (let i = 0; i < out.length; i++) {
    const b = out[i]!;
    if (b.kind !== 'rule') continue;
    const [l, r] = neighboursOf(out, i);
    const dangling = l === '^' || r === '$' || l === 'rule' || r === 'rule';
    if (!dangling) continue;
    const id = idOf(b);
    const old = id ? had.get(id) : undefined;
    // Only a separator the edit left dangling (its neighbours changed): one that already stood so is the page's own.
    if (old && old[0] === l && old[1] === r) continue;
    out.splice(i, 1);
    i--;
  }
  return out;
}

/** A problem the edit brings: the block and why LegendKeeper would refuse it. */
export interface EditProblem {
  readonly blockId: string | null;
  readonly kind: string;
  readonly rule?: string;
  readonly message: string;
}

/**
 * The problems the edited document brings, checked with the markdown model's rules (`EDITOR_RULES` and the spec's field
 * limits) for every block that is new or changed; a rule a block already broke on the page as read is not the edit's.
 */
export function validateEdit(beforeRead: readonly unknown[], afterRead: readonly unknown[]): EditProblem[] {
  // Both in the write shape: a field LegendKeeper returns that the write format leaves out is never the edit's problem.
  const before = blocksForWrite(beforeRead).blocks;
  const after = blocksForWrite(afterRead).blocks;
  const old = new Map<string, { problems: Set<string>; own: string }>();
  const ownKey = (b: Obj) =>
    canon(Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'children'))) +
    (Array.isArray(b.children)
      ? `|${(b.children as unknown[])
          .filter(isObj)
          .map((c) => idOf(c) ?? '?')
          .join(',')}`
      : '');
  const visit = (
    list: readonly unknown[],
    ancestors: LkBlock[],
    f: (b: LkBlock, ancestors: LkBlock[], index: number, depth: number) => void,
  ) => {
    list.forEach((raw, index) => {
      if (!isObj(raw) || typeof raw.kind !== 'string') return;
      const b = raw as unknown as LkBlock;
      f(b, ancestors, index, ancestors.length + 1);
      if (Array.isArray(raw.children)) visit(raw.children as unknown[], [...ancestors, b], f);
    });
  };
  visit(before, [], (b, ancestors, index, depth) => {
    const id = typeof b.id === 'string' ? b.id : null;
    if (!id) return;
    const ps = [...editorProblems(b, { ancestors, index }), ...fieldProblems(b, depth)];
    old.set(id, {
      problems: new Set(ps.map((p) => `${p.rule ?? p.code}:${p.path ?? ''}`)),
      own: ownKey(b),
    });
  });
  const out: EditProblem[] = [];
  visit(after, [], (b, ancestors, index, depth) => {
    const id = typeof b.id === 'string' ? b.id : null;
    const was = id ? old.get(id) : undefined;
    if (was && was.own === ownKey(b)) {
      // Unchanged itself: only a structural rule its new place breaks (a parent emptied around it, say).
      for (const p of editorProblems(b, { ancestors, index }))
        if (!was.problems.has(`${p.rule ?? p.code}:${p.path ?? ''}`)) out.push(view(p));
      return;
    }
    const ps: LimitProblem[] = [...editorProblems(b, { ancestors, index }), ...fieldProblems(b, depth)];
    for (const p of ps) if (!was?.problems.has(`${p.rule ?? p.code}:${p.path ?? ''}`)) out.push(view(p));
  });
  return out;
}

const view = (p: LimitProblem): EditProblem => ({
  blockId: p.blockId,
  kind: p.kind,
  ...(p.rule ? { rule: p.rule } : {}),
  message: p.message,
});

/** The outcome of preparing an edited document: normalised and valid, or why not and which block. */
export type PreparedEdit =
  | { readonly ok: true; readonly after: Obj[] }
  | { readonly ok: false; readonly blockId: string | null; readonly why: string; readonly after: Obj[] };

/** `normaliseEdit` then `validateEdit` (see the module's note). */
export function prepareEdit(
  before: readonly unknown[],
  after: readonly unknown[],
  o: { readonly mint?: () => string } = {},
): PreparedEdit {
  const n = normaliseEdit(before, after, o);
  if (n.stopped) return { ok: false, blockId: n.stopped.blockId, why: n.stopped.why, after: n.after };
  const problems = validateEdit(before, n.after);
  if (problems.length > 0) {
    const p = problems[0]!;
    return {
      ok: false,
      blockId: p.blockId,
      why: `LegendKeeper would refuse it: ${p.kind}${p.blockId ? ` ${p.blockId}` : ''}: ${p.message}`,
      after: n.after,
    };
  }
  return { ok: true, after: n.after };
}
