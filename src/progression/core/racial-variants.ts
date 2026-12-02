import { z } from 'zod';
import { variantRaceIds } from './skill-rules.js';
import { digest, name, nat, requireRule, type Stats } from './values.js';

export const variantRef = z.strictObject({
  variantId: name,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type VariantRef = z.output<typeof variantRef>;

const point = z.union([nat, z.int().nonnegative().transform(BigInt)]);
const definition = z.strictObject({
  raceId: z.enum(variantRaceIds),
  variantId: name,
  name,
  array: z.tuple([point, point, point, point, point]),
  basis: z.array(name).min(1),
});
type VariantDefinition = z.input<typeof definition>;
type RaceId = (typeof variantRaceIds)[number];
export interface RacialVariant extends Readonly<VariantRef> {
  readonly raceId: RaceId;
  readonly name: string;
  readonly array: readonly [bigint, bigint, bigint, bigint, bigint];
  readonly basis: readonly string[];
}

/** K6 supplies permanent, immutable records. Replay only needs this read interface. */
export interface RacialVariantRegistry {
  get(raceId: string, variantId: string): RacialVariant | undefined;
}
export const noVariants: RacialVariantRegistry = { get: () => undefined };

export class MemoryRacialVariantRegistry implements RacialVariantRegistry {
  private readonly records = new Map<string, RacialVariant>();
  private key(raceId: string, variantId: string) {
    return JSON.stringify([raceId, variantId]);
  }
  get(raceId: string, variantId: string) {
    return this.records.get(this.key(raceId, variantId));
  }
  record(input: VariantDefinition): RacialVariant {
    const data = definition.parse(input);
    const { raceId, variantId, array, basis } = data;
    requireRule(array.reduce((sum, value) => sum + value, 0n) === 150n, 'invalid variant budget');
    const hash = digest(data);
    const prior = this.get(raceId, variantId);
    if (prior) {
      requireRule(prior.digest === hash, 'variant is immutable; use a new variant id');
      return prior;
    }
    const record = Object.freeze({
      ...data,
      array: Object.freeze(array),
      basis: Object.freeze(basis),
      digest: hash,
    });
    this.records.set(this.key(raceId, variantId), record);
    return record;
  }
}

export function variantBaseline(registry: RacialVariantRegistry, raceId: string, ref: VariantRef): Stats {
  const record = registry.get(raceId, ref.variantId);
  requireRule(record, 'unknown racial variant');
  const { digest: hash, ...data } = record;
  requireRule(
    data.raceId === raceId &&
      data.variantId === ref.variantId &&
      hash === ref.digest &&
      digest(data) === hash,
    'racial variant digest mismatch',
  );
  // Check the read boundary too. A durable implementation must enforce the same record contract.
  const [STR, AGI, END, INT, MND] = definition.parse({ ...data, array: data.array.map(String) }).array;
  requireRule(STR + AGI + END + INT + MND === 150n, 'invalid variant budget');
  return { STR, AGI, END, INT, MND };
}
