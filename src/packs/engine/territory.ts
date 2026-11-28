/**
 * v3 F13 (ADR 0083, C4): `arkona_create_territory`'s planner: a whole territorial subject as ONE package plan, every
 * page in its ordered place, the shared job builder (src/packs/engine/job.ts) running it.
 *
 * - `continent` (under a continents parent, `[NAV] Arkona’s Continents`) and `realmship` (under a Realmships parent;
 *   surviving Realmships only, a Lost Realmships parent refused): the `[INDEX] <Name>` subject index; its
 *   `<Name> - Continent` (or `- Realmship`) Reference through the owner planner (Place, its vocabulary type, templated
 *   name, required Scope and Temporal Scope, Dependencies); the required categories (`requiredTerritoryCategories`,
 *   Conflicts inside Historical Events) as `[NAV] <Name> <Category>` from the "[NAV] AI Navigation" template; the
 *   Territory registry entry, each category bound as its role.
 * - `nation` (inside a territory's Polities): the `[INDEX] <Nation>` index and its Polity Reference (an existing compact
 *   Reference moved in instead, as `promoteNation` does, its Polities line pointed to the new index); the Nation entry,
 *   its parent the Territory, an optional short name; optional subindexes from the ten nation roles, `<Nation> <Role>`,
 *   bound.
 * - `divineRealm` (inside a Divine Realm category): its `[INDEX]` index and Divine Realm Reference; the Divine Realm
 *   entry. No category template (the governance has none).
 * - `repair: true`: an existing territory, nation or realm made whole: only what is missing is made (the Reference, the
 *   categories, the registry entry and its role bindings), and its existing pages are re-placed in their parent's order
 *   (the index among its siblings, its children among theirs). Nothing that exists is made again.
 */
import { mintClientId } from '../../jobs/ids.js';
import { compareSiblings, outOfOrderAmong, slotAmong } from '../../registry/ordering.js';
import { cleanPrefixes, key as nameKey, templateBaseKey } from '../../registry/names.js';
import type { ResolveKind } from '../../registry/index.js';
import type { TreeNode } from '../../tree/index.js';
import { roleForCategory } from '../nations/roles.js';
import { templateIdByName, templateMissingMessage } from '../indextax/rules.js';
import { ownerTypeRules, planOwner, redraftOwnerIndex, virtualNode, type OwnerEnv } from './owner.js';
import {
  repointRoutingLine,
  type ExistingChange,
  type IdentityValue,
  type Issue,
  type PackPlan,
  type PlannedPage,
} from './plan.js';
import { textKey } from './text.js';

type Obj = Record<string, unknown>;

export type TerritoryKind = 'continent' | 'realmship' | 'nation' | 'divineRealm';

export interface TerritoryInput {
  readonly kind: TerritoryKind;
  readonly name: string;
  /** nation: the territory whose Polities holds it (name or id). */
  readonly territory?: string | undefined;
  /** divineRealm: the Divine Realm category it goes in (name or id). */
  readonly category?: string | undefined;
  /** continent, realmship: the continents (or Realmships) parent, when the project has more than one (name or id). */
  readonly parent?: string | undefined;
  /** nation: its short name (`Cantha`), on its entry; subindexes are named with it. */
  readonly shortName?: string | undefined;
  /** nation: the subindexes to make, by nation role (`Institutions`). */
  readonly subindexes?: readonly string[] | undefined;
  readonly scope?: IdentityValue | undefined;
  readonly temporalScope?: IdentityValue | undefined;
  readonly aliases?: readonly string[] | undefined;
  readonly dependencies?: readonly string[] | undefined;
  readonly related?: readonly string[] | undefined;
  /** The Reference's text ("## Purpose" first); absent: a short one is drafted (shown in the preview). */
  readonly markdown?: string | undefined;
  readonly repair?: boolean | undefined;
}

/** What the result names: every page made, with its role, and every existing page re-placed. */
export interface TerritoryMade {
  readonly role: string;
  readonly name: string;
  readonly id: string;
  readonly parent: string;
}

const k = (s: string) => nameKey(cleanPrefixes(s).name.replace(/\s+/g, ' ').trim());
const tidy = (s: string | undefined) => cleanPrefixes((s ?? '').replace(/\s+/g, ' ').trim()).name.trim();

const REFERENCE: Record<TerritoryKind, { type: string; referenceType: string; registry: string }> = {
  continent: { type: 'Place', referenceType: 'Continent Reference', registry: 'territory' },
  realmship: { type: 'Place', referenceType: 'Realmship Reference', registry: 'territory' },
  nation: { type: 'Polity', referenceType: 'Polity Reference', registry: 'nation' },
  divineRealm: { type: 'Place', referenceType: 'Divine Realm Reference', registry: 'divine_realm' },
};

const WORDS: Record<TerritoryKind, string> = {
  continent: 'a continent of Arkona',
  realmship: 'a Realmship of Arkona',
  nation: 'a nation',
  divineRealm: 'a Divine Realm',
};

/** The territory as ONE package plan, and what it makes. */
export async function planTerritory(
  env: OwnerEnv,
  input: TerritoryInput,
): Promise<{ readonly plan: PackPlan; readonly made: readonly TerritoryMade[] }> {
  const { ctx, pack } = env;
  const rules = pack.rules;
  const owners = rules.owners!;
  const tax = rules.indexTaxonomy ?? null;
  const refusals: Issue[] = [];
  const warnings: Issue[] = [];
  const notes: string[] = [];
  const refuse = (code: string, message: string, more: Obj = {}) => refusals.push({ code, message, ...more });
  const children = (id: string) => ctx.tree.children(ctx.projectId, id).data;
  const nodeOf = (id: string) => ctx.tree.node(ctx.projectId, id).data ?? null;
  const indexes = () => ctx.tree.byKind(ctx.projectId, 'index').data;
  const ref = REFERENCE[input.kind];
  const otype = owners.types.find((t) => textKey(t.name) === textKey(ref.type)) ?? owners.types[0]!;
  const type = ownerTypeRules(rules, otype);
  const name = tidy(input.name);
  const empty = (): { plan: PackPlan; made: TerritoryMade[] } => ({ plan: planOf([], [], null), made: [] });
  const planOf = (
    pages: PlannedPage[],
    existing: ExistingChange[],
    extra: Obj | null,
    more: Partial<PackPlan> = {},
  ): PackPlan => ({
    pack,
    type,
    mode: 'new',
    subject: name || 'the territory',
    status: 'authoritative',
    pages,
    existing,
    images: [],
    refusals,
    warnings,
    replacements: [],
    held: [],
    governance: env.governance,
    absent: { reservation: null, under: [], kind: 'owner' },
    target: null,
    notes,
    ...(extra ? { extra } : {}),
    ...more,
  });
  if (!tax) {
    refuse(
      'TERRITORY_RULES_MISSING',
      `The ${pack.name} pack's approved version has no navigation and subject index rules, so a territory cannot be laid out by them. The owner approves the pack's current version on the Packs page.`,
    );
    return empty();
  }
  if (name === '' || name.length > 200) {
    refuse('INVALID_NAME', 'The name (1 to 200 characters) is required.');
    return empty();
  }
  const s = tax.structural;
  const lost = (tax.lostRealmshipParents ?? []).map(k);
  const roles = env.pd.services?.nationTaxonomy?.roleView(ctx.projectId) ?? null;
  const store = ctx.types.store;

  // ---------------------------------------------------------------------------------- the parent
  const byName = (names: readonly string[]) =>
    indexes().filter((n) => names.some((x) => k(x) === k(n.displayName)));
  const resolveIndex = (q: string, among: TreeNode[]): TreeNode[] => {
    const byId = nodeOf(q.trim());
    if (byId && byId.kind === 'index') return [byId];
    return among.filter((n) => k(n.displayName) === k(q));
  };
  let parent: TreeNode | null = null;
  let polities: TreeNode | null = null;
  let territoryNode: TreeNode | null = null;
  if (input.kind === 'continent' || input.kind === 'realmship') {
    const want = input.kind === 'continent' ? s.continentParents : s.realmshipParents;
    const all = byName(want).filter((n) => !lost.includes(k(n.displayName)));
    const hits = input.parent ? all.filter((n) => n.id === input.parent!.trim() || k(n.rawName) === k(input.parent!)) : all;
    if (input.kind === 'realmship') {
      const lostHere = byName(tax.lostRealmshipParents ?? []).flatMap((p) =>
        children(p.id).filter((c) => c.kind === 'index' && k(c.displayName) === k(name)),
      );
      if (lostHere.length > 0)
        refuse(
          'REALMSHIP_LOST',
          `${name} is a lost Realmship (${lostHere[0]!.path.names.join(' / ')}): lost Realmships are not territories, so nothing is made for it here.`,
          { existing: { id: lostHere[0]!.id, name: lostHere[0]!.rawName } },
        );
    }
    if (hits.length === 1) parent = hits[0]!;
    else
      refuse(
        hits.length === 0 ? 'PARENT_NOT_FOUND' : 'PARENT_AMBIGUOUS',
        hits.length === 0
          ? `No ${want.join(' or ')} index in the repository: a ${input.kind} goes directly in it.`
          : `${hits.length} indexes are named ${want.join(' or ')}: give the one meant as parent (its id).`,
      );
  } else if (input.kind === 'nation') {
    if (!input.territory || input.territory.trim() === '')
      refuse(
        'TERRITORY_REQUIRED',
        'A nation goes in its territory’s Polities: name the territory (`territory`).',
      );
    else {
      const territories = [
        ...byName([...s.continentParents, ...s.realmshipParents]).flatMap((p) =>
          children(p.id).filter((c) => c.kind === 'index'),
        ),
        ...[...(roles?.territories.keys() ?? [])].map(nodeOf).filter((n): n is TreeNode => n !== null),
      ].filter((n, i, all) => all.findIndex((x) => x.id === n.id) === i);
      const hits = resolveIndex(input.territory, territories);
      if (hits.length !== 1)
        refuse(
          hits.length === 0 ? 'TERRITORY_NOT_FOUND' : 'TERRITORY_AMBIGUOUS',
          hits.length === 0
            ? `No territory “${input.territory}”: a continent or Realmship index directly in ${[...s.continentParents, ...s.realmshipParents][0]}, or a Territory entry.`
            : `“${input.territory}” names ${hits.length} territories; give the id of the one meant.`,
        );
      else {
        territoryNode = hits[0]!;
        const bound = roles?.bindings.get(territoryNode.id)?.get(owners.nations);
        polities =
          (bound ? nodeOf(bound) : null) ??
          children(territoryNode.id).find(
            (c) =>
              c.kind === 'index' && k(c.displayName) === k(`${territoryNode!.displayName} ${owners.nations}`),
          ) ??
          null;
        if (!polities)
          refuse(
            'NATION_NOT_IN_POLITIES',
            `${territoryNode.rawName} has no ${owners.nations} index, so a nation has nowhere to go: a nation sits inside its territory’s ${owners.nations}. Make the territory whole first (kind "${territoryNode.parentId && byName(s.realmshipParents).some((p) => p.id === territoryNode!.parentId) ? 'realmship' : 'continent'}", repair: true).`,
          );
        else parent = polities;
      }
    }
  } else {
    if (!input.category || input.category.trim() === '')
      refuse(
        'CATEGORY_REQUIRED',
        `A Divine Realm goes in its Divine Realm category: name it (\`category\`: ${s.divineRealmCategories.join(', ')}).`,
      );
    else {
      const cats = byName(s.divineRealmCategories);
      const hits = resolveIndex(input.category, cats);
      if (hits.length === 1) parent = hits[0]!;
      else
        refuse(
          hits.length === 0 ? 'CATEGORY_NOT_FOUND' : 'CATEGORY_AMBIGUOUS',
          hits.length === 0
            ? `No Divine Realm category “${input.category}” (${s.divineRealmCategories.join(', ')}).`
            : `“${input.category}” names ${hits.length} indexes; give the id of the one meant.`,
        );
    }
  }
  if (!parent) return empty();

  // ---------------------------------------------------------------------------------- what exists
  const twin = children(parent.id).find((c) => c.kind === 'index' && k(c.displayName) === k(name)) ?? null;
  const compact =
    input.kind === 'nation' && !twin
      ? (children(parent.id).find((c) => c.kind === 'bsrc' && k(c.displayName).startsWith(`${k(name)} - `)) ??
        null)
      : null;
  const repair = input.repair === true;
  if (twin && !repair) {
    refuse(
      'TERRITORY_EXISTS',
      `${twin.rawName} exists in ${parent.rawName} already. To make it whole (its Reference, categories and registry entry, every page in order), call again with repair: true.`,
      { existing: { id: twin.id, name: twin.rawName }, hint: 'Call again with repair: true.' },
    );
    return empty();
  }
  // Elsewhere under the same kind of parent: a duplicate name.
  if (!twin && (input.kind === 'continent' || input.kind === 'realmship')) {
    const elsewhere = byName([...s.continentParents, ...s.realmshipParents])
      .flatMap((p) => children(p.id))
      .find((c) => c.kind === 'index' && k(c.displayName) === k(name));
    if (elsewhere)
      refuse(
        'TERRITORY_EXISTS',
        `${elsewhere.rawName} exists already (${elsewhere.path.names.join(' / ')}): a territory's name is its own.`,
        { existing: { id: elsewhere.id, name: elsewhere.rawName } },
      );
  }
  if (repair && !twin)
    notes.push(`repair: ${name} does not exist yet in ${parent.rawName}, so it is made whole.`);

  // ---------------------------------------------------------------------------------- templates
  await ctx.types.commands.ensureTemplates({
    ids: Object.values(env.templates).filter((x): x is string => typeof x === 'string'),
    names: [tax.templates.nav],
    nameKey: (x) => templateBaseKey(cleanPrefixes(x).name),
    reason: 'a territory’s template was missing from the list as last read',
  });
  const indexTid = env.templates[owners.index.template] ?? null;
  const tplName = (id: string | null) =>
    (id && ctx.types.store.templates().templates.find((x) => x.id === id)?.name) ?? '?';
  const navTid = templateIdByName(ctx.types.store.templates().templates, tax.templates.nav, (x) =>
    templateBaseKey(cleanPrefixes(x).name),
  );
  const needsNav =
    input.kind === 'continent' || input.kind === 'realmship' || (input.subindexes?.length ?? 0) > 0;
  if (!twin && !indexTid)
    refuse(
      'PACK_TEMPLATE_UNSET',
      `The ${pack.name} pack has no ${owners.index.template} template for this project. The owner refreshes the project's templates (Repository Mappings) and approves the pack again on the Packs page.`,
    );
  if (needsNav && !navTid)
    refuse('TEMPLATE_MISSING', templateMissingMessage(tax), { template: tax.templates.nav });

  // ---------------------------------------------------------------------------------- the index
  const made: TerritoryMade[] = [];
  const pages: PlannedPage[] = [];
  const existing: ExistingChange[] = [];
  const indexId = twin?.id ?? mintClientId();
  const indexRaw = `[INDEX] ${name}`;
  const indexRule = ownerTypeRules(rules, otype).roles.find((r) => r.role === 'index')!;
  const indexPage = (
    key: string,
    id: string,
    raw: string,
    parentRef: PlannedPage['parent'],
    parentName: string,
    tid: string | null,
    note: string,
  ): PlannedPage => ({
    key,
    id,
    rawName: raw,
    displayName: raw.replace(/^\[(?:INDEX|NAV)\]\s*/, ''),
    kind: 'index',
    parent: parentRef,
    templateId: tid ?? 'missing',
    facts: null,
    parentName,
    templateName: tplName(tid),
    status: null,
    role: 'index',
    rule: indexRule,
    templateRole: indexRule.template,
    subject: raw.replace(/^\[(?:INDEX|NAV)\]\s*/, ''),
    referenceType: null,
    scope: null,
    factValues: [],
    gatedKeys: [],
    templateKeys: null,
    linkTargets: [],
    markdown: null,
    blocks: null,
    drafted: true,
    images: [],
    headings: [],
    notes: [note],
  });
  if (!twin)
    pages.push(
      indexPage(
        'index',
        indexId,
        indexRaw,
        { existing: parent.id },
        parent.rawName,
        indexTid,
        `the ${input.kind === 'divineRealm' ? 'Divine Realm' : input.kind}'s subject index`,
      ),
    );
  const indexNode: TreeNode = twin ?? virtualNode({ ...pages[0]!, tags: [] }, parent);
  const indexRef = (): PlannedPage['parent'] => (twin ? { existing: twin.id } : { item: 'index' });

  // ---------------------------------------------------------------------------------- the Reference
  const role = rules.referenceTypes?.categories
    .flatMap((c) => c.types)
    .find((t) => textKey(t.name) === textKey(ref.referenceType))?.role;
  const descriptor = role ?? ref.referenceType.replace(/\s+Reference$/, '');
  const hasRef = twin
    ? children(twin.id).find(
        (c) =>
          c.kind === 'bsrc' &&
          (textKey(c.referenceType ?? '') === textKey(ref.referenceType) ||
            k(c.displayName).startsWith(`${k(name)} - `)),
      )
    : null;
  let reference: PlannedPage | null = null;
  if (compact) {
    // An existing compact Polity Reference: moved into the new index, as promoteNation does.
    existing.push({
      kind: 'move',
      page: ctx.types.resolveOne(compact.id),
      to: { item: 'index' },
      toName: indexRaw,
      name: compact.rawName,
    });
    notes.push(
      `${compact.rawName} is ${name}'s compact Reference: it moves into the new ${indexRaw} (its id, Dependencies and tags kept) instead of being made again.`,
    );
    const r = await repointRoutingLine(
      { pd: env.pd, mctx: env.mctx, tool: env.tool, ctx, type },
      parent,
      { id: compact.id, rawName: compact.rawName },
      { id: indexId, rawName: indexRaw },
      refuse,
      (_c, m) => notes.push(m),
    );
    if (r) existing.push(r);
  } else if (!hasRef) {
    const ownerId = mintClientId();
    const plan = await planOwner(
      env,
      {
        type: otype.name,
        name,
        descriptor,
        status: 'authoritative',
        home: twin ? twin.id : indexRaw,
        referenceType: ref.referenceType,
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.temporalScope !== undefined ? { temporalScope: input.temporalScope } : {}),
        ...(input.dependencies ? { dependencies: input.dependencies } : {}),
        ...(input.related ? { related: input.related } : {}),
        markdown:
          input.markdown ??
          `## Purpose\n\nThe reference for ${name}, ${WORDS[input.kind]}: what it is and what belongs to it.\n\n## Source Boundaries\n\nThis page holds ${name} as a whole; what belongs to it has its own pages under ${indexRaw}.\n\n## Unresolved Material\n\nNone recorded yet.\n`,
      },
      {
        virtual: twin ? [] : [indexNode],
        ...(input.kind === 'nation' && !twin ? { nations: [{ id: indexId, name }] } : {}),
        homeId: indexId,
        homeAllowed: `the ${input.kind === 'divineRealm' ? 'Divine Realm' : input.kind}’s own index (arkona_create_territory)`,
        ownerId,
        owners: new Map(),
      },
    );
    refusals.push(...plan.refusals);
    warnings.push(...plan.warnings);
    notes.push(...plan.notes.filter((n) => !n.startsWith('status "authoritative"')));
    if (input.markdown === undefined)
      notes.push(
        `${name}'s Reference text is drafted (Purpose, Source Boundaries, Unresolved Material); fill it in with write_page.`,
      );
    const owner = plan.pages.find((p) => p.key === 'owner');
    if (owner) {
      reference = {
        ...owner,
        key: 'reference',
        parent: indexRef(),
        parentName: twin?.rawName ?? indexRaw,
        ...(input.aliases?.length ? { aliases: [...input.aliases] } : {}),
      };
      pages.push(reference);
      // Its routing line in an existing index (repair); a new index's text lists it.
      existing.push(...plan.existing);
    }
  } else notes.push(`${hasRef.rawName} is ${name}'s Reference already: it is kept.`);

  // ---------------------------------------------------------------------------------- categories, subindexes
  const bindings = roles?.bindings.get(indexId) ?? new Map<string, string>();
  const roleBinds: { role: string; nodeId: string; name: string }[] = [];
  if (input.kind === 'continent' || input.kind === 'realmship') {
    const required = tax.requiredTerritoryCategories ?? s.continentCategories;
    const placed = new Map<string, { id: string; existing: boolean }>();
    // Parents first (Historical Events before Conflicts).
    const order = [...required].sort(
      (a, b) => (tax.categoryParents?.[a] ? 1 : 0) - (tax.categoryParents?.[b] ? 1 : 0),
    );
    for (const c of order) {
      const within = tax.categoryParents?.[c] ?? null;
      const host = within ? placed.get(within) : { id: indexId, existing: twin !== null };
      const want = `${name} ${c}`;
      const bound = bindings.get(c);
      const there =
        (bound ? nodeOf(bound) : null) ??
        (host?.existing
          ? (children(host.id).find((x) => x.kind === 'index' && k(x.displayName) === k(want)) ?? null)
          : null) ??
        (twin
          ? (children(twin.id).find((x) => x.kind === 'index' && k(x.displayName) === k(want)) ?? null)
          : null);
      if (there) {
        placed.set(c, { id: there.id, existing: true });
        if (!bound) roleBinds.push({ role: c, nodeId: there.id, name: there.rawName });
        continue;
      }
      const id = mintClientId();
      const hostRef: PlannedPage['parent'] = !host
        ? indexRef()
        : host.existing
          ? { existing: host.id }
          : host.id === indexId
            ? { item: 'index' }
            : { item: `category:${within}` };
      const hostName = !host || host.id === indexId ? indexRaw : `[NAV] ${name} ${within}`;
      pages.push(
        indexPage(`category:${c}`, id, `[NAV] ${want}`, hostRef, hostName, navTid, `the ${c} category`),
      );
      placed.set(c, { id, existing: false });
      roleBinds.push({ role: c, nodeId: id, name: `[NAV] ${want}` });
    }
  } else if (input.kind === 'nation' && (input.subindexes?.length ?? 0) > 0) {
    const all = tax.nationRoles ?? [];
    const short = tidy(input.shortName) || null;
    for (const r of input.subindexes ?? []) {
      const roleName = all.find((x) => k(x) === k(r)) ?? roleForCategory(tax, r);
      if (!roleName) {
        refuse('NATION_ROLE_UNKNOWN', `“${r}” is not one of the nation roles (${all.join(', ')}).`, {
          role: r,
        });
        continue;
      }
      if (bindings.get(roleName)) {
        notes.push(`${name}'s ${roleName} is bound already: no subindex is made for it.`);
        continue;
      }
      const want = `${short ?? name} ${roleName}`;
      const there = twin
        ? children(twin.id).find((x) => x.kind === 'index' && k(x.displayName) === k(want))
        : undefined;
      if (there) {
        roleBinds.push({ role: roleName, nodeId: there.id, name: there.rawName });
        continue;
      }
      const id = mintClientId();
      pages.push(
        indexPage(
          `subindex:${roleName}`,
          id,
          `[NAV] ${want}`,
          indexRef(),
          twin?.rawName ?? indexRaw,
          navTid,
          `the nation’s ${roleName}`,
        ),
      );
      roleBinds.push({ role: roleName, nodeId: id, name: `[NAV] ${want}` });
    }
  }

  // ---------------------------------------------------------------------------------- the new index's text
  if (!twin) {
    const at = pages.findIndex((p) => p.key === 'index');
    const kids = pages
      .filter((p) => 'item' in p.parent && p.parent.item === 'index')
      .map((p) => ({ id: p.id, name: p.rawName, scope: p.scope }));
    const moved = compact ? [{ id: compact.id, name: compact.rawName, scope: compact.scope }] : [];
    pages[at] = redraftOwnerIndex(env, pages[at]!, [...moved, ...kids]);
    for (let x = 0; x < pages.length; x++) {
      const p = pages[x]!;
      if (p.key.startsWith('category:') && p.markdown === null) {
        const sub = pages
          .filter((q) => 'item' in q.parent && q.parent.item === p.key)
          .map((q) => ({ id: q.id, name: q.rawName, scope: null }));
        pages[x] = redraftOwnerIndex(env, p, sub, true);
      }
    }
  } else
    for (let x = 0; x < pages.length; x++) {
      const p = pages[x]!;
      if (p.kind === 'index' && p.markdown === null) pages[x] = redraftOwnerIndex(env, p, [], true);
    }

  // ---------------------------------------------------------------------------------- repair: re-placing
  if (twin) {
    const cmpOf = (id: string) => ctx.types.orderFor?.(id) ?? compareSiblings;
    const place = (n: TreeNode, parentNode: TreeNode) =>
      existing.push({
        kind: 'place',
        page: ctx.types.resolveOne(n.id),
        parentId: parentNode.id,
        parentName: parentNode.rawName,
      });
    // The territory's own index among its parent's siblings: only it is moved (never another territory's page).
    const sibs = children(parent.id);
    const at = sibs.findIndex((x) => x.id === twin.id);
    const slot = slotAmong(
      sibs.filter((x) => x.id !== twin.id),
      twin.displayName,
      twin.kind as ResolveKind,
      cmpOf(parent.id),
      twin.indexRole ?? 'subject',
    );
    const inSlot =
      (slot.after !== undefined && sibs[at - 1]?.id === slot.after) ||
      (slot.before !== undefined && sibs[at + 1]?.id === slot.before) ||
      (slot.after === undefined && slot.before === undefined);
    if (!inSlot) place(twin, parent);
    // Its own pages among theirs: the fewest moves.
    const within = (parentNode: TreeNode) => {
      for (const o of outOfOrderAmong(children(parentNode.id), cmpOf(parentNode.id)))
        place(nodeOf(o.node.id) ?? twin, parentNode);
    };
    within(twin);
    for (const c of children(twin.id)) if (c.kind === 'index') within(c);
  }

  // ---------------------------------------------------------------------------------- the registry
  const entry = store.entryBySource(indexId);
  const kindOfRegistry = ref.registry as 'territory' | 'nation' | 'divine_realm';
  const regType = store.typeByKind(kindOfRegistry);
  const seeded = regType?.taxonomySeededAt != null;
  if (!entry) {
    if (!seeded)
      notes.push(
        `The ${kindOfRegistry === 'divine_realm' ? 'Divine Realm' : kindOfRegistry === 'nation' ? 'Nation' : 'Territory'} type is not seeded yet, so no entry is recorded for ${name} (the owner seeds it on Repository Mappings; ${name} is then found by its place).`,
      );
  } else notes.push(`${name} has its registry entry already (${entry.plural}).`);
  const taxonomy =
    !entry && seeded
      ? [
          {
            resourceId: indexId,
            plural: name,
            parentNodeId: parent.id,
            kind: kindOfRegistry,
            ...(input.kind === 'nation' && tidy(input.shortName) ? { shortName: tidy(input.shortName) } : {}),
          },
        ]
      : [];
  const bindable = seeded || entry !== undefined;
  const rolesOut = bindable
    ? roleBinds.map((b) => ({
        ownerNodeId: indexId,
        ownerName: name,
        role: b.role,
        nodeId: b.nodeId,
        name: b.name,
      }))
    : [];

  // ---------------------------------------------------------------------------------- what it makes
  for (const p of pages)
    made.push({
      role: p.key === 'index' ? 'index' : p.key === 'reference' ? 'reference' : p.key,
      name: p.rawName,
      id: p.id,
      parent: p.parentName,
    });
  const reservations = [`territory:${parent.id}:${k(name)}`];
  const under = [
    ...(twin ? [] : [{ parentId: parent.id, names: [name], code: 'TERRITORY_EXISTS' }]),
    ...(twin
      ? pages
          .filter((p) => 'existing' in p.parent && p.parent.existing === twin.id)
          .map((p) => ({ parentId: twin.id, names: [p.displayName], code: 'TERRITORY_PAGE_EXISTS' }))
      : []),
  ];
  if (twin && pages.length === 0 && existing.length === 0 && taxonomy.length === 0 && rolesOut.length === 0)
    notes.push(`${twin.rawName} is whole and in order already: nothing to repair.`);
  return {
    plan: planOf(
      pages,
      existing,
      {
        territory: {
          kind: input.kind,
          name,
          parent: { id: parent.id, name: parent.rawName },
          ...(territoryNode ? { territory: { id: territoryNode.id, name: territoryNode.rawName } } : {}),
          ...(twin ? { repair: { id: twin.id, name: twin.rawName } } : {}),
          made,
          ...(existing.some((c) => c.kind === 'place')
            ? {
                replaced: existing
                  .filter((c): c is Extract<ExistingChange, { kind: 'place' }> => c.kind === 'place')
                  .map((c) => ({ name: c.page.rawName, in: c.parentName })),
              }
            : {}),
          registry: {
            entry: entry
              ? 'exists'
              : taxonomy.length > 0
                ? 'recorded when the job succeeds'
                : 'not recorded (type not seeded)',
            roles: rolesOut.map((r) => ({ role: r.role, index: r.name })),
          },
        },
      },
      {
        absent: {
          reservation: null,
          reservations,
          under,
          ...(compact
            ? {
                present: [
                  {
                    resourceId: compact.id,
                    parentId: parent.id,
                    name: compact.rawName,
                    code: 'NATION_REFERENCE_MOVED',
                  },
                ],
              }
            : {}),
          kind: 'owner',
        },
        ...(taxonomy.length ? { taxonomy } : {}),
        ...(rolesOut.length ? { roles: rolesOut } : {}),
        ...(compact
          ? {
              canonical: {
                reason: `moves the Authoritative page ${compact.rawName} into the new ${indexRaw}`,
              },
            }
          : {}),
      },
    ),
    made,
  };
}
