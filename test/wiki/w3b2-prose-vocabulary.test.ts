/**
 * W3b.2 (ADR 0117; the owner's trial of W3b): the prose check counts a mention of a vocabulary value's entity as that
 * value. Species, culture and life-state values map to entities by name, alias and singular or plural (“Human” ↔
 * Humans), so “[[Soraya]] is [[Humans|Human]] by race.” is found against her Foxian race.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { numberForms } from '../../src/wiki/checks/live.js';
import { importTypedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const agent = { author: 'mcp:claude-desktop/writer' };

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, { author: 'importer' }, [
    { op: 'create_entity', ref: '$s', type: 'character', name: 'Soraya bint al-Noor', firstLife: '$s1' },
    { op: 'set_fact', subject: '$s1', property: 'species', value: { text: 'Foxian' } },
    { op: 'create_entity', ref: '$k', type: 'character', name: 'Kazim Orhan', firstLife: '$k1' },
    { op: 'set_fact', subject: '$k1', property: 'species', value: { text: 'Human' } },
    { op: 'create_entity', ref: '$h', type: 'species', name: 'Humans' },
    { op: 'create_entity', ref: '$f', type: 'species', name: 'Foxians' },
    { op: 'set_fact', subject: '$f', property: 'alias', value: { text: 'Fox-folk' } },
    { op: 'create_document', ref: '$doc', entity: '$s', name: 'Biography' },
  ]).refs as Record<string, string>;
  return { w, r };
}

describe('a mention of a vocabulary value’s entity is that value', () => {
  it('“[[Soraya]] is [[Humans|Human]] by race.” is a prose finding: her race is Foxian', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, agent, [
      {
        op: 'insert_block',
        document: r.$doc!,
        content: p(m(r.$s!, 'Soraya'), t(' is '), m(r.$h!, 'Human'), t(' by race.')),
      },
    ]);
    expect(e.findings).toHaveLength(1);
    expect(e.findings![0]!.kind).toBe('prose');
    expect(e.findings![0]!.text).toMatch(
      /^“Soraya is Human by race\.” calls Soraya bint al-Noor Human, but Soraya bint al-Noor’s race is Foxian \(f_\w+\)\. If the sentence is right, leave it and say so: tell the owner it stands \(only the owner dismisses this finding\)\.$/,
    );
    expect(w.revisions.revision(e.revision).state).toBe('applied');
  });

  it('a mention of the entity for her own value (by plural name) is no finding, nor is the value’s entity a subject', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, agent, [
      {
        op: 'insert_block',
        document: r.$doc!,
        content: p(
          m(r.$s!, 'Soraya'),
          t(' is one of the '),
          m(r.$f!, 'Foxians'),
          t('. '),
          m(r.$h!, 'Humans'),
          t(' are Foxian neighbours.'),
        ),
      },
      { op: 'resolve_name', name: 'Foxian', notEntity: 'an adjective, not an entity' },
    ]);
    expect(e.findings).toEqual([]);
    expect(w.revisions.revision(e.revision).state).toBe('verified');
  });

  it('singular and plural forms of a value', () => {
    expect(numberForms('Human')).toEqual(expect.arrayContaining(['Human', 'Humans']));
    expect(numberForms('Humans')).toEqual(expect.arrayContaining(['Human']));
    expect(numberForms('Moon Elf')).toEqual(expect.arrayContaining(['Moon Elves']));
    expect(numberForms('Moon Elves')).toEqual(expect.arrayContaining(['Moon Elf']));
    expect(numberForms('Fairy')).toEqual(expect.arrayContaining(['Fairies']));
    expect(numberForms('Dragonkin')).toEqual(expect.arrayContaining(['Dragonkins']));
    expect(numberForms('Merman')).toEqual(expect.arrayContaining(['Mermen']));
  });
});
