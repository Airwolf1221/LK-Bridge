/**
 * v3 F13 (ADR 0083, C1): `arkona_create_owner`'s batch form, `owners: [ … ]`. Every entry takes exactly the single form's
 * fields and gets exactly its checks (src/packs/engine/owner.ts): the batch is ONE plan, and nothing is written until
 * every entry passes.
 *
 * - **Keys.** Each entry has a `key` (default `owner1`, `owner2`, … by position). `homeKey` names another entry whose
 *   page is this one's home: the subindex that entry makes, else the nation index it makes (`promoteNation`), else its
 *   own page (a race on the race roster, homed on its racial group). `dependencyKeys` and `relatedKeys` name entries
 *   whose owner pages are this one's Dependencies and Related Sources.
 * - **Order.** Entries are planned in dependency order (an entry after the one its home comes from, a sharer after the
 *   entry that makes what it shares); a cycle of `homeKey`s is refused. Links by key need no order: every owner page's
 *   id is minted first, and the job writes every page before any page's facts (`factsLast`).
 * - **Shared side effects, made once.** Two entries promoting the same nation (`promoteNation`), or making the same
 *   subindex (`createSubindex`), share one: the first entry makes it, the others are homed in it, and its drafted text
 *   lists every owner and subindex the batch files there.
 * - **The pages earlier entries plan** are shown to each later entry's planner as if they were in the tree (a virtual
 *   node), so its home, nation and subindex are found and checked by the single form's rules; once planned, a virtual
 *   parent becomes the page's item in the one plan.
 * - **One routing change per index.** Owners filed directly in the same existing index get their lines in ONE change to
 *   it (one write, one If-Match), planned once with every one of them.
 * - **Refusals together.** Every entry's refusals come back at once, each naming its entry (`entry`, `key`), with
 *   nothing written.
 */
import { mintClientId } from '../../jobs/ids.js';
import { cleanPrefixes, key as nameKey } from '../../registry/names.js';
import type { TreeNode } from '../../tree/index.js';
import { planOwner, redraftOwnerIndex, virtualNode, type OwnerEnv, type OwnerInput } from './owner.js';
import { routingChange, type ExistingChange, type Issue, type PackPlan, type PlannedPage } from './plan.js';

type Obj = Record<string, unknown>;

/** One entry of the batch: the single form's fields, its key and the keys it names. */
export interface OwnerBatchEntry extends Omit<OwnerInput, 'home'> {
  readonly key?: string | undefined;
  /** The single form's home (name, id or path); with `homeKey`, optional. */
  readonly home?: string | undefined;
  /** Another entry of the batch whose page is this one's home. */
  readonly homeKey?: string | undefined;
  /** Entries whose owner pages are this one's Dependencies, and its Related Sources. */
  readonly dependencyKeys?: readonly string[] | undefined;
  readonly relatedKeys?: readonly string[] | undefined;
}

/** What the result says of each owner: its home, the placement level used, its name. */
export interface OwnerBatchReport {
  readonly key: string;
  readonly entry: number;
  readonly type: string;
  readonly name: string | null;
  readonly id: string | null;
  readonly home: string | null;
  readonly placement: { readonly level: string; readonly why: string } | null;
  readonly shares?: readonly string[];
  readonly makes?: readonly string[];
}

export interface OwnerBatchPlan {
  readonly plan: PackPlan;
  readonly owners: readonly OwnerBatchReport[];
}

const k = (s: string) => nameKey(cleanPrefixes(s).name.replace(/\s+/g, ' ').trim());
const tidy = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/**
 * The batch's refusals before any planning (keys, homes, references, a cycle), each naming its entry. Pure: no read.
 * The order is the dependency order (an entry after the one its home comes from).
 */
export function batchOrder(
  entries: readonly OwnerBatchEntry[],
):
  | { readonly ok: true; readonly keys: string[]; readonly order: number[] }
  | { ok: false; refusals: Issue[] } {
  const refusals: Issue[] = [];
  const keys = entries.map((e, i) => tidy(e.key) || `owner${i + 1}`);
  const at = new Map<string, number>();
  keys.forEach((key, i) => {
    if (at.has(key))
      refusals.push({
        code: 'DUPLICATE_KEY',
        message: `owners[${i}]: the key “${key}” is also owners[${at.get(key)!}]'s; every entry's key is its own.`,
        entry: i,
        key,
      });
    else at.set(key, i);
  });
  const named = (i: number, field: string, ref: string) => {
    const j = at.get(tidy(ref));
    if (j === undefined)
      refusals.push({
        code: 'UNKNOWN_KEY',
        message: `owners[${i}] (${keys[i]}): ${field} “${ref}” is not the key of an entry of this batch (keys: ${keys.join(', ')}).`,
        entry: i,
        key: keys[i],
        field,
      });
    else if (j === i)
      refusals.push({
        code: 'SELF_REFERENCE',
        message: `owners[${i}] (${keys[i]}): ${field} names the entry itself.`,
        entry: i,
        key: keys[i],
        field,
      });
    return j ?? null;
  };
  const homeOf: (number | null)[] = entries.map(() => null);
  entries.forEach((e, i) => {
    if (e.homeKey !== undefined && tidy(e.homeKey) !== '') homeOf[i] = named(i, 'homeKey', e.homeKey);
    else if (tidy(e.home) === '')
      refusals.push({
        code: 'HOME_REQUIRED',
        message: `owners[${i}] (${keys[i]}): give home (the index it goes in) or homeKey (an entry of this batch).`,
        entry: i,
        key: keys[i],
      });
    for (const d of e.dependencyKeys ?? []) named(i, 'dependencyKeys', d);
    for (const d of e.relatedKeys ?? []) named(i, 'relatedKeys', d);
  });
  // The order: Kahn's, stable by position; what is left is a cycle of homeKeys.
  const after = new Map<number, number[]>();
  const indeg = entries.map(() => 0);
  homeOf.forEach((h, i) => {
    if (h === null || h === i) return;
    after.set(h, [...(after.get(h) ?? []), i]);
    indeg[i]!++;
  });
  const order: number[] = [];
  const ready = indeg.map((d, i) => (d === 0 ? i : -1)).filter((i) => i >= 0);
  while (ready.length > 0) {
    ready.sort((a, b) => a - b);
    const i = ready.shift()!;
    order.push(i);
    for (const j of after.get(i) ?? []) if (--indeg[j]! === 0) ready.push(j);
  }
  if (order.length < entries.length) {
    const left = entries.map((_, i) => i).filter((i) => !order.includes(i));
    refusals.push({
      code: 'HOME_KEY_CYCLE',
      message: `The homeKeys of ${left.map((i) => `owners[${i}] (${keys[i]})`).join(', ')} go round in a loop: each entry's home must come from an entry that does not, in the end, come from it.`,
      entries: left,
      keys: left.map((i) => keys[i]),
    });
  }
  return refusals.length > 0 ? { ok: false, refusals } : { ok: true, keys, order };
}

/** Plans the whole batch as ONE package plan (see the module comment). */
export async function planOwnerBatch(
  env: OwnerEnv,
  entries: readonly OwnerBatchEntry[],
): Promise<OwnerBatchPlan> {
  const pack = env.pack;
  const ctx = env.ctx;
  const order = batchOrder(entries);
  if (!order.ok) return { plan: emptyPlan(env, order.refusals), owners: [] };
  const { keys } = order;
  const ownerIds = keys.map(() => mintClientId());
  const owners = new Map<string, { kind: 'bsrc' | 'bwrk'; name: string }>();
  entries.forEach((e, i) =>
    owners.set(ownerIds[i]!, {
      kind: (e.status ?? 'working') === 'working' ? 'bwrk' : 'bsrc',
      name: `${tidy(e.name)}${e.descriptor ? ` - ${tidy(e.descriptor)}` : ''}`,
    }),
  );
  // What earlier entries plan: their pages as tree nodes, and who made each shared index.
  const virtual: TreeNode[] = [];
  const nations: { id: string; name: string }[] = [];
  const itemOf = new Map<string, string>(); // a virtual page's id → its item key in the one plan
  const madeNation = new Map<string, { id: string; by: string }>(); // the nation's name key → its new index
  const madeSub = new Map<string, { id: string; by: string }>(); // `<nation>|<subindex>` → the new subindex
  const plans: { i: number; key: string; plan: PackPlan; shares: string[] }[] = [];
  const early: Issue[] = [];
  const node = (id: string): TreeNode | null =>
    virtual.find((n) => n.id === id) ?? ctx.tree.node(ctx.projectId, id).data ?? null;

  for (const i of order.order) {
    const e = entries[i]!;
    const key = keys[i]!;
    const shares: string[] = [];
    let homeId: string | undefined;
    let input: OwnerInput = {
      ...stripBatchFields(e),
      home: tidy(e.home) || (e.homeKey ? `(entry ${tidy(e.homeKey)})` : ''),
      dependencies: [
        ...(e.dependencies ?? []),
        ...(e.dependencyKeys ?? []).map((d) => ownerIds[keys.indexOf(tidy(d))]!),
      ],
      related: [...(e.related ?? []), ...(e.relatedKeys ?? []).map((d) => ownerIds[keys.indexOf(tidy(d))]!)],
    };
    const nationKey = e.nation ? k(e.nation) : null;
    // A nation another entry promotes: this entry is homed in it (or in a subindex made in it), never promoting it again.
    if (e.promoteNation === true && nationKey && madeNation.has(nationKey)) {
      const made = madeNation.get(nationKey)!;
      const { promoteNation: _p, ...rest } = input;
      void _p;
      input = rest;
      shares.push(`the nation index ${node(made.id)?.rawName ?? made.id} (made by ${made.by})`);
      const homeText = k(tidy(e.home));
      const polities = node(made.id)?.parentId ? node(node(made.id)!.parentId!) : null;
      if (!e.createSubindex && (homeText === nationKey || (polities && homeText === k(polities.displayName))))
        homeId = made.id;
    }
    // A subindex another entry makes: this entry is homed in it.
    if (e.createSubindex && nationKey) {
      const sk = `${nationKey}|${k(e.createSubindex)}`;
      const made = madeSub.get(sk);
      if (made) {
        const { createSubindex: _c, promoteNation: _p, ...rest } = input;
        void _c;
        void _p;
        input = rest;
        homeId = made.id;
        shares.push(`the subindex ${node(made.id)?.rawName ?? made.id} (made by ${made.by})`);
      }
    }
    // homeKey: the subindex that entry makes, else its nation index, else its own page.
    if (e.homeKey !== undefined && tidy(e.homeKey) !== '') {
      const j = keys.indexOf(tidy(e.homeKey));
      const theirs = plans.find((p) => p.i === j);
      const pages = theirs?.plan.pages ?? [];
      const target =
        pages.find((p) => p.key === 'subindex') ??
        pages.find((p) => p.key === 'nation') ??
        pages.find((p) => p.key === 'owner');
      if (!target) {
        early.push({
          code: 'HOME_KEY_NOT_A_HOME',
          message: `owners[${i}] (${key}): homeKey “${tidy(e.homeKey)}” names an entry that could not be planned (see its refusals).`,
          entry: i,
          key,
        });
        continue;
      }
      if (target.kind === 'bwrk') {
        early.push({
          code: 'HOME_KEY_WORKING',
          message: `owners[${i}] (${key}): homeKey “${tidy(e.homeKey)}” names a Working page (${target.rawName}, under [INDEX] Working): a home is a place in canon. Make that entry authoritative, or give home.`,
          entry: i,
          key,
        });
        continue;
      }
      homeId = target.id;
    }
    const plan = await planOwner(env, input, {
      virtual: [...virtual],
      nations: [...nations],
      ...(homeId ? { homeId } : {}),
      ownerId: ownerIds[i]!,
      owners,
    });
    plans.push({ i, key, plan, shares });
    // This entry's pages, for the entries after it.
    for (const p of plan.pages) {
      const parent =
        'existing' in p.parent
          ? node(p.parent.existing)
          : node(plan.pages.find((q) => q.key === (p.parent as { item: string }).item)?.id ?? '');
      if (!parent) continue;
      virtual.push(virtualNode(p, parent));
      itemOf.set(p.id, `${key}:${p.key}`);
      if (p.key === 'nation' && nationKey) {
        madeNation.set(nationKey, { id: p.id, by: key });
        nations.push({ id: p.id, name: p.displayName });
      }
      if (p.key === 'subindex' && nationKey && e.createSubindex)
        madeSub.set(`${nationKey}|${k(e.createSubindex)}`, { id: p.id, by: key });
    }
  }

  // ------------------------------------------------------------------------------ the one plan
  if (plans.length === 0) return { plan: emptyPlan(env, early), owners: [] };
  const refusals: Issue[] = [...early];
  const warnings: Issue[] = [];
  const notes: string[] = [];
  const pages: PlannedPage[] = [];
  const existing: ExistingChange[] = [];
  const tag = (i: number, key: string, x: Issue): Issue => ({
    ...x,
    entry: i,
    key,
    message: `owners[${i}] (${key}): ${x.message}`,
  });
  const reparent = (p: PlannedPage['parent'], key: string): PlannedPage['parent'] => {
    if ('item' in p) return { item: `${key}:${p.item}` };
    const v = itemOf.get(p.existing);
    return v ? { item: v } : p;
  };
  for (const { i, key, plan } of plans) {
    refusals.push(...plan.refusals.map((x) => tag(i, key, x)));
    warnings.push(...plan.warnings.map((x) => tag(i, key, x)));
    notes.push(...plan.notes.map((n) => `owners[${i}] (${key}): ${n}`));
    for (const p of plan.pages) {
      const parent = reparent(p.parent, key);
      const parentName =
        'item' in parent
          ? (virtual.find((v) => itemOf.get(v.id) === parent.item)?.rawName ?? p.parentName)
          : p.parentName;
      pages.push({ ...p, key: `${key}:${p.key}`, parent, parentName });
    }
    for (const c of plan.existing) {
      if (c.kind === 'move') existing.push({ ...c, to: { item: `${key}:${c.to.item}` } });
      else existing.push(c);
    }
  }
  // Links by key: the owner page's name as planned.
  const nameOf = new Map(pages.map((p) => [p.id, p.rawName]));
  for (let x = 0; x < pages.length; x++) {
    const p = pages[x]!;
    if (!p.linkTargets.some((l) => l.targets.some((t) => owners.has(t.resourceId)))) continue;
    pages[x] = {
      ...p,
      linkTargets: p.linkTargets.map((l) => ({
        ...l,
        targets: l.targets.map((t) =>
          owners.has(t.resourceId) ? { ...t, name: nameOf.get(t.resourceId) ?? t.name } : t,
        ),
      })),
    };
  }
  // One routing change per existing index: every Authoritative owner filed directly there.
  const routing = existing.filter(
    (c): c is Extract<ExistingChange, { kind: 'routing' }> =>
      c.kind === 'routing' && (c.mode ?? 'append_to_section') === 'append_to_section',
  );
  const byIndex = new Map<string, number>();
  for (const c of routing) byIndex.set(c.page.id, (byIndex.get(c.page.id) ?? 0) + 1);
  for (const [indexId, n] of byIndex) {
    if (n < 2) continue;
    const home = ctx.tree.node(ctx.projectId, indexId).data;
    const filed = pages.filter(
      (p) =>
        p.kind === 'bsrc' && 'existing' in p.parent && p.parent.existing === indexId && p.role === 'owner',
    );
    for (let x = existing.length - 1; x >= 0; x--) {
      const c = existing[x]!;
      if (
        c.kind === 'routing' &&
        c.page.id === indexId &&
        (c.mode ?? 'append_to_section') === 'append_to_section'
      )
        existing.splice(x, 1);
    }
    if (!home || filed.length === 0) continue;
    const r = await routingChange(
      { pd: env.pd, mctx: env.mctx, tool: env.tool, ctx, type: plans[0]!.plan.type },
      home,
      filed,
      (code, message, more = {}) => refusals.push({ code, message, ...more }),
      (_code, message) => notes.push(message),
    );
    if (r) existing.push(r);
  }
  // The indexes the batch makes: their text lists every owner and subindex filed in them.
  for (let x = 0; x < pages.length; x++) {
    const p = pages[x]!;
    if (p.kind !== 'index') continue;
    const children = pages
      .filter((q) => 'item' in q.parent && q.parent.item === p.key)
      .filter((q) => q.kind === 'index' || (q.kind === 'bsrc' && q.role === 'owner'))
      .map((q) => ({ id: q.id, name: q.rawName, scope: q.scope }));
    const moved = existing
      .filter((c): c is Extract<ExistingChange, { kind: 'move' }> => c.kind === 'move' && c.to.item === p.key)
      .map((c) => ({ id: c.page.id, name: c.page.rawName, scope: node(c.page.id)?.scope ?? null }));
    const all = [...moved, ...children];
    if (all.length > 0) pages[x] = redraftOwnerIndex(env, p, all, p.key.endsWith(':navigation'));
  }
  // The job's re-checks: under virtual parents nothing exists to look at (the reservations guard them).
  const virtualIds = new Set(virtual.map((v) => v.id));
  const uniq = <T>(xs: readonly T[], keyOf: (x: T) => string) => {
    const seen = new Set<string>();
    return xs.filter((x) => (seen.has(keyOf(x)) ? false : (seen.add(keyOf(x)), true)));
  };
  const under = uniq(
    plans.flatMap((p) => p.plan.absent.under).filter((u) => !virtualIds.has(u.parentId)),
    (u) => `${u.parentId}|${u.code ?? ''}|${u.names.join(',')}`,
  );
  const reservations = uniq(
    plans.flatMap((p) => p.plan.absent.reservations ?? []),
    (r) => r,
  );
  const present = uniq(
    plans.flatMap((p) => p.plan.absent.present ?? []),
    (p) => p.resourceId,
  );
  const first = plans[0]!.plan;
  const anyAuthoritative = plans.some((p) => p.plan.status === 'authoritative');
  const report: OwnerBatchReport[] = plans
    .map(({ i, key, plan, shares }) => {
      const owner = plan.pages.find((p) => p.key === 'owner');
      const home = (plan.extra?.home ?? null) as Obj | null;
      const placement = (home?.placement ?? null) as { level: string; why: string } | null;
      const homeName =
        owner && 'existing' in owner.parent && virtualIds.has(owner.parent.existing)
          ? (node(owner.parent.existing)?.rawName ?? null)
          : typeof home?.name === 'string'
            ? home.name
            : typeof home?.planned === 'string'
              ? home.planned
              : (owner?.parentName ?? null);
      return {
        key,
        entry: i,
        type: typeof plan.extra?.ownerType === 'string' ? plan.extra.ownerType : entries[i]!.type,
        name: owner?.rawName ?? null,
        id: owner?.id ?? null,
        home: homeName,
        placement,
        ...(shares.length ? { shares } : {}),
        ...(plan.pages.some((p) => p.key !== 'owner')
          ? { makes: plan.pages.filter((p) => p.key !== 'owner').map((p) => p.rawName) }
          : {}),
      };
    })
    .sort((a, b) => a.entry - b.entry);
  const plan: PackPlan = {
    pack,
    type: first.type,
    mode: 'new',
    subject: `${plans.length} owner${plans.length === 1 ? '' : 's'}`,
    status: anyAuthoritative ? 'authoritative' : 'working',
    pages,
    existing,
    images: [],
    refusals,
    warnings,
    replacements: plans.flatMap((p) => p.plan.replacements),
    held: plans.flatMap((p) => p.plan.held),
    governance: first.governance,
    absent: { reservation: null, reservations, under, present, kind: 'owner' },
    target: null,
    notes,
    extra: { batch: report },
    ...(plans.find((p) => p.plan.canonical)
      ? { canonical: plans.find((p) => p.plan.canonical)!.plan.canonical! }
      : {}),
    ...(plans.some((p) => p.plan.taxonomy?.length)
      ? { taxonomy: plans.flatMap((p) => p.plan.taxonomy ?? []) }
      : {}),
    ...(plans.some((p) => p.plan.roles?.length) ? { roles: plans.flatMap((p) => p.plan.roles ?? []) } : {}),
    ...(plans.some((p) => p.plan.summaryNote)
      ? {
          summaryNote: plans
            .filter((p) => p.plan.summaryNote)
            .map((p) => `${p.key}: ${p.plan.summaryNote}`)
            .join('; '),
        }
      : {}),
    ...(plans.find((p) => p.plan.delayed)
      ? { delayed: plans.find((p) => p.plan.delayed)!.plan.delayed! }
      : {}),
    ...(entries.some((e) => (e.dependencyKeys?.length ?? 0) + (e.relatedKeys?.length ?? 0) > 0)
      ? { factsLast: true }
      : {}),
  };
  return { plan, owners: report };
}

function stripBatchFields(e: OwnerBatchEntry): Omit<OwnerInput, 'home'> {
  const { key: _k, homeKey: _h, dependencyKeys: _d, relatedKeys: _r, home: _home, ...rest } = e;
  void _k;
  void _h;
  void _d;
  void _r;
  void _home;
  return rest;
}

function emptyPlan(env: OwnerEnv, refusals: Issue[]): PackPlan {
  const owners = env.pack.rules.owners!;
  return {
    pack: env.pack,
    type: {
      name: owners.types[0]!.name,
      tool: owners.tool,
      hook: null,
      placement: { kind: 'fixed', index: '' },
      roles: [],
      identity: [],
      unestablished: owners.unestablished,
      placeholders: owners.placeholders,
      fixedFacts: {},
      generalKeys: [],
      specialistTags: [],
      suggestedReferenceTypes: {},
      assets: { displayName: '', section: '', role: 'owner' },
      index: {
        role: 'index',
        purpose: '',
        routing: owners.index.routing,
        collection: owners.index.collection,
        boundaries: owners.index.boundaries,
        boundariesText: '',
      },
      text: { firstHeading: '', unresolved: '', overload: { roles: [], domains: {}, minChars: 1200 } },
      relationship: null,
    },
    mode: 'new',
    subject: 'the batch',
    status: 'working',
    pages: [],
    existing: [],
    images: [],
    refusals,
    warnings: [],
    replacements: [],
    held: [],
    governance: env.governance,
    absent: { reservation: null, under: [], kind: 'owner' },
    target: null,
    notes: [],
  };
}
