/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers */
/**
 * W3b amendment (ADR 0114; the owner's trial, 14 December): no imported place had a contained_in fact, so the
 * generated geography tree (design 4A) would be empty. The import now derives physical containment from where a place
 * page sat in LegendKeeper:
 *
 *   [INDEX] Mehrana                         a continent (a place)
 *   ├─ [BSRC] Mehrana - Continent
 *   ├─ [INDEX] Mehrana Regions              its Regions folder (an index of its own): passed through
 *   │  └─ [INDEX] Shahrastan Basin          → contained in Mehrana
 *   │     ├─ [BSRC] Shahrastan Basin - Region
 *   │     └─ [BSRC] Tell Abyad - Settlement → contained in Shahrastan Basin (under another place's index)
 *   ├─ [INDEX] Mehrana Settlements & Locations
 *   │  └─ [BSRC] Qasr al-Nur - Settlement   → contained in Mehrana
 *   ├─ [BSRC] Sirr Oasis - Settlement       its sidebar says Region: Shahrastan Basin (given: left as it is)
 *   └─ [INDEX] Devlet-i Aliyye-i Mehraniye  a polity
 *      └─ [BSRC] Eski Saray - Settlement    → nothing: a polity's index gives neither containment nor control
 *
 * Every derived fact is undated, as every imported fact is.
 */
import { describe, expect, it } from 'vitest';
import { IMPORT_VERSION, runImport } from '../../../src/wiki/import/importer.js';
import { summarise } from '../../../src/wiki/import/report.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, type PageSpec } from './fixture.js';

const WIKI = 'arkona';
const t = (text: string) => ({ text });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
const p = (id: string, ...content: unknown[]) => ({ id, kind: 'paragraph', content });
const m = (resourceId: string, text: string) => ({ mention: { resourceId, text } });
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
      { category: 'Polity', types: [{ name: 'Polity Reference', role: 'Polity' }] },
      {
        category: 'Place',
        types: [
          { name: 'Continent Reference', role: 'Continent' },
          { name: 'Region Reference', role: 'Region' },
          { name: 'Settlement Reference', role: 'Settlement' },
        ],
      },
    ],
  },
  owners: {
    types: [
      { name: 'Place', primary: 'Place', specialist: ['Continent', 'Region', 'Settlement', 'Divine Realm'] },
      { name: 'Polity', primary: 'Polity', specialist: [] },
    ],
  },
};

const specs = (): PageSpec[] => [
  { id: 'root', parentId: null, name: 'AI REPOSITORY' },
  index('places', 'root', 'Places'),
  index('meh', 'places', 'Mehrana'),
  page('meh-c', 'meh', '[BSRC] Mehrana - Continent', 'Continent Reference', 'Mehrana'),
  index('meh-reg', 'meh', 'Mehrana Regions'),
  index('shah', 'meh-reg', 'Shahrastan Basin'),
  page('shah-r', 'shah', '[BSRC] Shahrastan Basin - Region', 'Region Reference', 'Shahrastan Basin'),
  page('tell', 'shah', '[BSRC] Tell Abyad - Settlement', 'Settlement Reference', 'Tell Abyad'),
  index('meh-set', 'meh', 'Mehrana Settlements & Locations'),
  page('qasr', 'meh-set', '[BSRC] Qasr al-Nur - Settlement', 'Settlement Reference', 'Qasr al-Nur'),
  page('sirr', 'meh', '[BSRC] Sirr Oasis - Settlement', 'Settlement Reference', 'Sirr Oasis', [
    row('c', 'Region', m('shah', 'Shahrastan Basin')),
  ]),
  index('dev', 'meh', 'Devlet-i Aliyye-i Mehraniye'),
  page(
    'dev-p',
    'dev',
    '[BSRC] Devlet-i Aliyye-i Mehraniye - Polity Reference',
    'Polity Reference',
    'Devlet-i Aliyye-i Mehraniye',
  ),
  page('eski', 'dev', '[BSRC] Eski Saray - Settlement', 'Settlement Reference', 'Eski Saray'),
];

describe('containment for places from the LegendKeeper hierarchy', () => {
  it('derives contained_in from a place’s index or Regions / Settlements & Locations folder, undated; never under a polity', async () => {
    const f = buildFixture({ specs: specs(), rules: RULES });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, guard: false });
    expect(IMPORT_VERSION).toBe('w3b-1');
    const within = (name: string) =>
      svc.db
        .prepare<
          [string],
          { name: string; start_date: string | null; end_date: string | null; note: string | null }
        >(
          `SELECT c.display_name AS name, f.start_date, f.end_date, f.note FROM facts f
             JOIN entities e ON e.id = f.subject_id JOIN entities c ON c.id = f.value_entity
            WHERE e.display_name = ? AND f.property = 'contained_in' AND f.deleted = 0`,
        )
        .all(name);
    expect(within('Shahrastan Basin').map((x) => x.name)).toEqual(['Mehrana']);
    expect(within('Tell Abyad').map((x) => x.name)).toEqual(['Shahrastan Basin']);
    expect(within('Qasr al-Nur').map((x) => x.name)).toEqual(['Mehrana']);
    expect(within('Sirr Oasis').map((x) => x.name)).toEqual(['Shahrastan Basin']);
    expect(within('Eski Saray')).toEqual([]);
    expect(within('Mehrana')).toEqual([]);
    // Undated: no end, and the note says where it came from.
    const derived = within('Tell Abyad')[0]!;
    expect(derived.end_date).toBeNull();
    expect(derived.note).toMatch(/imported without dates; from the LegendKeeper hierarchy/);
    // Nothing about control or sovereignty.
    expect(
      svc.db
        .prepare(
          "SELECT COUNT(*) AS n FROM facts WHERE property IN ('controlled_by', 'sovereign') AND deleted = 0",
        )
        .get(),
    ).toEqual({ n: 0 });
    expect(r.containment).toEqual({
      derived: 3,
      given: 1,
      examples: expect.arrayContaining([
        'Shahrastan Basin in Mehrana',
        'Tell Abyad in Shahrastan Basin',
        'Qasr al-Nur in Mehrana',
      ]),
    });
    expect(summarise(r)).toMatch(
      /Containment from the LegendKeeper hierarchy: 3 places contained_in .*; 1 already said by their own sidebar/,
    );

    // A re-import changes nothing.
    const again = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, guard: false });
    expect(again.failures).toEqual([]);
    expect(within('Tell Abyad')).toHaveLength(1);
    svc.close();
  });
});
