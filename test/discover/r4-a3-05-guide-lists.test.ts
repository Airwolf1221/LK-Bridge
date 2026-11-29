/**
 * R4 A3-05: the guide's own lists are complete. "Sections to ask for" (in "How to decide") and the Reference section's
 * first lines name every section an agent can ask for, and the setting packs table names every registered `arkona_*`
 * tool, with the count in words.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOLS_SETTINGS } from '../../src/config/index.js';
import { createBridgeTools } from '../../src/mcp/tools/index.js';
import type { ToolDeps } from '../../src/mcp/tools/index.js';
import { getSection, outline } from '../../src/markdown/index.js';

const guide = readFileSync(new URL('../../docs/bridge-guide.md', import.meta.url), 'utf8');
const flat = (s: string) => s.replace(/\s+/g, ' ');

describe('the guide’s lists (R4 A3-05)', () => {
  it('names every section (level 2 and 3) in “Sections to ask for” or at the top of the Reference', () => {
    const decide = flat(getSection(guide, 'How to decide').markdown);
    const listed = decide.slice(decide.indexOf('Sections to ask for'));
    const reference = flat(getSection(guide, 'Reference').markdown);
    const top = reference.slice(0, reference.indexOf('### '));
    const headings = outline(guide)
      .filter((h) => h.level === 2 || h.level === 3)
      .map((h) => h.text);
    expect(headings.length).toBeGreaterThan(30);
    for (const h of headings) expect(`${listed} ${top}`, h).toContain(`\`${h}\``);
    // The five the review found missing are in "How to decide" itself.
    for (const h of [
      'Arkona consistency checks',
      'Seeing character art',
      'Navigation and subject indexes',
      'Territories, nations and their subindexes',
      'Templated names',
    ])
      expect(listed, h).toContain(`\`${h}\``);
  });

  it('lists every registered arkona_* tool in the setting packs table, and says how many', () => {
    const tools = createBridgeTools({ settings: DEFAULT_TOOLS_SETTINGS } as unknown as ToolDeps, {
      exposePerOpTools: false,
    })
      .map((t) => t.name)
      .filter((n) => n.startsWith('arkona_'));
    expect(tools).toHaveLength(34); // v3 F13: arkona_create_territory
    const packs = getSection(guide, 'Setting packs (Arkona)').markdown;
    const table = packs.slice(packs.indexOf('| You want'), packs.indexOf('**What every pack tool'));
    for (const n of tools) expect(table, n).toContain(`\`${n}\``);
    expect(packs).toContain('The Arkona pack has thirty-four tools.');
  });
});
