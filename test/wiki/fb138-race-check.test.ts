import { expect, it } from 'vitest';
import { checkProse, endsWithRace } from '../../src/wiki/checks/live.js';
import { importTypedWiki, WIKI } from './helpers.js';

/** A paragraph on `doc` of text and mentions; returns the prose findings' details for it. */
function claimer(w: ReturnType<typeof importTypedWiki>, doc: string) {
  const wiki = w.wiki(WIKI).id;
  return (
    ...content: ({ type: 'text'; text: string } | { type: 'mention'; entity: string; words: string })[]
  ) => {
    const block = w.edit(WIKI, { author: 'importer' }, [
      { op: 'insert_block', ref: '$b', document: doc, content: { type: 'paragraph', content } },
    ]).refs.$b!;
    return checkProse(w.store, wiki, [w.store.block(block).id]).found.map((f) => f.details);
  };
}
const text = (t: string) => ({ type: 'text' as const, text: t });
const mention = (entity: string, words: string) => ({ type: 'mention' as const, entity, words });

it('FB-138 a linked Dragon agrees with a recorded True Dragon (Lung)', () => {
  const w = importTypedWiki(1, { liveChecks: false });
  const { refs } = w.edit(WIKI, { author: 'importer' }, [
    { op: 'create_entity', ref: '$dragons', type: 'species', name: 'True Dragons' },
    { op: 'create_entity', ref: '$vitraRace', type: 'species', name: 'Vitra' },
    // Another person's race, True Dragon, makes the True Dragons page a race word.
    { op: 'create_entity', ref: '$other', type: 'character', name: 'Nelo', firstLife: '$otherLife' },
    { op: 'set_fact', subject: '$otherLife', property: 'species', value: { text: 'True Dragon' } },
    { op: 'create_entity', ref: '$person', type: 'character', name: 'Mera', firstLife: '$life' },
    { op: 'set_fact', subject: '$life', property: 'alias', value: { text: 'Merai' } },
    {
      op: 'set_fact',
      ref: '$early',
      subject: '$life',
      property: 'species',
      value: { text: 'True Dragon (Lung)' },
    },
    { op: 'set_fact', ref: '$late', subject: '$life', property: 'species', value: { text: 'Vitra' } },
    { op: 'order_names', entity: '$life', field: 'species', names: ['True Dragon (Lung)', 'Vitra'] },
    { op: 'create_document', ref: '$doc', entity: '$other', name: 'Biography' },
  ]);
  const claim = claimer(w, refs.$doc!);
  // The entry's passage: the earlier race undated, a later different one, and “Dragon” a mention of the race's page.
  expect(
    claim(
      text('The court changed, while '),
      mention(refs.$person!, 'Merai'),
      text(' remains '),
      mention(refs.$dragons!, 'Dragon'),
      text('.'),
    ),
  ).toEqual([]);
  // Plain, as before.
  expect(
    claim(text('The court changed, while '), mention(refs.$person!, 'Merai'), text(' remains Dragon.')),
  ).toEqual([]);
  // The conditions on standalone stay: “Dragon rider” is no race claim, linked or not.
  expect(
    claim(mention(refs.$person!, 'Mera'), text(' is a '), mention(refs.$dragons!, 'Dragon'), text(' rider.')),
  ).toEqual([]);
  // Another race's page shown as “Dragon” is not the broader word for the recorded race.
  expect(
    claim(mention(refs.$other!, 'Nelo'), text(' remains '), mention(refs.$vitraRace!, 'Dragon'), text('.')),
  ).toEqual([expect.objectContaining({ property: 'species', written: 'Dragon' })]);
  w.close();
});

it('FB-138 a subrace in prose agrees with the recorded parent race', () => {
  const w = importTypedWiki(1, { liveChecks: false });
  const { refs } = w.edit(WIKI, { author: 'importer' }, [
    { op: 'create_entity', ref: '$genie', type: 'species', name: 'Genie' },
    { op: 'create_entity', ref: '$wish', type: 'species', name: 'Wishmaker Genie' },
    { op: 'create_entity', ref: '$frost', type: 'species', name: 'Frost Genie' },
    { op: 'create_entity', ref: '$sun', type: 'species', name: 'Sun Elf' },
    { op: 'create_entity', ref: '$moon', type: 'species', name: 'Moongenie' },
    { op: 'create_entity', ref: '$x', type: 'character', name: 'Ilyas', firstLife: '$xl' },
    { op: 'set_fact', ref: '$xRace', subject: '$xl', property: 'species', value: { text: 'Genie' } },
    // A recorded race written in the plural.
    { op: 'create_entity', ref: '$p', type: 'character', name: 'Bastien', firstLife: '$pl' },
    { op: 'set_fact', subject: '$pl', property: 'species', value: { text: 'Genies' } },
    { op: 'create_entity', ref: '$y', type: 'character', name: 'Leto', firstLife: '$yl' },
    { op: 'set_fact', ref: '$yRace', subject: '$yl', property: 'species', value: { text: 'Vitra' } },
    { op: 'create_entity', ref: '$z', type: 'character', name: 'Saro', firstLife: '$zl' },
    { op: 'set_fact', subject: '$zl', property: 'species', value: { text: 'Wishmaker Genie' } },
    { op: 'create_entity', ref: '$q', type: 'character', name: 'Tamsin', firstLife: '$ql' },
    { op: 'set_fact', subject: '$ql', property: 'species', value: { text: 'Frost Genie' } },
    { op: 'create_entity', ref: '$r', type: 'character', name: 'Aren', firstLife: '$rl' },
    { op: 'set_fact', subject: '$rl', property: 'species', value: { text: 'Sun Elf' } },
    { op: 'create_entity', ref: '$s', type: 'character', name: 'Odile', firstLife: '$sl' },
    { op: 'set_fact', subject: '$sl', property: 'species', value: { text: 'Moongenie' } },
    { op: 'create_document', ref: '$doc', entity: '$q', name: 'Notes' },
  ]);
  const claim = claimer(w, refs.$doc!);
  const is = (who: string, words: string) =>
    claim(mention(refs[who]!, w.store.entity(refs[who]!).display_name), text(words));
  // Singular, plain and linked; plural.
  expect(is('$x', ' is a Wishmaker Genie.')).toEqual([]);
  expect(
    claim(mention(refs.$x!, 'Ilyas'), text(' is a '), mention(refs.$wish!, 'Wishmaker Genie'), text('.')),
  ).toEqual([]);
  expect(is('$p', ' is a Wishmaker Genie.')).toEqual([]);
  // The comparison itself: whole words, singular and plural equal, and never the reverse.
  expect(endsWithRace('Wishmaker Genies', 'Genie')).toBe(true);
  expect(endsWithRace('Wishmaker Genie', 'Genies')).toBe(true);
  expect(endsWithRace('Old Sun Elves', 'Sun Elf')).toBe(true);
  expect(endsWithRace('Moongenie', 'Genie')).toBe(false);
  expect(endsWithRace('Genie', 'Wishmaker Genie')).toBe(false);
  expect(endsWithRace('True Dragon (Lung)', 'Dragon')).toBe(false);
  // A word that only ends in the same letters is not the race.
  expect(is('$x', ' is a Moongenie.')).toEqual([
    expect.objectContaining({
      property: 'species',
      written: 'Moongenie',
      facts: [{ value: 'Genie', fact: refs.$xRace }],
    }),
  ]);
  // Different races still raise.
  expect(is('$y', ' is a Sun Elf.')).toEqual([
    expect.objectContaining({ written: 'Sun Elf', facts: [{ value: 'Vitra', fact: refs.$yRace }] }),
  ]);
  expect(is('$y', ' is a Frost Genie.')).toEqual([
    expect.objectContaining({ written: 'Frost Genie', facts: [{ value: 'Vitra', fact: refs.$yRace }] }),
  ]);
  w.close();
});
