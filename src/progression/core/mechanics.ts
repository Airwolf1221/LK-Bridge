import { findAbility, resolveAbility } from './abilities.js';
import { z } from 'zod';
import { flat, max, min, name, nat, requireRule, statInput, statKeys, total } from './values.js';
import type { Stats } from './values.js';
import type { Character, Context, Definitions, Pool } from './types.js';
export function empty<M>(d: Definitions<M>): Character<M> {
  const state: Character<M> = {
    cap: 0n,
    summary: {},
    staminaAsOf: null,
    sustained: [],
    race: '',
    facts: {},
    personalFacts: [],
    adult: false,
    soul: false,
    stats: flat(0n),
    contributions: [],
    hp: { current: 0n, max: 0n },
    ap: null,
    stamina: { current: 100n, max: 100n },
    model: d.model.initial(),
    accounts: {},
    holdings: [],
    pending: [],
    closed: [],
    disclosed: [],
    raceChange: null,
  };
  refresh(state, d);
  return state;
}
export function contribute<M>(ctx: Context<M>, source: string, values: Stats) {
  ctx.state.contributions.push({ source, eventId: ctx.action.eventId, values: { ...values } });
}
function resize(old: Pool | null, limit: bigint): Pool {
  return { max: limit, current: old ? max(0n, min(limit, old.current + limit - old.max)) : limit };
}
export function refresh<M>(s: Character<M>, d: Definitions<M>) {
  s.stats = flat(0n);
  for (const { values } of s.contributions) for (const k of statKeys) s.stats[k] += values[k];
  s.hp = resize(s.hp, 5n * (7n * s.stats.END + 3n * s.stats.STR) + d.model.levelTerm(s));
  s.cap = d.model.cap(s);
  s.summary = d.model.fields(s);
  s.ap = s.soul ? resize(s.ap, 6n * s.stats.INT + 4n * s.stats.MND) : null;
}
const raceInput = z.strictObject({ race: name, spread: statInput.optional(), soul: z.boolean().optional() });
export function mechanics<M>(ctx: Context<M>) {
  const { state: s, action: a, check, attest } = ctx;
  switch (a.type) {
    case 'core.create':
    case 'core.raceChange': {
      const { race, spread, soul } = raceInput.parse(a.inputs);
      if (a.type === 'core.create') {
        check(!s.race, 'character already exists');
        s.staminaAsOf = a.eventId;
      } else {
        check(s.race && s.race !== race, 'race must change');
        attest('genuine race change');
        s.raceChange = a.eventId;
        s.facts = Object.fromEntries(s.personalFacts.map((k) => [k, s.facts[k]!]));
      }
      const known = race === 'human' ? flat(5n) : race === 'elven' ? flat(6n) : undefined;
      const values = known ?? spread;
      requireRule(values, 'race requires a baseline');
      check(
        [25n, 30n].includes(total(values)) && statKeys.every((k) => values[k] >= 2n && values[k] <= 7n),
        'invalid baseline distribution',
      );
      if (known && spread)
        check(
          statKeys.every((k) => spread[k] === known[k]),
          'fixed racial baseline',
        );
      if (soul && !s.soul && !(a.type === 'core.create' && race === 'elven')) attest('Soul present');
      s.race = race;
      s.soul ||= soul === true || (a.type === 'core.create' && race === 'elven');
      s.contributions = s.contributions.filter((c) => c.source !== 'baseline');
      contribute(ctx, 'baseline', values);
      break;
    }
    case 'core.observe': {
      const { key, value, scope } = z
        .strictObject({
          key: name,
          value: z.union([z.string(), z.boolean()]),
          scope: z.enum(['person', 'current race']).optional(),
        })
        .parse(a.inputs);
      attest('observed ' + key);
      s.facts = { ...s.facts, [key]: value };
      s.personalFacts = s.personalFacts.filter((k) => k !== key);
      if (scope === 'person') s.personalFacts.push(key);
      break;
    }
    case 'core.adulthood': {
      const allocation = statInput.parse(a.inputs);
      attest('biological adulthood');
      check(
        !s.adult && total(allocation) === 7n && statKeys.every((k) => allocation[k] <= 3n),
        'one seven-point allocation',
      );
      s.adult = true;
      contribute(ctx, 'adulthood', allocation);
      break;
    }
    case 'core.awaken':
      check(!s.soul, 'Soul already present');
      attest('Soul awakening');
      s.soul = true;
      break;
    case 'core.damage': {
      const { amount } = z.strictObject({ amount: nat }).parse(a.inputs);
      s.hp.current = max(0n, s.hp.current - amount);
      break;
    }
    case 'core.recover': {
      const { circumstances, seconds } = z
        .strictObject({ circumstances: z.enum(['rest', 'non-strenuous', 'strenuous']), seconds: nat })
        .parse(a.inputs);
      s.staminaAsOf = a.eventId;
      if (circumstances !== 'strenuous') s.stamina.current = min(100n, s.stamina.current + seconds);
      break;
    }
    case 'core.interrupt': {
      const { activation } = z.strictObject({ activation: name }).parse(a.inputs);
      check(
        s.sustained.some((entry) => entry.eventId === activation),
        'activation must be ongoing',
      );
      s.sustained = s.sustained.filter((entry) => entry.eventId !== activation);
      break;
    }
    case 'core.spend': {
      const { id } = z.strictObject({ id: name }).parse(a.inputs);
      const b = findAbility(ctx, id);
      check(s.holdings.some((h) => h.id === id) && b.type === 'Active', 'active ability must be held');
      for (const r of b.useRequirements ?? []) ctx.qualify(r);
      const stamina = nat.parse(b.costs.stamina),
        ap = nat.parse(b.costs.ap);
      check(stamina <= s.stamina.current && ap <= (s.ap?.current ?? 0n), 'insufficient resources');
      if (stamina > 0n) s.staminaAsOf = a.eventId;
      s.stamina.current -= stamina;
      if (b.sustained) s.sustained.push({ ability: id, eventId: a.eventId });
      if (s.ap) s.ap.current -= ap;
      break;
    }
    case 'core.grant':
    case 'core.replace':
    case 'core.forfeit':
    case 'core.accept':
    case 'core.decline': {
      resolveAbility(ctx, a.type, a.inputs);
      break;
    }
    default:
      throw new Error('unknown core action');
  }
}
export type RaceInput = z.input<typeof raceInput>;
