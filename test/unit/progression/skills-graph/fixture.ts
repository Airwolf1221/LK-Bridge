import type { SkillEvent } from '../../../../src/progression/core/skill-events.js';
import { appendSkill, emptyLedger, replaySkills } from '../../../../src/progression/core/skill-ledger.js';
import { skillsV1 } from '../../../../src/progression/core/skill-rules.js';
import { interval } from '../../../../src/progression/core/skill-xp.js';
import {
  graphRegistry,
  loadGraph,
  type Fact,
  type Graph,
  type GraphInput,
  type Effect,
} from '../../../../src/progression/skills/definitions.js';
import { graphView } from '../../../../src/progression/skills/state.js';
import { skillEffectProvider } from '../../../../src/progression/skills/effects.js';

export const pillar: Fact = { kind: 'pillar', id: 'step-a' };
export const stage: Fact = { kind: 'stage', id: 'phase-a' };
export const faculty: Fact = { kind: 'faculty', id: 'sense-a' };
export const technique: Fact = { kind: 'ability', id: 'action-a' };
export const feat: Fact = { kind: 'achievement', id: 'feat-a' };
export const domain = (id: string): Fact => ({ kind: 'domain', id });
export const ref = ({ graphId, version, digest }: Graph) => ({ graphId, version, digest });
export function fx(target: Effect['target'], value = '1', extra: Partial<Effect> = {}): Effect {
  return { target, value, kind: 'flat', stackGroup: 'skill', applicability: [], ...extra };
}
export function node(
  nodeId: string,
  extra: Partial<GraphInput['nodes'][number]> = {},
): GraphInput['nodes'][number] {
  return {
    nodeId,
    category: 'minor',
    price: '1',
    transit: true,
    purchasePredicates: [],
    continuingPredicates: [],
    effects: [],
    ...extra,
  };
}
export const entry: GraphInput['roots'][number] = {
  rootId: 'entry',
  mode: 'continuing',
  qualification: { type: 'class', classId: 'track-a' },
};
export const centre: GraphInput['roots'][number] = {
  rootId: 'centre',
  mode: 'continuing',
  qualification: { type: 'centre', adeptClass: 'track-c', firstPillar: pillar.id },
};
export const tree: GraphInput['roots'][number] = {
  rootId: 'entry',
  mode: 'continuing',
  qualification: { type: 'tree' },
};
export const grant = fx({ type: 'grant', abilityId: technique.id });
export const improvement = fx({
  type: 'improvement',
  abilityIds: [technique.id, 'action-b'],
  change: 'mode',
  evolution: { outcome: 'additional-mode', abilityId: 'action-c' },
});
export function definition(extra: Partial<GraphInput> = {}): GraphInput {
  return {
    graphId: 'grid-a',
    version: 'v1',
    currency: 'ordinary',
    kind: 'combat',
    roots: [entry],
    nodes: [node('a', { effects: [grant] })],
    edges: [['entry', 'a']],
    ...extra,
  };
}
export const main = loadGraph(
  definition({
    roots: [entry, centre],
    nodes: [
      node('a', { price: '2', effects: [fx('END', '2')] }),
      node('b', { category: 'improvement', effects: [improvement] }),
      node('c', { effects: [fx('SKL_HP', '9', { applicability: [pillar] }), fx('AGI', '2')] }),
      node('d'),
      node('e', { purchasePredicates: [faculty] }),
      node('f', { effects: [grant] }),
      node('m', {
        category: 'mastery',
        transit: false,
        mastery: {
          qualifiers: ['b', 'd'],
          options: [
            { id: 'one', effect: fx('STR', '2') },
            { id: 'two', effect: fx('INT', '2') },
          ],
        },
      }),
      node('s', { category: 'system', transit: false }),
      node('t', { category: 'system', transit: false }),
    ],
    edges: [
      ['entry', 'a'],
      ['a', 'b'],
      ['b', 'd'],
      ['centre', 'c'],
      ['c', 'd'],
      ['d', 'e'],
      ['b', 'f'],
    ],
  }),
);
export const race = loadGraph(
  definition({
    kind: 'racial',
    graphId: 'grid-r',
    currency: 'racial',
    raceId: 'line-a',
    roots: [{ rootId: 'entry', mode: 'continuing', qualification: { type: 'fact', fact: stage } }],
    nodes: [node('a', { continuingPredicates: [stage], effects: [fx('STR', '2')] })],
  }),
);
export const condition = loadGraph(
  definition({
    kind: 'condition',
    graphId: 'grid-c',
    currency: 'racial',
    conditionId: 'state-a',
    roots: [tree],
  }),
);
export const asc = loadGraph(
  definition({
    kind: 'ascendant',
    graphId: 'grid-u',
    currency: 'ascendant',
    achievement: { mode: 'continuing', id: feat.id },
    roots: [tree],
    nodes: [node('a', { effects: [grant] }), node('b')],
    edges: [
      ['entry', 'a'],
      ['a', 'b'],
    ],
  }),
);
export function divine(id: string, domains: string[] = []) {
  return loadGraph(
    definition({
      kind: 'divine',
      currency: 'divine',
      graphId: id,
      domains,
      roots: [tree],
      nodes: [
        node('a', { price: '50', effects: [fx('SKL_STA', '4')] }),
        node('b', { price: '100' }),
        node('j', { price: '1', domains: ['field-a', 'field-b'] }),
      ],
      edges: [
        ['entry', 'a'],
        ['entry', 'b'],
        ['entry', 'j'],
      ],
    }),
  );
}
export function world(graphs: Graph[] = [main, race, condition, asc], classId = 'track-a') {
  const resolve = graphRegistry(...graphs);
  let snap = emptyLedger();
  function send(body: SkillEvent['body'], overrides: Partial<SkillEvent> = {}) {
    snap = appendSkill(
      snap,
      {
        eventId: 'e' + snap.events.length,
        at: '0',
        source: 'synthetic-owner',
        ruleVersion: skillsV1.version,
        body,
        ...overrides,
      },
      undefined,
      resolve,
    );
    return snap.events.at(-1)!;
  }
  const allocation = { STR: '25', AGI: '25', END: '25', INT: '25', MND: '25' };
  send({ type: 'character.create', race: 'line-a', allocation, classId, lifeId: 'life-a', soul: true });
  function buy(g: Graph, id: string, choice?: string) {
    return send({
      type: 'node.purchase',
      graph: ref(g),
      nodeId: id,
      currency: g.currency,
      price: String(g.node(id).price),
      ...(choice === undefined ? {} : { choice }),
    });
  }
  function qualify(fact: Fact, status: 'present' | 'absent' | 'unknown' = 'present') {
    return send({ type: 'qualification.set', fact, status });
  }
  function level(target: bigint) {
    const xp = snap.state!.xp;
    let n = 0n;
    for (let i = xp.level; i < target; i++) n += interval(i, xp.regime, skillsV1);
    send({ type: 'xp.award', B: String(n), C: '1', N: '0' });
  }
  return {
    send,
    buy,
    qualify,
    level,
    allocation,
    get snap() {
      return snap;
    },
    get s() {
      return snap.state!;
    },
    replay: () => replaySkills(snap.events, undefined, resolve),
    view: (g: Graph, id: string) => graphView(snap.state!, g, resolve).nodeState(id),
    provider: () => skillEffectProvider(snap.state!, resolve, skillsV1),
    complete: () => {
      send({ type: 'ascension.begin' });
      return send({ type: 'ascension.complete' });
    },
    cut: (g: Graph, ...ids: string[]) =>
      send({ type: 'respec.divine-free', remove: ids.map((nodeId) => ({ graph: ref(g), nodeId })) }),
  };
}
