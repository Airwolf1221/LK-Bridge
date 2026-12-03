/**
 * v3 F15.1: the Main table's link labels, and the tab order of an age's part documents.
 *
 * 1. **Link labels.** A Main row's table link and timeline link are mentions of documents of the chronology page. The
 *    owner's style is the DOCUMENT's name for both (`Fourth Arkonan Age - Table (4A 298 to 4A 665)`), never the page's
 *    (`[BSRC] Universal Chronology - Chronology`, which a mention shows when it carries no `text` label: `name` is the
 *    resource's name, read-only). A label is `text`, set on the mention; the mention's target never changes here. The
 *    edits below are the only change a relabel makes: one paragraph's runs, the first mention run's label.
 * 2. **Tab order.** A document's place among its page's documents is its `rank` (`updateDocument`; the contract's
 *    `Document.rank`, a fractional index compared as a plain string, as a resource's rank is). A split puts each new part
 *    directly after the part it came from; the reorder repair puts an age's parts, in range order, directly after its
 *    first part, moving no other document.
 */
import { compareRank } from '../tree/rank.js';
import { documentRankAmong } from '../tree/rank-between.js';
import { partsOf } from './parts.js';
import type { AgeConfig } from './settings.js';
import type { Cell, MainRow, MainTable } from './table.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);

export type LinkCell = 'table' | 'timeline';

/** What the helpers read a page's documents with (the check's reader). */
export type DocumentReader = (op: string, params: { path?: Record<string, string> }) => Promise<unknown>;

/** A document of the chronology page, in the page's tab order. */
export interface PageDocument {
  readonly id: string;
  readonly name: string;
  readonly rank: string | null;
  readonly type: string | null;
}

/** The page's documents as `getResource` gives them, in tab order (rank in code units, then id). */
export async function readPageDocuments(
  read: DocumentReader,
  resourceId: string,
): Promise<readonly PageDocument[]> {
  const res = (await read('getResource', { path: { resourceId } })) as { documents?: unknown } | undefined;
  const docs = Array.isArray(res?.documents) ? (res.documents as unknown[]).filter(isObj) : [];
  return docs
    .filter((d) => typeof d.id === 'string' && typeof d.name === 'string')
    .map((d) => ({
      id: d.id as string,
      name: d.name as string,
      rank: typeof d.rank === 'string' ? d.rank : null,
      type: typeof d.type === 'string' ? d.type : null,
    }))
    .sort(compareRank);
}

/** The document names of a page by id. */
export const namesOf = (docs: readonly PageDocument[]): ReadonlyMap<string, string> =>
  new Map(docs.map((d) => [d.id, d.name]));

// ============================================================================================ link labels

/** A mention's label as a reader sees it: `text`, else the resource's name. */
export const mentionLabel = (m: Obj): string =>
  typeof m.text === 'string' ? m.text : typeof m.name === 'string' ? m.name : '';

/** One link cell of a Main row whose label is not its document's name, and the runs that would make it so. */
export interface LabelEdit {
  readonly cell: LinkCell;
  /** The Main row (its block id), and its Age cell as read. */
  readonly rowId: string;
  readonly age: string;
  /** The link cell's one paragraph. */
  readonly paragraphId: string;
  /** The mentioned document, and its name now (the new label). */
  readonly documentId: string;
  readonly to: string;
  /** The label now. */
  readonly from: string;
  /** The cell's text as read (the in-lock check compares it), and the paragraph's runs as they must become. */
  readonly cellText: string;
  readonly after: readonly Obj[];
}

/**
 * The edit a link cell needs, or null: the cell is one paragraph, its first mention names a document of this page whose
 * name is known, and its label is not that name. Everything but that mention's label is kept; the mention keeps its
 * target (`name` is read-only, so it is not sent back).
 */
export function labelEditOf(
  row: Pick<MainRow, 'id' | 'age'>,
  cell: Cell | undefined,
  which: LinkCell,
  names: ReadonlyMap<string, string>,
  resourceId: string,
): LabelEdit | null {
  if (!row.id || !cell || cell.complex || !cell.paragraphId) return null;
  const at = cell.runs.findIndex((r) => isObj(r.mention));
  if (at < 0) return null;
  const mention = cell.runs[at]!.mention as Obj;
  const documentId = typeof mention.documentId === 'string' ? mention.documentId : null;
  if (!documentId || mention.resourceId !== resourceId) return null;
  const to = names.get(documentId);
  if (to === undefined || to === '') return null;
  const from = mentionLabel(mention);
  if (from === to) return null;
  const after = cell.runs.map((r, i) =>
    i === at ? { ...r, mention: { resourceId, documentId, text: to } } : r,
  );
  return {
    cell: which,
    rowId: row.id,
    age: row.age,
    paragraphId: cell.paragraphId,
    documentId,
    to,
    from,
    cellText: cell.text,
    after,
  };
}

/** The edits of the given Main rows (`null`: every row), the table link first. */
export function labelEdits(
  main: Pick<MainTable, 'rows' | 'columns'>,
  rowIds: ReadonlySet<string> | null,
  names: ReadonlyMap<string, string>,
  resourceId: string,
): LabelEdit[] {
  const out: LabelEdit[] = [];
  for (const r of main.rows) {
    if (rowIds && (!r.id || !rowIds.has(r.id))) continue;
    for (const [which, col] of [
      ['table', main.columns.table],
      ['timeline', main.columns.timeline],
    ] as const) {
      const e = labelEditOf(r, r.row.cells[col], which, names, resourceId);
      if (e) out.push(e);
    }
  }
  return out;
}

/** The Main rows of an age (every part's). */
export const mainRowIdsOf = (age: AgeConfig): ReadonlySet<string> =>
  new Set(partsOf(age).map((p) => p.mainRowId));

/** The words of one edit, for a finding or a proposal: `table link “[BSRC] …” → “Fourth Arkonan Age - Table (…)”`. */
export const editWords = (e: LabelEdit): string => `${e.cell} link of ${e.age}: “${e.from}” → “${e.to}”`;

// ============================================================================================ tab order

/** A document's new place: its new rank (never an id given to `after`/`before`: documents are placed by rank). */
export interface RankMove {
  readonly documentId: string;
  /** Its rank now, and the rank it takes. */
  readonly from: string | null;
  readonly to: string;
  /** The documents it lies between now (null: an end), for the proposal's words. */
  readonly after: string | null;
  readonly before: string | null;
}

export type PlacementResult =
  | { readonly ok: true; readonly moves: readonly RankMove[]; readonly order: readonly string[] }
  | { readonly ok: false; readonly code: 'RANK_UNUSABLE' | 'DOCUMENT_NOT_FOUND'; readonly message: string };

/**
 * Puts `ids` (in order) directly after `anchor`, moving only the documents of `ids` that are not already there:
 * each one's rank is worked out between the real neighbours (`documentRankAmong`, any string ranks in code-unit order: ranks shared by documents are passed over, as
 * LegendKeeper places a resource). `docs` are the page's documents in tab order. A document already in place (right after
 * the one before it) is left alone; one out of place takes a rank between that one and its next neighbour, so no
 * document outside `ids` is ever moved. Fails (nothing moves) when a rank cannot be placed beside.
 */
export function placeAfter(
  docs: readonly PageDocument[],
  anchor: string,
  ids: readonly string[],
): PlacementResult {
  const byId = new Map(docs.map((d) => [d.id, d]));
  for (const id of [anchor, ...ids])
    if (!byId.has(id))
      return {
        ok: false,
        code: 'DOCUMENT_NOT_FOUND',
        message: `The document ${id} is not one of the chronology page’s documents.`,
      };
  // The working order: every document, ranks as they are now (a moved one takes its new rank).
  let order: { id: string; rank: string | null }[] = docs
    .map((d) => ({ id: d.id, rank: d.rank }))
    .sort(compareRank);
  const moves: RankMove[] = [];
  let prev = anchor;
  for (const id of ids) {
    const at = order.findIndex((d) => d.id === prev);
    if (order[at + 1]?.id === id) {
      prev = id;
      continue;
    }
    const others = order.filter((d) => d.id !== id);
    const r = documentRankAmong(others, { at: 'after', siblingId: prev });
    if (!r.ok)
      return {
        ok: false,
        code: 'RANK_UNUSABLE',
        message: `A rank directly after the document ${prev} could not be worked out: no rank fits between its neighbours. Nothing was moved; place the documents by hand in LegendKeeper.`,
      };
    moves.push({
      documentId: id,
      from: byId.get(id)!.rank,
      to: r.rank,
      after: r.after,
      before: r.before,
    });
    order = [...others, { id, rank: r.rank }].sort(compareRank);
    prev = id;
  }
  return { ok: true, moves, order: order.map((d) => d.id) };
}

/** Whether an age's parts already stand in range order directly after the first part (nothing to move). */
export function partsInPlace(docs: readonly PageDocument[], age: AgeConfig): boolean {
  const ps = partsOf(age);
  if (ps.length < 2) return true;
  const ids = docs.map((d) => d.id);
  const first = ids.indexOf(ps[0]!.tableDocumentId);
  if (first < 0) return true; // a part not on the page is another finding's
  return ps.slice(1).every((p, i) => ids[first + 1 + i] === p.tableDocumentId);
}
