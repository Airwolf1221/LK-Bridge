/**
 * W2b.2 (ADR 0110), on fixtures only (no live bridge, no LegendKeeper), each case from the owner's scratch import of
 * 13 December 2026 (snapshot 20261213T085036Z-change-fa7de7):
 *
 * 1. the grouping rules G1 (Khayali, Vitra, Moon Elves), G2 (Kulu Menkhet; Tianxia's region declined) and G3 (the Devlet
 *    and Jabal al-Noor documents, never the historical polities), with their safety rules and the naming of a page the
 *    type guard keeps apart (“Vitra - Racial Magic”);
 * 2. the owner's grouping rulings (Canthan; Vulniras);
 * 3. relationship participants from Subjects split on “&”, “and”, “;” and commas, with “later X” and incarnations;
 * 4. the identity-copy check's attribution, wording and “not compared”;
 * 5. chronology rows paired by the chronology check's own code;
 * 6. (the shadow comparison's address rewrite is tested with the image pass, images.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { Findings } from '../../../src/wiki/checks/findings.js';
import { compareIdentityCopy, vocabulary } from '../../../src/wiki/import/identity-copies.js';
import { participantParts, runImport } from '../../../src/wiki/import/importer.js';
import { summarise, type ImportReport } from '../../../src/wiki/import/report.js';
import { readRulingsFile, rulingsFileSchema, type OwnerRuling } from '../../../src/wiki/import/rulings.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, minutesOf, type PageSpec } from './fixture.js';

const WIKI = 'arkona';
const t = (text: string) => ({ text });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
const p = (id: string, ...content: unknown[]) => ({ id, kind: 'paragraph', content });

const page = (
  id: string,
  parentId: string,
  name: string,
  rt: string,
  subject: string,
  more: unknown[] = [],
): PageSpec => ({
  id,
  parentId,
  name,
  rows: [row('a', 'Reference Type', t(rt)), row('b', 'Subject', t(subject)), ...more],
  docs: [{ id: `d-${id}`, name: 'Main', blocks: [p(`${id}1`, t(`About ${subject}.`))] }],
});
const index = (id: string, parentId: string, name: string): PageSpec => ({
  id,
  parentId,
  name: `[INDEX] ${name}`,
});

const RULES = {
  referenceTypes: {
    categories: [
      {
        category: 'Character',
        types: [
          { name: 'Character Core', role: 'Character Core' },
          { name: 'Compact Character Reference', role: 'Character Reference' },
          { name: 'Character Biography', role: 'Biography' },
          { name: 'Character Divine Powers Reference', role: 'Divine Powers' },
          { name: 'Joint Character Relationship Reference', role: 'Relationship' },
        ],
      },
      {
        category: 'Polity',
        types: [
          { name: 'Polity Reference', role: 'Polity' },
          { name: 'Polity Constitution Reference', role: 'Constitution' },
        ],
      },
      {
        category: 'Culture',
        types: [
          { name: 'Culture Reference', role: 'Culture' },
          { name: 'Culture Foundations Reference', role: 'Culture Foundations' },
          { name: 'Language & Naming Reference', role: 'Language & Naming' },
        ],
      },
      { category: 'Religion', types: [{ name: 'Religion Reference', role: 'Religion' }] },
      { category: 'Institution', types: [{ name: 'Institution Reference', role: 'Institution' }] },
      { category: 'Technology', types: [{ name: 'Technology Reference', role: 'Technology' }] },
      {
        category: 'Species',
        types: [
          { name: 'Racial Group Reference', role: 'Racial Group' },
          { name: 'Race Core Reference', role: 'Race' },
          { name: 'Racial Biology Reference', role: 'Racial Biology' },
        ],
      },
      { category: 'Magic', types: [{ name: 'Racial Magic Reference', role: 'Racial Magic' }] },
      {
        category: 'Place',
        types: [
          { name: 'Continent Reference', role: 'Continent' },
          { name: 'Region Reference', role: 'Region' },
          { name: 'Settlement Reference', role: 'Settlement' },
        ],
      },
      { category: 'Event', types: [{ name: 'Chronology Reference' }] },
    ],
  },
  retag: { identityReferenceTypes: ['Character Core', 'Compact Character Reference'] },
  owners: {
    types: [
      { name: 'Place', primary: 'Place', specialist: ['Continent', 'Region', 'Settlement', 'Divine Realm'] },
    ],
  },
};

const culture = (rows: [string, string][]) => rows.map(([k, v], i) => row(`c${i}`, k, t(v)));

function specs(): PageSpec[] {
  return [
    { id: 'root', parentId: null, name: 'AI REPOSITORY' },
    // ------------------------------------------------------------------ characters
    index('chars', 'root', 'Characters'),
    index('divine', 'chars', 'Divine Creatures'),
    index('kulu', 'divine', 'Kulu Menkhet'),
    page('kulu-core', 'kulu', '[BSRC] Kulu Menkhet - Character Core', 'Character Core', 'Kulu Menkhet'),
    index('divrefs', 'chars', 'Divine References'),
    page(
      'kulu-powers',
      'divrefs',
      '[BSRC] Kulu Menkhet - Divine Domains & Shards',
      'Character Divine Powers Reference',
      'Kulu Menkhet - Divine Domains and Shards',
    ),
    // A character with a second identity page standing apart: never folded into her (G2 declines it).
    index('leyla', 'chars', 'Leyla Danesh'),
    page('leyla-core', 'leyla', '[BSRC] Leyla Danesh - Character Core', 'Character Core', 'Leyla Danesh'),
    page(
      'leyla-compact',
      'chars',
      '[BSRC] Leyla Danesh - Character Reference',
      'Compact Character Reference',
      'Leyla Danesh',
    ),
    // Two characters called Aydin: a page naming Aydin joins neither.
    index('aydin1', 'chars', 'Aydin'),
    page('aydin1-core', 'aydin1', '[BSRC] Aydin - Character Core', 'Character Core', 'Aydin'),
    index('elsewhere', 'chars', 'Elsewhere'),
    index('aydin2', 'elsewhere', 'Aydin'),
    page('aydin2-core', 'aydin2', '[BSRC] Aydin - Character Core', 'Character Core', 'Aydin'),
    page(
      'aydin-powers',
      'divrefs',
      '[BSRC] Aydin - Divine Domains',
      'Character Divine Powers Reference',
      'Aydin - Divine Domains',
    ),
    // People of the relationships and identity copies.
    ...(
      [
        ['halime', 'Halime al-Sabri', []],
        ['nadira', 'Nadira al-Khalid', []],
        // W3b.1 (ADR 0116): Daryavan's Menkheti puts it in the wiki's vocabulary of naming cultures.
        ['daryavan', 'Daryavan Arshama', [['Naming Culture', 'Menkheti']]],
        [
          'thuraiya',
          'Thuraiya al-Noor',
          [
            ['Naming Culture', 'Khayali'],
            ['Personal / Given Name', 'Thuraiya'],
          ],
        ],
        [
          'zayn',
          'Zayn al-Mulk',
          [
            ['Naming Culture', 'Khayali'],
            ['Personal / Given Name', 'Zayn'],
          ],
        ],
        [
          'soraya',
          'Soraya bint al-Noor',
          [
            ['Naming Culture', 'Khayali'],
            ['Personal / Given Name', 'Soraya'],
          ],
        ],
      ] as [string, string, [string, string][]][]
    ).flatMap(([id, name, rows]): PageSpec[] => [
      index(id, 'chars', name),
      page(`${id}-core`, id, `[BSRC] ${name} - Character Core`, 'Character Core', name, culture(rows)),
    ]),
    index('mehrana', 'chars', 'Mehrana al-Khalid'),
    page(
      'm-core',
      'mehrana',
      '[BSRC] Mehrana al-Khalid - Character Core',
      'Character Core',
      'Mehrana al-Khalid',
    ),
    page(
      'm1',
      'mehrana',
      '[BSRC] Mehrana I al-Khalid - Biography',
      'Character Biography',
      'Mehrana I al-Khalid',
    ),
    page(
      'm2',
      'mehrana',
      '[BSRC] Mehrana II al-Khalid - Biography',
      'Character Biography',
      'Mehrana II al-Khalid',
    ),
    index('rels', 'chars', 'Relationships'),
    ...(
      [
        ['r-hn', 'Halime al-Sabri & Nadira al-Khalid - Relationship', 'Halime al-Sabri; Nadira al-Khalid'],
        [
          'r-mh',
          'Mehrana II al-Khalid & Halime al-Sabri - Relationship',
          'Mehrana II al-Khalid; Halime al-Sabri',
        ],
        [
          'r-md',
          'Mehrana I al-Khalid & Daryavan Arshama - Historical Relationship',
          'Founder Mehrana and Daryavan Arshama',
        ],
        [
          'r-mn',
          'Mehrana I al-Khalid & Nadira al-Jawhari - Relationship',
          'Mehrana I al-Khalid & Nadira al-Jawhari (later Nadira al-Khalid)',
        ],
        ['r-x', 'Halime al-Sabri & Nobody Known - Relationship', 'Halime al-Sabri & Nobody Known'],
      ] as [string, string, string][]
    ).map(([id, name, subject]) =>
      page(id, 'rels', `[BSRC] ${name}`, 'Joint Character Relationship Reference', subject),
    ),
    page(
      'r-tz',
      'rels',
      '[BSRC] Thuraiya al-Noor & Zayn al-Mulk - Relationship',
      'Joint Character Relationship Reference',
      'Thuraiya al-Noor & Zayn al-Mulk',
      [row('nc', 'Naming Culture', t('Thuraiya Khayali with Akashan Wishmaker heritage; Zayn Menkheti'))],
    ),
    page(
      'r-ts',
      'rels',
      '[BSRC] Thuraiya al-Noor & Soraya bint al-Noor - Relationship',
      'Joint Character Relationship Reference',
      'Thuraiya al-Noor & Soraya bint al-Noor',
      [
        row(
          'nc',
          'Naming Culture',
          t('Khayali; Thuraiya retains Akashan Wishmaker heritage and Soraya has Rangawan origins.'),
        ),
      ],
    ),
    page(
      'r-sz',
      'rels',
      '[BSRC] Soraya bint al-Noor & Zayn al-Mulk - Relationship',
      'Joint Character Relationship Reference',
      'Soraya bint al-Noor & Zayn al-Mulk',
      [row('nc', 'Naming Culture', t('Soraya and Zayn Menkheti; both raised at court'))],
    ),
    // ------------------------------------------------------------------ cultures
    index('cultures', 'root', 'Cultures'),
    index('jannat', 'cultures', 'Jannat Al-Khayal Cultures'),
    page('kh1', 'jannat', '[BSRC] Khayali - Culture Foundations', 'Culture Foundations Reference', 'Khayali'),
    page(
      'kh2',
      'jannat',
      '[BSRC] Khayali - Houses, Social Hierarchy & Naming',
      'Culture Reference',
      'Khayali',
    ),
    page('kh3', 'jannat', '[BSRC] Khayali - Romantic Traditions & Harems', 'Culture Reference', 'Khayali'),
    page('kh4', 'jannat', '[BSRC] Khayali - Language & Naming', 'Language & Naming Reference', 'Khayali'),
    index('velaran', 'cultures', 'Velaran'),
    page('vel1', 'velaran', '[BSRC] Velaran - Culture', 'Culture Reference', 'Velaran'),
    page(
      'vel2',
      'velaran',
      '[BSRC] Velaran - Culture Foundations',
      'Culture Foundations Reference',
      'Velaran',
    ),
    { ...index('txculidx', 'cultures', 'Canthan Civilisation') },
    page(
      'can1',
      'txculidx',
      '[BSRC] Canthan - Language & Naming Framework',
      'Language & Naming Reference',
      'Canthan - Language & Naming Framework',
    ),
    page(
      'can2',
      'txculidx',
      '[BSRC] Canthan Civilisation - Harmonization & Cultural Order',
      'Culture Reference',
      'Canthan Civilisation - Harmonization & Cultural Order',
    ),
    page(
      'can3',
      'txculidx',
      '[BSRC] Canthan Culture - Courtly Arts',
      'Culture Reference',
      'Canthan Culture - Courtly Arts',
    ),
    page(
      'can4',
      'txculidx',
      '[BSRC] Canthan Religious-Philosophical Tradition - Religion',
      'Religion Reference',
      'Canthan Religious-Philosophical Tradition',
    ),
    // ------------------------------------------------------------------ polities
    index('pols', 'root', 'Polities'),
    index('cantha', 'pols', 'Jade Empire of Cantha'),
    page(
      'cantha-pol',
      'cantha',
      '[BSRC] Jade Empire of Cantha - Polity Reference',
      'Polity Reference',
      'Jade Empire of Cantha',
    ),
    index('cantha-cult', 'cantha', 'Cantha - Cultures'),
    page(
      'can-fi',
      'cantha-cult',
      '[BSRC] Canthan Culture - Foundations & Identity',
      'Culture Foundations Reference',
      'Canthan Culture - Foundations & Identity',
    ),
    // Sibling pages sharing a prefix but not their whole Subject: distinct entities, never one (the amendment to W2b.2).
    index('cantha-gov', 'cantha', 'Cantha Government & Administration'),
    page(
      'cantha-cot',
      'cantha-gov',
      '[BSRC] Cantha - Celestial Order & Tributaries',
      'Institution Reference',
      'Cantha - Celestial Order & Tributaries',
    ),
    page(
      'cantha-tsc',
      'cantha-gov',
      '[BSRC] Cantha - Tianshi Council & Central Government',
      'Institution Reference',
      'Cantha - Tianshi Council & Central Government',
    ),
    page(
      'cantha-tm',
      'cantha',
      '[BSRC] Cantha - Technology & Magitek',
      'Technology Reference',
      'Cantha - Technology & Magitek',
    ),
    page(
      'cantha-jm',
      'cantha',
      '[BSRC] Cantha - Jade Magitek & Jadesong Plant',
      'Technology Reference',
      'Cantha - Jade Magitek & Jadesong Plant',
    ),
    index('falk', 'pols', 'Falkenreich'),
    page('falk-pol', 'falk', '[BSRC] Falkenreich - Polity Reference', 'Polity Reference', 'Falkenreich'),
    page(
      'falk-diet',
      'falk',
      '[BSRC] Falkenreich - Imperial Diet',
      'Institution Reference',
      'Falkenreich - Imperial Diet',
    ),
    page(
      'falk-court',
      'falk',
      '[BSRC] Falkenreich - Imperial High Court',
      'Institution Reference',
      'Falkenreich - Imperial High Court',
    ),
    page(
      'falk-nob',
      'falk',
      '[BSRC] Falkenreich - Nobility, Reichsritter & Dynastic Practice',
      'Institution Reference',
      'Falkenreich - Nobility, Reichsritter & Dynastic Practice',
    ),
    index('mehr', 'pols', 'Mehranan Empire'),
    page(
      'mehr-pol',
      'mehr',
      '[BSRC] Mehranan Empire - Polity Reference',
      'Polity Reference',
      'Mehranan Empire',
      [row('cdn', 'Canonical Display Name', t('Devlet-i Aliyye-i Mehraniye'))],
    ),
    index('mehr-gov', 'mehr', 'Mehranan Empire Government & Administration'),
    ...(
      [
        ['dv1', 'Census and Territorial Records', 'Polity Reference'],
        ['dv2', 'Eyalet Crownlands', 'Polity Reference'],
        ['dv3', 'Imperial Civil Service', 'Polity Reference'],
        ['dv4', 'Judicial Competence', 'Polity Constitution Reference'],
        ['dv5', 'Sovereign Household and Public Government', 'Polity Constitution Reference'],
      ] as [string, string, string][]
    ).map(([id, what, rt]) =>
      page(
        id,
        'mehr-gov',
        `[BSRC] Devlet-i Aliyye-i Mehraniye ${what}`,
        rt,
        `Devlet-i Aliyye-i Mehraniye ${what}`,
      ),
    ),
    index('mehr-mil', 'mehr', 'Mehranan Empire Military & Technology'),
    page(
      'dv6',
      'mehr-mil',
      '[BSRC] Devlet-i Aliyye-i Mehraniye Imperial and Eyalet Defence Interface',
      'Polity Reference',
      'Devlet-i Aliyye-i Mehraniye Imperial and Eyalet Defence Interface',
    ),
    index('shenxia-po', 'pols', 'Shenxia'),
    page('shenxia-p', 'shenxia-po', '[BSRC] Shenxia - Polity Reference', 'Polity Reference', 'Shenxia'),
    index('jabal', 'pols', 'Jabal al-Noor'),
    page(
      'jabal-pol',
      'jabal',
      '[BSRC] Jabal al-Noor - Polity Reference',
      'Polity Reference',
      'Jabal al-Noor',
    ),
    index('jabal-gov', 'jabal', 'Jabal al-Noor Government & Administration'),
    page(
      'jb1',
      'jabal-gov',
      '[BSRC] Jabal al-Noor Central Government',
      'Polity Reference',
      'Jabal al-Noor Central Government',
    ),
    page(
      'jb2',
      'jabal-gov',
      '[BSRC] Jabal al-Noor Provincial Administration',
      'Polity Reference',
      'Jabal al-Noor Provincial Administration',
    ),
    index('jabal-hist', 'jabal', 'Jabal al-Noor Historical Polities'),
    ...['Al-Rukh', 'Al-Zahra', 'Ashavardan', 'Bahari', 'Zafar'].map((n) =>
      page(`jh-${n}`, 'jabal-hist', `[BSRC] ${n} - Polity Reference`, 'Polity Reference', n),
    ),
    index('khuld', 'pols', 'Dar al-Khuld'),
    page('khuld-pol', 'khuld', '[BSRC] Dar al-Khuld - Polity Reference', 'Polity Reference', 'Dar al-Khuld'),
    index('khuld-hist', 'khuld', 'Dar al-Khuld Historical Polities'),
    ...['Azar-Shahr', 'Bagh-e-Sitar', 'Dar al-Saba', 'Farrokh-Abad', 'Khor-Vaneh', 'Wadi al-Simoom'].map(
      (n) => page(`kh-${n}`, 'khuld-hist', `[BSRC] ${n} - Polity Reference`, 'Polity Reference', n),
    ),
    // ------------------------------------------------------------------ places
    index('places', 'root', 'Places'),
    index('tianxia', 'places', 'Tianxia'),
    page('tx', 'tianxia', '[BSRC] Tianxia - Continent', 'Continent Reference', 'Tianxia'),
    index('tx-reg', 'tianxia', 'Tianxia Regions'),
    page(
      'tx-jade',
      'tx-reg',
      '[BSRC] Tianxia - Jadesong Woods - Region',
      'Region Reference',
      'Tianxia - Jadesong Woods',
    ),
    index('vul', 'places', 'Vulniras'),
    page('vul-c', 'vul', '[BSRC] Vulniras - Continent', 'Continent Reference', 'Vulniras'),
    index('vul-reg', 'vul', 'Vulniras Regions'),
    page(
      'vul-geo',
      'vul-reg',
      '[BSRC] Vulniras - Historical Territorial Geography - Region',
      'Region Reference',
      'Vulniras - Historical Territorial Geography',
    ),
    // A name a place and a polity share: it names neither.
    index('shenxia-pl', 'places', 'Shenxia'),
    page('shenxia-c', 'shenxia-pl', '[BSRC] Shenxia - Region', 'Region Reference', 'Shenxia'),
    page(
      'shenxia-notes',
      'places',
      '[BSRC] Shenxia - Ministries',
      'Polity Constitution Reference',
      'Shenxia - Ministries',
    ),
    // Two lone pages with one name in unrelated places: listed, never merged.
    index('coast', 'places', 'Coastal Settlements'),
    page('harbour1', 'coast', '[BSRC] Old Harbour - Settlement', 'Settlement Reference', 'Old Harbour'),
    index('ruins', 'places', 'Ruined Settlements'),
    page('harbour2', 'ruins', '[BSRC] Old Harbour - Settlement', 'Settlement Reference', 'Old Harbour'),
    // ------------------------------------------------------------------ races
    index('races', 'root', 'Races of Arkona'),
    page('elves', 'races', '[BSRC] Elves - Racial Group', 'Racial Group Reference', 'Elves'),
    page('vitra', 'elves', '[BSRC] Vitra - Race', 'Race Core Reference', 'Vitra'),
    page('vitra-mut', 'vitra', '[BSRC] Vitra - Mutable Bodily Domains', 'Racial Biology Reference', 'Vitra'),
    page(
      'vitra-rep',
      'vitra',
      '[BSRC] Vitra - Reproduction & Inheritance',
      'Racial Biology Reference',
      'Vitra',
    ),
    page('vitra-mag', 'vitra', '[BSRC] Vitra - Racial Magic', 'Racial Magic Reference', 'Vitra'),
    page('moon', 'elves', '[BSRC] Moon Elves - Race', 'Race Core Reference', 'Moon Elves'),
    page('moon-bio', 'moon', '[BSRC] Moon Elves - Racial Biology', 'Racial Biology Reference', 'Moon Elves'),
  ];
}

const MEHRANA: OwnerRuling = {
  kind: 'identity',
  key: 'mehrana-al-khalid',
  words: 'Mehrana al-Khalid is one person with two incarnations.',
  decidedOn: '2026-12-12',
  person: { name: 'Mehrana al-Khalid', pages: ['Mehrana al-Khalid - Character Core'] },
  incarnations: [
    { name: 'Mehrana al-Ulkun', aliases: ['Founder al-Khalid'], pages: ['Mehrana I al-Khalid - *'] },
    { name: 'Mehrana al-Azraq', pages: ['Mehrana II al-Khalid - *'] },
  ],
};

const fileRulings = (): OwnerRuling[] =>
  readRulingsFile(new URL('../../../docs/rulings/wiki-rulings.json', import.meta.url).pathname).filter(
    (r) => r.kind === 'grouping',
  );

let cached: Promise<{ svc: WikiService; r: ImportReport }> | null = null;
function imported() {
  cached ??= (async () => {
    const f = buildFixture({ specs: specs(), rules: RULES });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, {
      wiki: WIKI,
      rulings: [MEHRANA, ...fileRulings()],
      guard: false,
    });
    return { svc, r };
  })();
  return cached;
}

const named = (svc: WikiService, type: string, like: string) =>
  (
    svc.db
      .prepare(
        'SELECT display_name FROM entities WHERE type_key = ? AND deleted = 0 AND display_name LIKE ? ORDER BY display_name',
      )
      .all(type, like) as { display_name: string }[]
  ).map((x) => x.display_name);
const docsOf = (svc: WikiService, name: string) =>
  svc
    .entity(WIKI, name)
    .documents.map((d) => d.name)
    .sort();
const joinsOf = (r: ImportReport, rule: string) =>
  r.grouping.joins
    .filter((j) => j.rule === rule)
    .map((j) => `${j.page} → ${j.entity}`)
    .sort();

describe('G1: the same Subject and type in the same place are one entity', () => {
  it('makes Khayali one culture of its four pages', async () => {
    const { svc, r } = await imported();
    expect(r.failures).toEqual([]);
    expect(named(svc, 'culture', 'Khayali%')).toEqual(['Khayali']);
    expect(docsOf(svc, 'Khayali')).toEqual([
      'Culture Foundations',
      'Houses, Social Hierarchy & Naming',
      'Language & Naming',
      'Romantic Traditions & Harems',
    ]);
    expect(joinsOf(r, 'G1')).toEqual(
      expect.arrayContaining([
        '[BSRC] Khayali - Culture Foundations → Khayali',
        '[BSRC] Khayali - Language & Naming → Khayali',
        '[BSRC] Khayali - Romantic Traditions & Harems → Khayali',
      ]),
    );
  });

  it('joins Vitra’s and the Moon Elves’ nested pages, and names the racial magic page by its own name', async () => {
    const { svc, r } = await imported();
    expect(named(svc, 'species', 'Vitra%')).toEqual(['Vitra']);
    expect(docsOf(svc, 'Vitra')).toEqual(['Mutable Bodily Domains', 'Race', 'Reproduction & Inheritance']);
    expect(named(svc, 'species', 'Moon Elves%')).toEqual(['Moon Elves']);
    expect(docsOf(svc, 'Moon Elves')).toEqual(['Race', 'Racial Biology']);
    // The type guard keeps the magic page apart; it is never a magic entity called “Vitra”.
    expect(named(svc, 'magic', '%')).toEqual(['Vitra - Racial Magic']);
    expect(joinsOf(r, 'G1')).toEqual(
      expect.arrayContaining([
        '[BSRC] Vitra - Mutable Bodily Domains → Vitra',
        '[BSRC] Vitra - Reproduction & Inheritance → Vitra',
        '[BSRC] Moon Elves - Racial Biology → Moon Elves',
      ]),
    );
  });
});

describe('G1 compares the whole Subject (the amendment to W2b.2)', () => {
  it('keeps sibling pages that share only a prefix apart: Falkenreich’s three institutions, Cantha’s two and two', async () => {
    const { svc, r } = await imported();
    expect(named(svc, 'institution', '%')).toEqual([
      'Cantha - Celestial Order & Tributaries',
      'Cantha - Tianshi Council & Central Government',
      'Falkenreich - Imperial Diet',
      'Falkenreich - Imperial High Court',
      'Falkenreich - Nobility, Reichsritter & Dynastic Practice',
    ]);
    expect(named(svc, 'technology', '%')).toEqual([
      'Cantha - Jade Magitek & Jadesong Plant',
      'Cantha - Technology & Magitek',
    ]);
    expect(r.grouping.joins.filter((j) => /Falkenreich|Cantha - /.test(j.page))).toEqual([]);
    // The polities keep their own pages only.
    expect(docsOf(svc, 'Falkenreich')).toEqual(['Polity Reference']);
  });
});

describe('G2: a Subject naming exactly one entity of the page’s type', () => {
  it('joins Kulu Menkhet’s Divine Powers page to her, through its dropped descriptor (a document type)', async () => {
    const { svc, r } = await imported();
    expect(docsOf(svc, 'Kulu Menkhet')).toEqual(['Character Core', 'Divine Domains & Shards']);
    expect(joinsOf(r, 'G2')).toContain('[BSRC] Kulu Menkhet - Divine Domains & Shards → Kulu Menkhet');
  });

  it('keeps Tianxia’s region, an identity page, two Aydins, two lone pages and Shenxia apart, and lists each', async () => {
    const { svc, r } = await imported();
    const declined = (page: string) => r.grouping.declined.filter((d) => d.page === page).map((d) => d.why);
    expect(named(svc, 'place', 'Tianxia%')).toEqual(['Tianxia', 'Tianxia - Jadesong Woods']);
    expect(declined('[BSRC] Tianxia - Jadesong Woods - Region')).toEqual([
      'its Subject names Tianxia only once its descriptor is dropped, and its Reference Type (Region Reference) defines an entity of its own',
    ]);
    expect(declined('[BSRC] Leyla Danesh - Character Reference')[0]).toMatch(/character identity page/);
    expect(declined('[BSRC] Aydin - Divine Domains')[0]).toMatch(
      /^2 character entities carry the name “Aydin”/,
    );
    expect(declined('[BSRC] Old Harbour - Settlement')[0]).toMatch(/two pages standing alone/);
    expect(declined('[BSRC] Shenxia - Ministries')).toEqual([
      '“Shenxia” names entities of several types (place, polity): it names none of them',
    ]);
    expect(named(svc, 'polity', 'Shenxia%')).toEqual(['Shenxia', 'Shenxia - Ministries']);
    expect(named(svc, 'place', 'Old Harbour%')).toEqual(['Old Harbour', 'Old Harbour']);
    // Each declined candidate is listed for enrichment too.
    expect(r.enrichment.some((e) => e.why.startsWith('G2 declined to join it'))).toBe(true);
  });

  it('classifies the Reference Types by the pack where it says, else from the import, and reports it', async () => {
    const { r } = await imported();
    const cls = (rt: string) => r.grouping.types.find((x) => x.referenceType === rt);
    expect(cls('Character Divine Powers Reference')).toMatchObject({ defines: false, source: 'pack' });
    expect(cls('Character Core')).toMatchObject({ defines: true, source: 'pack' });
    expect(cls('Polity Reference')).toMatchObject({ defines: true, source: 'pack' });
    expect(cls('Region Reference')).toMatchObject({ defines: true, source: 'pack' });
    expect(cls('Race Core Reference')).toMatchObject({ defines: true, source: 'import' });
    expect(cls('Culture Foundations Reference')).toMatchObject({ defines: false, source: 'import' });
    expect(cls('Racial Biology Reference')).toMatchObject({ defines: false, source: 'import' });
    expect(summarise(r)).toMatch(
      /Reference Types: \d+ define an entity of their own, \d+ are an entity's documents/,
    );
  });
});

describe('G3: the entity’s name with more words, inside its subtree', () => {
  it('joins the Devlet and Jabal al-Noor documents, and never the historical polities', async () => {
    const { svc, r } = await imported();
    expect(docsOf(svc, 'Devlet-i Aliyye-i Mehraniye')).toEqual([
      'Census and Territorial Records',
      'Eyalet Crownlands',
      'Imperial Civil Service',
      'Imperial and Eyalet Defence Interface',
      'Judicial Competence',
      'Polity Reference',
      'Sovereign Household and Public Government',
    ]);
    expect(docsOf(svc, 'Jabal al-Noor')).toEqual([
      'Central Government',
      'Polity Reference',
      'Provincial Administration',
    ]);
    expect(joinsOf(r, 'G3')).toHaveLength(8);
    // The historical polities stay polities of their own.
    for (const n of [
      'Azar-Shahr',
      'Bagh-e-Sitar',
      'Dar al-Saba',
      'Farrokh-Abad',
      'Khor-Vaneh',
      'Wadi al-Simoom',
      'Al-Rukh',
      'Al-Zahra',
      'Ashavardan',
      'Bahari',
      'Zafar',
    ])
      expect(svc.entity(WIKI, n).type).toBe('polity');
    expect(r.grouping.joins.some((j) => j.entity === 'Dar al-Khuld' || /Zafar|Rukh/.test(j.page))).toBe(
      false,
    );
    expect(summarise(r)).toMatch(
      /Grouping rules: \d+ pages joined their entity \(G1 .* \d+; G2 .* \d+; G3 .* 8\)/,
    );
  });
});

describe('grouping rulings (the owner, 13 December 2026)', () => {
  it('the rulings file holds Canthan and Vulniras, and reads', () => {
    const rs = fileRulings();
    expect(rs.map((x) => x.key)).toEqual(['canthan-culture', 'vulniras-territorial-geography']);
    expect(() =>
      rulingsFileSchema.parse({
        rulings: [{ ...rs[0], gathers: {} }],
      }),
    ).toThrow();
  });

  it('makes Canthan one culture of its index’s subtree, whatever the pages’ types, and G2 brings in its Foundations', async () => {
    const { svc, r } = await imported();
    expect(named(svc, 'culture', 'Canthan%')).toEqual(['Canthan']);
    expect(named(svc, 'religion', 'Canthan%')).toEqual([]);
    expect(docsOf(svc, 'Canthan')).toEqual([
      'Courtly Arts',
      'Foundations & Identity',
      'Harmonization & Cultural Order',
      'Language & Naming Framework',
      'Religion',
    ]);
    expect(joinsOf(r, 'G2')).toContain('[BSRC] Canthan Culture - Foundations & Identity → Canthan');
    const can = r.grouping.rulings.find((x) => x.ruling === 'canthan-culture')!;
    expect(can).toMatchObject({ applied: true, entity: 'Canthan', type: 'culture', unmatched: [] });
    // Its other names are the entity's aliases, citing the ruling.
    const aliases = (
      svc.db
        .prepare(
          "SELECT f.value_text FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.display_name = 'Canthan' AND f.property = 'alias' AND f.deleted = 0 ORDER BY 1",
        )
        .all() as { value_text: string }[]
    ).map((x) => x.value_text);
    expect(aliases).toEqual(['Canthan Civilisation', 'Canthan Culture']);
  });

  it('joins Vulniras’s territorial geography page to the continent', async () => {
    const { svc, r } = await imported();
    expect(named(svc, 'place', 'Vulniras%')).toEqual(['Vulniras']);
    expect(docsOf(svc, 'Vulniras')).toEqual(['Continent', 'Historical Territorial Geography']);
    expect(r.grouping.rulings.find((x) => x.ruling === 'vulniras-territorial-geography')).toMatchObject({
      applied: true,
      how: 'the place “Vulniras”',
    });
    expect(summarise(r)).toContain('Grouping ruling “canthan-culture”: applied: Canthan (culture)');
  });

  it('does not apply a ruling whose type is not a wiki type, and says so', async () => {
    const f = buildFixture({ specs: specs(), rules: RULES });
    const r = await runImport(WikiService.open(':memory:'), new BridgeReader(f.db), f.world, {
      wiki: WIKI,
      guard: false,
      rulings: [
        {
          kind: 'grouping',
          key: 'bad-type',
          words: 'Velaran is one people.',
          decidedOn: '2026-12-13',
          entity: { name: 'Velaran', type: 'people' },
          gathers: { pages: ['Velaran - *'] },
        },
      ],
    });
    expect(r.failures).toEqual([]);
    expect(r.grouping.rulings).toEqual([expect.objectContaining({ ruling: 'bad-type', applied: false })]);
    expect(r.warnings.some((w) => w.includes('“people” is not a wiki type'))).toBe(true);
  });

  it('leaves no likely split for any of these', async () => {
    const { r } = await imported();
    const left = r.grouping.likelySplits.map((x) => x.names.join(' / '));
    for (const n of ['Khayali', 'Vitra', 'Moon Elves', 'Canthan', 'Devlet', 'Jabal', 'Vulniras'])
      expect(left.filter((x) => x.includes(n))).toEqual([]);
  });
});

describe('relationship participants', () => {
  it('splits a Subject on “&”, “and”, “;” and a list’s commas, keeping “later” names', () => {
    expect(participantParts('Rashad al-Khalid, Mehrana II al-Khalid & Nahla Abd al-Khalid')).toEqual([
      { text: 'Rashad al-Khalid', names: ['Rashad al-Khalid'] },
      { text: 'Mehrana II al-Khalid', names: ['Mehrana II al-Khalid'] },
      { text: 'Nahla Abd al-Khalid', names: ['Nahla Abd al-Khalid'] },
    ]);
    expect(participantParts('Mehrana I al-Khalid & Nadira al-Jawhari (later Nadira al-Khalid)')).toEqual([
      { text: 'Mehrana I al-Khalid', names: ['Mehrana I al-Khalid'] },
      {
        text: 'Nadira al-Jawhari (later Nadira al-Khalid)',
        names: ['Nadira al-Jawhari', 'Nadira al-Khalid'],
      },
    ]);
    expect(participantParts('Founder Mehrana and Daryavan Arshama').map((x) => x.text)).toEqual([
      'Founder Mehrana',
      'Daryavan Arshama',
    ]);
    expect(participantParts('Halime al-Sabri; Nadira al-Khalid').map((x) => x.text)).toEqual([
      'Halime al-Sabri',
      'Nadira al-Khalid',
    ]);
  });

  it('finds both sides of the four relationships, incarnations by the ruling’s pages', async () => {
    const { svc, r } = await imported();
    const present = svc.present(WIKI)!.date;
    const sides = (name: string) =>
      svc
        .asOf(WIKI, name, present)
        .facts.filter((f) => f.property === 'participant')
        .map((f) => (f.value as { name: string }).name)
        .sort();
    expect(sides('Halime al-Sabri; Nadira al-Khalid')).toEqual(['Halime al-Sabri', 'Nadira al-Khalid']);
    expect(sides('Mehrana II al-Khalid; Halime al-Sabri')).toEqual(['Halime al-Sabri', 'Mehrana al-Azraq']);
    expect(sides('Founder Mehrana and Daryavan Arshama')).toEqual(['Daryavan Arshama', 'Mehrana al-Ulkun']);
    expect(sides('Mehrana I al-Khalid & Nadira al-Jawhari (later Nadira al-Khalid)')).toEqual([
      'Mehrana al-Ulkun',
      'Nadira al-Khalid',
    ]);
    // Only the relationship with an unknown side is short, with the part that did not resolve.
    expect(r.relationships.short).toEqual([
      {
        relationship: 'Halime al-Sabri & Nobody Known',
        page: '[BSRC] Halime al-Sabri & Nobody Known - Relationship',
        found: 1,
        unresolved: ['“Nobody Known” (its Subject: no entity has the name)'],
      },
    ]);
  });
});

describe('the identity-copy check', () => {
  it('attributes each part to the participant it names, and reports Thuraiya & Zayn for Zayn', async () => {
    const { r } = await imported();
    const ic = r.facts.identityCopies;
    expect(ic.disagree.map((d) => [d.page, d.disagreeing])).toEqual([
      ['[BSRC] Soraya bint al-Noor & Zayn al-Mulk - Relationship', ['Soraya bint al-Noor', 'Zayn al-Mulk']],
      ['[BSRC] Thuraiya al-Noor & Zayn al-Mulk - Relationship', ['Zayn al-Mulk']],
    ]);
    expect(summarise(r)).toContain('Zayn al-Mulk, Naming Culture: “Menkheti” against “Khayali”, on 2 pages:');
  });

  it('records each disagreement as an open finding on the participant; a re-import finds them again, resolves the gone and never raises the dismissed (W3b)', async () => {
    const svc = WikiService.open(':memory:');
    const run = (fix: (s: PageSpec[]) => PageSpec[] = (s) => s) => {
      const f = buildFixture({ specs: fix(specs()), rules: RULES });
      return runImport(svc, new BridgeReader(f.db), f.world, {
        wiki: WIKI,
        rulings: [MEHRANA, ...fileRulings()],
        guard: false,
      });
    };
    const open = () =>
      new Findings(svc.store)
        .list(svc.wiki(WIKI).id, { kind: 'identity_copy' })
        .findings.map((x) => `${svc.store.entity(x.entity_id!).display_name}: ${x.text}`)
        .sort();
    const r1 = await run();
    expect(r1.facts.identityCopies.findings).toEqual({ raised: 2, open: 2, resolved: 0 });
    expect(open()).toEqual([
      'Soraya bint al-Noor: The relationship page “[BSRC] Soraya bint al-Noor & Zayn al-Mulk - Relationship” gives Soraya bint al-Noor’s Naming Culture as “Menkheti”, but Soraya bint al-Noor’s own is “Khayali”.',
      // W3b.1: one finding per participant and field, with every page behind it.
      'Zayn al-Mulk: 2 relationship pages “[BSRC] Soraya bint al-Noor & Zayn al-Mulk - Relationship” and “[BSRC] Thuraiya al-Noor & Zayn al-Mulk - Relationship” give Zayn al-Mulk’s Naming Culture as “Menkheti”, but Zayn al-Mulk’s own is “Khayali”.',
    ]);
    const r2 = await run();
    expect(r2.facts.identityCopies.findings).toEqual({ raised: 0, open: 2, resolved: 0 });
    // The owner dismisses Soraya's; one of the two pages behind Zayn's is put right: his stays open, naming the other.
    const findings = new Findings(svc.store);
    const wikiId = svc.wiki(WIKI).id;
    const sz = findings
      .list(wikiId, { kind: 'identity_copy' })
      .findings.find((x) => /Soraya bint al-Noor’s/.test(x.text))!;
    findings.dismiss(wikiId, sz.uid, 'Menkheti at court, on purpose');
    const r3 = await run((all) =>
      all.map((p) =>
        p.id === 'r-tz'
          ? {
              ...p,
              rows: p.rows!.map((x) =>
                (x as { id: string }).id === 'nc'
                  ? row('nc', 'Naming Culture', t('Thuraiya Khayali; Zayn Khayali'))
                  : x,
              ),
            }
          : p,
      ),
    );
    expect(r3.facts.identityCopies.findings).toEqual({ raised: 0, open: 1, resolved: 0 });
    expect(open()).toEqual([
      expect.stringMatching(/^Zayn al-Mulk: The relationship page “\[BSRC\] Soraya bint al-Noor & Zayn/),
    ]);
    // Both pages put right: Zayn's resolves; Soraya's, dismissed, is never raised again.
    const r4 = await run((all) =>
      all.map((p) =>
        p.id === 'r-tz' || p.id === 'r-sz'
          ? {
              ...p,
              rows: p.rows!.map((x) =>
                (x as { id: string }).id === 'nc' ? row('nc', 'Naming Culture', t('Both Khayali')) : x,
              ),
            }
          : p,
      ),
    );
    expect(r4.facts.identityCopies.findings).toEqual({ raised: 0, open: 0, resolved: 1 });
    expect(open()).toEqual([]);
  });

  const person = (participant: string, names: string[], values: string[]) => ({ participant, names, values });
  it('agrees with parts naming nobody and with terms outside the vocabulary; placeholders only when nothing else (W3b.1)', () => {
    expect(
      compareIdentityCopy('Kawasaki; Nakai (historical)', [
        person('Kawasaki Kumiko', ['Kawasaki Kumiko', 'Kumiko'], ['Kawasaki']),
        person(
          'Queen Titania',
          ['Queen Titania', 'Titania'],
          ['Nakai (original surname); no present Faerie surname established'],
        ),
      ]),
    ).toEqual({ kind: 'agree' });
    expect(compareIdentityCopy('Not applicable — shared relationship page', [])).toEqual({
      kind: 'placeholder',
    });
    expect(
      compareIdentityCopy('Not applicable - shared relationship (Murad: Menkheti)', [
        person('Murad', ['Murad'], ['Menkheti']),
        person('Leyla', ['Leyla'], ['Khayali']),
      ]),
    ).toEqual({ kind: 'agree' });
    expect(
      compareIdentityCopy('Joint relationship — Nadira is Akashan Wishmaker; Mehrana is Khalidi', [
        person('Nadira', ['Nadira al-Khalid', 'Nadira'], ['Khayali']),
        person('Mehrana', ['Mehrana al-Khalid', 'Mehrana'], ['Khalidi']),
      ]),
    ).toEqual({ kind: 'agree' }); // Akashan Wishmaker is no naming culture of this wiki's: no positive evidence
    // No stemming: two terms of the vocabulary are two values unless an entity's names join them.
    expect(
      compareIdentityCopy(
        'Ilse: Moon Elven',
        [person('Ilse', ['Ilse'], ['Moon Elf'])],
        vocabulary(['Moon Elven']),
      ),
    ).toEqual({ kind: 'disagree', who: ['Ilse'] });
  });

  it('lists a copy with nobody to compare with apart, never as a disagreement', () => {
    expect(compareIdentityCopy('Khalidi', [])).toEqual({
      kind: 'not_compared',
      why: 'the relationship has no resolved participant',
    });
    expect(compareIdentityCopy('Khalidi', [person('A', ['A'], [])])).toEqual({
      kind: 'not_compared',
      why: 'no participant has a value of their own',
    });
  });
});

// ------------------------------------------------------------------------------------------------- chronology

const cell = (id: string, text: string) => ({
  id,
  kind: 'tableCell',
  children: [p(`${id}p`, t(text))],
});
const trow = (id: string, ...cells: unknown[]) => ({ id, kind: 'tableRow', children: cells });

function chronoSpecs(rows: [string, string, string][]): PageSpec[] {
  return [
    { id: 'root', parentId: null, name: 'AI REPOSITORY' },
    index('chars', 'root', 'Characters'),
    {
      id: 'chrono',
      parentId: 'root',
      name: '[BSRC] Universal Chronology - Chronology Reference',
      rows: [row('a', 'Reference Type', t('Chronology Reference'))],
      docs: [
        {
          id: 'd-5a-table',
          name: 'Fifth Arkonan Age - Table',
          rank: 'a',
          blocks: [
            {
              id: 'tbl',
              kind: 'table',
              children: [
                trow('h', cell('h1', 'Historical Event'), cell('h2', 'Date'), cell('h3', 'KCY')),
                ...rows.map(([id, ev, date]) =>
                  trow(id, cell(`${id}a`, ev), cell(`${id}b`, date), cell(`${id}c`, '…')),
                ),
              ],
            },
          ],
        },
        {
          id: 'd-5a-time',
          name: 'Fifth Arkonan Age - Timeline',
          type: 'time',
          rank: 'b',
          events: [
            {
              id: 'ev1',
              laneId: 'lane1',
              type: 'event',
              name: 'Founding of Ashar',
              start: minutesOf('5A 900'),
              detail: 1,
            },
            {
              id: 'ev2',
              laneId: 'lane1',
              type: 'event',
              name: 'The coronation of Queen Ilse at…',
              start: minutesOf('5A 910'),
              detail: 1,
            },
          ],
        },
      ],
    },
  ];
}

async function chronoImport(rows: [string, string, string][]) {
  const f = buildFixture({
    specs: chronoSpecs(rows),
    rules: RULES,
    settings: { chronology: { resourceId: 'chrono', columns: { event: 'Historical Event', date: 'Date' } } },
  });
  const svc = WikiService.open(':memory:');
  return runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, guard: false });
}

describe('chronology rows paired by the chronology check’s own code', () => {
  it('pairs a row by date alone and by a name cut short, and does not count an empty event cell', async () => {
    const r = await chronoImport([
      ['r1', 'The free city of Ashar is founded after the long war', '5A 900'],
      ['r2', 'The coronation of Queen Ilse at the Tidegate cathedral', '5A 910'],
      ['r3', '', ''],
    ]);
    expect(r.warnings.filter((w) => w.includes('chronology table rows'))).toEqual([]);
    expect(r.events.fromTableRows).toBe(0);
    expect(r.events.tableRows).toEqual({ rows: 2, paired: 2, pairedBy: { date: 1, 'date+name': 1 } });
  });

  it('names each row still unmatched in the warning', async () => {
    const r = await chronoImport([
      ['r1', 'Founding of Ashar', '5A 900'],
      ['r2', 'A quarrel nobody dated the same', '5A 913'],
    ]);
    const w = r.warnings.find((x) => x.includes('chronology table rows'))!;
    expect(w).toContain('1 of its 2 chronology table rows match no timeline event');
    expect(w).toContain(
      'Fifth Arkonan Age - Table (d-5a-table) row r2: “A quarrel nobody dated the same”, date “5A 913”',
    );
  });
});
