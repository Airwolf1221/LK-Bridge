import { appendSkill, emptyLedger } from '../../../src/progression/core/skill-ledger.js';
import type { SkillEvent } from '../../../src/progression/core/skill-events.js';
import { interval } from '../../../src/progression/core/skill-xp.js';
import { skillsV1 } from '../../../src/progression/core/skill-rules.js';

export function fixture(soul = false, race = 'human') {
  let snap = emptyLedger();
  const send = (body: SkillEvent['body'], at = snap.state?.now ?? 0n, extra: Partial<SkillEvent> = {}) => {
    snap = appendSkill(snap, {
      eventId: 'e' + snap.events.length,
      ruleVersion: 'skills-v1',
      source: 'fixture',
      at: String(at),
      body,
      ...extra,
    });
    return snap.state!;
  };
  send({ type: 'character.create', race, soul });
  return {
    send,
    get state() {
      return snap.state!;
    },
    get snap() {
      return snap;
    },
    xp: (n: bigint) => send({ type: 'xp.award', B: String(n), C: '1', N: '0' }),
    level: (target: bigint) => {
      const { level, regime, p } = snap.state!.xp;
      if (p.n !== 0n) throw new Error('fixture requires an interval boundary');
      let sum = 0n;
      for (let l = level; l < target; l++) sum += interval(l, regime, skillsV1);
      return send({ type: 'xp.award', B: String(sum), C: '1', N: '0' });
    },
  };
}
