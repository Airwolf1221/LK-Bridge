// @vitest-environment jsdom
/**
 * W4c.1 (ADR 0122; design 5E): pasting cleans to the schema. Hand-made clipboard HTML in the shape of LegendKeeper,
 * Google Docs, Word and an ordinary web page (test/fixtures/clipboard; never live) keeps text, structure, emphasis and
 * links with the allowed schemes; drops everything else (no style or class survives, nor scripts, images or embeds);
 * unknown elements become their text. A pasted or dropped image is refused, with a line saying so.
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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BlockContent } from '../../src/wiki/content.js';
import { blocksToMarkdown } from '../../src/wiki/markdown.js';
import { docToBlocks } from '../../src/wiki/schema.js';
import { createWikiEditor } from '../../ui/src/editor/behaviour.js';
import { cleanPastedHtml, IMAGE_ONLY_REFUSED, IMAGE_REFUSED } from '../../ui/src/editor/paste.js';
import { CTX } from '../wiki/roundtrip-gen.js';

const FIXTURES = join(import.meta.dirname, '../fixtures/clipboard');
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

const editors: Editor[] = [];
afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
});

function editor(notices: string[]): Editor {
  const e = createWikiEditor({
    element: document.createElement('div'),
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    hooks: {
      save: () => undefined,
      notice: (t) => notices.push(t),
      images: () => new Set(),
      entity: () => undefined,
      fact: () => undefined,
    },
  });
  editors.push(e);
  return e;
}

/** Pastes HTML into an empty editor; the blocks as annotated Markdown (one line per block's first line). */
function paste(html: string): { markdown: string; blocks: BlockContent[]; notices: string[] } {
  const notices: string[] = [];
  const e = editor(notices);
  const slice = __parseFromClipboard(e.view, '', html, false, e.state.doc.resolve(1));
  e.view.dispatch(e.state.tr.replace(0, e.state.doc.content.size, slice));
  const blocks = docToBlocks(e.state.doc).map((b) => b.content);
  const markdown = blocks
    .map((b) => blocksToMarkdown([{ uid: 'b_0000000000000001', content: b }], CTX))
    .map((m) => m.replace(/^<!--.*-->\n/gm, '').replace(/&#32;/g, ' '))
    .join('\n');
  return { markdown, blocks, notices };
}

/** Every element the cleaner leaves is one the schema reads, with no attribute but a link's address and list start. */
function onlySchemaElements(html: string) {
  const t = document.createElement('template');
  t.innerHTML = cleanPastedHtml(html, document);
  const allowed = new Set(
    'P H1 H2 H3 H4 H5 H6 BLOCKQUOTE UL OL LI TABLE THEAD TBODY TFOOT TR TD TH PRE CODE HR BR A STRONG EM S U SUB SUP'.split(
      ' ',
    ),
  );
  for (const el of Array.from(t.content.querySelectorAll('*'))) {
    expect(allowed.has(el.tagName), el.tagName).toBe(true);
    for (const a of Array.from(el.attributes))
      expect(
        (el.tagName === 'A' && a.name === 'href') || (el.tagName === 'OL' && a.name === 'start'),
        `${el.tagName} ${a.name}`,
      ).toBe(true);
  }
}

describe('pasting from elsewhere', () => {
  it('from LegendKeeper: structure, emphasis and safe links kept; its mention as words; the image refused', () => {
    const html = fixture('legendkeeper.html');
    onlySchemaElements(html);
    const r = paste(html);
    expect(r.markdown).toBe(
      [
        '## The Salt Road',
        'Caravans leave @Qasr Amin at dawn, **never** at dusk, and *rarely* in winter.',
        'Bandits watch the [eastern passes](https://example.org/map).',
        '- Water at <u>every</u> well\n- Tolls at the bridge\n   - Two silver each',
        '| Stage | Days |\n| --- | --- |\n| Coast<br>to hills | 4 |',
        // A javascript: link keeps its words, without the link.
        'Ask at the gate.',
      ].join('\n'),
    );
    expect(r.notices).toEqual([IMAGE_REFUSED]);
  });

  it('from Google Docs: emphasis given only by style becomes marks; its bold wrapper is not bold', () => {
    const html = fixture('google-docs.html');
    onlySchemaElements(html);
    const r = paste(html);
    expect(r.markdown).toBe(
      [
        '# Notes on the Harvest',
        '**Barley** came in early; the *millet* did not. See [<u>the ledger</u>](https://example.org/ledger) and x<sup>2</sup>.',
        '1. ~~Thresh~~\n2. Store',
      ].join('\n'),
    );
    expect(r.notices).toEqual([]);
  });

  it('from Word: list paragraphs become a list, its markers and markup go, its picture is refused', () => {
    const html = fixture('word.html');
    onlySchemaElements(html);
    const r = paste(html);
    expect(r.markdown).toBe(
      [
        '**Orders of the Watch**',
        'The watch is set at *sundown* and relieved at <u>midnight</u>.',
        '- Keep the lamps lit\n- Bar the ~~north~~ gate',
      ].join('\n'),
    );
    expect(r.notices).toEqual([IMAGE_REFUSED]);
  });

  it('from a web page: scripts, styles, embeds and images go; unknown elements become their words; code keeps its spaces', () => {
    const html = fixture('web.html');
    onlySchemaElements(html);
    const r = paste(html);
    expect(r.markdown).toBe(
      [
        '### A Traveller’s Note'.replace('’', "'"),
        'The inn at the X serves **good** bread.',
        '> First line of the saying.',
        '> Second line of it.',
        '```\n  keep   these   spaces\nand this line\n```',
        // mailto kept; data: and a relative address keep their words only.
        'Write to [the keeper](mailto:keeper@example.org) or nowhere or here.',
        'Widget words',
        'The inn by night',
        '---',
        '| Dish | Price |\n| --- | --- |\n| Bread<br>white | 1 <sub>copper</sub> |',
      ].join('\n'),
    );
    expect(JSON.stringify(r.blocks)).not.toMatch(/alert|window\.bad|onclick|inn\.jpg|embed/);
    expect(r.notices).toEqual([IMAGE_REFUSED]);
  });

  it('the reader’s own mentions and fact references come back as themselves', () => {
    const r = paste(
      '<p>Ruled by <a class="wiki-mention" data-entity="e_0000000000000002" href="/ui/w/e_0000000000000002">Shenxia</a> since <span class="wiki-fact" data-fact="f_0000000000000001">5A 931<span class="wiki-fact-status">deduced</span></span>; see <a href="/ui/w/doc/d_0000000000000009">the map</a>.</p>',
    );
    expect(r.blocks[0]).toEqual({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Ruled by ' },
        { type: 'mention', entity: 'e_0000000000000002', words: 'Shenxia' },
        { type: 'text', text: ' since ' },
        { type: 'fact', fact: 'f_0000000000000001' },
        { type: 'text', text: '; see ' },
        { type: 'text', text: 'the map', href: 'wiki:document/d_0000000000000009' },
        { type: 'text', text: '.' },
      ],
    });
  });

  it('a forged marker can make nothing the schema lacks', () => {
    const r = paste(
      '<p data-wiki-node="paragraph" data-wiki-attrs="{&quot;uid&quot;:&quot;b_0000000000000001&quot;,&quot;evil&quot;:1}" data-wiki-hole="">x<span data-wiki-node="mention" data-wiki-attrs="{&quot;entity&quot;:&quot;javascript:alert(1)&quot;,&quot;words&quot;:&quot;y&quot;}">y</span></p><iframe data-wiki-node="iframe"></iframe>',
    );
    expect(r.blocks).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'xy' }] }]);
  });
});

describe('images', () => {
  it('a pasted image file alone is refused, with a line saying so', () => {
    const notices: string[] = [];
    const e = editor(notices);
    const event = {
      clipboardData: { files: [{ type: 'image/png' }], getData: () => '' },
      preventDefault: () => undefined,
    } as unknown as ClipboardEvent;
    const handled = e.view.someProp('handlePaste', (f) => f(e.view, event, e.state.doc.slice(0, 0)));
    expect(handled).toBe(true);
    expect(notices).toEqual([IMAGE_ONLY_REFUSED]);
  });

  it('a dropped file is refused, with a line saying so', () => {
    const notices: string[] = [];
    const e = editor(notices);
    const event = { dataTransfer: { files: [{ type: 'image/jpeg' }] } } as unknown as DragEvent;
    const handled = e.view.someProp('handleDrop', (f) => f(e.view, event, e.state.doc.slice(0, 0), false));
    expect(handled).toBe(true);
    expect(notices).toEqual([IMAGE_ONLY_REFUSED]);
  });
});
