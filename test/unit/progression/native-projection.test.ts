import { expect, it } from 'vitest';
import { nativeFields } from '../../../src/progression/adapter/projection.js';
import { skillsV1 } from '../../../src/progression/core/skill-rules.js';
import { graphRegistry } from '../../../src/progression/skills/definitions.js';
import { skillProjection } from '../../../src/progression/skills/views.js';
import { fixture } from './skills-fixture.js';

it('groups both XP amounts on a high divine level', () => {
  const character = fixture(true);
  character.send({ type: 'ascension.begin' });
  character.level(499n);
  character.xp(12345n);

  const projection = skillProjection(character.snap, [], graphRegistry(), skillsV1);
  expect(nativeFields(projection, [], skillsV1)).toMatchObject({
    Level: '499',
    Progress: '12,345 / 673,488,346 XP',
    'box/Progress': '12,345 / 673,488,346 XP',
  });
});

it('refuses a non-integral mortal XP amount instead of truncating it', () => {
  const view = skillProjection(fixture().snap, [], graphRegistry(), skillsV1)!;
  const impossible = { ...view, xp: { ...view.xp, p: { n: 1n, d: 2n } } };

  expect(() => nativeFields(impossible, [], skillsV1)).toThrow('NON_INTEGRAL_MORTAL_XP_PROGRESS');
});
