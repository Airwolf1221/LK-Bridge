import { loadMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { WikiService } from '../../src/wiki/service.js';
import { processActivities } from '../../src/observability/watchdog.js';
import { Sweeps } from '../../src/wiki/sweep.js';
import { dueIndex, computePages, summary } from '../../src/wiki/enrichment-due.js';
import { expect, it, vi } from 'vitest';
import { WIKI_DASHES } from '../../src/wiki/dash-repair.js';
import { Dashes } from '../../src/wiki/dashes.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { onWikiChange, type WikiChange } from '../../src/wiki/events.js';
import { clearInferences, ENRICHMENT_INFERRED, inferences } from '../../src/wiki/enrichment-inference.js';
import {
  ENRICHMENT_CHECKS_REDERIVED,
  ENRICHMENT_CHECKS_REAL_CHANGES,
  ENRICHMENT_RUN_CHECKS_CLOSED,
} from '../../src/wiki/enrichment-rederive.js';
import { EVENT_CATEGORIES, runUpgrades } from '../../src/wiki/upgrades.js';
import { ARKONA_CALENDAR, day, freshWiki, importTypedWiki, WIKI } from './helpers.js';
import { AGENT, OWNER, toolsOf, call } from './w5a-tools.js';
const verifiedAgent = { ...AGENT, principalId: 'grant_1' };
const make = (ref: string, name: string, type = 'place') => ({ op: 'create_entity', type, name, ref });
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (entity: string, name = 'Notes') => ({ op: 'create_document', entity, name });
const prose = (entity: string, name = 'Notes') => [
  { ...doc(entity, name), ref: '$prose' },
  { op: 'insert_block', document: '$prose', content: paragraph('The harbour opened in spring.') },
];
const write = (block: string, text: string) => ({ op: 'edit_block', block, content: paragraph(text) });
function world() {
  const svc = freshWiki();
  const refs = svc.edit(WIKI, OWNER, [
    make('$a', 'Arch'),
    make('$b', 'Bay'),
    make('$c', 'Cape'),
    { ...doc('$a'), ref: '$ad' },
    { ...doc('$b'), ref: '$bd' },
    {
      op: 'insert_block',
      document: '$ad',
      ref: '$ab',
      content: {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Overlooks ' },
          { type: 'mention', entity: '$b', words: 'Bay' },
        ],
      },
    },
    { op: 'insert_block', document: '$bd', ref: '$bb', content: paragraph('It has a lighthouse.') },
    { op: 'set_link', from: '$c', rel: 'depends_on', document: '$bd' },
  ]).refs;
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  return { svc, q, a: refs.$a!, b: refs.$b!, c: refs.$c!, bb: refs.$bb! };
}
// Compare every stored reason with a full pass over the same fixture.
async function settle(q: Enrichment) {
  await dueIndex(q.svc).drain();
  const wiki = q.svc.wiki(q.wiki).id;
  const ids = q.svc.db
    .prepare<[number], { id: number }>('SELECT id FROM entities WHERE wiki_id=?')
    .all(wiki)
    .map((r) => r.id);
  const expected = computePages(q.svc, wiki, ids).map(summary);
  for (const type of new Set(expected.map((p) => p.type))) {
    const pages = expected.filter((p) => p.type === type);
    const actual = q.list(
      type,
      pages.map((p) => p.entity),
    ).pages;
    const { inProgress } = q.status(type);
    expect(actual).toEqual(
      pages.map((p) => {
        const hold = inProgress.find((h) => h.entity === p.entity);
        return hold ? { ...p, ...hold, state: 'inProgress' } : p;
      }),
    );
    expect(q.status(type).total).toBe(pages.length);
  }
}
async function finish(q: Enrichment, type = 'place') {
  await settle(q);
  for (const h of q.next({ type, limit: 20 }).entities)
    await q.record({ handout: h.handout, outcome: 'enriched' });
}

it('credits the latest workstream across a circle in either order, even after close and rebuild', async () => {
  const { svc, q, a, b, c, bb } = world();
  await settle(q);
  const workstream = svc.workstream(WIKI, 'Coast', AGENT.author);
  const author = { ...AGENT, workstream };
  const [subject, neighbour, other] = q.next({ type: 'place', workstream }).entities;
  await q.record({ ...subject!, outcome: 'enriched' });
  svc.edit(WIKI, author, [write(bb, 'The light shines north.')]);
  await settle(q);
  expect(q.detail(a).state).toBe('enriched');
  await q.record({ ...neighbour!, outcome: 'enriched' });
  await q.record({ ...other!, outcome: 'enriched' });
  svc.edit(WIKI, author, prose(a, 'Shore'));
  svc.edit(WIKI, author, [write(bb, 'The light shines south.')]);
  svc.changeWorkstream(WIKI, workstream, { action: 'close', summary: 'Done.' }, AGENT.author);
  await settle(q);
  expect(q.status('place').states.enriched).toBe(3);
  q.flag({ entity: c }, true);
  await settle(q);
  // Simulate the previous calculator's stored reasons.
  svc.db
    .prepare("UPDATE enrichment_due SET state='due',priority=4,mask=16,reasons=? WHERE uid IN (?,?)")
    .run(JSON.stringify([{ kind: 'own', revisions: ['old'], revision: 'old' }]), a, b);
  const log = { info: vi.fn(), warn: vi.fn() };
  await dueIndex(svc).rebuild(log);
  expect(log.info).toHaveBeenCalledWith(
    expect.objectContaining({ noLongerDue: 2 }),
    expect.stringContaining('rebuilt'),
  );
  expect(q.status('place').due).toBe(1);
  expect(q.detail(c).reasons).toMatchObject([{ kind: 'owner' }]);
  await dueIndex(svc).rebuild(log);
  expect(log.info).toHaveBeenLastCalledWith(
    expect.objectContaining({ noLongerDue: 0 }),
    expect.stringContaining('rebuilt'),
  );
});

it('excludes sweep fixes and limits enrichment runs to word changes mentioning the checked page', async () => {
  const { svc, q, a, b, bb } = world();
  const workstream = svc.workstream(WIKI, 'Coast', AGENT.author);
  const other = svc.workstream(WIKI, 'Ports', AGENT.author);
  await settle(q);
  for (const h of q.next({ type: 'place', workstream }).entities)
    await q.record({ ...h, outcome: 'enriched' });
  const sweep = new Sweeps(svc, WIKI, AGENT.author);
  const { run } = sweep.next({ cap: 10 });
  const edit = (author: { author: string; workstream?: string }, text: string) =>
    svc.edit(WIKI, author, [write(bb, text)]).revision;
  const fix = edit({ ...AGENT, workstream }, 'A sweep fix.');
  await settle(q);
  expect(q.detail(a).state).toBe('enriched');
  sweep.record({ run, entity: b, outcome: 'fixed', revisions: [fix] });
  await settle(q);
  expect(q.detail(a).checks).toEqual([]);
  const revisions = [
    edit({ ...AGENT, workstream: other }, 'Another run.'),
    edit(AGENT, 'Between runs.'),
    edit({ ...OWNER, workstream }, 'An owner edit.'),
  ];
  const last = edit({ ...AGENT, workstream }, 'Same run.');
  await settle(q);
  // Deliberate change (21 December rules): the last edit is an enrichment
  // run's word change to Bay's block, which mentions neither Arch nor its
  // names, so it no longer creates a check on Arch. The other run's edit is
  // an ordinary chat's (its workstream is no enrichment run), the agent's
  // own edit is ordinary, and the owner's edit keeps the old rule.
  expect(q.detail(a).checks).toMatchObject([{ revisions }]);
  expect(q.detail(a).checks[0]!.revisions).not.toContain(last);
  expect(q.detail(b).reasons).toMatchObject([{ kind: 'own', revisions: revisions.slice(0, 2) }]);
});

it('shows the connection and expiry instead of due through intervening edits until record or expiry', async () => {
  const { svc, q, a, bb } = world();
  await finish(q);
  q.flag({ entity: a }, true);
  await settle(q);
  const { entities, expires } = q.next({ type: 'place' });
  svc.edit(WIKI, OWNER, [write(bb, 'A new beacon.')]);
  await dueIndex(svc).drain();
  const held = { entity: a, connection: AGENT.author, until: expires };
  expect(q.list('place', [a]).pages[0]).toMatchObject({ ...held, state: 'inProgress' });
  expect(q.detail(a)).toMatchObject({ ...held, state: 'inProgress' });
  expect(q.status('place')).toMatchObject({
    total: 3,
    due: 1,
    states: { inProgress: 1 },
    reasons: { owner: 0 },
    checks: 2,
    inProgress: [held],
  });
  expect(q.overview()).toMatchObject([{ type: 'place', due: 1, checks: 2 }]);
  expect(await q.record({ ...entities[0]!, outcome: 'enriched' })).toMatchObject({
    state: 'enriched',
    reasons: [],
  });
  const batch = q.next({ type: 'place' });
  expect(q.status('place').due).toBe(0);
  vi.spyOn(svc.store, 'now').mockReturnValue(batch.expires);
  expect(q.status('place')).toMatchObject({ due: 1, inProgress: [] });
  expect(q.detail(a).state).toBe('enriched');
});

it('uses the latest attempt’s stream even when the completed baseline is older', async () => {
  const { svc, q, a, bb } = world();
  await finish(q);
  const workstream = svc.workstream(WIKI, 'Second pass', AGENT.author);
  q.flag({ entity: a }, true);
  await settle(q);
  const h = q.next({ type: 'place', workstream }).entities[0]!;
  svc.edit(WIKI, { ...AGENT, workstream }, [write(bb, 'Before the partial record.')]);
  await q.record({ ...h, outcome: 'partly', note: 'Check the shoreline.' });
  svc.edit(WIKI, { ...AGENT, workstream }, [doc(a, 'After the partial record')]);
  await settle(q);
  expect(q.detail(a).reasons.map((r) => r.kind)).toEqual(['owner']);
});

it('does not turn an in-stream retype into a checklist request', async () => {
  const { svc, q, a } = world();
  const workstream = svc.workstream(WIKI, 'Coast', AGENT.author);
  await settle(q);
  const h = q.next({ type: 'place', workstream, limit: 1 }).entities[0]!;
  await q.record({ ...h, outcome: 'enriched' });
  svc.edit(WIKI, { ...AGENT, workstream }, [{ op: 'retype', entity: a, type: 'polity' }]);
  await settle(q);
  expect(q.detail(a).state).toBe('enriched');
});

it('reserves in an immediate transaction and credits only cited edits, even across an older draft applied later', async () => {
  const { svc, q, a, b } = world();
  const early = svc.edit(WIKI, verifiedAgent, [doc(a, 'Before handout')]);
  const draft = svc.openRevision(WIKI, { ...OWNER, principalId: 'other-grant' });
  svc.addOperations(draft, [doc(a, 'From an earlier draft')], { principalId: 'other-grant' });
  await settle(q);
  const h = q.next({ type: 'place', limit: 1 }).entities[0]!;
  expect(h.entity).toBe(a);
  const other = new Enrichment(svc, WIKI, 'someone');
  expect(other.next({ type: 'place' }).entities.map((p) => p.entity)).not.toContain(a);
  expect(() => other.record({ ...h, outcome: 'enriched' })).toThrow(/handout/);
  const edit = svc.edit(WIKI, verifiedAgent, [doc(a, 'Notes from the agent')]);
  svc.apply(draft);
  const elsewhere = svc.edit(WIKI, verifiedAgent, prose(b, 'Other'));
  const pending = svc.openRevision(WIKI, verifiedAgent);
  for (const [revision, reason] of [
    [draft, /another connection/],
    [elsewhere.revision, /did not touch/],
    [pending, /has not been applied/],
    [early.revision, /before or at handout/],
  ] as const)
    expect(() => q.record({ ...h, outcome: 'enriched', revisions: [revision] })).toThrow(reason);
  const result = await q.record({ ...h, outcome: 'enriched', revisions: [edit.revision] });
  expect(result.reasons).toEqual([{ kind: 'own', revision: draft, revisions: [draft] }]);
  expect(q.detail(a).checks).toMatchObject([{ entity: b, revision: elsewhere.revision }]);
  expect(() => q.record({ ...h, outcome: 'enriched' })).toThrow(/handout/);
  const next = q.next({ type: 'place' }).entities[0]!;
  const fix = svc.edit(WIKI, verifiedAgent, [doc(a, 'Second pass')]);
  expect((await q.record({ ...next, outcome: 'enriched', revisions: [fix.revision] })).state).toBe(
    'enriched',
  );
  expect(q.detail(a).history).toHaveLength(2);
  expect(q.next({ type: 'place' }).entities).toHaveLength(0);
  vi.spyOn(svc.store, 'now').mockReturnValue(Date.UTC(2027, 0, 1));
  expect(q.next({ type: 'place' }).entities).toHaveLength(2);
});

it('hands out a compact passage diff, the mentioning passage and no unrelated batch prose', async () => {
  const { svc, q, a, b, c, bb } = world();
  await finish(q);
  const r = svc.edit(WIKI, OWNER, [write(bb, 'It has two lighthouses.'), doc(c, 'Unrelated')]);
  await settle(q);
  const h = q.checks().checks.find((e) => e.entity === a)!;
  expect([h.change]).toMatchObject([
    {
      entity: b,
      revision: r.revision,
      diff: [{ before: 'It has a lighthouse.', after: 'It has two lighthouses.' }],
      passages: [{ text: 'Overlooks Bay' }],
    },
  ]);
  await q.resolve({ ...h, outcome: 'consistent' });
  expect(q.detail(a).checks).toEqual([]);
});

it('walks references in both directions but never cascades', async () => {
  const { svc, q, a, b, c } = world();
  await finish(q);
  svc.edit(WIKI, OWNER, prose(a, 'A change'));
  await settle(q);
  expect(q.detail(b).checks).toMatchObject([{ entity: a }]);
  expect(q.detail(c).reasons).toEqual([]);
  svc.edit(WIKI, OWNER, prose(c));
  await settle(q);
  expect(q.detail(b).checks).toMatchObject([{ entity: a }, { entity: c }]);
  expect(q.detail(a).reasons).toMatchObject([{ kind: 'own' }]);
});

it.each(['event', 'relationship'])(
  'includes a shared %s, co-participants and lives, but no further hop',
  async (type) => {
    const { svc, q, a, b, c } = world();
    const { refs } = svc.edit(WIKI, OWNER, [
      { ...make('$m', 'Mehrana', 'character'), firstLife: '$life' },
      make('$ev', 'Alliance', type),
      { op: 'link', from: '$ev', property: 'participant', to: '$life' },
      { op: 'link', from: '$ev', property: 'participant', to: a },
    ]);
    await finish(q);
    await finish(q, 'character');
    svc.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: refs.$life, property: 'title', value: { text: 'Sultana' } },
    ]);
    await settle(q);
    expect(q.detail(a).checks).toContainEqual(expect.objectContaining({ entity: refs.$m }));
    expect(q.detail(refs.$m!).reasons).toMatchObject([{ kind: 'own' }]);
    expect(q.detail(b).reasons).toEqual([]);
    expect(q.detail(c).reasons).toEqual([]);
    const later = svc.edit(WIKI, OWNER, prose(refs.$ev!));
    await settle(q);
    expect(q.detail(a).checks).toContainEqual(
      expect.objectContaining({ entity: refs.$ev, revision: later.revision }),
    );
  },
);

// FB-145: renamed, and the checklist reason now cites the checklist's words rather than the new field after them: a
// new field no longer makes finished pages due unless asked to, but the handout still names it.
it('keeps independent owner flags, versions and unseen edits open across handout, lists every reason once per page, and names a quiet new field', async () => {
  const { svc, q, a, b } = world();
  await finish(q);
  q.flag({ type: 'place' }, true, 'Maps');
  q.flag({ entity: a }, true, 'Check name');
  q.flag({ type: 'place' }, false);
  await settle(q);
  expect(q.status('place').reasons.owner).toBe(1);
  const h = q.next({ type: 'place' }).entities[0]!;
  q.flag({ type: 'place' }, true, 'Later');
  svc.edit(WIKI, OWNER, [doc(a, 'New'), ...prose(b, 'New')]);
  const r = svc.edit(WIKI, OWNER, [{ op: 'change_type', type: 'place', checklist: '- Check the map' }]);
  svc.edit(WIKI, OWNER, [
    {
      op: 'add_field',
      type: 'place',
      field: { key: 'port', label: 'Port', value: 'text', about: 'A port where ships can dock.' },
    },
  ]);
  expect((await q.record({ ...h, outcome: 'enriched' })).reasons).toMatchObject([
    { kind: 'owner', note: 'Later' },
    { kind: 'own' },
    { kind: 'checklist', revision: r.revision },
  ]);
  await settle(q);
  const next = q.next({ type: 'place' }).entities;
  const page = next.find((p) => p.entity === a)!;
  expect(page).toMatchObject({
    checklistVersion: 2,
    fieldsVersion: 3,
    checklistChanges: { newItems: ['- Check the map'], newFields: [{ key: 'port' }] },
  });
  await q.record({ ...page, outcome: 'enriched' });
  expect(q.detail(a).reasons).toEqual([]);
  expect(q.status('place')).toMatchObject({
    due: 0,
    reserved: 2,
    reasons: { owner: 0, checklist: 0 },
  });
  q.flag({ type: 'place' }, false);
  await settle(q);
  expect(q.status('place').reasons.owner).toBe(0);
});

it('orders flags, never, own, checklist, scopes by workstream, validates outcomes through MCP, and brings a partly done page back with retry (TOOL-5)', async () => {
  const { svc, q, b, c } = world();
  const workstream = svc.workstream(WIKI, 'Coast', AGENT.author);
  await finish(q);
  const d = svc.edit(WIKI, { ...AGENT, workstream }, [make('$d', 'Delta')]).refs.$d!;
  svc.edit(WIKI, OWNER, prose(b, 'Shore'));
  q.flag({ entity: c }, true);
  await settle(q);
  const tools = toolsOf(svc);
  const ask = (args: Record<string, unknown>) => call(tools, 'wiki_enrichment', args);
  expect((await ask({ action: 'status', type: 'place' })).body).toMatchObject({
    due: 3,
    states: { never: 1, due: 2 },
  });
  const batch = q.next({ type: 'place' }).entities;
  expect(batch.map((p) => p.entity)).toEqual([c, d, b]);
  const token = batch[1]!.handout;
  expect((await ask({ action: 'record', handout: token, outcome: 'partly' })).isError).toBe(true);
  expect(
    (await ask({ action: 'record', handout: token, outcome: 'partly', note: 'Check the chart.' })).isError,
  ).toBe(false);
  // TOOL-5: a partly done page waits until something changes, or retry.
  expect((await ask({ action: 'next', workstream })).body).toMatchObject({ entities: [], waiting: 1 });
  expect((await ask({ action: 'next', workstream, retry: true })).body).toMatchObject({
    entities: [
      {
        entity: d,
        reasons: expect.arrayContaining([expect.objectContaining({ kind: 'never' })]) as unknown,
      },
    ],
  });
  const page = batch[0]!;
  expect(() => q.record({ ...page, outcome: 'skipped' })).toThrow(/why/);
  await q.record({ ...page, outcome: 'skipped', note: 'Awaiting a ruling.' });
  expect(q.detail(c).reasons).toMatchObject([{ kind: 'owner' }]);
  expect(q.detail(c).checks).toMatchObject([{ entity: b }]);
});

it('infers only workstream subjects, honours ranges, close times and unfinished hand-offs, clears by page or stream once', async () => {
  const w = importTypedWiki(1, { liveChecks: false });
  const q = new Enrichment(w, WIKI, AGENT.author, 'grant_1');
  const ids = w.edit(WIKI, { ...OWNER, summary: 'Enrichment alone proves nothing' }, [
    make('$a', 'North', 'culture'),
    make('$b', 'South', 'culture'),
    make('$c', 'Kings', 'polity'),
    make('$d', 'Queens', 'polity'),
    make('$e', 'Hall', 'institution'),
    make('$f', 'Gate', 'institution'),
    make('$g', 'River'),
    make('$h', 'Forest'),
    make('$i', 'Lantern', 'artefact'),
    make('$j', 'Spade', 'equipment'),
    make('$k', 'Forest Rite', 'ceremony'),
    make('$l', 'Beast', 'creature'),
    make('$m', 'Fever', 'condition'),
    make('$n', 'Expedition', 'programme'),
    { op: 'set_fact', subject: '$g', property: 'alias', value: { text: 'Old river' } },
    { op: 'set_link', from: '$b', rel: 'related', to: '$g' },
  ]).refs;
  const stream = (name: string) => w.workstream(WIKI, 'Enrichment: ' + name, AGENT.author);
  const close = (uid: string, summary = 'All done.') =>
    w.changeWorkstream(WIKI, uid, { action: 'close', summary }, AGENT.author);
  const type = stream('Cultures');
  const inType = { ...AGENT, workstream: type };
  const stub = w.edit(WIKI, inType, [doc(ids.$a!), doc(ids.$h!), make('$stub', 'A new stub', 'culture')]).refs
    .$stub!;
  const last = w.edit(WIKI, inType, [doc(ids.$a!, 'Second')]);
  close(type);
  const late = w.edit(WIKI, OWNER, [make('$late', 'Later', 'culture')]).refs.$late!;
  const batch = stream('Polities 31 - 40');
  w.edit(WIKI, { ...AGENT, workstream: batch }, [doc(ids.$c!)]);
  close(batch);
  const open = stream('Institutions 02');
  w.edit(WIKI, { ...AGENT, workstream: open }, [doc(ids.$e!)]);
  const one = stream('Old river');
  w.edit(WIKI, { ...AGENT, workstream: one }, [...prose(ids.$g!), doc(ids.$h!, 'Incidental')]);
  close(one);
  close(stream('Artefacts & Equipment'));
  close(stream('All Programmes, Ceremonies, Conditions, and Creatures'));
  close(stream('Places'), 'Forest left undone.');
  const { revision } = w.edit(WIKI, OWNER, [doc(ids.$a!, 'Afterwards')]);
  const pass = () => runUpgrades(w, [ENRICHMENT_INFERRED]);
  const result = pass();
  expect(result[0]!.counts).toEqual({
    enriched: 3,
    covered: 7,
    progress: 1,
    never: 5,
    'culture.covered': 1,
    'culture.enriched': 1,
    'institution.progress': 1,
    'artefact.covered': 1,
    'equipment.covered': 1,
    'programme.covered': 1,
    'ceremony.covered': 1,
    'condition.covered': 1,
    'creature.covered': 1,
    'polity.enriched': 1,
    'place.enriched': 1,
  });
  expect(pass()).toEqual([]);
  await settle(q);
  expect(q.detail(ids.$a!).history).toMatchObject([
    {
      application_seq: w.revisionOf(WIKI, last.revision).application_seq,
      inferred: true,
      workstream: type,
      author: AGENT.author,
    },
  ]);
  expect(q.detail(ids.$a!).reasons).toEqual([{ kind: 'own', revision, revisions: [revision] }]);
  expect(q.detail(ids.$b!).history[0]!.note).toContain('no changes');
  // Deliberate change (21 December rules): the run's prose on River mentions
  // neither South nor its names, so it no longer creates a check on South.
  expect(q.detail(ids.$b!).checks).toEqual([]);
  expect(q.detail(ids.$g!).history[0]!.workstream).toBe(one);
  expect(q.detail(ids.$e!).history).toMatchObject([{ outcome: 'partly', workstream: open }]);
  for (const id of [stub, late, ids.$h!, ids.$d!, ids.$f!]) expect(q.detail(id).state).toBe('never');
  expect(inferences(w, WIKI)).toHaveLength(11);
  expect(clearInferences(w, WIKI, { entity: ids.$a! })).toEqual({ count: 1 });
  await settle(q);
  expect(q.detail(ids.$a!).state).toBe('never');
  expect(clearInferences(w, WIKI, { workstream: type })).toEqual({ count: 1 });
  await settle(q);
  expect(q.detail(ids.$b!).state).toBe('never');
  expect(pass()).toEqual([]);
  expect(w.db.pragma('foreign_key_check')).toEqual([]);
});

it('keeps the priority order when some pages have already used the new checklist', async () => {
  const { svc, q, a, b, c } = world();
  const { refs } = svc.edit(WIKI, OWNER, [make('$d', 'Delta'), make('$e', 'Estuary')]);
  await finish(q);
  svc.edit(WIKI, OWNER, [{ op: 'change_type', type: 'place', checklist: 'One item' }]);
  await settle(q);
  const checked = q.next({ type: 'place', limit: 1 }).entities[0]!;
  expect(checked.entity).toBe(a);
  await q.record({ ...checked, outcome: 'enriched' });
  const fresh = svc.edit(WIKI, OWNER, [make('$new', 'Fresh'), ...prose(b, 'Changed')]).refs.$new!;
  q.flag({ entity: refs.$e! }, true);
  await settle(q);
  expect(q.next({ type: 'place' }).entities.map((p) => p.entity)).toEqual([refs.$e, fresh, b, c, refs.$d]);
  expect(q.next({ type: 'place' }).entities.map((p) => p.entity)).toEqual([]);
});

it('distinguishes a description, a subsequent name change, a reverted checklist and an unrelated label', async () => {
  const { svc, q, a } = world();
  await finish(q);
  svc.edit(WIKI, OWNER, [{ op: 'change_type', type: 'place', label: 'Location' }]);
  await settle(q);
  expect(q.status('place').due).toBe(0);
  const change = svc.edit(WIKI, OWNER, [{ op: 'change_type', type: 'place', checklist: 'Check coastlines' }]);
  await finish(q);
  svc.revert(WIKI, change.revision, OWNER);
  await settle(q);
  expect(q.detail(a).reasons).toMatchObject([{ kind: 'checklist' }]);
  const d = svc.edit(WIKI, OWNER, [
    { ...doc(a, 'Description'), ref: '$d', description: true },
    { op: 'insert_block', document: '$d', content: paragraph('A natural arch.') },
  ]);
  const n = svc.edit(WIKI, OWNER, [
    { op: 'set_fact', subject: a, property: 'name', value: { text: 'Great Arch' } },
  ]);
  await settle(q);
  expect(q.detail(a).reasons).toMatchObject([
    { kind: 'own', revision: n.revision, revisions: [d.revision, n.revision] },
    { kind: 'checklist' },
  ]);
});

it('resumes the open workstream with its evidence and keeps direct records when inferences are cleared', async () => {
  const { svc, q, a, b, c } = world();
  const workstream = svc.workstream(WIKI, 'Enrichment: Places', AGENT.author);
  const r = svc.edit(WIKI, { ...AGENT, workstream }, [
    doc(a, 'Survey'),
    { op: 'set_link', from: c, rel: 'related', to: a },
  ]);
  runUpgrades(svc, [ENRICHMENT_INFERRED]);
  await settle(q);
  const h = q.next({ workstream }).entities[0]!;
  expect(h).toMatchObject({
    entity: a,
    resume: { outcome: 'partly', workstream, revisions: [r.revision] },
    reasons: [{ kind: 'never' }],
  });
  await q.record({ ...h, outcome: 'enriched' });
  expect(q.detail(a).history).toHaveLength(2);
  clearInferences(svc, WIKI, { workstream });
  await settle(q);
  expect(q.detail(a)).toMatchObject({ state: 'enriched', history: [{ inferred: false, workstream }] });
  expect(q.detail(b).state).toBe('never');
  expect(q.detail(c).state).toBe('never');
});

it('ignores link-only neighbours even for a closed type and recognises a legacy hand-off', async () => {
  const { svc, q, a, b, c } = world();
  const workstream = svc.workstream(WIKI, 'Enrichment: Places', AGENT.author);
  svc.edit(WIKI, { ...AGENT, workstream }, [
    doc(a, 'Survey'),
    { op: 'set_link', from: c, rel: 'related', to: a },
  ]);
  svc.db
    .prepare("UPDATE workstreams SET state='closed',decisions=? WHERE uid=?")
    .run(JSON.stringify([{ text: 'Closed: Nothing left undone.', at: svc.store.now() }]), workstream);
  runUpgrades(svc, [ENRICHMENT_INFERRED]);
  await settle(q);
  expect(q.detail(a).state).toBe('enriched');
  expect(q.detail(b).history[0]!.note).toMatch(/covered by/);
  expect(q.detail(c).state).toBe('never');
});

it('ignores the actual dash pass, bridge repairs, housekeeping and separator-only text even on Revert', async () => {
  const { svc, q, b, bb } = world();
  const old = vi.spyOn(Dashes.prototype, 'text').mockImplementation((s) => s);
  try {
    svc.edit(WIKI, OWNER, [write(bb, 'The east—west light.')]);
  } finally {
    old.mockRestore();
  }
  await finish(q);
  const counts = runUpgrades(svc, [WIKI_DASHES])[0]!.counts;
  expect(counts.proseBlocks).toBe(1);
  await settle(q);
  expect(q.status('place').due).toBe(0);
  svc.revert(WIKI, (counts.revisions as string[])[0]!, OWNER);
  await settle(q);
  expect(q.status('place').due).toBe(0);
  svc.edit(WIKI, { author: 'bridge (repair)' }, [write(bb, 'A repaired lighthouse.')]);
  const h = svc.edit(WIKI, OWNER, [write(bb, 'A repaired lighthous.')]);
  expect(svc.revisionOf(WIKI, h.revision).housekeeping).toBe(1);
  await settle(q);
  expect(q.status('place').due).toBe(0);
  const name = svc.entity(WIKI, b).names[0]!.fact;
  svc.edit(WIKI, OWNER, [{ op: 'set_fact', fact: name, value: { text: 'B  ay' } }]);
  await settle(q);
  expect(q.status('place').due).toBe(0);
});

it('keeps a category batch, its revert and tags quiet but hands out a changed neighbouring event date', async () => {
  const { svc, q, a } = world();
  const { refs } = svc.edit(WIKI, OWNER, [
    make('$e', 'Opening', 'event'),
    make('$f', 'Closure', 'event'),
    { op: 'link', from: '$e', property: 'participant', to: a },
    { op: 'set_fact', subject: '$e', property: 'date', ref: '$when', value: { date: day(5900, 'feb', 3) } },
  ]);
  await finish(q);
  await finish(q, 'event');
  runUpgrades(svc, [EVENT_CATEGORIES]);
  await settle(q);
  expect(q.overview().filter((t) => t.due)).toEqual([]);
  const batch = svc.edit(
    WIKI,
    OWNER,
    [refs.$e, refs.$f].map((subject) => ({
      op: 'set_fact',
      subject,
      property: 'category',
      value: { enum: 'Military' },
    })),
  );
  await settle(q);
  expect(q.overview().filter((t) => t.due)).toEqual([]);
  svc.revert(WIKI, batch.revision, OWNER);
  svc.edit(WIKI, OWNER, [{ op: 'add_tag', entity: refs.$e, tag: 'harbour' }]);
  await settle(q);
  expect(q.overview().filter((t) => t.due)).toEqual([]);
  const date = svc.edit(WIKI, OWNER, [
    { op: 'set_fact', fact: refs.$when, value: { date: day(5901, 'feb', 3) } },
    { op: 'set_fact', subject: refs.$f, property: 'category', value: { enum: 'Historical' } },
    { op: 'set_fact', subject: refs.$e, property: 'category', value: { enum: 'Military' } },
  ]);
  await settle(q);
  expect(q.detail(refs.$f!).reasons).toEqual([]);
  expect(q.detail(refs.$e!).reasons).toEqual([
    { kind: 'own', revision: date.revision, revisions: [date.revision] },
  ]);
  const handout = q.checks({ type: 'place' }).checks;
  expect(handout).toMatchObject([
    {
      entity: a,
      change: {
        entity: refs.$e,
        revision: date.revision,
        diff: expect.arrayContaining([expect.objectContaining({ uid: refs.$when })]) as unknown,
      },
    },
  ]);
});

it('ignores name classification and keeps evidence, notes and document metadata local, including reversions', async () => {
  const { svc, q, a, b } = world();
  await finish(q);
  const name = svc.entity(WIKI, b).names[0]!.fact;
  for (const edit of [
    { nameKind: 'regnal' },
    { note: 'Check this spelling.' },
    { sources: [svc.entity(WIKI, a).names[0]!.fact] },
  ]) {
    const r = svc.edit(WIKI, OWNER, [{ op: 'set_fact', fact: name, ...edit }]);
    await settle(q);
    if ('nameKind' in edit) expect(q.detail(b).reasons).toEqual([]);
    else expect(q.detail(b).reasons.at(-1)).toMatchObject({ kind: 'own', revision: r.revision });
    expect(q.detail(a).reasons).toEqual([]);
    svc.revert(WIKI, r.revision, OWNER);
    await settle(q);
    expect(q.detail(a).reasons).toEqual([]);
  }
  svc.edit(WIKI, OWNER, [doc(b, 'Empty tab')]);
  await settle(q);
  expect(q.detail(a).reasons).toEqual([]);
  const change = svc.edit(WIKI, OWNER, [{ op: 'set_fact', fact: name, value: { text: 'East Bay' } }]);
  await settle(q);
  expect(q.detail(a).checks).toMatchObject([{ revision: change.revision }]);
});

it('does not turn a bridge retype into a checklist request, but honours later schema edits', async () => {
  const { svc, q, a } = world();
  await finish(q);
  svc.edit(WIKI, { author: 'bridge (repair)' }, [{ op: 'retype', entity: a, type: 'polity' }]);
  await settle(q);
  expect(q.overview().filter((t) => t.due)).toEqual([]);
  const revision = svc.edit(WIKI, OWNER, [
    { op: 'change_type', type: 'polity', checklist: 'Check the capital.' },
  ]).revision;
  await settle(q);
  expect(q.detail(a).reasons).toEqual([{ kind: 'checklist', revision }]);
});

it('groups twelve edits per neighbour, with one baseline-to-now diff even across a repair', async () => {
  const { svc, q, a, b, bb, c } = world();
  await finish(q);
  svc.edit(WIKI, { author: 'bridge (repair)' }, [write(bb, 'A repaired light.')]);
  const revisions = Array.from(
    { length: 12 },
    (_, i) =>
      svc.edit(WIKI, OWNER, [write(bb, `The harbour now has ${i + 2} towers and a beacon.`)]).revision,
  );
  await settle(q);
  expect(q.detail(a).checks).toMatchObject([
    { entity: b, name: 'Bay', revision: revisions.at(-1), revisions },
  ]);
  expect(q.detail(b).reasons).toEqual([{ kind: 'own', revision: revisions.at(-1), revisions }]);
  const h = q.checks({ type: 'place' }).checks.find((x) => x.entity === a)!;
  expect([h.change]).toMatchObject([
    {
      entity: b,
      revisions,
      diff: [
        { uid: bb, before: 'It has a lighthouse.', after: 'The harbour now has 13 towers and a beacon.' },
      ],
    },
  ]);
  await q.resolve({ entity: a, outcome: 'consistent' });
  expect(q.detail(a).checks).toEqual([]);
  expect(q.detail(c).checks).toHaveLength(1);
});

it('groups two neighbours separately and drops a connection on Revert', async () => {
  const { svc, q, a, b, c } = world();
  await finish(q);
  svc.edit(WIKI, OWNER, prose(a, 'Tower'));
  svc.edit(WIKI, OWNER, prose(c, 'Castle'));
  await settle(q);
  expect(q.status('place').checks).toBe(2);
  expect(
    q
      .checks()
      .checks.filter((p) => p.entity === b)
      .map((c) => c.neighbour),
  ).toEqual([a, c]);
  const link = svc.edit(WIKI, OWNER, [{ op: 'set_link', from: a, rel: 'related', to: c }]);
  await settle(q);
  expect(q.detail(a).checks).toMatchObject([{ entity: c }]);
  svc.revert(WIKI, link.revision, OWNER);
  await settle(q);
  expect(q.detail(a).checks).toEqual([]);
});

it('rebuilds a missing or damaged index in turns and keeps an interleaved change', async () => {
  const { svc, q, a, b, bb } = world();
  await finish(q);
  svc.edit(
    WIKI,
    OWNER,
    Array.from({ length: 70 }, (_, i) => make('$p' + i, 'Place ' + i)),
  );
  svc.db.exec('DELETE FROM enrichment_due');
  const log = { info: vi.fn(), warn: vi.fn() };
  const rebuilt = dueIndex(svc).rebuild(log);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(q.status('place').total).toBeLessThan(73);
  svc.edit(WIKI, OWNER, [write(bb, 'The harbour has closed for winter.')]);
  await rebuilt;
  expect(log.info).toHaveBeenCalledWith(
    expect.objectContaining({ ms: expect.any(Number) as unknown }),
    expect.stringContaining('rebuilt'),
  );
  expect(q.status('place').total).toBe(73);
  expect(q.detail(a).checks).toMatchObject([{ entity: b }]);
  await settle(q);
});

it('leaves no preview work, rechecks a pending handout and removes deleted pages until Revert', async () => {
  const { svc, q, a, b, bb } = world();
  await finish(q);
  await settle(q);
  const draft = svc.openRevision(WIKI, OWNER);
  svc.addOperations(draft, [write(bb, 'Ships now sail north.')]);
  svc.preview(draft);
  expect(svc.db.prepare('SELECT * FROM enrichment_dirty').all()).toEqual([]);
  expect(svc.db.prepare('SELECT * FROM enrichment_pending').all()).toEqual([]);
  q.flag({ entity: a }, true);
  await settle(q);
  svc.apply(draft);
  // Still queued on the old snapshot. The selected page must see the intervening edit.
  expect(q.detail(a).reasons).toMatchObject([{ kind: 'owner' }]);
  const handout = q.next({ type: 'place', limit: 1 }).entities[0]!;
  expect(handout.reasons).toMatchObject([{ kind: 'owner' }]);
  await settle(q);
  expect(q.detail(a).checks).toMatchObject([{ entity: b, revision: draft }]);
  const extra = svc.edit(WIKI, OWNER, [make('$d', 'Delta')]).refs.$d!;
  await settle(q);
  const deletion = svc.edit(WIKI, OWNER, [{ op: 'delete_entity', entity: extra }]);
  await settle(q);
  expect(() => q.detail(extra)).toThrow(/Unknown page/);
  svc.revert(WIKI, deletion.revision, OWNER);
  await settle(q);
  expect(q.detail(extra).state).toBe('never');
});

it('keeps a batch through a lost next response, a retry, due refresh and start-up rebuild', async () => {
  const { svc, q, a, b, c } = world();
  await settle(q);
  const first = q.next({ type: 'place', limit: 2 }).entities;
  const retry = q.next({ type: 'place', limit: 2 }).entities;
  expect(first.map((p) => p.entity)).toEqual([a, b]);
  expect(retry.map((p) => p.entity)).toEqual([c]);
  expect(new Set([...first, ...retry].map((p) => p.handout)).size).toBe(3);
  q.flag({ entity: a }, true);
  await settle(q);
  await dueIndex(svc).rebuild();
  expect(q.status('place').reserved).toBe(3);
  for (const { handout } of [...retry, ...first]) {
    const result = await call(toolsOf(svc), 'wiki_enrichment', {
      action: 'record',
      type: 'place',
      project: WIKI,
      handout,
      outcome: 'skipped',
      note: 'Waiting for evidence.',
    });
    expect(result.isError).toBe(false);
  }
});

it('keeps a handout for the same grant after a change of label and refuses another grant with the same label', async () => {
  const { svc, q } = world();
  await settle(q);
  const tool = toolsOf(svc).get('wiki_enrichment')!;
  const warn = vi.fn();
  const invoke = (args: Record<string, unknown>, principalId = 'grant_1', label = 'ChatGPT') =>
    tool.handler(tool.inputSchema.parse(args), {
      principal: { principalId, label, profile: 'writer' },
      log: { warn },
    } as never);
  const batch = await invoke({ action: 'next', type: 'place', limit: 2 });
  const content = batch.content[0]!;
  if (content.type !== 'text') throw new Error('Expected text');
  const { entities } = JSON.parse(content.text.split('\n')[0]!) as {
    entities: [{ handout: string }, { handout: string }];
  };
  const [{ handout: first }, { handout: second }] = entities;
  const record = { action: 'record', outcome: 'skipped', note: 'Waiting for evidence.' };
  const renamed = await invoke({ ...record, handout: first }, 'grant_1', 'New label');
  expect(renamed.isError, JSON.stringify(renamed.content)).not.toBe(true);
  const replay = await invoke({ ...record, handout: first });
  expect(JSON.stringify(replay.content)).toMatch(/already recorded.*skipped/);
  const other = await invoke({ ...record, handout: second }, 'grant_2');
  expect(JSON.stringify(other.content)).toMatch(/another connection/);
  expect(JSON.stringify(warn.mock.calls)).not.toContain(second);
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({ state: 'another_connection', wiki: WIKI }),
    expect.any(String),
  );
});

it('retains the original workstream after refusing a different one', async () => {
  const { svc, q } = world();
  await settle(q);
  const workstream = svc.workstream(WIKI, 'Coast', AGENT.author);
  const other = svc.workstream(WIKI, 'Hills', AGENT.author);
  const { handout } = q.next({ type: 'place', workstream }).entities[0]!;
  const record = { handout, outcome: 'skipped' as const, note: 'Awaiting a ruling.' };
  expect(() => q.record({ ...record, workstream: other })).toThrow(/workstream/);
  await q.record({ ...record, workstream });
});

it('distinguishes missing, expired, replaced and recorded tokens across reissue', async () => {
  const { svc, a } = world();
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  await settle(q);
  const now = vi.spyOn(svc.store, 'now').mockReturnValue(Date.UTC(2026, 11, 13));
  const next = () => q.next({ type: 'place', limit: 1 });
  const { expires, entities } = next();
  const { handout } = entities[0]!;
  const record = (token: string) =>
    q.record({ handout: token, outcome: 'skipped', note: 'Awaiting a ruling.' });
  expect(() => record('unknown')).toThrow(/No such handout.*project/);
  now.mockReturnValue(expires);
  expect(() => q.release(handout, 'Busy')).toThrow(/expired at/);
  expect(() => record(handout)).toThrow('expired at ' + new Date(expires).toISOString());
  const later = next().entities[0]!;
  expect(later.entity).toBe(a);
  expect(() => record(handout)).toThrow('replaced by ' + later.handout);
  expect(() => q.release(handout, 'Busy')).toThrow(/replaced by/);
  await record(later.handout);
  expect(() => q.release(later.handout, 'Busy')).toThrow(/already recorded/);
  expect(() => record(later.handout)).toThrow(
    'already recorded at ' + new Date(expires).toISOString() + ' as skipped',
  );
  expect(q.detail(a).history).toHaveLength(1);
});

it('FB-122 never reveals a replacement token issued to another principal', async () => {
  const { svc, q } = world();
  await settle(q);
  const now = vi.spyOn(svc.store, 'now').mockReturnValue(Date.UTC(2026, 11, 13));
  const first = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  const other = new Enrichment(svc, WIKI, AGENT.author, 'grant_2');
  const batch = first.next({ type: 'place', limit: 1 });
  now.mockReturnValue(batch.expires);
  const next = other.next({ type: 'place', limit: 1 }).entities[0]!;
  expect(next.entity).toBe(batch.entities[0]!.entity);
  const release = () => first.release(batch.entities[0]!.handout, 'Busy');
  expect(release).toThrow(/replaced/);
  expect(release).not.toThrow(next.handout);
  expect(first.recover().handouts).toEqual([]);
});

it('FB-122 requires owner release for legacy page and check handouts with a matching grant label', async () => {
  const { svc } = await checkWorld();
  const legacy = new Enrichment(svc, WIKI, AGENT.author);
  const page = legacy.next({ type: 'place', limit: 1 }).entities[0]!;
  const check = legacy.checks({ limit: 1 }).checks[0]!;
  const before = [legacy.detail(page.entity), legacy.detail(check.entity)];
  const tools = toolsOf(svc);
  for (const args of [
    { action: 'record', handout: page.handout, outcome: 'enriched' },
    { action: 'resolve', entity: check.entity, neighbour: check.neighbour, outcome: 'consistent' },
    { action: 'resolve', handout: check.handout, outcome: 'consistent' },
  ])
    expect((await call(tools, 'wiki_enrichment', args)).isError).toBe(true);
  expect([legacy.detail(page.entity), legacy.detail(check.entity)]).toEqual(before);
  const holds = legacy.ownerHolds();
  expect(holds).toHaveLength(2);
  for (const h of holds) legacy.releaseByOwner(h.entity, h.reservation);
  expect(legacy.ownerHolds()).toEqual([]);
  expect(legacy.detail(page.entity).history).toEqual(before[0]!.history);
  expect(legacy.detail(check.entity).checks).toEqual(before[1]!.checks);
});

async function twoConnections() {
  const w = world();
  w.svc.edit(WIKI, OWNER, [make('$d', 'Dune'), make('$e', 'Ember', 'polity')]);
  await settle(w.q);
  const a = new Enrichment(w.svc, WIKI, 'Muse', 'grant_a');
  const b = new Enrichment(w.svc, WIKI, 'ChatGPT', 'grant_b');
  const owner = new Enrichment(w.svc, WIKI);
  return { ...w, a, b, owner };
}

it("FB-119 the owner releases all of one connection's handouts", async () => {
  const { svc, a, b, owner } = await twoConnections();
  const mine = a.next({ type: 'place', limit: 3 }).entities;
  const theirs = b.next({ type: 'place', limit: 1 }).entities;
  expect(mine).toHaveLength(3);
  expect(theirs).toHaveLength(1);
  const changed: WikiChange[] = [];
  const off = onWikiChange((c) => changed.push(c));
  try {
    expect(owner.releaseConnection('Muse')).toEqual({ released: 3, connection: 'Muse' });
    await Promise.resolve();
  } finally {
    off();
  }
  expect(changed).toHaveLength(1);
  expect(changed[0]).toMatchObject({ wiki: WIKI, change: 'enrichment' });
  expect(new Set(changed[0]!.scope?.entities)).toEqual(new Set(mine.map((h) => h.entity)));
  expect(owner.ownerHolds()).toMatchObject([{ connection: 'ChatGPT', entity: theirs[0]!.entity }]);
  expect(a.recover().handouts).toEqual([]);
  expect(b.recover().handouts).toMatchObject([{ handout: theirs[0]!.handout }]);
  const reasons = svc.db
    .prepare<[], { state: string; release_reason: string | null }>(
      "SELECT state,release_reason FROM enrichment_handed WHERE author='Muse'",
    )
    .all();
  expect(reasons).toEqual(
    mine.map(() => ({ state: 'released', release_reason: "Owner released all of Muse's handouts" })),
  );
  for (const h of mine)
    expect(() => a.record({ handout: h.handout, outcome: 'enriched' })).toThrow(/released/);
  await b.record({ handout: theirs[0]!.handout, outcome: 'enriched' });
});

it("FB-119 releases only one type of a connection's handouts when asked", async () => {
  const { a, owner } = await twoConnections();
  const places = a.next({ type: 'place', limit: 2 }).entities;
  const polity = a.next({ type: 'polity', limit: 1 }).entities;
  expect(polity).toHaveLength(1);
  expect(owner.releaseConnection('Muse', 'polity')).toEqual({
    released: 1,
    connection: 'Muse',
    type: 'polity',
  });
  expect(
    a
      .recover()
      .handouts.map((h) => h.handout)
      .sort(),
  ).toEqual(places.map((h) => h.handout).sort());
});

it('FB-119 releasing a connection with nothing held is a count of 0, not an error', async () => {
  const { a, owner } = await twoConnections();
  a.next({ type: 'place', limit: 1 });
  expect(owner.releaseConnection('Nobody')).toEqual({ released: 0, connection: 'Nobody' });
  expect(owner.releaseConnection('Muse', 'polity')).toEqual({
    released: 0,
    connection: 'Muse',
    type: 'polity',
  });
  expect(a.recover().handouts).toHaveLength(1);
});

it('FB-122 refuses a legacy reissue without disclosing the replacement even for a matching label', async () => {
  const { svc } = world();
  const q = new Enrichment(svc, WIKI, AGENT.author);
  await settle(q);
  const now = vi.spyOn(svc.store, 'now').mockReturnValue(Date.UTC(2026, 11, 13));
  const first = q.next({ type: 'place', limit: 1 });
  now.mockReturnValue(first.expires);
  const replacement = q.next({ type: 'place', limit: 1 }).entities[0]!;
  expect(replacement.entity).toBe(first.entities[0]!.entity);
  expect(() => q.release(first.entities[0]!.handout, 'Busy')).toThrow(
    /^This handout was replaced\. Call next again\.$/,
  );
  const sameLabel = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  expect(() => sameLabel.release(replacement.handout, 'Busy')).toThrow(/owner/);
  expect(q.status('place').reserved).toBe(1);
});

async function checkWorld() {
  const w = world();
  w.svc.edit(WIKI, OWNER, prose(w.c, 'Earlier'));
  w.svc.edit(WIKI, OWNER, prose(w.a, 'Later'));
  await settle(w.q);
  return w;
}

it('FB-119 shares one cap in both directions across page and check reservations', async () => {
  const { svc, q } = await checkWorld();
  const mine = new Enrichment(svc, WIKI, AGENT.author, 'grant_1', undefined, 2);
  const now = vi.spyOn(svc.store, 'now').mockReturnValue(Date.UTC(2026, 11, 13));
  const page = mine.next({ type: 'place', limit: 1 }).entities[0]!;
  const first = mine.checks({ limit: 20 });
  expect(first.checks).toHaveLength(1);
  expect(() => mine.checks()).toThrow(/record or release/i);
  expect(() => mine.next({ type: 'place' })).toThrow(/record or release/i);
  mine.release(page.handout, 'No time.');
  expect(mine.next({ type: 'place', limit: 20 }).entities).toHaveLength(1);
  await mine.resolve({ handout: first.checks[0]!.handout, outcome: 'consistent' });
  expect(mine.checks().checks).toHaveLength(1);
  now.mockReturnValue(first.expires);
  expect(mine.recover().handouts).toEqual([]);
  expect(mine.next({ type: 'place' }).entities).toHaveLength(2);
  expect(q.status('place').reserved).toBe(2);
});

it('FB-122 recovers and returns only this grant’s checks in this project without resolution', async () => {
  const { svc, q, b } = await checkWorld();
  svc.createWiki('second', 'Second', ARKONA_CALENDAR);
  const tools = toolsOf(svc);
  const ask = (args: Record<string, unknown>) => call(tools, 'wiki_enrichment', args);
  const mine = new Enrichment(svc, WIKI, 'Old label', 'grant_1');
  const other = new Enrichment(svc, WIKI, AGENT.author, 'grant_2');
  const second = new Enrichment(svc, 'second', AGENT.author, 'grant_1', undefined, 1);
  const before = q.detail(b);
  const check = mine.checks({ limit: 1 }).checks[0]!;
  const foreign = other.checks({ limit: 1 }).checks[0]!;
  expect(second.recover().handouts).toEqual([]);
  expect(() => second.next({ type: 'place' })).toThrow(/record or release/i);
  expect(() => second.release(check.handout, 'Busy')).toThrow(/project/);
  expect(() => other.release(check.handout, 'Busy')).toThrow(/connection/);
  const page = mine.next({ type: 'place', limit: 1 }).entities[0]!;
  const recovered = await ask({ action: 'recover' });
  expect(recovered.text).not.toContain(foreign.handout);
  expect(recovered.text).toContain(page.handout);
  expect(recovered.text).toContain(check.handout);
  expect(mine.recover().handouts).toContainEqual(
    expect.objectContaining({
      kind: 'check',
      handout: check.handout,
      entity: b,
      neighbour: check.neighbour,
    }),
  );
  const release = { action: 'release', handout: check.handout, reason: 'No time.' };
  expect((await ask(release)).body).toMatchObject({
    released: check.handout,
    entity: b,
    neighbour: check.neighbour,
  });
  expect((await ask(release)).isError).toBe(true);
  expect(() => mine.resolve({ handout: check.handout, outcome: 'consistent' })).toThrow(/live check/);
  expect(q.detail(b)).toEqual(before);
  expect(mine.recover().handouts).toMatchObject([{ handout: page.handout }]);
  expect(other.recover().handouts).toMatchObject([{ handout: foreign.handout }]);
  const fresh = mine.checks().checks[0]!;
  expect(fresh.neighbour).toBe(check.neighbour);
  expect(fresh.handout).not.toBe(check.handout);
});

it('FB-122 never recovers a legacy check by label and refuses an expired check', async () => {
  const { svc } = await checkWorld();
  const q = new Enrichment(svc, WIKI, AGENT.author);
  const mine = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  const legacy = q.checks({ limit: 1 }).checks[0]!;
  expect(mine.recover().handouts).toEqual([]);
  expect(() => mine.release(legacy.handout, 'Busy')).toThrow(/connection/);
  const { expires, checks } = mine.checks();
  const token = checks[0]!.handout;
  vi.spyOn(svc.store, 'now').mockReturnValue(expires);
  expect(() => mine.release(token, 'Busy')).toThrow(/expired/);
  expect(mine.recover().handouts).toEqual([]);
});

it('FB-119 shares the remaining allowance across two workstreams including workstream-only selection', async () => {
  const { svc, q, a, b, c } = world();
  const coast = svc.workstream(WIKI, 'Coast', AGENT.author);
  const hills = svc.workstream(WIKI, 'Hills', AGENT.author);
  svc.edit(WIKI, { ...AGENT, workstream: coast }, [doc(a, 'Survey')]);
  svc.edit(WIKI, { ...AGENT, workstream: hills }, [doc(b, 'Survey'), doc(c, 'Survey')]);
  await settle(q);
  const queue = new Enrichment(svc, WIKI, AGENT.author, 'grant_1', undefined, 2);
  const first = queue.next({ type: 'place', workstream: coast, limit: 1 }).entities[0]!;
  expect(first.entity).toBe(a);
  const next = () => queue.next({ workstream: hills, limit: 20 });
  expect(next().entities.map((p) => p.entity)).toEqual([b]);
  expect(next).toThrow(/record or release/i);
  queue.release(first.handout, 'Finished for today.');
  expect(next().entities.map((p) => p.entity)).toEqual([c]);
});

it('FB-119 caps a connection across types and restores slots on record, return and expiry', async () => {
  const { svc, q } = world();
  svc.edit(WIKI, OWNER, [make('$p', 'Island', 'polity')]);
  await settle(q);
  const now = vi.spyOn(svc.store, 'now').mockReturnValue(Date.UTC(2026, 11, 13));
  const held = new Enrichment(svc, WIKI, AGENT.author, 'grant_1', undefined, 2);
  const first = held.next({ type: 'place', limit: 20 });
  expect(first.entities).toHaveLength(2);
  const [a, b] = first.entities;
  expect(() => held.next({ type: 'polity' })).toThrow(/record or release/i);
  const other = new Enrichment(svc, WIKI, AGENT.author, 'grant_2', undefined, 2);
  expect(other.next({ type: 'place' }).entities).toHaveLength(1);
  await held.record({ ...a!, outcome: 'enriched' });
  expect(held.next({ type: 'polity' }).entities).toHaveLength(1);
  held.release(b!.handout, 'Finished for today.');
  expect(held.next({ type: 'place' }).entities).toHaveLength(1);
  now.mockReturnValue(first.expires);
  expect(held.next({ type: 'place' }).entities).toHaveLength(2);
});

it('FB-119 counts across projects while FB-122 recovery stays in the selected project', async () => {
  const { svc, q } = world();
  svc.createWiki('second', 'Second', ARKONA_CALENDAR);
  svc.edit('second', OWNER, [make('$x', 'Ferry')]);
  await settle(q);
  const queue = (wiki: string) => new Enrichment(svc, wiki, AGENT.author, 'grant_1', undefined, 1);
  const { handout } = queue(WIKI).next({ type: 'place' }).entities[0]!;
  const second = queue('second');
  expect(second.recover().handouts).toEqual([]);
  expect(() => second.release(handout, 'Busy')).toThrow(/No such handout/);
  expect(() => second.next({ type: 'place' })).toThrow(/record or release/i);
  queue(WIKI).release(handout, 'Busy');
  expect(second.next({ type: 'place' }).entities).toHaveLength(1);
});

it('FB-122 recovers only active tokens of the same principal, never by label or in status', async () => {
  const { svc } = world();
  const q = new Enrichment(svc, WIKI, AGENT.author);
  await settle(q);
  const tools = toolsOf(svc);
  const ask = (args: Record<string, unknown>) => call(tools, 'wiki_enrichment', args);
  const own = new Enrichment(svc, WIKI, 'Previous label', 'grant_1');
  const other = new Enrichment(svc, WIKI, AGENT.author, 'grant_2');
  const { entities, expires } = own.next({ type: 'place', limit: 1 });
  const { entity, handout } = entities[0]!;
  const foreign = other.next({ type: 'place', limit: 1 }).entities[0]!;
  const legacy = q.next({ type: 'place', limit: 1 }).entities[0]!;
  const recovery = await ask({ action: 'recover' });
  expect(recovery.body).toMatchObject({ handouts: [{ entity, handout, expires }] });
  expect(recovery.text).not.toContain(foreign.handout);
  expect(recovery.text).not.toContain(legacy.handout);
  expect(() => q.recover()).toThrow(/connection/);
  const status = await ask({ action: 'status', type: 'place' });
  for (const token of [handout, foreign.handout, legacy.handout]) expect(status.text).not.toContain(token);
  expect((await ask({ action: 'release', handout: foreign.handout, reason: 'Busy' })).text).toContain(
    'another connection',
  );
  await ask({ action: 'release', handout, reason: 'Busy' });
  // TOOL-9 (brief #342): recover also lists the connection's open sweep runs, and says how to read one in full.
  expect((await ask({ action: 'recover' })).body).toEqual({
    project: WIKI,
    handouts: [],
    runs: [],
    more: 'recover with handout gives one in full; wiki_revision show without revision lists your open drafts',
  });
  vi.spyOn(svc.store, 'now').mockReturnValue(expires + 60_000);
  expect(other.recover()).toEqual({
    handouts: [],
    runs: [],
    more: 'recover with handout gives one in full; wiki_revision show without revision lists your open drafts',
  });
});

it('FB-122 recovers a lost handout on its deleted source for release', async () => {
  const svc = freshWiki();
  const entity = svc.edit(WIKI, OWNER, [make('$a', 'Arch')]).refs.$a!;
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  await settle(q);
  const { handout } = q.next({ type: 'place' }).entities[0]!;
  svc.edit(WIKI, OWNER, [{ op: 'delete_entity', entity }]);
  await settle(q);
  const recovery = await call(toolsOf(svc), 'wiki_enrichment', { action: 'recover' });
  expect(recovery.body).toMatchObject({ handouts: [{ handout, entity, deleted: 1 }] });
});

it.each(['merge_entities', 'fold_entity', 'delete_entity'])(
  'FB-126 releases the original handout after %s without credit or changes to the survivor',
  async (op) => {
    const svc = freshWiki();
    const { $a: from, $b: into } = svc.edit(WIKI, OWNER, [
      make('$a', 'Arch'),
      make('$b', 'Bay'),
      ...(op === 'fold_entity' ? prose('$a') : []),
    ]).refs;
    const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
    await settle(q);
    const tools = toolsOf(svc);
    const ask = (args: Record<string, unknown>) => call(tools, 'wiki_enrichment', args);
    const batch = await ask({ action: 'next', type: 'place', limit: 1 });
    const { entities } = batch.body as { entities: [{ handout: string }] };
    const [{ handout }] = entities;
    const other = new Enrichment(svc, WIKI, AGENT.author, 'grant_2');
    const survivor = other.next({ type: 'place', limit: 1 }).entities[0]!;
    expect(survivor.entity).toBe(into);
    svc.edit(WIKI, OWNER, [op === 'delete_entity' ? { op, entity: from } : { op, from, into }]);
    await settle(q);
    const before = q.detail(into!);
    const reason = 'Source page removed.';
    expect(() => other.release(handout, reason)).toThrow(/another connection/);
    expect((await ask({ action: 'record', handout, outcome: 'enriched' })).text).toContain('deleted');
    const release = { action: 'release', handout, reason };
    const result = await ask(release);
    expect(result.isError, result.text).toBe(false);
    expect(result.body).toMatchObject({
      released: handout,
      entity: from,
      sourceDeleted: true,
      credited: false,
    });
    expect(
      svc.db.prepare('SELECT state,release_reason,outcome FROM enrichment_handed WHERE token=?').get(handout),
    ).toEqual({ state: 'released', release_reason: reason, outcome: null });
    expect((await ask(release)).text).toContain('was released');
    expect(q.detail(into!)).toEqual(before);
    expect(svc.db.prepare('SELECT * FROM enrichments').all()).toEqual([]);
    expect(other.release(survivor.handout, reason)).toMatchObject({ entity: into });
  },
);

it('releases only an owned live handout, preserving the page, flags, priority and history', async () => {
  const { svc, q, a } = world();
  q.flag({ entity: a }, true, 'Check the map.');
  await settle(q);
  const before = q.detail(a);
  const tools = toolsOf(svc);
  const ask = (args: Record<string, unknown>) => call(tools, 'wiki_enrichment', args);
  const result = await ask({ action: 'next', type: 'place', limit: 1 });
  const { handout } = (result.body as { entities: { handout: string }[] }).entities[0]!;
  const release = { action: 'release', handout };
  expect((await ask(release)).isError).toBe(true);
  expect(() => new Enrichment(svc, WIKI, 'other').release(handout, 'Busy')).toThrow(/another connection/);
  expect(q.status('place').reserved).toBe(1);
  expect(q.detail(a).state).toBe('inProgress');
  expect(q.list('place', [a]).pages[0]?.state).toBe('inProgress');
  expect((await ask({ ...release, reason: 'Out of time.' })).body).toMatchObject({
    released: handout,
    entity: a,
  });
  expect(q.status('place').reserved).toBe(0);
  expect(q.detail(a)).toEqual(before);
  expect(q.list('place', [a]).pages[0]?.state).toBe(before.state);
  expect(q.status('place')).toMatchObject({ due: 3, inProgress: [], reasons: { owner: 1 } });
  expect((await ask({ action: 'record', handout, outcome: 'enriched' })).text).toContain('released');
  const fresh = q.next({ type: 'place', limit: 1 }).entities[0]!;
  expect(fresh.entity).toBe(a);
  expect(fresh.handout).not.toBe(handout);
});

it('names due work in the watchdog and keeps a flag queued during a read', async () => {
  const { svc, q, a } = world();
  const id = svc.store.entity(a).id;
  const seen: Record<string, unknown>[] = [];
  let flagged = false;
  const off = processActivities.subscribe((event) => {
    if (event.type !== 'begin' || event.a.name !== 'wiki:enrichment-due') return;
    seen.push(event.a.fields);
    if (!flagged && event.a.fields.first === id) {
      flagged = true;
      // The batch has taken its snapshot by the time this microtask runs.
      queueMicrotask(() => q.flag({ entity: a }, true, 'After the read'));
    }
  });
  try {
    await dueIndex(svc).drain();
    expect(seen).toContainEqual({ phase: 'invalidate', revision: expect.any(Number) as unknown });
    expect(seen.filter((f) => f.first === id)).toHaveLength(2);
    expect(q.detail(a).reasons).toContainEqual(
      expect.objectContaining({ kind: 'owner', note: 'After the read' }),
    );
    expect(processActivities.running().some((a) => a.name === 'wiki:enrichment-due')).toBe(false);
    await settle(q);
  } finally {
    off();
  }
});

it('restores a failed batch for the next drain and ends its activity', async () => {
  const { svc, q } = world();
  svc.db.exec(
    "CREATE TEMP TRIGGER refuse_due BEFORE INSERT ON enrichment_due BEGIN SELECT RAISE(ABORT,'fixture failure'); END",
  );
  await expect(dueIndex(svc).drain()).rejects.toThrow('fixture failure');
  expect(processActivities.running().some((a) => a.name === 'wiki:enrichment-due')).toBe(false);
  svc.db.exec('DROP TRIGGER refuse_due');
  await settle(q);
});

it('serves a new page before the first background pass without inventing a missing page', async () => {
  const { svc, q, a } = world();
  const index = dueIndex(svc);
  const wiki = svc.wiki(WIKI).id;
  await index.ensurePage(wiki, a);
  expect(q.detail(a).state).toBe('never');
  await index.ensurePage(wiki, 'unknown');
  expect(() => q.detail('unknown')).toThrow('Unknown page');
  await settle(q);
});

it('finishes Polities and Characters across runs, then reopens only Mehrana for an owner edit', async () => {
  const svc = freshWiki();
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  const { refs } = svc.edit(WIKI, OWNER, [
    { ...make('$m', 'Mehrana', 'character'), firstLife: '$life' },
    make('$p', 'Empire', 'polity'),
    { op: 'set_link', from: '$p', rel: 'related', to: '$m' },
  ]);
  await finish(q, 'character');
  const polity = svc.workstream(WIKI, 'Polities', AGENT.author);
  const h = q.next({ type: 'polity', workstream: polity }).entities[0]!;
  await q.record({ ...h, outcome: 'enriched' });
  svc.edit(WIKI, { ...AGENT, workstream: polity }, [
    { op: 'set_fact', subject: refs.$life, property: 'title', value: { text: 'Sultana' } },
  ]);
  await settle(q);
  expect(q.status('polity').checks).toBe(0);
  const characters = svc.workstream(WIKI, 'Enrichment: Characters', AGENT.author);
  svc.edit(WIKI, { ...AGENT, workstream: characters }, prose(refs.$p!));
  await settle(q);
  expect(q.next({ type: 'polity' }).entities).toEqual([]);
  expect(q.next({ type: 'character' }).entities).toEqual([]);
  // Deliberate change (21 December rules): the Characters run's new prose on
  // Empire mentions neither Mehrana nor her names, so it no longer creates
  // a check on her. Both types stay finished, with no checks at all.
  expect(q.list('character', []).counts).toMatchObject({ enriched: 1, due: 0, checks: 0 });
  expect(q.overview()).toMatchObject([
    { type: 'character', due: 0, checks: 0 },
    { type: 'polity', due: 0, checks: 0 },
  ]);
  svc.edit(WIKI, OWNER, prose(refs.$m!));
  await settle(q);
  expect(q.detail(refs.$m!).state).toBe('due');
  expect(q.detail(refs.$p!)).toMatchObject({ state: 'enriched', checks: [{ entity: refs.$m }] });
});

it('reserves checks by connection and resolves only what the handout saw, by entity or token', async () => {
  const { svc, q, bb, b } = world();
  await finish(q);
  svc.edit(WIKI, OWNER, [write(bb, 'First change.')]);
  await settle(q);
  const tools = toolsOf(svc);
  const ask = (args: Record<string, unknown>) => call(tools, 'wiki_enrichment', args);
  const { checks } = (await ask({ action: 'checks', type: 'place' })).body as {
    checks: { entity: string; handout: string }[];
  };
  expect(checks).toHaveLength(2);
  expect(q.checks().checks).toEqual([]);
  const [first, second] = checks;
  const otherGrant = new Enrichment(svc, WIKI, AGENT.author, 'grant_2');
  expect(() => otherGrant.resolve({ handout: first!.handout, outcome: 'consistent' })).toThrow(/connection/);
  const later = svc.edit(WIKI, OWNER, [write(bb, 'Second change.')]);
  expect((await ask({ action: 'resolve', entity: first!.entity, outcome: 'consistent' })).isError).toBe(
    false,
  );
  expect(q.detail(first!.entity).checks).toMatchObject([{ revisions: [later.revision] }]);
  expect((await ask({ action: 'resolve', handout: first!.handout, outcome: 'consistent' })).isError).toBe(
    true,
  );
  const fix = svc.edit(WIKI, verifiedAgent, prose(second!.entity, 'Correction'));
  expect(
    (await ask({ action: 'resolve', handout: second!.handout, revisions: [fix.revision] })).isError,
  ).toBe(false);
  await settle(q);
  expect(q.detail(second!.entity).state).toBe('enriched');
  // Deliberate change (21 December rules): the cited fix is an enrichment
  // change whose new prose mentions neither Bay nor its names, so it no
  // longer creates a check on Bay.
  expect(q.detail(b).checks).toEqual([]);
});

it('converts 0046 connected reasons once, retaining a mixed own edit and logging the counts', async () => {
  const db = openDatabase(':memory:');
  const migrations = loadMigrations(wikiMigrationsDir());
  for (const m of migrations) if (m.version < '0047') db.exec(m.sql);
  const svc = new WikiService(db);
  svc.createWiki(WIKI, 'Arkona', ARKONA_CALENDAR);
  const initial = svc.edit(WIKI, OWNER, [
    make('$a', 'Arch'),
    make('$b', 'Bay'),
    make('$c', 'Cape'),
    { op: 'set_link', from: '$a', rel: 'related', to: '$b' },
  ]);
  const { $a: a, $b: b, $c: c } = initial.refs;
  db.exec(`INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,outcome,revisions)
 SELECT id,(SELECT max(application_seq) FROM revisions),type_key,1,1,'agent',1,'enriched','[]' FROM entities;
 INSERT INTO enrichment_due(entity_id,wiki_id,type_key,state,reasons,mask,priority,name,uid)
 SELECT id,wiki_id,type_key,'due','[]',16,4,display_name,uid FROM entities;`);
  const workstream = svc.workstream(WIKI, 'Enrichment: Places', AGENT.author);
  const run = svc.edit(WIKI, { ...AGENT, workstream }, [...prose(b!), doc(c!)]).revision;
  const owner = svc.edit(WIKI, OWNER, [doc(c!, 'Another')]).revision;
  const set = db.prepare('UPDATE enrichment_due SET reasons=? WHERE uid=?');
  set.run(
    JSON.stringify([{ kind: 'connected', entity: b, name: 'Bay', revision: run, revisions: [run] }]),
    a,
  );
  set.run(JSON.stringify([{ kind: 'own', revision: run, revisions: [run] }]), b);
  set.run(JSON.stringify([{ kind: 'own', revision: owner, revisions: [run, owner] }]), c);
  db.exec(migrations.find((m) => m.version === '0047')!.sql);
  const q = new Enrichment(svc, WIKI, 'owner', 'owner-grant');
  const log = { info: vi.fn(), warn: vi.fn() };
  await dueIndex(svc).rebuild(log);
  expect(log.info).toHaveBeenCalledWith(
    expect.objectContaining({ checksCreated: 1, noLongerDue: 2 }),
    expect.stringContaining('rebuilt'),
  );
  expect(q.detail(c!).reasons).toEqual([{ kind: 'own', revision: owner, revisions: [owner] }]);
  expect(q.detail(b!).state).toBe('enriched');
  expect(q.openChecks('place')).toMatchObject([{ entity: a, neighbour: b, revision: run }]);
  const [h] = q.checks().checks;
  await q.resolve({ ...h!, outcome: 'consistent' });
  await dueIndex(svc).rebuild(log);
  expect(q.status('place')).toMatchObject({ due: 1, checks: 0 });
  svc.close();
});

it('re-derives converted checks under the #231 rules, closing enrichment fact additions as superseded', async () => {
  const db = openDatabase(':memory:');
  const migrations = loadMigrations(wikiMigrationsDir());
  for (const m of migrations) if (m.version < '0047') db.exec(m.sql);
  const svc = new WikiService(db);
  svc.createWiki(WIKI, 'Arkona', ARKONA_CALENDAR);
  // Seven page/neighbour pairs, each page's Notes mentioning its neighbour.
  const pageNames = ['Arch', 'Bay', 'Cape', 'Dune', 'Elm', 'Ford', 'Glen'];
  const neighbourNames = ['Harbour', 'Island', 'Jetty', 'Knoll', 'Lagoon', 'Marsh', 'Narrows'];
  const a: string[] = [],
    b: string[] = [],
    bb: string[] = [];
  for (let i = 0; i < 7; i++) {
    const refs = svc.edit(WIKI, OWNER, [
      make('$a', pageNames[i]!),
      make('$b', neighbourNames[i]!),
      { ...doc('$a'), ref: '$ad' },
      { ...doc('$b'), ref: '$bd' },
      {
        op: 'insert_block',
        document: '$ad',
        content: {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Overlooks ' },
            { type: 'mention', entity: '$b', words: neighbourNames[i]! },
          ],
        },
      },
      {
        op: 'insert_block',
        document: '$bd',
        ref: '$bb',
        content: paragraph(`${neighbourNames[i]} stands by the sea.`),
      },
    ]).refs;
    a.push(refs.$a!);
    b.push(refs.$b!);
    bb.push(refs.$bb!);
  }
  const ev = svc.edit(WIKI, OWNER, [make('$ev', 'Landing', 'event')]).refs.$ev!;
  db.exec(`INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,outcome,revisions)
 SELECT id,(SELECT max(application_seq) FROM revisions),type_key,1,1,'agent',1,'enriched','[]' FROM entities;
 INSERT INTO enrichment_due(entity_id,wiki_id,type_key,state,reasons,mask,priority,name,uid)
 SELECT id,wiki_id,type_key,'due','[]',16,4,display_name,uid FROM entities;`);
  const stream = svc.workstream(WIKI, 'Enrichment: Places', AGENT.author);
  const run = { ...AGENT, workstream: stream };
  // Facts, a link and a participant added to a neighbour by an enrichment
  // run: no prose, so under the #231 rules this revision creates no check.
  const facts = (i: number) =>
    svc.edit(WIKI, run, [
      { op: 'set_fact', subject: b[i]!, property: 'contained_in', value: { entity: a[i]! } },
      { op: 'set_fact', subject: b[i]!, property: 'controlled_by', value: { entity: a[i]! } },
      { op: 'set_link', from: b[i]!, rel: 'related', to: a[i]! },
      { op: 'link', from: ev, property: 'participant', to: b[i]! },
    ]).revision;
  const rev = [
    facts(0),
    svc.edit(WIKI, run, [write(bb[1]!, 'The island stands in the grey sea.')]).revision,
    svc.edit(WIKI, OWNER, [write(bb[2]!, 'The jetty stands by the cold sea.')]).revision,
    svc.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: b[3]!, property: 'contained_in', value: { entity: a[3]! } },
    ]).revision,
    svc.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: b[4]!, property: 'contained_in', value: { entity: a[4]! } },
    ]).revision,
    facts(5),
    facts(6),
  ];
  // The fifth revision carried out an owner's answer.
  const wikiId = svc.wiki(WIKI).id;
  const now = svc.store.now();
  db.prepare('INSERT INTO questions(uid,wiki_id,kind,text,created_at) VALUES(?,?,?,?,?)').run(
    svc.store.uid('q'),
    wikiId,
    'open',
    'Where does Lagoon stand?',
    now,
  );
  const question = db.prepare<[], { id: number }>('SELECT max(id) id FROM questions').get()!;
  const r5 = db.prepare<[string], { id: number }>('SELECT id FROM revisions WHERE uid=?').get(rev[4]!)!;
  db.prepare('INSERT INTO answer_outcome_revisions(question_id,revision_id) VALUES(?,?)').run(
    question.id,
    r5.id,
  );
  const set = db.prepare('UPDATE enrichment_due SET reasons=? WHERE uid=?');
  for (let i = 0; i < 7; i++)
    set.run(
      JSON.stringify([
        {
          kind: 'connected',
          entity: b[i]!,
          name: neighbourNames[i]!,
          revision: rev[i]!,
          revisions: [rev[i]!],
        },
      ]),
      a[i]!,
    );
  db.exec(migrations.find((m) => m.version === '0047')!.sql);
  const idOf = (uid: string) =>
    db.prepare<[string], { id: number }>('SELECT id FROM entities WHERE uid=?').get(uid)!.id;
  const maxSeq = db.prepare<[], { n: number }>('SELECT max(application_seq) n FROM revisions').get()!.n;
  // The sixth check is reserved (a live, unexpired hold); the seventh is already resolved.
  db.prepare(
    'INSERT INTO enrichment_check_holds(token,entity_id,neighbour,author,expires,application_seq) VALUES(?,?,?,?,?,?)',
  ).run(svc.store.uid('en'), idOf(a[5]!), idOf(b[5]!), AGENT.author, now + 6 * 3600_000, maxSeq);
  db.prepare(
    `INSERT INTO enrichment_check_holds(token,entity_id,neighbour,author,expires,application_seq,resolved_at,revisions)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(svc.store.uid('en'), idOf(a[6]!), idOf(b[6]!), OWNER.author, now, maxSeq, now, '[]');
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  const log = { info: vi.fn(), warn: vi.fn() };
  await dueIndex(svc).rebuild(log);
  expect(q.openChecks('place').map((c) => c.entity)).toEqual(expect.arrayContaining(a.slice(0, 6)));
  expect(q.openChecks('place')).toHaveLength(6);
  expect(q.detail(a[6]!).checks).toEqual([]);
  expect(q.status('place').checks).toBe(6);

  const reports = runUpgrades(svc, [ENRICHMENT_CHECKS_REDERIVED]);
  expect(reports).toHaveLength(1);
  const counts = reports[0]!.counts as Record<string, number | readonly string[]>;
  expect(counts).toMatchObject({
    checked: 5,
    kept: 4,
    closed: 1,
    reserved: 1,
    unexamined: 0,
    keptOwner: 1,
    keptOrdinary: 1,
    keptAnswers: 1,
    keptEnrichmentProse: 1,
    closedEnrichmentFacts: 1,
    checkedEnrichmentFacts: 1,
  });
  // The split by source sums to each total.
  for (const fate of ['checked', 'kept', 'closed'] as const)
    expect(
      ['Owner', 'Ordinary', 'Answers', 'EnrichmentProse', 'EnrichmentFacts'].reduce(
        (n, s) => n + (counts[fate + s] as number),
        0,
      ),
    ).toBe(counts[fate]);
  const passRevision = (counts.revisions as string[])[0]!;
  expect(counts.revisions).toHaveLength(1);

  const holds = (entity: string, neighbour: string) =>
    db
      .prepare<[number, number], { token: string; seq: number; resolved: number | null; revisions: string }>(
        'SELECT token,application_seq seq,resolved_at resolved,revisions FROM enrichment_check_holds WHERE entity_id=? AND neighbour=? ORDER BY token',
      )
      .all(idOf(entity), idOf(neighbour));
  // The closed check is recorded as superseded by the pass's one revision,
  // its baseline covering exactly the revision examined - never as consistent.
  const closed = holds(a[0]!, b[0]!);
  expect(closed).toHaveLength(1);
  expect(closed[0]!.resolved).not.toBeNull();
  expect(JSON.parse(closed[0]!.revisions)).toEqual({ superseded: passRevision });
  expect(closed[0]!.seq).toBe(
    db
      .prepare<[string], { seq: number }>('SELECT application_seq seq FROM revisions WHERE uid=?')
      .get(rev[0]!)!.seq,
  );
  // The reserved and already resolved checks are untouched.
  const reserved = holds(a[5]!, b[5]!);
  expect(reserved).toHaveLength(1);
  expect(reserved[0]!.resolved).toBeNull();
  const resolved = holds(a[6]!, b[6]!);
  expect(resolved).toHaveLength(1);
  expect(resolved[0]!.revisions).toBe('[]');

  await dueIndex(svc).rebuild(log);
  expect(q.detail(a[0]!).checks).toEqual([]);
  for (const i of [1, 2, 3, 4, 5]) expect(q.detail(a[i]!).checks).toHaveLength(1);
  expect(q.status('place').checks).toBe(5);

  // A check the pass kept still resolves normally afterwards, and its
  // resolution is a genuine consistent (an empty revision list).
  const [h] = q.checks({ type: 'place', limit: 1 }).checks;
  expect(h!.entity).toBe(a[1]);
  await q.resolve({ ...h!, outcome: 'consistent' });
  expect(q.detail(a[1]!).checks).toEqual([]);
  expect(
    holds(a[1]!, b[1]!)
      .filter((r) => r.resolved !== null)
      .at(-1)!.revisions,
  ).toBe('[]');

  // The pass runs once only: a second start finds it recorded and does nothing.
  expect(runUpgrades(svc, [ENRICHMENT_CHECKS_REDERIVED])).toEqual([]);
  expect(holds(a[0]!, b[0]!)).toHaveLength(1);

  // Reverting the pass's revision restores the closed check.
  svc.revert(WIKI, passRevision, OWNER);
  await dueIndex(svc).rebuild(log);
  expect(holds(a[0]!, b[0]!)).toHaveLength(0);
  expect(q.detail(a[0]!).checks).toMatchObject([{ entity: b[0], revisions: [rev[0]] }]);
  svc.close();
});

it('creates no check for a link-only, dash-only or design-history edit (21 December rules)', async () => {
  const { svc, q, a, c, bb } = world();
  await finish(q);
  // A link-only edit: the same words, with one of them now linked by
  // mention markup. (A graph link itself is a fact-like change and keeps
  // the old rule; it is the prose link that changes no words.)
  svc.edit(WIKI, AGENT, [
    {
      op: 'edit_block',
      block: bb,
      content: {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'It has a ' },
          { type: 'mention', entity: a, words: 'lighthouse' },
          { type: 'text', text: '.' },
        ],
      },
    },
  ]);
  await settle(q);
  expect(q.detail(a).checks).toEqual([]);
  expect(q.detail(c).checks).toEqual([]);
  // A dash alone changes no words: the journal comparison drops dashes.
  svc.edit(WIKI, AGENT, [write(bb, 'It has a light-house.')]);
  await settle(q);
  expect(q.detail(a).checks).toEqual([]);
  svc.edit(
    WIKI,
    {
      ...AGENT,
      summary: "Design history removed (owner's rule of 18 December): superseded draft notes",
    },
    [write(bb, 'It has two lighthouses.')],
  );
  await settle(q);
  expect(q.detail(a).checks).toEqual([]);
});

// Renamed on purpose (FB-132, 22 December rule): an enrichment run no longer
// creates a check even for a changed block mentioning the page. The original
// name ("creates an enrichment check only for a changed block mentioning the
// page") described the abolished rule. The assertions stand, because Arch's
// check on Port comes from Port's creation (an owner edit); the last one is
// added, to show the run's revision is no longer cited.
it('adds no enrichment check for a changed block mentioning the page, nor for its circle (22 December rule)', async () => {
  const { svc, q, a, c } = world();
  const { refs } = svc.edit(WIKI, OWNER, [
    make('$p', 'Port'),
    { ...doc('$p'), ref: '$pd' },
    {
      op: 'insert_block',
      document: '$pd',
      ref: '$pb',
      content: {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'The road reaches ' },
          { type: 'mention', entity: a, words: 'Arch' },
          { type: 'text', text: ' by noon.' },
        ],
      },
    },
    { op: 'set_link', from: c, rel: 'related', to: '$p' },
    { op: 'set_link', from: '$p', rel: 'related', to: a },
  ]);
  await finish(q);
  // Cape already holds a check from Port's creation (an owner edit, which
  // keeps the old rule); the run's edit must add nothing for Cape.
  const capeBefore = q.detail(c).checks;
  const stream = svc.workstream(WIKI, 'Enrichment: Ports', AGENT.author);
  // The new wording names Arch in plain text (no mention markup left), and
  // mentions neither Cape nor its names, though both are linked to Port.
  const runRev = svc.edit(WIKI, { ...AGENT, workstream: stream }, [
    write(refs.$pb!, 'The road reaches Arch by dusk.'),
  ]).revision;
  await settle(q);
  expect(q.detail(a).checks).toMatchObject([{ entity: refs.$p }]);
  expect(q.detail(c).checks).toEqual(capeBefore);
  expect(q.detail(a).checks[0]!.revisions).not.toContain(runRev);
});

it('creates a check for an ordinary worded change to an unrelated block (21 December rules)', async () => {
  const { svc, q, a, b, bb } = world();
  await finish(q);
  svc.edit(WIKI, AGENT, [write(bb, 'The beacon was repainted green.')]);
  await settle(q);
  expect(q.detail(a).checks).toMatchObject([{ entity: b }]);
});

it('still checks the whole circle for an owner edit (21 December rules)', async () => {
  const { svc, q, a, b } = world();
  const d = svc.edit(WIKI, OWNER, [
    make('$d', 'Delta'),
    { op: 'set_link', from: '$d', rel: 'related', to: b },
  ]).refs.$d!;
  await finish(q);
  svc.edit(WIKI, OWNER, [{ op: 'set_fact', subject: b, property: 'name', value: { text: 'East Bay' } }]);
  await settle(q);
  expect(q.detail(a).checks).toMatchObject([{ entity: b }]);
  expect(q.detail(d).checks).toMatchObject([{ entity: b }]);
});

it('FB-132 an enrichment run raises no connected check', async () => {
  const { svc, q, a, c } = world();
  const { refs } = svc.edit(WIKI, OWNER, [
    make('$p', 'Port'),
    { ...doc('$p'), ref: '$pd' },
    {
      op: 'insert_block',
      document: '$pd',
      ref: '$pb',
      content: {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'The road reaches ' },
          { type: 'mention', entity: a, words: 'Arch' },
          { type: 'text', text: ' by noon.' },
        ],
      },
    },
    { op: 'set_link', from: c, rel: 'related', to: '$p' },
    { op: 'set_link', from: '$p', rel: 'related', to: a },
  ]);
  const port = refs.$p!;
  const linking = (words: string) => ({
    op: 'edit_block',
    block: refs.$pb!,
    content: {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'The road reaches ' },
        { type: 'mention', entity: a, words: 'Arch' },
        { type: 'text', text: ` ${words}.` },
      ],
    },
  });
  await finish(q);
  const archBefore = q.detail(a).checks;
  const capeBefore = q.detail(c).checks;
  const portBefore = q.detail(port);
  // An enrichment run's worded change to Port's block, which links Arch (and
  // so mentions it by construction): no check on Arch, nor on Cape.
  const stream = svc.workstream(WIKI, 'Enrichment: Ports', AGENT.author);
  const runRev = svc.edit(WIKI, { ...AGENT, workstream: stream }, [linking('by dusk')]).revision;
  await settle(q);
  expect(q.detail(a).checks).toEqual(archBefore);
  expect(q.detail(c).checks).toEqual(capeBefore);
  // The run's own page is unaffected: no own reason, the same state.
  expect(q.detail(port).state).toBe(portBefore.state);
  expect(q.detail(port).reasons).toEqual(portBefore.reasons);
  // An ordinary chat's worded change to the same block still checks Arch.
  const ordinary = svc.edit(WIKI, AGENT, [linking('at dawn')]).revision;
  await settle(q);
  const archCheck = q.detail(a).checks.find((x) => x.entity === port);
  expect(archCheck?.revisions).toContain(ordinary);
  expect(archCheck?.revisions).not.toContain(runRev);
  // The owner's own edit still checks the whole circle.
  const owner = svc.edit(WIKI, OWNER, [
    { op: 'set_fact', subject: port, property: 'name', value: { text: 'Old Port' } },
  ]).revision;
  await settle(q);
  for (const page of [a, c])
    expect(q.detail(page).checks.find((x) => x.entity === port)?.revisions).toContain(owner);
});

it('re-derives open checks under the 21 December rules, closing those no real change would now create', async () => {
  const db = openDatabase(':memory:');
  const migrations = loadMigrations(wikiMigrationsDir());
  for (const m of migrations) if (m.version < '0047') db.exec(m.sql);
  const svc = new WikiService(db);
  svc.createWiki(WIKI, 'Arkona', ARKONA_CALENDAR);
  // Ten pages and nine neighbours (pages 3 and 4 share neighbour 3).
  const pageNames = [
    'Alpha',
    'Bravo',
    'Charlie',
    'Delta',
    'Echo',
    'Foxtrot',
    'Golf',
    'Hotel',
    'India',
    'Juliet',
  ];
  const neighbourNames = ['Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra'];
  const pairNeighbour = [0, 1, 2, 3, 3, 4, 5, 6, 7, 8];
  const a: string[] = [];
  const b: string[] = [];
  const bb: string[] = [];
  let mentionBlock = '';
  for (let n = 0; n < neighbourNames.length; n++) {
    const pageIdx = pairNeighbour.indexOf(n);
    const refs = svc.edit(WIKI, OWNER, [
      make('$a', pageNames[pageIdx]!),
      ...(n === 3 ? [make('$a4', pageNames[4]!)] : []),
      make('$b', neighbourNames[n]!),
      { ...doc('$a'), ref: '$ad' },
      { ...doc('$b'), ref: '$bd' },
      {
        op: 'insert_block',
        document: '$ad',
        content: {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Overlooks ' },
            { type: 'mention', entity: '$b', words: neighbourNames[n]! },
          ],
        },
      },
      {
        op: 'insert_block',
        document: '$bd',
        ref: '$bb',
        content: paragraph(`${neighbourNames[n]} stands by the sea.`),
      },
      ...(n === 3
        ? [
            {
              op: 'insert_block',
              document: '$bd',
              ref: '$mb',
              content: {
                type: 'paragraph',
                content: [
                  { type: 'text', text: 'Ferries reach ' },
                  { type: 'mention', entity: '$a', words: pageNames[3]! },
                  { type: 'text', text: ' by noon.' },
                ],
              },
            },
            { op: 'set_link', from: '$a4', rel: 'related', to: '$b' },
          ]
        : []),
    ]).refs;
    a[pageIdx] = refs.$a!;
    if (n === 3) {
      a[4] = refs.$a4!;
      mentionBlock = refs.$mb!;
    }
    b[n] = refs.$b!;
    bb[n] = refs.$bb!;
  }
  // The dash-only pair's neighbour starts with an em dash in its text (the
  // writer normally replaces it; the mock lets the fixture keep it).
  const oldDash = vi.spyOn(Dashes.prototype, 'text').mockImplementation((s) => s);
  try {
    svc.edit(WIKI, OWNER, [write(bb[1]!, 'The east—west shore.')]);
  } finally {
    oldDash.mockRestore();
  }
  db.exec(`INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,outcome,revisions)
 SELECT id,(SELECT max(application_seq) FROM revisions),type_key,1,1,'agent',1,'enriched','[]' FROM entities;
 INSERT INTO enrichment_due(entity_id,wiki_id,type_key,state,reasons,mask,priority,name,uid)
 SELECT id,wiki_id,type_key,'due','[]',16,4,display_name,uid FROM entities;`);
  const stream = svc.workstream(WIKI, 'Enrichment: Places', AGENT.author);
  const run = { ...AGENT, workstream: stream };
  const rev = [
    // 0: an ordinary chat's link-only edit: the same words, with Alpha's
    // name now linked by mention markup.
    svc.edit(WIKI, AGENT, [
      {
        op: 'edit_block',
        block: bb[0]!,
        content: {
          type: 'paragraph',
          content: [
            { type: 'mention', entity: a[0]!, words: neighbourNames[0]! },
            { type: 'text', text: ' stands by the sea.' },
          ],
        },
      },
    ]).revision,
    // 1: an ordinary chat's dash-only edit.
    svc.edit(WIKI, AGENT, [write(bb[1]!, 'The east-west shore.')]).revision,
    // 2: an ordinary chat's design-history removal (words change; not canon).
    svc.edit(
      WIKI,
      {
        ...AGENT,
        summary: "Design history removed (owner's rule of 18 December): superseded draft notes",
      },
      [write(bb[2]!, 'The marsh was drained in spring.')],
    ).revision,
    // 3: an enrichment run's worded edit to a block mentioning Delta (page 3).
    svc.edit(WIKI, run, [
      {
        op: 'edit_block',
        block: mentionBlock,
        content: {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Ferries now reach ' },
            { type: 'mention', entity: a[3]!, words: pageNames[3]! },
            { type: 'text', text: ' at dawn.' },
          ],
        },
      },
    ]).revision,
    // 5: an ordinary chat's worded edit to an unrelated block.
    svc.edit(WIKI, AGENT, [write(bb[4]!, 'The beacon was repainted green.')]).revision,
    // 6: an owner's fact change (the whole circle keeps its check).
    svc.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: b[5]!, property: 'name', value: { text: 'Papa Major' } },
    ]).revision,
    // 7: a worded edit that carried out an owner's answer (linked below).
    svc.edit(WIKI, AGENT, [write(bb[6]!, 'The quay was lengthened in summer.')]).revision,
    // 8: an owner's worded edit (its check is reserved before the pass).
    svc.edit(WIKI, OWNER, [write(bb[7]!, 'The harbour silted up in winter.')]).revision,
    // 9: an owner's worded edit (its check is resolved before the pass).
    svc.edit(WIKI, OWNER, [write(bb[8]!, 'The point was fortified in autumn.')]).revision,
  ];
  const pairRev = [rev[0]!, rev[1]!, rev[2]!, rev[3]!, rev[3]!, rev[4]!, rev[5]!, rev[6]!, rev[7]!, rev[8]!];
  const wikiId = svc.wiki(WIKI).id;
  const now = svc.store.now();
  db.prepare('INSERT INTO questions(uid,wiki_id,kind,text,created_at) VALUES(?,?,?,?,?)').run(
    svc.store.uid('q'),
    wikiId,
    'open',
    'Was the quay lengthened?',
    now,
  );
  const question = db.prepare<[], { id: number }>('SELECT max(id) id FROM questions').get()!;
  const rAnswer = db.prepare<[string], { id: number }>('SELECT id FROM revisions WHERE uid=?').get(rev[6]!)!;
  db.prepare('INSERT INTO answer_outcome_revisions(question_id,revision_id) VALUES(?,?)').run(
    question.id,
    rAnswer.id,
  );
  const set = db.prepare('UPDATE enrichment_due SET reasons=? WHERE uid=?');
  for (let i = 0; i < 10; i++)
    set.run(
      JSON.stringify([
        {
          kind: 'connected',
          entity: b[pairNeighbour[i]!]!,
          name: neighbourNames[pairNeighbour[i]!]!,
          revision: pairRev[i]!,
          revisions: [pairRev[i]!],
        },
      ]),
      a[i]!,
    );
  db.exec(migrations.find((m) => m.version === '0047')!.sql);
  // The stored rows a restart would find: the checks as the old rules
  // materialised them, before any rebuild under the new rules. The pass runs
  // at start-up, ahead of that rebuild, so write them as stored.
  const idOf = (uid: string) =>
    db.prepare<[string], { id: number }>('SELECT id FROM entities WHERE uid=?').get(uid)!.id;
  const seqOf = (uid: string) =>
    db.prepare<[string], { seq: number }>('SELECT application_seq seq FROM revisions WHERE uid=?').get(uid)!
      .seq;
  const put = db.prepare('UPDATE enrichment_due SET checks=?,check_count=1 WHERE uid=?');
  for (let i = 0; i < 10; i++)
    put.run(
      JSON.stringify([
        {
          neighbour: idOf(b[pairNeighbour[i]!]!),
          entity: b[pairNeighbour[i]!]!,
          name: neighbourNames[pairNeighbour[i]!]!,
          revision: pairRev[i]!,
          revisions: [pairRev[i]!],
          oldest: seqOf(pairRev[i]!),
          baseline: 0,
        },
      ]),
      a[i]!,
    );
  // Page 8's check is reserved (a live, unexpired hold); page 9's was already
  // resolved, at exactly its contributing revision's sequence.
  db.prepare(
    'INSERT INTO enrichment_check_holds(token,entity_id,neighbour,author,expires,application_seq) VALUES(?,?,?,?,?,?)',
  ).run(svc.store.uid('en'), idOf(a[8]!), idOf(b[7]!), AGENT.author, now + 6 * 3600_000, seqOf(rev[7]!));
  db.prepare(
    `INSERT INTO enrichment_check_holds(token,entity_id,neighbour,author,expires,application_seq,resolved_at,revisions)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(svc.store.uid('en'), idOf(a[9]!), idOf(b[8]!), OWNER.author, now, seqOf(rev[8]!), now, '[]');
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  expect(q.openChecks('place')).toHaveLength(10);

  const reports = runUpgrades(svc, [ENRICHMENT_CHECKS_REAL_CHANGES]);
  expect(reports).toHaveLength(1);
  const counts = reports[0]!.counts as Record<string, number | readonly string[]>;
  expect(counts).toMatchObject({
    checked: 8,
    kept: 4,
    closed: 4,
    reserved: 1,
    unexamined: 0,
    alreadyResolved: 1,
    keptOwner: 1,
    keptOrdinary: 1,
    keptAnswers: 1,
    keptEnrichmentProse: 1,
    closedOrdinary: 3,
    closedEnrichmentFacts: 1,
  });
  for (const fate of ['checked', 'kept', 'closed'] as const)
    expect(
      ['Owner', 'Ordinary', 'Answers', 'EnrichmentProse', 'EnrichmentFacts'].reduce(
        (n, s) => n + (counts[fate + s] as number),
        0,
      ),
    ).toBe(counts[fate]);
  const passRevision = (counts.revisions as string[])[0]!;
  expect(counts.revisions).toHaveLength(1);

  const holds = (entity: string, neighbour: string) =>
    db
      .prepare<[number, number], { token: string; seq: number; resolved: number | null; revisions: string }>(
        'SELECT token,application_seq seq,resolved_at resolved,revisions FROM enrichment_check_holds WHERE entity_id=? AND neighbour=? ORDER BY token',
      )
      .all(idOf(entity), idOf(neighbour));
  // A closed check is superseded by the pass's one revision, never consistent.
  const closedHold = holds(a[0]!, b[0]!);
  expect(closedHold).toHaveLength(1);
  expect(JSON.parse(closedHold[0]!.revisions)).toEqual({ superseded: passRevision });
  // The guard: page 9's genuine resolution stands alone, with no superseded
  // hold added; page 8's live hold is untouched.
  expect(holds(a[9]!, b[8]!)).toHaveLength(1);
  expect(holds(a[9]!, b[8]!)[0]!.revisions).toBe('[]');
  expect(holds(a[8]!, b[7]!)[0]!.resolved).toBeNull();

  const log = { info: vi.fn(), warn: vi.fn() };
  await dueIndex(svc).rebuild(log);
  for (const i of [0, 1, 2, 4, 9]) expect(q.detail(a[i]!).checks).toEqual([]);
  for (const i of [3, 5, 6, 7, 8]) expect(q.detail(a[i]!).checks).toHaveLength(1);

  // The pass runs once only.
  expect(runUpgrades(svc, [ENRICHMENT_CHECKS_REAL_CHANGES])).toEqual([]);

  // Reverting the pass's revision restores the closed checks.
  svc.revert(WIKI, passRevision, OWNER);
  await dueIndex(svc).rebuild(log);
  expect(holds(a[0]!, b[0]!)).toHaveLength(0);
  expect(q.detail(a[0]!).checks).toMatchObject([{ entity: b[0], revisions: [rev[0]] }]);
  svc.close();
});

it('FB-132 closes the open checks raised only by enrichment runs, once, as superseded and revertible', async () => {
  const db = openDatabase(':memory:');
  const migrations = loadMigrations(wikiMigrationsDir());
  for (const m of migrations) if (m.version < '0047') db.exec(m.sql);
  const svc = new WikiService(db);
  svc.createWiki(WIKI, 'Arkona', ARKONA_CALENDAR);
  // Eight pages, each with a neighbour of its own that its prose mentions.
  const pageNames = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel'];
  const neighbourNames = ['Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Quebec', 'Romeo'];
  const a: string[] = [];
  const b: string[] = [];
  const bb: string[] = [];
  for (let n = 0; n < pageNames.length; n++) {
    const refs = svc.edit(WIKI, OWNER, [
      make('$a', pageNames[n]!),
      make('$b', neighbourNames[n]!),
      { ...doc('$a'), ref: '$ad' },
      { ...doc('$b'), ref: '$bd' },
      {
        op: 'insert_block',
        document: '$ad',
        content: {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Overlooks ' },
            { type: 'mention', entity: '$b', words: neighbourNames[n]! },
          ],
        },
      },
      {
        op: 'insert_block',
        document: '$bd',
        ref: '$bb',
        content: {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Ferries reach ' },
            { type: 'mention', entity: '$a', words: pageNames[n]! },
            { type: 'text', text: ' by noon.' },
          ],
        },
      },
    ]).refs;
    a[n] = refs.$a!;
    b[n] = refs.$b!;
    bb[n] = refs.$bb!;
  }
  db.exec(`INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,outcome,revisions)
 SELECT id,(SELECT max(application_seq) FROM revisions),type_key,1,1,'agent',1,'enriched','[]' FROM entities;
 INSERT INTO enrichment_due(entity_id,wiki_id,type_key,state,reasons,mask,priority,name,uid)
 SELECT id,wiki_id,type_key,'due','[]',16,4,display_name,uid FROM entities;`);
  const stream = svc.workstream(WIKI, 'Enrichment: Places', AGENT.author);
  const run = { ...AGENT, workstream: stream };
  const reword = (n: number, words: string) => ({
    op: 'edit_block',
    block: bb[n]!,
    content: {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Ferries reach ' },
        { type: 'mention', entity: a[n]!, words: pageNames[n]! },
        { type: 'text', text: ` ${words}.` },
      ],
    },
  });
  const rename = (n: number) => ({
    op: 'set_fact',
    subject: b[n]!,
    property: 'name',
    value: { text: `${neighbourNames[n]} Major` },
  });
  // Each pair's contributing revisions, oldest first.
  const pairRevs: string[][] = [
    // 0: an ordinary chat's worded edit (kept).
    [svc.edit(WIKI, AGENT, [reword(0, 'at dawn')]).revision],
    // 1: the owner's fact change (kept).
    [svc.edit(WIKI, OWNER, [rename(1)]).revision],
    // 2: a worded edit that carried out an owner's answer (kept; linked below).
    [svc.edit(WIKI, AGENT, [reword(2, 'in summer')]).revision],
    // 3: an enrichment run's worded edit (closed, prose).
    [svc.edit(WIKI, run, [reword(3, 'at dusk')]).revision],
    // 4: an enrichment run's fact change (closed, facts).
    [svc.edit(WIKI, run, [rename(4)]).revision],
    // 5: an enrichment run's worded edit, then an ordinary chat's (kept).
    [
      svc.edit(WIKI, run, [reword(5, 'in spring')]).revision,
      svc.edit(WIKI, AGENT, [reword(5, 'in autumn')]).revision,
    ],
    // 6: an enrichment run's worded edit, its check reserved before the pass.
    [svc.edit(WIKI, run, [reword(6, 'in winter')]).revision],
    // 7: an enrichment run's worded edit, its check already resolved.
    [svc.edit(WIKI, run, [reword(7, 'at midnight')]).revision],
  ];
  const wikiId = svc.wiki(WIKI).id;
  const now = svc.store.now();
  db.prepare('INSERT INTO questions(uid,wiki_id,kind,text,created_at) VALUES(?,?,?,?,?)').run(
    svc.store.uid('q'),
    wikiId,
    'open',
    'When do the ferries reach Charlie?',
    now,
  );
  const question = db.prepare<[], { id: number }>('SELECT max(id) id FROM questions').get()!;
  const revId = (uid: string) =>
    db.prepare<[string], { id: number }>('SELECT id FROM revisions WHERE uid=?').get(uid)!.id;
  db.prepare('INSERT INTO answer_outcome_revisions(question_id,revision_id) VALUES(?,?)').run(
    question.id,
    revId(pairRevs[2]![0]!),
  );
  const set = db.prepare('UPDATE enrichment_due SET reasons=? WHERE uid=?');
  for (let i = 0; i < pageNames.length; i++)
    set.run(
      JSON.stringify([
        {
          kind: 'connected',
          entity: b[i]!,
          name: neighbourNames[i]!,
          revision: pairRevs[i]!.at(-1)!,
          revisions: pairRevs[i]!,
        },
      ]),
      a[i]!,
    );
  db.exec(migrations.find((m) => m.version === '0047')!.sql);
  // The stored rows a restart would find, written as the pass sees them.
  const idOf = (uid: string) =>
    db.prepare<[string], { id: number }>('SELECT id FROM entities WHERE uid=?').get(uid)!.id;
  const seqOf = (uid: string) =>
    db.prepare<[string], { seq: number }>('SELECT application_seq seq FROM revisions WHERE uid=?').get(uid)!
      .seq;
  const put = db.prepare('UPDATE enrichment_due SET checks=?,check_count=1 WHERE uid=?');
  for (let i = 0; i < pageNames.length; i++)
    put.run(
      JSON.stringify([
        {
          neighbour: idOf(b[i]!),
          entity: b[i]!,
          name: neighbourNames[i]!,
          revision: pairRevs[i]!.at(-1)!,
          revisions: pairRevs[i]!,
          oldest: seqOf(pairRevs[i]![0]!),
          baseline: 0,
        },
      ]),
      a[i]!,
    );
  db.prepare(
    'INSERT INTO enrichment_check_holds(token,entity_id,neighbour,author,expires,application_seq) VALUES(?,?,?,?,?,?)',
  ).run(
    svc.store.uid('en'),
    idOf(a[6]!),
    idOf(b[6]!),
    AGENT.author,
    now + 6 * 3600_000,
    seqOf(pairRevs[6]![0]!),
  );
  db.prepare(
    `INSERT INTO enrichment_check_holds(token,entity_id,neighbour,author,expires,application_seq,resolved_at,revisions)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(svc.store.uid('en'), idOf(a[7]!), idOf(b[7]!), OWNER.author, now, seqOf(pairRevs[7]![0]!), now, '[]');
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  expect(q.openChecks('place')).toHaveLength(8);

  const reports = runUpgrades(svc, [ENRICHMENT_RUN_CHECKS_CLOSED]);
  expect(reports).toHaveLength(1);
  const counts = reports[0]!.counts as Record<string, number | readonly string[]>;
  const split = Object.fromEntries(
    ['checked', 'kept', 'closed'].flatMap((fate) =>
      ['Owner', 'Ordinary', 'Answers', 'EnrichmentProse', 'EnrichmentFacts'].map((s) => [fate + s, 0]),
    ),
  );
  expect(counts).toEqual({
    ...split,
    checked: 6,
    kept: 4,
    closed: 2,
    reserved: 1,
    unexamined: 0,
    alreadyResolved: 1,
    checkedOwner: 1,
    checkedOrdinary: 2,
    checkedAnswers: 1,
    checkedEnrichmentProse: 1,
    checkedEnrichmentFacts: 1,
    keptOwner: 1,
    keptOrdinary: 2,
    keptAnswers: 1,
    closedEnrichmentProse: 1,
    closedEnrichmentFacts: 1,
    revisions: [expect.any(String)],
  });
  for (const fate of ['checked', 'kept', 'closed'] as const)
    expect(
      ['Owner', 'Ordinary', 'Answers', 'EnrichmentProse', 'EnrichmentFacts'].reduce(
        (n, s) => n + (counts[fate + s] as number),
        0,
      ),
    ).toBe(counts[fate]);
  const passRevision = (counts.revisions as string[])[0]!;

  const holds = (i: number) =>
    db
      .prepare<[number, number], { seq: number; resolved: number | null; revisions: string }>(
        'SELECT application_seq seq,resolved_at resolved,revisions FROM enrichment_check_holds WHERE entity_id=? AND neighbour=?',
      )
      .all(idOf(a[i]!), idOf(b[i]!));
  // Only the enrichment-run checks are closed, as superseded by the pass's
  // one revision (never as consistent), at their latest contributing revision.
  for (const i of [3, 4]) {
    expect(holds(i)).toHaveLength(1);
    expect(holds(i)[0]!.resolved).not.toBeNull();
    expect(holds(i)[0]).toMatchObject({
      seq: seqOf(pairRevs[i]![0]!),
      revisions: JSON.stringify({ superseded: passRevision }),
    });
  }
  for (const i of [0, 1, 2, 5]) expect(holds(i)).toEqual([]);
  // The reserved check's live hold is untouched; the guard leaves the
  // genuine resolution alone, with no superseded hold added.
  expect(holds(6)).toMatchObject([{ resolved: null }]);
  expect(holds(7)).toEqual([{ seq: seqOf(pairRevs[7]![0]!), resolved: now, revisions: '[]' }]);

  const log = { info: vi.fn(), warn: vi.fn() };
  await dueIndex(svc).rebuild(log);
  for (const i of [3, 4, 7]) expect(q.detail(a[i]!).checks).toEqual([]);
  for (const i of [0, 1, 2, 5, 6]) expect(q.detail(a[i]!).checks).toHaveLength(1);

  // The pass runs once only.
  expect(runUpgrades(svc, [ENRICHMENT_RUN_CHECKS_CLOSED])).toEqual([]);

  // Reverting the pass's revision restores the closed checks.
  svc.revert(WIKI, passRevision, OWNER);
  await dueIndex(svc).rebuild(log);
  for (const i of [3, 4]) {
    expect(holds(i)).toEqual([]);
    expect(q.detail(a[i]!).checks).toMatchObject([{ entity: b[i], revisions: pairRevs[i] }]);
  }
  svc.close();
});

it('keeps checks through a first live completion, in order across expiry and reissue', async () => {
  const { svc, q, a, b, c } = world();
  svc.edit(WIKI, OWNER, prose(c, 'Earlier'));
  svc.edit(WIKI, OWNER, prose(a, 'Later'));
  await finish(q);
  const { checks, expires } = q.checks({ limit: 1 });
  expect(checks).toMatchObject([{ entity: b, neighbour: c }]);
  expect(q.checks().checks).toMatchObject([{ entity: b, neighbour: a }]);
  expect(() => q.resolve({ entity: b, outcome: 'consistent' })).toThrow(/Several/);
  await q.resolve({ entity: b, neighbour: a, outcome: 'consistent' });
  vi.spyOn(svc.store, 'now').mockReturnValue(expires);
  expect(() => q.resolve({ handout: checks[0]!.handout, outcome: 'consistent' })).toThrow(/live check/);
  const second = q.checks().checks;
  expect(second).toMatchObject([{ entity: b, neighbour: c }]);
  expect(second[0]!.handout).not.toBe(checks[0]!.handout);
});

it.each(['record', 'resolve'] as const)(
  'requires the creator’s verified grant for %s with a valid handout',
  async (action) => {
    const { svc, q } = await checkWorld();
    const h =
      action === 'record'
        ? q.next({ type: 'place', limit: 1 }).entities[0]!
        : q.checks({ limit: 1 }).checks[0]!;
    const mine = new Enrichment(svc, WIKI, 'Renamed connection', 'grant_1');
    const cite = (revision: string) =>
      action === 'record'
        ? mine.record({ handout: h.handout, outcome: 'enriched', revisions: [revision] })
        : mine.resolve({ handout: h.handout, revisions: [revision] });
    const edit = (name: string, principalId?: string) =>
      svc.edit(WIKI, { author: AGENT.author, principalId }, [doc(h.entity, name)]).revision;
    const foreign = edit('Foreign', 'grant_2');
    const legacy = edit('Unidentified');
    const own = edit('Own', 'grant_1');
    const shared = svc.openRevision(WIKI, verifiedAgent);
    svc.addOperations(shared, [doc(h.entity, 'Shared')], { principalId: 'grant_2' });
    svc.apply(shared, verifiedAgent.principalId);
    const before = q.detail(h.entity);
    const held = q.recover();
    expect(() => cite(foreign)).toThrow(/another connection/);
    expect(() => cite(legacy)).toThrow(/without verified connection provenance/);
    expect(() => cite(shared)).toThrow(/changes to its draft/);
    expect(q.recover()).toEqual(held);
    expect(q.detail(h.entity)).toEqual(before);
    await cite(own);
    expect(q.recover().handouts).toHaveLength(0);
  },
);

it('UI-1 the reasons are counted per type', async () => {
  const { svc, q, a, b, bb } = world();
  await finish(q);
  // Bay is edited and flagged (two reasons, one page), Arch only flagged, Delta never enriched.
  svc.edit(WIKI, OWNER, [write(bb, 'The lighthouse was rebuilt.')]);
  q.flag({ entity: b }, true);
  q.flag({ entity: a }, true);
  svc.edit(WIKI, OWNER, [make('$d', 'Delta')]);
  svc.edit(WIKI, OWNER, [make('$k', 'Keep', 'character')]);
  await settle(q);
  const tools = toolsOf(svc);
  const status = async (type: string) =>
    (await call(tools, 'wiki_enrichment', { action: 'status', type })).body as {
      reasons: Record<string, number>;
      total: number;
      due: number;
    };
  const check = async () => {
    for (const t of q.overview()) {
      const s = await status(t.type);
      expect(t.reasons, t.type).toEqual(s.reasons);
      expect(t.total, t.type).toBe(s.total);
    }
  };
  const place = () => q.overview().find((t) => t.type === 'place')!;
  expect(place()).toMatchObject({ due: 3, total: 4, reasons: { owner: 2, never: 1, checklist: 0 } });
  expect(place().reasons.own).toBeGreaterThan(0);
  expect(q.overview().find((t) => t.type === 'character')).toMatchObject({
    due: 1,
    total: 1,
    reasons: { owner: 0, never: 1, own: 0, checklist: 0 },
  });
  await check();
  // A page handed out counts as in progress, not under its reasons, on both sides.
  q.next({ type: 'place', limit: 1 });
  expect(place()).toMatchObject({ inProgress: 1, total: 4 });
  await check();
});
