/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- parsed JSON */
/**
 * I1.3 (ADR 0102, part 5) against the REAL stack on the mock LegendKeeper (never the live bridge, never LegendKeeper):
 * a clean-up write LegendKeeper refuses is never a dead end. The mock answers the Accept's write 400 INVALID_CONTENT;
 * the proposal is open again with the block refused and why (audited), Edit and apply's draft holds that block, and
 * Accept again writes it with If-Match.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IDENTITY_KEYS } from '../packs/world.js';
import { SidebarModel } from '../resources/world.js';
import { C, f4bWorld, ownerClient, PROJECT, type F4bWorld } from '../consistency/world.js';

vi.setConfig({ testTimeout: 120_000 });

const PAGE = 'clnref01';
const t = (text: string) => ({ text });
const b = (text: string) => ({ text, bold: true });
const i = (text: string) => ({ text, italic: true });
const para = (id: string, ...content: unknown[]) => ({ id, kind: 'paragraph', content });
const canon = {
  Status: 'Authoritative',
  'Continuity Type': 'CANON',
  Continuity: 'Main',
  Inheritance: 'None',
};

let w: F4bWorld;
let owner: ReturnType<typeof ownerClient>;
const content = (): any[] =>
  (w.repo.blocks.get(w.mainOf(PAGE))!.blocks as any[]).flatMap((x) => (x.content as any[]) ?? []);

async function finished(jobId: string): Promise<string> {
  for (let n = 0; n < 1000; n++) {
    const job = w.stack.runtime.engine.queries.getJob(PROJECT, jobId);
    if (job && ['succeeded', 'failed', 'cancelled'].includes(job.status)) return job.status;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error(`job ${jobId} did not finish`);
}
const proposal = async (): Promise<any> =>
  ((await owner.get(`/cleanup/proposals?project=${PROJECT}&state=all`)).json.proposals as any[]).find(
    (x) => x.page.id === PAGE,
  );

beforeAll(async () => {
  w = await f4bWorld({
    toolModes: 'seed',
    seed: (world) =>
      world.repo.seed({
        id: PAGE,
        name: '[BSRC] Coronation Registers',
        parentId: C.humans,
        referenceType: 'General Source',
        tags: ['CANON'],
      }),
  });
  w.sidebars.page(PAGE, [
    SidebarModel.kv(
      'kvclnref',
      'PROPERTIES',
      IDENTITY_KEYS.map(
        (k) =>
          [
            k,
            ({ ...canon, Subject: 'Coronation Registers', 'Reference Type': 'General Source' } as any)[k] ??
              '',
          ] as [string, string],
      ),
    ),
    SidebarModel.links('dpclnref', 'Dependencies', []),
    SidebarModel.links('rlclnref', 'Related Sources', []),
    { id: 'tgclnref', kind: 'unsupported' as const, title: 'TAGS' },
  ]);
  w.setBody(PAGE, [
    para(
      'rg1',
      t('The coronation registers are kept at Qadir. The former '),
      b('4A 554'),
      t(' anonymous-commander reports and '),
      b('4A 600'),
      t(' public coronation have been withdrawn. '),
      i('The registers stay sealed.'),
    ),
    para('rg2', t('Scribes copy them each spring.')),
  ]);
  w.rebuildTree();
  await w.snapshot();
  owner = ownerClient(w);
  await w.stack.runtime.cleanup.scan(PROJECT);
}, 240_000);
afterAll(async () => {
  await w?.close();
});

describe('I1.3: a refused clean-up write is never a dead end', () => {
  it('INVALID_CONTENT: open again with the block and why; Edit and apply shows it; Accept again writes it', async () => {
    const ctx = await w.callRead('cleanup_context', { project: PROJECT, page: PAGE });
    expect(ctx.isError, ctx.text).toBe(false);
    const f = (ctx.body.findings as any[]).find((x) => /withdrawn/u.test(x.text));
    expect(f, JSON.stringify(ctx.body.findings)).toBeTruthy();
    const p = await w.call('cleanup_propose', {
      project: PROJECT,
      page: PAGE,
      findings: [f.key],
      accounting: ((f.items ?? []) as any[]).map((x) => ({
        item: x.text,
        as: 'superseded',
        note: 'withdrawn',
      })),
      reason: 'Withdrawn records.',
      run: 'i13-ref',
    });
    expect(p.isError, p.text).toBe(false);
    const prop = await proposal();
    expect(prop.state).toBe('open');

    // LegendKeeper refuses the write once.
    w.stack.mock.inject((c) => c.method !== 'GET' && /blocks/u.test(c.path), {
      kind: 'status',
      status: 400,
      code: 'INVALID_CONTENT',
    });
    const a = await owner.post(`/cleanup/proposals/${prop.id}/accept?project=${PROJECT}`, { confirm: true });
    expect(a.status, JSON.stringify(a.json)).toBe(200);
    expect(await finished(a.json.jobId as string)).toBe('failed');
    w.stack.runtime.cleanup.settle(PROJECT);

    const refused = await proposal();
    expect(refused.state, JSON.stringify(refused)).toBe('open');
    expect(refused.error).toMatch(/^LegendKeeper refused block rg1: /u);
    expect(refused.error).toMatch(/Edit and apply it \(the block is in the draft\), or Accept again\.$/u);
    expect(refused.refused).toHaveLength(1);
    expect(refused.refused[0]).toMatchObject({ blockId: 'rg1' });
    expect(refused.refused[0].why).toBeTruthy();
    const audits = w.stack.db
      .prepare(`SELECT count(*) AS n FROM audit_log WHERE action = 'cleanup.refused'`)
      .get() as { n: number };
    expect(audits.n).toBe(1);
    // The page is untouched.
    expect(JSON.stringify(content())).toContain('withdrawn');

    // Edit and apply: the refused block is in the draft.
    const d = await owner.post(`/cleanup/proposals/${prop.id}/draft?project=${PROJECT}`, {});
    expect(d.status, JSON.stringify(d.json)).toBe(200);
    expect((d.json.draft.blocks as any[]).map((x) => x.blockId)).toContain('rg1');

    // Accept again: written, with If-Match, and the refusal cleared.
    const before = w.stack.mock.calls.length;
    const again = await owner.post(`/cleanup/proposals/${prop.id}/accept?project=${PROJECT}`, {
      confirm: true,
    });
    expect(again.status, JSON.stringify(again.json)).toBe(200);
    expect(await finished(again.json.jobId as string)).toBe('succeeded');
    w.stack.runtime.cleanup.settle(PROJECT);
    const done = await proposal();
    expect(done.state).toBe('applied');
    expect(done.refused ?? []).toEqual([]);
    expect(done.error ?? null).toBeNull();
    const writes = w.stack.mock.calls.slice(before).filter((c) => c.method !== 'GET');
    expect(writes.length).toBeGreaterThan(0);
    for (const c of writes) expect(c.ifMatch, JSON.stringify(c)).toBeTruthy();
    expect(JSON.stringify(content())).not.toContain('withdrawn');
    expect(JSON.stringify(content())).toContain('The registers stay sealed.');
  });
});
