import { z } from 'zod';
import type { Context, Json } from './types.js';
import { name, nat, requireRule } from './values.js';
const abilityInput = z.strictObject({
  id: name,
  type: z.enum(['Passive', 'Active']),
  costs: z.strictObject({ ap: nat, stamina: nat }),
  hidden: z.boolean(),
  sustained: z.boolean().optional(),
  from: z.array(name),
  exclusiveWith: z.array(name),
  requirements: z.array(name),
  useRequirements: z.array(name).optional(),
});
export function room<M>(ctx: Context<M>, type: 'Passive' | 'Active', exempt: boolean) {
  const limits = ctx.definitions.model.slots(ctx.state);
  return (
    BigInt(ctx.state.holdings.filter((h) => (exempt ? h.exempt : !h.exempt && h.type === type)).length) <
    (exempt ? limits.exempt : limits[type])
  );
}
export function findAbility<M>(ctx: Context<M>, id: string) {
  const matches = ctx.definitions.abilities.filter((b) => b.id === id);
  requireRule(matches.length === 1, 'ability must resolve uniquely');
  const def = matches[0]!;
  abilityInput.parse(def);
  return def;
}
export function offerAbility<M>(ctx: Context<M>, id: string, source: string, exempt: boolean) {
  const def = findAbility(ctx, id);
  ctx.check(!def.hidden, 'scheduled ability must be visible');
  ctx.state.pending.push({ id, source, exempt });
  if (room(ctx, def.type, exempt)) resolveAbility(ctx, 'core.grant', { id });
}
export function resolveAbility<M>(
  ctx: Context<M>,
  kind: 'core.grant' | 'core.replace' | 'core.forfeit' | 'core.accept' | 'core.decline',
  inputs: Json,
) {
  const { state: s, check, attest } = ctx;
  const { id, replace } = z.strictObject({ id: name, replace: name.optional() }).parse(inputs);
  const b = findAbility(ctx, id);
  const hidden = kind === 'core.accept' || kind === 'core.decline';
  const offer = s.pending.find((o) => o.id === id);
  const parents = s.holdings.filter((h) => b.from.includes(h.id));
  if (hidden) check(parents.length === 1, 'one held origin required');
  const parent = parents[0];
  if (hidden) {
    check(b.hidden && parent && !s.closed.includes(id), 'hidden offer requires eligible held parent');
    attest('hidden mastery feat');
    attest('System offer');
    for (const r of b.requirements) ctx.qualify(r);
    s.disclosed.push(id);
    s.closed.push(id);
    if (kind === 'core.decline') return;
  } else {
    check(offer && !b.hidden, 'scheduled grant required');
    s.pending = s.pending.filter((o) => o !== offer);
    if (kind === 'core.forfeit') {
      check(!room(ctx, b.type, offer!.exempt), 'free slot available');
      return;
    }
    for (const r of b.requirements) ctx.qualify(r);
  }
  const source = hidden ? parent! : offer!;
  check(
    !s.holdings.some(
      (h) =>
        h.id === id || b.exclusiveWith.includes(h.id) || findAbility(ctx, h.id).exclusiveWith.includes(id),
    ),
    'duplicate or exclusive holding',
  );
  if (hidden) s.holdings = s.holdings.filter((h) => h !== parent);
  if (replace || kind === 'core.replace') {
    check(!room(ctx, b.type, source.exempt), 'free slot available');
    const old = s.holdings.find((h) => h.id === replace);
    check(old && old.type === b.type && old.exempt === source.exempt, 'replacement must match slot type');
    s.holdings = s.holdings.filter((h) => h !== old);
  }
  check(room(ctx, b.type, source.exempt), 'destination slots full');
  s.holdings.push({
    id,
    type: b.type,
    exempt: source.exempt,
    source: source.source,
    lineage: hidden ? [...parent!.lineage, id] : [id],
  });
  if (hidden) s.closed.push(...b.exclusiveWith);
}
