/**
 * Verifying a page write (PLAN-v2 10.2 and 10.6, ADR 0031). After `replaceDocumentBlocks`, the engine reads the document
 * again, still inside its lock, and compares the stored blocks with the blocks it sent. A difference means the write
 * did not land as planned (an outside edit overlapped it, or LegendKeeper changed the content); it is recorded on the
 * step, the job and the result, and the write is never retried.
 *
 * The comparison is exact (ids included) except for what LegendKeeper legitimately changes, listed in
 * `VERIFY_IGNORED_FIELDS` and taken from its spec (3.0.0):
 *
 * 1. `version` on a block: the spec's `Versioned…Block` answers carry a read-only version per block.
 * 2. A mention's display fields, only where LegendKeeper fills them in: `name` ("the resource's current name; it is
 *    read-only", spec `Run`) always, and `text` (its label) when the bridge sent none (CR-2026-11-R3, R3-67: a split's
 *    job read its own mentions back as "not verified"). A label the bridge itself wrote is kept as sent (the owner's
 *    sandbox run, X2, in a table cell too) and is compared. A mention is otherwise compared by its target, `resourceId`
 *    and `documentId`.
 * 3. Run normalisation: "a run whose `text` is empty is dropped, and adjacent runs carrying identical marks are merged
 *    into one" (spec `Run`). Both sides are normalised the same way before they are compared.
 * 4. The id of a block sent without one: "A block without an id is given a new id" (spec `DocumentBlocksWrite`). The
 *    bridge mints ids for the blocks it adds, so this only concerns legacy blocks that never had one.
 * 5. The document's own `version`, `text` and `schema`: only `blocks` is compared.
 * 6. v3 F7 (ADR 0070, G10): a titled block's default `title` and `isTitleHidden`. Every titled kind (image, embed,
 *    keyValue, meter, resourceCollection, resourceLink, map, textField) has both fields in the spec, which gives no
 *    defaults; LegendKeeper fills them in when a block is written without them (an image becomes `title: "Image"`,
 *    `isTitleHidden: true`: jobs jkrmpgt21y38x5dp, j5udx2rpurxqcj9k and j3u162l831nskgsl). A field the planned block
 *    does not carry is dropped from the stored block only when it equals its kind's recorded default
 *    (`TITLED_BLOCK_DEFAULTS`, confirmed kinds only: a kind not yet confirmed by the sandbox probe still counts). A value
 *    the plan sent is always compared, and so is a stored value other than the default.
 * 7. R4 A7-01: API drift. A field LegendKeeper stores that the plan does not carry and the vendored spec does not define
 *    there (for the block's kind, a run, a run's mention or any object inside a block: `specObject`, at any depth) is
 *    LegendKeeper's own, added since the spec was vendored: it never counts, and the comparison names it (`apiDrift`,
 *    which the callers that can record it put on the Errors page, once a day). A run's field is the plan's when any run
 *    of the same list carries it (runs are merged on write, so they are not paired by position). A field the plan sent,
 *    or one the spec defines, is compared as before.
 *
 * Everything else counts, key order excepted.
 */

import { SPEC_BLOCKS, specItems, specObject, type SpecNode } from '../lk/spec-fields.js';

/** The fields LegendKeeper may change on a write without it being a difference (documented in the result). */
export const VERIFY_IGNORED_FIELDS: readonly string[] = [
  'version on each block (read-only)',
  'a mention’s name (the page’s current name, filled in by LegendKeeper), and its text when the bridge sent none (the label LegendKeeper fills in); a label the bridge wrote is compared, and so is the target (resourceId, documentId)',
  'runs normalised as LegendKeeper does on write (empty text runs dropped, neighbouring runs with the same marks merged)',
  'the id LegendKeeper gives a block sent without one',
  'the document’s own version, text and schema (only the blocks are compared)',
  'a titled block’s title and isTitleHidden when the bridge sent neither and LegendKeeper stored its kind’s confirmed default (image “Image” and embed “Embed”, hidden; keyValue “Stats”, resourceCollection “Collection”, resourceLink “Links”, map “Map”, textField “Text” and meter “Meter”, shown); a value the bridge sent, or any other stored value, is compared',
  'a field LegendKeeper stores that the bridge did not send and the vendored spec does not define there (API drift, named in apiDrift); a field the bridge sent, or one the spec defines, is compared',
];

/**
 * v3 F7 (ADR 0070, G10): the `title` and `isTitleHidden` LegendKeeper gives a block of each titled kind written without
 * them. ONLY kinds confirmed against LegendKeeper are listed: `image` (jobs j3u162l831nskgsl and others, 23 November
 * 2026), and, since v3 F7b, embed, keyValue, resourceCollection, resourceLink, map and textField (the sandbox probe B3,
 * `test/sandbox/f7-art.ts`, run live on 23 November 2026), and, since v3 F6a (ADR 0076), `meter`: the probe printed
 * `title="Meter" isTitleHidden=false` on 23 November 2026. Every titled kind of the spec is now confirmed.
 */
export const TITLED_BLOCK_DEFAULTS: Readonly<
  Record<string, { readonly title: string; readonly isTitleHidden: boolean }>
> = {
  image: { title: 'Image', isTitleHidden: true },
  // v3 F7b (ADR 0071 decision 9): F7's probe B3, run live on 23 November 2026.
  embed: { title: 'Embed', isTitleHidden: true },
  keyValue: { title: 'Stats', isTitleHidden: false },
  resourceCollection: { title: 'Collection', isTitleHidden: false },
  resourceLink: { title: 'Links', isTitleHidden: false },
  map: { title: 'Map', isTitleHidden: false },
  textField: { title: 'Text', isTitleHidden: false },
  // v3 F6a (ADR 0076): the probe printed meter on 23 November 2026: `title="Meter" isTitleHidden=false`.
  meter: { title: 'Meter', isTitleHidden: false },
};

/** Every block kind the spec gives `title` and `isTitleHidden` (the probe's list). */
export const TITLED_BLOCK_KINDS: readonly string[] = [
  'image',
  'embed',
  'keyValue',
  'meter',
  'resourceCollection',
  'resourceLink',
  'map',
  'textField',
];

export interface BlockDifference {
  /** Where, as a JSON path into `blocks` (`[3].children[0].content`). */
  readonly path: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

export interface BlockComparison {
  readonly ok: boolean;
  /** The first differences (at most `limit`), in document order. */
  readonly differences: readonly BlockDifference[];
  /** How many differences there are in all (counting stops at 1,000). */
  readonly count: number;
  /**
   * R4 A7-01: the fields LegendKeeper stored that neither the plan nor the vendored spec has, which did not count (API
   * drift), as `<schema>.<field>` (`ParagraphBlock.pos`, `Run.color`, `Run.mention.kind`), sorted. Empty: none.
   */
  readonly apiDrift: readonly string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** R4 A7-01: a run, as the spec defines it (the fields of every form a run takes). */
const RUN: SpecNode = { schema: { $ref: '#/$defs/Run' }, name: 'Run' };

/** A `content` array of runs (objects without a `kind`). */
function isRuns(v: unknown): v is Obj[] {
  return Array.isArray(v) && v.every((r) => isObj(r) && typeof r.kind !== 'string');
}

const marksOf = (r: Obj): string =>
  JSON.stringify(
    Object.keys(r)
      .filter((k) => k !== 'text')
      .sort()
      .map((k) => [k, r[k]]),
  );

/**
 * CR-2026-11-R3 (R3-67): a mention's target (`resourceId`, and `documentId` when it has one), as the verify compares
 * it. Only comparisons use this: a state the bridge stores (to check against, or to put back) keeps the label.
 */
export function mentionTarget(m: Obj): Obj {
  return {
    resourceId: m.resourceId,
    ...(m.documentId !== undefined && m.documentId !== null ? { documentId: m.documentId } : {}),
  };
}

/** A label the bridge sent with a mention (a non-empty `text`), or null: LegendKeeper fills one in then. */
const labelOf = (m: unknown): string | null =>
  isObj(m) && typeof m.text === 'string' && m.text !== '' ? m.text : null;

/**
 * The owner's sandbox run (X2): a mention as the verify compares it: its target, and its label (`text`) when it has one.
 * The stored side's label is dropped first where the bridge sent none (`dropFilled`), so a label LegendKeeper filled in
 * never counts, and a label the bridge wrote always does.
 */
function mentionCompared(m: Obj): Obj {
  const label = labelOf(m);
  return { ...mentionTarget(m), ...(label !== null ? { text: label } : {}) };
}

/**
 * The runs `stored` holds, with the label of each mention dropped where the corresponding mention `sent` (paired in
 * order among the mentions of the list: LegendKeeper merges neighbouring text runs, so positions may shift) carried
 * none. A mention with no counterpart keeps its label.
 */
function dropFilledLabels(sent: readonly unknown[], stored: readonly unknown[]): unknown[] {
  const sentMentions = sent.filter((r) => isObj(r) && isObj(r.mention)) as Obj[];
  let k = 0;
  return stored.map((r) => {
    if (!isObj(r) || !isObj(r.mention)) return r;
    const twin = sentMentions[k++];
    if (!twin || labelOf(twin.mention) !== null) return r;
    return { ...r, mention: withoutKey(r.mention, 'text') };
  });
}

/**
 * R4 A7-01: `stored`'s runs without the fields LegendKeeper added since the spec was vendored: a run's (or its
 * mention's) field that no run (or mention) of `planned` carries and the spec's `Run` does not define. Each one dropped
 * is named in `drift` (`Run.<field>`, `Run.mention.<field>`). Runs are not paired by position (LegendKeeper merges
 * them), so a field any planned run of the list carries is compared on every run.
 */
function dropRunDrift(
  planned: readonly unknown[],
  stored: readonly unknown[],
  drift?: Set<string>,
): unknown[] {
  const runKeys = new Set<string>();
  const mentionKeys = new Set<string>();
  for (const r of planned) {
    if (!isObj(r)) continue;
    for (const k of Object.keys(r)) runKeys.add(k);
    if (isObj(r.mention)) for (const k of Object.keys(r.mention)) mentionKeys.add(k);
  }
  const run = specObject(RUN, {});
  const mention = run?.field('mention') ?? null;
  const mentionFields = specObject(mention, {})?.fields;
  if (!run) return [...stored];
  return stored.map((r) => {
    if (!isObj(r)) return r;
    let out: Obj | null = null;
    for (const k of Object.keys(r)) {
      if (runKeys.has(k) || run.fields.has(k)) continue;
      drift?.add(`Run.${k}`);
      out ??= { ...r };
      delete out[k];
    }
    const m = (out ?? r).mention;
    if (isObj(m) && mentionFields) {
      let mm: Obj | null = null;
      for (const k of Object.keys(m)) {
        if (mentionKeys.has(k) || mentionFields.has(k)) continue;
        drift?.add(`Run.mention.${k}`);
        mm ??= { ...m };
        delete mm[k];
      }
      if (mm) out = { ...(out ?? r), mention: mm };
    }
    return out ?? r;
  });
}

/**
 * CR-2026-11-R3 (R3-67) and X2: whether two lists of runs are the same as the verify judges them: a mention by its
 * target, and by its label when `expected` (what the bridge wrote or expects) carries one; a label LegendKeeper filled
 * in (none expected) never counts. Runs normalised on both sides. R4 A7-01: a field LegendKeeper added that the spec's
 * `Run` lacks and no expected run carries (API drift) does not count either.
 */
export function sameRuns(expected: readonly Obj[], actual: readonly Obj[]): boolean {
  const e = normaliseRuns(expected).map((r) =>
    isObj(r.mention) ? { ...r, mention: mentionCompared(r.mention) } : r,
  );
  const a = normaliseRuns(dropRunDrift(expected, dropFilledLabels(expected, actual)) as Obj[]).map((r) =>
    isObj(r.mention) ? { ...r, mention: mentionCompared(r.mention) } : r,
  );
  return JSON.stringify(sortKeys(e)) === JSON.stringify(sortKeys(a));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (!isObj(v)) return v;
  return Object.fromEntries(
    Object.keys(v)
      .sort()
      .map((k) => [k, sortKeys(v[k])]),
  );
}

/**
 * LegendKeeper's run normalisation: empty text runs dropped, neighbours with identical marks merged; a mention's
 * read-only `name` dropped (its label kept: this also makes the states the bridge stores and puts back).
 */
export function normaliseRuns(runs: readonly Obj[]): Obj[] {
  const out: Obj[] = [];
  for (const raw of runs) {
    const r: Obj = isObj(raw.mention) ? { ...raw, mention: withoutKey(raw.mention, 'name') } : { ...raw };
    if (typeof r.text === 'string') {
      if (r.text === '') continue;
      const prev = out[out.length - 1];
      if (prev && typeof prev.text === 'string' && marksOf(prev) === marksOf(r)) {
        out[out.length - 1] = { ...prev, text: `${prev.text}${r.text}` };
        continue;
      }
    }
    out.push(r);
  }
  return out;
}

function withoutKey(o: Obj, key: string): Obj {
  const { [key]: _drop, ...rest } = o;
  return rest;
}

/** One value normalised for comparison: block versions dropped, runs and mentions normalised, at any depth. */
function normalise(v: unknown, depth = 0): unknown {
  if (depth > 200) return v;
  if (Array.isArray(v)) return v.map((x) => normalise(x, depth + 1));
  if (!isObj(v)) return v;
  const out: Obj = {};
  const block = typeof v.kind === 'string';
  for (const [k, x] of Object.entries(v)) {
    if (block && k === 'version') continue;
    if (k === 'mention' && isObj(x)) {
      out[k] = mentionCompared(x);
      continue;
    }
    out[k] =
      k === 'content' && isRuns(x)
        ? normaliseRuns(x).map((r) => normalise(r, depth + 1))
        : normalise(x, depth + 1);
  }
  return out;
}

/**
 * CR-2026-11-R3 (R3-17): a value normalised exactly as `compareStoredBlocks` compares it (block versions dropped, runs and
 * mentions normalised as LegendKeeper stores them), for callers that compare blocks by a print (a split's moved blocks).
 */
export function normaliseForCompare(v: unknown): unknown {
  return normalise(v);
}

/**
 * Drops what LegendKeeper fills in where the plan sent nothing, walking both trees in parallel by position: the stored id
 * of every block the plan sent without one (LegendKeeper gave it an id), and (X2) the label of every mention the plan
 * sent without one (paired in order within each list of runs). R4 A7-01: and every field of API drift, walking the
 * spec's schemas alongside (`at`): a stored field the plan's object lacks and the spec does not define for that object
 * (a block of its kind, a run, a mention, anything inside a block), named in `drift`.
 */
function dropMintedIds(
  planned: unknown,
  stored: unknown,
  depth = 0,
  at: SpecNode | null = null,
  drift?: Set<string>,
): unknown {
  if (depth > 200) return stored;
  if (Array.isArray(planned) && Array.isArray(stored)) {
    const items = specItems(at);
    return stored.map((s, i) => dropMintedIds(planned[i], s, depth + 1, items, drift));
  }
  if (!isObj(planned) || !isObj(stored)) return stored;
  const shape = specObject(at, stored);
  const out: Obj = {};
  // G10: a titled field the plan did not send, stored as its kind's confirmed default, is LegendKeeper's, not a change.
  const dflt =
    typeof planned.kind === 'string' && planned.kind === stored.kind
      ? TITLED_BLOCK_DEFAULTS[planned.kind]
      : undefined;
  for (const [k, x] of Object.entries(stored)) {
    if (k === 'id' && typeof planned.kind === 'string' && planned.id === undefined) continue;
    if (dflt && (k === 'title' || k === 'isTitleHidden') && !(k in planned) && x === dflt[k]) continue;
    // R4 A7-01: a field LegendKeeper stores that neither the plan nor the spec has here is API drift, not a difference.
    if (!(k in planned) && shape !== null && !shape.fields.has(k)) {
      drift?.add(`${shape.name}.${k}`);
      continue;
    }
    if (k === 'content' && isRuns(x) && isRuns(planned[k])) {
      out[k] = dropRunDrift(planned[k], dropFilledLabels(planned[k], x), drift);
      continue;
    }
    out[k] = k in planned ? dropMintedIds(planned[k], x, depth + 1, shape?.field(k) ?? null, drift) : x;
  }
  return out;
}

const short = (v: unknown): unknown => {
  const s = JSON.stringify(v);
  return s !== undefined && s.length > 300 ? `${s.slice(0, 300)}…` : (v ?? null);
};

function walk(
  a: unknown,
  b: unknown,
  path: string,
  out: BlockDifference[],
  state: { n: number },
  limit: number,
) {
  if (state.n >= 1000) return;
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (i >= a.length || i >= b.length) {
        state.n++;
        if (out.length < limit)
          out.push({
            path: `${path}[${i}]`,
            expected: i < a.length ? short(a[i]) : '(nothing)',
            actual: i < b.length ? short(b[i]) : '(nothing)',
          });
        continue;
      }
      walk(a[i], b[i], `${path}[${i}]`, out, state, limit);
    }
    return;
  }
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const k of keys) {
      if (!(k in a) || !(k in b)) {
        state.n++;
        if (out.length < limit)
          out.push({
            path: `${path}.${k}`,
            expected: k in a ? short(a[k]) : '(absent)',
            actual: k in b ? short(b[k]) : '(absent)',
          });
        continue;
      }
      walk(a[k], b[k], `${path}.${k}`, out, state, limit);
    }
    return;
  }
  if (Object.is(a, b)) return;
  state.n++;
  if (out.length < limit) out.push({ path: path || '(blocks)', expected: short(a), actual: short(b) });
}

/** Compares the blocks the bridge sent with the blocks LegendKeeper now holds (see the module comment). */
export function compareStoredBlocks(planned: unknown, stored: unknown, limit = 20): BlockComparison {
  const drift = new Set<string>();
  const a = normalise(Array.isArray(planned) ? planned : []);
  const b = normalise(
    dropMintedIds(
      Array.isArray(planned) ? planned : [],
      Array.isArray(stored) ? stored : [],
      0,
      SPEC_BLOCKS,
      drift,
    ),
  );
  const differences: BlockDifference[] = [];
  const state = { n: 0 };
  walk(a, b, '', differences, state, limit);
  return { ok: state.n === 0, differences, count: state.n, apiDrift: [...drift].sort() };
}

/** v3 F7 (ADR 0070, G10): what a verify mismatch most likely means. */
export type MismatchCause = 'concurrent_edit' | 'stored_differently';

/**
 * v3 F7 (ADR 0070, G10): `concurrent_edit` only on evidence of another writer: the version read back is not the one the
 * write returned, or a difference lies in a top-level block the plan did not write (a block it sent exactly as the page
 * held it before, by id, or a stored block beyond the ones it sent). Otherwise `stored_differently`: the difference lies
 * in what the plan wrote, so LegendKeeper may have changed it on save.
 */
export function mismatchCause(
  differences: readonly BlockDifference[],
  planned: unknown,
  before: unknown,
  versions: { readonly written?: string | undefined; readonly stored?: string | undefined },
): MismatchCause {
  if (versions.written !== undefined && versions.stored !== undefined && versions.written !== versions.stored)
    return 'concurrent_edit';
  const sent: readonly unknown[] = Array.isArray(planned) ? planned : [];
  const prior = new Map<string, string>();
  for (const b of Array.isArray(before) ? before : [])
    if (isObj(b) && typeof b.id === 'string') prior.set(b.id, JSON.stringify(sortKeys(normalise(b))));
  for (const d of differences) {
    const m = /^\[(\d+)\]/.exec(d.path);
    if (!m) continue;
    const i = Number(m[1]);
    const p: unknown = sent[i];
    if (p === undefined) return 'concurrent_edit';
    if (isObj(p) && typeof p.id === 'string' && prior.get(p.id) === JSON.stringify(sortKeys(normalise(p))))
      return 'concurrent_edit';
  }
  return 'stored_differently';
}

/** v3 F7 (ADR 0070, G10): the warning for a page write read back differently, in words that fit the evidence. */
export function mismatchWarning(o: {
  readonly cause?: MismatchCause | undefined;
  readonly count: number;
  readonly first?: BlockDifference | undefined;
  readonly tail: string;
}): string {
  const where = `${o.count} difference(s)${o.first ? `, first at blocks${o.first.path}` : ''}`;
  if (o.cause === 'concurrent_edit')
    return (
      `written but not as planned: the page read back after the write differs from what was sent (${where}); ` +
      `something else may have edited the page at the same moment. ${o.tail}`
    );
  const what = o.first
    ? ` (blocks${o.first.path}: sent ${JSON.stringify(o.first.expected)}, stored ${JSON.stringify(o.first.actual)})`
    : '';
  return (
    `written but not as planned: the page read back differs from what was sent in what this write changed (${where})${what}; ` +
    `LegendKeeper may have changed it on save. ${o.tail}`
  );
}
