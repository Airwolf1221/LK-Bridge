/**
 * R4 B6: `art_stale_folder_ref` read a folder path past its end. The live case: a line on Ophelia's page, "stored in
 * `Characters / Outsiders / Devils / Ophelia / Wardrobe` because it depicts a separate single-image combat outfit", was
 * reported as naming a folder "Wardrobe because it depicts a separate single-image combat outfit", which no longer
 * exists. The path ran on past the closing code span (the block's runs were joined, so the span's end was lost) to the
 * next punctuation.
 *
 * A folder path now ends at the end of a code span, at sentence punctuation, or at the first word that cannot be part of
 * a path (because, which, as, for and the like, in lower case: a folder's own name is written in title case, so "Tea
 * For Two" keeps its "For"). Both live examples are here; the second ("… / Imperial Regalia. Native asset ID: …") was
 * already read right, at the full stop, and stays so.
 */
import { describe, expect, it } from 'vitest';
import { readLayout } from '../../src/art/layout.js';
import { artLayoutFindings } from '../../src/audits/checks/art-layout.js';
import { library } from './fixtures.js';

const OPHELIA = 'Characters / Outsiders / Devils / Ophelia';
const ZHUANG = 'Characters / Elves / Vitra / Zhuang Fangyi';

const tree = () => ({
  Characters: {
    Outsiders: {
      Devils: {
        Ophelia: {
          _items: ['Ophelia - Primary Reference - Portrait'],
          Wardrobe: {
            _items: ['Ophelia - Combat Outfit - Front'],
            'Tea For Two': ['Ophelia - Tea For Two - Front', 'Ophelia - Tea For Two - Back'],
          },
        },
      },
    },
    Elves: {
      Vitra: {
        'Zhuang Fangyi': {
          _items: ['Zhuang Fangyi - Primary Reference - Portrait'],
          'Imperial Regalia': [
            'Zhuang Fangyi - Imperial Regalia - Front',
            'Zhuang Fangyi - Imperial Regalia - Back',
          ],
        },
      },
    },
  },
});

/** The stale-reference findings for one page of these blocks, for the character at `path`. */
function stale(path: string, blocks: unknown[], lib = library(tree())) {
  const layout = readLayout(lib, lib.folderId(path))!;
  return artLayoutFindings(layout, {
    view: lib,
    pages: [{ pageId: 'pg000001', documentId: 'dc000001', blocks }],
  }).filter((f) => f.code === 'art_stale_folder_ref');
}

const para = (id: string, ...content: Record<string, unknown>[]) => ({ id, kind: 'paragraph', content });

describe('art_stale_folder_ref: where a folder path ends (R4 B6)', () => {
  it('live example 1: the path ends at the end of the code span (a code run)', () => {
    const f = stale(OPHELIA, [
      para(
        'b1',
        { text: 'Its sole image is stored in ' },
        { text: `${OPHELIA} / Wardrobe`, code: true },
        { text: ' because it depicts a separate single-image combat outfit.' },
      ),
    ]);
    expect(f).toEqual([]);
  });

  it('live example 1 as typed text: literal backticks end the path too', () => {
    const f = stale(OPHELIA, [
      para('b1', {
        text: `Its sole image is stored in \`${OPHELIA} / Wardrobe\` because it depicts a separate single-image combat outfit`,
      }),
    ]);
    expect(f).toEqual([]);
  });

  it('live example 1 without a code span: "because" ends the path', () => {
    const f = stale(OPHELIA, [
      para('b1', {
        text: `Its sole image is stored in ${OPHELIA} / Wardrobe because it depicts a separate single-image combat outfit`,
      }),
    ]);
    expect(f).toEqual([]);
  });

  it('live example 2: the path ends at the full stop (as it already did)', () => {
    const f = stale(ZHUANG, [
      para('b1', { text: `Filed under ${ZHUANG} / Imperial Regalia. Native asset ID: zfreg001.` }),
    ]);
    expect(f).toEqual([]);
  });

  it('a stale path in a code span is reported as the path alone, and its fix replaces only the path', () => {
    const f = stale(OPHELIA, [
      para(
        'b1',
        { text: 'Its sole image is stored in ' },
        { text: `${OPHELIA} / Combat`, code: true },
        { text: ' because it depicts a separate single-image combat outfit.' },
      ),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]!.evidence).toMatchObject({ stale: `${OPHELIA} / Combat` });
    expect(f[0]!.message).toMatch(
      /names Characters \/ Outsiders \/ Devils \/ Ophelia \/ Combat, which no longer/,
    );
    expect(f[0]!.message).not.toMatch(/because/);
  });

  it('live example 2 once the folder moved: the stale path stops at the full stop, its new place suggested', () => {
    const lib = library({
      Characters: {
        Elves: {
          Vitra: {
            'Zhuang Fangyi': {
              _items: ['Zhuang Fangyi - Primary Reference - Portrait'],
              Wardrobe: { 'Imperial Regalia': ['Zhuang Fangyi - Imperial Regalia - Front'] },
            },
          },
        },
      },
    });
    const f = stale(
      ZHUANG,
      [para('b1', { text: `Filed under ${ZHUANG} / Imperial Regalia. Native asset ID: zfreg001.` })],
      lib,
    );
    expect(f).toHaveLength(1);
    expect(f[0]!.evidence).toMatchObject({
      stale: `${ZHUANG} / Imperial Regalia`,
      to: `${ZHUANG} / Wardrobe / Imperial Regalia`,
    });
    expect(f[0]!.fix?.args).toMatchObject({ from: `${ZHUANG} / Imperial Regalia` });
  });

  it('other words that cannot be part of a path end it: which, as, for, since, while', () => {
    for (const tail of [
      'which holds her combat outfit',
      'as a single-image outfit',
      'for the combat set',
      'since the owner moved it',
      'while the set is drafted',
    ]) {
      const f = stale(OPHELIA, [para('b1', { text: `Kept in ${OPHELIA} / Wardrobe ${tail}.` })]);
      expect(f, tail).toEqual([]);
    }
  });

  it('a folder whose own name holds such a word in title case is still read whole', () => {
    const f = stale(OPHELIA, [para('b1', { text: `The pair is in ${OPHELIA} / Wardrobe / Tea For Two.` })]);
    expect(f).toEqual([]);
  });
});
