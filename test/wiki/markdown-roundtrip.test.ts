/**
 * W3a (ADR 0113; design 5B): the annotated Markdown round trip is lossless both ways. Stored form → Markdown → stored
 * form gives the same blocks (in their normal form), and the writer's Markdown read and written again is the same
 * Markdown.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { anchoredContent, quoteDepth, segmentLeaves, segments } from '../../src/wiki/annotated.js';
import {
  mapReferences,
  mapTimeline,
  normalContent,
  type BlockContent,
  type Frame,
} from '../../src/wiki/content.js';
import { blockMarkdown, blocksToMarkdown } from '../../src/wiki/markdown.js';
import { canonical } from '../../src/wiki/store.js';
import { block, CTX, ENTITIES } from './roundtrip-gen.js';

const UID = 'b_0000000000000001';

/** Reads one written block back the way an edit does (targets by name or uid). */
function readBack(md: string): BlockContent {
  const seg = segments(md).find((s) => s.anchor)!;
  const attrs = seg.anchor!.attrs;
  const frames =
    attrs?.frames ?? (attrs?.shape ? (JSON.parse(attrs.shape) as { frames?: Frame[] }).frames : undefined);
  const leaves = segmentLeaves(seg);
  const c = anchoredContent(attrs?.empty ? null : (leaves[0] ?? null), attrs, quoteDepth(frames));
  const byName = (t: string) => {
    if (t in ENTITIES) return t;
    const m = Object.entries(ENTITIES).filter(([, n]) => n === t);
    if (m.length !== 1) throw new Error(`ambiguous target ${t}`);
    return m[0]![0];
  };
  // W5b.2: a timeline block's lanes name entities as mentions do, and its range is dates in words.
  return mapTimeline(
    mapReferences(c, byName, (f) => f),
    byName,
    (t) => CTX.readDate!(t),
  );
}

describe('the annotated Markdown round trip', () => {
  it('stored → Markdown → stored gives the same block, for generated edge cases', () => {
    fc.assert(
      fc.property(block, (c) => {
        const r = blockMarkdown({ uid: UID, content: c }, CTX);
        expect(r.exact, r.markdown).toBe(true);
        expect(canonical(normalContent(readBack(r.markdown)))).toBe(canonical(normalContent(c)));
      }),
      { numRuns: 3000, seed: 1311 },
    );
  });

  it('Markdown → stored → Markdown gives the same Markdown', () => {
    fc.assert(
      fc.property(block, (c) => {
        const md = blockMarkdown({ uid: UID, content: c }, CTX).markdown;
        const again = blockMarkdown({ uid: UID, content: readBack(md) }, CTX).markdown;
        expect(again).toBe(md);
      }),
      { numRuns: 1500, seed: 77 },
    );
  });

  it('writes ordinary content as plain Markdown, without notes', () => {
    const md = blocksToMarkdown(
      [
        {
          uid: UID,
          content: {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Born: ', marks: ['bold'] },
              { type: 'text', text: 'in Al-Qudah, with ' },
              { type: 'mention', entity: 'e_0000000000000005', words: 'Kulu' },
              { type: 'text', text: ' and ' },
              { type: 'mention', entity: 'e_0000000000000002', words: 'the empire' },
              { type: 'text', text: '.' },
            ],
          },
        },
      ],
      CTX,
    );
    expect(md).toBe(
      `<!-- ${UID} -->\n**Born:&#32;**in Al-Qudah, with [[Kulu Menkhet|Kulu]] and [[e_0000000000000002|the empire]].`,
    );
  });
});
