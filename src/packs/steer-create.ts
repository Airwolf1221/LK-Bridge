/**
 * v3 F13 (ADR 0083, C2 and C2b): steering creation on a pack project. An agent made several owners with
 * `create_many_resources`, and a whole continent with a series of `lk_api_write createResourceFromTemplate` calls; both
 * skip everything the pack does (homes by role, the Reference Type vocabulary, templated names, required fields,
 * Dependencies, the Core upgrade, ordered places, the territory registry). On a project with an APPROVED setting pack,
 * a create is therefore classified before anything is sent:
 *
 * - a substantive source (`[BSRC]` or `[BWRK]`, outside Narratives) whose template is one the pack's owner types use,
 *   or whose Reference Type is in an owner type's category: `USE_ARKONA_CREATE_OWNER`, with a ready-made `owners` entry;
 * - a character's page (a character template, or a Reference Type of the Character category):
 *   `USE_ARKONA_CREATE_CHARACTER`, with a ready-made call;
 * - a territory, a nation or a Divine Realm (an index directly in a continents or Realmships parent, in a Polities
 *   index, or in a Divine Realm category; a Continent or Realmship Reference): `USE_ARKONA_CREATE_TERRITORY`;
 * - any other index, from the low-level tools only: `USE_CREATE_INDEX` (create_many_resources' index items stay
 *   allowed, as they were);
 * - anything under Narratives (the Life Map path), and anything with `plainCreate: { reason }` (the owner's own
 *   exception, shown on Review), is allowed.
 *
 * Pure: it reads the pack, its attachment and the tree the caller hands it; no LegendKeeper request.
 */
import { factKey } from '../facts/index.js';
import { inNarratives, narrativeScope, type NarrativeScope } from '../narrative/scope.js';
import { cleanPrefixes, key as nameKey } from '../registry/names.js';
import { classifyName } from '../tree/classify.js';
import type { TreeNode } from '../tree/types.js';
import { textKey } from './engine/text.js';
import type { Packs } from './service.js';
import type { Pack } from './types.js';

type Obj = Record<string, unknown>;

export const USE_ARKONA_CREATE_OWNER = 'USE_ARKONA_CREATE_OWNER';
export const USE_ARKONA_CREATE_CHARACTER = 'USE_ARKONA_CREATE_CHARACTER';
export const USE_CREATE_INDEX = 'USE_CREATE_INDEX';
export const USE_ARKONA_CREATE_TERRITORY = 'USE_ARKONA_CREATE_TERRITORY';

/** What steering needs of a project: its approved pack, the templates it maps, and Narratives. */
export interface SteerContext {
  readonly pack: Pack;
  readonly prefix: string;
  /** Template id → the pack's role for it (`polity`, `core`, `index`, …). */
  readonly roleOf: ReadonlyMap<string, string>;
  readonly narratives: NarrativeScope | null;
}

/** One create, as the steering reads it. */
export interface SteerItem {
  /** The caller's key (create_many_resources), or its position in a batch. */
  readonly key?: string | undefined;
  /** The page's full name, with its prefix. */
  readonly rawName: string;
  readonly templateId: string | null;
  /** The existing parent; null when it is another item of the request (or the root). */
  readonly parent: TreeNode | null;
  /** The parent as given (for the ready-made call), when it is not an existing page. */
  readonly parentLabel?: string | undefined;
  readonly facts?: Readonly<Record<string, unknown>> | undefined;
  readonly links?: Readonly<Record<string, { readonly add: readonly unknown[] }>> | undefined;
  /** The low-level tools (lk_api_write, lk_api_batch): an index is steered to create_index too. */
  readonly low: boolean;
}

export interface SteerVerdict {
  readonly code: string;
  readonly useTool: string;
  readonly why: string;
  /** The ready-made call: the tool and its arguments (an `owners` entry for USE_ARKONA_CREATE_OWNER). */
  readonly call: { readonly tool: string; readonly args: Obj };
  /** What the ready-made call still needs from the agent (ask the owner; never invent it). */
  readonly missing: readonly string[];
}

/** The steering context of a project, or null when no approved pack is attached (nothing is steered). */
export function steeringContext(
  packs: Pick<Packs, 'forProject' | 'attachment'> | undefined,
  queries: Parameters<typeof narrativeScope>[1],
  projectId: string,
): SteerContext | null {
  const pack = packs?.forProject(projectId).find((p) => p.approved !== null && p.rules.owners) ?? null;
  if (!pack || !packs) return null;
  const attachment = packs.attachment(pack.id, projectId);
  const roleOf = new Map<string, string>();
  for (const [role, id] of Object.entries(attachment?.templates ?? {})) if (id) roleOf.set(id, role);
  let narratives: NarrativeScope | null;
  try {
    narratives = narrativeScope(packs as never, queries, projectId);
  } catch {
    narratives = null;
  }
  return { pack, prefix: pack.prefix, roleOf, narratives };
}

const k = (s: string) => nameKey(cleanPrefixes(s).name.replace(/\s+/g, ' ').trim());

/** A fact's plain value (a string, or `{ markdown }`), or null. */
function factText(facts: SteerItem['facts'], key: string): string | null {
  if (!facts) return null;
  for (const [f, v] of Object.entries(facts)) {
    if (factKey(f) !== factKey(key)) continue;
    if (typeof v === 'string') return v.trim() || null;
    if (v && typeof v === 'object' && typeof (v as Obj).markdown === 'string')
      return String((v as Obj).markdown).trim() || null;
  }
  return null;
}

/** The vocabulary category a Reference Type belongs to (its canonical name or an alias), or null. */
function categoryOfType(pack: Pack, referenceType: string | null): string | null {
  if (!referenceType) return null;
  const want = textKey(referenceType);
  for (const c of pack.rules.referenceTypes?.categories ?? [])
    for (const t of c.types)
      if (textKey(t.name) === want || (t.aliases ?? []).some((a) => textKey(a) === want)) return c.category;
  return null;
}

/** Where a new index sits, as a territorial subject: a continent, a Realmship, a nation or a Divine Realm. */
export function territoryKindOf(
  pack: Pack,
  parent: Pick<TreeNode, 'displayName' | 'kind'> | null,
): 'continent' | 'realmship' | 'nation' | 'divineRealm' | null {
  const s = pack.rules.indexTaxonomy?.structural;
  if (!s || !parent || parent.kind !== 'index') return null;
  const name = k(parent.displayName);
  if (s.continentParents.some((p) => k(p) === name)) return 'continent';
  const lost = (pack.rules.indexTaxonomy?.lostRealmshipParents ?? []).map(k);
  if (s.realmshipParents.some((p) => k(p) === name) && !lost.includes(name)) return 'realmship';
  const nations = pack.rules.owners?.nations ?? 'Polities';
  if (name.endsWith(` ${k(nations)}`) && name.length > nations.length + 1) return 'nation';
  if (s.divineRealmCategories.some((c) => k(c) === name)) return 'divineRealm';
  return null;
}

/** Steering for one create; null when it is allowed as it is. */
export function steerCreate(c: SteerContext, item: SteerItem): SteerVerdict | null {
  if (inNarratives(c.narratives, item.parent)) return null;
  const pack = c.pack;
  const owners = pack.rules.owners!;
  const cls = classifyName(item.rawName);
  const display = cls.displayName.trim();
  const role = item.templateId ? (c.roleOf.get(item.templateId) ?? null) : null;
  const referenceType = factText(item.facts, 'Reference Type');
  const category = categoryOfType(pack, referenceType);
  const home = item.parent ? item.parent.displayName : (item.parentLabel ?? null);
  const status: 'working' | 'authoritative' = cls.kind === 'bwrk' ? 'working' : 'authoritative';

  // ---------------------------------------------------------------------------------- indexes
  if (cls.kind === 'index' || role === owners.index.template) {
    const territory = territoryKindOf(pack, item.parent);
    if (territory)
      return territoryVerdict(
        c,
        territory,
        display,
        item,
        'an index made directly where territorial subjects live',
      );
    if (!item.low) return null; // create_many_resources' index items stay allowed (create_index is still the right tool)
    return {
      code: USE_CREATE_INDEX,
      useTool: 'create_index',
      why: 'an index made with the low-level tools lands at LegendKeeper’s default place, without its [NAV] or [INDEX] role, its tags or its template',
      call: {
        tool: 'create_index',
        args: {
          name: display,
          role: cls.role === 'nav' ? 'nav' : 'subject',
          ...(home ? { parent: item.parent?.id ?? home } : {}),
        },
      },
      missing: [],
    };
  }
  if (cls.kind !== 'bsrc' && cls.kind !== 'bwrk') return null;

  // ---------------------------------------------------------------------------------- territories' References
  const at = display.indexOf(' - ');
  const subject = (at < 0 ? display : display.slice(0, at)).trim();
  const descriptor = at < 0 ? null : display.slice(at + 3).trim();
  const territoryRef = [referenceType ?? '', descriptor ?? ''].map(textKey);
  if (territoryRef.some((x) => x === 'continent' || x === 'continent reference'))
    return territoryVerdict(c, 'continent', subject, item, 'a Continent Reference');
  if (territoryRef.some((x) => x === 'realmship' || x === 'realmship reference'))
    return territoryVerdict(c, 'realmship', subject, item, 'a Realmship Reference');

  // ---------------------------------------------------------------------------------- characters
  const characterType = pack.rules.types.find((t) => t.hook === 'character') ?? null;
  const characterRoles = new Set(
    (characterType?.roles ?? [])
      .map((r) => r.template)
      .filter((t) => t !== owners.index.template && !owners.types.some((o) => o.template === t)),
  );
  const isCharacter =
    (role !== null && characterRoles.has(role)) ||
    (category !== null && characterType !== null && textKey(category) === textKey(characterType.name));
  if (isCharacter)
    return {
      code: USE_ARKONA_CREATE_CHARACTER,
      useTool: `${c.prefix}create_character`,
      why: 'a character’s page',
      call: {
        tool: `${c.prefix}create_character`,
        args: {
          name: subject,
          depth: 'compact',
          status,
          identity: {},
          pages: [
            {
              role: 'compact',
              ...(factText(item.facts, 'Scope') ? { scope: factText(item.facts, 'Scope') } : {}),
            },
          ],
          dryRun: true,
        },
      },
      missing: [
        'identity (givenName, surname, race, namingCulture, lifeState, temporalScope: ask the owner)',
        'pages[0].markdown',
      ],
    };

  // ---------------------------------------------------------------------------------- owners
  // M1 (ADR 0093): a map page (its Reference Type, its `- Map` name or the map template) is the owner type Map, before
  // its category (Place) would name the Place type.
  const maps = pack.rules.maps;
  const mapType =
    maps &&
    ((referenceType !== null && textKey(referenceType) === textKey(maps.referenceType)) ||
      (descriptor !== null && textKey(descriptor) === textKey(maps.role)) ||
      (role !== null &&
        owners.types.some((t) => t.template === role && textKey(t.name) === textKey(maps.type))))
      ? owners.types.find((t) => textKey(t.name) === textKey(maps.type))
      : undefined;
  const byCategory = mapType
    ? mapType
    : category
      ? owners.types.find((t) => textKey(t.primary) === textKey(category) && t !== mapTypeOf(pack))
      : undefined;
  const byTemplate = role ? owners.types.filter((t) => t.template === role) : [];
  const type = byCategory ?? byTemplate[0];
  if (!type) return null;
  const scope = factText(item.facts, 'Scope');
  const temporalScope = factText(item.facts, 'Temporal Scope');
  const linkList = (title: string): string[] => {
    const l = Object.entries(item.links ?? {}).find(([t]) => factKey(t) === factKey(title))?.[1];
    return (l?.add ?? [])
      .map((x) =>
        typeof x === 'string'
          ? x
          : x && typeof x === 'object' && typeof (x as Obj).page === 'string'
            ? ((x as Obj).page as string)
            : '',
      )
      .filter((x) => x !== '');
  };
  const dependencies = linkList(pack.rules.sidebar.dependencies);
  const related = linkList(pack.rules.sidebar.related);
  const isMap = mapType !== undefined && type === mapType;
  const entry: Obj = {
    ...(item.key ? { key: item.key } : {}),
    type: type.name,
    name: subject,
    ...(descriptor && !isMap ? { descriptor } : {}),
    ...(home ? { home: item.parent?.id ?? home } : {}),
    status,
    ...(referenceType && !isMap ? { referenceType } : {}),
    ...(scope ? { scope } : {}),
    ...(temporalScope ? { temporalScope } : {}),
    ...(dependencies.length ? { dependencies } : {}),
    ...(related.length ? { related } : {}),
  };
  const missing = [
    // Only the template says it, and several types share it: the type is the agent's to choose (ask the owner).
    ...(!byCategory && byTemplate.length > 1
      ? [`type (one of ${byTemplate.map((t) => t.name).join(', ')})`]
      : []),
    ...(home ? [] : ['home (the index it goes in)']),
    ...(referenceType || isMap ? [] : ['referenceType (from the vocabulary: arkona_reference_types)']),
    ...(scope ? [] : ['scope']),
    ...(temporalScope ? [] : ['temporalScope']),
    'markdown (the page text, “## Purpose” first)',
  ];
  return {
    code: USE_ARKONA_CREATE_OWNER,
    useTool: `${c.prefix}create_owner`,
    why: isMap
      ? `a map page (${maps!.referenceType}): one per mapped area, beside its World or Continent Reference`
      : byCategory
        ? `a ${type.name} owner (its Reference Type is in the ${category} category)`
        : byTemplate.length > 1
          ? `an owner page (its template is the pack’s ${role} template, which ${byTemplate.map((t) => t.name).join(', ')} pages share)`
          : `a ${type.name} owner (its template is the pack’s ${role} template)`,
    call: { tool: `${c.prefix}create_owner`, args: { owners: [entry] } },
    missing,
  };
}

function territoryVerdict(
  c: SteerContext,
  kind: 'continent' | 'realmship' | 'nation' | 'divineRealm',
  name: string,
  item: SteerItem,
  what: string,
): SteerVerdict {
  const scope = factText(item.facts, 'Scope');
  const temporalScope = factText(item.facts, 'Temporal Scope');
  return {
    code: USE_ARKONA_CREATE_TERRITORY,
    useTool: `${c.prefix}create_territory`,
    why: `${what}: a ${kind === 'divineRealm' ? 'Divine Realm' : kind} is made whole by ${c.prefix}create_territory (its index, its Reference, its categories, its registry entry), each page in its ordered place`,
    call: {
      tool: `${c.prefix}create_territory`,
      args: {
        kind,
        name: cleanPrefixes(name).name.trim(),
        ...(kind === 'nation' && item.parent ? { territory: item.parent.id } : {}),
        ...(kind === 'divineRealm' && item.parent ? { category: item.parent.displayName } : {}),
        ...(scope ? { scope } : {}),
        ...(temporalScope ? { temporalScope } : {}),
        dryRun: true,
      },
    },
    missing: [...(scope ? [] : ['scope']), ...(temporalScope ? [] : ['temporalScope'])],
  };
}

/** The refusal body for one steered create (the single tools). */
export function steerRefusal(v: SteerVerdict, what: string): Obj & { code: string; message: string } {
  return {
    code: v.code,
    message: `${what} is ${v.why}: on a project with a setting pack it is made with ${v.useTool}, which keeps the pack’s rules (homes by role, the Reference Type vocabulary, templated names, required fields, Dependencies, ordered places). Nothing was written. Call ${v.useTool} with the ready-made call (${v.missing.length ? `it still needs: ${v.missing.join('; ')}` : 'complete as it is'}). Only when the owner has decided otherwise, pass plainCreate: { reason } (the reason is shown on the Review page).`,
    useTool: v.useTool,
    suggestion: v.call,
    ...(v.missing.length ? { missing: v.missing } : {}),
  };
}

/** The refusal body for several steered creates (create_many_resources, lk_api_batch): every one, and one call each tool. */
export function steerRefusals(
  refused: readonly { readonly key: string; readonly what: string; readonly verdict: SteerVerdict }[],
  tool: string,
): Obj & { code: string; message: string } {
  const first = refused[0]!.verdict;
  const owners = refused.filter((r) => r.verdict.code === USE_ARKONA_CREATE_OWNER);
  const others = refused.filter((r) => r.verdict.code !== USE_ARKONA_CREATE_OWNER);
  const suggestion: Obj[] = [];
  if (owners.length > 0)
    suggestion.push({
      tool: owners[0]!.verdict.useTool,
      args: {
        owners: owners.map((r) => ((r.verdict.call.args.owners as Obj[]) ?? [])[0]),
      },
    });
  for (const r of others) suggestion.push({ ...r.verdict.call, for: r.key });
  return {
    code: first.code,
    message: `${tool}: ${refused.length} item${refused.length === 1 ? '' : 's'} ${refused.length === 1 ? 'is' : 'are'} made with the pack’s tools on a project with a setting pack (${refused
      .map((r) => `${r.what}: ${r.verdict.useTool}`)
      .join(
        '; ',
      )}). Nothing was written. ${owners.length > 0 ? `Make the owners with ONE ${owners[0]!.verdict.useTool} call (its batch form, owners: the ready-made entries in suggestion; add each one's markdown and anything listed as missing). ` : ''}Narrative pages under Narratives and the owner's own exceptions (plainCreate: { reason }) are allowed.`,
    useTool: first.useTool,
    refused: refused.map((r) => ({
      key: r.key,
      code: r.verdict.code,
      useTool: r.verdict.useTool,
      missing: r.verdict.missing,
    })),
    suggestion,
  };
}

/** M1: the pack's owner type that makes map pages, or undefined. */
function mapTypeOf(pack: Pack) {
  const m = pack.rules.maps;
  return m ? pack.rules.owners?.types.find((t) => textKey(t.name) === textKey(m.type)) : undefined;
}
