/**
 * W5a.2 (ADR 0134 §6): the clear faults of the third feedback export (FB-024 to FB-036).
 */
import { describe, expect, it } from 'vitest';
import type { WikiService } from '../../src/wiki/service.js';
import { entityImpact } from '../../src/wiki/impact.js';
import { checkedWiki, freshWiki, WIKI, yearOf } from './helpers.js';

const owner = { author: 'owner' };

const names = (w: WikiService, uid: string) =>
  w.db
    .prepare<[number], { text: string; role: string }>(
      "SELECT value_text AS text, role FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 ORDER BY id",
    )
    .all(w.store.entity(uid).id);

describe('FB-036: a merge adds no alias the same as a name the entity already has', () => {
  it('collapses an identical name, and keeps a different one as an alias', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      {
        op: 'create_entity',
        ref: '$a',
        type: 'character',
        name: 'Assault Against the Bearer of Imperial Office',
      },
      {
        op: 'create_entity',
        ref: '$b',
        type: 'character',
        name: 'Assault Against the Bearer of Imperial Office',
        distinct: true,
      },
      { op: 'create_entity', ref: '$c', type: 'character', name: 'Void Lord Mirala' },
      { op: 'create_entity', ref: '$d', type: 'character', name: 'Mirala of the Void' },
    ]).refs;
    const merged = w.edit(WIKI, owner, [
      { op: 'merge_entities', from: r.$b, into: r.$a },
      { op: 'merge_entities', from: r.$d, into: r.$c },
    ]);
    expect(names(w, r.$a!)).toEqual([{ text: 'Assault Against the Bearer of Imperial Office', role: null }]);
    expect(names(w, r.$c!)).toEqual([
      { text: 'Void Lord Mirala', role: null },
      { text: 'Mirala of the Void', role: 'alias' },
    ]);
    expect(w.revisionInWords(merged.revision).changes.join('\n')).not.toMatch(
      /adds alias “Assault Against the Bearer of Imperial Office”/,
    );
    // The old address still leads to the survivor, and the revert brings both back.
    expect(w.entity(WIKI, r.$b!).uid).toBe(r.$a);
    w.revert(WIKI, merged.revision, owner);
    expect(names(w, r.$b!)).toEqual([{ text: 'Assault Against the Bearer of Imperial Office', role: null }]);
  });
});

describe('FB-034: an as-of answer lists a relationship once', () => {
  it('however many participant facts name the entity', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$s', type: 'character', name: 'Soraya bint al-Noor' },
      { op: 'create_entity', ref: '$l', type: 'character', name: 'Lian Xin' },
      { op: 'create_entity', ref: '$r', type: 'relationship', name: 'Lian Xin & Soraya bint al-Noor' },
      { op: 'set_fact', subject: '$r', property: 'participant', value: { entity: '$s' } },
      { op: 'set_fact', subject: '$r', property: 'participant', value: { entity: '$l' } },
      {
        op: 'set_fact',
        subject: '$r',
        property: 'participant',
        value: { entity: '$s' },
        start: yearOf(1250918 - 611 + 150),
      },
      {
        op: 'set_fact',
        subject: '$r',
        property: 'phase',
        value: { text: 'friends' },
        start: yearOf(1250918 - 611 + 150),
      },
    ]).refs;
    const at = w.asOf(WIKI, r.$s!, yearOf(1250918 - 611 + 168));
    expect(at.relationships.map((x) => x.uid)).toEqual([r.$r]);
    expect(at.relationships[0]).toMatchObject({ participation: 'true' });
    expect(at.relationships[0]!.phases).toHaveLength(1);
  });
});

describe('FB-030: a merge into a type without lives does not leave a life behind', () => {
  it('is refused, naming the life, until the life is dealt with in the same revision', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$k', type: 'character', name: 'Yokai King' },
      { op: 'create_entity', ref: '$z', type: 'artefact', name: 'Zantetsuken' },
    ]).refs;
    const life = w.db
      .prepare<[number], { uid: string }>('SELECT uid FROM entities WHERE person_id = ? AND deleted = 0')
      .get(w.store.entity(r.$k!).id)!.uid;
    expect(() =>
      w.edit(WIKI, owner, [{ op: 'merge_entities', from: r.$k, into: r.$z, allowTypeChange: true }]),
    ).toThrow(new RegExp(`Yokai King has a life \\(.*${life}\\) and an artefact has none`));
    w.edit(WIKI, owner, [
      { op: 'delete_entity', entity: life },
      { op: 'merge_entities', from: r.$k, into: r.$z, allowTypeChange: true },
    ]);
    expect(
      w.db
        .prepare('SELECT COUNT(*) AS n FROM entities WHERE person_id = ? AND deleted = 0')
        .get(w.store.entity(r.$z!).id),
    ).toEqual({ n: 0 });
    expect(
      names(w, r.$z!)
        .map((n) => n.text)
        .sort(),
    ).toEqual(['Yokai King', 'Zantetsuken']);
  });
});

describe('FB-035: a document’s scope is seen when it changes, read and searched', () => {
  it('says the old and new scope, shows it with the document, and finds its words', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$s', type: 'polity', name: 'Saray Oratrice' },
      {
        op: 'create_document',
        ref: '$d',
        entity: '$s',
        name: 'Institution',
        scope: ['Its trials of 4A 566 and 4A 576.'],
      },
    ]).refs;
    const rev = w.openRevision(WIKI, owner);
    w.addOperations(rev, [
      {
        op: 'update_document',
        document: r.$d,
        scope: ['Exceptional mortal consultation, and how it is sought.'],
      },
    ]);
    expect(w.operationsInWords(rev).join('\n')).toMatch(
      /changes document “Institution” of Saray Oratrice: its scope to “Exceptional mortal consultation, and how it is sought\.”/,
    );
    const applied = w.apply(rev);
    expect(w.revisionInWords(applied.revision).changes.join('\n')).toMatch(
      /changes document “Institution” of Saray Oratrice: its scope from “Its trials of 4A 566 and 4A 576\.” to “Exceptional mortal consultation, and how it is sought\.”/,
    );
    expect(w.document(r.$d!).scope).toEqual(['Exceptional mortal consultation, and how it is sought.']);
    expect(w.search(WIKI, 'exceptional mortal consultation').scopes).toEqual([
      {
        document: r.$d,
        documentName: 'Institution',
        entity: r.$s,
        entityName: 'Saray Oratrice',
        scope: ['Exceptional mortal consultation, and how it is sought.'],
      },
    ]);
    expect(w.search(WIKI, 'withdrawn trials').scopes).toBeUndefined();
  });
});

describe('FB-029: wiki_impact’s unlinked text leaves out a life’s names linked to its person', () => {
  it('lists no block that mentions the person, and still lists a plain one', () => {
    const w = freshWiki();
    const para = (...content: unknown[]) => ({ type: 'paragraph', content });
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$k', type: 'character', name: 'Katsuragi Yamato' },
      { op: 'create_entity', ref: '$p', type: 'polity', name: 'Yamato Teikoku' },
      { op: 'create_document', ref: '$d', entity: '$p', name: 'Polity' },
      {
        op: 'insert_block',
        ref: '$linked',
        document: '$d',
        content: para(
          { type: 'mention', entity: '$k', words: 'Katsuragi Yamato' },
          { type: 'text', text: ' is crowned.' },
        ),
      },
      {
        op: 'insert_block',
        ref: '$plain',
        document: '$d',
        content: para({ type: 'text', text: 'Katsuragi Yamato abdicates.' }),
      },
    ]).refs;
    const life = w.db
      .prepare<[number], { uid: string }>('SELECT uid FROM entities WHERE person_id = ?')
      .get(w.store.entity(r.$k!).id)!.uid;
    for (const who of [r.$k!, life])
      expect(entityImpact(w.store, who).unlinkedText.blocks.map((b) => b.block)).toEqual([r.$plain]);
  });
});

describe('FB-026: resolve_name links a name in place in blocks the revision does not otherwise edit', () => {
  it('turns only those words into a mention, keeps the rest, is revertible, and refuses where nothing would change', () => {
    const w = checkedWiki();
    const agent = { author: 'mcp:claude-desktop/writer' };
    const y = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$y', type: 'polity', name: 'Yamato Teikoku' },
    ]).refs;
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$l', type: 'institution', name: 'Rangawan Imperial Office' },
      { op: 'create_document', ref: '$d', entity: '$l', name: 'Law' },
      {
        op: 'insert_block',
        ref: '$b',
        document: '$d',
        content: {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Enacted in ' },
            { type: 'text', text: 'Yamato Teikoku', marks: ['bold'] },
            { type: 'text', text: ' by its first sovereign.' },
          ],
        },
      },
      {
        op: 'insert_block',
        ref: '$other',
        document: '$d',
        content: { type: 'paragraph', content: [{ type: 'text', text: 'Its provisions are listed below.' }] },
      },
    ]).refs;
    const before = w.store.blockState(w.store.block(r.$b!)).content;
    const linked = w.edit(WIKI, agent, [
      { op: 'resolve_name', name: 'Yamato Teikoku', entity: y.$y, blocks: [r.$b] },
    ]);
    expect(w.operationsInWords(linked.revision).join('')).toMatch(
      /links the name “Yamato Teikoku” to .* in block .*in place/,
    );
    expect(w.store.blockState(w.store.block(r.$b!)).content).toEqual({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Enacted in ' },
        // W4h (ADR 0147, FB-064): the mention keeps the words' marks (before W4h it carried none).
        { type: 'mention', entity: y.$y, words: 'Yamato Teikoku', marks: ['bold'] },
        { type: 'text', text: ' by its first sovereign.' },
      ],
    });
    // Nothing would change in a block without the name, nor in one where it is a mention already.
    for (const block of [r.$other!, r.$b!])
      expect(() =>
        w.edit(WIKI, agent, [{ op: 'resolve_name', name: 'Yamato Teikoku', entity: y.$y, blocks: [block] }]),
      ).toThrow(new RegExp(`not in the plain words of ${block}.*nothing would change`));
    expect(() =>
      w.edit(WIKI, agent, [{ op: 'resolve_name', name: 'X', notEntity: 'a letter', blocks: [r.$b] }]),
    ).toThrow(/only with entity/);
    w.revert(WIKI, linked.revision, owner);
    expect(w.store.blockState(w.store.block(r.$b!)).content).toEqual(before);
  });
});

describe('FB-027: past a death undone, the as-of answer says it was undone', () => {
  it('keeps the death true (it happened) with the reason, and says nothing before the resuscitation', () => {
    const w = freshWiki();
    const Y = 1250918 - 611; // 4A 0
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid' },
    ]).refs;
    const life = w.db
      .prepare<[number], { uid: string }>('SELECT uid FROM entities WHERE person_id = ?')
      .get(w.store.entity(r.$m!).id)!.uid;
    w.edit(WIKI, owner, [
      {
        op: 'set_fact',
        subject: life,
        property: 'died',
        value: { date: yearOf(Y + 950) },
        start: yearOf(Y + 950),
        end: yearOf(Y + 960),
      },
    ]);
    const died = (y: number) =>
      w.asOf(WIKI, r.$m!, yearOf(y)).incarnations[0]!.facts.find((f) => f.property === 'died');
    expect(died(Y + 970)?.truth).toBe('true');
    expect(died(Y + 970)?.reason).toMatch(/undone after .*the last day dead.*resuscitated/);
    expect(died(Y + 955)?.reason ?? '').not.toMatch(/undone/);
  });
});

describe('FB-040: a draft another writer’s change broke can be repaired', () => {
  it('takes out dependent operations, then puts use_entity in the creator’s place', () => {
    const w = checkedWiki();
    const agent = { author: 'mcp:claude-desktop/writer' };
    const rev = w.openRevision(WIKI, agent);
    w.addOperations(rev, [
      { op: 'create_entity', ref: '$army', type: 'institution', name: 'First Royal Army' },
      { op: 'create_entity', ref: '$guard', type: 'institution', name: 'Royal Guard of Menkheti' },
      { op: 'set_fact', subject: '$guard', property: 'controlled_by', value: { entity: '$army' } },
      { op: 'create_entity', ref: '$wing', type: 'institution', name: 'Early Cavalry Wing' },
    ]);
    // Meanwhile another writer makes the same army.
    const army = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$a', type: 'institution', name: 'First Royal Army' },
    ]).refs.$a!;
    expect(() => w.preview(rev)).toThrow(/First Royal Army/);
    // Taking out an operation is allowed though the draft still fails; it says what does.
    const removed = w.changeOperation(WIKI, rev, 4, null);
    expect(removed.stillFails).toMatch(/Operation 1 \(create_entity\).*First Royal Army/);
    // The creator cannot go while a later operation uses its ref; use_entity takes its place.
    expect(() => w.changeOperation(WIKI, rev, 1, null)).toThrow(/use_entity \{ref, entity\}/);
    const replaced = w.changeOperation(WIKI, rev, 1, [{ op: 'use_entity', ref: '$army', entity: army }]);
    expect(replaced.stillFails).toBeUndefined();
    expect(w.operationsInWords(rev)[0]).toMatch(
      /names “First Royal Army” \$army \(an entity that exists; nothing changes\)/,
    );
    w.apply(rev);
    expect(w.entity(WIKI, army).uid).toBe(army);
  });
});
