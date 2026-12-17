/**
 * W5c.2 (ADR 0143): the map import dates a thematic tab as the owner's Source Formatting guide names it, "named for its
 * theme, with a date when it depicts one moment": `<theme> - <date>`, or a date at the end, read by the calendar as a
 * political tab's is. Its features are certain at that moment and "possibly" until the next tab of the same theme, or
 * else until the present (decision 1). A thematic name with no readable date stays undated, and is not a question. The
 * dated thematic tabs are counted and listed in the report. Fixtures only.
 */
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importLkMaps, tabKindOf, themeKey, type MapImportReport } from '../../../src/wiki/maps/lk-import.js';
import { featureStateOf, type FeatureRow } from '../../../src/wiki/maps/model.js';
import { mapView } from '../../../src/wiki/maps/read.js';
import { readDate } from '../../../src/wiki/reader.js';
import { PROJECT } from '../import/fixture.js';
import { importedMapWorld, WIKI, type MapWorld } from './map-world.js';

let w: MapWorld;
let report: MapImportReport;

const feature = (name: string) => {
  const r = w.svc.db
    .prepare<[string], FeatureRow>('SELECT * FROM map_features WHERE name = ? ORDER BY id')
    .all(name);
  expect(r, name).toHaveLength(1);
  return featureStateOf(r[0]!);
};
const band = (tab: string) =>
  w.svc.db
    .prepare<[], FeatureRow>("SELECT * FROM map_features WHERE name = 'Coastal band'")
    .all()
    .map(featureStateOf)
    .find((f) => f.group === tab)!;

beforeAll(async () => {
  w = await importedMapWorld({ themes: true });
  report = await importLkMaps(w.svc, WIKI, w.f.world, PROJECT);
});

afterAll(() => {
  w.svc.close();
  rmSync(w.dir, { recursive: true, force: true });
});

describe('a thematic tab’s name', () => {
  // A stand-in calendar: "4A <year>" reads, and so does a bare number (which a theme's name keeps).
  const reads = (t: string) => /^(4A )?\d+$/u.test(t);

  it('is dated from “<theme> - <date>” or a date at the end, its theme the rest', () => {
    for (const [name, dateText, theme] of [
      ['Civilisation Band - 4A 250', '4A 250', 'Civilisation Band'],
      ['Civilisation Band 4A 350', '4A 350', 'Civilisation Band'],
      ['Civilisation Band — 4A 300', '4A 300', 'Civilisation Band'],
      ['Trade Routes: 4A 320', '4A 320', 'Trade Routes'],
      ['Trade Routes, 4A 330', '4A 330', 'Trade Routes'],
      ['Trade - Routes - 4A 340', '4A 340', 'Trade - Routes'],
      ['Trade Routes - 360', '360', 'Trade Routes'],
    ] as const)
      expect(tabKindOf(name, reads), name).toEqual({ kind: 'thematic', dateText, theme });
  });

  it('stays undated with no readable date, a bare number at the end being part of the theme', () => {
    for (const name of ['Trade Routes', 'Trade Routes 2', 'Harvests - The Long Night', 'Band-4A 300'])
      expect(tabKindOf(name, reads), name).toMatchObject({ kind: 'thematic', dateText: null });
    // The political and geography rules come first, unchanged.
    expect(tabKindOf('Political - 4A 300', reads)).toEqual({ kind: 'political', dateText: '4A 300' });
    expect(tabKindOf('4A 300', reads)).toEqual({ kind: 'political', dateText: '4A 300' });
    expect(tabKindOf('Geography', reads).kind).toBe('geography');
    expect(themeKey('Civilisation  BAND')).toBe(themeKey('civilisation band'));
  });
});

describe('the map import’s dated thematic tabs', () => {
  it('counts and lists them in the report, and asks nothing about an undated one', () => {
    expect(report.tabs).toMatchObject({ total: 10, political: 3, thematic: 6, thematicDated: 3 });
    expect(report.datedThemes).toEqual([
      'Ranalore - Map › Civilisation Band - 4A 250: theme “Civilisation Band”, from 4A 250 until 4A 350',
      'Ranalore - Map › Civilisation Band 4A 350: theme “Civilisation Band”, from 4A 350 until the present',
      'Ranalore - Map › Trade Routes: 4A 320: theme “Trade Routes”, from 4A 320 until the present',
    ]);
    // Only the political tab with no readable date is a question; the political moments are counted as before.
    expect(report.moments).toEqual({ read: 2, questions: 1 });
    expect(report.questions).toEqual(['Ranalore - Map › Political - The Long Night']);
  });

  it('dates their features from the moment until the next tab of the same theme, else until the present', () => {
    const b250 = band('Civilisation Band - 4A 250');
    const b350 = band('Civilisation Band 4A 350');
    expect(b250).toMatchObject({ certainty: 'at_start', meaning: null });
    expect(b250.start?.kind).toBe('year');
    // Its own theme's next tab ends it, not the political tab of 4A 300 nor the trade routes of 4A 320.
    expect(b250.end).toEqual(b350.start);
    expect(b350.end).toBeNull();
    const salt = feature('Salt road');
    expect(salt).toMatchObject({ certainty: 'at_start', end: null });
    expect(salt.start?.kind).toBe('year');
    // Undated themes stay undated.
    for (const name of ['Old road', 'Granary'])
      expect(feature(name), name).toMatchObject({ start: null, end: null, certainty: 'throughout' });
  });

  it('shows them as of a date: certain at the moment, possibly until the next of the theme', () => {
    const map = w.svc.db
      .prepare<[], { uid: string }>(
        "SELECT uid FROM entities WHERE display_name = 'Ranalore - Map' AND type_key = 'map'",
      )
      .get()!.uid;
    const at = (text: string) => mapView(w.svc, WIKI, map, readDate(w.svc, WIKI, text));
    const truth = (text: string, name: string, group: string) =>
      at(text).features.find((f) => f.name === name && f.group === group)?.truth;
    const B250 = 'Civilisation Band - 4A 250';
    const B350 = 'Civilisation Band 4A 350';
    expect(truth('4A 250', 'Coastal band', B250)).toBe('true');
    expect(truth('4A 250', 'Coastal band', B350)).toBe('false');
    expect(truth('4A 300', 'Coastal band', B250)).toBe('possibly');
    expect(truth('4A 350', 'Coastal band', B250)).toBe('false');
    expect(truth('4A 350', 'Coastal band', B350)).toBe('true');
    expect(truth('4A 400', 'Coastal band', B350)).toBe('possibly');
    expect(truth('4A 320', 'Salt road', 'Trade Routes: 4A 320')).toBe('true');
    expect(truth('4A 400', 'Salt road', 'Trade Routes: 4A 320')).toBe('possibly');
    expect(truth('4A 250', 'Old road', 'Trade Routes 2')).toBe('true');
    expect(truth('4A 400', 'Granary', 'Harvests - The Long Night')).toBe('true');
  });
});
