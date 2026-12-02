import { SCALE, roundCalculated } from '../core/fixed.js';
import type { SkillCharacter } from '../core/skill-character.js';
import { emptyEffects, fixedInput, type EffectProvider } from '../core/skill-resources.js';
import type { RuleSet } from '../core/skill-rules.js';
import { canonicalJson, flat, statKeys } from '../core/values.js';
import type { Effect, GraphResolver } from './definitions.js';
import { validateGraphRules } from './definitions.js';
import { graphViews } from './state.js';

function decimalString(x: bigint) {
  const magnitude = x < 0n ? -x : x;
  const part = (magnitude % SCALE).toString().padStart(12, '0').replace(/0+$/, '');
  return (x < 0n ? '-' : '') + (magnitude / SCALE).toString() + (part ? '.' + part : '');
}

export function skillEffectProvider(s: SkillCharacter, resolve: GraphResolver, rules: RuleSet) {
  const modifiers: {
    effect: Effect;
    graphId: string;
    nodeId: string;
    eventId: string;
    version: string;
    digest: string;
  }[] = [];
  const abilities = new Map<
    string,
    {
      abilityId: string;
      target: Exclude<Effect['target'], string>;
      kind: Effect['kind'];
      value: string;
      stackGroup: Effect['stackGroup'];
    }
  >();
  const groups = new Map<string, Map<string, { flat: bigint; percent: bigint }>>();
  const viewById = graphViews(s, resolve);
  for (const ref of s.investment?.revisions ?? []) {
    validateGraphRules(resolve(ref), rules);
    const view = viewById(ref.graphId);
    for (const p of s.investment!.purchases.filter((p) => p.graphId === ref.graphId)) {
      for (const { active, effect } of view.nodeState(p.nodeId).effects) {
        if (!active) continue;
        modifiers.push({ ...ref, nodeId: p.nodeId, eventId: p.eventId, effect });
        const target = effect.target;
        if (typeof target === 'object') {
          const ids =
            target.type === 'grant'
              ? [target.abilityId]
              : target.abilityIds.filter((id) => view.abilities.has(id));
          for (const abilityId of ids) {
            const applied = target.type === 'grant' ? target : { ...target, abilityIds: [abilityId] };
            const key = canonicalJson([applied, effect.kind, effect.stackGroup]);
            const prior = abilities.get(key);
            const value =
              prior && applied.type === 'improvement'
                ? decimalString(fixedInput.parse(prior.value) + fixedInput.parse(effect.value))
                : effect.value;
            abilities.set(key, {
              abilityId,
              target: applied,
              kind: effect.kind,
              value,
              stackGroup: effect.stackGroup,
            });
          }
        } else {
          const grouped = groups.get(target) ?? new Map<string, { flat: bigint; percent: bigint }>();
          const amounts = grouped.get(effect.stackGroup) ?? { flat: 0n, percent: 0n };
          amounts[effect.kind] += fixedInput.parse(effect.value);
          grouped.set(effect.stackGroup, amounts);
          groups.set(target, grouped);
        }
      }
    }
  }
  function amountsFor(target: string) {
    let flat = 0n,
      percent = 0n;
    for (const v of groups.get(target)?.values() ?? []) {
      flat += v.flat;
      percent += v.percent;
    }
    return { flat: flat / SCALE, percent };
  }
  const stats = flat(0n);
  for (const k of statKeys) {
    // D63: percentages act on the underlying attribute; flats are independent.
    const { flat: addition, percent } = amountsFor(k);
    const effective = roundCalculated(
      s.stats[k] * (SCALE + percent),
      SCALE,
      rules.attributes.percentRounding,
    );
    stats[k] = effective - s.stats[k] + addition;
  }
  const effects: ReturnType<EffectProvider['effects']> = emptyEffects();
  for (const key of ['hp', 'ap', 'sta'] as const) {
    const { flat, percent } = amountsFor('SKL_' + key.toUpperCase());
    effects[key] = String(flat);
    if (percent !== 0n) (effects.poolPercent ??= {})[key] = [decimalString(percent)];
  }
  for (const key of ['apRate', 'staRate'] as const) {
    const amounts = [...(groups.get(key)?.values() ?? [])];
    effects[key] = {
      flat: decimalString(amounts.reduce((sum, x) => sum + x.flat, 0n)),
      percent: amounts.filter((x) => x.percent !== 0n).map((x) => decimalString(x.percent)),
    };
  }
  return { stats, abilities: [...abilities.values()], modifiers, effects: () => effects };
}
