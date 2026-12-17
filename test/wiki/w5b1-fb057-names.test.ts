/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * W5b.1 (ADR 0140, FB-057): `wiki_entity`'s `namesAsOf` listed a name twice for a person with lives (Yamato, as of
 * Zahras 1st, 4A 99: “Rita von Katzen (true)” twice, the person's and the life's). ADR 0138 §10's rule now applies to
 * every list of names as of a date: each distinct name once (case ignored), keeping the strongest truth with its
 * reason. `svc.asOf` de-duplicates, so `wiki_entity`, `wiki_as_of` and the reader's header all follow.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { distinctNames } from '../../src/wiki/asof.js';
import { headerAt, readDate } from '../../src/wiki/reader.js';
import { freshWiki, WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;

function yamato() {
  const svc = freshWiki(57);
  const r = svc.edit(WIKI, { author: 'importer' }, [
    { op: 'create_entity', ref: '$p', type: 'character', name: 'Rita von Katzen', firstLife: '$l1' },
    { op: 'set_fact', subject: '$p', property: 'name', value: { text: 'Rita von Katzen' } },
    { op: 'set_fact', subject: '$l1', property: 'name', value: { text: 'Rita von Katzen' } },
    { op: 'set_fact', subject: '$l1', property: 'name', value: { text: 'RITA VON KATZEN' } },
    { op: 'set_fact', subject: '$l1', property: 'name', value: { text: 'Yamato' } },
  ]).refs;
  return { svc, person: r.$p!, life: r.$l1! };
}

async function call(svc: ReturnType<typeof freshWiki>, name: string, args: Record<string, unknown>) {
  const tools = new Map<string, McpToolProvider>(wikiTools(deps, () => svc).map((t) => [t.name, t]));
  const t = tools.get(name)!;
  const r = await t.handler(t.inputSchema.parse(args), {} as never);
  return JSON.parse((r.content[0] as { text: string }).text.split('\n')[0]!) as any;
}

describe('FB-057: each name once, for a person with lives', () => {
  it('distinctNames keeps the first place and the strongest truth, with its reason', () => {
    expect(
      distinctNames([
        { name: 'Rita von Katzen', truth: 'possibly', reason: 'undated' },
        { name: 'Yamato', truth: 'true' },
        { name: 'rita von katzen', truth: 'true' },
        { name: 'Rita von Katzen', truth: 'contested', reason: 'two claims' },
      ]),
    ).toEqual([
      { name: 'rita von katzen', truth: 'true' },
      { name: 'Yamato', truth: 'true' },
    ]);
  });

  it('wiki_entity: namesAsOf lists each name once (case ignored)', async () => {
    const { svc, person } = yamato();
    const body = await call(svc, 'wiki_entity', { entity: person, asOf: 'Zahras 1st, 4A 99' });
    const names = (body.namesAsOf as string[]).map((n) => n.replace(/ \(.*$/, '').toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(['rita von katzen', 'yamato']);
    expect(body.namesAsOf[0]).toMatch(/^Rita von Katzen \(/);
  });

  it('wiki_as_of and the reader’s header: the same names, once each', async () => {
    const { svc, person } = yamato();
    const body = await call(svc, 'wiki_as_of', { entity: person, date: 'Zahras 1st, 4A 99' });
    const names = (body.names as { name: string }[]).map((n) => n.name.toLowerCase());
    expect(names).toEqual(['rita von katzen', 'yamato']);
    const at = svc.asOf(WIKI, person, readDate(svc, WIKI, 'Zahras 1st, 4A 99').spec);
    expect(at.names.map((n) => n.name.toLowerCase())).toEqual(['rita von katzen', 'yamato']);
    expect(headerAt(svc, WIKI, person, readDate(svc, WIKI, 'Zahras 1st, 4A 99')).name).toBe('Rita von Katzen');
  });

  it('the life alone: nameAsOf is right and no list is needed when it holds one name', async () => {
    const { svc, life } = yamato();
    const body = await call(svc, 'wiki_entity', { entity: life, asOf: 'Zahras 1st, 4A 99' });
    expect(body.nameAsOf).toBeTruthy();
    const names = (body.namesAsOf ?? []) as string[];
    expect(new Set(names.map((n) => n.replace(/ \(.*$/, '').toLowerCase())).size).toBe(names.length);
  });
});
