/**
 * W2a (ADR 0105): the shadow comparison. For every page the import brought in (canon, subject index and governance
 * pages), each of its documents' text as the wiki holds it against LegendKeeper's text as the newest snapshot holds it,
 * both as plain text and normalised (Unicode NFC, every run of white space one space). It reports the pages that match
 * exactly, the pages that differ with their first difference, and, from the last import's report, the mentions resolved
 * and unresolved, the facts mapped and unmapped, the unclassified pages and everything not imported with its reason.
 *
 * It reads the snapshots and the wiki; it writes nothing and makes no LegendKeeper request.
 */
import type { SnapshotSource } from '../../audits/reader.js';
import { isHiddenDocument } from '../../documents/hidden.js';
import { plainText, type BlockContent } from '../content.js';
import type { WikiService } from '../service.js';
import { derivedUid } from './blocks.js';
import { layWorld } from './source.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export const normaliseText = (s: string): string => s.normalize('NFC').replace(/\s+/gu, ' ').trim();

const runText = (runs: unknown): string =>
  Array.isArray(runs)
    ? runs
        .map((r) =>
          isObj(r)
            ? typeof r.text === 'string'
              ? r.text
              : isObj(r.mention)
                ? (str(r.mention.text) ?? str(r.mention.name) ?? '')
                : r.break === true
                  ? ' '
                  : ''
            : '',
        )
        .join('')
    : '';

/** LegendKeeper blocks as plain text (each block's own text, then its children's; an image's alt and title). */
export function lkPlainText(blocks: readonly unknown[]): string {
  const parts: string[] = [];
  const walk = (b: unknown) => {
    if (!isObj(b)) return;
    const kind = str(b.kind);
    if (kind === 'image') parts.push(...[str(b.alt), str(b.title)].filter((x): x is string => !!x));
    else if (kind === 'code') parts.push(str(b.text) ?? '');
    else if (kind === 'keyValue')
      for (const r of Array.isArray(b.rows) ? (b.rows as unknown[]) : [])
        if (isObj(r)) parts.push(str(r.key) ?? '', runText(r.content));
    if (Array.isArray(b.content)) parts.push(runText(b.content));
    if (Array.isArray(b.children)) for (const c of b.children as unknown[]) walk(c);
  };
  for (const b of blocks) walk(b);
  return normaliseText(parts.join(' '));
}

export function wikiPlainText(blocks: readonly BlockContent[]): string {
  return normaliseText(blocks.map(plainText).join(' '));
}

export interface FirstDifference {
  readonly at: number;
  readonly legendKeeper: string;
  readonly wiki: string;
}

/** Where two texts first differ, with a little of each from just before that point. */
export function firstDifference(a: string, b: string, context = 40): FirstDifference | null {
  if (a === b) return null;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 10);
  return { at: i, legendKeeper: a.slice(from, i + context), wiki: b.slice(from, i + context) };
}

export interface ShadowReport {
  readonly wiki: string;
  readonly snapshot: string;
  readonly comparedAt: string;
  readonly pages: { readonly compared: number; readonly matching: number; readonly differing: number };
  readonly differing: { page: string; document: string; difference: FirstDifference | null; why?: string }[];
  readonly mentions: { resolved: number; unresolved: number; unresolvedList: unknown[] };
  readonly facts: { mapped: number; unmapped: number; unmappedList: unknown[]; unknownFields: unknown };
  readonly unclassified: unknown[];
  readonly notImported: unknown[];
  readonly contentNotImported: unknown[];
  readonly lastImport: { kind: string; finishedAt: number | null; snapshot: string | null } | null;
}

/** The comparison (see the module comment). `projectId`: the bridge project the wiki was imported from. */
export async function shadowCompare(
  svc: WikiService,
  source: SnapshotSource,
  projectId: string,
  wiki: string,
): Promise<ShadowReport> {
  const w = svc.wiki(wiki);
  const world = await layWorld(source, projectId);
  if (!world) throw new Error('The bridge has no complete full snapshot yet.');
  const rows = svc.db
    .prepare(
      "SELECT page_id, name, disposition FROM import_pages WHERE wiki_id = ? AND disposition IN ('canon', 'index', 'governance') ORDER BY name",
    )
    .all(w.id) as { page_id: string; name: string; disposition: string }[];
  const blocksOf = svc.db.prepare(
    'SELECT b.content FROM blocks b JOIN documents d ON d.id = b.document_id WHERE d.uid = ? AND b.deleted = 0 ORDER BY b.position',
  );
  // W2a.1: a governance page whose governance is only some of its tabs (Arkona's root) is compared on those alone.
  const fullRun = svc.db
    .prepare("SELECT report FROM import_runs WHERE wiki_id = ? AND kind = 'full' ORDER BY id DESC LIMIT 1")
    .get(w.id) as { report: string | null } | undefined;
  const fullReport = (fullRun?.report ? JSON.parse(fullRun.report) : {}) as Obj;
  const onlyTabs = new Map<string, Set<string>>();
  const planned =
    isObj(fullReport.plan) && Array.isArray(fullReport.plan.governance) ? fullReport.plan.governance : [];
  for (const g of planned as unknown[])
    if (isObj(g) && typeof g.id === 'string' && isObj(g.claimedBy) && Array.isArray(g.claimedBy.tabs))
      onlyTabs.set(g.id, new Set(g.claimedBy.tabs.filter((x): x is string => typeof x === 'string')));
  const differing: ShadowReport['differing'] = [];
  let matching = 0;
  for (const r of rows) {
    const page = world.pages.get(r.page_id);
    if (!page) {
      differing.push({ page: r.name, document: '', difference: null, why: 'no longer in the snapshots' });
      continue;
    }
    let same = true;
    const tabs = r.disposition === 'governance' ? onlyTabs.get(r.page_id) : undefined;
    for (const d of page.docs.values()) {
      if (d.type !== 'page' || isHiddenDocument(d.name)) continue;
      if (tabs && !tabs.has(d.id)) continue;
      const piece = await source.piece(d.sha256);
      const lk = lkPlainText(isObj(piece) && Array.isArray(piece.blocks) ? (piece.blocks as unknown[]) : []);
      const uid = derivedUid('d', `${wiki}|doc:${d.id}`);
      if (svc.store.versionOf('document', uid) === null) {
        same = false;
        differing.push({
          page: r.name,
          document: d.name ?? d.id,
          difference: null,
          why: 'the document is not in the wiki',
        });
        continue;
      }
      const text = wikiPlainText(
        (blocksOf.all(uid) as { content: string }[]).map((x) => JSON.parse(x.content) as BlockContent),
      );
      const diff = firstDifference(lk, text);
      if (diff) {
        same = false;
        differing.push({ page: r.name, document: d.name ?? d.id, difference: diff });
      }
    }
    if (same) matching++;
  }
  const last = svc.db
    .prepare(
      "SELECT kind, finished_at, last_snapshot, report FROM import_runs WHERE wiki_id = ? AND kind != 'check' ORDER BY id DESC LIMIT 1",
    )
    .get(w.id) as
    | { kind: string; finished_at: number | null; last_snapshot: string | null; report: string | null }
    | undefined;
  const rep = fullReport;
  const mentions = (rep.mentions ?? {}) as Obj;
  const facts = (rep.facts ?? {}) as Obj;
  const content = (rep.content ?? {}) as Obj;
  const unresolved = Array.isArray(mentions.unresolved) ? mentions.unresolved : [];
  const unmapped = Array.isArray(facts.unmapped) ? facts.unmapped : [];
  return {
    wiki,
    snapshot: world.newest.id,
    comparedAt: new Date().toISOString(),
    pages: { compared: rows.length, matching, differing: rows.length - matching },
    differing,
    mentions: {
      resolved: Number(mentions.resolved ?? 0),
      unresolved: unresolved.length,
      unresolvedList: unresolved,
    },
    facts: {
      mapped: Number(facts.mapped ?? 0),
      unmapped: unmapped.length,
      unmappedList: unmapped,
      unknownFields: facts.unknownFields ?? {},
    },
    unclassified: Array.isArray(rep.unclassified) ? rep.unclassified : [],
    notImported: Array.isArray(rep.notImported) ? rep.notImported : [],
    contentNotImported: Array.isArray(content.notImported) ? content.notImported : [],
    lastImport: last ? { kind: last.kind, finishedAt: last.finished_at, snapshot: last.last_snapshot } : null,
  };
}

export function summariseShadow(r: ShadowReport): string {
  const lines = [
    `Shadow comparison of the wiki “${r.wiki}” with snapshot ${r.snapshot}: ${r.pages.compared} pages compared, ${r.pages.matching} match exactly, ${r.pages.differing} differ.`,
    `Mentions: ${r.mentions.resolved} resolved, ${r.mentions.unresolved} unresolved. Facts: ${r.facts.mapped} mapped, ${r.facts.unmapped} unmapped. Unclassified pages: ${r.unclassified.length}.`,
  ];
  for (const d of r.differing.slice(0, 50))
    lines.push(
      `- ${d.page} / ${d.document}: ${d.why ?? `first difference at character ${d.difference!.at}: LegendKeeper “${d.difference!.legendKeeper}” — wiki “${d.difference!.wiki}”`}`,
    );
  if (r.differing.length > 50) lines.push(`… and ${r.differing.length - 50} more (in the JSON).`);
  return lines.join('\n');
}
