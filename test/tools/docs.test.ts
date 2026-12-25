import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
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

/**
 * LEFT-5 (#384): LEFT-3 removed the withdrawn tools' reference from docs/tools.md, and links into its sections broke.
 * Every `tools.md#…` link in docs/ and in the dashboard's code (src/admin/, ui/src/) must name a heading tools.md has
 * now, with GitHub's anchors. docs/CHANGELOG.md is left out: it is the release history, and builds never edit it.
 */
describe('LEFT-5 no link to a missing tools.md anchor', () => {
  const root = new URL('../../', import.meta.url);
  const slug = (heading: string) =>
    heading
      .replace(/`/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/ /g, '-');
  const anchors = (() => {
    const found = new Set<string>();
    const seen = new Map<string, number>();
    let fence = 0;
    for (const line of docs.split('\n')) {
      const f = /^\s*(`{3,})(.*)$/.exec(line);
      if (f) {
        if (!fence) fence = f[1]!.length;
        else if (f[1]!.length >= fence && !f[2]!.trim()) fence = 0;
        continue;
      }
      if (fence) continue;
      const h = /^#{1,6}\s+(.*)$/.exec(line);
      if (!h) continue;
      const a = slug(h[1]!);
      const n = seen.get(a) ?? 0;
      seen.set(a, n + 1);
      found.add(n ? `${a}-${n}` : a);
    }
    return found;
  })();
  const files = (dir: string, ext: RegExp): string[] =>
    readdirSync(new URL(dir, root), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && ext.test(e.name))
      .map((e) => join(e.parentPath, e.name));

  it('finds the headings of tools.md', () => {
    expect(anchors).toContain('the-bridges-own-tools');
    expect(anchors).toContain('settings');
  });

  it('every tools.md# link in docs/, src/admin/ and ui/src/ names a heading that exists', () => {
    const sources = [
      ...files('docs/', /\.md$/).filter((f) => !f.endsWith(`${sep}docs${sep}CHANGELOG.md`)),
      ...files('src/admin/', /\.tsx?$/),
      ...files('ui/src/', /\.tsx?$/),
    ];
    expect(sources.length).toBeGreaterThan(100);
    const missing: string[] = [];
    for (const f of sources)
      for (const m of readFileSync(f, 'utf8').matchAll(/tools\.md#([\w-]+)/g))
        if (!anchors.has(m[1]!)) missing.push(`${f.slice(fileURLToPath(root).length)}: tools.md#${m[1]}`);
    expect(missing).toEqual([]);
  });
});
