/**
 * R4 A7-02: a restore and a recreate the day LegendKeeper returns fields the vendored spec does not define (a field on
 * every paragraph, a mark on every run). The snapshot holds them as LegendKeeper answered; written back, they are left
 * out (the write format refuses them) and named, and a run whose only unknown part is a mark keeps its text: it is not
 * taken for an inline icon.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Drift } from '../contract/mock-lk.js';
import { PROJECT, type ToolCall } from '../tools/helpers.js';
import { S, snapshotsWorld, type SnapshotsWorld } from './world.js';

vi.setConfig({ testTimeout: 90_000 });

const DRIFT: Drift = { ParagraphBlock: { textAlign: 'start' }, Run: { color: '#336699' } };
let w: SnapshotsWorld | undefined;
let c: Client;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

async function setup(): Promise<string> {
  w = await snapshotsWorld({ drift: DRIFT });
  c = await w.stack.connect();
  return (await w.stack.runtime.snapshots.full(PROJECT, 'manual')).snapshotId!;
}
const call = (name: string, args: Record<string, unknown>) =>
  w!.stack.call(c, name, { project: 'test', ...args });
async function ran(r: ToolCall): Promise<{ status: string; lastError: unknown }> {
  const id = (r.body.jobId ?? (r.body.error as { jobId?: string } | undefined)?.jobId) as string | undefined;
  expect(id, JSON.stringify(r.body)).toBeTruthy();
  const job = await w!.stack.runtime.engine.wait(PROJECT, id!, 30_000);
  return { status: job.status, lastError: job.lastError };
}
type B = { id: string; kind: string; content?: { text?: string }[] };
const blocksOf = (doc: string) => w!.repo.blocks.get(doc)!.blocks as B[];
const textsOf = (doc: string) =>
  blocksOf(doc).map((b) => b.content?.map((r) => r.text ?? '').join('') ?? `[${b.kind}]`);
const named = (r: ToolCall) =>
  (r.body.cannotRestore as { what: string }[] | undefined)?.find((x) => /API drift/.test(x.what))?.what;

describe('R4 A7-02: restoring blocks that carry fields the vendored spec lacks', () => {
  it('a page document: restored, its runs keep their text, the fields are named and left out', async () => {
    const snap = await setup();
    const before = textsOf(w!.d.main);
    // In the app: the notes are rewritten.
    blocksOf(w!.d.main).find((b) => b.id === 'ap2')!.content = [{ text: 'Rewritten in the app.' }];
    (w!.repo.blocks.get(w!.d.main) as { version: number }).version++;
    const r = await call('restore_snapshot', {
      page: S.atlas,
      snapshot: snap,
      scope: 'document',
      document: 'Main',
    });
    expect(r.body.status, JSON.stringify(r.body)).toBe('written');
    expect(named(r)).toMatch(/ParagraphBlock\.textAlign.*Run\.color/);
    const res = await ran(r);
    expect(res.status, JSON.stringify(res.lastError)).toBe('succeeded');
    expect(textsOf(w!.d.main)).toEqual(before);
    // What was written holds no field the spec lacks (the model keeps what was sent).
    expect(JSON.stringify(blocksOf(w!.d.main))).not.toMatch(/textAlign|"color"/);
  });

  it('a purged page recreated from the snapshot: every run keeps its text', async () => {
    const snap = await setup();
    const before = textsOf(w!.d.main).filter((t) => t !== '[unsupported]');
    await call('delete_resource', { page: S.atlas, confirm: true });
    w!.repo.res.delete(S.atlas); // LegendKeeper purged it
    const r = await call('restore_snapshot', {
      page: S.atlas,
      snapshot: snap,
      scope: 'deleted',
      mode: 'recreate',
    });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ status: 'written', mode: 'recreate' });
    expect(named(r)).toMatch(/Run\.color/);
    expect(JSON.stringify(r.body.cannotRestore)).not.toMatch(/inline icon/);
    const res = await ran(r);
    expect(res.status, JSON.stringify(res.lastError)).toBe('succeeded');
    const page = w!.repo.live(S.atlas)!;
    const main = w!.repo.liveDocs(page).find((x) => x.name === 'Main')!;
    expect(textsOf(main.id)).toEqual(before);
  });
});
