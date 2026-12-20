import { rmSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { Dashes } from '../../src/wiki/dashes.js';
import { WIKI_DASHES } from '../../src/wiki/dash-repair.js';
import { UPGRADES, runUpgrades } from '../../src/wiki/upgrades.js';
import { reviewDetail } from '../../src/wiki/review.js';
import { featureRow, featureStateOf } from '../../src/wiki/maps/model.js';
import { imageNoteState } from '../../src/wiki/images/records.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { mapWorld } from './maps/map-world.js';

const owner = { author: 'owner' };
const text = (s: string) => ({ type: 'text', text: s });
const paragraph = (s: string) => ({ type: 'paragraph', content: [text(s)] });
const block = (ref: string, content: object, document = '$bio') => ({
  op: 'insert_block',
  document,
  ref,
  content,
});
const source = [
  { op: 'create_entity', ref: '$e', type: 'place', name: 'East—West' },
  {
    op: 'set_fact',
    ref: '$alias',
    subject: '$e',
    property: 'alias',
    value: { text: 'East – West' },
    note: 'then—now',
  },
  { op: 'create_entity', ref: '$ship', type: 'vessel', name: 'Plover' },
  { op: 'set_fact', ref: '$class', subject: '$ship', property: 'class', value: { text: 'a—b' } },
  { op: 'create_document', ref: '$bio', entity: '$e', name: 'Biography', scope: ['here—there'] },
  block('$head', { type: 'heading', level: 2, content: [text('then — now')] }),
  block('$line', paragraph('—Hello')),
  block('$table', { type: 'table', rows: [[[text('a –b')]]] }),
  block('$callout', { ...paragraph('a– b'), frames: [{ kind: 'callout', key: 'a', tone: 'note' }] }),
  block('$mention', { type: 'paragraph', content: [{ type: 'mention', entity: '$e', words: 'East—West' }] }),
  block('$code', { type: 'code', text: 'a—b – c' }),
  block('$picture', {
    type: 'image',
    state: 'awaiting_download',
    source: 'file—name',
    alt: 'caption—here',
    title: 'art—title',
  }),
  { op: 'create_document', ref: '$d', entity: '$e', description: true, name: 'Description' },
  block('$desc', paragraph('here—there'), '$d'),
  { op: 'create_document', ref: '$tab', entity: '$e', name: 'First—last' },
  { op: 'record_point', ref: '$p', entity: '$e', text: 'a—b' },
  { op: 'open_question', ref: '$q', text: 'a—b?', context: 'a—b', sides: ['a—b', 'c'], items: ['$e'] },
  { op: 'create_ruling', ref: '$r', summary: 'a—b', words: 'yes — indeed', decidedOn: '2026-12-20' },
  { op: 'answer_question', question: '$q', answer: 'yes — indeed', ruling: '$r' },
  { op: 'create_entity', ref: '$image', type: 'image', name: 'Art—one' },
  {
    op: 'add_image_note',
    ref: '$note',
    image: '$image',
    region: { kind: 'rect', x: 0, y: 0, w: 0.5, h: 0.5 },
    text: 'a—b',
  },
  ...['story', 'chapter', 'plan'].flatMap((role) => [
    {
      op: 'create_document',
      ref: '$' + role,
      kind: 'narrative',
      name: role,
      narrative: { role, title: 'a—b' },
    },
    block('$' + role + 'Body', paragraph('a—b'), '$' + role),
  ]),
];

it('keeps ranges, whitespace outside the separator and fenced code verbatim', () => {
  const d = new Dashes();
  const s = '1990–1995 4A 100–4A 130\r\n~~~ts\r\na—b\r\n~~~\r\na—b\n```\na — b\n```';
  expect(d.text(s, 'facts', 'note')).toBe(s.replace('~~~\r\na—b', '~~~\r\na - b'));
  expect(d.replacements).toEqual([{ where: 'note', count: 1 }]);
});

it('previews the stored words, escapes dialogue in Markdown and lists the same changes on Review', () => {
  const w = importTypedWiki();
  const rev = w.openRevision(WIKI, owner);
  w.addOperations(rev, source);
  const preview = w.previewInWords(rev);
  expect(preview.stored?.some((b) => b.markdown.includes('\\- Hello'))).toBe(true);
  const applied = w.apply(rev);
  expect(applied.replacements).toEqual(preview.result.replacements);
  expect(reviewDetail(w, WIKI, rev).other).toContain('5 dashes replaced in Biography');
  const r = applied.refs;
  expect(w.store.entity(r.$e!).display_name).toBe('East - West');
  expect(w.store.fact(r.$alias!)).toMatchObject({ value_text: 'East - West', note: 'then - now' });
  expect(w.store.fact(r.$class!).value_text).toBe('a - b');
  expect(w.store.document(r.$bio!).scope).toBe('["here - there"]');
  expect(w.store.document(r.$tab!).name).toBe('First - last');
  expect(w.store.block(r.$head!).text).toBe('then - now');
  for (const key of ['$table', '$callout', '$storyBody', '$planBody', '$chapterBody'])
    expect(w.store.block(r[key]!).text).toContain('a - b');
  expect(w.store.block(r.$desc!).text).toBe('here - there');
  expect(w.store.block(r.$code!).text).toBe('a—b – c');
  expect(w.store.blockState(w.store.block(r.$picture!)).content).toMatchObject({
    source: 'file—name',
    title: 'art - title',
    alt: 'caption - here',
  });
  expect(w.store.entity(r.$image!).display_name).toBe('Art - one');
  expect(imageNoteState(w.store, r.$note!)?.state.text).toBe('a - b');
  expect(w.store.point(r.$p!).text).toBe('a - b');
  expect(w.store.question(r.$q!)).toMatchObject({ text: 'a - b?', answer: 'yes — indeed' });
  expect(JSON.parse(w.store.question(r.$q!).details)).toMatchObject({
    context: 'a - b',
    sides: ['a - b', 'c'],
  });
  expect(w.db.prepare('SELECT summary,words FROM rulings').get()).toEqual({
    summary: 'a—b',
    words: 'yes — indeed',
  });
  expect(
    w.markAnswer(WIKI, r.$q!, { answerVersion: rev, outcome: 'nothing_to_change', reason: 'known—already' })
      .carryOut?.reason,
  ).toBe('known - already');
  const uid = w.workstream(WIKI, 'a—b');
  w.changeWorkstream(WIKI, uid, { action: 'decide', decision: 'c—d' }, 'owner');
  expect(
    w.db.prepare("SELECT title,json_extract(decisions,'$[0].text') decision FROM workstreams").get(),
  ).toEqual({ title: 'a - b', decision: 'c - d' });
  expect(runUpgrades(w, [WIKI_DASHES])[0]!.counts).toEqual({ revisions: [] });
  w.close();
});

it('corrects the existing wiki once in one revision, preserving links, dates, addresses and owner words through Revert', () => {
  const w = importTypedWiki();
  // Simulate a pre-rule wiki, going through the same writers and indexes.
  const old = vi.spyOn(Dashes.prototype, 'text').mockImplementation((s) => s);
  const r = (() => {
    try {
      const stream = w.workstream(WIKI, 'a—b');
      w.changeWorkstream(WIKI, stream, { action: 'decide', decision: 'c—d' }, 'owner');
      return w.edit(WIKI, owner, source).refs;
    } finally {
      old.mockRestore();
    }
  })();
  const entity = () => w.store.entity(r.$e!);
  const slug = entity().slug;
  const names = () =>
    w.db
      .prepare("SELECT uid,value_text,start_date,end_date FROM facts WHERE subject_id=? AND property='name'")
      .all(entity().id);
  const before = names();
  w.db
    .prepare(
      "INSERT INTO answer_outcomes (question_id,wiki_id,answered_at,outcome,reason,author,decided_at) SELECT id,wiki_id,answered_at,'nothing_to_change','reason—here','agent',answered_at FROM questions WHERE uid=?",
    )
    .run(r.$q!);
  const reason = () => w.db.prepare('SELECT reason FROM answer_outcomes').get();
  expect(UPGRADES).toContain(WIKI_DASHES);
  const counts = runUpgrades(w, [WIKI_DASHES])[0]!.counts;
  expect(counts).toEqual({
    names: 2,
    facts: 2,
    documents: 2,
    descriptions: 1,
    proseBlocks: 5,
    images: 4,
    fiction: 6,
    questions: 4,
    points: 1,
    workstreams: 2,
    revisions: [expect.any(String)],
  });
  const rev = (counts.revisions as string[])[0]!;
  expect(reason()).toEqual({ reason: 'reason - here' });
  expect(names()).toEqual([{ ...(before[0] as object), value_text: 'East - West' }]);
  expect(entity()).toMatchObject({ slug, display_name: 'East - West' });
  const mention = () => w.store.blockState(w.store.block(r.$mention!)).content;
  expect(mention()).toMatchObject({ content: [{ entity: r.$e, words: 'East - West' }] });
  expect(w.store.question(r.$q!).answer).toBe('yes — indeed');
  expect(w.db.prepare('SELECT summary,words FROM rulings').get()).toEqual({
    summary: 'a—b',
    words: 'yes — indeed',
  });
  expect(reviewDetail(w, WIKI, rev).other).toContain('5 dashes replaced in Biography');
  expect(w.revert(WIKI, rev, owner).revert?.questions).toEqual([]);
  expect(reason()).toEqual({ reason: 'reason—here' });
  expect(names()).toEqual(before);
  expect(entity()).toMatchObject({ slug, display_name: 'East—West' });
  expect(mention()).toMatchObject({ content: [{ entity: r.$e, words: 'East—West' }] });
  expect(w.store.point(r.$p!).text).toBe('a—b');
  expect(w.store.question(r.$q!).text).toBe('a—b?');
  expect(imageNoteState(w.store, r.$note!)?.state.text).toBe('a—b');
  expect(
    w.db.prepare("SELECT title,json_extract(decisions,'$[0].text') decision FROM workstreams").get(),
  ).toEqual({ title: 'a—b', decision: 'c—d' });
  expect(runUpgrades(w, [WIKI_DASHES])).toEqual([]);
  w.close();
});

it('writes map labels in both the feature state and search column', () => {
  const { svc, dir } = mapWorld();
  try {
    const map = svc.db
      .prepare<[], { uid: string }>("SELECT uid FROM entities WHERE display_name='Ranalore - Map'")
      .get()!.uid;
    const uid = svc.edit(WIKI, owner, [
      { op: 'add_feature', ref: '$label', map, type: 'label', name: 'a—b', geometry: { point: [10, 20] } },
    ]).refs.$label!;
    expect(featureRow(svc.store, uid).name).toBe('a - b');
    svc.edit(WIKI, owner, [{ op: 'change_feature', feature: uid, name: 'c –d' }]);
    expect(featureStateOf(featureRow(svc.store, uid)).name).toBe('c - d');
    svc.db
      .prepare("UPDATE map_features SET name=?,state=json_set(state,'$.name',?) WHERE uid=?")
      .run('c—d', 'c—d', uid);
    const counts = runUpgrades(svc, [WIKI_DASHES])[0]!.counts;
    expect(counts.features).toBe(1);
    expect(featureStateOf(featureRow(svc.store, uid)).name).toBe('c - d');
    svc.revert(WIKI, (counts.revisions as string[])[0]!, owner);
    expect(featureRow(svc.store, uid).name).toBe('c—d');
  } finally {
    svc.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('does not charge a description for spaces added by the rule', () => {
  const w = importTypedWiki();
  const words = 'a'.repeat(998) + '—b';
  const r = w.edit(WIKI, owner, [
    source[0],
    { op: 'create_document', name: 'Description', description: true, entity: '$e', ref: '$d' },
    block('$desc', paragraph(words), '$d'),
  ]);
  expect(w.store.block(r.refs.$desc!).text).toBe(words.replace('—', ' - '));
  w.close();
});

it('keeps both tabs if a dash would cause a name clash and accepts a full-length story title', () => {
  const w = importTypedWiki();
  const title = 'a'.repeat(198) + '—b';
  const r = w.edit(WIKI, owner, [
    source[0],
    { op: 'create_document', entity: '$e', name: 'One - two', ref: '$first' },
    { op: 'create_document', entity: '$e', name: 'One—two', ref: '$second' },
    {
      op: 'create_document',
      kind: 'narrative',
      name: 'Story',
      ref: '$story',
      narrative: { role: 'story', title },
    },
  ]);
  expect(w.store.document(r.refs.$first!).name).toBe('One - two');
  expect(w.store.document(r.refs.$second!).name).toBe('One - two (2)');
  expect(w.store.documentState(w.store.document(r.refs.$story!)).narrative?.title).toBe(
    title.replace('—', ' - '),
  );
  expect(w.revert(WIKI, r.revision, owner).revert?.questions).toEqual([]);
  w.close();
});
