/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- tool JSON */
/**
 * TOOL-10 (brief #343): messages that point the right way, and four small corrections (findings T-13, T-16, T-20 and
 * T-22 of the December audit of the agents' tools). Fixtures only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ALSO_UNLINKED_NOTE } from '../../src/mcp/tools/wiki-write.js';
import { Feedback } from '../../src/wiki/feedback.js';
import { runUpgrades, OUTFITS } from '../../src/wiki/upgrades.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { AGENT, call, OWNER, toolsOf } from './w5a-tools.js';
import { imageWorld, type ImageWorld } from './w5a-world.js';

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const revisions = (svc: { db: { prepare: (s: string) => { get: () => unknown } } }) =>
  (svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get() as { n: number }).n;

describe('TOOL-10 an image ruling, then wiki_set_facts', () => {
  let x: ImageWorld | undefined;
  afterEach(() => x?.close());

  it('takes rulings on a fact, as the refusal says', async () => {
    x = await imageWorld();
    runUpgrades(x.svc, [OUTFITS]);
    const art = x.imageOf('as_art1');
    const tools = toolsOf(x.svc);
    const fact = { property: 'authority', value: { enum: 'approved_reference' } };
    const refused = await call(tools, 'wiki_set_facts', { entity: art, facts: [fact] });
    expect(refused.text).toMatch(/wiki_ruling, then rulings: \[its uid\]/);
    const ruling = await call(tools, 'wiki_ruling', {
      summary: 'The court dress is canon',
      words: 'The owner: “that court dress is canon, approve it.”',
      scope: [art],
    });
    const uid = ruling.body.created.$ruling as string;
    const set = await call(tools, 'wiki_set_facts', { entity: art, facts: [{ ...fact, rulings: [uid] }] });
    expect(set.isError, set.text).toBe(false);
    expect(set.body.applied).toBe(true);
  });
});

describe('TOOL-10 retested, then reproduced', () => {
  it('a fix that broke again after a retest is reproduced, and is in the open list', async () => {
    const w = importTypedWiki();
    const log = new Feedback(w, WIKI);
    log.report(
      {
        title: 'Empty documents refuse a first paragraph',
        kind: 'defect',
        severity: 'blocks work',
        report: {
          did: { tool: 'wiki_edit' },
          happened: 'Refused.',
          expected: 'Accepted.',
          canon: { effect: 'prevented' },
          confidence: 'certain',
        },
      },
      AGENT,
    );
    const tools = toolsOf(w);
    const status = (args: Record<string, unknown>) =>
      call(tools, 'wiki_feedback', { action: 'status', entry: 'FB-001', ...args });
    await status({ status: 'fixed', fixedIn: '1.0.3', ownerWords: 'Yes, it is fixed.', text: 'Fixed.' });
    await status({ status: 'retested', text: 'Works in 1.0.3.' });
    const again = await status({ status: 'reproduced', text: 'Refused again in 1.0.4 on a new document.' });
    expect(again.isError, again.text).toBe(false);
    expect(log.read('FB-001').status).toBe('reproduced');
    const open = await call(tools, 'wiki_feedback', { action: 'list', open: true });
    expect(open.body.entries.map((e: { entry: string }) => e.entry)).toContain('FB-001');
  });
});

describe('TOOL-10 messages', () => {
  function world() {
    const w = importTypedWiki(1, { liveChecks: false });
    const { refs } = w.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'character', name: 'Kael Dorn', ref: '$kael' },
      { op: 'create_entity', type: 'place', name: 'Thornbury', ref: '$thorn' },
      { op: 'create_document', entity: '$thorn', name: 'Notes', ref: '$d' },
      { op: 'insert_block', document: '$d', ref: '$b', content: paragraph('Kael Dorn rode into Thornbury.') },
    ]);
    return { w, refs, tools: toolsOf(w) };
  }

  it('an enum sent as text says “an”, the form to send and the values allowed', async () => {
    const { w, refs, tools } = world();
    const life = w.store.entity(refs.$kael!);
    const r = await call(tools, 'wiki_set_facts', {
      entity: life.uid,
      facts: [{ property: 'pronouns', value: 'he/him' }],
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(
      /holds an enum value, not a text: send \{enum: \\?"[^"\\]+\\?"\} \(one of [^)]*he\/him/,
    );
  });

  it('a beginning sent as a field says it is recorded as a dated event, and how', async () => {
    const { refs, tools } = world();
    const r = await call(tools, 'wiki_set_facts', {
      entity: refs.$thorn,
      facts: [{ property: 'founded', value: { date: '4A 50' } }],
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(
      /“founded” is not a field of the type “place”: when something began or ended is recorded as a dated event \(wiki_create type event, with its date\)/,
    );
  });

  it('an operation naming an entity by its name says to send its id, and gives it', async () => {
    const { w, refs, tools } = world();
    const kael = w.store.entity(refs.$kael!).uid;
    const r = await call(tools, 'wiki_revision', { action: 'open' });
    const add = await call(tools, 'wiki_revision', {
      action: 'add',
      revision: r.body.revision,
      operations: [{ op: 'add_tag', entity: 'Kael Dorn', tag: 'rider' }],
    });
    expect(add.isError).toBe(true);
    expect(add.text).toContain(`not by its name: “Kael Dorn” is Kael Dorn (${kael}). Send ${kael}.`);
    // Several of that name: listed.
    w.edit(WIKI, OWNER, [{ op: 'create_entity', type: 'place', name: 'Kael Dorn', distinct: true }]);
    const two = await call(tools, 'wiki_revision', {
      action: 'add',
      revision: r.body.revision,
      operations: [{ op: 'add_tag', entity: 'Kael Dorn', tag: 'rider' }],
    });
    expect(two.text).toMatch(
      /not by its name: “Kael Dorn” names 2 entities: .*Send the id of the one you mean/,
    );
  });

  it('a name left unresolved names the setting, names, on wiki_edit and wiki_create', async () => {
    const w = importTypedWiki();
    const tools = toolsOf(w);
    const r = await call(tools, 'wiki_create', {
      type: 'place',
      name: 'Saltmarsh',
      documents: [{ name: 'Notes', markdown: 'Saltmarsh lies beside Grimhollow Fen.' }],
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/give it in names on the same call \(wiki_edit, wiki_create, wiki_revision add/);
    expect(r.text).not.toMatch(/add a resolve_name operation/);
  });

  // The live checks link a name they can tell apart themselves (FB-137), so the note is checked as written.
  it('names already unlinked say a one-step link needs blocks', () => {
    expect(ALSO_UNLINKED_NOTE).toContain(
      'wiki_edit with names: [{name, entity}] and blocks: [the block]; without blocks it links nothing',
    );
  });
});

describe('TOOL-10 changes that change nothing', () => {
  it('make no revision: a link that links nothing, a collection, a type and a timeline change', async () => {
    const w = importTypedWiki(1, { liveChecks: false });
    const { refs } = w.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'place', name: 'Thornbury', ref: '$thorn' },
      { op: 'create_document', entity: '$thorn', name: 'Notes', ref: '$d' },
      { op: 'insert_block', document: '$d', ref: '$b', content: paragraph('The harbour opened in spring.') },
    ]);
    const tools = toolsOf(w);
    const before = revisions(w);
    const nothing = async (name: string, args: Record<string, unknown>) => {
      const r = await call(tools, name, args);
      expect(r.isError, r.text).toBe(false);
      expect(r.body).toMatchObject({
        applied: false,
        changes: [],
        why: expect.stringContaining('No revision'),
      });
      expect(revisions(w)).toBe(before);
      return r;
    };
    // A link without blocks: it links nothing.
    const link = await nothing('wiki_edit', {
      document: w.store.document(refs.$d!).uid,
      names: [{ name: 'Thornbury', entity: refs.$thorn }],
    });
    expect(link.body.why).toMatch(/Nothing was linked/);
    expect(link.body.note).toBeUndefined();

    // A collection: its title sent as it is.
    const co = await call(tools, 'wiki_collection', {
      action: 'make',
      title: 'Harbour',
      list: [{ entity: refs.$thorn }],
    });
    const made = revisions(w);
    const same = await call(tools, 'wiki_collection', {
      action: 'change',
      collection: co.body.created.$collection,
      title: 'Harbour',
    });
    expect(same.body).toMatchObject({ applied: false, changes: [] });
    expect(revisions(w)).toBe(made);

    // A type change: a field's label as it is.
    const label = w.store.typeDef(w.wiki(WIKI).id, 'place')!.fields[0]!;
    const type = await call(tools, 'wiki_type', {
      change: { op: 'change_field', type: 'place', field: label.key, label: label.label },
      ownerWords: 'Rename it as it is.',
    });
    expect(type.isError, type.text).toBe(false);
    expect(type.body).toMatchObject({ applied: false, changes: [] });
    expect(revisions(w)).toBe(made);

    // A saved timeline: its title sent as it is.
    const words = 'Save the harbour’s timeline.';
    const saved = await call(tools, 'wiki_timeline', {
      action: 'save',
      title: 'The harbour',
      entities: [refs.$thorn],
      ownerWords: words,
    });
    expect(saved.isError, saved.text).toBe(false);
    const timelines = revisions(w);
    const line = (await call(tools, 'wiki_timeline', { action: 'list' })).body.timelines[0];
    const again = await call(tools, 'wiki_timeline', {
      action: 'change',
      timeline: line.uid,
      version: line.version,
      title: 'The harbour',
      ownerWords: words,
    });
    expect(again.body).toMatchObject({ applied: false, changes: [] });
    expect(revisions(w)).toBe(timelines);
  });

  it('a contest opened and settled is still made, though Review has few words for it', async () => {
    const w = importTypedWiki(1, { liveChecks: false });
    const { refs } = w.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'place', name: 'Thornbury', ref: '$thorn' },
      { op: 'create_entity', type: 'place', name: 'Saltmarsh', ref: '$salt' },
    ]);
    const tools = toolsOf(w);
    const facts = w.db
      .prepare<[number], { uid: string }>("SELECT uid FROM facts WHERE subject_id = ? AND property = 'name'")
      .all(w.store.entity(refs.$thorn!).id)
      .map((f) => f.uid);
    const second = w.edit(WIKI, OWNER, [
      {
        op: 'set_fact',
        subject: refs.$thorn,
        property: 'name',
        value: { text: 'Thornbury Haven' },
        ref: '$n',
      },
    ]).refs.$n!;
    const before = revisions(w);
    const opened = await call(tools, 'wiki_revision', { action: 'open' });
    await call(tools, 'wiki_revision', {
      action: 'add',
      revision: opened.body.revision,
      operations: [
        { op: 'open_contest', ref: '$c', subject: refs.$thorn, property: 'name', facts: [facts[0], second] },
      ],
    });
    const applied = await call(tools, 'wiki_revision', { action: 'apply', revision: opened.body.revision });
    expect(applied.isError, applied.text).toBe(false);
    const contest = applied.body.created.$c as string;
    const n = revisions(w);
    const settled = await call(tools, 'wiki_revision', { action: 'open' });
    await call(tools, 'wiki_revision', {
      action: 'add',
      revision: settled.body.revision,
      operations: [{ op: 'settle_contest', contest }],
    });
    expect(
      (await call(tools, 'wiki_revision', { action: 'apply', revision: settled.body.revision })).body.applied,
    ).toBe(true);
    expect(revisions(w)).toBe(n + 1);
    expect(n).toBeGreaterThan(before);
  });

  function weir() {
    const w = importTypedWiki(1, { liveChecks: false });
    const { refs } = w.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'place', name: 'Thornbury', ref: '$thorn' },
      { op: 'create_document', entity: '$thorn', name: 'Notes', ref: '$d' },
      { op: 'insert_block', document: '$d', content: paragraph('The Grey Weir rose in spring.') },
    ]);
    const decisions = () =>
      (
        w.db.prepare("SELECT COUNT(*) AS n FROM name_decisions WHERE name = 'Grey Weir'").get() as {
          n: number;
        }
      ).n;
    return { w, refs, tools: toolsOf(w), document: w.store.document(refs.$d!).uid, decisions };
  }
  const NOT_ENTITY = [{ name: 'Grey Weir', notEntity: 'A weather word here, not a place.' }];

  it('a names-only “not an entity” on a name no entity holds applies, makes a revision and is remembered', async () => {
    const { w, tools, document, decisions } = weir();
    const before = revisions(w);
    const marked = await call(tools, 'wiki_edit', { document, names: NOT_ENTITY });
    expect(marked.isError, marked.text).toBe(false);
    expect(marked.body.applied).toBe(true);
    expect(revisions(w)).toBe(before + 1);
    expect(decisions()).toBe(1);
  });

  it('linking, without blocks, a name remembered as not an entity applies and forgets it', async () => {
    const { w, refs, tools, document, decisions } = weir();
    await call(tools, 'wiki_edit', { document, names: NOT_ENTITY });
    expect(decisions()).toBe(1);
    const before = revisions(w);
    const linked = await call(tools, 'wiki_edit', {
      document,
      names: [{ name: 'Grey Weir', entity: refs.$thorn }],
    });
    expect(linked.isError, linked.text).toBe(false);
    expect(linked.body.applied).toBe(true);
    expect(revisions(w)).toBe(before + 1);
    expect(decisions()).toBe(0);
  });

  it('a ruling is still made, though nothing else changes', async () => {
    const w = importTypedWiki();
    const tools = toolsOf(w);
    const before = revisions(w);
    const r = await call(tools, 'wiki_ruling', { summary: 'Thornbury is a town', words: 'It’s a town.' });
    expect(r.body.applied).toBe(true);
    expect(revisions(w)).toBe(before + 1);
  });
});
