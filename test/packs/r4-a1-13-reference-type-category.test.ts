/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- mock rows */
/**
 * R4 A1-13 (ADR 0076 D4: a mapping to another category's value is never written, `TARGET_OTHER_CATEGORY`), against the
 * mock LegendKeeper (the retag world, never fetched). The owner maps "Historical Cultural Reference" in Culture to
 * "Culture Reference"; the audit offers the `reference_type` fix on each Culture page; then a page is retagged:
 *
 * - retagged from Culture to Polity after the audit: the fix is `FIX_STALE` (its live primary category is not the
 *   finding's), nothing proposed;
 * - retagged after the proposal was captured, before it is approved: the tags are checked again inside the lock, so the
 *   job writes nothing;
 * - a page whose tags did not change is fixed as before.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { approve } from './world.js';
import { PROJECT, retagWorld, type RetagWorld } from './retag-world.js';
import { ROOT } from '../discover/world.js';

vi.setConfig({ testTimeout: 180_000 });

const DESK = 'a113desk';
const D = {
  before: 'a113cul1', // retagged to Polity after the audit, before the fix is asked for
  during: 'a113cul2', // retagged to Polity after the proposal, before it is approved
  steady: 'a113cul3', // never retagged
} as const;
const VALUE = 'Historical Cultural Reference';
const CANON_ROWS: [string, string][] = [
  ['Status', 'Authoritative'],
  ['Continuity Type', 'CANON'],
  ['Continuity', 'Main'],
  ['Inheritance', 'None'],
];

let w: RetagWorld;
const rt = () => w.stack.runtime;
const referenceType = (id: string): string | undefined =>
  (w.repo.live(id) as any).props
    .find((p: any) => p.kind === 'keyValue' && p.title === 'PROPERTIES')
    ?.rows.find((r: any) => r.key === 'Reference Type')?.text;
const finding = (pageId: string) =>
  rt()
    .audits.store.list(PROJECT, { code: ['reference_type_noncanonical'], state: 'open', limit: 500 })
    .findings.find((f) => f.pageId === pageId)!;

beforeAll(async () => {
  w = await retagWorld({
    seed: (world) => {
      const r = world.repo;
      r.seed({ id: DESK, name: '[INDEX] A1-13 Desk', parentId: ROOT });
      const page = (id: string, name: string) => {
        r.seed({ id, name, parentId: DESK, tags: ['CANON', 'Culture'], referenceType: VALUE });
        for (const [k, v] of CANON_ROWS) r.outside.setRow(id, k, v);
      };
      page(D.before, '[BSRC] Menkheti - Culture Reference');
      page(D.during, '[BSRC] Velaran - Culture Reference');
      page(D.steady, '[BSRC] Kanthan Coast - Culture Reference');
    },
  });
  await rt().packs.commands.approve('owner', 'arkona');
  await w.snapshot();
  await rt().referenceTypes.prepare(PROJECT);
  rt().referenceTypes.decide('owner', PROJECT, { value: VALUE, category: 'Culture', action: 'accept' });
  await w.snapshot();
});
afterAll(async () => w?.close());

describe('the reference_type fix and the page’s primary category', () => {
  it('each Culture page has the fix, carrying the category it was found in', () => {
    for (const id of Object.values(D))
      expect(finding(id).fix).toMatchObject({
        kind: 'reference_type',
        args: { facts: { 'Reference Type': 'Culture Reference' }, value: VALUE, category: 'Culture' },
      });
  });

  it('a page retagged from Culture to Polity since the audit: FIX_STALE, nothing proposed', async () => {
    w.repo.res.get(D.before)!.tags = ['CANON', 'Polity'];
    const proposals = rt().policy.proposals.list({ project: PROJECT, limit: 500 }).length;
    await expect(rt().audits.proposeFix('owner', PROJECT, finding(D.before).id, {})).rejects.toMatchObject({
      code: 'FIX_STALE',
    });
    expect(rt().policy.proposals.list({ project: PROJECT, limit: 500 })).toHaveLength(proposals);
    expect(referenceType(D.before)).toBe(VALUE);
  });

  it('a page retagged after the proposal was captured: the tags are checked again in the lock; nothing written', async () => {
    const p = await rt().audits.proposeFix('owner', PROJECT, finding(D.during).id, {});
    expect(p.status).toBe('proposal_captured');
    if (p.status !== 'proposal_captured') return;
    w.repo.res.get(D.during)!.tags = ['CANON', 'Polity'];
    const before = w.stack.mock.calls.length;
    const done = await approve(w, p.proposalId);
    expect(done.job?.status, JSON.stringify(done.job?.lastError)).not.toBe('succeeded');
    // Stopped by the page's check in the lock (step 1), before any write.
    expect(done.state).toBe('conflicted');
    expect(done.job?.lastError).toMatchObject({ code: 'VERSION_CONFLICT', stepNo: 1, label: 'page' });
    expect(w.stack.mock.calls.slice(before).filter((c) => c.method !== 'GET')).toEqual([]);
    expect(referenceType(D.during)).toBe(VALUE);
  });

  it('a page whose tags did not change is fixed as before', async () => {
    const p = await rt().audits.proposeFix('owner', PROJECT, finding(D.steady).id, {});
    expect(p.status).toBe('proposal_captured');
    if (p.status !== 'proposal_captured') return;
    const done = await approve(w, p.proposalId);
    expect(done.job?.status, JSON.stringify(done.job?.lastError)).toBe('succeeded');
    expect(referenceType(D.steady)).toBe('Culture Reference');
  });
});
