/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * W2a (ADR 0105; design 5B): the wiki's read-only MCP tools, on the imported fixture world. The tools get a tool
 * context with no LegendKeeper client at all: they read the wiki's database and nothing else.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { WIKI_READ_MAX_CHARS, wikiTools } from '../../src/mcp/tools/wiki.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture, PROJECT } from './import/fixture.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;

let svc: WikiService;
let tools: Map<string, McpToolProvider>;

beforeAll(async () => {
  const f = buildFixture();
  svc = WikiService.open(':memory:');
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona' });
  tools = new Map(wikiTools(deps, () => svc).map((t) => [t.name, t]));
});

async function call(name: string, args: Record<string, unknown>): Promise<{ body: any; isError: boolean }> {
  const t = tools.get(name)!;
  const input = t.inputSchema.parse(args);
  const r = await t.handler(input, {} as never);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true };
}

describe('the wiki tools', () => {
  it('are nine, read-only but wiki_image (W5a.3 imports art), each with a short description (W3a; W3b: wiki_findings)', () => {
    expect([...tools.keys()]).toEqual([
      'wiki_entity',
      'wiki_read',
      'wiki_search',
      'wiki_as_of',
      'wiki_impact',
      'wiki_why',
      'wiki_open_questions',
      'wiki_findings',
      // W4b.2 (ADR 0121, amendment 1)
      'wiki_image',
    ]);
    for (const t of tools.values()) {
      // W5a.3 (ADR 0139): wiki_image also imports art, so it is a write tool whose looking stays read-scoped.
      const write = t.name === 'wiki_image';
      expect(t.access, t.name).toBe(write ? 'write' : 'read');
      expect(t.annotations?.readOnlyHint, t.name).toBe(!write);
      expect(t.description.length, t.name).toBeLessThan(900);
    }
  });

  it('answer "not open" when the wiki is not open, and "not imported" for a project without a wiki', async () => {
    const closed = wikiTools(deps, () => null)[0]!;
    const r = await closed.handler(closed.inputSchema.parse({ entity: 'x' }), {} as never);
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toContain('WIKI_UNAVAILABLE');
    const empty = WikiService.open(':memory:');
    const none = wikiTools(deps, () => empty)[0]!;
    const r2 = await none.handler(none.inputSchema.parse({ entity: 'x' }), {} as never);
    expect((r2.content[0] as { text: string }).text).toContain('WIKI_NOT_IMPORTED');
  });

  it('wiki_entity: by name, with documents, facts as of the present, relationships and typed links', async () => {
    const { body } = await call('wiki_entity', { entity: 'Mehrana al-Khalid' });
    expect(body.project).toBe('arkona');
    expect(body.type).toBe('character');
    // W4a.1: the document from the [INDEX] page comes last, marked routing, so no agent takes it for an owner.
    expect(body.documents.map((d: any) => d.name)).toEqual(['Character Core', 'Biography', 'Index']);
    expect(body.documents.at(-1)).toMatchObject({
      routing: true,
      note: expect.stringContaining('not a factual owner'),
    });
    expect(body.documents[0].routing).toBe(false);
    expect(body.asOf).toBe('5A 931');
    expect(body.lives[0].facts.map((f: any) => f.property)).toEqual(
      expect.arrayContaining(['species', 'born']),
    );
    expect(body.relationships).toEqual([
      expect.objectContaining({ name: 'Mehrana al-Khalid & Tarek Voss', participation: 'true' }),
    ]);
    expect(body.links.outgoing.map((l: any) => [l.rel, l.name])).toEqual([
      ['depends_on', 'Tarek Voss'],
      ['related', 'Battle of Red Ford'],
    ]);
  });

  it('wiki_entity: found by a former name, labelled', async () => {
    const { body } = await call('wiki_entity', { entity: 'Ashari Realm' });
    expect(body.name).toBe('Kingdom of Ashar');
    expect(body.foundBy).toBe('formerly Ashari Realm');
    expect(body.names).toContainEqual({
      name: 'Ashari Realm',
      formerly: true,
      start: 'unknown',
      end: 'unknown (by 5A 931)',
    });
  });

  it('wiki_as_of: an undated fact is true at the present and only "possibly" before it, with the reason', async () => {
    const now = await call('wiki_as_of', { entity: 'Kingdom of Ashar' });
    expect(now.body.date).toBe('5A 931');
    const name = (b: any) =>
      b.facts.find((f: any) => f.property === 'name' && f.value === 'Kingdom of Ashar');
    expect(name(now.body)).toMatchObject({
      truth: 'true',
      start: 'unknown (by 5A 931)',
      note: 'imported without dates',
    });
    const before = await call('wiki_as_of', { entity: 'Kingdom of Ashar', date: '5A 900' });
    expect(before.body.date).toBe('5A 900');
    expect(name(before.body).truth).toBe('possibly');
    expect(name(before.body).reason).toContain('imported without dates');
  });

  it('wiki_as_of: refuses a date the calendar cannot read', async () => {
    const r = await call('wiki_as_of', { entity: 'Kingdom of Ashar', date: 'next Tuesday' });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('INVALID_DATE');
  });

  it('wiki_read: annotated Markdown with anchors, mentions with the words written, paged within the limit', async () => {
    const whole = await call('wiki_read', {
      document: 'Mehrana al-Khalid',
      documentName: 'Character Core',
      maxChars: WIKI_READ_MAX_CHARS,
    });
    const md: string = whole.body.markdown;
    expect(md).toMatch(/^<!-- b_[0-9a-z]{16} -->\n## Overview/);
    expect(md).toContain('[[Mehrana al-Khalid|biography]]');
    expect(md).toContain('[[Kingdom of Ashar|the kingdom]]');
    expect(md).toContain('[Archive of Tides](https://example.org/tides)');
    expect(md).toContain('image awaiting download');
    expect(md).toContain('> [!WARNING]');
    expect(whole.body.nextBlock).toBeUndefined();
    expect(whole.body.blocks).toBe(whole.body.totalBlocks);
    // Paged: small pages, each within the limit, together the same blocks.
    let from: string | undefined;
    const anchors: string[] = [];
    let pages = 0;
    do {
      const p = await call('wiki_read', {
        document: 'Mehrana al-Khalid',
        documentName: 'Character Core',
        maxChars: 500,
        ...(from ? { from } : {}),
      });
      expect(p.body.markdown.length).toBeLessThanOrEqual(500);
      anchors.push(...(p.body.markdown.match(/<!-- (b_[0-9a-z]{16})/g) ?? []));
      from = p.body.nextBlock;
      pages++;
    } while (from && pages < 50);
    expect(pages).toBeGreaterThan(1);
    expect(anchors).toEqual(md.match(/<!-- (b_[0-9a-z]{16})/g));
  });

  it('wiki_read: a governance document by name, and a heading’s section by its block', async () => {
    const gov = await call('wiki_read', { document: 'Source Formatting' });
    expect(gov.body.kind).toBe('governance');
    expect(gov.body.markdown).toContain('# Page Names and Templates');
    expect(gov.body.markdown).toContain('`Subject - Role`');
    const heading = svc.document(gov.body.document).blocks[0]!.uid;
    const section = await call('wiki_read', { block: heading, section: true });
    expect(section.body.blocks).toBe(2);
    const one = await call('wiki_read', { block: heading });
    expect(one.body.blocks).toBe(1);
    expect(one.body.nextBlock).toBeDefined();
  });

  it('wiki_search: passages and facts, former names marked', async () => {
    const r = await call('wiki_search', { text: 'duellist' });
    expect(r.body.passages).toEqual([
      expect.objectContaining({ entityName: 'Tarek Voss', documentName: 'Character Core' }),
    ]);
    const former = await call('wiki_search', { text: 'Ashari' });
    expect(former.body.facts).toContainEqual(
      expect.objectContaining({ entityName: 'Kingdom of Ashar', value: 'Ashari Realm', formerly: true }),
    );
  });

  it('wiki_impact: what depends on an entity (the mentions of it)', async () => {
    const r = await call('wiki_impact', { item: 'Tarek Voss' });
    expect(r.body.entries.map((e: any) => e.rel)).toContain('mention');
  });

  it('wiki_why: a fact’s history, by the importer', async () => {
    const e = await call('wiki_entity', { entity: 'Tarek Voss' });
    const species = e.body.lives[0].facts.find((f: any) => f.property === 'species');
    const r = await call('wiki_why', { fact: species.fact });
    expect(r.body.fact.value).toBe('Elf');
    expect(r.body.history.map((h: any) => h.author)).toEqual(['importer']);
  });

  it('wiki_open_questions: paged (none after a clean import)', async () => {
    const r = await call('wiki_open_questions', {});
    expect(r.body).toMatchObject({ total: 0, offset: 0, questions: [] });
  });

  it('wiki_findings: none open after a clean import; an unknown entity is NOT_FOUND (W3b)', async () => {
    const r = await call('wiki_findings', {});
    expect(r.body).toMatchObject({ total: 0, offset: 0, findings: [], note: 'No findings match.' });
    const k = await call('wiki_findings', { kind: 'identity_copy', state: 'all' });
    expect(k.body.total).toBe(0);
    const bad = await call('wiki_findings', { entity: 'Nobody Of Note' });
    expect(bad.isError).toBe(true);
  });

  it('wiki_search marks stubs and leaves them out on request (W3b)', async () => {
    const all = await call('wiki_search', { text: 'Tarek' });
    expect(all.body.facts.length).toBeGreaterThan(0);
    const without = await call('wiki_search', { text: 'Tarek', stubs: false });
    // The import's entities have prose, so none of them is a stub.
    expect(without.body.facts.length).toBe(all.body.facts.length);
    expect(all.body.facts.every((f: any) => f.stub === undefined)).toBe(true);
  });
});

describe('wiki_read on a block larger than a page (W2a.1)', () => {
  // The real data has single blocks of up to 203,688 characters (a table): never served whole.
  const ROWS = 2_000;
  let big: Map<string, McpToolProvider>;
  beforeAll(async () => {
    const cell = (id: string, text: string) => ({
      id,
      kind: 'tableCell',
      ...(id.startsWith('h') ? { header: true } : {}),
      children: [{ id: `${id}p`, kind: 'paragraph', content: [{ text }] }],
    });
    const rows = [
      { id: 'hr', kind: 'tableRow', children: [cell('h1', 'Event'), cell('h2', 'Date')] },
      ...Array.from({ length: ROWS }, (_, i) => ({
        id: `r${i}`,
        kind: 'tableRow',
        children: [
          cell(`r${i}a`, `Row ${i + 1}: ${'a long description of what happened '.repeat(2)}`),
          cell(`r${i}b`, `5A ${i}`),
        ],
      })),
    ];
    const f = buildFixture({
      specs: [
        { id: 'root', parentId: null, name: 'AI REPOSITORY' },
        {
          id: 'big',
          parentId: 'root',
          name: '[BSRC] Big Ledger',
          docs: [
            {
              id: 'd-big',
              name: 'Main',
              blocks: [
                { id: 'before', kind: 'paragraph', content: [{ text: 'Before the table.' }] },
                { id: 'tbl', kind: 'table', children: rows },
                { id: 'long', kind: 'paragraph', content: [{ text: 'word '.repeat(5_000) }] },
                { id: 'after', kind: 'paragraph', content: [{ text: 'After it all.' }] },
              ],
            },
          ],
        },
      ],
    });
    const s = WikiService.open(':memory:');
    await runImport(s, new BridgeReader(f.db), f.world, { wiki: 'arkona' });
    big = new Map(wikiTools(deps, () => s).map((t) => [t.name, t]));
  });
  const read = async (args: Record<string, unknown>) => {
    const t = big.get('wiki_read')!;
    const r = await t.handler(t.inputSchema.parse(args), {} as never);
    return JSON.parse((r.content[0] as { text: string }).text.split('\n')[0]!);
  };

  it('serves a large table by ranges of rows under its head, and a long block by ranges of characters', async () => {
    let args: Record<string, unknown> = { document: 'Big Ledger' };
    const seen: number[] = [];
    let tableParts = 0;
    let charParts = 0;
    let last = '';
    for (let i = 0; i < 200; i++) {
      const p = await read(args);
      expect(p.markdown.length).toBeLessThanOrEqual(12_000);
      if (p.rows) {
        tableParts++;
        expect(p.markdown).toMatch(
          /<!-- b_[0-9a-z]{16} rows \d+–\d+ of 2000 -->\n\| Event \| Date \|\n\| --- \| --- \|\n/,
        );
        for (const m of p.markdown.matchAll(/\| Row (\d+):/g)) seen.push(Number(m[1]));
        expect(p.rows.total).toBe(ROWS);
      }
      if (p.nextChar !== undefined || /continued from character/.test(p.markdown)) charParts++;
      last = p.markdown;
      if (!p.nextBlock) break;
      args = {
        document: 'Big Ledger',
        from: p.nextBlock,
        ...(p.nextRow !== undefined ? { fromRow: p.nextRow } : {}),
        ...(p.nextChar !== undefined ? { fromChar: p.nextChar } : {}),
      };
    }
    // Every row once, in order, across several pages; the long paragraph in parts; then the last block.
    expect(seen).toEqual(Array.from({ length: ROWS }, (_, i) => i + 1));
    expect(tableParts).toBeGreaterThan(10);
    expect(charParts).toBeGreaterThan(1);
    expect(last).toContain('After it all.');
  });

  it('fromRow without from is refused', async () => {
    const t = big.get('wiki_read')!;
    const r = await t.handler(t.inputSchema.parse({ document: 'Big Ledger', fromRow: 3 }), {} as never);
    expect(r.isError).toBe(true);
  });
});

describe('W2b (ADR 0108) in the tools', () => {
  it('wiki_read: the generated chronology by its link, paged by nextFrom', async () => {
    const r = await call('wiki_read', { document: 'wiki:view/chronology' });
    expect(r.isError).toBe(false);
    expect(r.body.view).toBe('chronology');
    expect(r.body.markdown).toMatch(/^# Chronology \(generated from the wiki's dated events; 1–\d+ of \d+\)/);
    expect(r.body.markdown).toContain('[[Coronation of Ashar]]');
    const bad = await call('wiki_read', { document: 'wiki:view/chronology', from: 'b_x' });
    expect(bad.isError).toBe(true);
  });

  it('wiki_impact: an entity’s answer says what it covered, and lists unlinked text apart', async () => {
    const r = await call('wiki_impact', { item: 'Mehrana al-Khalid' });
    expect(r.isError).toBe(false);
    expect(r.body.covered.statement).toMatch(
      /^Searched mentions, typed links, facts with it as their value, event participation pointing at Mehrana al-Khalid/,
    );
    expect(r.body.unlinkedText.label).toBe('unlinked text');
    expect(Array.isArray(r.body.links)).toBe(true);
    expect(Array.isArray(r.body.events)).toBe(true);
  });

  it('wiki_as_of: lists the events an entity took part in within the date’s window, labelled as events', async () => {
    const r = await call('wiki_as_of', { entity: 'Kingdom of Ashar', date: '5A 900' });
    expect(r.isError).toBe(false);
    for (const e of r.body.events ?? []) expect(e.kind).toBe('event');
    expect((r.body.facts as { property: string }[]).some((f) => f.property === 'participant')).toBe(false);
  });
});
