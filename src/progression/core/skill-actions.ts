import { z } from 'zod';
import { fixedInput, milliseconds, pay, type Anchor, type Pool, type Resolver } from './skill-resources.js';
import { requireRule } from './values.js';
import type { RuleSet } from './skill-rules.js';

const cost = fixedInput.refine((v) => v >= 0n);
export const actionDefinition = z.strictObject({
  pool: z.enum(['ap', 'sta']),
  cost,
  castMs: milliseconds,
  upkeep: z.strictObject({ amount: cost, everyMs: milliseconds.refine((v) => v > 0n) }).optional(),
  cooldown: z
    .strictObject({ ms: milliseconds, trigger: z.enum(['completion', 'initiation', 'failure']).optional() })
    .optional(),
  strenuous: z.boolean().optional(),
  magical: z.boolean().optional(),
});
type Definition = z.output<typeof actionDefinition>;
interface Activation {
  id: string;
  definition: Definition;
  ready: bigint;
  due: bigint | null;
  phase: 'casting' | 'maintaining';
  trigger: 'completion' | 'initiation' | 'failure';
}
export interface Actions {
  active: Activation[];
  cooldowns: { id: string; until: bigint }[];
}
interface Context {
  actions: Actions;
  pools: Record<Pool, Anchor>;
  now: bigint;
}
function cooldown(s: Context, a: Activation, trigger: Activation['trigger']) {
  if (a.trigger === trigger && a.definition.cooldown?.ms) {
    s.actions.cooldowns = s.actions.cooldowns.filter((c) => c.id !== a.id);
    s.actions.cooldowns.push({ id: a.id, until: s.now + a.definition.cooldown.ms });
  }
}
export function initiate(
  s: Context,
  id: string,
  d: Definition,
  qualified: boolean,
  r: RuleSet,
  resolve: Resolver,
) {
  requireRule(qualified, 'activation requirements unmet');
  requireRule(!s.actions.active.some((a) => a.id === id), 'already active');
  requireRule(!s.actions.cooldowns.some((c) => c.id === id && c.until > s.now), 'on cooldown');
  requireRule(pay(d.pool, s.pools[d.pool], d.cost, s.now, resolve, r), 'insufficient resources');
  const a: Activation = {
    id,
    definition: d,
    ready: s.now + d.castMs,
    due: null,
    phase: 'casting',
    trigger: d.cooldown?.trigger ?? r.actions.cooldownTrigger,
  };
  s.actions.active.push(a);
  cooldown(s, a, 'initiation');
}
export function actionEvent(
  s: Context,
  id: string,
  type: 'action.complete' | 'action.interrupt' | 'upkeep.due',
  resolve: Resolver,
  rules: RuleSet,
) {
  const a = s.actions.active.find((a) => a.id === id);
  requireRule(a, 'inactive action');
  const end = () => {
    s.actions.active = s.actions.active.filter((other) => other !== a);
  };
  if (type === 'action.interrupt') {
    if (a.phase === 'casting') cooldown(s, a, 'failure');
    end();
  } else if (type === 'action.complete') {
    requireRule(a.phase === 'casting' && s.now >= a.ready, 'activation incomplete');
    cooldown(s, a, 'completion');
    if (a.definition.upkeep) {
      a.phase = 'maintaining';
      a.due = s.now + a.definition.upkeep.everyMs;
    } else end();
  } else {
    const { pool, upkeep } = a.definition;
    requireRule(upkeep && a.due === s.now, 'upkeep not due');
    if (pay(pool, s.pools[pool], upkeep.amount, s.now, resolve, rules)) a.due += upkeep.everyMs;
    else end();
  }
}
