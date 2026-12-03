/**
 * v3 F15 (ADR 0090): the split job (see src/chronology/split.ts for the plan and the order of its phases): its journal
 * (`chronology_splits`, one row per split, its phase advanced only once the phase is done and verified) and the runner,
 * which works out each phase from what LegendKeeper holds now, so running it again after any stop finishes the split
 * without losing a row or leaving one twice.
 */
import type { Db } from '../db/open.js';
import type { Calendar } from '../calendar/index.js';
import { mintClientId } from '../jobs/ids.js';
import type { StepSpec } from '../jobs/types.js';
import { matchRowsAndEvents, readEvents, tableUri, uriPointsAt } from './check.js';
import { labelEdits, placeAfter, readPageDocuments } from './main-links.js';
import { partsOf, partTableName, partView } from './parts.js';
import type { AgeConfig, AgePart, ChronologyConfig } from './settings.js';
import { partBlocks, partSentence, rowWriteShape, sameRow, SplitError, type SplitPlan } from './split.js';
import { currentTableOnly, type ChronologyLink, type TableOnlyMark } from './store.js';
import { formatCount, readAgeTable, readMainTable, type AgeTable } from './table.js';

type Obj = Record<string, unknown>;

export const SPLIT_PHASES = [
  'create',
  'fill',
  'verify',
  'links',
  'main',
  'settings',
  'remove',
  'rename',
  'done',
] as const;
export type SplitPhase = (typeof SPLIT_PHASES)[number];
export type SplitState = 'running' | 'stopped' | 'complete' | 'cancelled';

/** What a split was approved as: its source, its cuts and every part, with the ids it writes (stable on resume). */
export interface SplitJournalPlan {
  readonly age: string;
  readonly sourceDocumentId: string;
  readonly planKey: string;
  readonly cuts: readonly number[];
  readonly parts: readonly {
    readonly index: number;
    readonly fromKcy: number | null;
    readonly toKcy: number | null;
    readonly range: string;
    readonly name: string;
    readonly label: string;
    readonly rowIds: readonly string[];
    /** Part 0: the source's Main row; a new part: the Main row the split adds (minted at approval). */
    readonly mainRowId: string;
    readonly ids: {
      readonly heading: string;
      readonly sentence: string;
      readonly table: string;
      readonly header: string;
    };
  }[];
}

export interface SplitRecord {
  readonly id: number;
  readonly projectId: string;
  readonly age: string;
  readonly sourceDocumentId: string;
  readonly plan: SplitJournalPlan;
  readonly phase: SplitPhase;
  readonly state: SplitState;
  /** The new parts' documents (by part index) and what each phase recorded. */
  readonly progress: { readonly documents?: Record<string, string>; readonly [k: string]: unknown };
  readonly error: string | null;
  readonly jobs: readonly string[];
  readonly actor: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly completedAt: number | null;
}

interface Row {
  id: number;
  project_id: string;
  age: string;
  source_document_id: string;
  plan: string;
  phase: string;
  state: string;
  progress: string;
  error: string | null;
  jobs: string;
  actor: string;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
}

const toRecord = (r: Row): SplitRecord => ({
  id: r.id,
  projectId: r.project_id,
  age: r.age,
  sourceDocumentId: r.source_document_id,
  plan: JSON.parse(r.plan) as SplitJournalPlan,
  phase: r.phase as SplitPhase,
  state: r.state as SplitState,
  progress: JSON.parse(r.progress) as SplitRecord['progress'],
  error: r.error,
  jobs: JSON.parse(r.jobs) as string[],
  actor: r.actor,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  completedAt: r.completed_at,
});

/** The journal of splits. */
export class SplitStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => number,
  ) {}

  begin(projectId: string, actor: string, plan: SplitJournalPlan): SplitRecord {
    const t = this.now();
    const r = this.db
      .prepare(
        `INSERT INTO chronology_splits (project_id, age, source_document_id, plan, phase, state, actor, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'create', 'running', ?, ?, ?)`,
      )
      .run(projectId, plan.age, plan.sourceDocumentId, JSON.stringify(plan), actor, t, t);
    return this.get(projectId, Number(r.lastInsertRowid))!;
  }

  get(projectId: string, id: number): SplitRecord | null {
    const r = this.db
      .prepare('SELECT * FROM chronology_splits WHERE project_id = ? AND id = ?')
      .get(projectId, id) as Row | undefined;
    return r ? toRecord(r) : null;
  }

  list(projectId: string, limit = 20): SplitRecord[] {
    return (
      this.db
        .prepare('SELECT * FROM chronology_splits WHERE project_id = ? ORDER BY id DESC LIMIT ?')
        .all(projectId, limit) as Row[]
    ).map(toRecord);
  }

  /** At start: a split a stop left `running` is `stopped` (this process alone serves the database; ADR 0023). */
  closeStale(): number {
    return this.db
      .prepare(
        "UPDATE chronology_splits SET state = 'stopped', error = COALESCE(error, 'The bridge stopped while this split was running.'), updated_at = ? WHERE state = 'running'",
      )
      .run(this.now()).changes;
  }

  /** The splits not finished (running or stopped). */
  open(projectId: string): SplitRecord[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM chronology_splits WHERE project_id = ? AND state IN ('running', 'stopped') ORDER BY id",
        )
        .all(projectId) as Row[]
    ).map(toRecord);
  }

  /** The ages whose split is running or stopped (their automation and row tools wait). */
  ages(projectId: string): ReadonlySet<string> {
    return new Set(this.open(projectId).map((r) => r.age));
  }

  update(
    projectId: string,
    id: number,
    o: {
      readonly phase?: SplitPhase;
      readonly state?: SplitState;
      readonly error?: string | null;
      readonly progress?: SplitRecord['progress'];
      readonly job?: string;
    },
  ): SplitRecord {
    const cur = this.get(projectId, id);
    if (!cur) throw new SplitError('NOT_FOUND', `No split ${id}.`);
    const t = this.now();
    this.db
      .prepare(
        `UPDATE chronology_splits SET phase = ?, state = ?, error = ?, progress = ?, jobs = ?, updated_at = ?,
           completed_at = ? WHERE project_id = ? AND id = ?`,
      )
      .run(
        o.phase ?? cur.phase,
        o.state ?? cur.state,
        o.error === undefined ? cur.error : o.error,
        JSON.stringify(o.progress ?? cur.progress),
        JSON.stringify(o.job ? [...cur.jobs, o.job] : cur.jobs),
        t,
        o.state === 'complete' || o.state === 'cancelled' ? t : cur.completedAt,
        projectId,
        id,
      );
    return this.get(projectId, id)!;
  }
}

// ============================================================================================ the runner

/** The outcome of one write job: its step results, or why it did not succeed. */
export type WriteOutcome =
  | { readonly ok: true; readonly jobId: string; readonly results: readonly unknown[] }
  | { readonly ok: false; readonly jobId: string | null; readonly message: string };

export interface SplitRunDeps {
  readonly projectId: string;
  readonly actor: string;
  /** A live read (404: undefined). */
  readonly read: (op: string, params: { path?: Record<string, string>; query?: Obj }) => Promise<unknown>;
  /** One job of the given steps, run to its end. */
  readonly write: (o: {
    readonly steps: readonly StepSpec[];
    readonly title: string;
    readonly holdDocuments: readonly string[];
  }) => Promise<WriteOutcome>;
  readonly calendar: Calendar;
  readonly config: () => ChronologyConfig;
  /** Stores the confirmed settings with the age's new parts (audited by the caller). */
  readonly saveAge: (age: AgeConfig) => void;
  readonly links: () => readonly ChronologyLink[];
  readonly tableOnly: () => readonly TableOnlyMark[];
  readonly moveRecords: (from: string, to: string, rowIds: ReadonlySet<string>) => void;
  readonly store: SplitStore;
  /** Rows deleted (or events written) per job. */
  readonly batch?: number;
  /** Called after each phase (tests stop a split there). */
  readonly afterPhase?: (phase: SplitPhase) => void;
}

const EVENT_BATCH = 50;

/** The age and the source part a split is of, as the settings hold them now. */
function sourceOf(c: ChronologyConfig, rec: SplitRecord): { age: AgeConfig; part: AgePart; index: number } {
  const age = c.ages.find((a) => a.name === rec.age);
  if (!age)
    throw new SplitError('CHRONOLOGY_CHANGED', `The age ${rec.age} is no longer in the chronology settings.`);
  const ps = partsOf(age);
  // Once the settings phase ran, the source is the first of the split's parts (its own document).
  const index = ps.findIndex((p) => p.tableDocumentId === rec.sourceDocumentId);
  if (index < 0)
    throw new SplitError(
      'CHRONOLOGY_CHANGED',
      `${rec.sourceDocumentId} is no longer one of the ${rec.age} tables.`,
    );
  return { age, part: ps[index]!, index };
}

async function readBlocks(
  d: SplitRunDeps,
  documentId: string,
): Promise<{ blocks: unknown[]; version: string | null } | null> {
  const c = d.config();
  const r = (await d.read('getDocumentBlocks', { path: { resourceId: c.resourceId!, documentId } })) as
    { blocks?: unknown; version?: unknown } | undefined;
  if (!r || !Array.isArray(r.blocks)) return null;
  return { blocks: r.blocks as unknown[], version: typeof r.version === 'string' ? r.version : null };
}

function tableOf(d: SplitRunDeps, blocks: readonly unknown[]): AgeTable | null {
  const c = d.config();
  return readAgeTable(blocks, d.calendar.parser, c.style.date, c.columns);
}

/** Runs (or resumes) a split to its end, or stops it with the reason. Never throws for a stop: the record says why. */
export async function runSplit(d: SplitRunDeps, id: number): Promise<SplitRecord> {
  let rec = d.store.get(d.projectId, id);
  if (!rec) throw new SplitError('NOT_FOUND', `No split ${id}.`);
  if (rec.state === 'complete' || rec.state === 'cancelled') return rec;
  rec = d.store.update(d.projectId, id, { state: 'running', error: null });
  try {
    for (let i = SPLIT_PHASES.indexOf(rec.phase); i < SPLIT_PHASES.length - 1; i++) {
      const phase = SPLIT_PHASES[i]!;
      rec = await PHASES[phase as Exclude<SplitPhase, 'done'>](d, rec);
      rec = d.store.update(d.projectId, id, { phase: SPLIT_PHASES[i + 1]! });
      d.afterPhase?.(phase);
    }
    return d.store.update(d.projectId, id, { state: 'complete', phase: 'done' });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return d.store.update(d.projectId, id, { state: 'stopped', error: message.slice(0, 2000) });
  }
}

const must = (o: WriteOutcome, what: string): { jobId: string; results: readonly unknown[] } => {
  if (!o.ok)
    throw new SplitError('SPLIT_STOPPED', `${what} did not finish: ${o.message}`, { jobId: o.jobId });
  return o;
};

/** The new parts' documents recorded so far, by part index. */
const docsOf = (rec: SplitRecord): Record<string, string> => ({ ...(rec.progress.documents ?? {}) });

const PHASES: Record<
  Exclude<SplitPhase, 'done'>,
  (d: SplitRunDeps, rec: SplitRecord) => Promise<SplitRecord>
> = {
  // 1. Each new part's document: found by its name (a create whose answer was lost), else created.
  async create(d, rec) {
    const c = d.config();
    const documents = docsOf(rec);
    const listed = (await d.read('listDocuments', { path: { resourceId: c.resourceId! } })) as
      { data?: Obj[] } | undefined;
    const live = (listed?.data ?? []).filter((x) => typeof x.id === 'string' && x.deletedAt == null);
    for (const p of rec.plan.parts.slice(1)) {
      if (documents[p.index] && live.some((x) => x.id === documents[p.index])) continue;
      const same = live.filter((x) => typeof x.name === 'string' && x.name.trim() === p.name);
      if (same.length > 1)
        throw new SplitError(
          'SPLIT_STOPPED',
          `The page has ${same.length} documents named “${p.name}”: delete the extra ones, then resume.`,
        );
      if (same.length === 1) {
        documents[p.index] = String(same[0]!.id);
      } else {
        const o = must(
          await d.write({
            steps: [
              {
                op: 'createDocument',
                params: { path: { resourceId: c.resourceId! }, body: { name: p.name, type: 'page' } },
              },
            ],
            title: `Split ${rec.age}: make “${p.name}”`,
            holdDocuments: [],
          }),
          `Making “${p.name}”`,
        );
        const made = o.results[0] as { id?: unknown } | null;
        if (!made || typeof made.id !== 'string')
          throw new SplitError('SPLIT_STOPPED', `Making “${p.name}” gave no document id.`);
        documents[p.index] = made.id;
        rec = d.store.update(d.projectId, rec.id, { job: o.jobId });
      }
      rec = d.store.update(d.projectId, rec.id, { progress: { ...rec.progress, documents } });
    }
    // v3 F15.1: each new part directly after the part it came from, in range order (the tab order is the documents'
    // rank). Worked out afresh each time (a resumed split moves only what is not yet in place), and never a reason to
    // stop the split: ranks that cannot be placed beside are recorded, and the check's reorder repair puts the parts right.
    const docs = await readPageDocuments(d.read, c.resourceId!);
    const placed = placeAfter(
      docs,
      rec.sourceDocumentId,
      rec.plan.parts.slice(1).map((p) => documents[p.index]!),
    );
    if (!placed.ok) {
      rec = d.store.update(d.projectId, rec.id, {
        progress: { ...rec.progress, placement: placed.message },
      });
    } else if (placed.moves.length > 0) {
      const o = must(
        await d.write({
          steps: placed.moves.map((m) => ({
            op: 'updateDocument',
            params: {
              path: { resourceId: c.resourceId!, documentId: m.documentId },
              body: { rank: m.to },
            },
          })),
          title: `Split ${rec.age}: put the new part${placed.moves.length === 1 ? '' : 's'} after “${rec.plan.parts[0]!.name}”`,
          holdDocuments: [],
        }),
        'Placing the new parts after their source',
      );
      rec = d.store.update(d.projectId, rec.id, { job: o.jobId });
    }
    return rec;
  },

  // 2. Each new part written once, whole (skipped when it already holds exactly its rows).
  async fill(d, rec) {
    const c = d.config();
    const documents = docsOf(rec);
    const src = await readBlocks(d, rec.sourceDocumentId);
    if (!src) throw new SplitError('SPLIT_STOPPED', 'The table being split could not be read.');
    const table = tableOf(d, src.blocks);
    if (!table) throw new SplitError('SPLIT_STOPPED', 'The table being split has no chronology table now.');
    const byId = new Map(table.rows.map((r) => [r.id, r]));
    const { age } = sourceOf(c, rec);
    const firstDoc = partsOf(age)[0]!.tableDocumentId;
    const firstName =
      firstDoc === rec.sourceDocumentId
        ? rec.plan.parts[0]!.name
        : partTableName(c, age.name, partsOf(age)[0]!);
    for (const p of rec.plan.parts.slice(1)) {
      const doc = documents[p.index];
      if (!doc) throw new SplitError('SPLIT_STOPPED', `The document of “${p.name}” is not recorded.`);
      const now = await readBlocks(d, doc);
      if (!now) throw new SplitError('SPLIT_STOPPED', `“${p.name}” could not be read.`);
      const there = tableOf(d, now.blocks);
      // A row the source no longer has (deleted meanwhile) is left out; a row already copied keeps the copy there.
      const rows = p.rowIds.flatMap((rid) => {
        const s = byId.get(rid);
        if (s) return [s.row.block];
        const copied = there?.rows.find((r) => r.id === rid);
        return copied ? [copied.row.block] : [];
      });
      const exact =
        there !== null &&
        there.rows.length === rows.length &&
        there.rows.every((r, i) => r.id === (rows[i] as Obj).id && sameRow(r.row.block, rows[i]));
      if (exact) continue;
      const blocks = partBlocks({
        sourceBlocks: src.blocks,
        table,
        rows: rows,
        ageName: age.name,
        range: p.range,
        resourceId: c.resourceId!,
        firstDocumentId: firstDoc,
        firstName,
        ids: p.ids,
      });
      const o = must(
        await d.write({
          steps: [
            {
              op: 'replaceDocumentBlocks',
              params: {
                path: { resourceId: c.resourceId!, documentId: doc },
                body: { blocks },
                ...(now.version ? { ifMatch: now.version } : {}),
              },
            },
          ],
          title: `Split ${rec.age}: write “${p.name}” (${rows.length} rows)`,
          holdDocuments: [doc],
        }),
        `Writing “${p.name}”`,
      );
      rec = d.store.update(d.projectId, rec.id, { job: o.jobId });
    }
    return rec;
  },

  // 3. Every new part read back: each of its rows exactly once, exactly as in the source (or as copied).
  async verify(d, rec) {
    const documents = docsOf(rec);
    const src = await readBlocks(d, rec.sourceDocumentId);
    const srcRows = new Map((src ? (tableOf(d, src.blocks)?.rows ?? []) : []).map((r) => [r.id, r]));
    for (const p of rec.plan.parts.slice(1)) {
      const now = await readBlocks(d, documents[p.index]!);
      const t = now ? tableOf(d, now.blocks) : null;
      if (!t)
        throw new SplitError('SPLIT_STOPPED', `“${p.name}” has no chronology table after it was written.`);
      const ids = t.rows.map((r) => r.id);
      if (new Set(ids).size !== ids.length)
        throw new SplitError(
          'SPLIT_STOPPED',
          `“${p.name}” holds a row twice; nothing was removed from the source.`,
        );
      // A row changed in the source since it was copied is copied again by the remove phase, before it is deleted.
      for (const rid of p.rowIds) {
        const s = srcRows.get(rid);
        if (s && !t.rows.some((r) => r.id === rid))
          throw new SplitError(
            'SPLIT_STOPPED',
            `“${p.name}” is missing the row “${s.dateText}” after it was written.`,
          );
      }
    }
    return rec;
  },

  // 4. The moved rows' events pointed at their new part; the bridge's links and table-only marks moved with them.
  async links(d, rec) {
    const c = d.config();
    const documents = docsOf(rec);
    const { age } = sourceOf(c, rec);
    const src = await readBlocks(d, rec.sourceDocumentId);
    const srcTable = src ? tableOf(d, src.blocks) : null;
    if (!srcTable) throw new SplitError('SPLIT_STOPPED', 'The table being split could not be read.');
    const partOfRow = new Map<string, string>();
    for (const p of rec.plan.parts.slice(1))
      for (const rid of p.rowIds) partOfRow.set(rid, documents[p.index]!);
    const docs = new Set([rec.sourceDocumentId, ...Object.values(documents)]);
    // A link by row id, whichever of the two documents it is recorded under now.
    const links = d
      .links()
      .filter((l) => docs.has(l.tableDocumentId))
      .map((l) => ({ ...l, tableDocumentId: rec.sourceDocumentId }));
    const events = (await readEvents(d.read, c.resourceId!, age.timelineDocumentId)).filter(
      (e) => e.laneId === age.laneId,
    );
    const view = partView(
      age,
      partsOf(age).find((p) => p.tableDocumentId === rec.sourceDocumentId) ?? partsOf(age)[0]!,
    );
    const marks = currentTableOnly(
      srcTable.rows,
      d.tableOnly().filter((m) => docs.has(m.tableDocumentId)),
    );
    const rows = srcTable.rows.map((r) => ({ ...r, documentId: rec.sourceDocumentId }));
    const pairing = matchRowsAndEvents(
      rows,
      events,
      links,
      { ...view, parts: [{ ...partsOf(view)[0]!, tableDocumentId: rec.sourceDocumentId }] },
      {
        tableOnly: marks.current,
        kcyOf: (m) => d.calendar.engine.kcyOf(m),
      },
    );
    const todo: { eventId: string; to: string }[] = [];
    for (const p of [...pairing.pairs, ...pairing.mismatches]) {
      const to = p.row.id ? partOfRow.get(p.row.id) : undefined;
      if (to && !uriPointsAt(p.event.uri, c.resourceId!, to)) todo.push({ eventId: p.event.id, to });
    }
    const size = d.batch ?? EVENT_BATCH;
    for (let i = 0; i < todo.length; i += size) {
      const chunk = todo.slice(i, i + size);
      const o = must(
        await d.write({
          steps: chunk.map((t) => ({
            op: 'updateEvent',
            params: {
              path: { resourceId: c.resourceId!, documentId: age.timelineDocumentId, eventId: t.eventId },
              body: { uri: tableUri(c.resourceId!, t.to) },
            },
          })),
          title: `Split ${rec.age}: point ${chunk.length} event${chunk.length === 1 ? '' : 's'} at their new part`,
          holdDocuments: [age.timelineDocumentId],
        }),
        'Pointing the events at their new parts',
      );
      rec = d.store.update(d.projectId, rec.id, { job: o.jobId });
    }
    for (const p of rec.plan.parts.slice(1))
      d.moveRecords(rec.sourceDocumentId, documents[p.index]!, new Set(p.rowIds));
    return rec;
  },

  // 5. A Main row per new part, after the source's; the source's Main row given its range and its count.
  async main(d, rec) {
    const c = d.config();
    const documents = docsOf(rec);
    const read = await readBlocks(d, c.mainDocumentId!);
    const main = read ? readMainTable(read.blocks, c.columns) : null;
    if (!read || !main || main.table.id === null)
      throw new SplitError('SPLIT_STOPPED', 'The Main document has no Main table now.');
    const p0 = rec.plan.parts[0]!;
    const srcRow = main.rows.find((r) => r.id === p0.mainRowId);
    if (!srcRow)
      throw new SplitError('SPLIT_STOPPED', `The Main table has no row ${p0.mainRowId} for ${rec.age} now.`);
    // v3 F15.1: every Main row the split writes labels its links with their documents' names (a new part's table, the
    // age's timeline); the source's own links too (its table is renamed to its range by the last phase).
    const { age: ageNow } = sourceOf(c, rec);
    const timeline = (await d.read('getDocument', {
      path: { resourceId: c.resourceId!, documentId: ageNow.timelineDocumentId },
    })) as { name?: unknown } | undefined;
    const timelineName = typeof timeline?.name === 'string' && timeline.name !== '' ? timeline.name : null;
    const names = new Map<string, string>([[rec.sourceDocumentId, p0.name]]);
    for (const p of rec.plan.parts.slice(1)) if (documents[p.index]) names.set(documents[p.index]!, p.name);
    if (timelineName) names.set(ageNow.timelineDocumentId, timelineName);
    const steps: StepSpec[] = [];
    let anchor = p0.mainRowId;
    const chainFrom = () =>
      steps.length === 0 ? { ...(read.version ? { ifMatch: read.version } : {}) } : {};
    // v3 F15.2: only the first write carries a version (the one just read). Each later write to the Main document reads
    // its version itself, inside the lock the job holds on it: the version a block write answers is not trusted to be
    // the document's new one (the same refusal the label fix met live: VERSION_CONFLICT on the second `updateBlock`).
    const chain = (): Record<string, never> => ({});
    for (const p of rec.plan.parts.slice(1)) {
      if (main.rows.some((r) => r.id === p.mainRowId)) {
        anchor = p.mainRowId;
        continue;
      }
      const block = mainRowFor({
        template: srcRow.row.block,
        columns: main.columns,
        id: p.mainRowId,
        label: p.label,
        count: formatCount(p.rowIds.length, main),
        resourceId: c.resourceId!,
        tableDocumentId: documents[p.index]!,
        tableName: p.name,
        ...(timelineName ? { timelineName } : {}),
      });
      steps.push({
        op: 'insertBlock',
        ...chain(),
        params: {
          path: { resourceId: c.resourceId!, documentId: c.mainDocumentId! },
          body: { block, after: anchor },
          ...chainFrom(),
        },
      });
      anchor = p.mainRowId;
    }
    // The source's own row: its links' labels, its range (Age cell) and the rows it keeps (count cell).
    for (const e of labelEdits(main, new Set([p0.mainRowId]), names, c.resourceId!))
      steps.push({
        op: 'updateBlock',
        ...chain(),
        params: {
          path: { resourceId: c.resourceId!, documentId: c.mainDocumentId!, blockId: e.paragraphId },
          body: { content: e.after },
          ...chainFrom(),
        },
      });
    // The source's own row: its range (Age cell) and the rows it keeps (count cell).
    const ageCell = srcRow.row.cells[main.columns.age];
    const countPara = srcRow.countCell?.paragraphId;
    const keep = formatCount(p0.rowIds.length, main);
    if (ageCell?.paragraphId && ageCell.text.trim() !== p0.label)
      steps.push({
        op: 'updateBlock',
        ...chain(),
        params: {
          path: { resourceId: c.resourceId!, documentId: c.mainDocumentId!, blockId: ageCell.paragraphId },
          body: { content: [{ text: p0.label }] },
          ...chainFrom(),
        },
      });
    if (countPara && srcRow.countText.trim() !== keep)
      steps.push({
        op: 'updateBlock',
        ...chain(),
        params: {
          path: { resourceId: c.resourceId!, documentId: c.mainDocumentId!, blockId: countPara },
          body: { content: [{ text: keep }] },
          ...chainFrom(),
        },
      });
    if (steps.length > 0) {
      const o = must(
        await d.write({
          steps,
          title: `Split ${rec.age}: the Main rows of its parts`,
          holdDocuments: [c.mainDocumentId!],
        }),
        'Writing the Main rows',
      );
      rec = d.store.update(d.projectId, rec.id, { job: o.jobId });
    }
    return rec;
  },

  // 6. The confirmed settings: the source part replaced by the split's parts.
  settings(d, rec) {
    const c = d.config();
    const documents = docsOf(rec);
    const { age, index } = sourceOf(c, rec);
    const ps = partsOf(age);
    if (rec.plan.parts.slice(1).every((p) => ps.some((x) => x.tableDocumentId === documents[p.index])))
      return Promise.resolve(rec); // already stored
    const made: AgePart[] = rec.plan.parts.map((p, i) => ({
      tableDocumentId: i === 0 ? rec.sourceDocumentId : documents[p.index]!,
      mainRowId: p.mainRowId,
      fromKcy: index === 0 && i === 0 ? null : p.fromKcy,
      toKcy: p.toKcy,
      range: p.range,
    }));
    const parts = [...ps.slice(0, index), ...made, ...ps.slice(index + 1)];
    d.saveAge({ ...age, tableDocumentId: parts[0]!.tableDocumentId, mainRowId: parts[0]!.mainRowId, parts });
    return Promise.resolve(rec);
  },

  // 7. Only now the moved rows deleted from the source: each compared with its copy first (copied again if changed).
  async remove(d, rec) {
    const c = d.config();
    const documents = docsOf(rec);
    const size = d.batch ?? EVENT_BATCH;
    for (;;) {
      const src = await readBlocks(d, rec.sourceDocumentId);
      const t = src ? tableOf(d, src.blocks) : null;
      if (!src || !t) throw new SplitError('SPLIT_STOPPED', 'The table being split could not be read.');
      const left: { rowId: string; doc: string; block: Obj }[] = [];
      for (const p of rec.plan.parts.slice(1))
        for (const rid of p.rowIds) {
          const r = t.rows.find((x) => x.id === rid);
          if (r) left.push({ rowId: rid, doc: documents[p.index]!, block: r.row.block });
        }
      if (left.length === 0) return rec;
      // The copies, as they are now: a row changed in the source since it was copied is written again in its part.
      const chunk = left.slice(0, size);
      let copiedAgain = false;
      for (const doc of new Set(chunk.map((x) => x.doc))) {
        const now = await readBlocks(d, doc);
        const there = now ? tableOf(d, now.blocks) : null;
        if (!now || !there)
          throw new SplitError(
            'SPLIT_STOPPED',
            `A new part (${doc}) could not be read; nothing was removed.`,
          );
        const fix: StepSpec[] = [];
        for (const x of chunk.filter((y) => y.doc === doc)) {
          const copy = there.rows.find((r) => r.id === x.rowId);
          if (!copy)
            throw new SplitError(
              'SPLIT_STOPPED',
              `The row ${x.rowId} is not in its new part (${doc}); it was not removed from the source. Resume after checking the part.`,
            );
          if (sameRow(copy.row.block, x.block)) continue;
          fix.push({
            op: 'replaceBlock',
            ...(fix.length === 0 ? {} : { ifMatchFrom: { step: fix.length } }),
            params: {
              path: { resourceId: c.resourceId!, documentId: doc, blockId: x.rowId },
              body: rowWriteShape(x.block),
              ...(fix.length === 0 && now.version ? { ifMatch: now.version } : {}),
            },
          });
        }
        if (fix.length > 0) {
          const o = must(
            await d.write({
              steps: fix,
              title: `Split ${rec.age}: copy ${fix.length} changed row${fix.length === 1 ? '' : 's'} again`,
              holdDocuments: [doc],
            }),
            'Copying changed rows again',
          );
          rec = d.store.update(d.projectId, rec.id, { job: o.jobId });
          copiedAgain = true;
        }
      }
      // Both documents read afresh before anything is deleted.
      if (copiedAgain) continue;
      const steps: StepSpec[] = chunk.map((x, i) => ({
        op: 'deleteBlock',
        ...(i === 0 ? {} : { ifMatchFrom: { step: i } }),
        params: {
          path: { resourceId: c.resourceId!, documentId: rec.sourceDocumentId, blockId: x.rowId },
          ...(i === 0 && src.version ? { ifMatch: src.version } : {}),
        },
      }));
      const o = must(
        await d.write({
          steps,
          title: `Split ${rec.age}: remove ${steps.length} moved row${steps.length === 1 ? '' : 's'} from the source`,
          holdDocuments: [rec.sourceDocumentId],
        }),
        'Removing the moved rows from the source',
      );
      rec = d.store.update(d.projectId, rec.id, { job: o.jobId });
    }
  },

  // 8. The source named with its range (a later part re-split: its sentence's range too).
  async rename(d, rec) {
    const c = d.config();
    const p0 = rec.plan.parts[0]!;
    const listed = (await d.read('getDocument', {
      path: { resourceId: c.resourceId!, documentId: rec.sourceDocumentId },
    })) as { name?: unknown } | undefined;
    const name = typeof listed?.name === 'string' ? listed.name.trim() : '';
    const steps: StepSpec[] = [];
    if (name !== p0.name)
      steps.push({
        op: 'updateDocument',
        params: {
          path: { resourceId: c.resourceId!, documentId: rec.sourceDocumentId },
          body: { name: p0.name },
        },
      });
    // A later part split again: the range its sentence names (the paragraph mentioning the first part).
    const { age } = sourceOf(c, rec);
    const first = partsOf(age)[0]!;
    if (first.tableDocumentId !== rec.sourceDocumentId) {
      const src = await readBlocks(d, rec.sourceDocumentId);
      const para = (src?.blocks ?? []).find(
        (b) =>
          typeof b === 'object' &&
          b !== null &&
          (b as Obj).kind === 'paragraph' &&
          JSON.stringify((b as Obj).content ?? []).includes(`"documentId":"${first.tableDocumentId}"`),
      ) as Obj | undefined;
      const want = partSentence({
        ageName: age.name,
        range: p0.range,
        resourceId: c.resourceId!,
        firstDocumentId: first.tableDocumentId,
        firstName: partTableName(c, age.name, first),
      });
      if (para && typeof para.id === 'string' && JSON.stringify(para.content) !== JSON.stringify(want))
        steps.push({
          op: 'updateBlock',
          params: {
            path: { resourceId: c.resourceId!, documentId: rec.sourceDocumentId, blockId: para.id },
            body: { content: want },
            ...(src?.version ? { ifMatch: src.version } : {}),
          },
        });
    }
    if (steps.length > 0) {
      const o = must(
        await d.write({
          steps,
          title: `Split ${rec.age}: name the first part “${p0.name}”`,
          holdDocuments: [rec.sourceDocumentId],
        }),
        'Renaming the source',
      );
      rec = d.store.update(d.projectId, rec.id, { job: o.jobId });
    }
    return rec;
  },
};

/** A new Main row for a part: the source's row (its cells' fields kept) with fresh ids and the part's own cells. */
export function mainRowFor(o: {
  readonly template: Obj;
  readonly columns: {
    readonly age: number;
    readonly count: number;
    readonly table: number;
    readonly timeline: number;
  };
  readonly id: string;
  readonly label: string;
  readonly count: string;
  readonly resourceId: string;
  readonly tableDocumentId: string;
  readonly tableName: string;
  /** v3 F15.1: the age's timeline document's name: the label of the row's timeline link. */
  readonly timelineName?: string;
}): Obj {
  const shape = rowWriteShape(o.template);
  const cells = (Array.isArray(shape.children) ? (shape.children as Obj[]) : []).map((cell, i) => {
    const paraId = mintClientId(8);
    const kids = Array.isArray(cell.children) ? (cell.children as Obj[]) : [];
    const para = kids.find((k) => k.kind === 'paragraph') ?? { kind: 'paragraph', content: [] };
    let content = Array.isArray(para.content) ? (para.content as Obj[]) : [];
    if (i === o.columns.age) content = [{ text: o.label }];
    else if (i === o.columns.count) content = [{ text: o.count }];
    else if (i === o.columns.table) {
      const m = content.find((r) => typeof r.mention === 'object' && r.mention !== null);
      content = [
        {
          ...(m ?? {}),
          mention: {
            ...(m?.mention ?? {}),
            resourceId: o.resourceId,
            documentId: o.tableDocumentId,
            text: o.tableName,
          },
        },
      ];
    }
    // The timeline cell is the age's one timeline: kept, its link labelled with that document's name.
    else if (i === o.columns.timeline && o.timelineName) {
      const m = content.find((r) => typeof r.mention === 'object' && r.mention !== null);
      if (m) {
        const { name: _name, ...mention } = m.mention as Obj;
        content = content.map((r) => (r === m ? { ...r, mention: { ...mention, text: o.timelineName } } : r));
      }
    }
    const { id: _id, children: _k, ...fields } = cell;
    return {
      ...fields,
      id: mintClientId(8),
      children: [{ ...para, id: paraId, kind: 'paragraph', content }],
    };
  });
  const { id: _i, children: _c, ...fields } = shape;
  return { ...fields, id: o.id, kind: 'tableRow', children: cells };
}

/** The journal plan of an approved split plan (the ids it writes minted once, here). */
export function journalPlan(plan: SplitPlan, source: AgePart, cuts: readonly number[]): SplitJournalPlan {
  return {
    age: plan.age,
    sourceDocumentId: plan.source.tableDocumentId,
    planKey: plan.planKey,
    cuts,
    parts: plan.parts.map((p, i) => ({
      index: p.index,
      fromKcy: p.fromKcy,
      toKcy: p.toKcy,
      range: p.range,
      name: p.name,
      label: p.label,
      rowIds: p.rowIds,
      mainRowId: i === 0 ? source.mainRowId : mintClientId(8),
      ids: {
        heading: mintClientId(8),
        sentence: mintClientId(8),
        table: mintClientId(8),
        header: mintClientId(8),
      },
    })),
  };
}
