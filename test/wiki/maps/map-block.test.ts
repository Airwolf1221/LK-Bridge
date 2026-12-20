/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * W5c.2 (ADR 0143): a map in a document. Annotated Markdown writes it as W5b.2 writes a timeline block: `::map` and its
 * JSON (map, caption, date, centre, zoom, layers) on a line of its own, through the same parser; wiki_read gives it back the same, and the stored block reads back
 * unchanged (lossless). The reader shows it read-only with its caption and "Open map" at that view; a uid that is not a
 * map is INVALID, as is a date the calendar does not read; once the map is deleted the document says it is no longer in
 * the wiki. Words that only begin like a map block stay words. No stored document changes.
 */
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../../src/mcp/server.js';
import type { ToolDeps } from '../../../src/mcp/tools/shape.js';
import { wikiTools } from '../../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../../src/mcp/tools/wiki-write.js';
import { blockContentSchema } from '../../../src/wiki/content.js';
import { blockBody } from '../../../src/wiki/markdown.js';
import { nodeContent, parseBlocks } from '../../../src/wiki/mdparse.js';
import { renderDocument } from '../../../src/wiki/render.js';
import { blockNode, nodeContent as pmContent } from '../../../src/wiki/schema.js';
import { PROJECT } from '../frozen/worlds.js';
import { mapWorld, WIKI, type FrozenMapWorld } from './map-world.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

let w: FrozenMapWorld;
let tools: Map<string, McpToolProvider>;
let map: string;
let doc: string;

beforeAll(() => {
  w = mapWorld();
  tools = new Map(
    [...wikiTools(deps, () => w.svc), ...wikiWriteTools(deps, () => w.svc, { mode: 'primary' })].map((t) => [
      t.name,
      t,
    ]),
  );
  map = w.svc.db
    .prepare<[], { uid: string }>(
      "SELECT e.uid FROM maps m JOIN entities e ON e.id = m.entity_id WHERE e.display_name = 'Ranalore - Map'",
    )
    .get()!.uid;
  doc = w.svc.db
    .prepare<[], { uid: string }>(
      "SELECT d.uid FROM documents d JOIN entities e ON e.id = d.entity_id WHERE e.display_name = 'Tidegate' AND d.deleted = 0 ORDER BY d.id LIMIT 1",
    )
    .get()!.uid;
});
afterAll(() => {
  w.svc.close();
  rmSync(w.dir, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>): Promise<{ body: any; isError: boolean }> {
  const t = tools.get(name)!;
  const r = await t.handler(t.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true };
}
const lastAnchor = (md: string) => [...md.matchAll(/<!-- (b_[0-9a-z]{16})/g)].pop()![1]!;
const stored = () =>
  w.svc.db
    .prepare<[string], { uid: string; content: string }>(
      `SELECT b.uid, b.content FROM blocks b JOIN documents d ON d.id = b.document_id
        WHERE d.uid = ? AND b.deleted = 0 AND b.content LIKE '{"type":"map"%' ORDER BY b.id`,
    )
    .all(doc);

describe('a map in a document', () => {
  it('reads and writes losslessly: Markdown, the stored block and the editor’s node', () => {
    const blocks = [
      { type: 'map', map: 'e_0123456789abcdef' },
      {
        type: 'map',
        map: 'e_0123456789abcdef',
        caption: 'The realm [at its height] & “after”',
        date: 'Surion 17th, 4A 300',
        centre: [512.5, 250],
        zoom: 2.5,
        layers: ['Political', 'Trade routes'],
      },
    ] as const;
    for (const b of blocks) {
      const c = blockContentSchema.parse(b);
      const line = blockBody(c, {} as never);
      expect(line).toMatch(/^::map \{"map":"e_/);
      const nodes = parseBlocks([line]);
      expect(nodes).toHaveLength(1);
      expect(nodeContent(nodes[0]!)).toEqual(c);
      expect(pmContent(blockNode('b_0123456789abcdef', c))).toEqual(c);
    }
    // Words that only begin like a map block stay words.
    const words = blockContentSchema.parse({
      type: 'paragraph',
      content: [{ type: 'text', text: '::map is a word' }],
    });
    const line = blockBody(words, {} as never);
    expect(nodeContent(parseBlocks([line])[0]!)).toEqual(words);
  });

  it('is placed with wiki_edit, read back the same, and shown read-only with “Open map” at its view', async () => {
    const read = await call('wiki_read', { document: doc });
    w.svc.edit(WIKI, { author: 'owner' }, [
      {
        op: 'change_map',
        map,
        places: ['Ranalore', 'Tidegate'].map((name) => w.svc.resolveMention(WIKI, name)),
      },
    ]);
    const line = `::map {"map":"${map}","caption":"Tidegate’s harbour in 4A 300","date":"4A 300","centre":[500,250],"zoom":2,"layers":["Political"]}`;
    const placed = await call('wiki_edit', {
      document: doc,
      after: lastAnchor(read.body.markdown),
      markdown: line,
    });
    expect(placed.isError, JSON.stringify(placed.body)).toBe(false);
    const [b] = stored();
    expect(JSON.parse(b!.content)).toEqual({
      type: 'map',
      map,
      caption: 'Tidegate’s harbour in 4A 300',
      date: '4A 300',
      centre: [500, 250],
      zoom: 2,
      layers: ['Political'],
    });
    const again = (await call('wiki_read', { document: doc })).body.markdown as string;
    expect(again).toContain(line);
    const html = renderDocument(w.svc, WIKI, doc).html;
    expect(html).toContain('class="wiki-map"');
    expect(html).toContain('<figcaption>Tidegate’s harbour in 4A 300</figcaption>');
    expect(html).toMatch(
      new RegExp(
        `<a href="/ui/w/map/${map}\\?asOf=4A\\+300&amp;at=500%2C250&amp;zoom=2&amp;layers=Political">Open map</a>`,
      ),
    );
    expect(html).toContain('Ranalore - Map as of 4A 300 · Ranalore, Tidegate');
  });

  it('refuses a uid that is not a map, a name in its place, and a date the calendar does not read', async () => {
    const read = await call('wiki_read', { document: doc });
    const after = lastAnchor(read.body.markdown);
    const tidegate = w.svc.db
      .prepare<[], { uid: string }>("SELECT uid FROM entities WHERE display_name = 'Tidegate'")
      .get()!.uid;
    for (const markdown of [
      `::map {"map":"${tidegate}","caption":"Not a map"}`,
      '::map {"map":"Ranalore - Map","caption":"By name"}',
      `::map {"map":"${map}","date":"the Long Night"}`,
      `::map {"map":"${map}","scale":3}`,
      '::map',
    ]) {
      const r = await call('wiki_edit', { document: doc, after, markdown });
      expect(r, markdown).toMatchObject({ isError: true, body: { error: { code: 'INVALID' } } });
    }
    expect(stored()).toHaveLength(1);
  });

  it('says the map is no longer in the wiki once it is deleted, and keeps the block as it was', () => {
    const before = stored();
    w.svc.edit(WIKI, { author: 'owner' }, [{ op: 'delete_map', map }]);
    const html = renderDocument(w.svc, WIKI, doc).html;
    expect(html).toContain('This map is no longer in the wiki.');
    expect(html).not.toContain('Open map');
    expect(stored()).toEqual(before);
  });
});
