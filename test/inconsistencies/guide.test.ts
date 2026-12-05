/** I1 (ADR 0094): an agent asking for the sweep guide by its words, its tools or "retired description" finds it. */
import { describe, expect, it } from 'vitest';
import { outline } from '../../src/markdown/index.js';
import { exactName, matchSection } from '../../src/mcp/tools/guide-sections.js';
import { GUIDES, readGuide } from '../../src/mcp/tools/guides.js';

const bridge = outline(readGuide(GUIDES.find((g) => g.id === 'bridge')!));

describe('the bridge guide’s “Inconsistency sweeps”', () => {
  it.each([
    'Inconsistency sweeps',
    'inconsistency sweep',
    'inconsistencies',
    'inconsistency_report',
    'retired description',
  ])('%s leads to it', (asked) => {
    const m = matchSection(bridge, asked, 'bridge');
    expect(m.kind, asked).toBe('one');
    if (m.kind === 'one') expect(exactName(m.heading)).toBe('Inconsistency sweeps');
  });
  it('promote_page still leads to the page lifecycle', () => {
    const m = matchSection(bridge, 'promote_page', 'bridge');
    expect(m.kind === 'one' && exactName(m.heading)).toBe('The page lifecycle');
  });
});
