/**
 * R4 A1-22 (ADR 0081, D2: "nothing is ever written directly with no way back"): writes the coverage table
 * (`REVERT_PATHS`) gives a way back had none on the Review page:
 *
 * - a low-level `moveBlock` (no pre-image was kept): the document's blocks are now kept for every block move, and Revert
 *   writes the page back as it was;
 * - a `deleteBlock` that is not its document's first text write in its job (an insert, then a delete, in one
 *   `lk_api_batch`): the page before the job is worked out from the blocks kept at the delete, wherever it stands;
 * - `unarchive_page`'s removal of the archive note (a high-level delete with no check of the whole document): its blocks
 *   are kept too;
 * - `createAssetFolder` outside a placement, and `createImageAsset` without a staged image (`lk_upload_image`, raw
 *   calls): undone like any entity create, a folder only while it is still empty, an image with its bytes kept first.
 */
import sharp from 'sharp';
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { jobTargets, type JobRecord, type Target } from '../../src/review/targets.js';
import type { MockRequest, MockResponse } from '../contract/mock-lk.js';
import { PROJECT } from '../tools/helpers.js';
import { S, snapshotsWorld, type SnapshotsWorld } from '../snapshots/world.js';

vi.setConfig({ testTimeout: 120_000 });

type Obj = Record<string, unknown>;
const job = (tool: string) =>
  ({
    id: 'j1',
    projectId: 'p',
    principalId: 'pat_agent',
    approvedBy: null,
    origin: { kind: 'mcp', tool },
  }) as unknown as JobRecord['job'];
const step = (stepNo: number, opId: string, params: Obj, result: unknown = {}, options: Obj = {}) => ({
  stepNo,
  opId,
  opKind: 'write',
  status: 'succeeded',
  maybeSent: false,
  params,
  options,
  result,
});
const entry = (id: number, stepNo: number, opId: string, preImage: unknown) =>
  ({ id, stepNo, opId, preImage, targetId: null }) as unknown as JobRecord['journal'][number];
const rec = (tool: string, steps: ReturnType<typeof step>[], journal: JobRecord['journal']): JobRecord => ({
  job: job(tool),
  steps,
  journal,
  chronology: null,
});
const notRevertible = (ts: readonly Target[]) => ts.filter((t) => t.kind === 'none' && !t.coveredBy);

const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });
const doc = [para('b1', 'one'), para('b2', 'two'), para('b3', 'three')];
const path = (blockId?: string) => ({
  path: { resourceId: 'r1', documentId: 'd1', ...(blockId ? { blockId } : {}) },
});

describe('the targets, from the job’s record', () => {
  it('a low-level moveBlock, with its document’s blocks kept, is page text written back as it was', () => {
    const ts = jobTargets(
      rec(
        'lk_api_write',
        [step(1, 'moveBlock', { ...path('b3'), body: { before: 'b1' } })],
        [entry(1, 1, 'moveBlock', { documentBlocks: doc })],
      ),
    );
    expect(notRevertible(ts)).toEqual([]);
    const t = ts.find((x) => x.kind === 'text');
    expect(t, JSON.stringify(ts)).toBeDefined();
    if (t?.kind !== 'text') return;
    expect(t.before.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
    expect(t.left[0]!.map((b) => b.id)).toEqual(['b3', 'b1', 'b2']);
  });

  it('an insert, then a delete, in one batch: one page-text target, from the page before the insert', () => {
    const inserted = para('b9', 'nine');
    const atDelete = [para('b1', 'one'), para('b2', 'two'), inserted, para('b3', 'three')];
    const ts = jobTargets(
      rec(
        'lk_api_batch',
        [
          step(1, 'insertBlock', { ...path(), body: { block: inserted, after: 'b2' } }),
          step(2, 'deleteBlock', path('b1')),
        ],
        [
          entry(1, 1, 'insertBlock', null),
          entry(2, 2, 'deleteBlock', { ...doc[0], documentBlocks: atDelete }),
        ],
      ),
    );
    expect(notRevertible(ts), JSON.stringify(ts)).toEqual([]);
    const text = ts.filter((x) => x.kind === 'text');
    expect(text).toHaveLength(1);
    const t = text[0]!;
    if (t.kind !== 'text') return;
    expect(t.steps).toEqual([1, 2]);
    expect(t.before.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
    expect(t.left[0]!.map((b) => b.id)).toEqual(['b2', 'b9', 'b3']);
  });

  it('unarchive_page’s removal of the archive note is page text put back', () => {
    const note = { id: 'note0001', kind: 'callout', content: [{ text: 'Archived on 1 November 2026' }] };
    const ts = jobTargets(
      rec(
        'unarchive_page',
        [
          step(1, 'bridge.expect', {
            body: { checks: [{ label: 'note', kind: 'block', resourceId: 'r1', documentId: 'd1' }] },
          }),
          step(2, 'deleteBlock', path('note0001'), {}, { journalOperation: { tool: 'unarchive_page' } }),
        ],
        [entry(1, 2, 'deleteBlock', { ...note, documentBlocks: [note, ...doc] })],
      ),
    );
    expect(notRevertible(ts), JSON.stringify(ts)).toEqual([]);
    expect(ts.filter((x) => x.kind === 'text')).toHaveLength(1);
  });

  it('an asset folder made outside a placement, and an image uploaded with no staged image, are undone as creates', () => {
    const ts = jobTargets(
      rec(
        'lk_api_batch',
        [
          step(1, 'createAssetFolder', { body: { name: 'Shrines' } }, { id: 'fold0002', type: 'FOLDER' }),
          step(2, 'createImageUpload', { body: { contentType: 'image/png', contentLength: 1 } }),
          step(
            3,
            'createImageAsset',
            { body: { uploadKey: 'k1', name: 'Torii', folderId: 'fold0002' } },
            { id: 'imgt0001', folderId: 'fold0002', name: 'Torii', type: 'IMAGE' },
          ),
        ],
        [],
      ),
    );
    expect(notRevertible(ts), JSON.stringify(ts)).toEqual([]);
    const made = ts.filter((x) => x.kind === 'entity' && x.undo.action === 'create');
    expect(made.map((x) => (x.kind === 'entity' ? x.undo.path.assetId : null))).toEqual([
      // The image first, then the folder it is in (children before their parents).
      'imgt0001',
      'fold0002',
    ]);
  });
});

// ------------------------------------------------------------------------------------------------ against the mock

let w: SnapshotsWorld;
let agent: Client;
let principal: { principalId: string; profile: string; label: string };

/** LegendKeeper's moveBlock (the tree model has none): exactly one of `after`, `before`, `parent`, its subtree kept. */
function moveBlock(req: MockRequest): MockResponse | undefined {
  const m = /\/docs\/([^/]+)\/blocks\/([^/]+)\/move$/.exec(req.path.replace(/\/$/, ''));
  if (!m || req.method !== 'POST') return undefined;
  const b = w.repo.blocks.get(m[1]!);
  if (!b) return { status: 404, body: { code: 'NOT_FOUND', message: 'no document' } };
  const ifMatch = req.headers['if-match'];
  if (ifMatch !== undefined && ifMatch !== `v${b.version}`)
    return { status: 412, body: { code: 'VERSION_MISMATCH', message: 'version' } };
  const list = b.blocks as Obj[];
  const at = list.findIndex((x) => x.id === m[2]);
  if (at < 0) return { status: 404, body: { code: 'NOT_FOUND', message: 'no block' } };
  const [block] = list.splice(at, 1);
  const body = (req.body ?? {}) as { after?: string; before?: string };
  const anchor = list.findIndex((x) => x.id === (body.after ?? body.before));
  if (anchor < 0) return { status: 404, body: { code: 'NOT_FOUND', message: 'no anchor' } };
  list.splice(body.after !== undefined ? anchor + 1 : anchor, 0, block!);
  b.version++;
  return {
    status: 200,
    body: { ...structuredClone(block), version: `v${b.version}` },
    headers: { etag: `"v${b.version}"` },
  };
}

beforeAll(async () => {
  w = await snapshotsWorld();
  w.overrides.set(/\/blocks\/[^/]+\/move$/, moveBlock);
  const t = w.stack.newToken('r4-a1-22-agent', 'write');
  w.stack.runtime.policy.commands.setShowLowLevelTools('owner', t.profileId, true);
  agent = await w.stack.connect(t.token);
  principal = w.stack.runtime.policy.store.lookupPrincipal(t.patId)!.principal;
  await w.stack.runtime.snapshots.full(PROJECT, 'manual');
});
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
const call = (tool: string, args: Obj) => w.stack.call(agent, tool, { project: 'test', ...args });
const jobOf = (r: { body: Obj }): string =>
  typeof r.body.jobId === 'string' ? r.body.jobId : String((r.body.job as { id?: unknown } | undefined)?.id);
const ids = () => (w.repo.blocks.get(w.d.main)!.blocks as Obj[]).map((b) => b.id);
const preImages = (jobId: string) =>
  rt()
    .engine.queries.journalLookup(PROJECT, { jobId, includePreImage: true, limit: 50 })
    .map((e) => ({ op: e.opId, pre: e.preImage as Obj | null }));
async function revert(jobId: string) {
  const preview = await rt().reverts.preview(PROJECT, jobId);
  expect(preview.notReverted, JSON.stringify(preview.targets)).toBe(0);
  const r = await rt().reverts.revert('owner', PROJECT, jobId);
  expect(r.status, JSON.stringify(r)).toBe('submitted');
  if (r.status !== 'submitted') throw new Error('not submitted');
  const j = await rt().engine.wait(PROJECT, r.revertJobId, 25_000);
  expect(j.status, JSON.stringify(j.lastError)).toBe('succeeded');
  return preview;
}

describe('Revert, end to end', () => {
  it('a low-level moveBlock keeps its document’s blocks, and Revert puts the block back in its place', async () => {
    const before = ids();
    const r = await call('lk_api_write', {
      operationId: 'moveBlock',
      params: { path: { resourceId: S.atlas, documentId: w.d.main, blockId: 'ap2' }, body: { after: 'ah1' } },
    });
    expect(r.isError, r.text).toBe(false);
    const jobId = jobOf(r);
    expect((await rt().engine.wait(PROJECT, jobId, 25_000)).status).toBe('succeeded');
    expect(ids()).not.toEqual(before);
    expect(Array.isArray(preImages(jobId).find((e) => e.op === 'moveBlock')?.pre?.documentBlocks)).toBe(true);
    await revert(jobId);
    expect(ids()).toEqual(before);
    // The block the model cannot express is still there (echoed by id).
    expect(ids()).toContain('aun1');
  });

  it('an insert, then a delete, in one lk_api_batch: Revert puts the page text back', async () => {
    const before = ids();
    const r = await call('lk_api_batch', {
      calls: [
        {
          operationId: 'insertBlock',
          params: {
            path: { resourceId: S.atlas, documentId: w.d.main },
            body: {
              block: { id: 'a22ins01', kind: 'paragraph', content: [{ text: 'Inserted.' }] },
              after: 'ap1',
            },
          },
        },
        {
          operationId: 'deleteBlock',
          params: { path: { resourceId: S.atlas, documentId: w.d.main, blockId: 'ap2' } },
        },
      ],
    });
    expect(r.isError, r.text).toBe(false);
    const jobId = jobOf(r);
    expect((await rt().engine.wait(PROJECT, jobId, 25_000)).status).toBe('succeeded');
    expect(ids()).toContain('a22ins01');
    expect(ids()).not.toContain('ap2');
    await revert(jobId);
    expect(ids()).toEqual(before);
  });

  it('a high-level block delete with no check of the whole document (the archive note’s) keeps its blocks', async () => {
    const r = await rt().engine.submit({
      kind: 'batch_ops',
      project: PROJECT,
      steps: [
        {
          op: 'insertBlock',
          params: {
            path: { resourceId: S.atlas, documentId: w.d.main },
            body: { block: { id: 'a22note1', kind: 'paragraph', content: [{ text: 'A note.' }] } },
          },
        },
        {
          op: 'deleteBlock',
          params: { path: { resourceId: S.atlas, documentId: w.d.main, blockId: 'a22note1' } },
          journalOperation: { tool: 'unarchive_page', write: 'the archive note removed' },
        },
      ],
      onError: 'stop',
      origin: { kind: 'mcp', tool: 'unarchive_page', principal },
      internal: true,
    });
    const jobId = (r as { jobId: string }).jobId;
    expect((await rt().engine.wait(PROJECT, jobId, 25_000)).status).toBe('succeeded');
    expect(Array.isArray(preImages(jobId).find((e) => e.op === 'deleteBlock')?.pre?.documentBlocks)).toBe(
      true,
    );
  });

  it('an asset folder an agent made is deleted again while it is empty; one with an asset put in it since is kept', async () => {
    const make = async (name: string) => {
      const r = await call('lk_api_write', { operationId: 'createAssetFolder', params: { body: { name } } });
      expect(r.isError, r.text).toBe(false);
      return jobOf(r);
    };
    const empty = await make('A22 Empty');
    const filled = await make('A22 Filled');
    const filledId = w.assets.byName('A22 Filled', null)[0]!.id;
    w.addImage(
      'Put here since',
      filledId,
      await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 1, g: 1, b: 1 } } })
        .webp()
        .toBuffer(),
    );
    await revert(empty);
    expect(w.assets.byName('A22 Empty', null)).toHaveLength(0);
    const preview = await rt().reverts.preview(PROJECT, filled);
    expect(preview.targets[0], JSON.stringify(preview.targets)).toMatchObject({
      kind: 'entity',
      state: 'changed',
    });
    expect(w.assets.byName('A22 Filled', null)).toHaveLength(1);
  });

  it('an image uploaded with no staged image (lk_upload_image) is deleted again, its bytes kept first', async () => {
    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 200, g: 10, b: 10 } },
    })
      .png()
      .toBuffer();
    const r = await call('lk_upload_image', {
      name: 'A22 Upload',
      base64: png.toString('base64'),
      folderId: S.folderB,
      waitSeconds: 20,
    });
    expect(r.isError, r.text).toBe(false);
    const jobId = jobOf(r);
    const made = w.assets.byName('A22 Upload', S.folderB);
    expect(made).toHaveLength(1);
    await revert(jobId);
    expect(w.assets.byName('A22 Upload', S.folderB)).toHaveLength(0);
    expect(rt().images.store.keptRefs(PROJECT, made[0]!.id)).toHaveLength(1);
  });
});
