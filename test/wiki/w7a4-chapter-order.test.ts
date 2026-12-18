/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * W7a.4 (ADR 0145, decision 5, question 8): a chapter saved with a date certainly before the chapter before it (or
 * after the one after it), or outside its story's span, is saved with a note saying so; never refused (a story may
 * tell things out of order).
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { frozenWiki, PROJECT } from './frozen/worlds.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

describe('W7a.4: a chapter dated out of order', () => {
  it('is saved with a note, never refused', async () => {
    const svc = frozenWiki('fixture');
    const tools = new Map<string, McpToolProvider>(
      wikiWriteTools(deps, () => svc, { mode: 'primary' }).map((t) => [t.name, t]),
    );
    const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
      const t = tools.get(name)!;
      const r = await t.handler(t.inputSchema.parse(args), CTX);
      return JSON.parse((r.content[0] as { text: string }).text.split('\n')[0]!);
    };
    const made = await call('wiki_story_create', {
      continuity: 'Main CANON',
      title: 'The Dry Years',
      span: '4A 100 - 4A 130',
    });
    expect(made.error).toBeUndefined();
    const save = (number: number, inWorldDate: string) =>
      call('wiki_chapter_save', {
        story: 'The Dry Years',
        number,
        title: `Part ${number}`,
        inWorldDate,
        markdown: 'The wells ran dry.',
      });
    const first = await save(1, '4A 120');
    expect(first.error).toBeUndefined();
    expect(first.notes.join(' ')).not.toMatch(/dated/u);
    const second = await save(2, '4A 110');
    expect(second.error).toBeUndefined();
    expect(second.notes).toContain(
      'Chapter 2 is dated 4A 110, before Chapter 1 (4A 120). If it is not a flashback, correct the date.',
    );
    const third = await save(3, '4A 200');
    expect(third.notes.join(' ')).toMatch(/Chapter 3 is dated 4A 200, outside its story’s span/u);
    svc.close();
  });
});
