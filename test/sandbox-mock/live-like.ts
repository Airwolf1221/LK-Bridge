/* eslint-disable @typescript-eslint/no-explicit-any -- mock blocks are untyped JSON */
/**
 * R4 A4 (docs/reviews/r4.md 2.4): a LIVE-LIKE mock world for the sandbox checks' dry runs. On the server the state a
 * check copies from the bridge's database (`copyBridgeState`) is the owner's, as normal use leaves it, not the seed's:
 * the fresh worlds of the ordinary dry runs hid every A4 finding. This makes a mock world (any world built on the owners
 * world, its governance documents in `test`) look like the owner's, in the WORLD's database, which is what a check
 * copies. Each part is asked for by name (a dry run proving one finding takes only its own; `LIVE` takes them all, and
 * every check that copies the bridge's state runs on it, R4 A4-07); each step is one the owner takes, in the world:
 *
 * - **the Approved Supplementary Tags changed** from the seed's (Cosmology taken off, Prehistory added): the Tagging
 *   Standard's sentence edited, and the version the governance check then offers approved (skipped where the world's
 *   pack has no supplementary rule: the appraisal world's, without retag rules);
 * - **the Reference Type Vocabulary published** under Source Formatting's Sidebar Metadata, which pins it (as the seed
 *   does), in the product's own rendering of the seed's lists ("Publish vocabulary" with no decision), and the version
 *   the governance check offers (the section its authority) approved;
 * - **the index tag rule published** as the owner's reviewer wrote it: the Tagging Standard's "Navigation and Subject
 *   Index Tags" pinned (as the seed pins it) and written with the words asked, in the form asked (the Narratives line,
 *   or the older form with a story line), and the version the governance check offers approved;
 * - **Territory and Nation seeded with roles**, from the owner's approved index classification (LIVE_TREE): a territory
 *   with its eight category indexes, and a nation with two subindexes, one bound by its name, one by the owner's mapping
 *   on the Nation Subindexes page and "Add missing" (a binding no name derives again);
 * - **the per-project switches set** as the owner set them on `test`, some off (LIVE_SWITCHES);
 * - **the governance read from project `arkona`**, which a sandbox runtime never registers, as on the server (the
 *   sources' places only: the approval stands).
 */
import { ROOT } from '../discover/world.js';
import { PROJECT, type Stack } from '../tools/helpers.js';
import type { TreeModel } from '../tree/model.js';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import { indexTagSectionText, NARRATIVE_EXCLUSION_LINE } from '../../src/packs/indextax/rules.js';
import { effectiveVocabulary } from '../../src/packs/reftypes/service.js';
import { spliceSection } from '../../src/packs/reftypes/vocabulary.js';
import { headingKey, joinTagList, sectionBlocksOf } from '../../src/packs/sections.js';
import { ProjectStore } from '../../src/projects/index.js';

type Obj = Record<string, any>;

/** What the live-like state needs of a mock world (every world built on the owners world has it). */
export interface LiveLikeTarget {
  readonly stack: Stack;
  readonly repo: TreeModel;
  readonly governanceDocs: Record<'architecture' | 'formatting' | 'tagging', string>;
}

/** The Approved Supplementary Tags as the owner changed them (the seed's: Cosmology, Chronology, Setting Framework). */
export const LIVE_SUPPLEMENTARY = ['Chronology', 'Setting Framework', 'Prehistory'] as const;

/** The index tag rule as the owner's reviewer wrote it: its words, and whether it states the Narratives line. */
export interface LiveIndexTags {
  readonly navTag: string;
  readonly character: string;
  /** True: the Narratives line (the current form); false: the older form, a story line in its place. */
  readonly narrativeGrammar: boolean;
}

/** The seed's words, in the older form (a live section written before the Narratives line was ruled). */
export const OLDER_FORM: LiveIndexTags = {
  navTag: 'Navigation',
  character: 'Character',
  narrativeGrammar: false,
};

/** The index tag rule's words as the owner's reviewer wrote them (the seed's: Navigation and Character). */
export const LIVE_WORDS = { navTag: 'Routing', character: 'Person' } as const;

/** The per-project switches as the owner set them on `test`: some off (each is on unless set off). */
export const LIVE_SWITCHES: Readonly<Record<string, boolean>> = {
  checkNationSubindexNames: false,
  checkTerritoryCategories: true,
  checkCategoryHomes: false,
  checkTemplatedNames: false,
};

/** The territory and nation the owner's registry holds (under the AI REPOSITORY), by page id. */
export const LIVE_TREE = {
  continents: 'lklcont1',
  /** `[INDEX] Velmora`, a Territory entry, with its eight category indexes bound by their names. */
  territory: 'lklterr1',
  categories: {
    Polities: 'lkltpol1',
    Cultures: 'lkltcul1',
    'Historical Events': 'lklthev1',
    Conflicts: 'lkltcon1',
    Institutions: 'lkltins1',
    Regions: 'lkltreg1',
    'Settlements & Locations': 'lkltset1',
    'Unique Magic & Technologies': 'lkltumt1',
  } as Readonly<Record<string, string>>,
  /** `[INDEX] Ostrel`, a Nation entry in Velmora Polities. */
  nation: 'lklnatn1',
  /** `[NAV] Ostrel Government & Administration`: bound by its name. */
  government: 'lklngov1',
  /** `[NAV] Royal Court`: bound by the owner's mapping (Household & Court), which no name derives again. */
  court: 'lklncrt1',
} as const;

export interface LiveLikeOptions {
  /** The Approved Supplementary Tags as the owner changed them (LIVE_SUPPLEMENTARY, say); absent: the seed's. */
  readonly supplementary?: readonly string[];
  /** The Reference Type Vocabulary published (absent: the seed's draft, unpublished). */
  readonly vocabulary?: boolean;
  /** The index tag rule published (absent: the seed's draft, unpublished). */
  readonly indexTags?: LiveIndexTags;
  /** The per-project switches set in the project's settings (LIVE_SWITCHES, say); absent: none set. */
  readonly switches?: Readonly<Record<string, boolean>>;
  /** Territory and Nation seeded with roles (LIVE_TREE); absent: neither seeded. */
  readonly registry?: boolean;
  /** Point the governance sources at project `arkona`, as on the server (default true). */
  readonly arkona?: boolean;
}

/**
 * R4 A4-07: the whole live-like state, every part at once, as the owner's normal use leaves it: the list changed, the
 * vocabulary published, the index tag rule published in the owner's words and in the older form, Territory and Nation
 * seeded with roles, the switches set (some off), the governance read from `arkona`. Every check that copies the
 * bridge's state runs on it (each check's dry run, beside its fresh-world one).
 */
export const LIVE: LiveLikeOptions = {
  supplementary: LIVE_SUPPLEMENTARY,
  vocabulary: true,
  indexTags: { ...LIVE_WORDS, narrativeGrammar: false },
  registry: true,
  switches: LIVE_SWITCHES,
};

export interface LiveLike {
  /** The approved rules' Approved Supplementary Tags afterwards (what the checks copy); null: no such rule. */
  readonly supplementary: readonly string[] | null;
  /** The switches asked for, as the project's settings hold them afterwards. */
  readonly switches: Readonly<Record<string, unknown>>;
  /** The approved vocabulary's status afterwards (null: the pack has none). */
  readonly vocabulary: 'draft' | 'published' | null;
  /** The approved index tag rule's status and words afterwards. */
  readonly indexTags: { readonly status: string; readonly navTag: string; readonly character: string } | null;
  /** The registry's role bindings in the world's database afterwards (what a check copies), sorted. */
  readonly bindings: readonly RoleRow[];
}

/** One `registry_roles` row as the world's database holds it (its timestamps aside). */
export interface RoleRow {
  readonly entry_id: string;
  readonly role: string;
  readonly node_id: string;
  readonly status: string;
  readonly reason: string;
  readonly origin: string;
}

/** The project's role bindings in a database (the world's, or a check's temporary one), sorted. */
export function roleRows(db: Stack['db']): RoleRow[] {
  return db
    .prepare(
      'SELECT entry_id, role, node_id, status, reason, origin FROM registry_roles WHERE project_id = ? ORDER BY entry_id, role',
    )
    .all(PROJECT) as RoleRow[];
}

const runsText = (b: Obj): string =>
  ((b.content ?? []) as Obj[]).map((r) => (typeof r.text === 'string' ? r.text : '')).join('');

/** Ids for the blocks written here that have none (LegendKeeper gives every stored block one). */
let nextId = 0;
const withIds = (blocks: readonly Obj[]): Obj[] =>
  blocks.map((b) =>
    typeof b.id === 'string' ? b : { ...b, id: `lklv${(nextId++).toString(36).padStart(4, '0')}` },
  );

/** Pins `section` on the governance source `key` (as the seed pins it), when the stored source does not yet. */
function pin(packs: Stack['runtime']['packs'], key: string, section: string): void {
  packs.store.setGovernance(
    'arkona',
    packs
      .get('arkona')!
      .governance.map((g) =>
        g.key === key && !(g.sections ?? []).some((h) => headingKey(h) === headingKey(section))
          ? { ...g, sections: [...(g.sections ?? []), section] }
          : g,
      ),
  );
}

/** Turns the world into the owner's live state (see the file's comment). */
export async function makeLiveLike(w: LiveLikeTarget, o: LiveLikeOptions = {}): Promise<LiveLike> {
  const packs = w.stack.runtime.packs;
  const rule = packs.get('arkona')!.rules.retag?.supplementary;
  const supplementary = rule && o.supplementary ? o.supplementary : false;
  const edit = (k: 'formatting' | 'tagging', fn: (blocks: Obj[]) => Obj[]) => {
    const d = w.repo.blocks.get(w.governanceDocs[k])!;
    d.blocks = fn([...(d.blocks as Obj[])]);
    d.version++;
  };

  // The owner's edit of the Approved Supplementary Tags: the list in the Tagging Standard's sentence changed.
  if (rule && supplementary !== false) {
    edit('tagging', (blocks) => {
      const at = blocks.findIndex(
        (b) => b.kind === 'heading' && headingKey(runsText(b)) === headingKey(rule.section),
      );
      const p = at < 0 ? undefined : blocks[at + 1];
      if (!p) throw new Error(`the world's Tagging Standard has no “${rule.section}” paragraph`);
      const was = runsText(p);
      const seed = joinTagList(ARKONA_PACK.rules.retag!.supplementary!.tags);
      if (!was.includes(seed)) throw new Error(`the sentence does not state the seed's list: ${was}`);
      blocks[at + 1] = { ...p, content: [{ text: was.replace(seed, joinTagList(supplementary)) }] };
      return blocks;
    });
  }

  // "Publish vocabulary" with no decision: the seed's lists, as the product renders them, under Sidebar Metadata on
  // Source Formatting, which pins the section (as the seed does).
  const vocabRule = packs.get('arkona')!.rules.referenceTypes;
  const vocabulary = vocabRule !== undefined && o.vocabulary === true;
  if (vocabRule && vocabulary) {
    pin(packs, vocabRule.source, vocabRule.section);
    edit('formatting', (blocks) => {
      const b = sectionBlocksOf(blocks, vocabRule.under)
        ? blocks
        : [
            ...blocks,
            { id: 'lklsidh0', kind: 'heading', level: 2, content: [{ text: vocabRule.under }] },
            { id: 'lklsidp0', kind: 'paragraph', content: [{ text: 'Every page carries PROPERTIES.' }] },
          ];
      const spliced = spliceSection(
        b,
        vocabRule.under,
        vocabRule.section,
        effectiveVocabulary(vocabRule, []).lists,
      );
      if (!spliced.ok) throw new Error(`the vocabulary could not be written: ${spliced.reason}`);
      return withIds(spliced.blocks);
    });
  }

  // The owner's reviewer writes the index tag rule on the Tagging Standard, which pins its section (as the seed does):
  // the owner's words, in the form asked (the page's text, written here as the owner wrote it, not by the harness).
  const tagRule = packs.get('arkona')!.rules.indexTaxonomy;
  const words = tagRule ? o.indexTags : undefined;
  if (tagRule && words) {
    pin(packs, tagRule.source, tagRule.section);
    const text = indexTagSectionText({
      ...tagRule,
      navTag: words.navTag,
      subjectTags: { ...tagRule.subjectTags, character: words.character },
    });
    const lines = words.narrativeGrammar
      ? text
      : text.map((l) => (l === NARRATIVE_EXCLUSION_LINE ? `Story index: ${tagRule.subjectTags.story}.` : l));
    edit('tagging', (blocks) => [
      ...blocks,
      { id: 'lklitagh', kind: 'heading', level: 2, content: [{ text: tagRule.section }] },
      ...lines.map((t, i) => ({ id: `lklitag${i}`, kind: 'paragraph', content: [{ text: t }] })),
    ]);
  }

  // The governance check offers the version the pages now state; the owner approves it (as on the Packs page). The
  // first approval may be refused NEW_VERSION_OFFERED (the check just offered it): the owner looks, and approves again.
  const holds = (): string | null => {
    const pack = packs.get('arkona')!;
    const a = packs.approvedRules('arkona');
    if (!a || pack.approved?.version !== pack.version) return `version ${pack.version} is not approved`;
    const tags = a.retag?.supplementary?.tags ?? [];
    if (supplementary !== false && joinTagList(tags) !== joinTagList(supplementary))
      return `the approved supplementary tags are ${joinTagList(tags) || 'none'}`;
    if (vocabulary && a.referenceTypes?.status !== 'published')
      return `the approved vocabulary is ${a.referenceTypes?.status ?? 'absent'}`;
    const it = a.indexTaxonomy;
    if (
      words &&
      (it?.status !== 'published' ||
        it.navTag !== words.navTag ||
        it.subjectTags.character !== words.character ||
        (it.narrativeGrammar ?? false) !== words.narrativeGrammar)
    )
      return `the approved index tag rule is ${it?.status ?? 'absent'} (${it?.navTag ?? '-'}, ${it?.subjectTags.character ?? '-'})`;
    return null;
  };
  for (let i = 0; i < 4 && holds() !== null; i++) {
    await packs.governance('arkona');
    await packs.commands.approve('owner', 'arkona').catch(() => undefined);
  }
  const lack = holds();
  if (lack !== null) {
    const g = await packs.governance('arkona');
    throw new Error(`the live-like pack could not be approved: ${lack} (${g.state}: ${g.message})`);
  }

  // Territory and Nation seeded with roles, as the owner does: the indexes classified (Index Classification), Territory
  // then Nation seeded, then the owner's mapping of a subindex no name matches (Nation Subindexes) and "Add missing".
  if (o.registry === true) {
    const rt = w.stack.runtime;
    const T = LIVE_TREE;
    const idx = (id: string, name: string, parentId: string, tags: string[]) =>
      w.repo.seed({ id, name, parentId, tags, props: false });
    idx(T.continents, '[NAV] Arkona’s Continents', ROOT, ['Navigation']);
    idx(T.territory, '[INDEX] Velmora', T.continents, ['Place']);
    for (const [c, id] of Object.entries(T.categories))
      idx(id, `[NAV] Velmora ${c}`, c === 'Conflicts' ? T.categories['Historical Events']! : T.territory, [
        'Navigation',
      ]);
    idx(T.nation, '[INDEX] Ostrel', T.categories.Polities!, ['Polity']);
    idx(T.government, '[NAV] Ostrel Government & Administration', T.nation, ['Navigation']);
    idx(T.court, '[NAV] Royal Court', T.nation, ['Navigation']);
    await rt.tree.sweep(PROJECT, 'manual');
    await rt.tree.whenIdle();
    await rt.indexClassify.prepare(PROJECT);
    for (const id of [T.territory, T.nation, ...Object.values(T.categories), T.government, T.court])
      rt.indexClassify.decide(
        'owner',
        PROJECT,
        id === T.court ? { pageId: id, action: 'change', role: 'nav' } : { pageId: id, action: 'approve' },
      );
    await rt.indexClassify.prepare(PROJECT);
    rt.nationTaxonomy.seed('owner', PROJECT, 'territory', 'seed');
    rt.nationTaxonomy.seed('owner', PROJECT, 'nation', 'seed');
    await rt.nationTaxonomy.prepare(PROJECT);
    rt.nationTaxonomy.decide('owner', PROJECT, {
      pageId: T.court,
      action: 'map',
      role: 'Household & Court',
      reason: 'the owner’s mapping (the live-like world)',
    });
    rt.nationTaxonomy.seed('owner', PROJECT, 'nation', 'add_missing');
    const store = rt.registry.forProject(PROJECT).store;
    const nation = store.entryBySource(T.nation);
    const territory = store.entryBySource(T.territory);
    if (!territory || store.bindings(territory.id).length !== Object.keys(T.categories).length)
      throw new Error(`Velmora is not seeded with its ${Object.keys(T.categories).length} categories`);
    if (!nation || store.binding(nation.id, 'Household & Court')?.nodeId !== T.court)
      throw new Error('the owner’s mapping did not bind the Royal Court');
  }

  // The per-project switches, as the owner set them on the Projects page (the project's settings, which a check copies).
  const ps = new ProjectStore(w.stack.db);
  for (const [k, v] of Object.entries(o.switches ?? {})) ps.setSetting(PROJECT, k, v);

  // As on the server: the pack reads its governance from project `arkona` (a sandbox runtime never registers it).
  if (o.arkona !== false)
    packs.store.setGovernance(
      'arkona',
      packs.get('arkona')!.governance.map((g) => ({ ...g, project: 'arkona' })),
    );

  const a = packs.approvedRules('arkona');
  const settings = (ps.byId(PROJECT)?.settings ?? {}) as Readonly<Record<string, unknown>>;
  return {
    switches: Object.fromEntries(Object.keys(o.switches ?? {}).map((k) => [k, settings[k]])),
    supplementary: a?.retag?.supplementary?.tags ?? null,
    vocabulary: a?.referenceTypes?.status ?? null,
    bindings: roleRows(w.stack.db),
    indexTags: a?.indexTaxonomy
      ? {
          status: a.indexTaxonomy.status,
          navTag: a.indexTaxonomy.navTag,
          character: a.indexTaxonomy.subjectTags.character,
        }
      : null,
  };
}
