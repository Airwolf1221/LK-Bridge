/**
 * v3 F15.1: "Propose a fix" for `parts_out_of_order`: an age's part documents put in range order directly after its first
 * part, in the page's tab order. One job: one `updateDocument` (the part's `rank`) for each part that is not already in
 * its place; no other document is moved, and no part's content is touched. The contract: a document's place is its
 * `rank` (`DocumentUpdateParams.rank`, `Document.rank`), set between the real neighbours.
 */
import { createHash } from 'node:crypto';
import type { CheckReader } from './check.js';
import { placeAfter, readPageDocuments } from './main-links.js';
import { partMainLabel, partsOf } from './parts.js';
import type { WriteContext } from './plan.js';
import type { AgeConfig, ChronologyConfig } from './settings.js';
import type { ChronologyTarget, TargetWrite } from './store.js';

type Obj = Record<string, unknown>;

export const TAB_FIX_TOOL = 'chronology_tab_fix' as const;

export interface TabFixRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly details: Obj;
}

export interface TabFixPlan {
  readonly ok: true;
  readonly tool: typeof TAB_FIX_TOOL;
  readonly action: 'nothing' | 'order';
  readonly age: AgeConfig;
  readonly writes: readonly TargetWrite[];
  readonly target: ChronologyTarget;
  readonly ctx: WriteContext;
  readonly requestKey: string;
  readonly summary: string;
  readonly head: Obj;
  readonly markdown: { readonly before: string; readonly after: string };
}

export type TabFixResult = TabFixPlan | TabFixRefusal;

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);

/** Plans the tab-order fix of one age. Throws what `read` throws. */
export async function planTabFix(o: {
  readonly config: ChronologyConfig;
  readonly read: CheckReader;
  readonly age: AgeConfig;
}): Promise<TabFixResult> {
  const { config: c, age } = o;
  const resourceId = c.resourceId!;
  const ps = partsOf(age);
  const base = {
    ok: true as const,
    tool: TAB_FIX_TOOL,
    age,
    ctx: { tableIds: {}, mainTableId: '', rows: {}, counts: {}, lanes: {}, events: {} },
  };
  const nothing = (why: string): TabFixPlan => ({
    ...base,
    action: 'nothing',
    writes: [],
    target: { writes: [] },
    requestKey: sha({ tool: TAB_FIX_TOOL, age: age.name, none: true }),
    summary: `${age.name}: ${why}`,
    head: { action: 'nothing', age: age.name },
    markdown: { before: '', after: '' },
  });
  if (ps.length < 2) return nothing('the age has one table; there is no order to put right');
  const docs = await readPageDocuments(o.read, resourceId);
  const placed = placeAfter(
    docs,
    ps[0]!.tableDocumentId,
    ps.slice(1).map((p) => p.tableDocumentId),
  );
  if (!placed.ok)
    return {
      ok: false,
      code: placed.code === 'RANK_UNUSABLE' ? 'RANK_UNUSABLE' : 'CHRONOLOGY_CHANGED',
      message: `${placed.message} Nothing was proposed.`,
      details: {},
    };
  if (placed.moves.length === 0) return nothing('the parts are already in range order after the first part');
  const writes: TargetWrite[] = placed.moves.map((m) => ({
    kind: 'document.rank',
    age: age.name,
    resourceId,
    documentId: m.documentId,
    from: m.from,
    to: m.to,
  }));
  const nameOf = (id: string) => docs.find((d) => d.id === id)?.name ?? id;
  const order = (ids: readonly string[]) => ids.map((id, i) => `${i + 1}. ${nameOf(id)}`).join('\n');
  const around = (ids: readonly string[]) => {
    const first = ids.indexOf(ps[0]!.tableDocumentId);
    const last = Math.max(...ps.map((p) => ids.indexOf(p.tableDocumentId)));
    return ids.slice(Math.max(0, first - 1), last + 2);
  };
  const before = docs.map((d) => d.id);
  return {
    ...base,
    action: 'order',
    writes,
    target: { writes },
    requestKey: sha({
      tool: TAB_FIX_TOOL,
      age: age.name,
      moves: placed.moves.map((m) => [m.documentId, m.from, m.to]),
    }),
    summary: `${age.name}: ${placed.moves.length} part document${placed.moves.length === 1 ? '' : 's'} put in range order after the first part`,
    head: {
      action: 'order',
      age: age.name,
      moves: placed.moves.map((m) => ({
        documentId: m.documentId,
        name: nameOf(m.documentId),
        part: ps.find((p) => p.tableDocumentId === m.documentId)?.range ?? null,
        label: partMainLabel(age.name, ps.find((p) => p.tableDocumentId === m.documentId) ?? { range: null }),
        rank: { from: m.from, to: m.to },
      })),
      note: 'Only the part documents’ places change (their rank); no other document is moved and no content is touched.',
    },
    markdown: {
      before: ['## Tab order', order(around(before))].join('\n'),
      after: ['## Tab order', order(around(placed.order))].join('\n'),
    },
  };
}
