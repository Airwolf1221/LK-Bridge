/**
 * W2b (ADR 0108), part 4: the import's refinements on the fixture world (no live system). Each refinement has its own
 * case here (Age clipping has its own file, age-year.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { runImport } from '../../../src/wiki/import/importer.js';
import { detailLines, missingTargets } from '../../../src/wiki/import/report.js';
import { shadowCompare, summariseShadow } from '../../../src/wiki/import/shadow.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, entryOf, pageSpecs, PROJECT, type PageSpec } from './fixture.js';

const WIKI = 'arkona';
const t = (text: string) => ({ text });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });

async function importOf(specs: PageSpec[]) {
  const f = buildFixture({ specs });
  const svc = WikiService.open(':memory:');
  const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
  return { f, svc, r };
}

describe('identity copies on relationship pages (item 2)', () => {
  it('drops them as duplicates of the participants’ own facts, and lists the ones that disagree', async () => {
    const specs = pageSpecs();
    const rel = specs.find((s) => s.id === 'rel')!;
    rel.rows = [
      ...(rel.rows ?? []),
      // Mehrana's own Naming Culture is Khalidi: a copy that agrees, and one that agrees with nobody.
      row('c', 'Naming Culture', t('Khalidi')),
      row('d', 'Family / Surname', t('al-Qasim')),
    ];
    const { r } = await importOf(specs);
    expect(r.facts.identityCopies.dropped).toBe(2);
    // W2b.2 (ADR 0110): neither participant has a surname of their own, so the copy is not compared: no disagreement.
    expect(r.facts.identityCopies.disagree).toEqual([]);
    expect(r.facts.identityCopies.notCompared).toEqual([
      {
        page: '[BSRC] Mehrana al-Khalid & Tarek Voss - Relationship',
        key: 'Family / Surname',
        value: 'al-Qasim',
        why: 'no participant has a value of their own',
        participants: [
          { participant: 'Mehrana al-Khalid', values: [] },
          { participant: 'Tarek Voss', values: [] },
        ],
      },
    ]);
    expect(r.facts.unmapped.filter((u) => u.page.endsWith('Relationship'))).toEqual([]);
    expect(detailLines(r).join('\n')).toMatch(
      /Identity copies on relationship pages \(2; .*\): dropped as duplicates .*; 0 placeholders; 0 deferrals; 1 not compared .*; 0 give a participant a term of the field's vocabulary that is not theirs, listed here per participant and field \(0; not findings since W4g.1\)/,
    );
  });
});

describe('identity copies: placeholders and listed values agree; only genuine conflicts are listed (W2b.1, W3b.1)', () => {
  it('finds a vocabulary term attributed to a participant that is not theirs, once per participant and field', async () => {
    const specs = pageSpecs();
    specs.find((s) => s.id === 'tarek-core')!.rows!.push(row('n', 'Naming Culture', t('Vossic')));
    const rel = specs.find((s) => s.id === 'rel')!;
    rel.rows = [
      ...(rel.rows ?? []),
      row('c', 'Naming Culture', t('Not applicable — shared relationship page')),
      row('d', 'Naming Culture', t('Khalidi (Mehrana); Vossic (Tarek)')),
      // W3b.1 (ADR 0116): Menkheti is no value of this wiki's, so not its vocabulary: no finding.
      row('e', 'Naming Culture', t('Both adopted Menkheti')),
      // Said of nobody in particular: agreement only.
      row('f', 'Naming Culture', t('Khalidi')),
      // Attributed, in the vocabulary (Tarek's own), not Mehrana's: a finding.
      row('i', 'Naming Culture', t('Both adopted Vossic')),
      row('g', 'Family / Surname', t('Jointly owned estate')),
      row('h', 'Personal / Given Name', t('N/A')),
    ];
    const { r } = await importOf(specs);
    const ic = r.facts.identityCopies;
    expect(ic.dropped).toBe(6); // “N/A” is an unestablished placeholder before this check
    expect(ic.placeholders).toBe(2);
    expect(ic.disagree.map((d) => d.value)).toEqual(['Both adopted Vossic']);
    expect(ic.disagree[0]!.participants).toEqual([
      { participant: 'Mehrana al-Khalid', values: ['Khalidi'] },
      { participant: 'Tarek Voss', values: ['Vossic'] },
    ]);
    expect(ic.grouped?.map((g) => [g.participant, g.terms, g.own])).toEqual([
      ['Mehrana al-Khalid', ['Vossic (adopted)'], ['Khalidi']],
    ]);
    expect(detailLines(r).join('\n')).toMatch(
      /; 2 placeholders; 0 deferrals; 0 not compared \(no participant to compare with\); 1 give a participant a term of the field's vocabulary that is not theirs, listed here per participant and field \(1; not findings since W4g.1\):/,
    );
  });
});

const coll = (id: string, title: string, items: { resourceId: string; documentId?: string }[]) => ({
  kind: 'resourceCollection',
  id,
  title,
  items: items.map((i, n) => ({ id: `${id}${n}`, rank: String.fromCharCode(97 + n), ...i })),
});
const SIDEBAR_RULES = {
  sidebar: { property: 'PROPERTIES', dependencies: 'Dependencies', related: 'Related Sources' },
};
const para = (id: string, ...content: unknown[]) => ({ id, kind: 'paragraph', content });
const mention = (resourceId: string, text: string) => ({ mention: { resourceId, text } });

describe('mentions and links to the generated chronology (item 3)', () => {
  it('point at the wiki’s chronology view, which wiki_read and the links understand', async () => {
    const specs = pageSpecs();
    const core = specs.find((s) => s.id === 'core')!;
    core.docs = [
      {
        id: 'd-core',
        name: 'Main',
        blocks: [
          para('cv1', t('Her reign is set out in '), mention('chrono', 'the Fifth Age chronology'), t('.')),
        ],
      },
    ];
    core.extraSidebar = [coll('rel', 'Related Sources', [{ resourceId: 'chrono' }])];
    const f = buildFixture({ specs, rules: SIDEBAR_RULES });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    expect(r.content.viewLinks).toBe(1);
    expect(r.typedLinks.toView).toBe(1);
    expect(r.mentions.unresolved.filter((u) => u.target.includes('Chronology'))).toEqual([]);
    expect(r.typedLinks.unresolved.filter((u) => u.target.includes('Chronology'))).toEqual([]);
    const m = svc.entity(WIKI, 'Mehrana al-Khalid');
    const block = svc.document(m.documents.find((d) => d.name === 'Character Core' || d.name === 'Main')!.uid)
      .blocks[0]!;
    expect(block.content).toMatchObject({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Her reign is set out in ' },
        { type: 'text', text: 'the Fifth Age chronology', href: 'wiki:view/chronology' },
        { type: 'text', text: '.' },
      ],
    });
    expect(svc.links(WIKI, m.uid).outgoing).toEqual(
      expect.arrayContaining([
        { rel: 'related', view: { name: 'chronology', href: 'wiki:view/chronology' } },
      ]),
    );
    // The view itself: the wiki's dated events, in order.
    const v = svc.chronologyView(WIKI);
    expect(v.total).toBeGreaterThan(0);
    expect(v.events.map((e) => e.name)).toContain('Coronation of Ashar');
    expect(v.events.every((e) => e.date !== '')).toBe(true);
    // A re-run changes nothing.
    const again = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    expect(again.revisions).toBe(0);
  });
});

describe('[NAV] page mentions (item 4) and targets not in the snapshots (item 5)', () => {
  async function world() {
    const specs = pageSpecs();
    // Named for one subject, with nothing under it.
    specs.push({ id: 'navm', parentId: 'chars', name: '[NAV] Mehrana al-Khalid' });
    // Named for nobody, with nothing under it.
    specs.push({ id: 'navx', parentId: 'chars', name: '[NAV] Reading Lists' });
    const tarek = specs.find((s) => s.id === 'tarek-core')!;
    tarek.docs = [
      {
        id: 'd-tarek',
        name: 'Main',
        blocks: [
          para(
            'tk1',
            t('See '),
            mention('navm', 'her reading order'),
            t(', '),
            mention('navx', 'the reading lists'),
            t(' and '),
            mention('nowhere', 'a lost page'),
            t('.'),
          ),
        ],
      },
    ];
    tarek.extraSidebar = [coll('rel', 'Related Sources', [{ resourceId: 'gone-page' }])];
    const f = buildFixture({ specs, rules: SIDEBAR_RULES });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    return { svc, r };
  }

  it('resolves a [NAV] page that plainly belongs to one subject (named for it) to its entity, keeping the words', async () => {
    const { svc, r } = await world();
    const m = svc.entity(WIKI, 'Mehrana al-Khalid');
    const tarek = svc.entity(WIKI, 'Tarek Voss');
    const block = svc.document(tarek.documents[0]!.uid).blocks.find((b) => b.text.startsWith('See '))!;
    expect((block.content as { content: unknown[] }).content).toContainEqual({
      type: 'mention',
      entity: m.uid,
      words: 'her reading order',
    });
    // One that does not (no imported page under it): the words kept as text, and why.
    expect(r.mentions.unresolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          words: 'the reading lists',
          why: 'a [NAV] page with no imported page under it, named for no one subject: its words are kept as text',
        }),
      ]),
    );
    expect(r.mentions.unresolved.some((u) => u.words === 'her reading order')).toBe(false);
  });

  it('lists every mention and link whose target is not in the snapshots, with its page', async () => {
    const { r } = await world();
    expect(missingTargets(r)).toEqual({
      mentions: [{ page: '[BSRC] Tarek Voss - Character Core', words: 'a lost page', target: 'nowhere' }],
      links: [
        { page: '[BSRC] Tarek Voss - Character Core', collection: 'Related Sources', target: 'gone-page' },
      ],
    });
    const text = detailLines(r).join('\n');
    expect(text).toContain(
      'Targets not in the snapshots (1 mentions, 1 typed links; the words are kept as text):',
    );
    expect(text).toContain('  - mention on [BSRC] Tarek Voss - Character Core: “a lost page” → nowhere');
    expect(text).toContain('  - link on [BSRC] Tarek Voss - Character Core (Related Sources) → gone-page');
  });
});

describe('converted collections in the shadow comparison (item 8)', () => {
  const blocksWith = (items: string[]) => [
    para('b1', t('Mehrana was born in Ashar.')),
    coll(
      'bc1',
      'Further reading',
      items.map((resourceId) => ({ resourceId })),
    ),
    { kind: 'resourceLink', id: 'bl1', resourceId: 'tarek-core' },
  ];

  it('compares them by the pages listed, so a clean import reads no differences, and finds a changed one', async () => {
    const specs = pageSpecs();
    specs.push({ id: 'navm', parentId: 'chars', name: '[NAV] Mehrana al-Khalid' });
    const bio = specs.find((s) => s.id === 'bio')!;
    // A canon page (an entity), the generated chronology (the view), a [NAV] page of one subject (its entity) and a
    // page the snapshots do not hold (not imported, so not expected in the wiki).
    bio.docs = [
      { id: 'd-bio', name: 'Main', blocks: blocksWith(['tarek-core', 'chrono', 'navm', 'nowhere']) },
    ];
    const f = buildFixture({ specs });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    expect(r.collections.converted).toBe(1);
    const clean = await shadowCompare(svc, f.world, PROJECT, WIKI);
    expect(clean.collections).toEqual({ compared: 1, matching: 1, differing: [] });
    expect(clean.differing).toEqual([]);
    expect(clean.pages.differing).toBe(0);
    expect(summariseShadow(clean)).toContain(
      'Converted collections, by the pages listed: 1 compared, 1 match, 0 differ.',
    );

    // LegendKeeper's collection gains a page since the import: one difference, naming both lists.
    const changed = {
      ...bio,
      docs: [{ id: 'd-bio', name: 'Main', blocks: blocksWith(['tarek-core', 'chrono', 'navm', 'ashar']) }],
    };
    f.world.addSnapshot('change', Date.UTC(2026, 11, 12, 3), [entryOf(f.world, changed)]);
    const after = await shadowCompare(svc, f.world, PROJECT, WIKI);
    expect(after.collections.compared).toBe(1);
    expect(after.collections.differing).toHaveLength(1);
    const d = after.collections.differing[0]!;
    expect(d).toMatchObject({ document: 'Main', collection: 1 });
    expect(d.legendKeeper).toHaveLength(4);
    expect(d.wiki).toHaveLength(3);
    expect(d.legendKeeper).toContain('Tarek Voss');
    expect(d.legendKeeper).toContain('Kingdom of Ashar');
    expect(after.differing).toEqual([]);
    expect(after.pages.differing).toBe(1);
  });
});
