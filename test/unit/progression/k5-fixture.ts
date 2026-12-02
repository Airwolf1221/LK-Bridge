import {
  appendSkill,
  emptyLedger,
  ledgerRules,
  replaySkills,
} from '../../../src/progression/core/skill-ledger.js';
import type { SkillEvent } from '../../../src/progression/core/skill-events.js';
import type { RacialVariantRegistry, VariantRef } from '../../../src/progression/core/racial-variants.js';
import { interval } from '../../../src/progression/core/skill-xp.js';
import { nativeFields } from '../../../src/progression/adapter/projection.js';
import { graphRegistry, type Graph } from '../../../src/progression/skills/definitions.js';
import { skillProjection } from '../../../src/progression/skills/views.js';
import type { RuleSet } from '../../../src/progression/core/skill-rules.js';

export function k5(
  options: {
    rules?: RuleSet;
    race?: string;
    soul?: boolean;
    graphs?: Graph[];
    variants?: RacialVariantRegistry;
    variant?: VariantRef;
    allocation?: { STR: string; AGI: string; END: string; INT: string; MND: string };
  } = {},
) {
  const graphs = options.graphs ?? [];
  const resolve = graphRegistry(...graphs);
  let snap = emptyLedger();
  const send = (body: SkillEvent['body'], time = snap.state?.now ?? 0n) => {
    const event = { eventId: 'k5-' + snap.events.length, at: String(time), source: 'synthetic-owner', body };
    snap = appendSkill(
      snap,
      options.rules && !snap.state ? { ...event, ruleVersion: options.rules.version } : event,
      undefined,
      resolve,
      options.variants,
    );
    return snap.state!;
  };
  send({
    type: 'character.create',
    race: options.race ?? 'human',
    soul: options.soul ?? true,
    classId: 'track-a',
    ...(options.variant ? { variant: options.variant } : {}),
    ...(options.allocation ? { allocation: options.allocation } : {}),
  });
  const xp = (amount: bigint) => send({ type: 'xp.award', B: String(amount), C: '1', N: '0' });
  const view = () => skillProjection(snap, graphs, resolve)!;
  return {
    send,
    xp,
    view,
    native: () => nativeFields(view(), graphs, ledgerRules(snap)),
    get state() {
      return snap.state!;
    },
    get snap() {
      return snap;
    },
    replay: () => replaySkills(snap.events, undefined, resolve, options.variants),
    level(target: bigint) {
      const x = snap.state!.xp;
      let amount = 0n;
      for (let l = x.level; l < target; l++) amount += interval(l, x.regime, ledgerRules(snap));
      return xp(amount);
    },
    buy(g: Graph, nodeId: string, choice?: string) {
      const { graphId, version, digest } = g;
      return send({
        type: 'node.purchase',
        graph: { graphId, version, digest },
        nodeId,
        currency: g.currency,
        price: String(g.node(nodeId).price),
        ...(choice === undefined ? {} : { choice }),
      });
    },
  };
}
