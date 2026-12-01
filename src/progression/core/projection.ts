import { z } from 'zod';
import type { Snapshot, Definitions, Json } from './types.js';
import { digest, statKeys } from './values.js';
export function project<M>({ state: s, events }: Snapshot<M>, d: Definitions<M>) {
  const meter = (key: string, current: bigint, max: bigint) => ({
    key,
    current: String(current),
    max: String(max),
  });
  const slots = d.model.slots(s),
    fields = s.summary;
  const infobox: Record<string, Json> = {
    ...fields,
    race: s.race,
    soul: s.soul,
    cap: String(s.cap),
    staminaAsOf: s.staminaAsOf,
    asOf: events.at(-1)?.kumikanDate ?? null,
  };
  const values = {
    statistics: statKeys.map((key) => ({ key, value: String(s.stats[key]) })),
    pools: [
      meter('HP', s.hp.current, s.hp.max),
      ...(s.ap ? [meter('AP', s.ap.current, s.ap.max)] : []),
      meter('Stamina', s.stamina.current, 100n),
    ],
    progress: (['Passive', 'Active'] as const).map((k) =>
      meter(k, BigInt(s.holdings.filter((h) => !h.exempt && h.type === k).length), slots[k]),
    ),
    collections: {
      ...d.model.collections(s),
      knownAbilities: s.holdings.map((h) => h.id),
    },
    infobox,
  };
  const ancestry = Object.fromEntries(events.map((e) => [e.seq, digest(e)]));
  return {
    seq: events.at(-1)?.seq ?? '0',
    eventHash: ancestry[events.at(-1)?.seq ?? '0'] ?? null,
    ancestry,
    hash: digest(values),
    values,
  };
}
const readStamp = z.object({
  seq: z.string().regex(/^(0|[1-9]\d*)$/),
  eventHash: z.string().nullable(),
  hash: z.string(),
  values: z.json(),
});
export function diff(
  observed: unknown,
  expected: {
    seq: string;
    eventHash: string | null;
    ancestry: Readonly<Record<string, string>>;
    hash: string;
    values: unknown;
  },
): 'inSync' | 'behind' | 'drift' {
  const stamp = readStamp.safeParse(observed);
  if (!stamp.success) return 'drift';
  const read = stamp.data;
  if (digest(read.values) !== read.hash) return 'drift';
  if (BigInt(read.seq) < BigInt(expected.seq)) {
    const ancestor = expected.ancestry[read.seq];
    return (read.seq === '0' ? read.eventHash === null : read.eventHash === ancestor) ? 'behind' : 'drift';
  }
  return read.seq === expected.seq && read.hash === expected.hash && read.eventHash === expected.eventHash
    ? 'inSync'
    : 'drift';
}

/** Player-facing catalogue entries expose only abilities learnt or individually revealed. */
export function disclosedAbilities<M>({ state }: Snapshot<M>, defs: Definitions<M>) {
  const visible = new Set([
    ...state.disclosed,
    ...state.holdings.map((h) => h.id),
    ...state.pending.map((o) => o.id),
  ]);
  return defs.abilities
    .filter((b) => visible.has(b.id))
    .map((b) => ({
      id: b.id,
      type: b.type,
      costs: { ...b.costs },
      held: state.holdings.some((h) => h.id === b.id),
    }));
}
