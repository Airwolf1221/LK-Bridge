/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- parsed JSON replies in tests */
/**
 * R4 A1-12 (ADR 0067, H4): a decision over a filter ("Approve all matching", "Reject all conflicted") is refused with
 * `PROPOSALS_CHANGED` when the SET changed since the owner confirmed it, not only its count. The list gives the digest
 * of every id the filter matches (the set behind `total`); the dashboard sends it back, and the route compares it with
 * the set it would decide now. One proposal leaving and another arriving keeps the count but changes the digest, so the
 * owner never approves a proposal they were not shown. A request without the digest is refused, naming it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LkModel } from '../jobs/lk-model.js';
import { PROJECT, startAdminStack, type AdminStack } from './helpers.js';
import { systemClock } from '../../src/lk/index.js';

const model = new LkModel(() => systemClock.now());
model.seedResource('res1', {
  name: 'Kingdom',
  blocks: [{ kind: 'paragraph', content: [{ text: 'Hello' }] }],
});

let stack: AdminStack;
beforeAll(async () => {
  stack = await startAdminStack({ respond: model.respond });
});
afterAll(() => stack.close());

/** A pending proposal by the `Digester` profile, through the MCP tool `tool`. */
async function propose(tool: string, text: string): Promise<string> {
  const label = 'Digester';
  const profile =
    stack.policy.store.getProfileByLabel(label) ??
    stack.policy.commands.createProfile('owner', { label, kind: 'claude', scope: 'propose' });
  const pat = stack.services.pats.create({ name: `${label}-${Math.random()}`, profileId: profile.id });
  const r = await stack.runtime.engine.run(
    'replaceDocumentBlocks',
    {
      path: { resourceId: 'res1', documentId: 'd_res1' },
      body: { blocks: [{ kind: 'paragraph', content: [{ text }] }] },
    },
    {
      project: PROJECT,
      origin: { kind: 'mcp', tool, principal: { principalId: pat.pat.id, profile: label, label } },
    },
  );
  expect(r.status).toBe('proposal_captured');
  return (r as { proposalId: string }).proposalId;
}

const stateOf = (id: string) => stack.policy.proposals.get(id)!.state;

describe('R4 A1-12: a decision over a filter compares the proposals, not their count', () => {
  it('refuses a swapped set of the same size, and a request without the digest; decides the set it was shown', async () => {
    const tool = 'r4_a1_12_tool';
    const a = await propose(tool, 'a');
    const b = await propose(tool, 'b');
    const list = await stack.get(`/api/admin/proposals?group=pending&tool=${tool}`);
    expect(list.json.total).toBe(2);
    const shown = list.json.digest;

    // One proposal leaves (rejected elsewhere) and another arrives: still two, but not the two the owner saw.
    expect((await stack.post(`/api/admin/proposals/${a}/reject`, {})).status).toBe(200);
    const c = await propose(tool, 'c');

    // A request that names only the count is refused, naming the digest: it could approve `c`, never shown.
    const countOnly = await stack.post('/api/admin/proposals/bulk-matching', {
      action: 'approve',
      filter: { group: 'pending', tool },
      expect: 2,
      confirm: true,
    });
    expect([countOnly.status, countOnly.json.error?.code], countOnly.text).toEqual([400, 'INVALID_INPUT']);
    expect(countOnly.json.error.message).toMatch(/digest/);
    expect([stateOf(b), stateOf(c)]).toEqual(['pending', 'pending']);

    // The digest of the set the owner was shown: refused, the set changed; nothing decided.
    expect(typeof shown).toBe('string');
    const stale = await stack.post('/api/admin/proposals/bulk-matching', {
      action: 'approve',
      filter: { group: 'pending', tool },
      expect: 2,
      digest: shown,
      confirm: true,
    });
    expect([stale.status, stale.json.error?.code], stale.text).toEqual([409, 'PROPOSALS_CHANGED']);
    expect(stale.json.error.message).toMatch(/not the same/);
    expect([stateOf(b), stateOf(c)]).toEqual(['pending', 'pending']);

    // Looking again gives the new set's digest, and that decision goes through.
    const again = await stack.get(`/api/admin/proposals?group=pending&tool=${tool}`);
    expect(again.json.total).toBe(2);
    expect(again.json.digest).not.toBe(shown);
    const r = await stack.post('/api/admin/proposals/bulk-matching', {
      action: 'reject',
      filter: { group: 'pending', tool },
      expect: 2,
      digest: again.json.digest,
      confirm: true,
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json.results.map((x: any) => x.id).sort()).toEqual([b, c].sort());
    expect([stateOf(b), stateOf(c)]).toEqual(['rejected', 'rejected']);
  });

  it('gives the same digest for the same set, whatever the page shown', async () => {
    const tool = 'r4_a1_12_paged';
    for (const t of ['p1', 'p2', 'p3']) await propose(tool, t);
    const one = await stack.get(`/api/admin/proposals?group=pending&tool=${tool}&limit=1`);
    const all = await stack.get(`/api/admin/proposals?group=pending&tool=${tool}&limit=50`);
    expect(one.json.proposals).toHaveLength(1);
    expect([one.json.total, all.json.total]).toEqual([3, 3]);
    expect(one.json.digest).toBe(all.json.digest);
  });
});
