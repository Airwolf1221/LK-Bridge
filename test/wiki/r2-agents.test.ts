/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * R2.2 (ADR 0152, part 8): what agents see and do with descriptions, document order and deleting.
 *
 * - wiki_entity returns the description (text, document, blocks; null without one) and the documents in the page's
 *   order (documentOrder).
 * - wiki_search's results carry their entity's description, short; a type's list does too.
 * - wiki_create takes a description; wiki_edit writes one whole (made when there is none), within 1,000 characters.
 * - wiki_edit sets an entity's document order or returns it to automatic.
 * - wiki_delete gains plainText (the words kept), and refuses it with redirect.
 * - wiki_guide: the descriptions topic (canon only, what it is first, no design history, no dates canon lacks), the
 *   enrichment order and the nightly rule, and deleting only on the owner's word.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { WIKI_GUIDE, wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import type { WikiService } from '../../src/wiki/service.js';
import { frozenWiki, PROJECT } from './frozen/worlds.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;

const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

let dir: string;
let wiki: WikiService;
let tools: Map<string, McpToolProvider>;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'r2-agents-'));
  wiki = frozenWiki('fixture', { path: join(dir, 'wiki.db') });
  const primary = { mode: 'primary' as const };
  tools = new Map(
    [...wikiTools(deps, () => wiki, primary), ...wikiWriteTools(deps, () => wiki, primary)].map((t) => [
      t.name,
      t,
    ]),
  );
});

afterAll(() => {
  wiki.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(
  name: string,
  args: Record<string, unknown>,
): Promise<{ body: any; text: string; isError: boolean }> {
  const t = tools.get(name)!;
  const input = t.inputSchema.parse(args);
  const r = await t.handler(input, CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}

describe('descriptions for agents', () => {
  it('wiki_create takes one; wiki_entity returns it with its blocks; wiki_edit rewrites it whole', async () => {
    const made = await call('wiki_create', {
      type: 'character',
      name: 'Oswin Hale',
      description: 'A ferryman of the river crossings. A cousin of [[Tarek Voss]].',
      summary: 'A ferryman',
    });
    expect(made.isError, made.text).toBe(false);
    const e = await call('wiki_entity', { entity: 'Oswin Hale' });
    expect(e.body.description.text).toBe('A ferryman of the river crossings. A cousin of Tarek Voss.');
    expect(e.body.description.document).toMatch(/^d_/);
    expect(e.body.description.blocks).toHaveLength(1);
    // Not one of its documents (no tab).
    expect(e.body.documents).toEqual([]);
    expect(e.body.documentOrder).toBe('automatic');

    const edited = await call('wiki_edit', {
      description: 'Oswin Hale',
      markdown: 'A ferryman of the river crossings, cousin to [[Tarek Voss]].',
    });
    expect(edited.isError, edited.text).toBe(false);
    const again = await call('wiki_entity', { entity: 'Oswin Hale' });
    expect(again.body.description.text).toBe('A ferryman of the river crossings, cousin to Tarek Voss.');
    expect(again.body.description.document).toBe(e.body.description.document);
    expect(again.body.description.blocks).toHaveLength(1);

    // Reverting the edit puts the first words back.
    const back = await call('wiki_revert', { revision: edited.body.revision });
    expect(back.isError, back.text).toBe(false);
    expect((await call('wiki_entity', { entity: 'Oswin Hale' })).body.description.text).toMatch(
      /A cousin of/,
    );
  });

  it('wiki_edit makes a description where there is none, and refuses one over 1,000 characters', async () => {
    const before = await call('wiki_entity', { entity: 'Tarek Voss' });
    expect(before.body.description).toBeNull();
    const long = await call('wiki_edit', { description: 'Tarek Voss', markdown: 'A duellist. '.repeat(100) });
    expect(long.isError).toBe(true);
    expect(long.body.error.message).toMatch(/at most 1,000 characters/);
    expect((await call('wiki_entity', { entity: 'Tarek Voss' })).body.description).toBeNull();
    const ok = await call('wiki_edit', { description: 'Tarek Voss', markdown: 'A duellist of the court.' });
    expect(ok.isError, ok.text).toBe(false);
    expect((await call('wiki_entity', { entity: 'Tarek Voss' })).body.description.text).toBe(
      'A duellist of the court.',
    );
  });

  it('wiki_search and a type’s list carry the description, short', async () => {
    const s = await call('wiki_search', { text: 'ferryman' });
    expect(s.isError, s.text).toBe(false);
    const hit = s.body.passages.find((p: any) => p.entityName === 'Oswin Hale');
    expect(hit.description).toMatch(/^A ferryman of the river crossings/);
    const list = await call('wiki_search', { type: 'character', limit: 50 });
    const tarek = list.body.entities.find((x: any) => x.name === 'Tarek Voss');
    expect(tarek.description).toBe('A duellist of the court.');
    expect(tarek.stub).toBeUndefined();
  });
});

describe('document order for agents', () => {
  it('wiki_edit sets it by hand and returns it to automatic', async () => {
    const e = await call('wiki_entity', { entity: 'Mehrana al-Khalid' });
    const docs = e.body.documents.map((d: any) => d.uid);
    expect(docs.length).toBeGreaterThan(1);
    const reversed = [...docs].reverse();
    const set = await call('wiki_edit', {
      documentOrder: { entity: 'Mehrana al-Khalid', documents: reversed },
    });
    expect(set.isError, set.text).toBe(false);
    const manual = await call('wiki_entity', { entity: 'Mehrana al-Khalid' });
    expect(manual.body.documentOrder).toBe('manual');
    expect(manual.body.documents.map((d: any) => d.uid)).toEqual(reversed);
    const auto = await call('wiki_edit', { documentOrder: { entity: 'Mehrana al-Khalid', automatic: true } });
    expect(auto.isError, auto.text).toBe(false);
    const after = await call('wiki_entity', { entity: 'Mehrana al-Khalid' });
    expect(after.body.documentOrder).toBe('automatic');
    expect(after.body.documents.map((d: any) => d.uid)).toEqual(docs);
  });
});

describe('deleting for agents', () => {
  it('wiki_delete plainText keeps the words; with redirect it is refused', async () => {
    const both = await call('wiki_delete', { entity: 'Oswin Hale', plainText: true, redirect: 'Tarek Voss' });
    expect(both.isError).toBe(true);
    expect(both.body.error.message).toMatch(/redirect or plainText/);
    const ford = await call('wiki_create', {
      type: 'place',
      name: 'Harrow Ford',
      description: 'A ford on the river road.',
    });
    expect(ford.isError, ford.text).toBe(false);
    await call('wiki_create', {
      type: 'place',
      name: 'Pell Crossing',
      documents: [{ name: 'Notes', markdown: 'Upstream of [[Harrow Ford]].' }],
    });
    const gone = await call('wiki_delete', { entity: 'Harrow Ford', plainText: true });
    expect(gone.isError, gone.text).toBe(false);
    const notes = await call('wiki_read', { document: 'Pell Crossing', documentName: 'Notes' });
    expect(notes.body.markdown).toContain('Upstream of Harrow Ford.');
    expect(notes.body.markdown).not.toContain('[[');
  });

  it('is described as only on the owner’s word', () => {
    const t = tools.get('wiki_delete')!;
    expect(t.description).toMatch(/^Only when the owner has said so in this conversation/);
    expect(WIKI_GUIDE.structure).toMatch(/wiki_delete, only when the owner said so in this conversation/);
  });
});

describe('the guide', () => {
  it('has a descriptions topic, and enrichment and the nightly sweep follow it', () => {
    const d = WIKI_GUIDE.descriptions!;
    expect(d).toMatch(/one to three sentences, at most 1,000 characters/);
    expect(d).toMatch(/from canon only/);
    expect(d).toMatch(/for a stub what the passages mentioning it say/);
    expect(d).toMatch(/what it is first/);
    expect(d).toMatch(/No design history/);
    expect(d).toMatch(/no date or claim canon does not hold/);
    expect(WIKI_GUIDE.enrichment).toMatch(/^The order of work: for each entity its description first/);
    expect(WIKI_GUIDE.nightly).toMatch(/one without a description gets one if canon says enough/);
    expect(WIKI_GUIDE.overview).toMatch(/Every entity should have a description/);
    for (const k of Object.keys(WIKI_GUIDE)) expect(WIKI_GUIDE[k]!.length, k).toBeLessThan(1600);
  });

  it('describes the new arguments in the tools', () => {
    expect(tools.get('wiki_create')!.description).toMatch(/description/);
    expect(tools.get('wiki_edit')!.description).toMatch(/documentOrder .*only when the owner asked/);
    expect(tools.get('wiki_search')!.description).toMatch(/description, short/);
    for (const t of tools.values())
      expect(
        (t.name === 'wiki_revision' ? t.description.split('\n')[0]! : t.description).length,
        t.name,
      ).toBeLessThan(900);
  });
});
