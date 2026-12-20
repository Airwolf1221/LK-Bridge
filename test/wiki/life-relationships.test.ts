import { expect, it, afterEach, beforeEach } from 'vitest';
import { WikiService } from '../../src/wiki/service.js';
import { compareLives } from '../../src/wiki/life-relationships.js';
import { entityPage, readDate, relationshipsTab } from '../../src/wiki/reader.js';
import { buildReaderWorld } from './reader-world.js';
import { addLifeWorld } from './life-world.js';

const W = 'arkona';
let svc: WikiService;
let x: ReturnType<typeof addLifeWorld>;
beforeEach(() => {
  svc = WikiService.open(':memory:', { liveChecks: false });
  buildReaderWorld(svc, W);
  x = addLifeWorld(svc, W);
});
afterEach(() => svc.close());

it('P-07 compares all lives in recorded order, preserving ended phases, their sources and the gap', () => {
  const { lives, person } = compareLives(svc, W, x.person);
  expect(lives.map((l) => [l.ordinal, l.name, l.born, l.died])).toEqual([
    [1, 'Yue Bailu', '5A 811', '5A 849'],
    [2, 'Tamamo-no-Mae', '5A 852', '5A 900'],
    [3, 'Tamamo', '5A 902', null],
  ]);
  expect(person.description).toBe('Keeper of the three seals.');
  expect(lives.map((l) => l.description)).toEqual([
    'Captain of the river guard.',
    'An envoy at the winter court.',
    'Warden of the eastern gate.',
  ]);
  expect(lives.map((l) => l.portrait?.uid)).toEqual([x.picture, undefined, undefined]);
  expect(lives[0]?.personality?.passage).toBe('She trusts her brother with the keys.');
  expect(lives[0]?.personality?.href).toContain('#' + x.passage);
  expect(lives[1]?.personality?.passage).toBe('She keeps her own counsel.');
  expect(lives[2]?.personality).toBeNull();
  const phases = lives.map((l) => l.relationships.find((r) => r.uid === x.bond)!.phases);
  expect(phases.map((ps) => ps.map((p) => p.phase))).toEqual([
    ['Shared command'],
    ['Estranged'],
    ['Truce', 'Joint command'],
  ]);
  expect(phases[0]![0]?.source).toContain('#' + x.source);
  expect(phases[0]![0]?.between).toEqual({ from: '5A 846', to: '5A 862' });
});

it('P-07 leaves a person-wide tie on the person and excludes an out-of-period portrait', () => {
  svc.edit(W, { author: 'importer' }, [
    { op: 'create_entity', ref: '$rel', type: 'relationship', name: 'Seal bearers' },
    { op: 'link', from: '$rel', property: 'participant', to: x.person, role: 'keeper' },
    {
      op: 'set_fact',
      subject: x.picture,
      property: 'period',
      value: { text: 'Late' },
      start: readDate(svc, W, '5A 900').spec,
    },
  ]);
  const data = compareLives(svc, W, x.person);
  expect(data.person.relationships.map((r) => r.name)).toEqual(['Seal bearers']);
  expect(
    data.lives.every((l) => !l.portrait && l.relationships.every((r) => r.name !== 'Seal bearers')),
  ).toBe(true);
});

it('P-09 follows the open life only, with dated roles, one council and an explained possible participant', () => {
  const date = readDate(svc, W, '5A 920');
  expect(entityPage(svc, W, x.person, date, { onPerson: true }).generated.map((t) => t.key)).toContain(
    'relationships',
  );
  const read = (when: string, life = x.third) =>
    relationshipsTab(svc, W, x.person, readDate(svc, W, when), life).relationships;
  expect(read('5A 920', x.first)).toEqual([]);
  expect(read('5A 840', x.first)[0]?.participants.map((p) => p.role)).toEqual(['brother', 'sister']);
  expect(read('5A 920')[0]?.phases.map((p) => p.phase)).toEqual(['Truce']);
  expect(read('5A 931')[0]?.phases.map((p) => p.phase)).toEqual(['Joint command']);
  const groups = read('5A 920');
  expect(groups.map((g) => g.uid)).toEqual([x.bond, x.council]);
  expect(groups[1]?.participants).toHaveLength(6);
  const speaker = groups[1]?.participants.find((p) => p.role === 'speaker');
  expect(speaker?.truth).toBe('possibly');
  expect(speaker?.reason).toContain('unknown after 5A 919');
  expect(relationshipsTab(svc, W, x.brother, date).relationships.map((g) => g.name)).toContain(
    'The eastern watch',
  );
  expect(() => read('5A 920', x.brother)).toThrow(/Choose a life/);
});
