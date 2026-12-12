/**
 * W1 (ADR 0104 decision 9; design 3D): the three-way merge a revert runs on prose. Words only the reverted revision
 * changed go back; words a later edit changed stay; the same words changed both ways stop the merge.
 */
import { describe, expect, it } from 'vitest';
import { plainText, type BlockContent } from '../../src/wiki/content.js';
import { merge3 } from '../../src/wiki/merge.js';
import { mergeBlock } from '../../src/wiki/revisions.js';
import type { BlockState } from '../../src/wiki/store.js';

const w = (s: string) => s.split(' ');
const id = (x: string) => x;
const para = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const block = (text: string, position = 'V'): BlockState => ({
  document: 'd_1',
  position,
  content: para(text),
  deleted: false,
});

describe('merge3', () => {
  it('takes each side’s change where only that side changed', () => {
    const base = w('a b c d e');
    const ours = w('a B c d e'); // the revert wants b back as B
    const theirs = w('a b c d E'); // a later edit changed e
    expect(merge3(base, ours, theirs, id)).toEqual({ ok: true, merged: w('a B c d E') });
  });

  it('stops where both changed the same stretch differently', () => {
    const r = merge3(w('a b c'), w('a X c'), w('a Y c'), id);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.conflict).toEqual({ base: ['b'], ours: ['X'], theirs: ['Y'] });
  });

  it('agrees when both made the same change', () => {
    expect(merge3(w('a b c'), w('a X c'), w('a X c'), id)).toEqual({ ok: true, merged: w('a X c') });
  });
});

describe('mergeBlock (a revert over a later edit)', () => {
  const before = block('Mehrana was born in Al-Qudah in the spring.');
  const after = block('Mehrana was born in Damascus in the spring.'); // the reverted revision
  it('puts back the reverted words and keeps the later edit’s', () => {
    const current = block('Mehrana was born in Damascus in the late spring.');
    const m = mergeBlock(before, after, current);
    expect(m && plainText(m.content)).toBe('Mehrana was born in Al-Qudah in the late spring.');
  });

  it('refuses when the later edit changed the same words', () => {
    expect(mergeBlock(before, after, block('Mehrana was born in Baghdad in the spring.'))).toBeNull();
  });

  it('keeps marks and mentions as tokens of their own', () => {
    const b: BlockState = {
      ...block(''),
      content: {
        type: 'paragraph',
        content: [
          { type: 'mention', entity: 'e_1', words: 'Mehrana' },
          { type: 'text', text: ' rode ' },
          { type: 'text', text: 'north', marks: ['italic'] },
        ],
      },
    };
    const a: BlockState = {
      ...b,
      content: {
        type: 'paragraph',
        content: [
          { type: 'mention', entity: 'e_1', words: 'Mehrana' },
          { type: 'text', text: ' rode south' },
        ],
      },
    };
    const c: BlockState = {
      ...a,
      content: {
        type: 'paragraph',
        content: [
          { type: 'mention', entity: 'e_1', words: 'Mehrana' },
          { type: 'text', text: ' rode south.' },
        ],
      },
    };
    // The later edit added a full stop after "south", touching the word the revision changed: an overlap.
    expect(mergeBlock(b, a, c)).toBeNull();
    const c2: BlockState = {
      ...a,
      content: {
        type: 'paragraph',
        content: [
          { type: 'mention', entity: 'e_1', words: 'Mehrana' },
          { type: 'text', text: ' quickly rode south' },
        ],
      },
    };
    expect(mergeBlock(b, a, c2)?.content).toEqual({
      type: 'paragraph',
      content: [
        { type: 'mention', entity: 'e_1', words: 'Mehrana' },
        { type: 'text', text: ' quickly rode ' },
        { type: 'text', text: 'north', marks: ['italic'] },
      ],
    });
  });

  it('a block deleted since cannot be merged', () => {
    expect(mergeBlock(before, after, { ...after, deleted: true })).toBeNull();
  });
});
