/**
 * v3 F14 (ADR 0084, Part C, D6): `planProseFix(page, findings)`, the ONE plan of the chronology prose fix. One job per
 * page, covering every given open fixable finding (`chronology_prose_kcy`, `chronology_prose_old_date`) across all of the
 * page's documents and its sidebar:
 *
 * - **Live read** (the plan's): the page once (`getResource`: its name, parent and tags, and its sidebar with its
 *   factsVersion), and each document touched once (`getDocumentBlocks`). A page Archived or filed under a non-current
 *   area since the audit is left as it is (the consistency pick's own rule, `historyNow`).
 * - **Re-located, never searched for**: each finding's exact old text at its occurrence index among the whole
 *   occurrences of that text in the live block (or field), placed in its runs as the full-text index reads them. Not
 *   there: the finding is SKIPPED, changed since the audit, and nothing is written for it.
 * - **Edited in one text run** (`applyRunEdits`, src/text/runs.ts, shared with the consistency fix): every other run,
 *   mark, link and mention, and every other block, exactly as it was.
 * - **Written as the bridge writes**: the blocks through the block-by-block path (`planBlockwise`, `blockwiseJob`: the
 *   document compared whole inside the lock, If-Match chained, the whole document read back against the plan), the
 *   fields through `set_facts`' own plan with the WHOLE sidebar asserted at its factsVersion inside the lock (the
 *   `baseFactsVersion` check). Last Major Revision is left to the rule ("auto": a short change is minor).
 * - **Idempotent**: a page whose findings are already applied holds none of their old texts, so it plans nothing; a job
 *   interrupted part-way resumes through the job machinery and never re-applies an edit (its old text is gone).
 */
import { allTableDocumentIds } from './parts.js';
import { textChange, type TextChange } from '../jobs/text-change.js';
import type { PlanItem } from '../jobs/items.js';
import type { StepSpec } from '../jobs/index.js';
import { EXPECT_STEP } from '../jobs/internal-steps.js';
import { unwritableIds } from '../appraisal/fixes.js';
import { expandFacts } from '../facts/expand.js';
import { FactsPlanError, planFacts } from '../facts/plan.js';
import { sidebarFrom } from '../facts/sidebar.js';
import { factsVersionFrom } from '../facts/version.js';
import { shiftStep } from '../packs/engine/job.js';
import { textKey } from '../packs/engine/text.js';
import { planBlockwise } from '../pages/blockwise.js';
import { blockwiseJob, validateBlockOp } from '../pages/blockwise-job.js';
import { applyRunEdits, locate, oneRun, partsOf, placedText, type RunEdit } from '../text/runs.js';
import { historyNow, pageCheck, type PageNow } from '../consistency/fix.js';
import { treeSettingsFrom } from '../tree/classify.js';
import type { McpToolContext } from '../mcp/server.js';
import { liveRead } from '../mcp/tools/repo.js';
import type { ProjectDeps } from '../mcp/tools/shape.js';
import type { WriteJobSpec } from '../mcp/tools/write-job.js';
import type { Finding } from '../audits/types.js';
import { findBlock } from './prose.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const PROSE_FIX_TOOL = 'chronology_prose_fix';

/** One fixable finding, as the fix needs it (from its stored fix args). */
export interface ProseFixFinding {
  readonly id: number;
  readonly code: string;
  readonly pageId: string;
  readonly pageName: string;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly field: string | null;
  readonly from: string;
  readonly to: string;
  readonly occurrence: number;
  readonly evidence: Readonly<Record<string, unknown>>;
}

/** A stored audit finding as the fix takes it, or null (not a fixable prose finding). */
export function proseFindingOf(f: Finding): ProseFixFinding | null {
  if (!f.fix || f.fix.kind !== 'chronology_prose' || !f.pageId) return null;
  const a = f.fix.args;
  if (typeof a.from !== 'string' || typeof a.to !== 'string') return null;
  return {
    id: f.id,
    code: f.code,
    pageId: f.pageId,
    pageName: f.pageName ?? f.pageId,
    documentId: typeof a.documentId === 'string' ? a.documentId : null,
    blockId: typeof a.blockId === 'string' ? a.blockId : null,
    field: typeof a.field === 'string' ? a.field : null,
    from: a.from,
    to: a.to,
    occurrence: typeof a.occurrence === 'number' ? a.occurrence : 0,
    evidence: f.evidence,
  };
}

/** What a finding came to in the plan. */
export interface ProseOutcome {
  readonly findingId: number;
  readonly code: string;
  readonly from: string;
  readonly to: string;
  readonly where: string;
  readonly outcome: 'planned' | 'skipped' | 'refused';
  /** The finding's evidence, as the Propose card shows it: the map and the chronology rows it came from. */
  readonly evidence: { readonly mapId: string | null; readonly rows: readonly string[] };
  readonly why?: string;
}

/** The page as read live: what every plan of it (the whole, or the agent's choice) is built from. */
export interface LiveProsePage {
  readonly pageId: string;
  readonly pageName: string;
  readonly now: PageNow;
  /** The getResource answer (its sidebar and factsVersion), or null when no field is touched. */
  readonly resource: unknown;
  readonly documents: ReadonlyMap<string, readonly Obj[] | null>;
  readonly history: string | null;
  readonly reads: number;
}

export interface ProsePlan {
  readonly pageId: string;
  readonly pageName: string;
  readonly spec: WriteJobSpec | null;
  readonly items: readonly PlanItem[];
  readonly outcomes: readonly ProseOutcome[];
  readonly textChanges: readonly TextChange[];
  readonly reads: number;
  /** Writes the job makes (block writes and sidebar row writes), and the read-backs (one per document, the sidebar). */
  readonly writes: number;
  readonly readBacks: number;
}

/** Reads the page once, and each document the findings touch once (the plan's reads). */
export async function readProsePage(
  pd: ProjectDeps,
  mctx: McpToolContext,
  tool: string,
  pageId: string,
  findings: readonly ProseFixFinding[],
): Promise<LiveProsePage | { readonly error: { readonly code: string; readonly message: string } }> {
  let reads = 0;
  const res = await liveRead(pd, mctx, tool, 'getResource', { path: { resourceId: pageId } });
  reads++;
  if (!res.ok || !isObj(res.value))
    return {
      error: {
        code: 'PAGE_UNREADABLE',
        message: 'The page could not be read now (gone, or not readable): nothing was planned.',
      },
    };
  const now: PageNow = {
    name: typeof res.value.name === 'string' ? res.value.name : '',
    parentId: typeof res.value.parentId === 'string' ? res.value.parentId : null,
    tags: Array.isArray(res.value.tags)
      ? (res.value.tags as unknown[]).filter((t): t is string => typeof t === 'string')
      : [],
  };
  const documents = new Map<string, readonly Obj[] | null>();
  for (const id of [...new Set(findings.map((f) => f.documentId).filter((x): x is string => x !== null))]) {
    const r = await liveRead(pd, mctx, tool, 'getDocumentBlocks', {
      path: { resourceId: pageId, documentId: id },
    });
    reads++;
    documents.set(
      id,
      r.ok && isObj(r.value) && Array.isArray(r.value.blocks) ? (r.value.blocks as Obj[]) : null,
    );
  }
  return {
    pageId,
    pageName: now.name || (findings[0]?.pageName ?? pageId),
    now,
    resource: res.value,
    documents,
    history: historyNow(pd, pd.project.id, pageId, now),
    reads,
  };
}

/** A tree with one block's runs replaced (everything else as it was). */
function withContent(list: readonly unknown[], id: string, content: unknown[]): Obj[] {
  return list.map((b) => {
    if (!isObj(b)) return b as Obj;
    if (b.id === id) return { ...b, content };
    if (Array.isArray(b.children))
      return { ...b, children: withContent(b.children as unknown[], id, content) };
    return b;
  });
}

const overlaps = (
  list: readonly (RunEdit & { block: string | null })[],
  e: RunEdit & { block: string | null },
) => list.some((x) => x.block === e.block && x.run === e.run && x.a < e.b && e.a < x.b);

const itemOf = (f: ProseFixFinding) => `finding:${f.id}`;

/** The plan of these findings on the page as read (see the module comment). */
/** v3 F14.2: whether a page is the confirmed chronology's page, and its age tables' document ids. */
function chronologyTableRefusal(pd: ProjectDeps, pageId: string): { page: boolean; tables: Set<string> } {
  try {
    const c = pd.services?.chronology?.config(pd.project.id);
    if (!c) return { page: false, tables: new Set() };
    return { page: c.resourceId === pageId, tables: new Set(allTableDocumentIds(c)) };
  } catch {
    return { page: false, tables: new Set() };
  }
}

export function planProseFix(
  pd: ProjectDeps,
  page: LiveProsePage,
  findingsIn: readonly ProseFixFinding[],
  o: {
    readonly tool: string;
    readonly left?: readonly { readonly id: number; readonly message: string }[];
    /**
     * I1 (ADR 0094): the same plan for another caller (the Inconsistencies page's Fix): its name on the job, the
     * journal and the Review card, its item group, and the words of its summary.
     */
    readonly as?: { readonly name: string; readonly group: string; readonly noun: [string, string] };
  },
): ProsePlan {
  const NAME = o.as?.name ?? PROSE_FIX_TOOL;
  let findings = findingsIn;
  const outcomes: ProseOutcome[] = [];
  const items: PlanItem[] = [];
  const changes: TextChange[] = [];
  const where = (f: ProseFixFinding) => (f.field ? `field ${f.field}` : `block ${f.blockId ?? '?'}`);
  const evidenceOf = (f: ProseFixFinding) => ({
    mapId: typeof f.evidence.mapId === 'string' ? f.evidence.mapId : null,
    rows: (Array.isArray(f.evidence.rows) ? (f.evidence.rows as { rowId?: unknown }[]) : [])
      .map((r) => (typeof r.rowId === 'string' ? r.rowId : ''))
      .filter((x) => x !== ''),
  });
  const skip = (f: ProseFixFinding, why: string, outcome: 'skipped' | 'refused' = 'skipped') =>
    outcomes.push({
      findingId: f.id,
      code: f.code,
      from: f.from,
      to: f.to,
      where: where(f),
      outcome,
      why,
      evidence: evidenceOf(f),
    });
  const planned = (f: ProseFixFinding, before: string, after: string, what: string) => {
    outcomes.push({
      findingId: f.id,
      code: f.code,
      from: f.from,
      to: f.to,
      where: where(f),
      outcome: 'planned',
      evidence: evidenceOf(f),
    });
    const t = textChange({ page: page.pageName, pageId: page.pageId, what, before, after });
    if (t) changes.push(t);
    items.push({
      id: itemOf(f),
      kind: 'prose_mention',
      group: o.as?.group ?? (f.code === 'chronology_prose_kcy' ? 'KCYs' : 'Dates'),
      label: `${f.from} → ${f.to} (${what})`,
      page: { id: page.pageId, name: page.pageName },
      diff: { changes: [{ what, before, after, ...(t ? { removed: t.removed, added: t.added } : {}) }] },
      dependsOn: [],
      selected: true,
    });
  };
  const empty = (): ProsePlan => ({
    pageId: page.pageId,
    pageName: page.pageName,
    spec: null,
    items,
    outcomes,
    textChanges: changes,
    reads: page.reads,
    writes: 0,
    readBacks: 0,
  });
  if (page.history) {
    for (const f of findings) skip(f, page.history, 'refused');
    return empty();
  }
  // v3 F14.2 (D1): the age tables' description cells are for review only: the prose fix never writes into a table (nor
  // anywhere on the chronology page; the chronology's own tools change it).
  const tableWhy = chronologyTableRefusal(pd, page.pageId);
  const tableFindings = findings.filter(
    (f) => tableWhy.page || (f.documentId !== null && tableWhy.tables.has(f.documentId)),
  );
  if (tableFindings.length > 0) {
    for (const f of tableFindings)
      skip(
        f,
        'it is on the chronology page (an age table): the prose fix never writes into a table; change it there by hand.',
        'refused',
      );
    if (tableFindings.length === findings.length) return empty();
    findings = findings.filter((f) => !tableFindings.includes(f));
  }
  const steps: StepSpec[] = [pageCheck(page.pageId, page.now)];
  const labels: string[] = ['check the page'];
  const add = (part: readonly StepSpec[], partLabels: readonly string[]) => {
    const base = steps.length;
    for (const s of part) steps.push(shiftStep(s, base));
    labels.push(...partLabels);
  };
  const docs: string[] = [];
  const parts: string[] = [];
  let writes = 0;
  let readBacks = 0;

  // ------------------------------------------------------------------------------------------ the sidebar's fields
  const fieldFindings = findings.filter((f) => f.field !== null);
  if (fieldFindings.length > 0) {
    const propertiesName = treeSettingsFrom(
      pd.services?.projectSettings?.(pd.project.id) ?? {},
    ).propertiesName;
    const sidebar = sidebarFrom(page.resource);
    const kv = sidebar.find((x) => x.kind === 'keyValue' && textKey(x.title) === textKey(propertiesName));
    const byRow = new Map<
      string,
      { row: { key: string; content: readonly Obj[] }; list: ProseFixFinding[] }
    >();
    for (const f of fieldFindings) {
      const rows = (kv?.rows ?? []).filter((r) => textKey(r.key) === textKey(f.field!));
      if (rows.length !== 1) {
        skip(
          f,
          rows.length === 0
            ? `${f.field} is no longer on the page`
            : `${f.field} is on the page more than once`,
        );
        continue;
      }
      const k = textKey(rows[0]!.key);
      byRow.set(k, { row: rows[0]!, list: [...(byRow.get(k)?.list ?? []), f] });
    }
    const requests: { key: string; value: Obj[] }[] = [];
    const shown: Record<string, string> = {};
    const planned0: { f: ProseFixFinding; before: string; after: string }[] = [];
    for (const { row, list } of byRow.values()) {
      const runs = row.content.filter(isObj);
      if (runs.some((r) => typeof r.text !== 'string' && r.break !== true && !isObj(r.mention))) {
        for (const f of list)
          skip(f, `${f.field} holds something the bridge does not write back: change it by hand`);
        continue;
      }
      const edits: (RunEdit & { block: string | null })[] = [];
      const { text } = placedText(runs);
      for (const f of list) {
        const hit = locate([{ blockId: null, runs }], f.from, f.occurrence);
        if (!hit) {
          skip(
            f,
            `${f.field} no longer holds “${f.from}” there: changed since the audit (nothing written for it)`,
          );
          continue;
        }
        const one = oneRun(hit.origin, hit.at, f.from.length);
        if (!one) {
          skip(f, `“${f.from}” in ${f.field} is not in one piece of text now: change it by hand`);
          continue;
        }
        const e = { ...one, to: f.to, block: null };
        if (overlaps(edits, e)) {
          skip(f, 'another finding of this page changes the same text');
          continue;
        }
        edits.push(e);
        planned0.push({
          f,
          before: text,
          after: `${text.slice(0, hit.at)}${f.to}${text.slice(hit.at + f.from.length)}`,
        });
      }
      if (edits.length === 0) continue;
      const value = applyRunEdits(runs, edits).filter(isObj);
      requests.push({ key: row.key, value });
      shown[row.key] = placedText(value).text;
    }
    if (requests.length > 0) {
      try {
        const plan = planFacts({
          resourceId: page.pageId,
          sidebar,
          propertyTitle: propertiesName,
          facts: requests,
          links: [],
          templateKeys: null,
        });
        if (!plan.empty) {
          const fv = factsVersionFrom(page.pageId, page.resource);
          const job = expandFacts(
            plan,
            { id: page.pageId, name: page.pageName },
            sidebar,
            { facts: shown, links: {} },
            { wholeSidebar: { factsVersion: fv.version, state: fv.state } },
          );
          // The page check joins the sidebar's own check (one read of the page serves both, step-exec.ts): the
          // facts job's steps keep their numbers, its first step being the page's first.
          const [first, ...rest] = job.steps;
          const own = (s: StepSpec | undefined) => ((s?.params?.body ?? {}) as { checks?: unknown[] }).checks;
          if (steps.length === 1 && first?.op === EXPECT_STEP && own(first) && own(steps[0])) {
            steps[0] = {
              ...first,
              params: { ...first.params, body: { checks: [...own(steps[0])!, ...own(first)!] } },
            };
            labels[0] = 'check the page and its sidebar';
            for (const s of rest) steps.push(shiftStep(s, 0));
            labels.push(...rest.map((s) => s.op));
          } else
            add(
              job.steps,
              job.steps.map((s) => s.op),
            );
          parts.push(...job.pageParts);
          writes += plan.writes.length;
          readBacks += 1;
          for (const x of planned0) {
            const fieldText = x.before;
            planned(x.f, fieldText, x.after, x.f.field!);
          }
        }
      } catch (e) {
        if (!(e instanceof FactsPlanError)) throw e;
        for (const x of planned0) skip(x.f, e.message, 'refused');
      }
    }
  }

  // ------------------------------------------------------------------------------------------ the documents' blocks
  for (const documentId of [
    ...new Set(findings.map((f) => f.documentId).filter((x): x is string => x !== null)),
  ]) {
    const list = findings.filter((f) => f.field === null && f.documentId === documentId);
    const body = page.documents.get(documentId) ?? null;
    if (!body) {
      for (const f of list) skip(f, 'its document could not be read now (gone, or not readable)');
      continue;
    }
    let after: Obj[] = [...body];
    const edits: (RunEdit & { block: string | null })[] = [];
    const byBlock = new Map<string, (RunEdit & { block: string | null })[]>();
    const runsOf = new Map<string, readonly unknown[]>();
    const docPlanned: { f: ProseFixFinding; before: string; after: string }[] = [];
    for (const f of list) {
      const block = f.blockId ? findBlock(body, f.blockId) : null;
      if (!block) {
        skip(f, 'its block is no longer on the page: changed since the audit (nothing written for it)');
        continue;
      }
      const ps = partsOf(block);
      const hit = locate(ps, f.from, f.occurrence);
      if (!hit) {
        skip(
          f,
          `the block no longer holds “${f.from}” there: changed since the audit (nothing written for it)`,
        );
        continue;
      }
      const part = ps[hit.part]!;
      const one = oneRun(hit.origin, hit.at, f.from.length);
      if (!one || !part.blockId) {
        skip(
          f,
          `“${f.from}” is not in one piece of text now (split by a mention, a line break or formatting): change it by hand`,
        );
        continue;
      }
      const e = { ...one, to: f.to, block: part.blockId };
      if (overlaps(edits, e)) {
        skip(f, 'another finding of this page changes the same text');
        continue;
      }
      edits.push(e);
      byBlock.set(part.blockId, [...(byBlock.get(part.blockId) ?? []), e]);
      runsOf.set(part.blockId, part.runs);
      docPlanned.push({
        f,
        before: hit.text,
        after: `${hit.text.slice(0, hit.at)}${f.to}${hit.text.slice(hit.at + f.from.length)}`,
      });
    }
    for (const [blockId, es] of byBlock)
      after = withContent(after, blockId, applyRunEdits(runsOf.get(blockId)!, es));
    if (byBlock.size === 0) continue;
    const plan = planBlockwise(body, after, {
      unwritable: unwritableIds(body),
      validate: (op) => validateBlockOp(page.pageId, documentId, op),
    });
    if (!plan.ok) {
      for (const x of docPlanned)
        skip(x.f, `it cannot be written block by block: ${plan.refusal.message}`, 'refused');
      continue;
    }
    if (plan.empty) continue;
    const job = blockwiseJob({
      resourceId: page.pageId,
      documentId,
      before: body,
      after,
      ops: plan.ops,
      journalOperation: {
        tool: o.tool,
        page: { id: page.pageId, name: page.pageName },
        from: NAME,
      },
    });
    add(job.steps, job.labels);
    docs.push(documentId);
    parts.push('page content');
    writes += plan.ops.length;
    readBacks += 1;
    for (const x of docPlanned) planned(x.f, x.before, x.after, 'the text');
  }
  if (steps.length === 1) return empty();
  const left = o.left ?? [];
  const [one, many] = o.as?.noun ?? ['chronology prose fix', 'chronology prose fixes'];
  const summary = `${NAME}: ${page.pageName}: ${items.length} ${items.length === 1 ? one : many} (${items
    .map((i) => i.label.split(' (')[0])
    .slice(0, 6)
    .join('; ')}${items.length > 6 ? '; …' : ''})`;
  const head = {
    tool: NAME,
    page: { id: page.pageId, name: page.pageName },
    findings: outcomes,
    ...(left.length > 0 ? { leftForReview: left } : {}),
  };
  const spec: WriteJobSpec = {
    steps,
    labels,
    title: summary.slice(0, 300),
    holdLock: { resourceId: page.pageId },
    ...(docs.length > 0 ? { holdDocuments: [...docs].sort() } : {}),
    proposal: {
      summary: summary.slice(0, 500),
      // The plan's own live reads: capture does not repeat them, and the Last Major Revision rule measures against them.
      prefetched: [
        { op: 'getResource', path: { resourceId: page.pageId }, body: page.resource },
        ...docs.map((documentId) => ({
          op: 'getDocumentBlocks',
          path: { resourceId: page.pageId, documentId },
          body: { blocks: page.documents.get(documentId) ?? [] },
        })),
      ],
      operation: {
        tool: NAME,
        page: { id: page.pageId, name: page.pageName },
        findings: outcomes,
        ...(left.length > 0 ? { leftForReview: left } : {}),
      },
      operations: [
        {
          tool: NAME,
          page: { id: page.pageId, name: page.pageName },
          pageParts: [...new Set(parts)],
          summaryLabel: summary.slice(0, 300),
          textChanges: changes,
        },
      ],
    },
    head,
    preview: () => ({ textChanges: changes }),
  };
  return {
    pageId: page.pageId,
    pageName: page.pageName,
    spec,
    items,
    outcomes,
    textChanges: changes,
    reads: page.reads,
    writes,
    readBacks,
  };
}
