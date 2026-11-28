/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed JSON tool results */
/**
 * v3 F13 (ADR 0083, C3) against the mock LegendKeeper (the rename world, never fetched): `arkona_rename` at scope
 * `write` with `exclude`. The dry run's items have stable ids and a `planVersion` (the same in two dry runs on the
 * same state); a stale `planVersion` is refused with PLAN_CHANGED, the new plan with it, nothing run; an unknown id is
 * refused; two restatements and a chronology row left out: the rest is done, the left-out items are on the Review card
 * and in the rename's report, with the follow-up call (from: the old name) that plans exactly what is left.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { C, PROJECT, renameWorld, type RenameWorld } from '../packs/rename-world.js';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const NEW = 'Laila al-Khalid';
const OLD = 'Nadira al-Khalid';
const args = { subject: C.nadira, newName: NEW, given: 'Laila', project: 'test' };

let w: RenameWorld;
let writer: Client;
beforeAll(async () => {
  w = await renameWorld();
  writer = await w.stack.connect(w.stack.newToken('f13-rename-writer', 'write').token);
});
afterAll(() => w?.close());

type Sel = {
  planVersion: string;
  items: { id: string; group: string; label: string; dependsOn: string[] }[];
};
const call = (a: Record<string, unknown>) => w.stack.call(writer, 'arkona_rename', { ...args, ...a });

describe('arkona_rename with exclude (C3)', () => {
  let sel: Sel;

  it('two dry runs on the same state: the same item ids and planVersion; review-only occurrences are never items', async () => {
    const a = await call({ dryRun: true });
    const b = await call({ dryRun: true });
    expect(a.isError, a.text).toBe(false);
    sel = a.body.selection as Sel;
    expect((b.body.selection as Sel).planVersion).toBe(sel.planVersion);
    expect((b.body.selection as Sel).items.map((i) => i.id)).toEqual(sel.items.map((i) => i.id));
    expect(sel.items.length).toBeGreaterThan(5);
    const reviewOnly = JSON.stringify(a.body.reviewOnly ?? {});
    for (const i of sel.items) expect(reviewOnly).not.toContain(`"${i.id}"`);
  });

  it('a stale planVersion is refused with PLAN_CHANGED, the new plan with it; an unknown id is refused', async () => {
    const before = w.requests().writes;
    const stale = await call({ exclude: [sel.items[0]!.id], planVersion: 'pv1-000000000000000000000000' });
    expect(stale.isError).toBe(true);
    expect(stale.body.error.code).toBe('PLAN_CHANGED');
    expect(stale.body.error.planVersion).toBe(sel.planVersion);
    const unknown = await call({ exclude: ['restatement:nope'], planVersion: sel.planVersion });
    expect(unknown.body.error.code).toBe('ITEM_UNKNOWN');
    expect(unknown.body.error.message).toContain('restatement:nope');
    const both = await call({
      only: [sel.items[0]!.id],
      exclude: [sel.items[1]!.id],
      planVersion: sel.planVersion,
    });
    expect(both.body.error.code).toBe('INVALID_PARAMS');
    const noVersion = await call({ exclude: [sel.items[0]!.id] });
    expect(noVersion.body.error.code).toBe('PLAN_VERSION_REQUIRED');
    expect(w.requests().writes).toBe(before);
  });

  it('two restatements and a chronology row left out: the rest is done; Review, the report and the follow-up say so', async () => {
    const restatements = sel.items.filter((i) => i.group === 'Textual restatements').slice(0, 2);
    const row = sel.items.find((i) => i.group === 'Chronology')!;
    expect(restatements).toHaveLength(2);
    expect(row).toBeDefined();
    const exclude = [...restatements.map((i) => i.id), row.id];
    const r = await call({ exclude, planVersion: sel.planVersion });
    expect(r.isError, r.text).toBe(false);
    const job = await w.stack.runtime.engine.wait(PROJECT, String(r.body.jobId), 120_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    expect(job.title).toMatch(/left out by the agent: \d+ items?/);
    expect(w.repo.live(C.nadira)!.name).toBe('[BSRC] Laila al-Khalid - Character Core');
    const left = (r.body.leftOut as { items: { id: string }[] }).items.map((i) => i.id);
    for (const id of exclude) expect(left).toContain(id);
    // The Review card.
    let card = w.stack.runtime.review
      .list(PROJECT, { state: 'all', limit: 500 })
      .find((i) => i.jobId === job.id);
    for (let i = 0; i < 100 && !card; i++) {
      await new Promise((res) => setTimeout(res, 20));
      card = w.stack.runtime.review
        .list(PROJECT, { state: 'all', limit: 500 })
        .find((x) => x.jobId === job.id);
    }
    expect(card?.leftOut?.count).toBe(left.length);
    expect(card?.leftOut?.items.map((i) => i.id)).toEqual(expect.arrayContaining(exclude));
    // The rename's report: the left-out items, and the follow-up call that plans exactly what is left.
    const rec = w.stack.runtime.renames!.find(PROJECT, String(r.body.jobId))!;
    const rep = await w.stack.call(writer, 'arkona_rename', { report: rec.id, project: 'test' });
    expect(rep.body.leftOutByAgent.count).toBe(left.length);
    expect(rep.body.leftOutByAgent.followUp).toEqual({
      tool: 'arkona_rename',
      args: { subject: C.nadira, newName: NEW, from: OLD, dryRun: true },
    });
    const follow = await w.stack.call(writer, 'arkona_rename', {
      ...rep.body.leftOutByAgent.followUp.args,
      project: 'test',
    });
    expect(follow.isError, follow.text).toBe(false);
    const fsel = follow.body.selection as Sel;
    expect(fsel.items.filter((i) => i.group === 'Textual restatements')).toHaveLength(2);
    expect(fsel.items.filter((i) => i.group === 'Chronology')).toHaveLength(1);
  });
});
