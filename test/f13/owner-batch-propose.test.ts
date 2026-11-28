/**
 * v3 F13 (ADR 0083, C1): the batch form at scope `propose` is ONE proposal with an item per owner (each named by its
 * key), and the batch's cost on the mock, as the tool's description states it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { O, ownerText, ownersWorld, PROJECT, type OwnersWorld } from '../packs/owners-world.js';

vi.setConfig({ testTimeout: 300_000 });

let w: OwnersWorld;
let wr: OwnersWorld;
beforeAll(async () => {
  w = await ownersWorld();
  wr = await ownersWorld({ toolModes: 'seed' });
});
afterAll(async () => {
  await w?.close();
  await wr?.close();
});

const owner = (name: string, over: Record<string, unknown> = {}) => ({
  type: 'Institution',
  name,
  descriptor: 'Institution Reference',
  home: 'Salahad Institutions',
  status: 'authoritative',
  referenceType: 'Institution Reference',
  scope: 'An institution',
  temporalScope: '4A 100 - 4A 300',
  markdown: ownerText(`${name}, an institution of the batch.`),
  ...over,
});

describe('at scope propose (C1)', () => {
  it('ONE proposal, an item per owner, each named by its key; approved item by item', async () => {
    const r = await w.call('arkona_create_owner', {
      owners: [owner('Salahad Wardens', { key: 'wardens' }), owner('Salahad Tanners', { key: 'tanners' })],
      project: 'test',
    });
    expect(r.body.status, r.text).toBe('proposal_captured');
    const id = String(r.body.proposalId);
    const items = w.stack.runtime.policy.proposals.itemsOf(id)!.items;
    const owners = items.filter((i) => i.kind === 'new_owner');
    expect(owners.map((i) => i.label.split(':')[0])).toEqual(['wardens', 'tanners']);
    // Leave the tanners out: only the wardens are made.
    const tanners = owners.find((i) => i.label.startsWith('tanners'))!;
    const keep = items.filter((i) => i.id !== tanners.id).map((i) => i.id);
    const p0 = w.stack.runtime.policy.proposals.get(id)!;
    if (p0.requiresCanonicalApproval)
      await w.stack.runtime.policy.commands.approveAsCanon('owner', id, { items: keep });
    else await w.stack.runtime.policy.commands.approve('owner', id, { items: keep });
    const jobId = w.stack.runtime.policy.proposals.get(id)!.jobId!;
    const job = await w.stack.runtime.engine.wait(PROJECT, jobId, 60_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    const names = w.repo.children(O.salahadInstitutions).map((x) => x.name);
    expect(names).toContain('[BSRC] Salahad Wardens - Institution Reference');
    expect(names).not.toContain('[BSRC] Salahad Tanners - Institution Reference');
  });
});

const count = (lines: string[]): [number, number] => [
  lines.filter((l) => l.startsWith('GET')).length,
  lines.filter((l) => !l.startsWith('GET')).length,
];

it('the cost the description states, measured on the mock (scope write)', async () => {
  const got: Record<string, [number, number]> = {};
  for (const n of [5, 25]) {
    const a = wr.seen.length;
    const r = await wr.call('arkona_create_owner', {
      owners: Array.from({ length: n }, (_, i) => owner(`Cost ${n} Owner ${String(i + 1).padStart(2, '0')}`)),
      project: 'test',
    });
    expect(r.isError, r.text).toBe(false);
    const job = await wr.stack.runtime.engine.wait(PROJECT, String(r.body.jobId), 120_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    got[`${n} owners`] = count(wr.seen.slice(a));
  }
  // Per owner filed in an existing index: its page from the template, nine sidebar rows (one write each), its tags,
  // text and Last Major Revision, and its read-back; the batch's own check, governance and re-checks once.
  expect(got).toEqual({ '5 owners': [73, 65], '25 owners': [333, 325] });
});
