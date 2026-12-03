/**
 * v3 F15.1: "Propose a fix" for a `main_link_label`: the Main table's table and timeline links of ONE age's rows (every
 * part's) given their documents' names as their labels. One job: one `updateBlock` per link cell, the cell's runs as
 * they are with the first mention's `text` set; the mention's target, the row's count and Age cell, and every other
 * cell are never touched. The job is the ordinary chronology job (src/chronology/plan.ts): the Main document locked,
 * each cell compared inside the lock (the same paragraph, the same target, the label read here), If-Match chained,
 * read back, recorded.
 */
import { createHash } from 'node:crypto';
import type { CheckReader } from './check.js';
import {
  editWords,
  labelEdits,
  mainRowIdsOf,
  namesOf,
  readPageDocuments,
  type LabelEdit,
} from './main-links.js';
import type { WriteContext } from './plan.js';
import type { AgeConfig, ChronologyConfig } from './settings.js';
import type { ChronologyTarget, TargetWrite } from './store.js';
import { readMainTable } from './table.js';

type Obj = Record<string, unknown>;

export const LABEL_FIX_TOOL = 'chronology_label_fix' as const;

export interface LabelFixRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly details: Obj;
}

export interface LabelFixPlan {
  readonly ok: true;
  readonly tool: typeof LABEL_FIX_TOOL;
  readonly action: 'nothing' | 'label';
  readonly age: AgeConfig;
  readonly writes: readonly TargetWrite[];
  readonly target: ChronologyTarget;
  readonly ctx: WriteContext;
  readonly requestKey: string;
  readonly summary: string;
  readonly head: Obj;
  readonly markdown: { readonly before: string; readonly after: string };
}

export type LabelFixResult = LabelFixPlan | LabelFixRefusal;

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);

/** The Main table's links of an age as `Age | table link | timeline link` lines, before or after the fix. */
const lines = (
  main: NonNullable<ReturnType<typeof readMainTable>>,
  edits: readonly LabelEdit[],
  after: boolean,
): string[] =>
  [...new Set(edits.map((e) => e.rowId))].map((id) => {
    const r = main.rows.find((x) => x.id === id)!;
    const label = (cell: 'table' | 'timeline') => {
      const e = edits.find((x) => x.rowId === id && x.cell === cell);
      return e ? (after ? e.to : e.from) : '(as it is)';
    };
    return `| ${r.age} | ${label('table')} | ${label('timeline')} |`;
  });

/** Plans the label fix of one age. Throws what `read` throws. */
export async function planLabelFix(o: {
  readonly config: ChronologyConfig;
  readonly read: CheckReader;
  readonly age: AgeConfig;
}): Promise<LabelFixResult> {
  const { config: c, age } = o;
  const resourceId = c.resourceId!;
  const mainDoc = c.mainDocumentId!;
  const mainBlocks = (await o.read('getDocumentBlocks', { path: { resourceId, documentId: mainDoc } })) as
    { blocks?: unknown[] } | undefined;
  const main = readMainTable(mainBlocks?.blocks ?? [], c.columns);
  if (!main || main.table.id === null)
    return {
      ok: false,
      code: 'CHRONOLOGY_CHANGED',
      message: 'The Main document has no Main table (with a block id); nothing was proposed.',
      details: {},
    };
  const docs = await readPageDocuments(o.read, resourceId);
  const edits = labelEdits(main, mainRowIdsOf(age), namesOf(docs), resourceId);
  const base = {
    ok: true as const,
    tool: LABEL_FIX_TOOL,
    age,
    ctx: { tableIds: {}, mainTableId: main.table.id, rows: {}, counts: {}, lanes: {}, events: {} },
  };
  if (edits.length === 0)
    return {
      ...base,
      action: 'nothing',
      writes: [],
      target: { writes: [] },
      requestKey: sha({ tool: LABEL_FIX_TOOL, age: age.name, none: true }),
      summary: `${age.name}: the Main links already carry their documents' names`,
      head: { action: 'nothing', age: age.name },
      markdown: { before: '', after: '' },
    };
  const writes: TargetWrite[] = edits.map((e) => ({
    kind: 'main.label',
    age: age.name,
    resourceId,
    documentId: mainDoc,
    rowId: e.rowId,
    cell: e.cell,
    paragraphId: e.paragraphId,
    targetId: e.documentId,
    from: e.from,
    to: e.to,
    cellText: e.cellText,
    after: e.after,
  }));
  const head = `| ${c.columns.age} | ${c.columns.table} | ${c.columns.timeline} |`;
  return {
    ...base,
    action: 'label',
    writes,
    target: { writes },
    requestKey: sha({
      tool: LABEL_FIX_TOOL,
      age: age.name,
      edits: edits.map((e) => [e.rowId, e.cell, e.documentId, e.from, e.to]),
    }),
    summary: `${age.name}: ${edits.length} Main link label${edits.length === 1 ? '' : 's'} set to the document’s name`,
    head: {
      action: 'label',
      age: age.name,
      labels: edits.map((e) => ({
        mainRowId: e.rowId,
        row: e.age,
        cell: e.cell,
        documentId: e.documentId,
        from: e.from,
        to: e.to,
      })),
      note: 'Only the links’ text changes: each mention keeps its target, and the rows’ counts, Age cells and every other cell are not touched.',
    },
    markdown: {
      before: ['## Main', head, ...lines(main, edits, false)].join('\n'),
      after: ['## Main', head, ...lines(main, edits, true)].join('\n'),
    },
  };
}

export { editWords };
