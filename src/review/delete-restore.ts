/**
 * v3 F12 (ADR 0081, D3): Revert's follow-ups for a deletion LegendKeeper can no longer undo itself, once the revert job
 * (which checked the target inside its lock) has succeeded.
 *
 * - **A page** (and, for a cascade, every page under it): made again from the copy kept before the delete
 *   (src/snapshots/delete-copy.ts), parents first, each under its parent's new id, by the snapshot restore's own
 *   `recreate` (its documents, their content and its sidebar), as the owner's confirmed action. The ids change: the
 *   result maps each old id to its new one and lists the pages that linked to the old ids (the link index), for the owner
 *   to relink. A page that cannot be made again stops the rest (its children would have no parent), with why.
 * - **An asset**: uploaded again from the bytes kept before its delete, as a new asset in the same folder under the
 *   same name (the image restore's own path), the pages that showed its old URL relinked where they have not changed
 *   since, the rest listed.
 * - **An asset folder** (R4 A1-20): it has no bytes of its own. It is made again in its old place under its old name,
 *   with the folders that were inside it (one job, parents first, each found or created by its name), then every image
 *   that was inside it is uploaded again into its folder from the bytes kept under its own id, as an asset is; an image
 *   whose bytes were not kept is listed as not back (`notBack`).
 */
import type { Db } from '../db/open.js';
import {
  SYSTEM_PRINCIPAL,
  type JobEngine,
  type JobOrigin,
  type JobView,
  type StepSpec,
} from '../jobs/index.js';
import type { CopiedPage } from '../snapshots/delete-copy.js';
import type { Restores } from '../snapshots/restores.js';
import { folderChildren, isFolderAsset } from './entity-undo.js';

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** The owner's confirmed action, as a Revert is: it runs at once. */
const ORIGIN: JobOrigin = {
  kind: 'ui',
  client: 'dashboard',
  tool: 'job.revert',
  detail: 'revert: brought back from its copy',
  principal: SYSTEM_PRINCIPAL,
  ownerConfirmed: true,
};

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

/** Waits for a job to end (bounded: ten minutes). */
async function settle(engine: Pick<JobEngine, 'wait'>, projectId: string, jobId: string): Promise<JobView> {
  let job = await engine.wait(projectId, jobId, 25_000);
  for (let i = 0; i < 24 && !TERMINAL.has(job.status); i++) job = await engine.wait(projectId, jobId, 25_000);
  return job;
}

export interface RecreateDeps {
  readonly db: Db;
  readonly engine: Pick<JobEngine, 'wait' | 'submit' | 'internalRead'>;
  /** R4 A1-21: `recreatedTarget` finds the page an earlier run of the same recreate made (a run again finishes it). */
  readonly restores: Pick<Restores, 'propose' | 'recreatedTarget'>;
  /** The pages that link to a page (the link index), by id and name. */
  readonly linksTo?: (projectId: string, pageId: string) => readonly { id: string; name: string | null }[];
}

/** One LegendKeeper restore as the owner's confirmed action (a job), and whether it went through. */
async function restoreOp(
  d: Pick<RecreateDeps, 'engine'>,
  projectId: string,
  op: 'restoreResource' | 'restoreDocument',
  path: Record<string, string>,
): Promise<{ readonly ok: boolean; readonly jobId: string | null; readonly why: string | null }> {
  try {
    const r = await d.engine.submit({
      kind: 'batch_ops',
      project: projectId,
      steps: [
        {
          op,
          params: { path },
          journalOperation: { tool: 'job.revert', write: 'restored from LegendKeeper’s bin' },
        },
      ],
      onError: 'stop',
      priority: 'P1',
      origin: ORIGIN,
      title: `Revert: ${op}`,
    });
    if (!('jobId' in r)) return { ok: false, jobId: null, why: 'it was not run' };
    const job = await settle(d.engine, projectId, r.jobId);
    return job.status === 'succeeded'
      ? { ok: true, jobId: job.id, why: null }
      : { ok: false, jobId: job.id, why: job.lastError?.message ?? job.status };
  } catch (e) {
    return { ok: false, jobId: null, why: e instanceof Error ? e.message : String(e) };
  }
}

/** R4 A1-21: whether an entity is in LegendKeeper now and not deleted (a read that fails: not known, so no). */
async function isLive(
  d: Pick<RecreateDeps, 'engine'>,
  projectId: string,
  op: 'getResource' | 'getDocument',
  path: Record<string, string>,
): Promise<boolean> {
  const r = await d.engine
    .internalRead(projectId, op, { path }, { priority: 'P1', notFoundIsAnswer: true })
    .catch(() => undefined);
  return typeof r === 'object' && r !== null && typeof (r as Obj).deletedAt !== 'string';
}

/**
 * A deleted page (and the pages under it): LegendKeeper's own restore first (it brings back the pages deleted with it),
 * checked page by page; else made again from the copy kept before its delete.
 *
 * R4 A1-21: safe to run again (Run again on the Review card, or at start after a stop): a recreate from this copy that
 * has begun is finished (each page an earlier run made is found by its restore record, never made twice), and LegendKeeper
 * is not asked to restore what was made again; a page LegendKeeper already brought back (an earlier run's restore)
 * counts as back. What a stop part-way leaves not made is listed (`notBack`).
 */
export async function recreatePagesFromCopy(
  d: RecreateDeps,
  projectId: string,
  snapshotId: string,
  rootId: string,
): Promise<Obj> {
  const begun = snapshotId ? d.restores.recreatedTarget(projectId, rootId, snapshotId) : null;
  const restored = begun
    ? { ok: false, jobId: null, why: 'a recreate from the copy had begun' }
    : await restoreOp(d, projectId, 'restoreResource', { resourceId: rootId });
  const back = restored.ok || (!begun && (await isLive(d, projectId, 'getResource', { resourceId: rootId })));
  if (back) {
    const copied = snapshotId
      ? (
          d.db
            .prepare(
              'SELECT pages FROM delete_copies WHERE project_id = ? AND snapshot_id = ? AND resource_id = ? ORDER BY id DESC LIMIT 1',
            )
            .get(projectId, snapshotId, rootId) as { pages: string } | undefined
        )?.pages
      : undefined;
    const pages = copied ? (JSON.parse(copied) as CopiedPage[]) : [];
    const missing: string[] = [];
    for (const p of pages) {
      const r = await d.engine
        .internalRead(
          projectId,
          'getResource',
          { path: { resourceId: p.id } },
          { priority: 'P1', notFoundIsAnswer: true },
        )
        .catch(() => undefined);
      if (!r || (typeof r === 'object' && typeof (r as Obj).deletedAt === 'string')) missing.push(p.name);
    }
    return {
      restoredBy: 'LegendKeeper',
      jobId: restored.jobId,
      pages: Math.max(pages.length, 1),
      ...(restored.ok ? {} : { already: 'LegendKeeper had already restored it' }),
      ...(missing.length > 0 ? { notBack: missing } : {}),
    };
  }
  if (!snapshotId)
    throw new Error(`LegendKeeper did not restore it (${restored.why ?? 'refused'}), and no copy was kept`);
  const row = d.db
    .prepare(
      'SELECT pages FROM delete_copies WHERE project_id = ? AND snapshot_id = ? AND resource_id = ? ORDER BY id DESC LIMIT 1',
    )
    .get(projectId, snapshotId, rootId) as { pages: string } | undefined;
  if (!row) throw new Error(`no copy of ${rootId} is recorded with snapshot ${snapshotId}`);
  const pages = JSON.parse(row.pages) as CopiedPage[];
  const newIds = new Map<string, string>();
  const recreated: Obj[] = [];
  for (const p of pages) {
    const parent = p.parentId ? newIds.get(p.parentId) : undefined;
    const r = await d.restores.propose(
      {
        projectId,
        pageId: p.id,
        snapshotId,
        scope: 'deleted',
        mode: 'recreate',
        ids: 'new',
        ...(parent ? { parentId: parent } : {}),
      },
      ORIGIN,
      'owner',
    );
    if (r.status === 'nothing_to_do') {
      // Made by an earlier run (R4 A1-21): its new id is the one that run gave it.
      const made = d.restores.recreatedTarget(projectId, p.id, snapshotId) ?? p.id;
      newIds.set(p.id, made);
      if (made !== p.id) recreated.push({ oldId: p.id, newId: made, name: p.name, earlier: true });
      continue;
    }
    const rest = () => pages.filter((x) => !newIds.has(x.id)).map((x) => x.name);
    if (r.status !== 'submitted')
      return {
        recreated,
        problem: `${p.name} was proposed instead of made again (${r.status}); the rest was not made`,
        notBack: rest(),
      };
    const job = await settle(d.engine, projectId, r.jobId);
    if (job.status !== 'succeeded')
      return {
        recreated,
        problem: `${p.name} could not be made again (job ${job.id}: ${job.lastError?.message ?? job.status}); the pages under it were not made either`,
        notBack: rest(),
      };
    const id = r.plan.idMap?.[p.id] ?? p.id;
    newIds.set(p.id, id);
    recreated.push({ oldId: p.id, newId: id, name: p.name, jobId: job.id });
  }
  // The pages that linked to the old ids, for the owner to relink (the ids changed).
  const linkedFrom = recreated
    .filter((x) => x.oldId !== x.newId)
    .map((x) => ({
      oldId: x.oldId,
      newId: x.newId,
      pages: d.linksTo?.(projectId, String(x.oldId)) ?? [],
    }))
    .filter((x) => x.pages.length > 0);
  return {
    restoredBy: 'the copy',
    restoreRefused: restored.why,
    recreated,
    idsChanged: recreated.some((x) => x.oldId !== x.newId),
    linkedFrom,
  };
}

/** A deleted document: LegendKeeper's own restore; when it no longer holds it, where its copy is. */
export async function restoreDocumentOrSay(
  d: Pick<RecreateDeps, 'engine'>,
  projectId: string,
  resourceId: string,
  documentId: string,
  snapshotId: string | null,
): Promise<Obj> {
  const r = await restoreOp(d, projectId, 'restoreDocument', { resourceId, documentId });
  if (r.ok) return { restoredBy: 'LegendKeeper', jobId: r.jobId };
  // R4 A1-21: run again after an earlier run restored it (LegendKeeper then refuses: it is not deleted).
  if (await isLive(d, projectId, 'getDocument', { resourceId, documentId }))
    return { restoredBy: 'LegendKeeper', already: 'it was back already' };
  return {
    problem: `LegendKeeper did not restore the document (${r.why ?? 'refused'})${snapshotId ? `; its copy is snapshot ${snapshotId}: restore it from the Snapshots page` : ''}`,
  };
}

export interface ReuploadDeps {
  /** R4 A1-20: `submit` and `stepResults` make a deleted folder again (and give its new id). */
  readonly engine: Pick<JobEngine, 'wait' | 'submit' | 'stepResults'>;
  /** The newest snapshot of a project (the image restore reads the library from it, else the kept bytes). */
  readonly latestSnapshot: (projectId: string) => string | null;
  /**
   * R4 A1-21: the newest restore of a deleted image (its record: `executed` once its job succeeded, `running` while it
   * runs), so that an upload again run a second time never makes a second asset. Absent: none is looked for.
   */
  readonly lastImageRestore?: (
    projectId: string,
    assetId: string,
  ) => { readonly state: string; readonly jobId: string | null } | null;
  readonly restoreImage: (
    input: {
      readonly projectId: string;
      readonly snapshotId: string;
      readonly assetId: string;
      readonly updateReferences: boolean;
      readonly known?: {
        readonly name?: string | null;
        readonly folderId?: string | null;
        readonly url?: string | null;
      };
    },
    origin: JobOrigin,
  ) => Promise<{
    readonly status: string;
    readonly jobId?: string;
    readonly references?: unknown;
    readonly notes?: unknown;
  }>;
}

/**
 * A deleted asset uploaded again from its kept bytes (a new asset, the same folder and name; pages relinked). R4 A1-20:
 * a folder is made again with what was inside it (`remakeFolder`).
 */
export async function reuploadAssetFromKept(
  d: ReuploadDeps,
  projectId: string,
  assetId: string,
  before: Obj,
): Promise<Obj> {
  if (isFolderAsset(before)) return remakeFolder(d, projectId, assetId, before);
  const snapshotId = d.latestSnapshot(projectId);
  if (!snapshotId) throw new Error('the project has no snapshot to restore the image through');
  return uploadAgain(d, projectId, snapshotId, assetId, {
    name: str(before.name),
    folderId: str(before.folderId),
    url: str(before.url),
  });
}

/** One image uploaded again from its kept bytes into a folder (the image restore's own path), its pages relinked. */
async function uploadAgain(
  d: ReuploadDeps,
  projectId: string,
  snapshotId: string,
  assetId: string,
  known: { readonly name: string | null; readonly folderId: string | null; readonly url: string | null },
): Promise<Obj> {
  // R4 A1-21: run again (after a stop, or by the owner), an image an earlier run uploaded is not uploaded twice.
  const prior = d.lastImageRestore?.(projectId, assetId) ?? null;
  if (prior && prior.jobId && (prior.state === 'executed' || prior.state === 'running')) {
    const job = await settle(d.engine, projectId, prior.jobId);
    if (job.status === 'succeeded')
      return { jobId: job.id, status: job.status, already: 'uploaded again by an earlier run' };
  }
  const r = await d.restoreImage({ projectId, snapshotId, assetId, updateReferences: true, known }, ORIGIN);
  if (r.status !== 'submitted' || !r.jobId)
    return { problem: `the image was ${r.status}, not uploaded again` };
  const job = await settle(d.engine, projectId, r.jobId);
  return {
    jobId: job.id,
    status: job.status,
    ...(job.status !== 'succeeded'
      ? { problem: job.lastError?.message ?? `the upload job ended ${job.status}` }
      : {}),
    references: r.references ?? [],
    notes: r.notes ?? [],
  };
}

/**
 * R4 A1-20: a deleted asset folder made again in its old place under its old name, with the folders that were inside it
 * (ONE job, parents first: the delete listed them breadth first; each found or created by its name, so a run again finds
 * what an earlier run made), then each image that was inside it uploaded again into its folder's new id from the bytes
 * kept under its own id. An image whose bytes were not kept, or that could not be uploaded, is listed as not back.
 */
async function remakeFolder(d: ReuploadDeps, projectId: string, folderId: string, before: Obj): Promise<Obj> {
  const name = str(before.name) ?? folderId;
  const kids = folderChildren(before);
  const folders = [
    { id: folderId, name, parent: str(before.folderId) },
    ...kids.filter(isFolderAsset).map((c) => ({
      id: String(c.id),
      name: str(c.name) ?? String(c.id),
      parent: str(c.folderId) ?? folderId,
    })),
  ];
  const files = kids.filter((c) => !isFolderAsset(c));
  const nameOf = (c: Obj) => str(c.name) ?? String(c.id);
  const stepOf = new Map<string, number>();
  const steps: StepSpec[] = folders.map((f, i) => {
    const inside = f.parent ? stepOf.get(f.parent) : undefined;
    stepOf.set(f.id, i + 1);
    return {
      op: 'createAssetFolder',
      params: { body: { name: f.name, ...(inside === undefined && f.parent ? { folderId: f.parent } : {}) } },
      ...(inside !== undefined ? { bindFrom: { step: inside, to: 'body.folderId' as const } } : {}),
      findOrCreate: true,
      journalOperation: { tool: 'job.revert', write: `the folder “${f.name}” made again` },
    };
  });
  const notMade = (why: string): Obj => ({
    folder: { oldId: folderId, newId: null, name },
    problem: `the folder “${name}” could not be made again (${why}); nothing inside it is back`,
    notBack: [name, ...files.map(nameOf)],
  });
  let jobId: string;
  try {
    const r = await d.engine.submit({
      kind: 'batch_ops',
      project: projectId,
      steps,
      onError: 'stop',
      priority: 'P1',
      origin: ORIGIN,
      title: `Revert: the asset folder “${name}” made again`.slice(0, 300),
    });
    if (!('jobId' in r)) return notMade('it was not run');
    jobId = r.jobId;
  } catch (e) {
    return notMade(e instanceof Error ? e.message : String(e));
  }
  const job = await settle(d.engine, projectId, jobId);
  if (job.status !== 'succeeded') return notMade(`job ${job.id}: ${job.lastError?.message ?? job.status}`);
  const results = d.engine.stepResults(projectId, jobId) ?? [];
  const newIds = new Map<string, string>();
  for (const f of folders) {
    const v = results.find((s) => s.stepNo === stepOf.get(f.id))?.value as { id?: unknown } | null;
    if (typeof v?.id === 'string') newIds.set(f.id, v.id);
  }
  const snapshotId = d.latestSnapshot(projectId);
  const images: Obj[] = [];
  const notBack: string[] = [];
  for (const c of files) {
    const label = nameOf(c);
    const into = newIds.get(str(c.folderId) ?? folderId) ?? newIds.get(folderId) ?? null;
    let out: Obj;
    if (!c.keptBytes || typeof c.keptBytes !== 'object')
      out = {
        problem: `its bytes were not kept before the delete${typeof c.notKept === 'string' ? ` (${c.notKept})` : ''}`,
      };
    else if (!snapshotId) out = { problem: 'the project has no snapshot to restore the image through' };
    else
      try {
        out = await uploadAgain(d, projectId, snapshotId, String(c.id), {
          name: label,
          folderId: into,
          url: str(c.url),
        });
      } catch (e) {
        out = { problem: e instanceof Error ? e.message : String(e) };
      }
    if (out.problem) notBack.push(label);
    images.push({ oldId: c.id, name: label, ...out });
  }
  return {
    folder: { oldId: folderId, newId: newIds.get(folderId) ?? null, name, jobId },
    folders: folders.slice(1).map((f) => ({ oldId: f.id, newId: newIds.get(f.id) ?? null, name: f.name })),
    images,
    ...(notBack.length > 0 ? { notBack } : {}),
  };
}
