import { rmSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { freshWiki, WIKI } from './helpers.js';
import { mapWorld } from './maps/map-world.js';
import { AGENT as agentLabel, OWNER } from './w5a-tools.js';

const AGENT = { ...agentLabel, principalId: 'fixture-connection' };

it('FB-120 credits the feature’s historical map and the other edited map after the feature is deleted', async () => {
  const { svc, dir } = mapWorld();
  try {
    const q = new Enrichment(svc, WIKI, AGENT.author, 'fixture-connection');
    const maps = svc.db
      .prepare<[], { uid: string }>(
        'SELECT e.uid FROM maps m JOIN entities e ON e.id=m.entity_id WHERE m.deleted=0 ORDER BY m.entity_id LIMIT 2',
      )
      .all();
    const [first, second] = maps.map((m) => m.uid);
    const made = svc.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$event', type: 'event', name: 'Harbour opening' },
      { op: 'create_entity', ref: '$place', type: 'place', name: 'East quay' },
      {
        op: 'add_feature',
        ref: '$region',
        map: first,
        type: 'region',
        name: 'Bay',
        geometry: {
          polygons: [
            [
              [0, 0],
              [4, 0],
              [4, 2],
            ],
          ],
        },
      },
    ]);
    for (const { uid } of maps) q.flag({ entity: uid }, true);
    await dueIndex(svc).drain();
    const holds = q.next({ type: 'map', limit: 20 }).entities;
    q.flag({ entity: made.refs.$event! }, true);
    await dueIndex(svc).drain();
    const event = q.next({ type: 'event', limit: 1 }).entities[0]!;
    expect(event.entity).toBe(made.refs.$event);
    const { revision } = svc.edit(WIKI, AGENT, [
      { op: 'change_feature', feature: made.refs.$region, name: 'East bay' },
      { op: 'change_map', map: second, places: [made.refs.$place] },
    ]);
    svc.edit(WIKI, OWNER, [{ op: 'delete_feature', feature: made.refs.$region }]);
    for (const uid of [first, second]) {
      const h = holds.find((h) => h.entity === uid)!;
      expect(h).toBeDefined();
      await q.record({ ...h, outcome: 'enriched', revisions: [revision] });
    }
    expect(() => q.record({ ...event, outcome: 'enriched', revisions: [revision] })).toThrow(/did not touch/);
  } finally {
    svc.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('FB-081 credits a point-only creation and wording edit on a life to its person', async () => {
  const svc = freshWiki();
  const q = new Enrichment(svc, WIKI, AGENT.author, 'fixture-connection');
  const { refs } = svc.edit(WIKI, OWNER, [
    { op: 'create_entity', type: 'character', name: 'River', firstLife: '$life' },
  ]);
  await dueIndex(svc).drain();
  const h = q.next({ type: 'character' }).entities[0]!;
  const made = svc.edit(WIKI, AGENT, [
    { op: 'record_point', entity: refs.$life, text: 'When was the crossing?', ref: '$point' },
  ]);
  const edit = svc.edit(WIKI, AGENT, [{ op: 'edit_point', point: made.refs.$point, text: 'Which spring?' }]);
  // Old journals retain the creation operation even without a point guard.
  svc.db
    .prepare("UPDATE side_effects SET do_stmt=json_remove(do_stmt,'$.guard') WHERE revision_id=?")
    .run(svc.revisionOf(WIKI, made.revision).id);
  const other = new Enrichment(svc, WIKI, AGENT.author, 'other-connection');
  expect(() => other.record({ ...h, outcome: 'enriched', revisions: [made.revision] })).toThrow(
    /another connection/,
  );
  await q.record({ ...h, outcome: 'enriched', revisions: [made.revision, edit.revision] });
});

it('does not credit a point to the survivor it moved to after the cited revision', async () => {
  const svc = freshWiki();
  const q = new Enrichment(svc, WIKI, AGENT.author, 'fixture-connection');
  const { refs } = svc.edit(WIKI, OWNER, [
    { op: 'create_entity', type: 'place', name: 'Bay', ref: '$old' },
    { op: 'create_entity', type: 'place', name: 'Cape', ref: '$new' },
  ]);
  await dueIndex(svc).drain();
  const h = q.next({ type: 'place' }).entities.find((h) => h.entity === refs.$new)!;
  const made = svc.edit(WIKI, AGENT, [{ op: 'record_point', entity: refs.$old, text: 'When?' }]);
  svc.edit(WIKI, OWNER, [{ op: 'merge_entities', from: refs.$old, into: refs.$new }]);
  expect(() => q.record({ ...h, outcome: 'enriched', revisions: [made.revision] })).toThrow(/did not touch/);
});

it('keeps a point on a reassigned life with its historical person', async () => {
  const svc = freshWiki();
  const q = new Enrichment(svc, WIKI, AGENT.author, AGENT.principalId);
  const { refs } = svc.edit(WIKI, OWNER, [
    { op: 'create_entity', type: 'character', name: 'River', ref: '$old', firstLife: '$first' },
    { op: 'create_entity', type: 'incarnation', name: 'River Reborn', person: '$old', ref: '$life' },
    { op: 'create_entity', type: 'character', name: 'Ash', ref: '$new', firstLife: '$other' },
  ]);
  await dueIndex(svc).drain();
  const h = q.next({ type: 'character' }).entities.find((p) => p.entity === refs.$new)!;
  const { revision } = svc.edit(WIKI, AGENT, [{ op: 'record_point', entity: refs.$life, text: 'When?' }]);
  svc.edit(WIKI, OWNER, [{ op: 'merge_entities', from: refs.$old, into: refs.$new }]);
  expect(svc.store.entity(refs.$life!).person_id).toBe(svc.store.entity(refs.$new!).id);
  expect(() => q.record({ ...h, outcome: 'enriched', revisions: [revision] })).toThrow(/did not touch/);
});
