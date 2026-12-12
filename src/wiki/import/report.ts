/**
 * W2a (ADR 0105): the import report. Everything the import did not bring into the wiki is here with its reason (the
 * wiki's version of "never drop unsupported blocks"), and everything it did is counted.
 */
import { dispositionTable, summarisePlan, type PlanSummary } from './plan.js';

export interface ImportReport {
  wiki: string;
  project: string;
  kind: 'full' | 'change' | 'check';
  startedAt: string;
  finishedAt: string;
  ms: number;
  createdWiki: boolean;
  snapshot: { base: string; newest: string; changes: number; takenAt: string } | null;
  pages: { total: number; byDisposition: Record<string, number> };
  /** Pages not imported, by disposition, each listed by name. */
  notImported: { disposition: string; reason: string; count: number; pages: string[] }[];
  /** Pages whose type could not be determined (imported under the holding type `unclassified`). */
  unclassified: { page: string; why: string }[];
  /** Reference Types the mapping does not know, with how many pages use each. */
  unknownReferenceTypes: Map<string, number>;
  /** Cases for the owner's enrichment (several lives in one person, a relationship's missing side…). */
  enrichment: { subject: string; why: string }[];
  types: string[];
  entities: {
    created: number;
    written: number;
    updated: number;
    unchanged: number;
    byType: Record<string, number>;
  };
  documents: { total: number; deleted: number };
  blocks: { total: number; written: number; reborn: number };
  links: number;
  governance: string[];
  working: { page: string; subject: string | null }[];
  drafts: number;
  content: {
    notImported: { page: string; kind: string; reason: string; count: number }[];
    droppedMarks: Record<string, number>;
    flattened: Record<string, number>;
    mergedCells: number;
    images: number;
    links: number;
    pageLinks: number;
  };
  sidebarImages: { page: string; url: string | null; asset: string | null }[];
  images: { inDocuments: number; inSidebars: number; library: number };
  mentions: {
    total: number;
    resolved: number;
    unresolved: { page: string; words: string; target: string }[];
  };
  facts: {
    mapped: number;
    written: number;
    structure: number;
    unestablished: number;
    dropped: Map<string, number>;
    unknownFields: Map<string, { count: number; pages: string[] }>;
    unmapped: { page: string; key: string; value: string; why: string }[];
  };
  lifeDates: {
    imported: number;
    conflicting: { subject: string; kind: string; values: string[] }[];
    unreadable: { subject: string; kind: string; value: string }[];
    /** Legacy era dates (1E–4E) converted through LEGACY_ERA_MAP, to the year. */
    legacy: { subject: string; kind: string; converted: string }[];
    /** The consistency check's notes of a missing date ("born: unestablished"): not readings, counted. */
    gaps: number;
    other: { kind: string; count: number }[];
  };
  names: { former: number };
  events: {
    total: number;
    dated: number;
    undated: { event: string; why: string }[];
    /** W2a.1: chronology table rows with no timeline event, imported as events of their own. */
    fromTableRows: number;
    /** W2a.1: timeline placeholders, which are not events (skipped). */
    placeholders: number;
  };
  rulings: { imported: number; skipped: { item: string; why: string }[] };
  retired: number;
  revisions: number;
  failures: { subject: string; why: string }[];
  /** The drift check: subjects whose pages changed since the import. */
  drift: { subject: string; why: string }[];
  warnings: string[];
  /** W2a.1 (ADR 0106): the plan (every page's disposition and type, before anything is written). */
  plan: PlanSummary | null;
  /** W2a.1: why the sanity guard refused to write (empty: it did not). */
  refused: string[];
}

export function emptyReport(wiki: string, kind: ImportReport['kind']): ImportReport {
  return {
    wiki,
    project: '',
    kind,
    startedAt: new Date().toISOString(),
    finishedAt: '',
    ms: 0,
    createdWiki: false,
    snapshot: null,
    pages: { total: 0, byDisposition: {} },
    notImported: [],
    unclassified: [],
    unknownReferenceTypes: new Map(),
    enrichment: [],
    types: [],
    entities: { created: 0, written: 0, updated: 0, unchanged: 0, byType: {} },
    documents: { total: 0, deleted: 0 },
    blocks: { total: 0, written: 0, reborn: 0 },
    links: 0,
    governance: [],
    working: [],
    drafts: 0,
    content: {
      notImported: [],
      droppedMarks: {},
      flattened: {},
      mergedCells: 0,
      images: 0,
      links: 0,
      pageLinks: 0,
    },
    sidebarImages: [],
    images: { inDocuments: 0, inSidebars: 0, library: 0 },
    mentions: { total: 0, resolved: 0, unresolved: [] },
    facts: {
      mapped: 0,
      written: 0,
      structure: 0,
      unestablished: 0,
      dropped: new Map(),
      unknownFields: new Map(),
      unmapped: [],
    },
    lifeDates: { imported: 0, conflicting: [], unreadable: [], legacy: [], gaps: 0, other: [] },
    names: { former: 0 },
    events: { total: 0, dated: 0, undated: [], fromTableRows: 0, placeholders: 0 },
    rulings: { imported: 0, skipped: [] },
    retired: 0,
    revisions: 0,
    failures: [],
    drift: [],
    warnings: [],
    plan: null,
    refused: [],
  };
}

export function finishReport(r: ImportReport, ms: number): void {
  r.finishedAt = new Date().toISOString();
  r.ms = ms;
}

/** The report as plain JSON (maps as objects). */
export function reportJson(r: ImportReport): unknown {
  return JSON.parse(
    JSON.stringify(r, (_k, v: unknown) =>
      v instanceof Map ? Object.fromEntries(v as Map<string, unknown>) : v,
    ),
  );
}

/** The content not imported, grouped by block kind and reason (most first). */
export function contentByKind(
  r: Pick<ImportReport, 'content'>,
): { kind: string; reason: string; count: number; pages: number }[] {
  const by = new Map<string, { kind: string; reason: string; count: number; pages: Set<string> }>();
  for (const x of r.content.notImported) {
    const k = `${x.kind}\u0000${x.reason}`;
    const g = by.get(k) ?? { kind: x.kind, reason: x.reason, count: 0, pages: new Set<string>() };
    g.count += x.count;
    g.pages.add(x.page);
    by.set(k, g);
  }
  return [...by.values()]
    .map((g) => ({ kind: g.kind, reason: g.reason, count: g.count, pages: g.pages.size }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.reason.localeCompare(b.reason));
}

/** A short summary in words (the command's output; the JSON has everything). */
export function summarise(r: ImportReport): string {
  const lines: string[] = [];
  const n = (x: number) => x.toLocaleString('en-GB');
  if (r.refused.length) {
    lines.push(
      `REFUSED: the import of ${r.project} into the wiki “${r.wiki}” wrote nothing, because its plan is implausible:`,
      ...r.refused.map((x) => `  - ${x}`),
      'Run it with --plan to see every page’s disposition and what claimed it; the thresholds are settings (WIKI_IMPORT_*).',
      '',
    );
    if (r.plan) lines.push(summarisePlan(r.plan));
    return lines.join('\n');
  }
  lines.push(
    `${r.kind === 'check' ? 'Drift check' : 'Import'} of ${r.project} into the wiki “${r.wiki}”${r.snapshot ? ` from snapshot ${r.snapshot.newest} (base ${r.snapshot.base}, ${r.snapshot.changes} change snapshots)` : ''}: ${(r.ms / 1000).toFixed(1)} s.`,
  );
  lines.push(
    `Pages: ${n(r.pages.total)} (${Object.entries(r.pages.byDisposition)
      .sort()
      .map(([k, v]) => `${k} ${n(v)}`)
      .join(', ')}).`,
  );
  lines.push(
    `Entities: ${n(r.entities.created)} created, ${n(r.entities.written)} written, ${n(r.entities.updated)} updated, ${n(r.entities.unchanged)} unchanged. Revisions: ${n(r.revisions)}.`,
  );
  lines.push(
    `Documents: ${n(r.documents.total)}; blocks ${n(r.blocks.total)} (${n(r.blocks.written)} written); governance documents ${r.governance.length}; Working pages ${r.working.length} (${r.drafts} drafts written).`,
  );
  lines.push(
    `Mentions: ${n(r.mentions.total)}, ${n(r.mentions.resolved)} resolved, ${n(r.mentions.unresolved.length)} unresolved. Facts: ${n(r.facts.mapped)} mapped, ${n(r.facts.unmapped.length)} unmapped, ${r.facts.unknownFields.size} unknown sidebar fields.`,
  );
  lines.push(
    `Events: ${n(r.events.total)} (${n(r.events.dated)} dated; ${n(r.events.fromTableRows)} from chronology table rows with no timeline event; ${n(r.events.placeholders)} timeline placeholders skipped). Life dates: ${r.lifeDates.imported} imported, ${r.lifeDates.conflicting.length} conflicting, ${r.lifeDates.unreadable.length} unreadable, ${r.lifeDates.gaps} gaps. Former names: ${r.names.former}. Rulings: ${r.rulings.imported}. Retired descriptions: ${r.retired}.`,
  );
  lines.push(
    `Images preserved: ${n(r.images.inDocuments)} in documents, ${n(r.images.inSidebars)} in sidebars (awaiting W2b); ${n(r.images.library)} library assets.`,
  );
  for (const x of r.notImported)
    lines.push(`Not imported — ${x.disposition}: ${n(x.count)} pages (${x.reason}).`);
  if (r.unclassified.length)
    lines.push(`Unclassified: ${r.unclassified.length} pages (holding type “unclassified”).`);
  if (r.content.notImported.length) {
    lines.push(
      `Content not imported: ${n(r.content.notImported.reduce((a, x) => a + x.count, 0))} blocks or pieces on ${n(new Set(r.content.notImported.map((x) => x.page)).size)} pages (each page in the JSON), by kind and reason:`,
    );
    for (const g of contentByKind(r))
      lines.push(`  - ${g.kind}: ${n(g.count)} on ${n(g.pages)} pages (${g.reason}).`);
  }
  if (r.plan) {
    const table = dispositionTable(r.plan);
    if (table.length) lines.push('Pages by type and disposition:', ...table.map((l) => `  ${l}`));
  }
  if (r.drift.length) lines.push(`Drift: ${r.drift.length} subjects differ from the wiki.`);
  for (const f of r.failures) lines.push(`FAILED: ${f.subject}: ${f.why}`);
  for (const w of r.warnings) lines.push(`Warning: ${w}`);
  return lines.join('\n');
}
