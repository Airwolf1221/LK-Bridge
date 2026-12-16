/* eslint-disable @typescript-eslint/no-unsafe-assignment -- tool JSON */
/** W4g.2 (ADR 0137): calling wiki_type in tests, with the owner's words. Fixtures only. */
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import type { WikiService } from '../../src/wiki/service.js';
import { WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
  toolsVersion: { version: { id: 'f00dcafe', tools: 40, build: '1.0.2+abc1234' }, listed: null },
} as never;
const WORDS = 'A character’s homeworld is theirs for life.';

export async function typeCall(svc: WikiService, args: Record<string, unknown>) {
  const tool = new Map<string, McpToolProvider>(
    wikiWriteTools(deps, () => svc, { mode: 'primary', sweepCap: () => 50 }).map((x) => [x.name, x]),
  ).get('wiki_type')!;
  const r = await tool.handler(tool.inputSchema.parse({ ownerWords: WORDS, ...args }), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}
