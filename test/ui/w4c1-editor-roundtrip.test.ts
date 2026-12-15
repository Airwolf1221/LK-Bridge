// @vitest-environment jsdom
/**
 * W4c.1 (ADR 0122): the editor's round trips, over every document of the imported fixture worlds and over generated
 * edge cases (the W3a generators: every kind of block, nested containers, ragged tables, task lists, code with fences,
 * images in both states, marks around mentions, text full of the characters HTML and Markdown read).
 *
 * - Stored blocks → editor document → stored blocks: the same blocks, uids and all.
 * - The editor's own copy and paste (everything selected, copied, pasted into an empty editor) loses nothing: frames,
 *   layouts, images (moved), mentions with their words and switch, fact references, marks, whitespace.
 * - Stored blocks → annotated Markdown → stored blocks is W3a's test (test/wiki/markdown-roundtrip.test.ts, and the
 *   whole-world report in test/wiki/roundtrip-world.test.ts); here it runs on the same worlds once more, after the
 *   editor's round trip, so the three forms are checked against one another.
 */
import type { Editor } from '@tiptap/core';
import type { ResolvedPos, Slice } from '@tiptap/pm/model';
import * as pmView from '@tiptap/pm/view';

/** ProseMirror's own reading of a paste (exported, though not in its types): what the editor does with a clipboard. */
const __parseFromClipboard = (
  pmView as unknown as {
    __parseFromClipboard: (
      view: pmView.EditorView,
      text: string,
      html: string | null,
      plainText: boolean,
      $context: ResolvedPos,
    ) => Slice;
  }
).__parseFromClipboard;
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { normalContent, type BlockContent } from '../../src/wiki/content.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { roundtripReport } from '../../src/wiki/roundtrip.js';
import { blocksToDoc, docToBlocks } from '../../src/wiki/schema.js';
import { WikiService } from '../../src/wiki/service.js';
import { canonical } from '../../src/wiki/store.js';
import { createWikiEditor, type EditorHooks } from '../../ui/src/editor/behaviour.js';
import { buildFixture } from '../wiki/import/fixture.js';
import { buildRealShaped } from '../wiki/import/realshape.js';
import { buildW2a2 } from '../wiki/import/w2a2world.js';
import { block } from '../wiki/roundtrip-gen.js';

type Stored = { uid: string; content: BlockContent };

const editors: Editor[] = [];
afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
});

function editorFor(blocks: readonly Stored[]): Editor {
  const images = new Set(blocks.filter((b) => b.content.type === 'image').map((b) => b.uid));
  const hooks: EditorHooks = {
    save: () => undefined,
    notice: (t) => {
      throw new Error(`unexpected notice: ${t}`);
    },
    images: () => images,
    entity: () => undefined,
    fact: () => undefined,
  };
  const e = createWikiEditor({
    element: document.createElement('div'),
    content: blocks.length
      ? (blocksToDoc(blocks).toJSON() as Record<string, unknown>)
      : { type: 'doc', content: [{ type: 'paragraph' }] },
    hooks,
  });
  editors.push(e);
  return e;
}

const flat = (bs: readonly { uid: string | null; content: BlockContent }[]) =>
  bs.map((b) => ({ uid: b.uid, content: canonical(normalContent(b.content)) }));

/**
 * `exact`: the stored blocks themselves (the imported worlds are in the normal form). Otherwise the schema's own form
 * of them (W4a: the schema reads a list's `task: false` as no task, and the like), which the reader shows.
 */
function checkDocument(blocks: readonly Stored[], exact = true) {
  if (!blocks.length) return;
  const e = editorFor(blocks);
  const want = exact ? flat(blocks) : flat(docToBlocks(blocksToDoc(blocks)));
  expect(flat(docToBlocks(e.state.doc))).toEqual(want);
  // The editor's own HTML, copied and pasted: the moved images are allowed because the target is told of them.
  const view = e.view;
  const slice = view.state.doc.slice(0, view.state.doc.content.size);
  const { dom, text } = view.serializeForClipboard(slice);
  const images = new Set(blocks.filter((b) => b.content.type === 'image').map((b) => b.uid));
  const to = createWikiEditor({
    element: document.createElement('div'),
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    hooks: {
      save: () => undefined,
      notice: (t) => {
        throw new Error(`unexpected notice: ${t}`);
      },
      images: () => images,
      entity: () => undefined,
      fact: () => undefined,
    },
  });
  editors.push(to);
  const pasted = __parseFromClipboard(to.view, text, dom.innerHTML, false, to.state.doc.resolve(1));
  expect(pasted).not.toBeNull();
  to.view.dispatch(to.state.tr.replace(0, to.state.doc.content.size, pasted));
  expect(flat(docToBlocks(to.state.doc))).toEqual(want);
}

describe('the editor’s round trip on the imported fixture worlds', () => {
  it.each([
    ['the W2a fixture', () => buildFixture()],
    ['the real-shaped world', () => buildRealShaped()],
    ['the W2a.2 world (containers, layouts, tables, collections)', () => buildW2a2()],
  ])('every document of %s comes back the same, and through copy and paste', async (_name, build) => {
    const f = build();
    const svc = WikiService.open(':memory:');
    await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
    const docs = svc.db
      .prepare<[], { uid: string }>('SELECT uid FROM documents WHERE deleted = 0 ORDER BY id')
      .all();
    let blocks = 0;
    for (const d of docs) {
      const stored = svc.document(d.uid).blocks as Stored[];
      blocks += stored.length;
      checkDocument(stored);
      while (editors.length) editors.pop()!.destroy();
    }
    expect(blocks).toBeGreaterThan(10);
    // And the Markdown round trip on the same world.
    expect(roundtripReport(svc).failures).toEqual([]);
    svc.close();
  });
});

describe('the editor’s round trip on generated edge cases', () => {
  it('keeps empty paragraphs through copy and paste: alone, among others, and last', () => {
    // Found by the property below (seed -1020078756): the paste cleaner dropped the editor's own empty paragraphs
    // along with Word's spacing ones.
    const empty = { type: 'paragraph', content: [] } as unknown as BlockContent;
    const text = { type: 'paragraph', content: [{ type: 'text', text: 'x' }] } as unknown as BlockContent;
    for (const contents of [[empty], [empty, empty], [text, empty], [empty, text, empty]]) {
      checkDocument(
        contents.map((content, i) => ({ uid: `b_00000000000000${10 + i}`, content })),
        false,
      );
      while (editors.length) editors.pop()!.destroy();
    }
  });

  it('stored → editor → stored, and through the editor’s copy and paste', () => {
    let n = 0;
    fc.assert(
      fc.property(fc.array(block, { minLength: 1, maxLength: 5 }), (contents) => {
        const blocks = contents.map((content) => ({
          uid: `b_${[...(n++).toString(32).padStart(16, '0')].map((c) => '0123456789abcdefghjkmnpqrstvwxyz'[parseInt(c, 32)]).join('')}`,
          content,
        }));
        checkDocument(blocks, false);
        while (editors.length) editors.pop()!.destroy();
      }),
      { numRuns: 150 },
    );
  });
});
