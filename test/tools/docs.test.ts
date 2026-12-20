import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOLS_SETTINGS } from '../../src/config/index.js';
import { createBridgeTools } from '../../src/mcp/tools/index.js';
import type { ToolDeps } from '../../src/mcp/tools/index.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';

const docs = readFileSync(new URL('../../docs/tools.md', import.meta.url), 'utf8');
const deps = { settings: DEFAULT_TOOLS_SETTINGS } as unknown as ToolDeps;
/** W7a.2 (ADR 0145): the tools a primary connection can be shown, the bridge's five and the wiki's 38. */
const every = () => [
  ...createBridgeTools(deps, { wiki: () => null }),
  ...wikiTools(deps, () => null),
  ...wikiWriteTools(deps, () => null),
];
/** The part of the page that describes the bridge as it is (the withdrawn tools' history follows it). */
const current = docs.slice(0, docs.indexOf('# Withdrawn: the LegendKeeper-era tools (W7a.2)'));

describe('docs/tools.md', () => {
  it('documents every tool in its current part', () => {
    expect(current.length).toBeGreaterThan(1000);
    for (const t of every()) expect(current, t.name).toContain(`\`${t.name}\``);
  });

  it('states the tool counts (ADR 0159: 43, the bridge’s five and the wiki’s 38; 17 of them read tools)', () => {
    const tools = every();
    expect(tools).toHaveLength(43);
    expect(createBridgeTools(deps, { wiki: () => null })).toHaveLength(5);
    expect(createBridgeTools(deps)).toHaveLength(4);
    expect(tools.filter((t) => t.access === 'read')).toHaveLength(17);
    expect(current).toContain('**43 tools**');
    expect(current).toContain('17 read tools');
  });

  it('lists the withdrawn tools, none of them still registered', () => {
    const withdrawn = /The withdrawn tools: (.*?)\.\n/s.exec(docs)?.[1] ?? '';
    const names = [...withdrawn.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
    expect(names).toHaveLength(120);
    const live = new Set(every().map((t) => t.name));
    for (const n of names) expect(live.has(n!), n).toBe(false);
    expect(docs).toContain('**120 tools** and the 89 optional `lk_op_<operationId>` tools');
  });
});
