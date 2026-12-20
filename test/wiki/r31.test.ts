import { mapWorld } from './maps/map-world.js';
import { afterEach, expect, it } from 'vitest';
import { freshWiki, day, WIKI } from './helpers.js';
import { AGENT, OWNER } from './w5a-tools.js';
import { onWikiChange, type WikiChange } from '../../src/wiki/events.js';
import { describeChange } from '../../src/wiki/wording.js';
import { RevisionScope } from '../../src/wiki/scope.js';

const start = day(5400, 'jan', 4);
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const off: (() => void)[] = [];
afterEach(() => {
  for (const f of off.splice(0)) f();
});
function setup() {
  const svc = freshWiki();
  const events: WikiChange[] = [];
  off.push(onWikiChange((c) => events.push(c)));
  const edit = (...ops: unknown[]) => svc.edit(WIKI, AGENT, ops);
  const r = edit(
    { op: 'create_entity', type: 'place', name: 'Red Mesa', ref: '$e' },
    { op: 'create_document', entity: '$e', name: 'Core', ref: '$d' },
    { op: 'insert_block', document: '$d', ref: '$a', content: p('Old passage') },
    { op: 'insert_block', document: '$d', ref: '$b', content: p('Another passage') },
  ).refs;
  return { svc, events, edit, e: r.$e!, d: r.$d!, a: r.$a!, b: r.$b! };
}
it('FB-076 dates the existing name in place for set_fact and rename, also with an imported bound', () => {
  const { svc, e, edit } = setup();
  const fact = svc.entity(WIKI, e).names[0]!.fact;
  const rev = edit({
    op: 'set_fact',
    subject: e,
    property: 'name',
    value: { text: 'Red Mesa' },
    start,
    ref: '$n',
  });
  expect(rev.refs.$n).toBe(fact);
  expect(svc.entity(WIKI, e).names).toHaveLength(1);
  svc.revert(WIKI, rev.revision, OWNER);
  edit({ op: 'set_fact', fact, start: { kind: 'unknown', by: day(5500, 'jan', 2) } });
  edit({ op: 'rename_entity', entity: e, name: 'Red Mesa', start });
  expect(svc.entity(WIKI, e).names).toHaveLength(1);
  expect(svc.store.factState(svc.store.fact(fact)).start).toEqual(start);
});
it('FB-079 an unknown start never gets a bound later than this name’s end', () => {
  const { svc, e, edit } = setup();
  const fact = svc.entity(WIKI, e).names[0]!.fact;
  edit({
    op: 'set_fact',
    fact,
    start: { kind: 'unknown', by: day(5500, 'jan', 2) },
    end: { kind: 'unknown', by: start },
  });
  const name = svc.entity(WIKI, e).names[0]!;
  expect(name.start).toBe(name.end);
  expect(name.start).toContain('unknown (by');
});
it('FB-083 describes the role before and after', () => {
  const { svc, e } = setup();
  const before = {
    ...svc.store.factState(svc.store.fact(svc.entity(WIKI, e).names[0]!.fact)),
    property: 'participant',
    value: { kind: 'entity' as const, entity: e },
  };
  expect(
    describeChange(
      { kind: 'fact', uid: 'f_test', before, after: { ...before, role: 'founded' } },
      svc.sayer(svc.wiki(WIKI).id),
    ),
  ).toContain('role: none → founded');
});
it('reports only ids, groups by document and subject, including moves, deletions and Revert', async () => {
  const { svc, events, e, d, a, b, edit } = setup();
  expect(events).toHaveLength(0);
  await Promise.resolve();
  expect(events[0]?.scope).toMatchObject({
    owned: [[e, d]],
    inserted: [
      [d, a],
      [d, b],
    ],
    names: [e],
  });
  expect(JSON.stringify(events)).not.toContain('passage');
  edit({ op: 'edit_block', block: a, content: p('Changed') }, { op: 'move_block', block: b, before: a });
  await Promise.resolve();
  expect(events.at(-1)?.scope).toMatchObject({ changed: [[d, a]], moved: [[d, b]] });
  const rev = edit({ op: 'delete_block', block: b });
  await Promise.resolve();
  expect(events.at(-1)?.scope?.deleted).toEqual([[d, b]]);
  svc.revert(WIKI, rev.revision, OWNER);
  await Promise.resolve();
  expect(events.at(-1)).toMatchObject({ change: 'reverted', scope: { inserted: [[d, b]] } });
  const name = edit(
    { op: 'rename_entity', entity: e, name: 'New Mesa', start },
    { op: 'record_point', entity: e, text: 'When?', ref: '$p' },
    { op: 'update_document', document: d, name: 'People' },
  );
  await Promise.resolve();
  expect(events.at(-1)?.scope).toMatchObject({
    pages: [e],
    tabs: [d],
    points: [name.refs.$p],
    renamed: [e],
    names: [e],
  });
  await Promise.resolve();
  expect(events.at(-1)?.scope?.facts).toContainEqual([e, svc.entity(WIKI, e).names[0]!.fact]);
});
it('scopes merges, restoration and deletion', async () => {
  const { svc, events, e, edit } = setup();
  const from = edit({ op: 'create_entity', type: 'place', name: 'Dark Straight', ref: '$s' }).refs.$s!;
  const rev = edit({ op: 'merge_entities', from, into: e });
  await Promise.resolve();
  expect(events.at(-1)?.scope?.gone).toEqual([[from, e]]);
  svc.revert(WIKI, rev.revision, OWNER);
  await Promise.resolve();
  expect(events.at(-1)?.scope?.restored).toContain(from);
  edit({ op: 'delete_entity', entity: from });
  await Promise.resolve();
  expect(events.at(-1)?.scope?.gone).toEqual([[from, null]]);
});
it('caps each kind independently and ignores repeated ids', () => {
  const scope = new RevisionScope(freshWiki().store);
  for (let i = 0; i <= 500; i++) {
    scope.add('entities', 'e_' + i);
    scope.add('documents', 'd_1');
    scope.pair('changed', 'd_1', 'b_' + i);
  }
  expect(scope.result).toEqual({ entities: 'many', documents: ['d_1'], changed: 'many' });
});

it('captures real map, feature, depiction, type, collection and timeline writes and their inverses', async () => {
  const { svc } = mapWorld();
  try {
    const events: WikiChange[] = [];
    off.push(onWikiChange((c) => events.push(c)));
    const img = svc.db
      .prepare<[], { uid: string }>("SELECT uid FROM entities WHERE type_key='image' AND deleted=0 LIMIT 1")
      .get()!.uid;
    const rev = svc.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'place', ref: '$e', name: 'Amber Reef' },
      { op: 'create_entity', type: 'map', ref: '$m', name: 'Amber Reef Chart', distinct: true },
      { op: 'create_map', map: '$m', image: img, place: '$e' },
      {
        op: 'add_feature',
        map: '$m',
        ref: '$pin',
        name: 'Harbour',
        type: 'pin',
        geometry: { point: [5, 10] },
      },
      { op: 'set_fact', subject: img, property: 'depicts', value: { entity: '$e' } },
      { op: 'add_type', key: 'vessel_class', label: 'Vessel class', about: 'A class of ships.' },
      { op: 'create_collection', ref: '$c', title: 'Islands', list: [{ entity: '$e' }] },
      { op: 'create_timeline', ref: '$t', title: 'By sea', lanes: [{ kind: 'entity', entity: '$e' }] },
    ]);
    const r = rev.refs;
    svc.revert(WIKI, rev.revision, OWNER);
    await Promise.resolve();
    expect(events).toHaveLength(2);
    for (const { scope } of events) {
      expect(scope?.images).toContain(img);
      expect(scope?.depictions).toContainEqual([img, r.$e]);
      expect(scope?.features).toContainEqual([r.$m, r.$pin]);
      expect(scope?.maps).toContain(r.$m);
      expect(scope?.types).toContain('vessel_class');
      expect(scope?.collections).toContain(r.$c);
      expect(scope?.timelines).toContain(r.$t);
    }
  } finally {
    svc.close();
  }
});
it('groups questions with the owner of their passage, and descriptions with their entity', async () => {
  const { e, a, edit, events } = setup();
  const r = edit(
    { op: 'open_question', ref: '$q', text: 'Where?', items: [a] },
    { op: 'create_document', description: true, entity: e, name: 'Description', ref: '$description' },
    { op: 'insert_block', document: '$description', content: p('A plateau.') },
  ).refs;
  await Promise.resolve();
  expect(events.at(-1)?.scope).toMatchObject({ questions: [r.$q], pages: [e], descriptions: [e] });
});
