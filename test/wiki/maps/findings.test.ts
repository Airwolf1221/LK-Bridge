/**
 * W5c.2 (ADR 0143): the `map` finding, on the imported fixture map world. A feature that disagrees with the facts at
 * its own moment: (a) a polity's region when the polity did not exist; (b) a place's pin inside a polity's control
 * region when the place's own dated facts name another; (c) a control region when the polity's own dated facts put it
 * under another's control. Raised live and by the once-only pass (after the map import is recorded); undated facts
 * raise nothing; a fix resolves it; a dismissed one is never raised again; the fixture as imported raises none.
 */
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAP_IMPORT, importLkMaps } from '../../../src/wiki/maps/lk-import.js';
import { MAP_FINDINGS, runMapFindingsPass } from '../../../src/wiki/maps/findings.js';
import { cleanTextDate } from '../../../src/wiki/import/dates.js';
import { PROJECT } from '../import/fixture.js';
import { importedMapWorld, WIKI, type MapWorld } from './map-world.js';

let w: MapWorld;
const OWNER = { author: 'owner' } as const;
const uidOf = (name: string) =>
  w.svc.db
    .prepare<[string], { uid: string }>('SELECT uid FROM entities WHERE display_name = ? AND deleted = 0')
    .get(name)!.uid;
const spec = (t: string) => cleanTextDate(w.svc.calendar(WIKI), t)!;
const open = () =>
  w.svc.db
    .prepare<[], { key: string; text: string; details: string }>(
      "SELECT key, text, details FROM findings WHERE kind = 'map' AND state = 'open' ORDER BY key",
    )
    .all();
const square = (x: number, y: number, s: number) => ({
  polygons: [
    [
      [x, y],
      [x + s, y],
      [x + s, y + s],
      [x, y + s],
    ],
  ],
});

beforeAll(async () => {
  w = await importedMapWorld();
  await importLkMaps(w.svc, WIKI, w.f.world, PROJECT);
});
afterAll(() => {
  w.svc.close();
  rmSync(w.dir, { recursive: true, force: true });
});

describe('the map finding', () => {
  it('raises nothing on the fixture as imported: the once-only pass waits for the import, then runs once', () => {
    expect(runMapFindingsPass(w.svc, MAP_IMPORT)).toBeNull();
    w.svc.db
      .prepare("INSERT INTO wiki_upgrades (name, applied_at, report) VALUES (?, 0, '[]')")
      .run(MAP_IMPORT);
    const r = runMapFindingsPass(w.svc, MAP_IMPORT)!;
    expect(r).toMatchObject({ wikis: 1, raised: 0, cases: { a: 0, b: 0, c: 0 } });
    expect(w.svc.db.prepare('SELECT name FROM wiki_upgrades WHERE name = ?').get(MAP_FINDINGS)).toBeTruthy();
    expect(runMapFindingsPass(w.svc, MAP_IMPORT)).toBeNull();
  });

  it('finds each case live, at the feature’s own moment, from dated facts only', () => {
    const map = uidOf('Ranalore - Map');
    const ashar = uidOf('Kingdom of Ashar');
    const r = w.svc.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$free', type: 'polity', name: 'The Free Port' },
      { op: 'create_entity', ref: '$empire', type: 'polity', name: 'The Old Empire' },
      { op: 'create_entity', ref: '$salt', type: 'place', name: 'Saltmarsh' },
      { op: 'create_entity', ref: '$found', type: 'event', name: 'The Free Port founded' },
      { op: 'set_fact', subject: '$found', property: 'date', value: { date: spec('4A 350') } },
      {
        op: 'set_fact',
        subject: '$found',
        property: 'participant',
        role: 'founded',
        value: { entity: '$free' },
      },
      // c: Ashar under the Old Empire's control around 4A 330 (none of the imported regions starts then).
      {
        op: 'set_fact',
        subject: ashar,
        property: 'controlled_by',
        value: { entity: '$empire' },
        start: spec('4A 320'),
        end: spec('4A 340'),
      },
      // b: Saltmarsh under the Free Port's control then (dated), never Ashar's.
      {
        op: 'set_fact',
        subject: '$salt',
        property: 'controlled_by',
        value: { entity: '$free' },
        start: spec('4A 320'),
        end: spec('4A 345'),
      },
      // An undated fact raises nothing.
      { op: 'set_fact', subject: '$salt', property: 'sovereign', value: { entity: '$empire' } },
      {
        op: 'add_feature',
        ref: '$held',
        map,
        type: 'region',
        name: 'Ashar’s heartland',
        geometry: square(700, 50, 200),
        entity: ashar,
        meaning: 'control',
        start: spec('4A 330'),
        end: spec('4A 400'),
        certainty: 'at_start',
      },
      {
        op: 'add_feature',
        ref: '$pin',
        map,
        type: 'pin',
        name: 'Saltmarsh',
        geometry: { point: [800, 150] },
        entity: '$salt',
      },
      // a: a Free Port region drawn at 4A 300, before its founding (4A 350).
      {
        op: 'add_feature',
        ref: '$early',
        map,
        type: 'region',
        name: 'The Free Port',
        geometry: square(920, 400, 50),
        entity: '$free',
        meaning: 'control',
        start: spec('4A 300'),
        certainty: 'at_start',
      },
    ] as never);
    const kinds = r.findings!.filter((f) => f.kind === 'map').map((f) => f.text);
    expect(kinds).toHaveLength(3);
    expect(kinds).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /the region “The Free Port” shows The Free Port’s control at 4A 300, but The Free Port did not exist then/,
        ),
        expect.stringMatching(
          /Saltmarsh’s pin lies inside “Ashar’s heartland”, Kingdom of Ashar’s control at 4A 330, but Saltmarsh’s own facts name The Free Port then/,
        ),
        expect.stringMatching(
          /“Ashar’s heartland” shows Kingdom of Ashar in control at 4A 330, but Kingdom of Ashar’s own facts put it under the effective control of The Old Empire then/,
        ),
      ]),
    );
    expect(
      open()
        .map((f) => (JSON.parse(f.details) as { case: string }).case)
        .sort(),
    ).toEqual(['a', 'b', 'c']);
  });

  it('resolves when a link or period is fixed, and never raises a dismissed one again', () => {
    const early = w.svc.db
      .prepare<[], { uid: string; version: number }>(
        "SELECT uid, version FROM map_features WHERE name = 'The Free Port'",
      )
      .get()!;
    // Fixing its period (the agent's kind of fix): drawn from 4A 360, after the founding.
    const fixed = w.svc.edit(WIKI, { author: 'agent:test', tool: 'wiki_map' }, [
      { op: 'change_feature', feature: early.uid, version: early.version, start: spec('4A 360') },
    ] as never);
    expect(fixed.findings?.filter((f) => f.kind === 'map') ?? []).toEqual([]);
    expect(
      open()
        .map((f) => (JSON.parse(f.details) as { case: string }).case)
        .sort(),
    ).toEqual(['b', 'c']);
    // Dismissed, then the region touched again: not raised again.
    const c = w.svc.db
      .prepare<[], { uid: string }>(
        "SELECT uid FROM findings WHERE kind = 'map' AND state = 'open' AND key LIKE 'map:c:%'",
      )
      .get()!;
    w.svc.dismissFinding(WIKI, c.uid, 'The owner: the map is right; the facts will follow.');
    const held = w.svc.db
      .prepare<[], { uid: string; version: number }>(
        "SELECT uid, version FROM map_features WHERE name = 'Ashar’s heartland'",
      )
      .get()!;
    w.svc.edit(WIKI, OWNER, [
      { op: 'change_feature', feature: held.uid, version: held.version, name: 'Ashar heartland' },
    ] as never);
    expect(open().map((f) => (JSON.parse(f.details) as { case: string }).case)).toEqual(['b']);
  });
});
