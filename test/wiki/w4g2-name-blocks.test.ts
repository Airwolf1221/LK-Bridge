/**
 * W4g.2 (ADR 0138, FB-052): `names[].blocks` links each name only in the blocks listed for it. One name that means two
 * entities (Shenxia the place and Shenxia the polity) is linked to each in its own blocks, never to one in every block.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent } from '../../src/wiki/content.js';
import { checkedWiki, WIKI } from './helpers.js';

const OWNER = { author: 'owner' };
const AGENT = { author: 'mcp:claude-desktop/writer' };
const para = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });

describe('FB-052: a name’s blocks scope its link', () => {
  it('links Shenxia to the place in one block and to the polity in the other, and reverts', () => {
    const w = checkedWiki();
    const e = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$place', type: 'place', name: 'Shenxia' },
      { op: 'create_entity', ref: '$polity', type: 'polity', name: 'Shenxia', distinct: true },
      { op: 'create_entity', ref: '$h', type: 'place', name: 'Haiwan' },
      { op: 'create_document', ref: '$d', entity: '$h', name: 'Neighbours' },
    ]).refs;
    const made = w.edit(WIKI, AGENT, [
      { op: 'insert_block', ref: '$b1', document: e.$d, content: para('Shenxia lies on the coast.') },
      { op: 'insert_block', ref: '$b2', document: e.$d, content: para('Shenxia sent envoys north.') },
      { op: 'resolve_name', name: 'Shenxia', entity: e.$place, blocks: ['$b1'] },
      { op: 'resolve_name', name: 'Shenxia', entity: e.$polity, blocks: ['$b2'] },
    ]);
    const mentionIn = (uid: string) => {
      const c = w.store.blockState(w.store.block(uid)).content;
      return c.type === 'paragraph' ? c.content.find((i) => i.type === 'mention') : undefined;
    };
    expect(mentionIn(made.refs.$b1!)).toMatchObject({ entity: e.$place, words: 'Shenxia' });
    expect(mentionIn(made.refs.$b2!)).toMatchObject({ entity: e.$polity, words: 'Shenxia' });

    // A name given blocks is linked nowhere else: in a block not listed it is still to be resolved.
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'insert_block', ref: '$b3', document: e.$d, content: para('Shenxia traded silk.') },
        { op: 'insert_block', ref: '$b4', document: e.$d, content: para('Shenxia was taxed.') },
        { op: 'resolve_name', name: 'Shenxia', entity: e.$place, blocks: ['$b3'] },
      ]),
    ).toThrow(/resolve this name[^]*Shenxia/);

    w.revert(WIKI, made.revision, OWNER);
    expect(w.store.block(made.refs.$b1!).deleted).toBe(1);
    expect(w.store.block(made.refs.$b2!).deleted).toBe(1);
  });
});
