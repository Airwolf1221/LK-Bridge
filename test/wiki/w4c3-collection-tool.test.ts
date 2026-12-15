/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * W4c.3 (ADR 0124): `wiki_collection`, on the imported fixture world: its description's rule (make or change only when
 * the owner asked; reading always), list and read, make, change (add, remove, a whole list, delete) as revisions by the
 * agent, on a primary wiki; a shadow wiki refuses it, as the other tools do. Fixtures only; nothing here touches a live
 * system.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture, PROJECT } from './import/fixture.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

let dir: string;
let shadow: WikiService;
let wiki: WikiService;
let tool: McpToolProvider;
let shadowTool: McpToolProvider;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'w4c3-tool-'));
  const f = buildFixture();
  shadow = WikiService.open(join(dir, 'shadow.db'));
  await runImport(shadow, new BridgeReader(f.db), f.world, { wiki: 'arkona' });
  wiki = WikiService.open(join(dir, 'wiki.db'));
  await runImport(wiki, new BridgeReader(f.db), f.world, { wiki: 'arkona' });
  tool = wikiWriteTools(deps, () => wiki, { mode: 'primary' }).find((t) => t.name === 'wiki_collection')!;
  // Shadow (no mode given): refused.
  shadowTool = wikiWriteTools(deps, () => shadow).find((t) => t.name === 'wiki_collection')!;
});

afterAll(() => {
  wiki.close();
  shadow.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(args: Record<string, unknown>, t = tool): Promise<{ body: any; isError: boolean }> {
  const r = await t.handler(t.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true };
}

describe('wiki_collection', () => {
  it('says to make or change one only when the owner asked, and that reading is always allowed', () => {
    expect(tool.description).toMatch(/list and read are always allowed/);
    expect(tool.description).toMatch(/make and change ONLY when the owner asked for it in this conversation/);
    expect(tool.access).toBe('write');
  });

  it('makes, reads, changes and deletes, each a revision by the agent', async () => {
    expect((await call({ action: 'list' })).body.collections).toEqual([]);
    const made = await call({
      action: 'make',
      title: 'Mehrana’s circle',
      list: [{ entity: 'Mehrana al-Khalid', note: 'Herself' }],
    });
    expect(made.isError).toBe(false);
    expect(made.body.applied).toBe(true);
    const uid = made.body.created.$collection as string;
    const t = wiki;
    expect(t.revisionOf('arkona', made.body.revision).author).toBe('mcp:Claude desktop/writer');
    expect(shadow.db.prepare('SELECT COUNT(*) AS n FROM collections').get()).toEqual({ n: 0 });

    const read = (await call({ action: 'read', collection: uid })).body;
    expect(read).toMatchObject({ title: 'Mehrana’s circle', kind: 'list', total: 1 });
    expect(read.members[0]).toMatchObject({ name: expect.stringContaining('Mehrana'), note: 'Herself' });

    // Add and remove by name; added at the end, once.
    const someone = t.db
      .prepare<[], { display_name: string; uid: string }>(
        "SELECT display_name, uid FROM entities WHERE type_key = 'character' AND deleted = 0 AND person_id IS NULL AND display_name NOT LIKE 'Mehrana%' ORDER BY id LIMIT 1",
      )
      .get()!;
    const added = await call({ action: 'change', collection: uid, add: [{ entity: someone.display_name }] });
    expect(added.body.changes.join('\n')).toContain(`adds ${someone.display_name}`);
    expect(
      (await call({ action: 'read', collection: uid })).body.items.map((i: any) => i.entity),
    ).toHaveLength(2);
    await call({ action: 'change', collection: uid, remove: ['Mehrana al-Khalid'] });
    expect((await call({ action: 'read', collection: uid })).body.items).toEqual([{ entity: someone.uid }]);
    expect((await call({ action: 'list', entity: someone.uid })).body.lists).toEqual([
      expect.objectContaining({ uid, has: true }),
    ]);

    // A saved query, then deleted.
    const q = await call({ action: 'make', title: 'Characters', query: { type: 'character' } });
    const quid = q.body.created.$collection as string;
    expect((await call({ action: 'read', collection: quid })).body.words).toBe('Character');
    const gone = await call({ action: 'change', collection: quid, delete: true });
    expect(gone.body.changes).toEqual(['deletes the collection “Characters”']);
    expect((await call({ action: 'list' })).body.collections.map((c: any) => c.uid)).toEqual([uid]);
  });

  it('refuses a wiki that is a shadow, as the other tools do', async () => {
    const r = await call({ action: 'make', title: 'Nope', query: {} }, shadowTool);
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('WIKI_SHADOW');
  });
});
