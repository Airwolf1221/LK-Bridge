import { z } from 'zod';
import type { AdvancementModel } from '../core/types.js';
import { contribute } from '../core/mechanics.js';
import { name, requireRule, statInput, total } from '../core/values.js';
export const strong = [250n, 400n, 600n, 900n, 1250n, 1700n, 2300n, 3000n] as const;
const packages = new Map(strong.map((points, i) => [BigInt(i) + 1n, points]));
export interface Xiaolou {
  id: string;
  splits: Record<string, z.input<typeof statInput>>;
  requirements: string[];
}
interface Cultivation {
  pillars: bigint;
  xiaolou: string | null;
  jinDan: boolean;
}
export function xiulian(options: readonly Xiaolou[]): AdvancementModel<Cultivation> {
  return {
    id: 'xiulian',
    actions: ['xiulian.attempt', 'xiulian.reconstitute'],
    initial: () => ({ pillars: 0n, xiaolou: null, jinDan: false }),
    levelTerm: () => 0n,
    cap: () => 400n,
    slots: () => ({ Passive: 0n, Active: 0n, exempt: 0n }),
    xpCost: () => {
      throw new Error('no XP levels');
    },
    gate: () => 'closed',
    collections: (s) => ({
      selectedPrimary: s.model.xiaolou ? [s.model.xiaolou] : [],
      selectedSecondary: [],
    }),
    fields: (s) => ({
      pillars: String(s.model.pillars),
      counted: String((s.model.pillars > 8n ? 8n : s.model.pillars) * 50n),
      jinDan: s.model.jinDan,
      xiaolou: s.model.xiaolou,
    }),
    apply(ctx) {
      const { state: s, action: a, check, attest } = ctx;
      check(a.type === 'xiulian.attempt', 'ordinary credit conversion unavailable');
      const { id, success } = z.strictObject({ id: name.optional(), success: z.boolean() }).parse(a.inputs);
      const route = id ?? s.model.xiaolou;
      check(s.adult && (!s.model.xiaolou || s.model.xiaolou === route), 'invalid cultivation route');
      check(id || !success, 'a successful attempt requires a Xiaolou');
      const opt = options.find((x) => x.id === route);
      if (route) check(options.filter((x) => x.id === route).length === 1, 'Xiaolou must resolve uniquely');
      const n = s.model.pillars + 1n;
      check(n <= 9n, 'ninth pillar already attained');
      for (const r of ['genuine training', 'pillar outcome', ...(opt?.requirements ?? [])]) attest(r);
      if (!success) return;
      requireRule(opt, 'unknown Xiaolou');
      if (n <= 8n) {
        const split = statInput.parse(opt.splits[String(n)]);
        check(total(split) === packages.get(n), 'incorrect pillar split');
        contribute(ctx, 'xiulian.' + opt.id, split);
      }
      if (n === 9n && opt.splits['9'] !== undefined)
        check(total(statInput.parse(opt.splits['9'])) === 0n, 'ninth package must be zero');
      s.model.xiaolou = opt.id;
      s.model.pillars = n;
      if (n === 3n) s.soul = true;
      if (n === 5n) s.model.jinDan = true;
    },
  };
}
