/**
 * The category_home_mismatch false positives (the owner's report of 29 November 2026: 238 live findings, about 220 of
 * them false), over a hand-made tree of the live cases. Each "allowed" case failed with the parent-only match this
 * replaces; the "still reported" cases hold the check's point.
 *
 * - nesting: a role-less subindex or subject index counts as the home above it, at any depth, up to the first index
 *   that has a role;
 * - a subject in its own index (`Al-Akkar - Continent` in `[INDEX] Al-Akkar`): its index is checked instead;
 * - the nation roles as homes, and the `<Nation> - Cultures` variant of a name;
 * - Divine Realms at any depth, and a realm's own category indexes;
 * - the Setting Framework's world-level homes, and the two pages placed by name.
 */
import { describe, expect, it } from 'vitest';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import { fitsHome, homeTreeOf, type RoleView } from '../../src/packs/engine/homes.js';
import { roleForCategory } from '../../src/packs/nations/roles.js';
import type { TreeNode } from '../../src/tree/index.js';

const owners = ARKONA_PACK.rules.owners!;
const tax = ARKONA_PACK.rules.indexTaxonomy!;

type Kind = 'index' | 'bsrc';
/** id → [kind, name, parent] */
const SPEC: Record<string, [Kind | 'root', string, string | null]> = {
  root: ['root', 'AI REPOSITORY', null],
  // ------------------------------------------------------------------------------------------------ continents
  continents: ['index', 'Arkona’s Continents', 'root'],
  tianxia: ['index', 'Tianxia', 'continents'],
  tPolities: ['index', 'Tianxia Polities', 'tianxia'],
  tCultures: ['index', 'Tianxia Cultures', 'tianxia'],
  canthan: ['index', 'Canthan Civilisation', 'tCultures'],
  canthanDeep: ['index', 'Canthan Courts', 'canthan'],
  jannat: ['index', 'Jannat Al-Khayal', 'continents'],
  jCultures: ['index', 'Jannat Al-Khayal Cultures', 'jannat'],
  shahravi: ['index', 'Shahravi Culture, Language & Naming', 'jCultures'],
  alAkkar: ['index', 'Al-Akkar', 'continents'],
  alAkkarPage: ['bsrc', 'Al-Akkar - Continent', 'alAkkar'],
  // ------------------------------------------------------------------------------------------------ nations
  jabal: ['index', 'Jabal al-Noor', 'tPolities'],
  jInst: ['index', 'Jabal al-Noor Institutions', 'jabal'],
  palaceEdu: ['index', 'Palace Education', 'jInst'],
  harem: ['index', 'Imperial Harem & Household', 'jInst'],
  jSett: ['index', 'Jabal al-Noor Settlements & Locations', 'jabal'],
  alFalak: ['index', 'Al-Falak', 'jSett'],
  cantha: ['index', 'Kingdom of Cantha', 'tPolities'],
  canthaCultures: ['index', 'Cantha - Cultures', 'cantha'],
  // ------------------------------------------------------------------------------------------------ divine realms
  realms: ['index', 'Divine Realms', 'root'],
  lower: ['index', 'Lower Realms', 'realms'],
  lunar: ['index', 'Lunar Realms', 'lower'],
  naida: ['index', 'Naida', 'lunar'],
  naidaPage: ['bsrc', 'Naida - Divine Realm', 'naida'],
  baaltor: ['index', 'Baaltor', 'lower'],
  bCultures: ['index', 'Baaltor Cultures', 'baaltor'],
  // ------------------------------------------------------------------------------------------------ realmships
  realmships: ['index', 'Arkona’s Realmships', 'root'],
  naglfar: ['index', 'Naglfar', 'realmships'],
  naglfarPage: ['bsrc', 'Naglfar - Realmship Reference', 'naglfar'],
  // ------------------------------------------------------------------------------------------------ the framework
  arkona: ['index', 'Arkona', 'root'],
  world: ['bsrc', 'Arkona - Physical Foundations - World', 'arkona'],
  framework: ['index', 'Setting Framework', 'root'],
  racesPage: ['bsrc', 'Races of Arkona - Racial Foundation', 'framework'],
  equipment: ['index', 'Equipment & Items', 'framework'],
  weapons: ['index', 'Weapons', 'equipment'],
  cosmology: ['index', 'Cosmology & Metaphysics', 'framework'],
  cosmoChild: ['index', 'The Void', 'cosmology'],
  magicEly: ['index', 'Magic in Elysaria', 'framework'],
  creatures: ['index', 'Creatures & Conditions', 'framework'],
  conditions: ['index', 'Conditions', 'creatures'],
  chronology: ['index', 'Chronology & Calendar', 'framework'],
  elysaria: ['index', 'The Elysaria System', 'root'],
  elyEvents: ['index', 'Elysaria Historical Events and Conflicts', 'elysaria'],
  divineOrder: ['index', 'The Divine Order', 'elysaria'],
  // ------------------------------------------------------------------------------------------------ the sources
  src: ['bsrc', 'A Source - Reference', 'root'],
};

const nodes = new Map<string, TreeNode>();
const pathOf = (id: string): string[] => {
  const p = SPEC[id]![2];
  return p ? [...pathOf(p), id] : [id];
};
for (const [id, [kind, name, parentId]] of Object.entries(SPEC)) {
  const ids = pathOf(id);
  nodes.set(id, {
    id,
    rawName: kind === 'index' ? `[INDEX] ${name}` : kind === 'bsrc' ? `[BSRC] ${name}` : name,
    displayName: name,
    kind,
    parentId,
    path: { ids, names: ids.map((x) => SPEC[x]![1]) },
  } as unknown as TreeNode);
}
/** A source of a type in an index (made on demand, so each case reads as one line). */
let n = 0;
function source(parent: string, name = 'A Source - Reference'): TreeNode {
  const id = `s${++n}`;
  const node = {
    id,
    rawName: `[BSRC] ${name}`,
    displayName: name,
    kind: 'bsrc',
    parentId: parent,
    path: { ids: [...pathOf(parent), id], names: [...pathOf(parent).map((x) => SPEC[x]![1]), name] },
  } as unknown as TreeNode;
  nodes.set(id, node);
  return node;
}

function roles(): RoleView {
  const bindings = new Map<string, Map<string, string>>([
    [
      'tianxia',
      new Map([
        ['Polities', 'tPolities'],
        ['Cultures', 'tCultures'],
      ]),
    ],
    ['jannat', new Map([['Cultures', 'jCultures']])],
    [
      'jabal',
      new Map([
        ['Institutions', 'jInst'],
        ['Settlements & Locations', 'jSett'],
      ]),
    ],
    ['cantha', new Map()],
  ]);
  const bound = new Map<string, { kind: 'territory' | 'nation'; owner: string; role: string }>();
  for (const [owner, m] of bindings)
    for (const [role, node] of m)
      bound.set(node, { kind: ['jabal', 'cantha'].includes(owner) ? 'nation' : 'territory', owner, role });
  return {
    territorySeeded: true,
    nationSeeded: true,
    territories: new Map(
      ['tianxia', 'jannat', 'alAkkar'].map((id) => [id, { entryId: `e-${id}`, name: SPEC[id]![1] }]),
    ),
    nations: new Map([
      ['jabal', { entryId: 'e-jabal', name: 'Jabal al-Noor', shortName: null }],
      ['cantha', { entryId: 'e-cantha', name: 'Kingdom of Cantha', shortName: 'Cantha' }],
    ]),
    bound,
    bindings,
    roleForCategory: (c) => roleForCategory(tax, c),
  };
}

function tree(seeded = true) {
  return homeTreeOf(
    {
      node: (id) => nodes.get(id) ?? null,
      children: (id) => [...nodes.values()].filter((x) => x.parentId === id),
      indexes: () => [...nodes.values()].filter((x) => x.kind === 'index'),
      byDisplayName: (name) => [...nodes.values()].filter((x) => x.displayName === name),
    },
    owners,
    seeded ? roles() : null,
  );
}

/** What the check asks: is a source of this type in a home its type allows? */
function fits(type: string, parent: string, page?: TreeNode, ht = tree()): boolean {
  const t = owners.types.find((x) => x.name === type)!;
  const rules = [...t.homes, ...Object.values(t.kinds ?? {}).flatMap((kd) => kd.homes)];
  return fitsHome(ht, page ?? source(parent), nodes.get(parent)!, rules);
}

describe('1. nesting: a role-less index counts as the home above it', () => {
  it('Palace Education and Imperial Harem & Household, inside Jabal al-Noor Institutions', () => {
    expect(fits('Education', 'palaceEdu')).toBe(true);
    expect(fits('Institution', 'harem')).toBe(true);
  });

  it('Canthan Civilisation inside Tianxia Cultures, at any depth', () => {
    expect(fits('Culture', 'canthan')).toBe(true);
    expect(fits('Culture', 'canthanDeep')).toBe(true);
  });

  it('Shahravi Culture, Language & Naming inside Jannat Al-Khayal Cultures', () => {
    expect(fits('Culture', 'shahravi')).toBe(true);
  });

  it('Al-Falak inside Jabal al-Noor Settlements & Locations', () => {
    expect(fits('Place', 'alFalak')).toBe(true);
  });

  it('the walk stops at a role: a subindex never lets another category through', () => {
    // An Event in a subindex of Cultures, of Institutions or of Settlements: still reported.
    expect(fits('Event', 'canthan')).toBe(false);
    expect(fits('Event', 'canthanDeep')).toBe(false);
    expect(fits('Polity', 'alFalak')).toBe(false);
    expect(fits('Culture', 'palaceEdu')).toBe(false);
  });

  it('a subindex of a home with a role between it and a better home: the role decides', () => {
    // Palace Education sits in Institutions (a role): an Event there stops at it, never reaching Jabal al-Noor's index.
    expect(fits('Event', 'palaceEdu')).toBe(false);
    // The nation index holds Polities; a Polity in a role-bearing subindex of it is not helped by the nation above.
    expect(fits('Polity', 'palaceEdu')).toBe(false);
  });
});

describe('2. a subject in its own index: its index is checked instead', () => {
  it('Al-Akkar - Continent in [INDEX] Al-Akkar (a Territory entry)', () => {
    expect(fits('Place', 'alAkkar', nodes.get('alAkkarPage'))).toBe(true);
  });

  it('Naida - Divine Realm in [INDEX] Naida (held by a Divine Realm index)', () => {
    expect(fits('Place', 'naida', nodes.get('naidaPage'))).toBe(true);
  });

  it('the Realmship pages in their own indexes (held by Arkona’s Realmships)', () => {
    expect(fits('Place', 'naglfar', nodes.get('naglfarPage'))).toBe(true);
  });

  it('only a subject: another page in the same index is judged by the index as before', () => {
    expect(fits('Place', 'alAkkar')).toBe(false);
    expect(fits('Place', 'naglfar')).toBe(true); // the index itself is under Arkona’s Realmships, by the new homes
  });

  it('a subject in an index nothing allows is still reported', () => {
    const stray = source('canthan', 'Canthan Civilisation - Place Reference');
    expect(fits('Place', 'canthan', stray)).toBe(false);
  });
});

describe('3. nation role homes (the pack seed upgrade)', () => {
  const cases: [string, string][] = [
    ['Polity', 'Government & Administration'],
    ['Polity', 'Historical Polities'],
    ['Law', 'Government & Administration'],
    ['Institution', 'Military & Technology'],
    ['Institution', 'Religion & Religious Administration'],
    ['Institution', 'Household & Court'],
    ['Military', 'Military & Technology'],
    ['Technology', 'Military & Technology'],
    ['Equipment', 'Military & Technology'],
    ['Material', 'Military & Technology'],
    ['Magic', 'Military & Technology'],
    ['Programme', 'Military & Technology'],
    ['Programme', 'Institutions'],
    ['Education', 'Institutions'],
    ['Ceremony', 'Government & Administration'],
    ['Ceremony', 'Household & Court'],
    ['Religion', 'Religion & Religious Administration'],
  ];
  it.each(cases)('%s is allowed in a nation’s %s', (type, role) => {
    const t = owners.types.find((x) => x.name === type)!;
    expect(
      t.homes.some((h) => h.kind === 'category' && h.level === 'nation' && h.category === role),
      `${type} has no nation home ${role}`,
    ).toBe(true);
  });

  it('a bound nation role is a home by its binding', () => {
    expect(fits('Education', 'jInst')).toBe(true);
    expect(fits('Programme', 'jInst')).toBe(true);
  });

  it('Culture in the variant “Cantha - Cultures” ([INDEX] prefix, short name, no bound role)', () => {
    expect(fits('Culture', 'canthaCultures')).toBe(true);
    expect(fits('Event', 'canthaCultures')).toBe(false);
  });
});

describe('4. Divine Realms', () => {
  it('“under Divine Realms” is any depth: Lower Realms / Lunar Realms / Naida', () => {
    expect(fits('Place', 'naida')).toBe(true);
    expect(fits('Place', 'lunar')).toBe(true);
  });

  it('a realm’s own category index works as a continent’s does (Baaltor Cultures)', () => {
    expect(fits('Culture', 'bCultures')).toBe(true);
    expect(fits('Event', 'bCultures')).toBe(false);
    expect(fits('Institution', 'bCultures')).toBe(false);
  });

  it('Institutions and Events directly in the realm index', () => {
    expect(fits('Institution', 'baaltor')).toBe(true);
    expect(fits('Event', 'baaltor')).toBe(true);
    expect(fits('Event', 'naida')).toBe(true);
  });

  it('a Polity in a realm is still reported', () => {
    expect(fits('Polity', 'baaltor')).toBe(false);
  });
});

describe('5. Setting Framework homes', () => {
  it('Equipment & Items and its children: Equipment, Material, Technology', () => {
    for (const type of ['Equipment', 'Material', 'Technology']) {
      expect(fits(type, 'equipment'), type).toBe(true);
      expect(fits(type, 'weapons'), `${type} in a child`).toBe(true);
    }
    expect(fits('Polity', 'weapons')).toBe(false);
  });

  it('Cosmology & Metaphysics and its children: Magic, Law, Religion', () => {
    for (const type of ['Magic', 'Law', 'Religion']) {
      expect(fits(type, 'cosmology'), type).toBe(true);
      expect(fits(type, 'cosmoChild'), `${type} in a child`).toBe(true);
    }
    expect(fits('Culture', 'cosmoChild')).toBe(false);
  });

  it('Magic in Elysaria, Conditions, Chronology & Calendar', () => {
    expect(fits('Magic', 'magicEly')).toBe(true);
    expect(fits('Condition', 'conditions')).toBe(true);
    expect(fits('Event', 'chronology')).toBe(true);
    expect(fits('Law', 'chronology')).toBe(true);
    expect(fits('Culture', 'chronology')).toBe(false);
  });

  it('the Elysaria System: its events and conflicts, and the Divine Order', () => {
    expect(fits('Event', 'elyEvents')).toBe(true);
    expect(fits('Institution', 'divineOrder')).toBe(true);
    expect(fits('Event', 'divineOrder')).toBe(false);
  });

  it('Arkona’s Realmships: Place and Programme', () => {
    expect(fits('Place', 'realmships')).toBe(true);
    expect(fits('Programme', 'realmships')).toBe(true);
    expect(fits('Polity', 'realmships')).toBe(false);
  });

  it('the two pages placed by name, wherever their type', () => {
    for (const type of ['Place', 'Culture', 'Species'])
      expect(fits(type, 'arkona', nodes.get('world')), type).toBe(true);
    for (const type of ['Species', 'Place'])
      expect(fits(type, 'framework', nodes.get('racesPage')), type).toBe(true);
    // Only there: the same page elsewhere, and another page in those indexes, are reported.
    expect(fits('Place', 'framework', nodes.get('world'))).toBe(false);
    expect(fits('Place', 'arkona')).toBe(false);
  });
});

describe('still reported', () => {
  it('an Event directly in a Cultures index', () => {
    expect(fits('Event', 'tCultures')).toBe(false);
    expect(fits('Event', 'jCultures')).toBe(false);
  });

  it('a Polity in a Settlements & Locations index', () => {
    expect(fits('Polity', 'jSett')).toBe(false);
  });

  it('a continent index, and a Polities index, hold only their own types', () => {
    expect(fits('Culture', 'tianxia')).toBe(false);
    expect(fits('Place', 'tPolities')).toBe(false);
  });
});

describe('before the types are seeded: the name rules, with the same nesting', () => {
  it('a role-less index below a name-recognised category index', () => {
    const ht = tree(false);
    expect(fits('Culture', 'canthan', undefined, ht)).toBe(true);
    expect(fits('Event', 'canthan', undefined, ht)).toBe(false);
    expect(fits('Culture', 'bCultures', undefined, ht)).toBe(true);
    expect(fits('Place', 'naida', undefined, ht)).toBe(true);
  });
});
