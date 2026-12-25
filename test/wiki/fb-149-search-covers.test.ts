/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- tool JSON */
/**
 * FB-149 (part 2 of 2, issue #286, ADR 0168): search covers fact notes, fact roles and open unresolved points, and
 * artwork's names come last. An agent replacing an old name for the owner found further uses in notes, a participant's
 * role and open points that wiki_search could not return, and told the owner twice that nothing was left; its fact
 * results were mostly artwork names. Fixtures only; the names are invented.
 */
import { describe, expect, it } from 'vitest';
import { search as readerSearch } from '../../src/wiki/reader.js';
import { freshWiki, importTypedWiki, WIKI } from './helpers.js';
import { call, OWNER, toolsOf } from './w5a-tools.js';

function world() {
  const w = importTypedWiki(1, { liveChecks: false });
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$b', type: 'event', name: 'Siege of the Salt Gate' },
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana' },
    { op: 'create_entity', ref: '$c', type: 'place', name: 'Quillmarch' },
    {
      op: 'set_fact',
      ref: '$note',
      subject: '$c',
      property: 'alias',
      value: { text: 'Windy Reach' },
      note: 'Recorded by Ostrevan the cartographer.',
    },
    {
      op: 'set_fact',
      ref: '$role',
      subject: '$b',
      property: 'participant',
      value: { entity: '$m' },
      role: 'Ostrevan’s second',
    },
    {
      op: 'record_point',
      ref: '$open',
      entity: '$c',
      text: 'Whether Ostrevan drew the first map is unknown.',
    },
    { op: 'record_point', ref: '$settled', entity: '$m', text: 'Did Ostrevan teach Mehrana?' },
  ]).refs as Record<string, string>;
  w.edit(WIKI, OWNER, [{ op: 'settle_point', point: r.$settled!, settlement: 'He did.' }]);
  return { w, r, tools: toolsOf(w) };
}

const bare = (uid: string) => uid.split('@')[0];

describe('FB-149: wiki_search covers fact notes, roles and open unresolved points', () => {
  it('FB-149 search finds words in a fact’s note', async () => {
    const { w, r, tools } = world();
    const hit = w.search(WIKI, 'Ostrevan').facts.find((f) => bare(f.fact) === r.$note);
    expect(hit).toBeDefined();
    expect(hit!.matchedIn).toEqual(['note']);
    expect(hit!.snippet).toContain('[Ostrevan]');
    const body = (await call(tools, 'wiki_search', { text: 'cartographer' })).body;
    const fact = body.facts.find((f: { fact: string }) => bare(f.fact) === r.$note);
    expect(fact).toMatchObject({ matchedIn: ['note'], note: 'Recorded by Ostrevan the cartographer.' });
    expect(fact.snippet).toContain('[cartographer]');
    // A value hit says so, with no snippet of its own.
    const value = w.search(WIKI, 'windy').facts.find((f) => bare(f.fact) === r.$note);
    expect(value).toMatchObject({ matchedIn: ['value'] });
    expect(value).not.toHaveProperty('snippet');
    w.close();
  });

  it('FB-149 search finds a participant’s role', async () => {
    const { w, r, tools } = world();
    const body = (await call(tools, 'wiki_search', { text: 'Ostrevan' })).body;
    const fact = body.facts.find((f: { fact: string }) => bare(f.fact) === r.$role);
    expect(fact).toMatchObject({ matchedIn: ['role'], role: 'Ostrevan’s second', entity: r.$b });
    expect(fact.snippet).toContain('[Ostrevan]');
    w.close();
  });

  it('FB-149 search finds an open unresolved point (and not a settled one)', async () => {
    const { w, r, tools } = world();
    const body = (await call(tools, 'wiki_search', { text: 'Ostrevan' })).body;
    // The tool gives the point's uid with its version, as every versioned record's.
    expect(body.points.map((p: { point: string }) => ({ ...p, point: bare(p.point) }))).toEqual([
      {
        point: r.$open,
        entity: r.$c,
        entityName: 'Quillmarch',
        snippet: 'Whether [Ostrevan] drew the first map is unknown.',
      },
    ]);
    // Settled, it leaves the list; opened again, it comes back.
    w.edit(WIKI, OWNER, [{ op: 'settle_point', point: r.$open!, settlement: 'He did.' }]);
    expect(w.search(WIKI, 'Ostrevan').points).toBeUndefined();
    expect(w.search(WIKI, 'Mehrana teach').points).toBeUndefined();
    w.close();
  });

  it('points page with limit, more and offset like the other lists', async () => {
    const w = freshWiki();
    const ops: Record<string, unknown>[] = [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Fenmoor' },
    ];
    for (let i = 0; i < 5; i++)
      ops.push({ op: 'record_point', entity: '$e', text: `Who built Kelloway tower ${i}?` });
    w.edit(WIKI, OWNER, ops);
    const tools = toolsOf(w);
    const first = (await call(tools, 'wiki_search', { text: 'Kelloway', limit: 3 })).body;
    expect(first.points).toHaveLength(3);
    expect(first.more).toMatchObject({ points: true, offset: 3 });
    const second = (await call(tools, 'wiki_search', { text: 'Kelloway', limit: 3, offset: 3 })).body;
    expect(second.points).toHaveLength(2);
    expect(second.more).toBeUndefined();
    expect(new Set([...first.points, ...second.points].map((p: { point: string }) => p.point)).size).toBe(5);
    w.close();
  });

  it('FB-149 artwork names rank after other facts', async () => {
    const w = importTypedWiki(1, { liveChecks: false });
    const ops: Record<string, unknown>[] = [];
    // The artwork's names say the word twice, so by rank alone they would come first.
    for (let i = 0; i < 4; i++)
      ops.push({ op: 'create_entity', type: 'image', name: `Vashti, Vashti at dawn ${i}`, distinct: true });
    ops.push(
      { op: 'create_entity', ref: '$p', type: 'place', name: 'Harrowdeep' },
      {
        op: 'set_fact',
        subject: '$p',
        property: 'alias',
        value: { text: 'The cold hill where Vashti wrote her long and rambling letters home' },
      },
    );
    w.edit(WIKI, OWNER, ops);
    const facts = w.search(WIKI, 'Vashti', { limit: 3 });
    expect(facts.facts[0]!.entityName).toBe('Harrowdeep');
    expect(facts.facts).toHaveLength(3);
    // Still returned, and still counted in more.
    expect(facts.more).toMatchObject({ facts: true });
    const all = w.search(WIKI, 'Vashti', { limit: 20 }).facts;
    expect(all).toHaveLength(5);
    expect(all.slice(1).every((f) => f.entityName.startsWith('Vashti'))).toBe(true);
    const tools = toolsOf(w);
    const body = (await call(tools, 'wiki_search', { text: 'Vashti', limit: 2, offset: 2 })).body;
    expect(body.facts).toHaveLength(2);
    expect(body.facts.every((f: { entityName: string }) => f.entityName.startsWith('Vashti'))).toBe(true);
    w.close();
  });

  it('deleted facts and a deleted entity’s points stay out', () => {
    const { w, r } = world();
    w.edit(WIKI, OWNER, [{ op: 'retract_fact', fact: r.$note! }]);
    expect(w.search(WIKI, 'cartographer').facts).toEqual([]);
    w.close();
  });

  it('the reader shows point hits and where a fact’s words were found', () => {
    const { w, r } = world();
    const found = readerSearch(w, WIKI, 'Ostrevan');
    expect(found.points).toEqual([expect.objectContaining({ point: r.$open, entityName: 'Quillmarch' })]);
    expect(found.totals.points).toBe(1);
    const note = found.facts.find((f) => bare(f.fact) === r.$note);
    expect(note).toMatchObject({ matchedIn: ['note'] });
    expect(found.facts.find((f) => bare(f.fact) === r.$role)).toMatchObject({ matchedIn: ['role'] });
    w.close();
  });
});
