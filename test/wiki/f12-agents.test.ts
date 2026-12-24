/* eslint-disable @typescript-eslint/no-unsafe-member-access -- MCP tool JSON */
import { expect, it } from 'vitest';
import { checkedWiki, WIKI, day } from './helpers.js';
import { call, toolsOf, IMPORT, AGENT } from './w5a-tools.js';
import { WIKI_GUIDE } from '../../src/mcp/tools/wiki-write.js';

function setup() {
  const w = checkedWiki();
  w.setPresent(WIKI, day(5400, 'jan', 1));
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', type: 'place', name: 'Harbour', ref: '$e' },
    { op: 'create_entity', type: 'place', name: 'Island', ref: '$i' },
    { op: 'create_document', entity: '$e', name: 'First', ref: '$d' },
    { op: 'create_document', entity: '$i', name: 'Other document', ref: '$o' },
    {
      op: 'insert_block',
      document: '$d',
      ref: '$b',
      content: { type: 'paragraph', content: [{ type: 'text', text: 'Island sheltered them.' }] },
    },
    { op: 'record_point', ref: '$p', entity: '$e', text: 'Which harbour?' },
  ]).refs;
  const tools = toolsOf(w);
  const draft = w.openRevision(WIKI, AGENT);
  const edit = (args: Record<string, unknown>) => call(tools, 'wiki_edit', { revision: draft, ...args });
  const act = (action: string) => call(tools, 'wiki_revision', { revision: draft, action });
  return { w, r, tools, draft, edit, act };
}
it('FB-089/091 accepts every topic named by the overview and every guide page', async () => {
  const { tools } = setup();
  const listed = WIKI_GUIDE.overview!.split('Topics: ')[1]!.replace(/\.$/, '').split(', ');
  expect(listed).toContain('descriptions');
  for (const topic of new Set([...listed, ...Object.keys(WIKI_GUIDE), 'types'])) {
    expect(tools.get('wiki_guide')!.inputSchema.safeParse({ topic }).success, topic).toBe(true);
  }
  expect((await call(tools, 'wiki_guide', { topic: 'descriptions' })).body.guide).toBe(
    WIKI_GUIDE.descriptions,
  );
});
it('FB-090 stages entity and description with the other operations, previews and applies once', async () => {
  const { tools, r, edit, act, draft } = setup();
  const entity = r.$e!;
  await call(tools, 'wiki_revision', {
    action: 'add',
    revision: draft,
    operations: [{ op: 'edit_point', point: r.$p, text: 'Which quay?' }],
  });
  const out = await edit({ entity, description: 'A harbour on the coast.' });
  expect(out.isError, out.text).toBe(false);
  const preview = await act('preview');
  expect(preview.text).toContain('A harbour on the coast.');
  expect((await call(tools, 'wiki_entity', { entity })).body.description).toBeNull();
  expect((await act('apply')).isError).toBe(false);
  const now = await call(tools, 'wiki_entity', { entity });
  expect(now.body.description.text).toBe('A harbour on the coast.');
  expect(now.text).toContain('Which quay?');
});
it('FB-081 record_point appears in revision changes once with its original wording', async () => {
  const { w, r, tools, draft, act } = setup();
  await call(tools, 'wiki_revision', {
    action: 'add',
    revision: draft,
    operations: [{ op: 'record_point', entity: r.$e, ref: '$new', text: 'Which tide?' }],
  });
  const preview = await act('preview');
  const point = String(preview.body.created.$new);
  expect(point).toMatch(/^u_/);
  const recorded = [`Recorded point ${point} “Which tide?”.`];
  expect(preview.body.wouldChange).toEqual(recorded);
  expect((await act('apply')).body.changes).toEqual(recorded);
  expect(w.store.point(point).uid).toBe(point);

  const narrow = w.edit(WIKI, AGENT, [
    { op: 'narrow_point', point, items: [r.$b], text: 'Which high tide?' },
  ]);
  const scope = w.edit(WIKI, AGENT, [{ op: 'narrow_point', point, items: [] }]);
  expect(w.revisionInWords(scope.revision).changes.join(' ')).not.toMatch(/Recorded point|changed from/);
  expect(w.revisionInWords(narrow.revision).changes).toEqual([
    `Point ${point} changed from “Which tide?” to “Which high tide?”.`,
  ]);
  expect((await act('show')).body.changes).toEqual(recorded);
  // Older journals predate the guard snapshots.
  w.db
    .prepare("UPDATE side_effects SET do_stmt=json_remove(do_stmt,'$.guard') WHERE revision_id=?")
    .run(w.revisionOf(WIKI, draft).id);
  expect((await act('show')).body.changes).toEqual(recorded);
});

it('FB-081 separates creation from edits, withdrawal and restoration', () => {
  const { w, r } = setup();
  const rec = w.edit(WIKI, AGENT, [
    { op: 'record_point', entity: r.$e, ref: '$new', text: 'Which tide?' },
    { op: 'edit_point', point: '$new', text: 'Which high tide?' },
    { op: 'edit_point', point: r.$p, text: 'Which inlet?' },
  ]);
  const point = rec.refs.$new!;
  const changes = w.revisionInWords(rec.revision).changes;
  expect(changes).toEqual([
    `Recorded point ${point} “Which tide?”.`,
    `Point ${point} changed from “Which tide?” to “Which high tide?”.`,
    `Point ${r.$p} changed from “Which harbour?” to “Which inlet?”.`,
  ]);
  const undo = w.revert(WIKI, rec.revision, AGENT);
  expect(w.store.point(point).state).toBe('withdrawn');
  const redo = w.revert(WIKI, undo.revision, AGENT);
  expect(w.store.point(point).state).toBe('open');
  for (const rev of [undo, redo])
    expect(w.revisionInWords(rev.revision).changes.join(' ')).not.toContain('Recorded point');
  expect(w.revisionInWords(rec.revision).changes).toEqual(changes);
});

it('FB-081 keeps the point visible past the change limit in a mixed revision', async () => {
  const { w, r, draft, act } = setup();
  w.addOperations(draft, [
    ...Array.from({ length: 41 }, (_, i) => ({
      op: 'create_document',
      entity: r.$e,
      name: `Log ${i}`,
    })),
    { op: 'record_point', entity: r.$e, ref: '$new', text: 'Which tide?' },
  ]);
  const preview = await act('preview');
  const line = `Recorded point ${String(preview.body.created.$new)} “Which tide?”.`;
  expect(preview.body.wouldChange).toContain(line);
  expect((await act('apply')).body.changes).toContain(line);
  expect((await act('show')).body.changes).toContain(line);
});

it('FB-081 previews and reports the old and new point wording', async () => {
  const { r, tools, draft, act } = setup();
  await call(tools, 'wiki_revision', {
    action: 'add',
    revision: draft,
    operations: [{ op: 'edit_point', point: r.$p, text: 'Which quay?' }],
  });
  for (const [action, key] of [
    ['preview', 'wouldChange'],
    ['apply', 'changes'],
  ] as const) {
    const res = await act(action);
    expect(JSON.stringify(res.body[key])).toMatch(/Which harbour.*Which quay/);
  }
});
it('FB-086 refuses a link to a block in a different document and identifies its owner', async () => {
  const { r, edit } = setup();
  const out = await edit({ document: r.$o, names: [{ name: 'Island', entity: r.$i, blocks: [r.$b] }] });
  expect(out.isError).toBe(true);
  expect(out.text).toContain(r.$d!);
  expect(out.text).toContain('First');
});
it('FB-087 lets a later edit include the link staged earlier in the draft', async () => {
  const { w, r, edit, act } = setup();
  const document = r.$d;
  expect((await edit({ document, names: [{ name: 'Island', entity: r.$i, blocks: [r.$b] }] })).isError).toBe(
    false,
  );
  // WRITE-1 (ADR 0164): the block as read, with the mark of the read (its anchor's), as an agent sends it.
  const out = await edit({
    document,
    block: `${r.$b}@${w.readMark()}`,
    markdown: `[[${r.$i}|Island]] sheltered them at dusk.`,
  });
  expect(out.isError, out.text).toBe(false);
  expect((await act('preview')).text).toContain('at dusk');
  expect((await act('apply')).isError).toBe(false);
});

it('wiki_entity groups all the dated names by life, including former ones', async () => {
  const { w, tools } = setup();
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$p', type: 'character', name: 'Mary', firstLife: '$a' },
    {
      op: 'create_entity',
      ref: '$b',
      type: 'incarnation',
      person: '$p',
      name: 'Hope',
      nameStart: day(5398, 'jan', 2),
    },
    { op: 'rename_entity', entity: '$b', name: 'Lily', start: day(5399, 'jan', 1) },
  ]).refs;
  const res = await call(tools, 'wiki_entity', { entity: r.$p });
  expect(res.body.lives).toMatchObject([
    { uid: r.$a, names: expect.any(Array) as unknown },
    {
      uid: r.$b,
      names: [
        { name: 'Hope', truth: 'false', end: expect.any(String) as unknown },
        { name: 'Lily', truth: 'true', fact: expect.any(String) as unknown },
      ],
    },
  ]);
});

it('sets and clears a name kind with wiki_set_facts and classifies a new name with wiki_rename', async () => {
  const { w, r, tools } = setup();
  const entity = r.$e!;
  const fact = w.entity(WIKI, entity).names[0]!.fact;
  for (const nameKind of ['title', null]) {
    const update = await call(tools, 'wiki_set_facts', { entity, facts: [{ fact, nameKind }] });
    expect(update.isError, update.text).toBe(false);
    expect(w.store.fact(fact).name_kind).toBe(nameKind);
  }
  const rename = await call(tools, 'wiki_rename', {
    entity,
    name: 'Harbour II',
    from: '4A 12',
    nameKind: 'regnal',
  });
  expect(rename.isError, rename.text).toBe(false);
  expect((await call(tools, 'wiki_entity', { entity })).body.names).toContainEqual(
    expect.objectContaining({ name: 'Harbour II', nameKind: 'regnal' }),
  );
});
