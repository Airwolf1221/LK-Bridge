import { describe, it, expect } from 'vitest';
import { appendSkill, emptyLedger, replaySkills } from '../../../src/progression/core/skill-ledger.js';
import { defineRules, ruleRegistry, skillsV1 } from '../../../src/progression/core/skill-rules.js';
import { project } from '../../../src/progression/core/skill-resources.js';
import { SCALE } from '../../../src/progression/core/fixed.js';
import type { SkillEvent } from '../../../src/progression/core/skill-events.js';
import { fixture } from './skills-fixture.js';

describe('A8 core', () => {
  it('reads a single trajectory across seven slices and distinct sub-grid events', () => {
    function run(sliced: boolean) {
      const f = fixture(true, 'elven');
      f.send({ type: 'environment.set', environment: { synthetic: true } });
      f.send({ type: 'resource.spend', pool: 'ap', amount: '145' });
      f.send({ type: 'resource.spend', pool: 'sta', amount: '200' });
      const times = sliced ? [300n, 1100n, 2033n, 2050n, 4321n, 7600n, 10000n] : [10000n];
      for (const t of [...times, 2040n, 2060n].sort((a, b) => (a < b ? -1 : 1))) {
        if (t === 2040n || t === 2060n) {
          const a = f.state.pools.ap,
            projected = project('ap', a, t);
          f.send({ type: 'activity.set', casting: t === 2040n, strenuous: false }, t);
          expect(f.state.pools.ap.time).toBe(t);
          expect(f.state.pools.ap.value).toBe(projected.value);
          expect(f.state.pools.ap.paused).toBe(t === 2040n);
        } else {
          const before = f.state.pools;
          f.send({ type: 'time.elapse' }, t);
          project('ap', f.state.pools.ap, t);
          expect(f.state.pools).toEqual(before);
        }
      }
      expect(f.state.pools.sta.time).toBe(0n);
      expect(replaySkills(JSON.parse(JSON.stringify(f.snap.events)) as typeof f.snap.events)).toEqual(f.snap);
      return {
        state: f.state,
        ap: project('ap', f.state.pools.ap, 10000n),
        sta: project('sta', f.state.pools.sta, 10000n),
      };
    }
    expect(run(true)).toEqual(run(false));
  });
  it('preserves same-millisecond ledger order', () => {
    const f = fixture(true);
    f.send({ type: 'resource.spend', pool: 'ap', amount: '10' }, 1000n);
    f.send({ type: 'activity.set', casting: true, strenuous: false }, 1000n);
    expect(f.state.pools.ap).toMatchObject({ time: 1000n, value: 140n * SCALE, paused: true });
    expect(replaySkills(f.snap.events)).toEqual(f.snap);
  });
  it('refuses G when awakening order changes retained XP', () => {
    const capped = fixture();
    capped.level(100n);
    const reward = { type: 'xp.award', B: '12100', C: '1', N: '0' } as const;
    capped.send(reward);
    const id = capped.snap.events.at(-1)!.eventId;
    expect(() => capped.send({ type: 'soul.manifest' }, 0n, { orderUnknownWith: [id] })).toThrow(
      'ORDER_UNRESOLVED',
    );
    capped.send({ type: 'soul.manifest' });
    const awakened = fixture();
    awakened.level(100n);
    awakened.send({ type: 'soul.manifest' });
    awakened.send(reward);
    expect([capped.state.xp.level, awakened.state.xp.level]).toEqual([100n, 101n]);
  });
  it('selects the attested curve for H and refuses unknown ordering', () => {
    const f = fixture(true);
    f.xp(121n);
    expect(() => f.send({ type: 'ascension.begin' }, 0n, { orderUnknownWith: ['e1'] })).toThrow(
      'ORDER_UNRESOLVED',
    );
    f.send({ type: 'ascension.begin' });
    const g = fixture(true);
    g.send({ type: 'ascension.begin' });
    g.xp(121n);
    expect(f.state.xp).toMatchObject({ level: 2n, p: { n: 0n, d: 1n } });
    expect(g.state.xp).toMatchObject({ level: 1n, p: { n: 121n, d: 3075n } });
    expect(replaySkills(g.snap.events)).toEqual(g.snap);
  });
  it('accepts commuting events and refuses a missing dependency', () => {
    const f = fixture();
    f.xp(1n);
    f.send({ type: 'soul.manifest' }, 0n, { orderUnknownWith: ['e1'] });
    expect(() => f.send({ type: 'time.elapse' }, 1n, { orderUnknownWith: ['missing'] })).toThrow(
      'ORDER_UNRESOLVED',
    );
    expect(replaySkills(f.snap.events)).toEqual(f.snap);
  });
  it('pins each rule version and rejects collisions, bad heads and altered rules', () => {
    const second = defineRules('fixture-v2', { ...skillsV1, xp: { ...skillsV1.xp, mortalOffset: 20n } });
    const resolve = ruleRegistry(skillsV1, second);
    expect(Object.isFrozen(skillsV1.recovery.knots)).toBe(true);
    const event: SkillEvent = {
      eventId: 'a',
      source: 'fixture',
      at: '0',
      ruleVersion: 'skills-v1',
      body: { type: 'character.create', race: 'human', soul: false },
    };
    let s = appendSkill(emptyLedger(), event, resolve);
    const award: SkillEvent = {
      ...event,
      eventId: 'b',
      body: { type: 'xp.award', B: '121', C: '1', N: '0' },
    };
    s = appendSkill(s, award, resolve);
    s = appendSkill(s, { ...award, eventId: 'c', ruleVersion: second.version }, resolve);
    expect(s.state?.xp).toEqual({ level: 2n, regime: 'mortal', p: { n: 1n, d: 4n } });
    expect(appendSkill(s, award, resolve)).toBe(s);
    expect(() => appendSkill(s, { ...award, body: { ...event.body } }, resolve)).toThrow('CONFLICT');
    expect(replaySkills([...s.events, s.events[1]!], resolve)).toEqual(s);
    expect(() => replaySkills(s.events)).toThrow('unknown rule version');
    expect(() =>
      replaySkills(s.events, ruleRegistry(skillsV1, defineRules(second.version, skillsV1))),
    ).toThrow('rule digest mismatch');
    const last = s.events.at(-1)!;
    expect(() => replaySkills([...s.events.slice(0, -1), { ...last, prevHash: null }], resolve)).toThrow(
      'stale previous hash',
    );
    expect(() =>
      replaySkills([...s.events.slice(0, -1), { ...last, stateDigest: 'wrong' }], resolve),
    ).toThrow('record digest mismatch');
  });
});
