/**
 * W2a.1 (ADR 0106): the import's plan, its governance rule and its sanity guard.
 *
 * - **Governance** (`governanceClaim`): a page is governance when it is itself one of the pack's governance pages, or
 *   when it sits under the Repository Governance index. Governance is passed down from a listed page only through pages
 *   that are not barriers: never through the root, an area index (an index directly under the root, such as Main CANON,
 *   or a lifecycle or non-current area index) or any page that also holds canon pages. A listed page that is itself a
 *   barrier (Arkona's AI REPOSITORY root holds the governance tabs) contributes only the tabs the pack names.
 * - **The plan** (`PlanSummary`): every page's disposition and type, counted and with examples, before anything is
 *   written; `npm run wiki:import -- --plan` prints it and writes nothing.
 * - **The sanity guard** (`implausible`): a writing import refuses when the plan is implausible (the thresholds are
 *   settings: WIKI_IMPORT_GUARD_MIN_PAGES, WIKI_IMPORT_MAX_GOVERNANCE_SHARE, WIKI_IMPORT_MAX_DISPOSITION_SHARE).
 */
import { normKey } from './mapping.js';

export const GOVERNANCE_INDEX = 'Repository Governance';

/** Which listed page (or the Repository Governance index) claimed a page for governance. */
export interface GovernanceClaim {
  /** The claiming page's id. */
  readonly id: string;
  /** Its display name. */
  readonly name: string;
  /** `itself`: the page is on the pack's list; `ancestor`: a listed page above it; `index`: the Repository Governance index (or the page itself so named). */
  readonly how: 'itself' | 'ancestor' | 'index';
  /** Only these tabs (document ids) are imported as governance; null: every tab. */
  readonly tabs: readonly string[] | null;
}

/**
 * The governance claim on one page, or null. `path` runs from the top of the tree to the page (both included);
 * `listed` maps each listed page id to the document ids the pack names on it; `barrier(id)` says whether governance
 * may not pass down through that page (the root, an area index, a page holding canon pages).
 */
export function governanceClaim(o: {
  readonly path: { readonly ids: readonly string[]; readonly names: readonly string[] };
  readonly listed: ReadonlyMap<string, ReadonlySet<string>>;
  readonly barrier: (id: string) => boolean;
  readonly rootId: string | null;
}): GovernanceClaim | null {
  const { ids, names } = o.path;
  const n = ids.length;
  if (n === 0) return null;
  const self = ids[n - 1]!;
  const listedTabs = o.listed.get(self);
  if (listedTabs) {
    if (!o.barrier(self)) return { id: self, name: names[n - 1]!, how: 'itself', tabs: null };
    const tabs = [...listedTabs].filter((t) => t !== '').sort();
    // A barrier the pack lists without naming a tab gives nothing: its own tabs are not governance by inheritance.
    if (tabs.length > 0) return { id: self, name: names[n - 1]!, how: 'itself', tabs };
  }
  const gi = normKey(GOVERNANCE_INDEX);
  for (let i = n - 1; i >= 0; i--) {
    if (ids[i] === o.rootId) break;
    if (normKey(names[i]!) === gi) return { id: ids[i]!, name: names[i]!, how: 'index', tabs: null };
  }
  for (let i = n - 2; i >= 0; i--) {
    const id = ids[i]!;
    if (id === o.rootId || o.barrier(id)) break;
    if (o.listed.has(id)) return { id, name: names[i]!, how: 'ancestor', tabs: null };
  }
  return null;
}

// ------------------------------------------------------------------------------------------------- the plan

export interface Counted {
  readonly count: number;
  readonly examples: string[];
}

export interface PlanSummary {
  pages: number;
  /** Pages by disposition, each with up to five example pages. */
  dispositions: Record<string, Counted>;
  /** Pages by type (a canon or index page's entity type; otherwise the type its Reference Type maps to, or `none`). */
  types: Record<string, Counted>;
  /** Pages by disposition, then type. */
  table: Record<string, Record<string, number>>;
  /** The entities the import would make (subjects; timeline events apart). */
  entities: { total: number; byType: Record<string, number> };
  events: {
    total: number;
    dated: number;
    /** Chronology table rows with no timeline event (imported as events of their own). */
    fromTableRows: number;
    /** Timeline placeholders (not events: skipped). */
    placeholders: number;
  };
  /** Each governance page and what claimed it. */
  governance: { page: string; id: string; claimedBy: GovernanceClaim }[];
}

export function emptyPlan(): PlanSummary {
  return {
    pages: 0,
    dispositions: {},
    types: {},
    table: {},
    entities: { total: 0, byType: {} },
    events: { total: 0, dated: 0, fromTableRows: 0, placeholders: 0 },
    governance: [],
  };
}

export function countPage(plan: PlanSummary, disposition: string, type: string, page: string): void {
  plan.pages++;
  const bump = (m: Record<string, Counted>, k: string) => {
    const c = m[k] ?? { count: 0, examples: [] };
    if (c.examples.length < 5) c.examples.push(page);
    m[k] = { count: c.count + 1, examples: c.examples };
  };
  bump(plan.dispositions, disposition);
  bump(plan.types, type);
  const row = (plan.table[disposition] ??= {});
  row[type] = (row[type] ?? 0) + 1;
}

// ------------------------------------------------------------------------------------------------- the guard

export interface GuardThresholds {
  /** The guard applies to a project of more than this many pages. */
  readonly minPages: number;
  /** Governance may claim at most this share of the pages. */
  readonly maxGovernanceShare: number;
  /** No one disposition may take more than this share of the pages. */
  readonly maxDispositionShare: number;
}

export const DEFAULT_GUARD: GuardThresholds = {
  minPages: 100,
  maxGovernanceShare: 0.05,
  maxDispositionShare: 0.9,
};

const pct = (x: number) => `${(x * 100).toLocaleString('en-GB', { maximumFractionDigits: 1 })}%`;

/** Why the plan is implausible (empty: plausible). */
export function implausible(p: PlanSummary, t: GuardThresholds): string[] {
  if (p.pages <= t.minPages) return [];
  const out: string[] = [];
  const gov = p.dispositions.governance?.count ?? 0;
  if (gov / p.pages > t.maxGovernanceShare)
    out.push(
      `governance would claim ${gov.toLocaleString('en-GB')} of ${p.pages.toLocaleString('en-GB')} pages (${pct(gov / p.pages)}; at most ${pct(t.maxGovernanceShare)}, WIKI_IMPORT_MAX_GOVERNANCE_SHARE)${claimers(p)}`,
    );
  if (p.entities.total === 0)
    out.push(
      `no entity would be made from a project of ${p.pages.toLocaleString('en-GB')} pages (more than ${t.minPages}, WIKI_IMPORT_GUARD_MIN_PAGES)`,
    );
  for (const [d, c] of Object.entries(p.dispositions))
    if (c.count / p.pages > t.maxDispositionShare)
      out.push(
        `one disposition, ${d}, would take ${c.count.toLocaleString('en-GB')} of ${p.pages.toLocaleString('en-GB')} pages (${pct(c.count / p.pages)}; at most ${pct(t.maxDispositionShare)}, WIKI_IMPORT_MAX_DISPOSITION_SHARE)`,
      );
  return out;
}

function claimers(p: PlanSummary): string {
  const by = new Map<string, number>();
  for (const g of p.governance) {
    const k = `${g.claimedBy.name} (${g.claimedBy.id}, ${g.claimedBy.how})`;
    by.set(k, (by.get(k) ?? 0) + 1);
  }
  const top = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  return top.length
    ? `: claimed by ${top.map(([k, n]) => `${k} for ${n.toLocaleString('en-GB')}`).join('; ')}`
    : '';
}

// ------------------------------------------------------------------------------------------------- in words

const n = (x: number) => x.toLocaleString('en-GB');

/** The dispositions-by-type table, as fixed-width text (types as rows, dispositions as columns). */
export function dispositionTable(p: PlanSummary): string[] {
  const ds = Object.keys(p.dispositions).sort();
  const ts = Object.keys(p.types).sort();
  if (ds.length === 0) return [];
  const head = ['type', ...ds, 'total'];
  const rows = ts.map((t) => {
    const cells = ds.map((d) => p.table[d]?.[t] ?? 0);
    return [t, ...cells.map((c) => (c ? n(c) : '·')), n(cells.reduce((a, b) => a + b, 0))];
  });
  rows.push(['total', ...ds.map((d) => n(p.dispositions[d]!.count)), n(p.pages)]);
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (r: string[]) =>
    r
      .map((c, i) => (i === 0 ? c.padEnd(w[i]!) : c.padStart(w[i]!)))
      .join('  ')
      .trimEnd();
  return [line(head), ...rows.map(line)];
}

/** The plan in words (what `--plan` prints). */
export function summarisePlan(p: PlanSummary, refused: readonly string[] = []): string {
  const lines: string[] = [];
  lines.push(`Plan: ${n(p.pages)} pages. Nothing has been written.`);
  lines.push('', 'By disposition:');
  for (const [d, c] of Object.entries(p.dispositions).sort((a, b) => b[1].count - a[1].count))
    lines.push(`  ${d}: ${n(c.count)} (e.g. ${c.examples.join('; ')})`);
  lines.push('', 'By type:');
  for (const [t, c] of Object.entries(p.types).sort((a, b) => b[1].count - a[1].count))
    lines.push(`  ${t}: ${n(c.count)} (e.g. ${c.examples.join('; ')})`);
  lines.push('', 'Dispositions by type:', ...dispositionTable(p).map((l) => `  ${l}`));
  lines.push(
    '',
    `Entities planned: ${n(p.entities.total)} (${Object.entries(p.entities.byType)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ${n(v)}`)
      .join(', ')}).`,
    `Events planned: ${n(p.events.total)} (${n(p.events.dated)} dated; ${n(p.events.fromTableRows)} from chronology table rows with no timeline event; ${n(p.events.placeholders)} timeline placeholders skipped).`,
  );
  lines.push('', `Governance: ${n(p.governance.length)} pages, each with what claimed it:`);
  for (const g of p.governance.slice(0, 100))
    lines.push(
      `  ${g.page}: ${
        g.claimedBy.how === 'itself'
          ? 'listed itself'
          : g.claimedBy.how === 'index'
            ? `under the ${GOVERNANCE_INDEX} index (${g.claimedBy.id})`
            : `inherited from the listed ${g.claimedBy.name} (${g.claimedBy.id})`
      }${g.claimedBy.tabs ? `; only its listed tabs ${g.claimedBy.tabs.join(', ')}` : ''}`,
    );
  if (p.governance.length > 100) lines.push(`  … and ${n(p.governance.length - 100)} more (in the JSON).`);
  if (refused.length) {
    lines.push('', 'IMPLAUSIBLE: a real import would refuse to write:');
    for (const r of refused) lines.push(`  - ${r}`);
  }
  return lines.join('\n');
}
