/**
 * W2b (ADR 0108), part 4: the import's refinements on the fixture world (no live system). Each refinement has its own
 * case here (Age clipping has its own file, age-year.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { runImport } from '../../../src/wiki/import/importer.js';
import { detailLines } from '../../../src/wiki/import/report.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, pageSpecs, type PageSpec } from './fixture.js';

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
    expect(r.facts.identityCopies.disagree).toEqual([
      {
        page: '[BSRC] Mehrana al-Khalid & Tarek Voss - Relationship',
        key: 'Family / Surname',
        value: 'al-Qasim',
        participants: [
          { participant: 'Mehrana al-Khalid', values: [] },
          { participant: 'Tarek Voss', values: [] },
        ],
      },
    ]);
    expect(r.facts.unmapped.filter((u) => u.page.endsWith('Relationship'))).toEqual([]);
    expect(detailLines(r).join('\n')).toMatch(/Identity copies on relationship pages \(2; .*\): dropped as duplicates .*; 1 disagree/);
  });
});

const coll = (id: string, title: string, items: { resourceId: string; documentId?: string }[]) => ({
  kind: 'resourceCollection',
  id,
  title,
  items: items.map((i, n) => ({ id: `${id}${n}`, rank: String.fromCharCode(97 + n), ...i })),
});
const SIDEBAR_RULES = { sidebar: { property: 'PROPERTIES', dependencies: 'Dependencies', related: 'Related Sources' } };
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
        blocks: [para('cv1', t('Her reign is set out in '), mention('chrono', 'the Fifth Age chronology'), t('.'))],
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
    const block = svc.document(m.documents.find((d) => d.name === 'Character Core' || d.name === 'Main')!.uid).blocks[0]!;
    expect(block.content).toMatchObject({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Her reign is set out in ' },
        { type: 'text', text: 'the Fifth Age chronology', href: 'wiki:view/chronology' },
        { type: 'text', text: '.' },
      ],
    });
    expect(svc.links(WIKI, m.uid).outgoing).toEqual(
      expect.arrayContaining([{ rel: 'related', view: { name: 'chronology', href: 'wiki:view/chronology' } }]),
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
