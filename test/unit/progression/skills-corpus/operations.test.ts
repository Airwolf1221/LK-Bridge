import { expect, it } from 'vitest';
import { skillCommand } from '../../../../src/progression/core/skill-ledger.js';
import { MemorySkillStore, type StoredSkillProjection } from '../../../../src/progression/skills/store.js';
import { canonicalJson } from '../../../../src/progression/core/values.js';
import { fixture, graphs, runScenario, manifest } from './corpus.js';

it.each(manifest.fixtures)('replays and operates $id at every checkpoint', ({ id }) => {
  expect(runScenario(id).events).toBeGreaterThan(0);
});
const create = skillCommand(fixture('S2').ledger[0]!);
const action = { ...create, expectedHead: undefined, body: { type: 'time.elapse' as const } };
function writer() {
  const store = new MemorySkillStore(graphs);
  return store.character('subject-a');
}
it('A8 retries a dropped acknowledgement exactly once and rejects a changed payload', () => {
  const ch = writer();
  function dropped() {
    ch.commit(create, null);
    throw Error('ack lost');
  }
  expect(dropped).toThrow('ack lost');
  const { head } = ch.read();
  expect(ch.commit(create, null)).toEqual({ head, appended: false });
  expect(() => ch.commit({ ...create, source: 'other-source' }, null)).toThrow('CONFLICT');
  expect(ch.ledger()).toHaveLength(1);
});
it('A8 serialises two writers at one head and replans the stale request', async () => {
  const ch = writer();
  ch.commit(create, null);
  const { head } = ch.read();
  const plans = ['writer-a', 'writer-b'].map((eventId) => ch.dryRun({ ...action, eventId }));
  const results = await Promise.allSettled(
    plans.map((p) => Promise.resolve().then(() => ch.commit(p.event, head))),
  );
  expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  const loser = results.findIndex((r) => r.status === 'rejected');
  expect(results[loser]).toMatchObject({ reason: new Error('CONFLICT') });
  const retry = ch.validate({ ...action, eventId: plans[loser]!.event.eventId });
  expect(retry.ok).toBe(true);
  expect(ch.commit(retry.event, ch.read().head).appended).toBe(true);
  expect(ch.ledger()).toHaveLength(3);
  expect(ch.readback().matches).toBe(true);
});
it('A8 repairs a partially written projection without a second grant or ledger edit', () => {
  const cache = new Map<string, StoredSkillProjection>();
  const ch = new MemorySkillStore(graphs, cache).character('subject-b');
  ch.commit(create, null);
  const before = ch.readback().stored!;
  const plan = ch.validate({
    ...action,
    eventId: 'award',
    body: { type: 'xp.award', B: '121', C: '1', N: '0' },
  });
  ch.commit(plan.event, ch.read().head);
  const ledger = ch.ledger();
  cache.set('subject-b', {
    head: ch.read().head,
    data: { ...ch.readback().stored!, balances: before.balances },
  });
  expect(ch.readback()).toMatchObject({
    matches: false,
    stored: { xp: { level: 2n }, balances: { ordinary: { unspent: 3n } } },
    observed: { balances: { ordinary: { unspent: 4n } } },
  });
  expect(ch.reconcile().matches).toBe(true);
  expect(ch.reconcile().matches).toBe(true);
  expect(ch.ledger()).toEqual(ledger);
});
it('A9 keeps hidden offers and undisclosed criteria out of holder and search projections', () => {
  const ch = writer();
  ch.commit(create, null);
  const plan = ch.validate({
    ...action,
    eventId: 'private-proof',
    source: 'private-source',
    body: { type: 'qualification.set', fact: { kind: 'discipline', id: 'criterion-p' }, status: 'present' },
  });
  ch.commit(plan.event, ch.read().head);
  expect(canonicalJson(ch.authorView())).toContain('criterion-p');
  for (const surface of [ch.holderView(), ch.holderSearch()]) {
    const output = canonicalJson(surface);
    for (const hidden of [
      'criterion-p',
      'private-proof',
      'private-source',
      'purchasePredicates',
      'continuingPredicates',
      'applicability',
      'eligibilityReasons',
      'phase-a',
      'action-c',
      'hiddenOffer',
      'grid-p',
    ])
      expect(output).not.toContain(hidden);
    expect(output).toContain('grid-a');
  }
});
it('returns explicit refusals with no effects, including a second reset in the same life', () => {
  const ch = writer();
  for (const record of fixture('S4').ledger) ch.commit(skillCommand(record), ch.read().head);
  const prior = ch.read();
  const result = ch.dryRun({
    ...action,
    eventId: 'second-reset',
    body: { type: 'reset.mortal', classId: 'track-c' },
  });
  expect(result).toMatchObject({ ok: false, reasons: ['MORTAL_RESET_UNAVAILABLE'] });
  expect(result.diff.before).toEqual(result.diff.after);
  expect(ch.read()).toEqual(prior);
});
