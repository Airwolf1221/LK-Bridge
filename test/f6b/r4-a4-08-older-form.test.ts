/**
 * R4 A4-08 (found while fixing A4-02): the index tag rule, published with the Narratives line, then rewritten by the
 * owner's reviewer in the section's older form (a story's tag in place of the Narratives line). The governance check
 * offers ONE new version, which no longer records the narrative grammar, and the next check finds the section the same.
 * Before the fix, the new version kept `narrativeGrammar: true` from the one before, so every later check offered yet
 * another version and the pack could never be approved again.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { PINNED } from '../packs/owners-world.js';
import { ROOT } from '../discover/world.js';
import { indexTagSectionText, NARRATIVE_EXCLUSION_LINE } from '../../src/packs/indextax/rules.js';
import { ARKONA_PACK } from '../../src/packs/arkona.js';

vi.setConfig({ testTimeout: 180_000 });

const HEADING = 'Navigation and Subject Index Tags';
let w: RetagWorld;
const rt = () => w.stack.runtime;
const tagging = () =>
  rt()
    .packs.get('arkona')!
    .governance.find((g) => g.key === 'tagging-standard')!;

/** Writes the section on the Tagging Standard's page (as the owner's reviewer does), replacing any earlier one. */
function writeSection(lines: readonly string[]): void {
  const doc = w.repo.blocks.get(tagging().documentId)!;
  const at = doc.blocks.findIndex(
    (b) => (b as { content?: { text?: string }[] }).content?.[0]?.text === HEADING,
  );
  if (at >= 0) doc.blocks.splice(at);
  doc.blocks.push(
    { id: 'a408h000', kind: 'heading', level: 2, content: [{ text: HEADING }] },
    ...lines.map((text, i) => ({
      id: `a408p${String(i).padStart(3, '0')}`,
      kind: 'paragraph',
      content: [{ text }],
    })),
  );
  doc.version++;
}

beforeAll(async () => {
  w = await retagWorld({
    seed: (world) => world.repo.seed({ id: 'a408desk', name: '[INDEX] Older Form Desk', parentId: ROOT }),
  });
  const packs = rt().packs;
  packs.store.setGovernance(
    'arkona',
    packs
      .get('arkona')!
      .governance.map((g) =>
        g.key === 'tagging-standard' ? { ...g, sections: [...PINNED.tagging, HEADING] } : g,
      ),
  );
  await packs.commands.approve('owner', 'arkona');
  // Published with the Narratives line, and approved.
  writeSection(indexTagSectionText(ARKONA_PACK.rules.indexTaxonomy!));
  await rt().packs.governance('arkona');
  await packs.commands.approve('owner', 'arkona');
  expect(packs.approvedRules('arkona')!.indexTaxonomy).toMatchObject({
    status: 'published',
    narrativeGrammar: true,
  });
});
afterAll(async () => w?.close());

describe('the index tag section rewritten in its older form (R4 A4-08)', () => {
  it('is offered as ONE new version without the narrative grammar; the next check finds it the same; it approves', async () => {
    const packs = rt().packs;
    const older = indexTagSectionText(ARKONA_PACK.rules.indexTaxonomy!).map((l) =>
      l === NARRATIVE_EXCLUSION_LINE ? 'Story index: Story.' : l,
    );
    writeSection(older);
    const first = await packs.governance('arkona');
    expect(first.indexTags?.state).toBe('offered');
    const offered = packs.get('arkona')!;
    expect(offered.rules.indexTaxonomy).toMatchObject({
      status: 'published',
      subjectTags: { story: 'Story' },
    });
    expect(offered.rules.indexTaxonomy?.narrativeGrammar).toBeUndefined();
    // The next check reads the same section: nothing more is offered.
    const second = await packs.governance('arkona');
    expect(second.indexTags?.state).toBe('same');
    expect(packs.get('arkona')!.version).toBe(offered.version);
    await packs.commands.approve('owner', 'arkona');
    expect(packs.get('arkona')!.approved?.version).toBe(offered.version);
  });
});
