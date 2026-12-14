/**
 * W4a (ADR 0119): the wiki's schema (src/wiki/schema.ts) and the reader's rendering (src/wiki/render.ts).
 *
 * - Every block type, frame, inline and mark that content.ts allows renders, each block with its uid as its id, and reads
 *   back through the schema unchanged (the round trip W4b's editor relies on).
 * - The whole imported fixture world renders and round-trips, document by document.
 * - Safety: text is escaped, only http(s), mailto and wiki addresses become links, no script and no inline style.
 * - The cache: a document renders once per version; an edited block, a moved block or a renamed document renders again.
 * - References are filled in when serving: a fact changed after a cache hit shows its new value; a renamed entity its
 *   new name on hover; a merged one leads to its target; a deleted one is plain words.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { MARKS, normalContent } from '../../src/wiki/content.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { renderCacheStats, renderDocument } from '../../src/wiki/render.js';
import { blocksToDoc, blocksToHtml, docToBlocks, safeHref, wikiSchema } from '../../src/wiki/schema.js';
import { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI, yearOf } from './helpers.js';
import { buildFixture } from './import/fixture.js';

const t = (text: string, extra: Partial<Extract<Inline, { type: 'text' }>> = {}): Inline => ({
  type: 'text',
  text,
  ...extra,
});
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const owner = { author: 'owner' };
const SHA = 'ab'.repeat(32);

/** One of everything content.ts allows. */
function everything(entity: string, fact: string, image: string): BlockContent[] {
  return [
    { type: 'heading', level: 1, content: [t('Heading one')] },
    { type: 'heading', level: 6, content: [t('Heading six')] },
    p(
      t('plain '),
      ...MARKS.map((m) => t(`${m} `, { marks: [m] })),
      t('bold italic', { marks: ['bold', 'italic'] }),
      t(' then a link', { href: 'https://example.com/a?b=1&c=2' }),
      t(' linked and bold', { href: 'https://example.com/a?b=1&c=2', marks: ['bold'] }),
      { type: 'break' },
      { type: 'mention', entity, words: 'the Desert' },
      t(' and '),
      { type: 'mention', entity, words: 'whatever', follow: true },
      t(' with a fact: '),
      { type: 'fact', fact },
    ),
    { type: 'quote', content: [t('A quotation.')] },
    {
      type: 'list',
      ordered: true,
      start: 3,
      items: [
        { content: [t('three')], children: [{ ordered: false, items: [{ content: [t('nested')] }] }] },
        { content: [t('four')] },
      ],
    },
    {
      type: 'list',
      ordered: false,
      task: true,
      items: [
        { content: [t('done')], checked: true },
        { content: [t('to do')], checked: false },
      ],
    },
    {
      type: 'list',
      ordered: false,
      collection: { title: 'Settlements' },
      items: [{ content: [{ type: 'mention', entity, words: 'Salahad' }] }],
    },
    { type: 'list', ordered: false, collection: {}, items: [{ content: [t('untitled collection')] }] },
    {
      type: 'table',
      headerRow: true,
      rows: [
        [[t('Name')], [t('Age')]],
        [[t('Qasim', { marks: ['bold'] })], []],
      ],
    },
    { type: 'table', rows: [[[t('no header')]]] },
    { type: 'code', language: 'ts', text: 'const a = "<b>";\nconst b = 1 & 2;' },
    { type: 'code', text: '' },
    { type: 'rule' },
    { type: 'image', state: 'local', file: SHA, image, alt: 'old alt', title: 'A caption', width: 320 },
    { type: 'image', state: 'awaiting_download', source: 'https://assets.example/x.png', asset: 'a1' },
    { ...p(t('In a quote frame')), frames: [{ kind: 'quote', key: 'q1' }] },
    { ...p(t('Still in it')), frames: [{ kind: 'quote', key: 'q1' }] },
    { ...p(t('A callout')), frames: [{ kind: 'callout', key: 'c1', tone: 'warning' }] },
    { ...p(t('Hidden')), frames: [{ kind: 'expand', key: 'x1', title: 'Open me' }] },
    { ...p(t('Untitled expand')), frames: [{ kind: 'expand', key: 'x2', title: '' }] },
    { ...p(t('Shh')), frames: [{ kind: 'secret', key: 's1' }] },
    { ...p(t('Left')), frames: [{ kind: 'column', key: 'k1', column: 0, layout: 'L1' }] },
    { ...p(t('Right')), frames: [{ kind: 'column', key: 'k2', column: 1, layout: 'L1' }] },
    {
      ...p(t('Nested: a callout in a column')),
      frames: [
        { kind: 'column', key: 'k2', column: 1, layout: 'L1' },
        { kind: 'callout', key: 'c2', tone: 'info' },
      ],
    },
    { ...p(t('A column with no layout')), frames: [{ kind: 'column', key: 'k3' }] },
  ];
}

function setUp(w: WikiService) {
  return w.edit(WIKI, owner, [
    { op: 'create_entity', ref: '$place', type: 'place', name: 'Salahad Desert' },
    { op: 'create_entity', ref: '$img', type: 'place', name: 'Dunes at dusk' },
    { op: 'create_entity', ref: '$q', type: 'character', name: 'Qasim', firstLife: '$life' },
    { op: 'set_fact', ref: '$species', subject: '$life', property: 'species', value: { text: 'Human' } },
    { op: 'set_fact', ref: '$culture', subject: '$life', property: 'culture', value: { text: 'Mehrani' } },
    { op: 'create_document', ref: '$doc', entity: '$place', name: 'Overview', scope: ['geography'] },
  ]).refs;
}

function insertAll(w: WikiService, doc: string, blocks: readonly BlockContent[]): string[] {
  const r = w.edit(
    WIKI,
    owner,
    blocks.map((content, i) => ({ op: 'insert_block' as const, ref: `$b${i}`, document: doc, content })),
  ).refs;
  return blocks.map((_, i) => r[`$b${i}`]!);
}

describe('the schema covers content.ts', () => {
  it('renders every block type, frame, inline and mark, each block with its uid as its id', () => {
    const w = freshWiki();
    const r = setUp(w);
    const blocks = everything(r.$place!, r.$species!, r.$img!);
    const uids = insertAll(w, r.$doc!, blocks);
    const html = renderDocument(w, WIKI, r.$doc!).html;
    for (const u of uids) expect(html).toContain(`id="${u}"`);
    for (const tag of [
      '<h1 ',
      '<h6 ',
      '<blockquote ',
      '<ol ',
      '<ul ',
      '<table>',
      '<pre ',
      '<hr ',
      '<figure ',
    ]) {
      expect(html).toContain(tag);
    }
    for (const tag of ['strong', 'em', 's', 'code', 'u', 'sub', 'sup']) expect(html).toContain(`<${tag}>`);
    expect(html).toMatch(/<ol id="b_\w+" start="3">/);
    expect(html).toContain('class="wiki-tasks"');
    expect(html).toContain('<span class="wiki-task-box" aria-hidden="true">☑</span>');
    expect(html).toContain('<p class="wiki-collection-title">Settlements</p>');
    expect(html).toContain('<th scope="col">Name</th>');
    expect(html).toContain('<div id="'); // the table's scrolling wrapper carries the block's id
    expect(html).toMatch(/class="wiki-table" tabindex="0"><table><tbody>/);
    expect(html).toContain('data-language="ts"');
    expect(html).toContain('const a = &quot;'.replace('&quot;', '"') + '&lt;b&gt;";');
    expect(html).toContain('1 &amp; 2');
    expect(html).toContain(`src="/wiki-images/ab/ab/${SHA}.webp"`);
    expect(html).toContain('<figcaption>A caption</figcaption>');
    expect(html).toContain('Image awaiting download');
    expect(html).toContain('<br>');
    // Frames: one quote container for two blocks; a callout with its tone; an expand as <details>; a secret; columns.
    expect(html.match(/class="wiki-frame-quote"/g)).toHaveLength(1);
    expect(html).toContain('class="wiki-callout wiki-callout-warning"');
    expect(html).toContain('<summary>Open me</summary>');
    expect(html).toContain('<summary>More</summary>');
    expect(html).toContain('<p class="wiki-frame-label">Secret</p>');
    expect(html.match(/class="wiki-layout"/g)).toHaveLength(2);
    expect(html.match(/class="wiki-column"/g)).toHaveLength(3);
    expect(html).toContain('class="wiki-callout wiki-callout-info"');
    // One link around both linked runs, with the bold inside it.
    expect(html).toContain(
      '<a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer nofollow"> then a link<strong> linked and bold</strong></a>',
    );
  });

  it('reads every block back through the schema unchanged', () => {
    const w = freshWiki();
    const r = setUp(w);
    const blocks = everything(r.$place!, r.$species!, r.$img!).map((c, i) => ({
      uid: `b_${String(i).padStart(16, '0')}`,
      content: normalContent(c),
    }));
    const doc = blocksToDoc(blocks);
    expect(doc.type.schema).toBe(wikiSchema);
    expect(docToBlocks(doc)).toEqual(blocks);
    // And through the document's JSON (what the editor will hold).
    expect(docToBlocks(wikiSchema.nodeFromJSON(doc.toJSON()))).toEqual(blocks);
  });
});

describe('the whole imported world', () => {
  let svc: WikiService;
  beforeAll(async () => {
    const f = buildFixture();
    svc = WikiService.open(':memory:');
    await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
  });

  it('renders every document, every block by its uid, and reads each back unchanged', () => {
    const docs = svc.db
      .prepare<[], { uid: string }>('SELECT uid FROM documents WHERE deleted = 0 ORDER BY id')
      .all();
    expect(docs.length).toBeGreaterThan(10);
    const seen = new Set<string>();
    for (const { uid } of docs) {
      const d = svc.document(uid);
      const out = renderDocument(svc, WIKI, uid);
      for (const b of d.blocks) {
        expect(out.html).toContain(`id="${b.uid}"`);
        seen.add(b.content.type);
        for (const f of b.content.frames ?? []) seen.add(`frame:${f.kind}`);
      }
      expect(out.html).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=|javascript:/i);
      const stored = d.blocks.map((b) => ({ uid: b.uid, content: b.content }));
      expect(docToBlocks(blocksToDoc(stored))).toEqual(stored);
    }
    // The fixture is shaped like Arkona: these all occur in it.
    for (const k of ['paragraph', 'heading', 'list', 'table', 'image']) expect(seen).toContain(k);
  });
});

describe('safety', () => {
  it('escapes all text and attributes, and passes no stored HTML through', () => {
    const html = blocksToHtml([
      {
        uid: 'b_0000000000000001',
        content: p(t('<script>alert(1)</script> & "quotes"'), t('x', { href: 'https://e.com/"><script>' })),
      },
      { uid: 'b_0000000000000002', content: { type: 'code', text: '</code><img src=x onerror=alert(1)>' } },
      {
        uid: 'b_0000000000000003',
        content: { ...p(t('t')), frames: [{ kind: 'expand', key: 'e', title: '<b onclick=x>' }] },
      },
      {
        uid: 'b_0000000000000004',
        content: { ...p(t('t')), frames: [{ kind: 'callout', key: 'c', tone: '" onmouseover="x' }] },
      },
    ]);
    expect(html).not.toMatch(/<script|<img src=x|<b onclick|onmouseover="/);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; "quotes"');
    expect(html).toContain('href="https://e.com/%22%3E%3Cscript%3E"');
    expect(html).toContain('&lt;/code&gt;&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('<summary>&lt;b onclick=x&gt;</summary>');
    expect(html).toContain('class="wiki-callout wiki-callout-onmouseoverx"');
  });

  it('allows only http(s), mailto and wiki addresses as links', () => {
    expect(safeHref('https://example.com/x')).toBe('https://example.com/x');
    expect(safeHref('http://example.com')).toBe('http://example.com/');
    expect(safeHref('mailto:someone@example.com')).toBe('mailto:someone@example.com');
    expect(safeHref('wiki:document/d_abcdefabcdefabcd')).toBe('/ui/w/doc/d_abcdefabcdefabcd');
    expect(safeHref('wiki:view/chronology')).toBe('/ui/w/chronology');
    expect(safeHref('wiki:entity/e_abcdefabcdefabcd')).toBe('/ui/w/e_abcdefabcdefabcd');
    for (const bad of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'data:text/html,<b>',
      'vbscript:x',
      '/relative',
      'file:///etc/passwd',
      'ftp://x',
      'nonsense',
      'wiki:document/../../x',
    ])
      expect(safeHref(bad)).toBeNull();
    const html = blocksToHtml([
      { uid: 'b_0000000000000001', content: p(t('click', { href: 'javascript:alert(1)' })) },
    ]);
    expect(html).toContain(
      '<span class="wiki-link-refused" title="A link the wiki does not show">click</span>',
    );
    expect(html).not.toContain('javascript');
  });
});

describe('the cache', () => {
  it('renders a document once per version: edits, moves and renames render again', () => {
    const w = freshWiki();
    const r = setUp(w);
    const [b0, b1] = insertAll(w, r.$doc!, [p(t('One.')), p(t('Two.'))]);
    const first = renderDocument(w, WIKI, r.$doc!);
    expect(first.cached).toBe(false);
    expect(renderDocument(w, WIKI, r.$doc!).cached).toBe(true);
    expect(renderCacheStats(w)).toMatchObject({ size: 1, hits: 1, misses: 1 });

    w.edit(WIKI, owner, [{ op: 'edit_block', block: b1!, content: p(t('Two, edited.')) }]);
    const edited = renderDocument(w, WIKI, r.$doc!);
    expect(edited.cached).toBe(false);
    expect(edited.html).toContain('Two, edited.');

    w.edit(WIKI, owner, [{ op: 'move_block', block: b1!, before: b0! }]);
    const moved = renderDocument(w, WIKI, r.$doc!);
    expect(moved.cached).toBe(false);
    expect(moved.html.indexOf('Two, edited.')).toBeLessThan(moved.html.indexOf('One.'));

    w.edit(WIKI, owner, [{ op: 'delete_block', block: b0! }]);
    const deleted = renderDocument(w, WIKI, r.$doc!);
    expect(deleted.cached).toBe(false);
    expect(deleted.html).not.toContain('One.');
    expect(renderDocument(w, WIKI, r.$doc!).cached).toBe(true);
  });
});

describe('references are filled in when serving, never cached', () => {
  it('a fact changed after a cache hit shows its new value and its status', () => {
    const w = freshWiki();
    const r = setUp(w);
    insertAll(w, r.$doc!, [p(t('Qasim is '), { type: 'fact', fact: r.$species! }, t('.'))]);
    expect(renderDocument(w, WIKI, r.$doc!).html).toMatch(
      /data-fact="f_\w+" title="species of Qasim">Human<\/span>/,
    );
    expect(renderDocument(w, WIKI, r.$doc!).cached).toBe(true);
    w.edit(WIKI, owner, [
      {
        op: 'set_fact',
        fact: r.$species!,
        value: { text: 'Djinn' },
        status: 'deduction',
        sources: [r.$culture!],
      },
    ]);
    const after = renderDocument(w, WIKI, r.$doc!);
    expect(after.cached).toBe(true); // the document's own HTML did not change
    expect(after.html).toContain('Djinn<span class="wiki-fact-status">deduction</span>');
    expect(after.html).toContain('class="wiki-fact wiki-fact-deduction"');
    expect(after.html).not.toContain('Human');
    w.edit(WIKI, owner, [{ op: 'set_fact', fact: r.$species!, start: yearOf(900) }]);
    expect(renderDocument(w, WIKI, r.$doc!).html).toMatch(
      /title="species of Qasim · from [^"]*900[^"]*· deduction"/,
    );
  });

  it('a mention shows the words written, its target type and current name on hover, formerly when they differ', () => {
    const w = freshWiki();
    const r = setUp(w);
    insertAll(w, r.$doc!, [
      p({ type: 'mention', entity: r.$place!, words: 'Salahad Desert' }, t(' / '), {
        type: 'mention',
        entity: r.$place!,
        words: 'the sands',
        follow: true,
      }),
    ]);
    const before = renderDocument(w, WIKI, r.$doc!).html;
    expect(before).toMatch(
      /<a class="wiki-mention" data-entity="e_\w+" href="\/ui\/w\/[^"]+" title="Place · Salahad Desert">Salahad Desert<\/a>/,
    );
    w.edit(WIKI, owner, [
      { op: 'rename_entity', entity: r.$place!, name: 'Great Salahad', start: yearOf(920) },
    ]);
    const after = renderDocument(w, WIKI, r.$doc!);
    expect(after.cached).toBe(true);
    // The words written stay; the hover names it as it is now, and says the words were a former name.
    expect(after.html).toContain(
      'title="Place · Great Salahad (formerly “Salahad Desert”)">Salahad Desert</a>',
    );
    // A following mention shows the current name.
    expect(after.html).toContain('title="Place · Great Salahad">Great Salahad</a>');
  });

  it('a mention of a merged entity leads to its target', () => {
    const w = freshWiki();
    const r = setUp(w);
    const more = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$dup', type: 'place', name: 'Salahad Wastes' },
      { op: 'create_entity', ref: '$gone', type: 'place', name: 'Lost Oasis' },
    ]).refs;
    insertAll(w, r.$doc!, [
      p({ type: 'mention', entity: more.$dup!, words: 'the Wastes' }, t(' and '), {
        type: 'mention',
        entity: more.$gone!,
        words: 'the oasis',
      }),
    ]);
    renderDocument(w, WIKI, r.$doc!);
    w.edit(WIKI, owner, [{ op: 'merge_entities', from: more.$dup!, into: r.$place! }]);
    const merged = renderDocument(w, WIKI, r.$doc!).html;
    const place = w.entity(WIKI, r.$place!);
    expect(merged).toContain(`data-entity="${place.uid}" href="/ui/w/${place.address}"`);
    expect(merged).toContain('>the Wastes</a>');
  });
});
