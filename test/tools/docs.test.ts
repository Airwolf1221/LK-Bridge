import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOLS_SETTINGS } from '../../src/config/index.js';
import { createBridgeTools } from '../../src/mcp/tools/index.js';
import { lkDraftTool } from '../../src/mcp/tools/lk-draft.js';
import { lkReadTool } from '../../src/mcp/tools/lk-read.js';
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
/**
 * LEFT-3 (#350): the whole page describes the bridge as it is. The withdrawn tools' old reference was dropped (git and
 * ADR 0145 hold it), so there is no history part to leave out.
 */
const current = docs;

describe('docs/tools.md', () => {
  it('documents every tool in its current part', () => {
    expect(current.length).toBeGreaterThan(1000);
    for (const t of every()) expect(current, t.name).toContain(`\`${t.name}\``);
  });

  it('states the tool counts (ADR 0160: 43, the bridge’s five and the wiki’s 38; 17 of them read tools)', () => {
    const tools = every();
    expect(tools).toHaveLength(43);
    expect(createBridgeTools(deps, { wiki: () => null })).toHaveLength(5);
    expect(createBridgeTools(deps)).toHaveLength(4);
    expect(tools.filter((t) => t.access === 'read')).toHaveLength(17);
    expect(current).toContain('**43 tools**');
    expect(current).toContain('17 read tools');
  });

  it('LEFT-3: counts the temporary LegendKeeper tools (44 with lk_read, 45 with lk_draft too)', () => {
    for (const t of [lkReadTool(deps), lkDraftTool(deps)]) expect(current, t.name).toContain(`\`${t.name}\``);
    expect(current).toContain('**44 tools**');
    expect(current).toContain('**45 tools**');
  });

  it('LEFT-3: keeps no reference for the withdrawn tools (git and ADR 0145 hold it)', () => {
    expect(docs).not.toContain('# Withdrawn: the LegendKeeper-era tools');
    expect(docs).not.toContain('The withdrawn tools:');
    for (const name of ['write_page', 'arkona_create_character', 'lk_api_write', 'audit_findings'])
      expect(docs, name).not.toContain(`\`${name}\``);
  });
});
