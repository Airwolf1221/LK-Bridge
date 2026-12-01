import { reserve, spend } from '../core/accounts.js';
import { z } from 'zod';
import { contribute } from '../core/mechanics.js';
import { offerAbility, resolveAbility } from '../core/abilities.js';
import type { Account, AdvancementModel, Character, Context, Json } from '../core/types.js';
import { award, awardInput, max, min, name, nat, requireRule, statInput, total } from '../core/values.js';
const rates = { Common: 10n, Uncommon: 15n, Rare: 20n, 'Very Rare': 30n, Legendary: 50n };
const schema = z.strictObject({
  id: name,
  kind: z.enum(['Class', 'Profession', 'Shared']),
  stage: nat,
  stageLength: nat,
  rarity: z.enum(['Common', 'Uncommon', 'Rare', 'Very Rare', 'Legendary']),
  soulRequired: z.boolean(),
  growth: statInput,
  grants: z.record(z.string(), z.array(name)),
  predecessors: z.array(name),
  successors: z.array(name),
  requirements: z.array(name),
});
export type Option = z.input<typeof schema>;
type Def = z.output<typeof schema>;
const role = z.enum(['primary', 'secondary']);
type Role = z.infer<typeof role>;
interface Progress {
  id: string;
  kind: 'Class' | 'Profession';
  level: bigint;
  local: bigint;
  offers: string[];
}
interface Build {
  primary: Progress | null;
  secondary: Progress | null;
  deferred: bigint;
  archive: { eventId: string; accounts: Record<string, Account> }[];
}
type Ctx = Context<Build>;
const initial = (): Build => ({ primary: null, secondary: null, deferred: 0n, archive: [] });
const counted = (p: bigint, s: bigint) => p + max(0n, s - 20n);
const credit = (b: Build) => counted(b.primary?.level ?? 0n, b.secondary?.level ?? 0n);
export function allocation(C: bigint, E: bigint, P: bigint, S: bigint) {
  requireRule(P >= 0n && S >= 0n && counted(P, S) === C, 'counted credit mismatch');
  requireRule(S <= P / 3n, 'secondary ceiling');
  requireRule(min(S, 20n) <= E, 'insufficient exempt credit');
  return E - min(S, 20n);
}
export function classprof(options: readonly Option[]): AdvancementModel<Build> {
  const catalogue = options.map((o) => schema.parse(o));
  requireRule(new Set(catalogue.map((o) => o.id)).size === catalogue.length, 'duplicate option');
  for (const o of catalogue) {
    const length = o.stage === 0n ? 20n : o.stage === 1n ? 30n : 50n;
    requireRule(o.stage <= 10n && o.stageLength === length, 'invalid stage length');
    const budget = o.stage < 2n ? 3n : o.stage * 2n;
    requireRule(total(o.growth) === budget, 'incorrect growth budget');
    const parts = Object.values(o.growth)
      .filter((n) => n > 0n)
      .sort((a, b) => (a > b ? -1 : 1))
      .join(',');
    const approved: Readonly<Record<string, string>> = {
      0: '1,1,1|2,1',
      1: '1,1,1|2,1',
      2: '2,1,1|3,1',
      3: '2,2,2|4,2',
      4: '3,3,2|6,2',
      5: '4,3,3|7,3',
      6: '4,4,4|8,4',
      7: '5,5,4|10,4',
      8: '6,5,5|11,5',
      9: '6,6,6|12,6',
      10: '7,7,6|14,6',
    };
    requireRule(approved[String(o.stage)]!.split('|').includes(parts), 'invalid growth distribution');
    const milestones = [o.stage === 0n ? '1' : '0'];
    for (let n = 10n; n <= length; n += 10n) milestones.push(String(n));
    requireRule(
      Object.keys(o.grants).length === milestones.length &&
        milestones.every((k, i) => o.grants[k]?.length === (i === 0 ? 2 : 1)),
      'incomplete grant schedule',
    );
    const grantIds = Object.values(o.grants).flat();
    requireRule(new Set(grantIds).size === grantIds.length, 'repeated grant');
  }
  const def = (id: string) => {
    const o = catalogue.find((o) => o.id === id);
    requireRule(o, 'missing option ' + id);
    return o;
  };
  const cap = (s: Character<Build>) => {
    const usual = s.facts['divine completion'] === true ? 500n : s.soul ? 300n : 100n;
    const limit = s.facts['independent cap'];
    return limit === undefined ? usual : min(usual, nat.parse(limit));
  };
  const get = (s: Character<Build>, r: Role) => {
    const p = s.model[r];
    requireRule(p, 'unselected ' + r);
    return p;
  };
  const cost = (s: Character<Build>, r: string) => {
    const p = get(s, role.parse(r));
    const next = p.level + 1n;
    const o = def(p.id);
    const candidates =
      p.local === o.stageLength ? p.offers.map((id) => rates[def(id).rarity]) : [rates[o.rarity]];
    requireRule(candidates.length, 'eligible successor rarity required');
    return next * next * candidates.reduce(min);
  };
  const gate = (s: Character<Build>, r: string) => {
    const p = get(s, role.parse(r));
    if (credit(s.model) > cap(s)) return 'closed';
    if (credit(s.model) >= cap(s) && (r === 'primary' || p.level >= 20n)) return 'closed';
    if (
      p.local >= def(p.id).stageLength ||
      (r === 'secondary' && p.level >= (s.model.primary?.level ?? 0n) / 3n)
    )
      return 'temporary';
    return 'open';
  };
  const qualify = (ctx: Ctx, o: Def) => {
    ctx.check(!o.soulRequired || ctx.state.soul, 'Soul required');
    ctx.attest('genuine training');
    for (const r of o.requirements) ctx.qualify(r);
  };
  function grants(ctx: Ctx, r: Role, local: string) {
    const p = get(ctx.state, r),
      o = def(p.id);
    for (const id of o.grants[local] ?? []) {
      offerAbility(ctx, id, [r, o.id, local].join('.'), r === 'secondary' && o.stage === 0n);
    }
  }
  function earn(ctx: Ctx, r: Role) {
    const p = get(ctx.state, r);
    ctx.check(gate(ctx.state, r) === 'open', 'advancement blocked');
    p.level++;
    p.local++;
    contribute(ctx, 'classprof.' + r + '.' + p.id, def(p.id).growth);
    grants(ctx, r, String(p.local));
  }
  function entry(ctx: Ctx, r: Role, id: string) {
    const s = ctx.state,
      o = def(id);
    requireRule(o.kind !== 'Shared' && o.stage === 0n, 'entry option required');
    ctx.check(s.adult && !s.model[r], 'entry unavailable');
    qualify(ctx, o);
    if (r === 'secondary')
      ctx.check(s.model.primary && s.model.primary.kind !== o.kind, 'opposite secondary required');
    s.model[r] = { id, kind: o.kind, level: 0n, local: 0n, offers: [] };
    s.accounts[r] = { balance: 0n, bank: 0n, discarded: 0n };
    earn(ctx, r);
  }
  function successor(ctx: Ctx, r: Role, id: string) {
    const s = ctx.state,
      p = get(s, r),
      old = def(p.id),
      o = def(id);
    ctx.check(
      p.local === old.stageLength &&
        old.successors.includes(id) &&
        o.predecessors.includes(old.id) &&
        o.stage === old.stage + 1n,
      'invalid successor',
    );
    ctx.check(o.kind === 'Shared' || o.kind === p.kind, 'incompatible option kind');
    qualify(ctx, o);
  }
  function choose(ctx: Ctx, r: Role, id: string) {
    const p = get(ctx.state, r);
    successor(ctx, r, id);
    ctx.check(p.offers.includes(id), 'option was not offered');
    ctx.check(credit(ctx.state.model) < cap(ctx.state), 'counted cap reached');
    p.id = id;
    p.local = 0n;
    p.offers = [];
    grants(ctx, r, '0');
  }
  function deposit(ctx: Ctx, r: Role, amount: bigint) {
    const s = ctx.state,
      account = s.accounts[r]!,
      g = gate(s, r);
    if (g === 'open') {
      account.balance += amount;
      return;
    }
    if (g === 'closed') {
      account.discarded += amount;
      return;
    }
    const reduced = amount / 10n;
    if (!reduced) return;
    reserve(account, reduced, cost(s, r));
  }
  const rebuildRoute = z.strictObject({ ids: z.array(name).nonempty(), levels: nat });
  function rebuild(ctx: Ctx) {
    const { state: s } = ctx;
    ctx.check(s.raceChange, 'genuine race change required');
    const { primary, secondary, decisions } = z
      .strictObject({
        primary: rebuildRoute,
        secondary: rebuildRoute.optional(),
        decisions: z.array(
          z.strictObject({ id: name, replace: name.optional(), forfeit: z.boolean().optional() }),
        ),
      })
      .parse(ctx.action.inputs);
    const prev = s.model;
    ctx.check(credit(prev) <= cap(s), 'earned credit exceeds applicable cap');
    const deferred = allocation(
      credit(prev),
      min(prev.secondary?.level ?? 0n, 20n) + prev.deferred,
      primary.levels,
      secondary?.levels ?? 0n,
    );
    s.model = {
      ...initial(),
      deferred,
      archive: [...prev.archive, { eventId: ctx.action.eventId, accounts: s.accounts }],
    };
    s.accounts = {};
    s.holdings = [];
    s.sustained = [];
    s.pending = [];

    s.raceChange = null;
    s.contributions = s.contributions.filter((c) => !c.source.startsWith('classprof.'));
    for (const r of ['primary', 'secondary'] as const) {
      const route = r === 'primary' ? primary : secondary;
      if (!route) continue;
      ctx.check(route.levels >= 1n && route.levels <= 500n, 'invalid route length');
      entry(ctx, r, route.ids[0]!);
      const p = get(s, r);
      const rest = route.ids.slice(1);
      while (p.level < route.levels) {
        if (p.local === def(p.id).stageLength) {
          const id = rest.shift();
          requireRule(id, 'missing successor');
          p.offers = [id];
          choose(ctx, r, id);
        }
        earn(ctx, r);
      }
      ctx.check(!rest.length, 'unused successor');
    }
    for (const decision of decisions) {
      ctx.check(s.pending[0]?.id === decision.id, 'resolve grants in order');
      const { id, replace, forfeit } = decision;
      resolveAbility(
        ctx,
        forfeit ? 'core.forfeit' : replace ? 'core.replace' : 'core.grant',
        replace ? { id, replace } : { id },
      );
    }
    ctx.check(!s.pending.length, 'resolve reconstructed grants');
  }
  return {
    id: 'classprof',
    actions: [
      'entry',
      'secondary',
      'offer',
      'choose',
      'award',
      'awardBoth',
      'level',
      'reconstitute',
      'useDeferred',
    ].map((n) => 'classprof.' + n),
    initial,
    cap,
    levelTerm: (s) => 10n * credit(s.model),
    slots: () => ({ Passive: 8n, Active: 4n, exempt: 4n }),
    xpCost: cost,
    gate,
    collections: ({ model: b }) => ({
      selectedPrimary: b.primary ? [b.primary.id] : [],
      selectedSecondary: b.secondary ? [b.secondary.id] : [],
    }),
    fields: (s) => {
      const b = s.model;
      return {
        counted: String(credit(b)),
        C: String(credit(b)),
        E: String(min(b.secondary?.level ?? 0n, 20n) + b.deferred),
        deferred: String(b.deferred),
        routes: Object.fromEntries(
          (['primary', 'secondary'] as const).flatMap((r) => {
            const p = b[r];
            if (!p) return [];
            const active = def(p.id);
            return [
              [
                r,
                {
                  id: p.id,
                  kind: p.kind,
                  level: String(p.level),
                  local: String(p.local),
                  rarity: active.rarity,
                  offers: p.offers,
                  gate: gate(s, r),
                },
              ],
            ];
          }),
        ),
        primary: String(b.primary?.level ?? 0n),
        secondary: String(b.secondary?.level ?? 0n),
        accounts: Object.fromEntries(
          Object.entries(s.accounts).map(([k, a]) => [
            k,
            { balance: String(a.balance), bank: String(a.bank) },
          ]),
        ),
      } satisfies Record<string, Json>;
    },
    apply(ctx) {
      const { state: s, action: a } = ctx;
      if (a.type !== 'classprof.award' && a.type !== 'classprof.awardBoth')
        ctx.check(!s.pending.length, 'resolve pending grants');
      if (a.type === 'classprof.reconstitute') return rebuild(ctx);
      if (a.type === 'classprof.entry' || a.type === 'classprof.secondary') {
        const { id } = z.strictObject({ id: name }).parse(a.inputs);
        const secondary = a.type === 'classprof.secondary';
        entry(ctx, secondary ? 'secondary' : 'primary', id);
        if (secondary && s.model.deferred) s.model.deferred--;
        return;
      }
      if (a.type === 'classprof.awardBoth') {
        const input = z.strictObject({ primary: awardInput, secondary: awardInput }).parse(a.inputs);
        for (const r of ['primary', 'secondary'] as const) {
          get(s, r);
          ctx.attest(r + ' relevance');
          deposit(ctx, r, award(input[r]));
        }
        return;
      }
      const { account: r } = z.object({ account: role }).parse(a.inputs);
      const p = get(s, r),
        xp = s.accounts[r]!;
      if (a.type === 'classprof.offer') {
        const { ids } = z.object({ ids: z.array(name).nonempty() }).parse(a.inputs);
        ctx.check(credit(s.model) < cap(s), 'counted cap reached');
        for (const id of ids) successor(ctx, r, id);
        p.offers = ids;
        return;
      }
      if (a.type === 'classprof.choose') {
        choose(ctx, r, z.object({ id: name }).parse(a.inputs).id);
        return;
      }
      if (a.type === 'classprof.award') {
        ctx.attest('path relevance');
        const { amount } = z.object({ amount: awardInput }).parse(a.inputs);
        deposit(ctx, r, award(amount));
        return;
      }
      if (a.type === 'classprof.useDeferred') {
        ctx.check(r === 'secondary' && p.level < 20n && s.model.deferred > 0n, 'no eligible deferred credit');
        earn(ctx, r);
        s.model.deferred--;
        return;
      }
      ctx.check(!(r === 'secondary' && p.level < 20n && s.model.deferred > 0n), 'use deferred credit first');
      ctx.check(gate(s, r) === 'open', 'advancement blocked');
      const price = cost(s, r);
      ctx.check(xp.balance + xp.bank >= price, 'insufficient XP');
      spend(xp, price);
      earn(ctx, r);
      if (gate(s, r) !== 'open' && xp.balance) {
        const extra = xp.balance;
        xp.balance = 0n;
        const { offers } = z.object({ offers: z.array(name).optional() }).parse(a.inputs);
        if (offers) {
          for (const id of offers) successor(ctx, r, id);
          p.offers = offers;
        }
        deposit(ctx, r, extra);
      }
    },
  };
}
