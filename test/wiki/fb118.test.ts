import { expect, it } from 'vitest';
import { checkedWiki, WIKI } from './helpers.js';
import { AGENT, call, toolsOf } from './w5a-tools.js';

it('FB-118 resolves each document once, quoting only directly cited live blocks for the owner', () => {
  const w = checkedWiki();
  const { refs: r } = w.edit(WIKI, AGENT, [
    { op: 'create_entity', type: 'character', name: 'River', ref: '$e' },
    { op: 'create_document', entity: '$e', name: 'History', ref: '$h' },
    { op: 'create_document', entity: '$e', name: 'Titles', ref: '$t' },
    { op: 'create_document', kind: 'guide', name: 'Index', ref: '$g' },
    {
      op: 'insert_block',
      document: '$h',
      ref: '$b',
      content: { type: 'paragraph', content: [{ type: 'text', text: 'the last crossing' }] },
    },
    {
      op: 'insert_block',
      document: '$t',
      content: { type: 'paragraph', content: [{ type: 'text', text: 'uncited words' }] },
    },
    { op: 'open_question', ref: '$q', text: 'Did River cross?', items: ['$e', '$h', '$t', '$g', '$b'] },
  ]);
  const read = () => w.questions(WIKI, { state: 'all', dashboard: true }).questions[0]!;
  const open = read();
  expect(open.records).toHaveLength(4);
  expect(open.records).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ uid: r.$e, type: 'character' }),
      expect.objectContaining({ uid: r.$h, name: 'River › History', owner: r.$e, type: 'entity' }),
      expect.objectContaining({ uid: r.$t, name: 'River › Titles', owner: r.$e }),
      expect.objectContaining({ uid: r.$g, name: 'Index', type: 'guide' }),
    ]),
  );
  expect(open.passages).toEqual([{ uid: r.$b, text: 'the last crossing' }]);
  expect(JSON.stringify(open)).not.toContain('uncited words');
  expect(JSON.stringify(w.questions(WIKI))).not.toContain('last crossing');
  w.answerQuestion(WIKI, r.$q!, { answer: 'Yes.' });
  expect(read()).toMatchObject({ state: 'answered', records: open.records, passages: open.passages });
  w.db.prepare('UPDATE documents SET deleted=1 WHERE uid=?').run(r.$h);
  expect(read().records).toContainEqual(expect.objectContaining({ uid: r.$h, deleted: 1 }));
  expect(read().passages).toBeUndefined();
  w.db
    .prepare(
      "UPDATE question_items SET item_id=-1 WHERE item_kind='document' AND item_id=(SELECT id FROM documents WHERE uid=?)",
    )
    .run(r.$g);
  expect(read().items).not.toContain(null);
  expect(read().missingDocuments).toBe(1);
});

it('FB-118 warns about an unnamed subject without refusing or rewriting the question', async () => {
  const w = checkedWiki();
  const tools = toolsOf(w);
  const question = 'Did this rank cease when the Council dissolved?';
  const asked = await call(tools, 'wiki_ask', { question, context: 'Keeper of Keys' });
  expect(asked.isError).toBe(false);
  expect(w.questions(WIKI).questions[0]?.text).toBe(question);
  expect(asked.body).toHaveProperty('warning', expect.stringMatching(/name the subject/i));
  for (const text of [
    'Did Keeper of Keys cease?',
    'Did this rank of Keeper of Keys cease?',
    'Did River hold this rank?',
  ]) {
    const result = await call(tools, 'wiki_ask', { question: text });
    expect(result.isError).toBe(false);
    expect(result.body).not.toHaveProperty('warning');
  }
  expect((await call(tools, 'wiki_guide', { topic: 'canon' })).text).toMatch(/name the subject/i);
});
