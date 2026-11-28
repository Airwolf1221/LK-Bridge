/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed JSON tool results */
/**
 * v3 F13 (ADR 0083, C3) against the mock LegendKeeper (the split world, never fetched): `arkona_split_owner` (its
 * agent at scope `propose`: the proposal holds only the chosen items) with `only`: one destination (with the items it needs) of the plan's several. The chosen destination is made
 * and its section leaves the source; every other destination is not made and its sections stay in the source. `only`
 * without an item a chosen one needs is refused, naming it; leaving destinations out of a split that retires its
 * source is refused.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { approveSplit, split } from '../packs/split-helpers.js';
import { statutesSplit, zahraSplit } from '../packs/split-inputs.js';
import { S, splitWorld, type SplitWorld } from '../packs/split-world.js';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

let w: SplitWorld;
beforeAll(async () => {
  w = await splitWorld();
  await w.snapshot();
});
afterAll(() => w?.close());

type Sel = { planVersion: string; items: { id: string; label: string; dependsOn: string[] }[] };
const closure = (sel: Sel, id: string): string[] => {
  const out = new Set<string>([id]);
  for (let changed = true; changed;) {
    changed = false;
    for (const i of sel.items)
      if (out.has(i.id))
        for (const d of i.dependsOn)
          if (!out.has(d)) {
            out.add(d);
            changed = true;
          }
  }
  return [...out];
};
const named = (name: string) =>
  [...w.repo.res.values()].find((r) => r.deletedAt === null && r.name.includes(name));

describe('arkona_split_owner with only (C3)', () => {
  it('only one destination: it is made, the others are not, and their sections stay in the source', async () => {
    const dry = await split(w, zahraSplit({ dryRun: true }));
    expect(dry.isError, dry.text).toBe(false);
    const sel = dry.body.selection as Sel;
    const bio = sel.items.find((i) => i.label.includes('Biography'))!;
    expect(bio, JSON.stringify(sel.items.map((i) => i.label))).toBeDefined();
    const only = closure(sel, bio.id);
    // `only` without what the Biography needs is refused, naming it (when it needs anything).
    if (only.length > 1) {
      const short = await split(w, zahraSplit({ only: [bio.id], planVersion: sel.planVersion }));
      expect(short.body.error.code).toBe('ITEM_NEEDS');
    }
    const r = await split(w, zahraSplit({ only, planVersion: sel.planVersion }));
    expect(r.isError, r.text).toBe(false);
    // The world's agent is at scope propose: only the chosen items are proposed (the owner still approves them).
    expect(r.body.status, r.text).toBe('proposal_captured');
    expect(String(r.body.summary)).toMatch(/left out by the agent: \d+ items/);
    const proposed = w.stack.runtime.policy.proposals
      .itemsOf(String(r.body.proposalId))!
      .items.map((i) => i.id);
    expect(proposed.length).toBe(only.length);
    const done = await approveSplit(w, String(r.body.proposalId));
    expect(done.job.status, JSON.stringify(done.job.lastError)).toBe('succeeded');
    expect(named('Zahra al-Rashid - Biography')).toBeDefined();
    expect(named('Zahra al-Rashid - Physical & Visual Reference')).toBeUndefined();
    const source = JSON.stringify(w.repo.blocks.get(w.mainOf(S.zahra))!.blocks);
    expect(source).toContain('Wardrobe');
  });

  it('a split that retires its source cannot leave destinations out', async () => {
    const dry = await split(w, statutesSplit({ dryRun: true }));
    expect(dry.isError, dry.text).toBe(false);
    const sel = dry.body.selection as Sel;
    const law = sel.items.find((i) => i.label.includes('Ostrand Statutes'))!;
    const r = await split(w, statutesSplit({ only: closure(sel, law.id), planVersion: sel.planVersion }));
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('SELECTION_WITH_RETIRE');
  });
});
