/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * W4f (ADR 0135): `wiki_type`, type changes for agents, only when the owner asked in the conversation (`ownerWords`).
 * Refused without the owner's words, changing nothing; applied with them, as a revision by the agent whose summary
 * carries the words; a schema request it answers (`settles`) is set fixed and linked to the revision. And `wiki_guide`
 * topic `types` reads one type on its own (`type: character`) and says that types change only on the owner's ask.
 * Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { WIKI_TYPE_DESCRIPTION } from '../../src/mcp/tools/wiki-type.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { Feedback } from '../../src/wiki/feedback.js';
import { TYPES_GUIDE } from '../../src/wiki/schema-guide.js';
import type { WikiService } from '../../src/wiki/service.js';
import { importTypedWiki, WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
  toolsVersion: { version: { id: 'f00dcafe', tools: 40, build: '1.0.2+abc1234' }, listed: null },
} as never;
const WORDS = 'Please add a field for a vessel’s figurehead to ships.';

async function call(
  svc: WikiService,
  name: string,
  args: Record<string, unknown>,
  mode = 'primary' as const,
) {
  const tool = new Map<string, McpToolProvider>(
    wikiWriteTools(deps, () => svc, { mode, sweepCap: () => 50 }).map((x) => [x.name, x]),
  ).get(name)!;
  const r = await tool.handler(tool.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}

const figurehead = {
  op: 'add_field',
  type: 'character',
  field: { key: 'figurehead', label: 'Figurehead', value: 'text', level: 'person', about: 'What it bears.' },
};

describe('wiki_type', () => {
  it('says it is the owner’s, with ownerWords, and stays under 900 characters', () => {
    expect(WIKI_TYPE_DESCRIPTION.length).toBeLessThan(900);
    expect(WIKI_TYPE_DESCRIPTION).toMatch(
      /ONLY when the owner asked for it in this conversation, with ownerWords/,
    );
    expect(WIKI_TYPE_DESCRIPTION).toMatch(/never on your own initiative/);
    expect(WIKI_TYPE_DESCRIPTION).toMatch(/refused with the counts/);
  });

  it('is refused without the owner’s words, and nothing changes', async () => {
    const w = importTypedWiki();
    const before = w.db.prepare('SELECT COUNT(*) AS n FROM revisions').get();
    const r = await call(w, 'wiki_type', { change: figurehead });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/OWNER_WORDS_REQUIRED/);
    expect(r.text).toMatch(/only when the owner asks for it in this conversation, giving ownerWords/);
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM revisions').get()).toEqual(before);
    expect(w.store.typeDef(w.wiki(WIKI).id, 'character')!.fields.some((f) => f.key === 'figurehead')).toBe(
      false,
    );
  });

  it('applies with them, as the agent’s revision, the owner’s words in its summary', async () => {
    const w = importTypedWiki();
    const r = await call(w, 'wiki_type', { change: figurehead, ownerWords: WORDS });
    expect(r.isError).toBe(false);
    expect(r.body.applied).toBe(true);
    const rev = w.revisionOf(WIKI, r.body.revision);
    expect(rev.author).toBe('mcp:Claude desktop/writer');
    expect(rev.summary).toContain('adds the field figurehead');
    expect(rev.summary).toContain(`the owner asked: “${WORDS}”`);
    const f = w.store.typeDef(w.wiki(WIKI).id, 'character')!.fields.find((x) => x.key === 'figurehead');
    expect(f).toMatchObject({ label: 'Figurehead', value: 'text', level: 'person', about: 'What it bears.' });
  });

  it('settles the schema request it answers: fixed, linked to the revision', async () => {
    const w = importTypedWiki();
    const log = new Feedback(w, WIKI);
    const filed = log.report(
      {
        title: 'Characters have no field for a figurehead',
        kind: 'schema request',
        severity: 'friction',
        report: {
          did: { tool: 'wiki_set_facts', steps: 'Set a figurehead on a character.' },
          happened: 'Refused: figurehead is not a field of character.',
          expected: 'A field to record it.',
          canon: { effect: 'prevented' },
          confidence: 'certain',
        },
      },
      { author: 'mcp:Claude desktop/writer', toolsHash: null, build: null },
    );
    expect(filed.filed).toBe(true);
    const entry = (filed as { entry: string }).entry;
    const r = await call(w, 'wiki_type', { change: figurehead, ownerWords: WORDS, settles: entry });
    expect(r.isError).toBe(false);
    expect(r.body.settled).toEqual({ entry, settledBy: r.body.revision });
    const e = log.read(entry);
    expect(e.status).toBe('fixed');
    expect(e.settledBy).toBe(r.body.revision);
    expect(e.items.map((i) => i.uid)).toContain(r.body.revision);
    expect(e.changes.at(-1)).toMatchObject({ kind: 'status', ownerWords: WORDS });
  });

  it('refuses to settle what is not a schema request, before changing anything', async () => {
    const w = importTypedWiki();
    const log = new Feedback(w, WIKI);
    const filed = log.report(
      {
        title: 'A defect',
        kind: 'defect',
        severity: 'friction',
        report: {
          did: { tool: 'wiki_edit', steps: 'Edit.' },
          happened: 'It failed.',
          expected: 'It works.',
          canon: { effect: 'none' },
          confidence: 'likely',
        },
      },
      { author: 'mcp:Claude desktop/writer', toolsHash: null, build: null },
    ) as { entry: string };
    const r = await call(w, 'wiki_type', { change: figurehead, ownerWords: WORDS, settles: filed.entry });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/not a schema request/);
    expect(w.store.typeDef(w.wiki(WIKI).id, 'character')!.fields.some((f) => f.key === 'figurehead')).toBe(
      false,
    );
  });

  it('is refused on a shadow wiki, as every write is', async () => {
    const w = importTypedWiki();
    const r = await call(w, 'wiki_type', { change: figurehead, ownerWords: WORDS }, 'shadow' as 'primary');
    expect(r.isError).toBe(true);
  });
});

describe('wiki_guide topic types', () => {
  it('reads one type on its own, says types change only on the owner’s ask, and names the types for a wrong key', async () => {
    const w = importTypedWiki();
    expect(TYPES_GUIDE).toMatch(
      /changes only when the owner asks in this conversation: wiki_type, with ownerWords/,
    );
    expect(TYPES_GUIDE.length).toBeLessThan(1600);
    const all = await call(w, 'wiki_guide', { topic: 'types' });
    expect(all.body.types.length).toBeGreaterThan(1);
    const one = await call(w, 'wiki_guide', { topic: 'types', type: 'character' });
    expect(one.body.types).toHaveLength(1);
    expect(one.body.types[0]).toMatchObject({ type: 'character', lives: true });
    const wrong = await call(w, 'wiki_guide', { topic: 'types', type: 'starship' });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toMatch(/There is no type starship\. The types: .*character/);
  });
});
