/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed JSON replies */
/**
 * R4 B21: the Review card fixes F12 reported done (ADR 0081 D2, "Card fixes"), checked on the real review data for a
 * direct create at scope `write` (the compact character package: a Working page made from its template, its seventeen
 * sidebar rows written one request each). test/ui/review.test.tsx renders the same shapes.
 *
 * 1. The created page's sidebar rows collapse into one line: the page's creation is ONE change, its rows listed under
 *    it, and none of its row writes is a change of its own (each is covered by the page's creation).
 * 2. Revert is hidden when there is nothing to revert (`revertible: false`): the card of a job with something to
 *    revert has it (here); test/ui/review.test.tsx checks the card hides it where there is nothing.
 * 3. Revert of a create deletes the Working pages it made that nobody has touched since: the preview says so, and the
 *    revert does it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compactPackage, packWorld, type PackWorld } from '../packs/world.js';
import { PROJECT } from '../tools/helpers.js';

let w: PackWorld;
beforeAll(async () => {
  w = await packWorld({ toolModes: 'seed' });
}, 180_000);
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
let jobId = '';
let pageId = '';

describe('the Review card fixes (R4 B21)', () => {
  beforeAll(async () => {
    const r = await w.call('arkona_create_character', compactPackage({ name: 'Card Fixes' }));
    expect(r.isError, r.text).toBe(false);
    expect(r.body.status, r.text).toBe('written');
    jobId = String(r.body.jobId ?? r.body.job?.id);
    const job = await rt().engine.wait(PROJECT, jobId, 30_000);
    expect(job?.status, JSON.stringify(job?.lastError)).toBe('succeeded');
    pageId = String((r.body.pages as { id?: string }[] | undefined)?.[0]?.id ?? '');
  }, 60_000);

  it('the created page’s sidebar rows collapse into one line: one creation, its rows under it', () => {
    const d = rt().review.detail(PROJECT, jobId)!;
    expect(d.pageChanges).toHaveLength(1);
    const changes = d.pageChanges[0]!.changes;
    // ONE line for the page the job made: the writes to it fold into it (before R4 B21, one line per write: a compact
    // character's seventeen "part of a page the job made (updatePropertyRow)" and more).
    expect(changes, JSON.stringify(changes.map((c) => c.what))).toHaveLength(1);
    const made = changes[0]!;
    expect(made).toMatchObject({
      kind: 'entity',
      what: expect.stringMatching(/^a page the job made/) as unknown,
    });
    expect(made.covers!.writes).toBeGreaterThanOrEqual(16);
    expect(made.covers!.what).toEqual(expect.arrayContaining(['sidebar rows', 'page text']));
    // Its rows, one line each under it, by their keys (the values the job wrote).
    const keys = made.facts!.map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining(['Status', 'Reference Type', 'Race / Species']));
    expect(made.facts!.find((f) => f.key === 'Status')).toMatchObject({ before: null, after: 'Working' });
    // Nothing on the card says a write "is not reverted".
    expect(changes.filter((c) => c.notRevertible)).toEqual([]);
  });

  it('Revert shows on the card of a job with something to revert', () => {
    expect(
      rt()
        .review.list(PROJECT)
        .find((x) => x.jobId === jobId)!.revertible,
    ).toBe(true);
  });

  it('Revert of the create deletes the untouched Working page it made: the preview says so, and the revert does it', async () => {
    const pv = await rt().reverts.preview(PROJECT, jobId);
    expect(pv.eligible.ok, JSON.stringify(pv.eligible)).toBe(true);
    const made = pv.targets.find(
      (t) => t.kind === 'entity' && t.page?.id === pageId && /made|created/.test(t.what),
    );
    expect(made, JSON.stringify(pv.targets.map((t) => [t.kind, t.what, t.state]))).toBeDefined();
    expect(made!.state).toBe('ready');
    expect(made!.detail).toMatch(/the job made, untouched since: deleted \(a copy is kept first\)$/);
    const rv = await rt().reverts.revert('owner', PROJECT, jobId);
    expect(rv.status, JSON.stringify(rv)).toBe('submitted');
    if (rv.status !== 'submitted') return;
    const back = await rt().engine.wait(PROJECT, rv.revertJobId, 30_000);
    expect(back?.status, JSON.stringify(back?.lastError)).toBe('succeeded');
    const page = w.repo.live(pageId);
    expect(page === undefined || typeof page.deletedAt === 'string').toBe(true);
  });
});
