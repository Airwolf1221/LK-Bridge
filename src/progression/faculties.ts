// Intrinsic capacities are observations about the individual. Their use never awards an ability.
import type { Character } from './core/types.js';
import { min, nat } from './core/values.js';

export function faculties<M>(s: Pick<Character<M>, 'race' | 'soul' | 'facts'>) {
  const observed = (key: string) => Object.hasOwn(s.facts, key) && s.facts[key] === true;
  const tails = Object.hasOwn(s.facts, 'trueTails') ? nat.parse(s.facts.trueTails) : 0n;
  const eyes = s.race === 'foxian' && s.soul ? min(tails, 9n) : 0n;
  const provenance = observed('provenance') && ['vitra', 'moon elf', 'sky elf'].includes(s.race);
  const dreaming = observed('congenital dreamweaving') && s.race === 'foxian' && tails >= 9n;
  return {
    eyes,
    sensesMana: eyes >= 3n,
    sensesMovement: eyes >= 6n,
    fullPerception: eyes >= 9n,
    provenance,
    personalMagic: provenance && ['vitra', 'moon elf'].includes(s.race),
    magicalMutableForm: s.race === 'moon elf' && provenance,
    nonmagicalMutableForm: s.race === 'vitra' && observed('mutable form'),
    conduction: observed('functioning mana conduction'),
    canWish: s.race === 'wishmaker genie' || (s.race === 'elemental genie' && observed('appropriate vessel')),
    dreaming,
    canDreamweave: dreaming && observed('asleep'),
  };
}
