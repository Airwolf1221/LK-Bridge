/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * FB-137, FB-139 (issue #263): “not an entity” no longer silences real names wiki-wide, and the names check offers the
 * right page.
 *
 * - FB-137: an explicit choice wins over a remembered decision (and forgets it, a revert restoring it); a remembered
 *   decision does not apply while an entity holds the name; “not an entity” on such a name settles that revision only;
 *   a name the block already links to one entity is linked to it by the bridge.
 * - FB-139: a relationship or an event is offered for its whole name only, its parties first; a name with a lower-case
 *   joined word (“Tamae no-Hoshi”) is read whole, and a short name is never linked inside it.
 * - The once-only start-up pass `names-links-repaired`.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { namesIn, normName } from '../../src/wiki/checks/names.js';
import type { WikiService } from '../../src/wiki/service.js';
import { drain } from '../../src/observability/slices.js';
import {
  NAMES_LINKS_AUTHOR,
  namesLinksLogLine,
  planNamesLinks,
  runNamesLinksRepaired,
} from '../../src/wiki/names-links-repaired.js';
import { createWikiRuntime } from '../../src/wiki/runtime.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { call, toolsOf } from './w5a-tools.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const importer = { author: 'importer' };
const agent = { author: 'mcp:claude-desktop/writer' };

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, importer, [
    { op: 'create_entity', ref: '$mira', type: 'character', name: 'Mira Solenne', firstLife: '$mira1' },
    { op: 'set_fact', subject: '$mira1', property: 'surname', value: { text: 'Solenne' } },
    { op: 'create_entity', ref: '$okoro', type: 'character', name: 'Mira Okoro', firstLife: '$okoro1' },
    { op: 'create_entity', ref: '$oren', type: 'character', name: 'Oren Vast', firstLife: '$oren1' },
    { op: 'create_entity', ref: '$rel', type: 'relationship', name: 'Mira Solenne & Oren Vast' },
    { op: 'set_fact', subject: '$rel', property: 'participant', value: { entity: '$mira' } },
    { op: 'set_fact', subject: '$rel', property: 'participant', value: { entity: '$oren' } },
    { op: 'create_document', ref: '$reldoc', entity: '$rel', name: 'History' },
    { op: 'create_entity', ref: '$place', type: 'place', name: 'Ashgrove' },
    { op: 'create_document', ref: '$doc', entity: '$place', name: 'History' },
  ]).refs as Record<string, string>;
  return { w, r };
}

const uidOf = (w: WikiService, ref: string) => w.store.entity(ref).uid;
const contentOf = (w: WikiService, block: string) => w.store.blockState(w.store.block(block)).content;
const mentions = (w: WikiService, block: string) =>
  (contentOf(w, block) as { content: Inline[] }).content.filter((i) => i.type === 'mention');
const decision = (w: WikiService, name: string) =>
  w.db.prepare('SELECT name, reason FROM name_decisions WHERE norm = ?').get(normName(name));

function preview(w: WikiService, ops: unknown[]) {
  const rev = w.openRevision(WIKI, agent);
  w.addOperations(rev, ops);
  return w.previewInWords(rev);
}

describe('FB-137: a remembered “not an entity” never silences a real name', () => {
  it('FB-137 an entity given for a name links it although the name was marked not an entity, and a revert restores the decision', () => {
    const w = importTypedWiki();
    const doc = w.edit(WIKI, importer, [
      { op: 'create_entity', ref: '$place', type: 'place', name: 'Ashgrove' },
      { op: 'create_document', ref: '$doc', entity: '$place', name: 'History' },
    ]).refs.$doc!;
    // Marked not an entity before anyone held the name (as on the live wiki).
    w.edit(WIKI, agent, [
      { op: 'insert_block', document: doc, content: p(t('The scribes wrote of Mira in passing.')) },
      { op: 'resolve_name', name: 'Mira', notEntity: 'already linked' },
    ]);
    expect(decision(w, 'Mira')).toMatchObject({ reason: 'already linked' });
    const mira = w.edit(WIKI, importer, [{ op: 'create_entity', ref: '$m', type: 'character', name: 'Mira' }])
      .refs.$m!;
    const e = w.edit(WIKI, agent, [
      {
        op: 'insert_block',
        ref: '$b',
        document: doc,
        content: p(t('In 3A 4 the envoy met Mira at the gate.')),
      },
      { op: 'resolve_name', name: 'Mira', entity: mira },
    ]);
    expect(mentions(w, e.refs.$b!)).toEqual([{ type: 'mention', entity: mira, words: 'Mira' }]);
    expect(e.notLinked).toBeUndefined();
    // The explicit choice forgot the decision; a revert of that revision restores it.
    expect(decision(w, 'Mira')).toBeUndefined();
    w.revert(WIKI, e.revision, agent);
    expect(decision(w, 'Mira')).toMatchObject({ reason: 'already linked' });
  });

  it('FB-137 a link asked for that links nothing is said, never reported as made', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, agent, [
      { op: 'insert_block', document: r.$doc!, content: p(t('The gate stood open.')) },
      { op: 'resolve_name', name: 'Oren Vast', entity: r.$oren! },
    ]);
    expect(e.notLinked).toEqual([{ name: 'Oren Vast', entity: uidOf(w, r.$oren!) }]);
  });

  it('FB-137 a remembered decision does not silence a name an entity holds', () => {
    const w = importTypedWiki();
    const doc = w.edit(WIKI, importer, [
      { op: 'create_entity', ref: '$place', type: 'place', name: 'Ashgrove' },
      { op: 'create_document', ref: '$doc', entity: '$place', name: 'History' },
    ]).refs.$doc!;
    // Every decision made before its entity existed.
    for (const name of ['Oren Vast', 'Silverhand', 'Tamsin', 'Solenne', 'Mira', 'Book of Hours'])
      w.edit(WIKI, agent, [
        { op: 'insert_block', document: doc, content: p(t(`In 3A 1 they spoke of ${name} once.`)) },
        { op: 'resolve_name', name, notEntity: 'a phrase' },
      ]);
    w.edit(WIKI, importer, [
      { op: 'create_entity', ref: '$oren', type: 'character', name: 'Oren Vast' },
      { op: 'set_fact', subject: '$oren', property: 'alias', value: { text: 'Silverhand' } },
      { op: 'create_entity', ref: '$t', type: 'character', name: 'Tam Reyes', firstLife: '$t1' },
      { op: 'set_fact', subject: '$t1', property: 'given_name', value: { text: 'Tamsin' } },
      { op: 'create_entity', ref: '$mira', type: 'character', name: 'Mira Solenne', firstLife: '$mira1' },
      { op: 'set_fact', subject: '$mira1', property: 'surname', value: { text: 'Solenne' } },
    ]);
    const asked = (name: string) =>
      (
        preview(w, [
          { op: 'insert_block', document: doc, content: p(t(`In 3A 9 the council heard of ${name} again.`)) },
        ]).result.names ?? []
      ).map((n) => n.name);
    // A name, an alias, a given name and one word of a person's name: asked again.
    expect(asked('Oren Vast')).toEqual(['Oren Vast']);
    expect(asked('Silverhand')).toEqual(['Silverhand']);
    expect(asked('Tamsin')).toEqual(['Tamsin']);
    expect(asked('Mira')).toEqual(['Mira']);
    // Only ever a surname, or no entity's: still remembered.
    expect(asked('Solenne')).toEqual([]);
    expect(asked('Book of Hours')).toEqual([]);
  });

  it('FB-137 “not an entity” on a name an entity holds settles that revision only, and the preview says so', () => {
    const { w, r } = world();
    const ops = [
      { op: 'insert_block', document: r.$doc!, content: p(t('In 3A 2 the wind was called Oren Vast.')) },
      { op: 'resolve_name', name: 'Oren Vast', notEntity: 'a wind' },
    ];
    const v = preview(w, ops);
    expect(v.operations).toContainEqual(
      expect.stringMatching(
        /marks “Oren Vast” not an entity for this revision only: “Oren Vast” \(e_\w+\) holds this name/u,
      ),
    );
    expect(v.result.notEntityOnce).toEqual([
      { name: 'Oren Vast', holder: { uid: uidOf(w, r.$oren!), name: 'Oren Vast', type: 'character' } },
    ]);
    const e = w.edit(WIKI, agent, ops);
    expect(e.names ?? []).toEqual([]);
    expect(decision(w, 'Oren Vast')).toBeUndefined();
    // Asked again in the next revision.
    expect(
      (
        preview(w, [
          { op: 'insert_block', document: r.$doc!, content: p(t('In 3A 3 the wind Oren Vast rose again.')) },
        ]).result.names ?? []
      ).map((n) => n.name),
    ).toEqual(['Oren Vast']);
  });

  it('FB-137 the tool says it: notEntityOnce, and the notEntity description', async () => {
    const { w, r } = world();
    const tools = toolsOf(w);
    const doc = w.store.document(r.$doc!).uid;
    const res = await call(tools, 'wiki_edit', {
      document: doc,
      section: doc,
      markdown: 'In 3A 2 the wind was called Oren Vast.',
      names: [{ name: 'Oren Vast', notEntity: 'a wind' }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.body.notEntityOnce).toEqual([
      expect.stringMatching(
        /^“Oren Vast”: for this revision only: Oren Vast \(e_\w+, character\) holds this name$/u,
      ),
    ]);
  });
});

describe('FB-137: a name the block already links is not asked about again', () => {
  it('FB-137 a short name is linked to the entity its block already links', () => {
    const { w, r } = world();
    const oren = uidOf(w, r.$oren!);
    // One fits: linked by the bridge, and said.
    const one = w.edit(WIKI, agent, [
      {
        op: 'insert_block',
        ref: '$b',
        document: r.$doc!,
        content: p(m(r.$oren!, 'Oren Vast'), t(' waited, and later they met Oren at the gate.')),
      },
    ]);
    expect(mentions(w, one.refs.$b!)).toEqual([
      { type: 'mention', entity: oren, words: 'Oren Vast' },
      { type: 'mention', entity: oren, words: 'Oren' },
    ]);
    expect(one.linkedByBridge).toEqual([{ name: 'Oren', entity: oren, block: one.refs.$b! }]);
    // Two fit: asked, as before.
    expect(() =>
      w.edit(WIKI, agent, [
        {
          op: 'insert_block',
          document: r.$doc!,
          content: p(
            m(r.$mira!, 'Mira Solenne'),
            t(' and '),
            m(r.$okoro!, 'Mira Okoro'),
            t(' argued, and later Mira left.'),
          ),
        },
      ]),
    ).toThrow(/Every named thing is its own entity.*“Mira”/su);
    // Words that were there before: untouched (information only).
    const b = w.edit(WIKI, importer, [
      {
        op: 'insert_block',
        ref: '$b',
        document: r.$doc!,
        content: p(m(r.$oren!, 'Oren Vast'), t(' sailed; Oren slept.')),
      },
    ]).refs.$b!;
    const kept = w.edit(WIKI, agent, [
      {
        op: 'edit_block',
        block: b,
        content: p(m(r.$oren!, 'Oren Vast'), t(' sailed at dawn; Oren slept.')),
      },
    ]);
    expect(mentions(w, b)).toEqual([{ type: 'mention', entity: oren, words: 'Oren Vast' }]);
    expect(kept.linkedByBridge).toBeUndefined();
    expect(kept.alsoUnlinked).toEqual([expect.objectContaining({ block: b, names: ['Oren'] })]);
  });
});

describe('FB-139: the right page, and whole names', () => {
  it('FB-139 a relationship page is not offered for one of its people, and its party is offered first', () => {
    const { w, r } = world();
    const names =
      preview(w, [
        {
          op: 'insert_block',
          document: r.$reldoc!,
          content: p(t('In 3A 6 the letters of Oren reached the coast.')),
        },
      ]).result.names ?? [];
    expect(names.map((n) => n.name)).toEqual(['Oren']);
    expect(names[0]!.candidates).toEqual([
      {
        uid: uidOf(w, r.$oren!),
        name: 'Oren Vast',
        type: 'character',
        why: 'a party to the document’s subject',
      },
    ]);
    // Its whole name still offers it.
    const whole =
      preview(w, [
        {
          op: 'insert_block',
          document: r.$reldoc!,
          content: p(t('In 3A 6 the bond called Mira Solenne & Oren Vast was sealed.')),
        },
      ]).result.names ?? [];
    expect(whole.flatMap((n) => n.candidates.map((c) => c.uid))).toContain(uidOf(w, r.$rel!));
  });

  it('FB-139 a name with a lower-case joined word is read and linked whole', () => {
    const { w, r } = world();
    const ids = w.edit(WIKI, importer, [
      { op: 'create_entity', ref: '$hoshi', type: 'character', name: 'Tamae no-Hoshi' },
      { op: 'create_entity', ref: '$tamae', type: 'character', name: 'Tamae' },
    ]).refs as Record<string, string>;
    // Read whole by the recogniser, with or without the dictionary's help at a sentence's start.
    const known = ['tamae no hoshi', 'tamae'];
    expect(
      namesIn(p(t('In 3A 7 the fleet followed Tamae no-Hoshi south.')), {
        inDictionary: (n) => known.includes(n),
      }).map((h) => h.name),
    ).toEqual(['Tamae no-Hoshi']);
    // Asked about whole; never linked to the other Tamae by its first word.
    const asked =
      preview(w, [
        {
          op: 'insert_block',
          document: r.$doc!,
          content: p(t('In 3A 7 the fleet followed Tamae no-Hoshi south.')),
        },
        { op: 'resolve_name', name: 'Tamae', entity: ids.$tamae! },
      ]).result.names ?? [];
    expect(asked.map((n) => n.name)).toEqual(['Tamae no-Hoshi']);
    // Linking the short name in place leaves it inside the longer one, and links its own occurrence.
    const b = w.edit(WIKI, importer, [
      {
        op: 'insert_block',
        ref: '$b',
        document: r.$doc!,
        content: p(t('In 3A 8 Tamae no-Hoshi met Tamae at dawn.')),
      },
    ]).refs.$b!;
    w.edit(WIKI, agent, [{ op: 'resolve_name', name: 'Tamae', entity: ids.$tamae!, blocks: [b] }]);
    expect(contentOf(w, b)).toEqual(
      p(t('In 3A 8 Tamae no-Hoshi met '), m(uidOf(w, ids.$tamae!), 'Tamae'), t(' at dawn.')),
    );
    // Where it only stands inside the longer name, the refusal says so.
    const inside = w.edit(WIKI, importer, [
      { op: 'insert_block', ref: '$b', document: r.$doc!, content: p(t('In 3A 9 Tamae no-Hoshi slept.')) },
    ]).refs.$b!;
    expect(() =>
      w.edit(WIKI, agent, [{ op: 'resolve_name', name: 'Tamae', entity: ids.$tamae!, blocks: [inside] }]),
    ).toThrow(/inside a longer name another entity holds \(“Tamae no-Hoshi”\)/u);
  });
});

describe('the once-only pass names-links-repaired', () => {
  function broken() {
    const { w, r } = world();
    const ids = w.edit(WIKI, importer, [
      { op: 'create_entity', ref: '$hoshi', type: 'character', name: 'Tamae no-Hoshi' },
      { op: 'create_entity', ref: '$tamae', type: 'character', name: 'Tamae' },
      { op: 'create_entity', ref: '$ev', type: 'event', name: 'Council at Dawn' },
      { op: 'set_fact', subject: '$ev', property: 'participant', value: { entity: r.$mira! } },
      { op: 'set_fact', subject: '$ev', property: 'participant', value: { entity: r.$okoro! } },
      { op: 'create_document', ref: '$evdoc', entity: '$ev', name: 'Account' },
      { op: 'create_document', ref: '$desc', entity: r.$oren!, name: 'Description', description: true },
    ]).refs as Record<string, string>;
    const rel = r.$rel!;
    const blocks = w.edit(WIKI, importer, [
      // a. the relationship's own page links itself for its people; one word fits nobody.
      {
        op: 'insert_block',
        ref: '$a1',
        document: r.$reldoc!,
        content: p(m(rel, 'Mira'), t(' wrote to '), m(rel, 'Oren'), t('; '), m(rel, 'Ash'), t(' watched.')),
      },
      // a. its whole name is left alone.
      {
        op: 'insert_block',
        ref: '$a2',
        document: r.$reldoc!,
        content: p(m(rel, 'Mira Solenne & Oren Vast'), t(' began.')),
      },
      // a. two participants fit: left.
      {
        op: 'insert_block',
        ref: '$a3',
        document: ids.$evdoc!,
        content: p(m(ids.$ev!, 'Mira'), t(' spoke first.')),
      },
      // b. a short link inside a longer name; and one whose longer words name nobody.
      {
        op: 'insert_block',
        ref: '$b1',
        document: r.$doc!,
        content: p(m(ids.$tamae!, 'Tamae'), t(' no-Hoshi sailed.')),
      },
      {
        op: 'insert_block',
        ref: '$b2',
        document: r.$doc!,
        content: p(m(ids.$tamae!, 'Tamae'), t(' Bay froze.')),
      },
      // c. a description: a full name linked; its own name, and a single word, left.
      {
        op: 'insert_block',
        ref: '$c1',
        document: ids.$desc!,
        content: p(t('Oren Vast is a sailor who served Mira Solenne and knew Tamae.')),
      },
    ]).refs as Record<string, string>;
    return { w, r, ids, blocks };
  }

  it('repairs each part, leaves what it cannot settle, logs its counts, and makes one revision', async () => {
    const { w, r, ids, blocks } = broken();
    const c = (await runNamesLinksRepaired(w))!;
    expect(c).toMatchObject({
      a: { examined: 4, changed: 2, left: 2 },
      b: { examined: 2, changed: 1, left: 1 },
      c: { examined: 2, changed: 1, left: 1 },
      blocks: 3,
      changedSince: 0,
    });
    expect(c.revisions).toHaveLength(1);
    expect(w.revisions.revision(c.revisions[0]!).author).toBe(NAMES_LINKS_AUTHOR);
    expect(namesLinksLogLine(c)).toMatch(
      /^wiki upgrade names-links-repaired: a\. examined 4, changed 2, left 2; b\. examined 2, changed 1, left 1; c\. examined 2, changed 1, left 1; 3 block\(s\) in 1 revision\(s\)$/u,
    );
    const rel = uidOf(w, r.$rel!);
    expect(contentOf(w, blocks.$a1!)).toEqual(
      p(
        m(uidOf(w, r.$mira!), 'Mira'),
        t(' wrote to '),
        m(uidOf(w, r.$oren!), 'Oren'),
        t('; '),
        m(rel, 'Ash'),
        t(' watched.'),
      ),
    );
    expect(mentions(w, blocks.$a2!)).toEqual([
      { type: 'mention', entity: rel, words: 'Mira Solenne & Oren Vast' },
    ]);
    expect(mentions(w, blocks.$a3!)).toEqual([
      { type: 'mention', entity: uidOf(w, ids.$ev!), words: 'Mira' },
    ]);
    expect(contentOf(w, blocks.$b1!)).toEqual(p(m(uidOf(w, ids.$hoshi!), 'Tamae no-Hoshi'), t(' sailed.')));
    expect(mentions(w, blocks.$b2!)).toEqual([
      { type: 'mention', entity: uidOf(w, ids.$tamae!), words: 'Tamae' },
    ]);
    expect(contentOf(w, blocks.$c1!)).toEqual(
      p(t('Oren Vast is a sailor who served '), m(uidOf(w, r.$mira!), 'Mira Solenne'), t(' and knew Tamae.')),
    );
  });

  it('running twice changes nothing, and Revert puts every link back', async () => {
    const { w, blocks } = broken();
    const before = Object.fromEntries(Object.values(blocks).map((b) => [b, contentOf(w, b)]));
    const c = (await runNamesLinksRepaired(w))!;
    const after = Object.fromEntries(Object.values(blocks).map((b) => [b, contentOf(w, b)]));
    // Once only, and nothing left to do if it did run again.
    expect(await runNamesLinksRepaired(w)).toBeNull();
    expect(drain(planNamesLinks(w, w.wiki(WIKI).id)).blocks).toEqual([]);
    expect(Object.fromEntries(Object.values(blocks).map((b) => [b, contentOf(w, b)]))).toEqual(after);
    w.revert(WIKI, c.revisions[0]!, agent);
    expect(Object.fromEntries(Object.values(blocks).map((b) => [b, contentOf(w, b)]))).toEqual(before);
  });

  it('runs once when the bridge attaches the wiki, after start, and logs its one line', async () => {
    const { w, ids, blocks } = broken();
    const logged: { o: object; m: string }[] = [];
    const rt = createWikiRuntime({
      mode: 'primary',
      log: { info: (o, m) => logged.push({ o, m }), warn: (o, m) => logged.push({ o, m }) },
    });
    rt.attach(w);
    // Read in steps after the start: nothing is written while attach runs.
    expect(mentions(w, blocks.$b1!)).toEqual([
      { type: 'mention', entity: uidOf(w, ids.$tamae!), words: 'Tamae' },
    ]);
    for (let i = 0; i < 50 && !logged.some((l) => /names-links-repaired/u.test(l.m)); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    const line = logged.find((l) => /names-links-repaired/u.test(l.m))!;
    expect(line.m).toMatch(
      /a\. examined 4, changed 2, left 2; b\. examined 2, changed 1, left 1; c\. examined 2/u,
    );
    expect(line.o).toMatchObject({ upgrade: 'names-links-repaired', blocks: 3 });
    expect(mentions(w, blocks.$b1!)).toEqual([
      { type: 'mention', entity: uidOf(w, ids.$hoshi!), words: 'Tamae no-Hoshi' },
    ]);
    rt.attach(null);
  });

  it('leaves a block changed between its reading and its writing', async () => {
    const { w, r, blocks } = broken();
    const pending = runNamesLinksRepaired(w);
    // The reading gives the loop a turn: an edit lands before the writing.
    w.edit(WIKI, importer, [
      { op: 'edit_block', block: blocks.$b1!, content: p(m(r.$oren!, 'Oren'), t(' changed it.')) },
    ]);
    const c = (await pending)!;
    expect(c).toMatchObject({ changedSince: 1, blocks: 2 });
    expect(mentions(w, blocks.$b1!)).toEqual([
      { type: 'mention', entity: uidOf(w, r.$oren!), words: 'Oren' },
    ]);
  });
});
