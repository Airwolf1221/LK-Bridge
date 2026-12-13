/**
 * W2b.1 (ADR 0109; the amendment from the W2b scratch import of 12 December 2026), on fixtures only (no live bridge,
 * no LegendKeeper):
 *
 * A. a spaced " - " in a Subject is a descriptor separator (Yue Bailu's four pages join her; unspaced hyphens stay in
 *    names), and a page joins its subject only when its mapped type is the subject's (Falkenreich's constitution joins
 *    Falkenreich as a document; the Imperial Diet, an institution, stays its own entity).
 */
import { describe, expect, it, vi } from 'vitest';
import { runImport } from '../../../src/wiki/import/importer.js';
import { summarise } from '../../../src/wiki/import/report.js';
import { subjectName, type OwnerRuling } from '../../../src/wiki/import/rulings.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, pageSpecs, type PageSpec } from './fixture.js';

const WIKI = 'arkona';
const t = (text: string) => ({ text });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
const p = (id: string, ...content: unknown[]) => ({ id, kind: 'paragraph', content });

const page = (id: string, parentId: string, name: string, rt: string, subject: string): PageSpec => ({
  id,
  parentId,
  name,
  rows: [row('a', 'Reference Type', t(rt)), row('b', 'Subject', t(subject))],
  docs: [{ id: `d-${id}`, name: 'Main', blocks: [p(`${id}1`, t(`About ${subject}.`))] }],
});

const RULES = {
  referenceTypes: {
    categories: [
      {
        category: 'Character',
        types: [
          { name: 'Character Core', role: 'Character Core' },
          { name: 'Character Biography', role: 'Biography' },
          { name: 'Joint Character Relationship Reference', role: 'Relationship' },
          { name: 'Character Personality & Lifestyle Reference', role: 'Personality & Lifestyle' },
          { name: 'Character Art', role: 'Character Art' },
          { name: 'Character Magic Reference', role: 'Magic & Martial Practice' },
          { name: 'Character Medical Reference', role: 'Medical History' },
          { name: 'Character Progression Reference', role: 'Divine Progression' },
        ],
      },
      {
        category: 'Polity',
        types: [
          { name: 'Polity Reference', role: 'Polity Reference' },
          { name: 'Polity Constitution Reference', role: 'Constitution' },
        ],
      },
      { category: 'Institution', types: [{ name: 'Institution Reference', role: 'Institution' }] },
      {
        category: 'Event',
        types: [{ name: 'Conflict Reference', role: 'Conflict Reference' }, { name: 'Chronology Reference' }],
      },
      { category: 'Place', types: [{ name: 'Map Reference' }] },
    ],
  },
};

function specs(): PageSpec[] {
  const s = pageSpecs();
  s.push(
    { id: 'bailu', parentId: 'chars', name: '[INDEX] Yue Bailu' },
    page('bailu-core', 'bailu', '[BSRC] Yue Bailu - Character Core', 'Character Core', 'Yue Bailu'),
    page(
      'bailu-prog',
      'bailu',
      '[BSRC] Yue Bailu - Divine Progression & Spark of Excess',
      'Character Progression Reference',
      'Yue Bailu - Divine Progression & Spark of Excess',
    ),
    page(
      'bailu-magic',
      'bailu',
      '[BSRC] Yue Bailu - Magic & Martial Practice',
      'Character Magic Reference',
      'Yue Bailu - Magic & Martial Practice',
    ),
    page(
      'bailu-med',
      'bailu',
      '[BSRC] Yue Bailu - Medical History & Sensory Recovery',
      'Character Medical Reference',
      'Yue Bailu - Medical History & Sensory Recovery',
    ),
    page(
      'bailu-pers',
      'bailu',
      '[BSRC] Yue Bailu - Personality & Lifestyle',
      'Character Personality & Lifestyle Reference',
      'Yue Bailu - Personality & Lifestyle',
    ),
    { id: 'falk', parentId: 'pols', name: '[INDEX] Falkenreich' },
    page('falk-pol', 'falk', '[BSRC] Falkenreich - Polity Reference', 'Polity Reference', 'Falkenreich'),
    page(
      'falk-const',
      'falk',
      '[BSRC] Falkenreich - Imperial Constitution & Institutions',
      'Polity Constitution Reference',
      'Falkenreich - Imperial Constitution & Institutions',
    ),
    page(
      'falk-diet',
      'falk',
      '[BSRC] Falkenreich - Imperial Diet - Institution',
      'Institution Reference',
      'Falkenreich - Imperial Diet - Institution',
    ),
    page('akorda', 'pols', '[BSRC] Ak-Orda - Polity Reference', 'Polity Reference', 'Ak-Orda'),
  );
  return s;
}

async function imported() {
  const f = buildFixture({ specs: specs(), rules: RULES });
  const svc = WikiService.open(':memory:');
  const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
  return { svc, r };
}

const named = (svc: WikiService, type: string) =>
  (
    svc.db
      .prepare('SELECT display_name FROM entities WHERE type_key = ? AND deleted = 0 ORDER BY display_name')
      .all(type) as { display_name: string }[]
  ).map((x) => x.display_name);

describe('A. a spaced hyphen in a Subject is a descriptor separator', () => {
  it('cuts at " - " but keeps unspaced hyphens', () => {
    expect(subjectName('Yue Bailu - Magic & Martial Practice')).toBe('Yue Bailu');
    expect(subjectName('Falkenreich - Imperial Diet - Institution')).toBe('Falkenreich');
    for (const n of ['Devlet-i Aliyye-i Mehraniye', 'Ak-Orda', 'Raiko-no-Ichibane', 'Mehrana al-Khalid'])
      expect(subjectName(n)).toBe(n);
  });

  it('joins Yue Bailu’s descriptor pages to her, and only pages of the subject’s type', async () => {
    const { svc, r } = await imported();
    expect(r.failures).toEqual([]);
    // One Yue Bailu, with all five pages as her documents; no character named for a page.
    const chars = named(svc, 'character');
    expect(chars.filter((n) => n.startsWith('Yue Bailu'))).toEqual(['Yue Bailu']);
    const bailu = svc.entity(WIKI, 'Yue Bailu');
    expect(bailu.documents).toHaveLength(5);
    expect(r.grouping.rejoined.map((x) => x.page)).toEqual(
      expect.arrayContaining([
        '[BSRC] Yue Bailu - Divine Progression & Spark of Excess',
        '[BSRC] Yue Bailu - Magic & Martial Practice',
        '[BSRC] Yue Bailu - Medical History & Sensory Recovery',
        '[BSRC] Yue Bailu - Personality & Lifestyle',
        '[BSRC] Falkenreich - Imperial Constitution & Institutions',
      ]),
    );
    // Falkenreich: the constitution is one of its documents; the Imperial Diet is an institution of its own.
    expect(named(svc, 'polity')).toEqual(expect.arrayContaining(['Falkenreich', 'Ak-Orda']));
    const falk = svc.entity(WIKI, 'Falkenreich');
    expect(falk.documents.map((d) => d.name).sort()).toEqual([
      'Imperial Constitution & Institutions',
      'Polity Reference',
    ]);
    expect(named(svc, 'institution')).toEqual(['Falkenreich - Imperial Diet']);
    expect(r.enrichment).toContainEqual({
      subject: 'Falkenreich - Imperial Diet - Institution',
      why: 'its Subject or name says it is about “Falkenreich”, but it is a institution page and “Falkenreich” a polity: imported as its own institution',
    });
    // No likely split is left for Bailu or Falkenreich.
    expect(r.grouping.likelySplits.filter((x) => /Bailu|Falkenreich/.test(x.names.join(' ')))).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------------------- B

const MEHRANA: OwnerRuling = {
  kind: 'identity',
  key: 'mehrana-al-khalid',
  words: 'Mehrana al-Khalid is one person with two incarnations.',
  decidedOn: '2026-12-12',
  person: { name: 'Mehrana al-Khalid', pages: ['Mehrana al-Khalid - Character Core'] },
  incarnations: [
    { name: 'Mehrana al-Ulkun', pages: ['Mehrana I al-Khalid - *'] },
    { name: 'Mehrana al-Azraq', born: '4A 492', pages: ['Mehrana II al-Khalid - *'] },
  ],
};

/**
 * Akasha's index comes before Mehrana's, so her subject is written first; her page mentions Mehrana II's biography,
 * which the ruling makes the second incarnation's. A Mehrana II page filed on its own (merged into the person by the
 * ruling) is mentioned too.
 */
function identitySpecs(): PageSpec[] {
  const m = (resourceId: string, text: string) => ({ mention: { resourceId, text } });
  return [
    { id: 'root', parentId: null, name: 'AI REPOSITORY' },
    { id: 'chars', parentId: 'root', name: '[INDEX] Characters' },
    { id: 'akasha', parentId: 'chars', name: '[INDEX] Akasha' },
    {
      ...page('acore', 'akasha', '[BSRC] Akasha - Character Core', 'Character Core', 'Akasha'),
      docs: [
        {
          id: 'd-acore',
          name: 'Main',
          blocks: [
            p(
              'ac1',
              t('Akasha served '),
              m('m2bio', 'Mehrana II'),
              t(' and knew '),
              m('m2art', 'her portrait'),
              t('.'),
            ),
          ],
        },
      ],
    },
    { id: 'mehrana', parentId: 'chars', name: '[INDEX] Mehrana al-Khalid' },
    page(
      'core',
      'mehrana',
      '[BSRC] Mehrana al-Khalid - Character Core',
      'Character Core',
      'Mehrana al-Khalid',
    ),
    page(
      'm1bio',
      'mehrana',
      '[BSRC] Mehrana I al-Khalid - Biography',
      'Character Biography',
      'Mehrana I al-Khalid',
    ),
    page(
      'm2bio',
      'mehrana',
      '[BSRC] Mehrana II al-Khalid - Biography',
      'Character Biography',
      'Mehrana II al-Khalid',
    ),
    // Filed outside her index, with a Subject of its own: its own subject until the ruling merges it.
    page(
      'm2art',
      'chars',
      '[BSRC] Mehrana II al-Khalid - Notes',
      'Character Biography',
      'Mehrana II al-Khalid',
    ),
  ];
}

describe('B. a subject referring to an incarnation or a merged subject never fails, and a failure is never silent', () => {
  it('writes Akasha although she is written before Mehrana and mentions her second incarnation', async () => {
    const f = buildFixture({ specs: identitySpecs(), rules: RULES });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, rulings: [MEHRANA] });
    expect(r.failures).toEqual([]);
    expect(r.retried).toEqual([]);
    const akasha = svc.entity(WIKI, 'Akasha');
    expect(akasha.documents).toHaveLength(1);
    // Both mentions resolve: Mehrana II's pages are the second incarnation's.
    const azraq = svc.db
      .prepare(
        "SELECT uid FROM entities WHERE display_name = 'Mehrana al-Azraq' AND type_key = 'incarnation'",
      )
      .get() as { uid: string };
    const doc = svc.document(akasha.documents[0]!.uid);
    const mentioned = JSON.stringify(doc.blocks.map((b) => b.content));
    expect(mentioned.match(new RegExp(azraq.uid, 'g'))).toHaveLength(2);
    // The page filed on its own was merged into the person; nothing is left pointing at its old entity.
    expect(r.identity.rulings[0]!.merged).toContain('Mehrana II al-Khalid');
    const shells = svc.db
      .prepare("SELECT display_name FROM entities WHERE display_name LIKE 'Mehrana II%' AND deleted = 0")
      .all();
    expect(shells).toEqual([]);
  });

  it('names an unknown entity id, tries the subject again, and lists the pages it leaves out', async () => {
    const f = buildFixture({ specs: identitySpecs(), rules: RULES });
    const svc = WikiService.open(':memory:');
    // Simulate the scratch import's fault: an incarnation that does not exist when Akasha is written, and never will.
    const real = svc.edit.bind(svc);
    const spy = vi.spyOn(svc, 'edit').mockImplementation((...args: Parameters<WikiService['edit']>) => {
      if (JSON.stringify(args[2]).includes('Akasha served')) throw new Error('No entity e_y3xk372fkt5czd4a.');
      return real(...args);
    });
    try {
      const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, rulings: [MEHRANA] });
      expect(r.failures).toHaveLength(1);
      const fail = r.failures[0]!;
      expect(fail.subject).toBe('Akasha');
      expect(fail.why).toContain('e_y3xk372fkt5czd4a (not an id this import derives)');
      expect(fail.pages).toEqual(['[BSRC] Akasha - Character Core', '[INDEX] Akasha']);
      expect(summarise(r)).toContain('FAILED: Akasha:');
      expect(summarise(r)).toContain(
        'Not in the wiki: its 2 pages ([BSRC] Akasha - Character Core; [INDEX] Akasha).',
      );
    } finally {
      spy.mockRestore();
    }
  });
});
