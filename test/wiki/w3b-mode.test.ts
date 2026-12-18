/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- tool JSON and asymmetric matchers */
/**
 * W3b (ADR 0114, part 10): WIKI_MODE. In shadow the live wiki refuses writes; in primary the write tools work on the
 * live wiki (and default to it), LegendKeeper's content tools for the AI repository are withdrawn and the MCP
 * instructions point at wiki_guide. W4f (ADR 0135): once primary, the way back to shadow is retired: the bridge refuses
 * WIKI_MODE=shadow, and recovery is the wiki's own backup. W7a.3 (ADR 0145): the import (which refused to write into a
 * primary wiki unless told to rebuild) and the switch-over check have gone, and their tests with them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import {
  markPrimary,
  primaryRevisions,
  REPOSITORY_CONTENT_TOOLS,
  shadowRefusal,
  WIKI_PRIMARY_INSTRUCTIONS,
} from '../../src/wiki/mode.js';
import { WikiService } from '../../src/wiki/service.js';
import { startStack, type Stack } from '../tools/helpers.js';
import { ARKONA_CALENDAR } from './helpers.js';

const PROJECT = 'prj_arkona';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

describe('going back to shadow (retired, W4f)', () => {
  it('is refused once the wiki has been primary, saying why and how to recover', () => {
    const svc = WikiService.open(':memory:');
    svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
    const w = svc.wiki('arkona');
    expect(shadowRefusal(svc.db)).toBeNull();
    const since = Date.now() - 1;
    markPrimary(svc.db, since);
    svc.edit('arkona', { author: 'agent' }, [
      { op: 'create_entity', ref: '$r', type: 'polity', name: 'Real polity' },
    ]);
    expect(primaryRevisions(svc.db, w.id, since)).toBe(1);
    const why = shadowRefusal(svc.db)!;
    expect(why).toMatch(/^WIKI_MODE=shadow is refused: the wiki arkona has been primary since /);
    expect(why).toContain('the way back to shadow is retired');
    expect(why).toContain('Set WIKI_MODE=primary and start again');
    expect(why).toContain('restore its own backup');
    svc.close();
  });
});

describe('the write tools in primary', () => {
  it('write the wiki in primary; in shadow it refuses', async () => {
    const svc = WikiService.open(':memory:');
    svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
    svc.edit('arkona', { author: 'importer' }, [
      { op: 'create_entity', ref: '$e', type: 'polity', name: 'Ashar' },
    ]);
    const run = async (mode: 'shadow' | 'primary') => {
      const t = wikiWriteTools(deps, () => svc, { mode }).find((x) => x.name === 'wiki_rename')!;
      const r = await t.handler(
        t.inputSchema.parse({ entity: 'Ashar', name: 'Ashar Imperial', from: '5A 931' }),
        CTX,
      );
      return {
        body: JSON.parse((r.content[0] as { text: string }).text.split('\n')[0]!),
        isError: r.isError === true,
      };
    };
    const shadow = await run('shadow');
    expect(shadow.isError).toBe(true);
    expect(shadow.body.error.code).toBe('WIKI_SHADOW');
    const primary = await run('primary');
    expect(primary.isError).toBe(false);
    expect(primary.body.applied).toBe(true);
    svc.close();
  });
});

describe('the running bridge in primary', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await startStack({
      env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' },
    });
  });
  afterAll(async () => {
    stack.runtime.wiki.attach(null);
    await stack.close();
  });

  it('withdraws the repository content tools, keeps the rest and points the instructions at the guide', () => {
    const names = new Set(stack.runtime.tools.map((t) => t.name));
    for (const n of REPOSITORY_CONTENT_TOOLS) expect(names.has(n), n).toBe(false);
    for (const n of ['wiki_edit', 'wiki_guide', 'wiki_search', 'list_projects', 'bridge_info'])
      expect(names.has(n), n).toBe(true);
    expect(stack.runtime.instructions).toBe(WIKI_PRIMARY_INSTRUCTIONS);
    expect(WIKI_PRIMARY_INSTRUCTIONS).toContain('wiki_guide');
  });

  it('records the first start in primary on the attached wiki', () => {
    const svc = WikiService.open(':memory:');
    svc.createWiki(stack.runtime.projects.agentDefault().name, 'Test', ARKONA_CALENDAR);
    stack.runtime.wiki.attach(svc);
    const row = svc.db.prepare('SELECT primary_since FROM wikis').get() as { primary_since: number | null };
    expect(row.primary_since).toBeGreaterThan(0);
    stack.runtime.wiki.attach(null);
    svc.close();
  });
});
