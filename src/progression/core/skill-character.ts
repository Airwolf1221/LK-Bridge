import { noGraphs, type GraphResolver } from '../skills/definitions.js';
import { applyGraphEvent, removeRace } from '../skills/operations.js';
import { emptyInvestment, type Investment } from '../skills/state.js';
import { skillEffectProvider } from '../skills/effects.js';
import { actionEvent, initiate, type Actions } from './skill-actions.js';
import { type ParsedEvent } from './skill-events.js';
import { noVariants, type RacialVariantRegistry, type VariantRef } from './racial-variants.js';
import { SCALE } from './fixed.js';
import {
  baseline,
  effectsInput,
  emptyEffects,
  maxima,
  pay,
  pools,
  reconcilePool,
  type Environment,
  type Resolver,
} from './skill-resources.js';
import type { RuleSet } from './skill-rules.js';
import {
  awardAmount,
  awardXp,
  beginAscension,
  complete,
  grantLevel,
  progression,
  refund,
  spend,
} from './skill-xp.js';
import { flat, max, requireRule, statKeys, total, type Stats } from './values.js';

function empty(r: RuleSet, time: bigint) {
  return {
    ...progression(),
    now: time,
    race: '',
    stats: flat(0n),
    adult: null as Stats | null,
    effects: effectsInput.parse(emptyEffects()),
    pools: pools(r, time),
    environment: null as Environment,
    activity: { casting: false, strenuous: false },
    actions: { active: [], cooldowns: [] } as Actions,
  };
}
export type SkillCharacter = ReturnType<typeof empty> & { investment?: Investment; variant?: VariantRef };

function refresh(s: SkillCharacter, r: RuleSet, resolve: Resolver, graphs: GraphResolver) {
  const stats = { ...s.stats },
    effects = structuredClone(s.effects);
  if (s.investment?.purchases.length) {
    const provider = skillEffectProvider(s, graphs, r);
    for (const k of statKeys) stats[k] += provider.stats[k];
    const fx = effectsInput.parse(provider.effects());
    for (const pool of ['hp', 'ap', 'sta'] as const) {
      effects[pool] += fx[pool];
      const percentages = fx.poolPercent?.[pool];
      if (percentages?.length)
        (effects.poolPercent ??= {})[pool] = [...(effects.poolPercent?.[pool] ?? []), ...percentages];
    }
    for (const rate of ['apRate', 'staRate'] as const) {
      effects[rate].flat += fx[rate].flat;
      effects[rate].percent.push(...fx[rate].percent);
    }
  }
  const maximum = maxima(stats, s.soul, effects, r);
  const casting =
    s.activity.casting || s.actions.active.some(({ definition: d }) => d.magical ?? d.pool === 'ap');
  const strenuous = s.activity.strenuous || s.actions.active.some(({ definition: d }) => d.strenuous);
  for (const pool of ['hp', 'ap', 'sta'] as const) {
    const ap = pool === 'ap',
      sta = pool === 'sta';
    const rate = ap ? effects.apRate : sta ? effects.staRate : undefined;
    const multiplier = max(0n, SCALE + (rate?.percent.reduce((a, b) => a + b, 0n) ?? 0n));
    reconcilePool(
      pool,
      s.pools[pool],
      {
        max: maximum[pool],
        ruleVersion: r.version,
        multiplier,
        flat: rate?.flat ?? 0n,
        paused: ap ? casting : sta && strenuous,
        environment: ap ? s.environment : null,
        completed: ap && s.completed,
      },
      s.now,
      resolve,
    );
  }
}
// Mutates a private candidate. The ledger publishes it only after every check succeeds.
export function reduceEvent(
  previous: SkillCharacter | null,
  e: ParsedEvent,
  resolve: Resolver,
  graphs: GraphResolver = noGraphs,
  variants: RacialVariantRegistry = noVariants,
): SkillCharacter {
  const r = resolve(e.ruleVersion),
    b = e.body,
    id = e.eventId;
  requireRule(previous || b.type === 'character.create', 'create character first');
  const s: SkillCharacter = previous ?? empty(r, e.at);
  requireRule(e.at >= s.now, 'time precedes ledger');
  requireRule(
    s.actions.active.every((a) => a.due === null || a.due >= e.at),
    'outstanding upkeep',
  );
  s.now = e.at;
  switch (b.type) {
    case 'character.create':
    case 'race.replace': {
      if (b.type === 'character.create') {
        requireRule(!s.race, 'already created');
        s.soul = b.soul;
        if (b.classId || b.lifeId) {
          s.investment = emptyInvestment();
          if (b.classId) s.investment.classId = b.classId;
          if (b.lifeId) s.investment.lives.push(b.lifeId);
        }
        grantLevel(s, r, id);
      } else {
        requireRule(b.race !== s.race, 'race must change');
        removeRace(s, graphs, id);
      }
      s.race = b.race;
      s.stats = baseline(b.race, b.allocation, r, b.variant, variants);
      if (b.variant) s.variant = b.variant;
      else delete s.variant;
      for (const k of statKeys) s.stats[k] += s.adult?.[k] ?? 0n;
      break;
    }
    case 'adulthood':
      requireRule(
        !s.adult &&
          total(b.allocation) === r.character.adultTotal &&
          statKeys.every((k) => b.allocation[k] <= r.character.adultMax),
        'invalid adulthood allocation',
      );
      s.adult = b.allocation;
      for (const k of statKeys) s.stats[k] += s.adult[k];
      break;
    case 'soul.manifest':
      requireRule(!s.soul, 'Soul already present');
      s.soul = true;
      break;
    case 'ascension.begin':
      beginAscension(s, r);
      break;
    case 'ascension.complete':
      complete(s, r, id);
      break;
    case 'ascension.reverse':
      throw new Error('UNSUPPORTED');
    case 'xp.award':
      awardXp(s, r, id, awardAmount(b.B, b.C, b.N, r));
      break;
    case 'currency.spend':
      spend(s, b.currency, b.amount, id);
      break;
    case 'currency.refund': {
      const reserved =
        s.investment?.purchases.filter((p) => p.currency === b.currency).reduce((n, p) => n + p.price, 0n) ??
        0n;
      const account = s.currencies[b.currency];
      requireRule(
        reserved === 0n || b.amount <= account.spent - account.refunded - reserved,
        'PURCHASE_REFUND_REQUIRES_REMOVAL',
      );
      refund(s, b.currency, b.amount, id);
      break;
    }
    case 'effects.set':
      s.effects = b.effects;
      break;
    case 'environment.set':
      s.environment =
        b.environment === null
          ? null
          : 'synthetic' in b.environment
            ? { synthetic: true, factor: SCALE, source: e.source }
            : { ...b.environment, synthetic: false };
      break;
    case 'activity.set':
      s.activity = { casting: b.casting, strenuous: b.strenuous };
      break;
    case 'resource.spend':
      requireRule(pay(b.pool, s.pools[b.pool], b.amount, s.now, resolve, r), 'insufficient resources');
      break;
    case 'action.initiate':
      initiate(s, b.id, b.definition, b.qualified, r, resolve);
      break;
    case 'action.complete':
    case 'action.interrupt':
    case 'upkeep.due':
      actionEvent(s, b.id, b.type, resolve, r);
      break;
    case 'time.elapse':
      break;
    default:
      applyGraphEvent(s, e, graphs);
  }
  refresh(s, r, resolve, graphs);
  return s;
}
