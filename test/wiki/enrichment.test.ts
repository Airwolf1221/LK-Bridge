import { expect, it, vi } from 'vitest';
import { WIKI_DASHES } from '../../src/wiki/dash-repair.js';
import { Dashes } from '../../src/wiki/dashes.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { clearInferences, ENRICHMENT_INFERRED, inferences } from '../../src/wiki/enrichment-inference.js';
import { EVENT_CATEGORIES, runUpgrades } from '../../src/wiki/upgrades.js';
import { day, freshWiki, importTypedWiki, WIKI } from './helpers.js';
import { AGENT, OWNER, toolsOf, call } from './w5a-tools.js';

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
  const q = new Enrichment(svc, WIKI, AGENT.author);
  return { svc, q, a: refs.$a!, b: refs.$b!, c: refs.$c!, bb: refs.$bb! };
}
function finish(q: Enrichment, type = 'place') {
  for (const h of q.next({ type, limit: 20 }).entities) q.record({ handout: h.handout, outcome: 'enriched' });
}

it('reserves in an immediate transaction and credits only cited edits, even across an older draft applied later', () => {
  const { svc, q, a, b } = world();
  const draft = svc.openRevision(WIKI, OWNER);
  svc.addOperations(draft, [doc(a, 'From an earlier draft')]);
  const h = q.next({ type: 'place', limit: 1 }).entities[0]!;
  expect(h.entity).toBe(a);
  const other = new Enrichment(svc, WIKI, 'someone');
  expect(other.next({ type: 'place' }).entities.map((p) => p.entity)).not.toContain(a);
  expect(() => other.record({ ...h, outcome: 'enriched' })).toThrow(/handout/);
  const edit = svc.edit(WIKI, AGENT, [doc(a, 'Notes from the agent')]);
  svc.apply(draft);
  const elsewhere = svc.edit(WIKI, AGENT, prose(b, 'Other'));
  for (const revision of [draft, elsewhere.revision])
    expect(() => q.record({ ...h, outcome: 'enriched', revisions: [revision] })).toThrow(/own applied/);
  const result = q.record({ ...h, outcome: 'enriched', revisions: [edit.revision] });
  expect(result.reasons).toEqual([
    { kind: 'own', revision: draft },
    { kind: 'connected', name: 'Bay', entity: b, revision: elsewhere.revision },
  ]);
  expect(() => q.record({ ...h, outcome: 'enriched' })).toThrow(/handout/);
  const next = q.next({ type: 'place' }).entities[0]!;
  const fix = svc.edit(WIKI, AGENT, [doc(a, 'Second pass')]);
  expect(q.record({ ...next, outcome: 'enriched', revisions: [fix.revision] }).state).toBe('enriched');
  expect(q.detail(a).history).toHaveLength(2);
  expect(q.next({ type: 'place' }).entities).toHaveLength(0);
  vi.spyOn(svc.store, 'now').mockReturnValue(Date.UTC(2027, 0, 1));
  expect(q.next({ type: 'place' }).entities).toHaveLength(2);
});

it('hands out a compact passage diff, the mentioning passage and no unrelated batch prose', () => {
  const { svc, q, a, b, c, bb } = world();
  finish(q);
  const r = svc.edit(WIKI, OWNER, [write(bb, 'It has two lighthouses.'), doc(c, 'Unrelated')]);
  const h = q.next({ type: 'place' }).entities.find((e) => e.entity === a)!;
  expect(h.checkOnly).toBe(true);
  expect(h.changes).toMatchObject([
    {
      entity: b,
      revision: r.revision,
      diff: [{ before: 'It has a lighthouse.', after: 'It has two lighthouses.' }],
      passages: [{ text: 'Overlooks Bay' }],
    },
  ]);
  expect(q.record({ ...h, outcome: 'enriched' }).reasons).toEqual([]);
});

it('walks references in both directions but never cascades', () => {
  const { svc, q, a, b, c } = world();
  finish(q);
  svc.edit(WIKI, OWNER, prose(a, 'A change'));
  expect(q.detail(b).reasons).toMatchObject([{ kind: 'connected', entity: a }]);
  expect(q.detail(c).reasons).toEqual([]);
  svc.edit(WIKI, OWNER, prose(c));
  expect(q.detail(b).reasons).toMatchObject([{ entity: a }, { entity: c }]);
  expect(q.detail(a).reasons).toMatchObject([{ kind: 'own' }]);
});

it.each(['event', 'relationship'])(
  'includes a shared %s, co-participants and lives, but no further hop',
  (type) => {
    const { svc, q, a, b, c } = world();
    const { refs } = svc.edit(WIKI, OWNER, [
      { ...make('$m', 'Mehrana', 'character'), firstLife: '$life' },
      make('$ev', 'Alliance', type),
      { op: 'link', from: '$ev', property: 'participant', to: '$life' },
      { op: 'link', from: '$ev', property: 'participant', to: a },
    ]);
    finish(q);
    finish(q, 'character');
    svc.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: refs.$life, property: 'title', value: { text: 'Sultana' } },
    ]);
    expect(q.detail(a).reasons).toMatchObject([{ kind: 'connected', entity: refs.$m }]);
    expect(q.detail(refs.$m!).reasons).toMatchObject([{ kind: 'own' }]);
    expect(q.detail(b).reasons).toEqual([]);
    expect(q.detail(c).reasons).toEqual([]);
    svc.edit(WIKI, OWNER, prose(refs.$ev!));
    expect(q.detail(a).reasons.at(-1)).toMatchObject({ kind: 'connected', entity: refs.$ev });
  },
);

it('keeps independent owner flags, versions and unseen edits open across handout, and lists every reason once per page', () => {
  const { svc, q, a, b } = world();
  finish(q);
  q.flag({ type: 'place' }, true, 'Maps');
  q.flag({ entity: a }, true, 'Check name');
  q.flag({ type: 'place' }, false);
  expect(q.status('place').reasons.owner).toBe(1);
  const h = q.next({ type: 'place' }).entities[0]!;
  q.flag({ type: 'place' }, true, 'Later');
  svc.edit(WIKI, OWNER, [doc(a, 'New'), ...prose(b, 'New')]);
  svc.edit(WIKI, OWNER, [{ op: 'change_type', type: 'place', checklist: '- Check the map' }]);
  const r = svc.edit(WIKI, OWNER, [
    {
      op: 'add_field',
      type: 'place',
      field: { key: 'port', label: 'Port', value: 'text', about: 'A port where ships can dock.' },
    },
  ]);
  expect(q.record({ ...h, outcome: 'enriched' }).reasons).toMatchObject([
    { kind: 'owner', note: 'Later' },
    { kind: 'own' },
    { kind: 'checklist', revision: r.revision },
    { kind: 'connected', entity: b },
  ]);
  const next = q.next({ type: 'place' }).entities;
  const page = next.find((p) => p.entity === a)!;
  expect(page).toMatchObject({
    checklistVersion: 2,
    fieldsVersion: 3,
    checklistChanges: { newItems: ['- Check the map'], newFields: [{ key: 'port' }] },
  });
  q.record({ ...page, outcome: 'enriched' });
  expect(q.detail(a).reasons).toEqual([]);
  expect(q.status('place')).toMatchObject({ due: 2, reasons: { owner: 2, checklist: 2, connected: 1 } });
  q.flag({ type: 'place' }, false);
  expect(q.status('place').reasons.owner).toBe(0);
});

it('orders flags, never, own, checklist and connected, scopes by workstream, and validates outcomes through MCP', async () => {
  const { svc, q, a, b, c } = world();
  const workstream = svc.workstream(WIKI, 'Coast', AGENT.author);
  finish(q);
  const d = svc.edit(WIKI, { ...AGENT, workstream }, [make('$d', 'Delta')]).refs.$d!;
  svc.edit(WIKI, OWNER, prose(b, 'Shore'));
  q.flag({ entity: c }, true);
  const tools = toolsOf(svc);
  const ask = (args: Record<string, unknown>) => call(tools, 'wiki_enrichment', args);
  expect((await ask({ action: 'status', type: 'place' })).body).toMatchObject({
    due: 4,
    states: { never: 1, due: 3 },
  });
  const batch = q.next({ type: 'place' }).entities;
  expect(batch.map((p) => p.entity)).toEqual([c, d, b, a]);
  const token = batch[1]!.handout;
  expect((await ask({ action: 'record', handout: token, outcome: 'partly' })).isError).toBe(true);
  expect(
    (await ask({ action: 'record', handout: token, outcome: 'partly', note: 'Check the chart.' })).isError,
  ).toBe(false);
  expect((await ask({ action: 'next', workstream })).body).toMatchObject({
    entities: [
      {
        entity: d,
        reasons: expect.arrayContaining([expect.objectContaining({ kind: 'partly' })]) as unknown,
      },
    ],
  });
  const page = batch[0]!;
  expect(() => q.record({ ...page, outcome: 'skipped' })).toThrow(/why/);
  q.record({ ...page, outcome: 'skipped', note: 'Awaiting a ruling.' });
  expect(q.detail(c).reasons).toMatchObject([{ kind: 'owner' }, { kind: 'skipped' }, { kind: 'connected' }]);
});

it('infers only workstream subjects, honours ranges, close times and unfinished hand-offs, clears by page or stream once', () => {
  const w = importTypedWiki(1, { liveChecks: false });
  const q = new Enrichment(w, WIKI, AGENT.author);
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
  expect(q.detail(ids.$a!).history).toMatchObject([
    {
      application_seq: w.revisionOf(WIKI, last.revision).application_seq,
      inferred: true,
      workstream: type,
      author: AGENT.author,
    },
  ]);
  expect(q.detail(ids.$a!).reasons).toEqual([{ kind: 'own', revision }]);
  expect(q.detail(ids.$b!).history[0]!.note).toContain('no changes');
  expect(q.detail(ids.$b!).reasons).toMatchObject([{ kind: 'connected', entity: ids.$g }]);
  expect(q.detail(ids.$g!).history[0]!.workstream).toBe(one);
  expect(q.detail(ids.$e!).history).toMatchObject([{ outcome: 'partly', workstream: open }]);
  for (const id of [stub, late, ids.$h!, ids.$d!, ids.$f!]) expect(q.detail(id).state).toBe('never');
  expect(inferences(w, WIKI)).toHaveLength(11);
  expect(clearInferences(w, WIKI, { entity: ids.$a! })).toEqual({ count: 1 });
  expect(q.detail(ids.$a!).state).toBe('never');
  expect(clearInferences(w, WIKI, { workstream: type })).toEqual({ count: 1 });
  expect(q.detail(ids.$b!).state).toBe('never');
  expect(pass()).toEqual([]);
  expect(w.db.pragma('foreign_key_check')).toEqual([]);
});

it('keeps the priority order when some pages have already used the new checklist', () => {
  const { svc, q, a, b, c } = world();
  const { refs } = svc.edit(WIKI, OWNER, [make('$d', 'Delta'), make('$e', 'Estuary')]);
  finish(q);
  svc.edit(WIKI, OWNER, [{ op: 'change_type', type: 'place', checklist: 'One item' }]);
  const checked = q.next({ type: 'place', limit: 1 }).entities[0]!;
  expect(checked.entity).toBe(a);
  q.record({ ...checked, outcome: 'enriched' });
  const fresh = svc.edit(WIKI, OWNER, [make('$new', 'Fresh'), ...prose(b, 'Changed')]).refs.$new!;
  q.flag({ entity: refs.$e! }, true);
  expect(q.next({ type: 'place' }).entities.map((p) => p.entity)).toEqual([refs.$e, fresh, b, c, refs.$d]);
  expect(q.next({ type: 'place' }).entities.map((p) => p.entity)).toEqual([a]);
});

it('distinguishes a description, a subsequent name change, a reverted checklist and an unrelated label', () => {
  const { svc, q, a } = world();
  finish(q);
  svc.edit(WIKI, OWNER, [{ op: 'change_type', type: 'place', label: 'Location' }]);
  expect(q.status('place').due).toBe(0);
  const change = svc.edit(WIKI, OWNER, [{ op: 'change_type', type: 'place', checklist: 'Check coastlines' }]);
  finish(q);
  svc.revert(WIKI, change.revision, OWNER);
  expect(q.detail(a).reasons).toMatchObject([{ kind: 'checklist' }]);
  const d = svc.edit(WIKI, OWNER, [
    { ...doc(a, 'Description'), ref: '$d', description: true },
    { op: 'insert_block', document: '$d', content: paragraph('A natural arch.') },
  ]);
  const n = svc.edit(WIKI, OWNER, [
    { op: 'set_fact', subject: a, property: 'name', value: { text: 'Great Arch' } },
  ]);
  expect(q.detail(a).reasons).toMatchObject([
    { kind: 'own', revision: d.revision },
    { kind: 'own', revision: n.revision },
    { kind: 'checklist' },
  ]);
});

it('resumes the open workstream with its evidence and keeps direct records when inferences are cleared', () => {
  const { svc, q, a, b, c } = world();
  const workstream = svc.workstream(WIKI, 'Enrichment: Places', AGENT.author);
  const r = svc.edit(WIKI, { ...AGENT, workstream }, [
    doc(a, 'Survey'),
    { op: 'set_link', from: c, rel: 'related', to: a },
  ]);
  runUpgrades(svc, [ENRICHMENT_INFERRED]);
  const h = q.next({ workstream }).entities[0]!;
  expect(h).toMatchObject({
    entity: a,
    resume: { outcome: 'partly', workstream, revisions: [r.revision] },
    reasons: [{ kind: 'partly' }],
  });
  q.record({ ...h, outcome: 'enriched' });
  expect(q.detail(a).history).toHaveLength(2);
  clearInferences(svc, WIKI, { workstream });
  expect(q.detail(a)).toMatchObject({ state: 'enriched', history: [{ inferred: false, workstream }] });
  expect(q.detail(b).state).toBe('never');
  expect(q.detail(c).state).toBe('never');
});

it('ignores link-only neighbours even for a closed type and recognises a legacy hand-off', () => {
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
  expect(q.detail(a).state).toBe('enriched');
  expect(q.detail(b).history[0]!.note).toMatch(/covered by/);
  expect(q.detail(c).state).toBe('never');
});

it('ignores the actual dash pass, bridge repairs, housekeeping and separator-only text even on Revert', () => {
  const { svc, q, b, bb } = world();
  const old = vi.spyOn(Dashes.prototype, 'text').mockImplementation((s) => s);
  try {
    svc.edit(WIKI, OWNER, [write(bb, 'The east—west light.')]);
  } finally {
    old.mockRestore();
  }
  finish(q);
  const counts = runUpgrades(svc, [WIKI_DASHES])[0]!.counts;
  expect(counts.proseBlocks).toBe(1);
  expect(q.status('place').due).toBe(0);
  svc.revert(WIKI, (counts.revisions as string[])[0]!, OWNER);
  expect(q.status('place').due).toBe(0);
  svc.edit(WIKI, { author: 'bridge (repair)' }, [write(bb, 'A repaired lighthouse.')]);
  const h = svc.edit(WIKI, OWNER, [write(bb, 'A repaired lighthous.')]);
  expect(svc.revisionOf(WIKI, h.revision).housekeeping).toBe(1);
  expect(q.status('place').due).toBe(0);
  const name = svc.entity(WIKI, b).names[0]!.fact;
  svc.edit(WIKI, OWNER, [{ op: 'set_fact', fact: name, value: { text: 'B  ay' } }]);
  expect(q.status('place').due).toBe(0);
});

it('keeps a category batch, its revert and tags quiet but hands out a changed neighbouring event date', () => {
  const { svc, q, a } = world();
  const { refs } = svc.edit(WIKI, OWNER, [
    make('$e', 'Opening', 'event'),
    make('$f', 'Closure', 'event'),
    { op: 'link', from: '$e', property: 'participant', to: a },
    { op: 'set_fact', subject: '$e', property: 'date', ref: '$when', value: { date: day(5900, 'feb', 3) } },
  ]);
  finish(q);
  finish(q, 'event');
  runUpgrades(svc, [EVENT_CATEGORIES]);
  expect(q.overview()).toEqual([]);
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
  expect(q.overview()).toEqual([]);
  svc.revert(WIKI, batch.revision, OWNER);
  svc.edit(WIKI, OWNER, [{ op: 'add_tag', entity: refs.$e, tag: 'harbour' }]);
  expect(q.overview()).toEqual([]);
  const date = svc.edit(WIKI, OWNER, [
    { op: 'set_fact', fact: refs.$when, value: { date: day(5901, 'feb', 3) } },
    { op: 'set_fact', subject: refs.$f, property: 'category', value: { enum: 'Historical' } },
    { op: 'set_fact', subject: refs.$e, property: 'category', value: { enum: 'Military' } },
  ]);
  expect(q.detail(refs.$f!).reasons).toEqual([]);
  expect(q.detail(refs.$e!).reasons).toEqual([{ kind: 'own', revision: date.revision }]);
  const handout = q.next({ type: 'place' }).entities;
  expect(handout).toMatchObject([
    {
      entity: a,
      checkOnly: true,
      reasons: [{ kind: 'connected', entity: refs.$e, revision: date.revision }],
      changes: [{ diff: [{ uid: refs.$when }] }],
    },
  ]);
});

it('keeps name classification, evidence, notes and document metadata local, including reversions', () => {
  const { svc, q, a, b } = world();
  finish(q);
  const name = svc.entity(WIKI, b).names[0]!.fact;
  for (const edit of [
    { nameKind: 'regnal' },
    { note: 'Check this spelling.' },
    { sources: [svc.entity(WIKI, a).names[0]!.fact] },
  ]) {
    const r = svc.edit(WIKI, OWNER, [{ op: 'set_fact', fact: name, ...edit }]);
    expect(q.detail(b).reasons.at(-1)).toEqual({ kind: 'own', revision: r.revision });
    expect(q.detail(a).reasons).toEqual([]);
    svc.revert(WIKI, r.revision, OWNER);
    expect(q.detail(a).reasons).toEqual([]);
  }
  svc.edit(WIKI, OWNER, [doc(b, 'Empty tab')]);
  expect(q.detail(a).reasons).toEqual([]);
  const change = svc.edit(WIKI, OWNER, [{ op: 'set_fact', fact: name, value: { text: 'East Bay' } }]);
  expect(q.detail(a).reasons).toMatchObject([{ kind: 'connected', revision: change.revision }]);
});

it('does not turn a bridge retype into a checklist request, but honours later schema edits', () => {
  const { svc, q, a } = world();
  finish(q);
  svc.edit(WIKI, { author: 'bridge (repair)' }, [{ op: 'retype', entity: a, type: 'polity' }]);
  expect(q.overview()).toEqual([]);
  const revision = svc.edit(WIKI, OWNER, [
    { op: 'change_type', type: 'polity', checklist: 'Check the capital.' },
  ]).revision;
  expect(q.detail(a).reasons).toEqual([{ kind: 'checklist', revision }]);
});
