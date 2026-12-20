/** W5a's tests: the wiki tools over a service, as the server binds them (fixtures only). */
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { calendarDateTool } from '../../src/mcp/tools/calendar-date.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import type { WikiService } from '../../src/wiki/service.js';
import { WIKI } from './helpers.js';

export const AGENT = { author: 'mcp:Claude desktop/writer' };
export const OWNER = { author: 'owner' };
export const IMPORT = { author: 'importer' };

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

export const calendarToolOf = (svc: WikiService) => calendarDateTool(deps, () => svc);

export function toolsOf(svc: WikiService): Map<string, McpToolProvider> {
  return new Map(
    [
      ...wikiTools(deps, () => svc, { mode: 'primary' }),
      ...wikiWriteTools(deps, () => svc, { mode: 'primary', sweepCap: () => 50 }),
    ].map((x) => [x.name, x]),
  );
}

export interface Called {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tool JSON
  body: any;
  text: string;
  isError: boolean;
  content: readonly { type: string; text?: string; data?: string; mimeType?: string }[];
}

export async function call(
  tools: Map<string, McpToolProvider>,
  name: string,
  args: Record<string, unknown>,
): Promise<Called> {
  const tool = tools.get(name)!;
  const r = await tool.handler(tool.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  let body: unknown;
  try {
    body = JSON.parse(text.split('\n')[0]!);
  } catch {
    body = null;
  }
  return { body, text, isError: r.isError === true, content: r.content };
}
