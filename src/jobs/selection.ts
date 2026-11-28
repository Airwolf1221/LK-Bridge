/**
 * v3 F13 (ADR 0083, C3): an agent chooses what a multi-item plan executes. Since F12 a tool whose plan has items the owner
 * used to approve one by one (a rename's pages, facts, routing lines, chronology rows, art, token and restatements; a
 * split's destinations; a retag's pages; a package's pages) runs directly at scope `write`, every item executed: the
 * choice is now the agent's, so the tools let it make one.
 *
 * - **Stable item ids.** The ids the dry run shows are the ones the real call takes, on the same state. An item id that
 *   holds the id the bridge mints for a page the plan makes (`page:k3x9…`) would differ between two dry runs, so every
 *   minted id is replaced by a token from that page's name (`new:salahad-scribes-hall-institution-reference`); the
 *   tokens are translated back before the steps are chosen.
 * - **`planVersion`**: a digest of the items (ids, kinds, labels, pages, diffs, dependencies) and of the state they were
 *   planned on (every If-Match version, every state hash a step checks), minted ids replaced the same way. A real call
 *   with `only` or `exclude` must give the dry run's `planVersion`; a plan that has changed since (different items, or
 *   the pages changed) is refused with `PLAN_CHANGED`, the new items and `planVersion` with it, and nothing runs.
 * - **`only` or `exclude`** (never both). An unknown id is refused, naming it. `only` with an item but not one it needs
 *   is refused, naming what it needs; `exclude` takes an item's dependants with it, and the result lists them.
 * - **What was left out** is recorded: on the job's title and its Review card ("left out by the agent: n items", with
 *   the list) through `leftOut`, and at `propose` only the chosen items are proposed (the owner still approves them item
 *   by item).
 */
import { createHash } from 'node:crypto';
import { closeSelection, createdIds, filterSteps, type PlanItem } from './items.js';
import { EXPECT_STEP } from './internal-steps.js';
import type { StepSpec } from './types.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the agent chose: `only` or `exclude` (never both), with the dry run's `planVersion`. */
export interface ItemSelection {
  readonly only?: readonly string[] | undefined;
  readonly exclude?: readonly string[] | undefined;
  readonly planVersion?: string | undefined;
}

/** One item as the dry run lists it. */
export interface SelectableItem {
  readonly id: string;
  readonly kind: string;
  readonly group: string;
  readonly label: string;
  readonly dependsOn: readonly string[];
  /** Ticked by the plan's own rules (an owner approving would see it ticked). */
  readonly selected: boolean;
  readonly why?: string;
}

/** The dry run's view of a plan's items: stable ids, the plan's version, and how to choose. */
export interface SelectionView {
  readonly planVersion: string;
  readonly items: readonly SelectableItem[];
  readonly how: string;
}

export const SELECTION_HOW =
  'To run only some of these items: call again (not a dry run) with only: [ids] or exclude: [ids] (never both) and this planVersion. Excluding an item takes the items that need it with it; a plan changed since this dry run is refused with PLAN_CHANGED. Bring a choice that matters (which restatements, whether a chronology row follows) to the owner first.';

const slug = (s: string) =>
  s
    .replace(/^\[[A-Z]{3,5}\]\s*/, '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'page';

/** Each id the plan's steps mint for a page they make → a stable token from that page's name. */
function mintedTokens(steps: readonly StepSpec[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  const nameOf = new Map<string, string>();
  for (const s of steps) {
    const b = (s.params?.body ?? null) as Obj | null;
    if (!b) continue;
    const list = Array.isArray(b.resources) ? (b.resources as Obj[]) : [b];
    for (const r of list)
      if (typeof r.id === 'string' && typeof r.name === 'string') nameOf.set(r.id, r.name);
  }
  for (const s of steps)
    for (const id of createdIds(s)) {
      if (out.has(id)) continue;
      let t = `new:${slug(nameOf.get(id) ?? id)}`;
      for (let n = 2; used.has(t); n++) t = `new:${slug(nameOf.get(id) ?? id)}-${n}`;
      used.add(t);
      out.set(id, t);
    }
  return out;
}

function replaceAll(text: string, tokens: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [id, t] of tokens) if (out.includes(id)) out = out.split(id).join(t);
  return out;
}

/** The state a plan was made on: every If-Match version and state hash its steps check (minted ids replaced). */
function stateAnchors(steps: readonly StepSpec[], tokens: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  const walkCheck = (c: Obj) => {
    for (const key of ['version', 'hash', 'sectionHash', 'rowsHash', 'state'])
      if (typeof c[key] === 'string') out.push(`${key}:${c[key] as string}`);
    if (Array.isArray(c.rows)) out.push(`rows:${JSON.stringify(c.rows)}`);
    if (typeof c.resourceId === 'string') out.push(`at:${c.resourceId}`);
  };
  for (const s of steps) {
    if (typeof s.params?.ifMatch === 'string') out.push(`ifMatch:${s.params.ifMatch}`);
    const ec = (s as { expectCurrent?: { hash?: unknown } }).expectCurrent;
    if (ec && typeof ec.hash === 'string') out.push(`current:${ec.hash}`);
    if (s.op === EXPECT_STEP) {
      const checks = ((s.params?.body ?? {}) as { checks?: unknown }).checks;
      if (Array.isArray(checks)) for (const c of checks) if (isObj(c)) walkCheck(c);
    }
  }
  return out.map((x) => replaceAll(x, tokens));
}

/** A plan's items and version, as the dry run shows them and the real call checks them. */
export function selectionOf(
  items: readonly PlanItem[],
  steps: readonly StepSpec[],
): { readonly view: SelectionView; readonly toOriginal: ReadonlyMap<string, string> } {
  const tokens = mintedTokens(steps);
  const stable = (id: string) => replaceAll(id, tokens);
  const toOriginal = new Map(items.map((i) => [stable(i.id), i.id]));
  const view: SelectableItem[] = items.map((i) => ({
    id: stable(i.id),
    kind: i.kind,
    group: i.group,
    label: replaceAll(i.label, tokens),
    dependsOn: i.dependsOn.map(stable),
    selected: i.selected,
    ...(i.why ? { why: i.why } : {}),
  }));
  const digest = createHash('sha256')
    .update(
      replaceAll(
        JSON.stringify({
          items: items.map((i) => ({
            id: i.id,
            kind: i.kind,
            label: i.label,
            page: i.page?.id ?? null,
            diff: i.diff ?? null,
            dependsOn: i.dependsOn,
          })),
        }),
        tokens,
      ),
    )
    .update('\n')
    .update(stateAnchors(steps, tokens).join('\n'))
    .digest('hex')
    .slice(0, 24);
  return { view: { planVersion: `pv1-${digest}`, items: view, how: SELECTION_HOW }, toOriginal };
}

export type SelectionResult =
  | {
      readonly ok: true;
      readonly steps: StepSpec[];
      /** For each kept step, its number in the full plan (1-based). */
      readonly from: number[];
      readonly items: PlanItem[];
      /** What was left out (stable ids), the agent's own and their dependants. */
      readonly leftOut: readonly { readonly id: string; readonly label: string; readonly because?: string }[];
    }
  | { readonly ok: false; readonly error: Obj & { code: string; message: string } };

/** Whether the call chose items at all. */
export function chooses(sel: ItemSelection | undefined): sel is ItemSelection {
  return sel !== undefined && (sel.only !== undefined || sel.exclude !== undefined);
}

/**
 * The plan's steps and items for the agent's choice (see the module comment). `items` null: the plan has no items to
 * choose from (refused as such).
 */
export function applySelection(
  tool: string,
  items: readonly PlanItem[] | null | undefined,
  steps: readonly StepSpec[],
  sel: ItemSelection,
): SelectionResult {
  const fail = (code: string, message: string, more: Obj = {}): SelectionResult => ({
    ok: false,
    error: { code, message, ...more },
  });
  if (sel.only !== undefined && sel.exclude !== undefined)
    return fail('INVALID_PARAMS', `${tool}: give only or exclude, not both.`);
  if (!items || items.length === 0)
    return fail(
      'ITEMS_UNAVAILABLE',
      `${tool}: this plan is not made of items, so only and exclude do not apply; call again without them (it runs whole).`,
    );
  const { view, toOriginal } = selectionOf(items, steps);
  if (!sel.planVersion)
    return fail(
      'PLAN_VERSION_REQUIRED',
      `${tool}: only and exclude need the planVersion of the dry run they were chosen from (run it with dryRun: true first). Nothing was run.`,
      { planVersion: view.planVersion, items: view.items },
    );
  if (sel.planVersion !== view.planVersion)
    return fail(
      'PLAN_CHANGED',
      `${tool}: the plan has changed since the dry run (its items, or the pages they were planned on). Nothing was run. Choose again from these items and call with this planVersion.`,
      { planVersion: view.planVersion, items: view.items },
    );
  const given = [...(sel.only ?? sel.exclude ?? [])];
  const unknown = given.filter((id) => !toOriginal.has(id));
  if (unknown.length > 0)
    return fail(
      'ITEM_UNKNOWN',
      `${tool}: ${unknown.map((x) => `“${x}”`).join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not an item of this plan. Nothing was run.`,
      { unknown, items: view.items },
    );
  const label = new Map(view.items.map((i) => [i.id, i.label]));
  const stableOf = new Map([...toOriginal].map(([s, o]) => [o, s]));
  let kept: string[];
  const leftOut: { id: string; label: string; because?: string }[] = [];
  if (sel.only !== undefined) {
    const want = new Set(given.map((x) => toOriginal.get(x)!));
    const missing = items
      .filter((i) => want.has(i.id))
      .flatMap((i) => i.dependsOn.filter((d) => !want.has(d)).map((d) => ({ item: i.id, needs: d })));
    if (missing.length > 0)
      return fail(
        'ITEM_NEEDS',
        `${tool}: ${missing
          .map(
            (m) =>
              `${stableOf.get(m.item)} needs ${stableOf.get(m.needs)} (${label.get(stableOf.get(m.needs)!) ?? ''})`,
          )
          .join('; ')}. Add what it needs to only, or leave it out. Nothing was run.`,
        { missing: missing.map((m) => ({ item: stableOf.get(m.item), needs: stableOf.get(m.needs) })) },
      );
    kept = items.filter((i) => want.has(i.id)).map((i) => i.id);
    for (const i of items)
      if (!want.has(i.id)) leftOut.push({ id: stableOf.get(i.id)!, label: label.get(stableOf.get(i.id)!)! });
  } else {
    const drop = new Set(given.map((x) => toOriginal.get(x)!));
    const closed = closeSelection(
      items,
      items.filter((i) => !drop.has(i.id)).map((i) => i.id),
    );
    kept = closed.kept;
    const keptSet = new Set(kept);
    for (const i of items) {
      if (keptSet.has(i.id)) continue;
      const s = stableOf.get(i.id)!;
      const d = closed.dropped.find((x) => x.id === i.id);
      leftOut.push({
        id: s,
        label: label.get(s)!,
        ...(d ? { because: `it needs ${d.because.map((b) => stableOf.get(b)).join(', ')}` } : {}),
      });
    }
  }
  if (kept.length === 0)
    return fail('NOTHING_SELECTED', `${tool}: that choice leaves no item to run. Nothing was run.`);
  const keptSet = new Set(kept);
  const f = filterSteps(steps, keptSet);
  return {
    ok: true,
    steps: f.steps,
    from: f.from,
    items: items
      .filter((i) => keptSet.has(i.id))
      .map((i) => ({ ...i, dependsOn: i.dependsOn.filter((d) => keptSet.has(d)) })),
    leftOut,
  };
}

/** The words the job's title and the Review card use for what the agent left out. */
export function leftOutWords(leftOut: readonly { readonly label: string }[]): string {
  return `left out by the agent: ${leftOut.length} item${leftOut.length === 1 ? '' : 's'}`;
}
