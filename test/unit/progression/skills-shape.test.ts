import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { SCALE } from '../../../src/progression/core/fixed.js';
import { appendSkill, emptyLedger, replaySkills } from '../../../src/progression/core/skill-ledger.js';
import type { SkillEvent } from '../../../src/progression/core/skill-events.js';
import { curveB, project } from '../../../src/progression/core/skill-resources.js';
import { defineRules, ruleRegistry, skillsV1 } from '../../../src/progression/core/skill-rules.js';

const shape = skillsV1.recovery.shape;
function recalibrate(coefficients: readonly [bigint, bigint], power: bigint, root: bigint) {
  return defineRules('skills-test-shape', {
    ...skillsV1,
    recovery: {
      ...skillsV1.recovery,
      shape: { smoothing: { kind: 'smoothstep', coefficients }, rising: { power, root } },
    },
  });
}
const changed = recalibrate([2n, -1n], 1n, 2n);

it('curve B takes each part of the shape from the supplied revision', () => {
  const p = SCALE / 8n,
    baseline = curveB(p, skillsV1);
  for (const rule of [
    recalibrate([2n, -1n], 3n, 5n),
    recalibrate(shape.smoothing.coefficients, 1n, 2n),
    changed,
  ])
    expect(curveB(p, rule)).not.toBe(baseline);
});
it('replays a change of shape at the boundary between independently integrated segments', () => {
  const resolve = ruleRegistry(skillsV1, changed);
  let snap = emptyLedger();
  const send = (body: SkillEvent['body'], at: string, version = skillsV1.version) => {
    snap = appendSkill(
      snap,
      { source: 'fixture', eventId: String(snap.events.length), at, ruleVersion: version, body },
      resolve,
    );
  };
  send({ type: 'character.create', race: 'human', soul: true }, '0');
  send({ type: 'environment.set', environment: { synthetic: true } }, '0');
  send({ type: 'resource.spend', pool: 'ap', amount: '130' }, '0');
  const start = structuredClone(snap.state!.pools.ap);
  const first = project('ap', start, 1025n, resolve);
  const second = project(
    'ap',
    { ...start, time: 1025n, value: first.value, ruleVersion: changed.version },
    2110n,
    resolve,
  );
  expect(second.value).not.toBe(project('ap', start, 2110n, resolve).value);
  send({ type: 'time.elapse' }, '1025', changed.version);
  expect(snap.state!.pools.ap).toMatchObject({
    time: 1025n,
    value: first.value,
    ruleVersion: changed.version,
  });
  send({ type: 'resource.spend', pool: 'ap', amount: '1' }, '2110', changed.version);
  expect(snap.state!.pools.ap.value).toBe(second.value - SCALE);
  expect(replaySkills(snap.events, resolve)).toEqual(snap);
});
it('keeps smoothstep coefficients and the rising exponent out of the resource implementation', () => {
  const source = readFileSync(
    new URL('../../../src/progression/core/skill-resources.ts', import.meta.url),
    'utf8',
  );
  expect(source).not.toMatch(/threeFifths|\b0?\.6\b|\b3n?\s*\/\s*5n?\b|\b(?:power|root)\s*:\s*[35]n?\b/);
  const curve = source.slice(
    source.indexOf('export function curveB'),
    source.indexOf('export function apStep'),
  );
  expect(curve).not.toMatch(/\b[235]n?\b/);
  expect(source).not.toMatch(/\b3n\s*\*\s*SCALE\s*-\s*2n|\*\*\s*3n/);
});
