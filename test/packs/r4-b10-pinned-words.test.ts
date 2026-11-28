/**
 * R4 B10: the pinned sections through the pack service, on the owners' world (the Tagging Standard with the seed's
 * Approved Supplementary Tags sentence).
 *
 * - The approval records each pinned section's words digest beside its digest.
 * - An edit that changes no words (escapes, the other quotes, a no-break space, a trailing space, a heading level): the
 *   source is `changed` all the same (its document's version decides, fail closed, as ADR 0052 has it), but the section
 *   reads `same`, so the owner sees no pinned words moved; the supplementary list still reads.
 * - A real edit of the words: the section reads `changed`.
 * - A pinned heading one letter off: the approval is refused naming it ("did you mean"), with the pin it should match.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PackError } from '../../src/packs/types.js';
import { SUPPLEMENTARY_SENTENCE } from '../sandbox/governance-blocks.js';
import { seedFictionGovernance } from './fiction-governance.js';
import { ownersWorld, type OwnersWorld } from './owners-world.js';

let w: OwnersWorld;
beforeAll(async () => {
  w = await ownersWorld();
  seedFictionGovernance(w);
}, 180_000);
afterAll(async () => w?.close());

const packs = () => w.stack.runtime.packs;
const SUP = 'Approved Supplementary Tags';
type Block = { id?: string; kind: string; level?: number; content?: { text: string }[] };
const tagging = () => w.repo.blocks.get(w.governanceDocs.tagging)!;
/** Changes the Tagging Standard: the block after (or of) a heading, its version moved on. */
function edit(headingText: string, f: (b: Block, i: number, all: Block[]) => void): void {
  const d = tagging();
  const all = d.blocks as Block[];
  const at = all.findIndex((b) => b.kind === 'heading' && b.content?.[0]?.text === headingText);
  f(all[at]!, at, all);
  d.version++;
}
const section = async (heading: string) => {
  const s = (await packs().governance('arkona')).sources.find((x) => x.key === 'tagging-standard')!;
  return { source: s, pin: s.sections!.find((x) => x.heading === heading)! };
};

describe('pinned sections: the same words are the same section (R4 B10)', () => {
  it('the approval records each pinned section’s words digest', async () => {
    await packs().commands.approve('owner', 'arkona');
    const src = packs()
      .get('arkona')!
      .approved!.sources.find((s) => s.key === 'tagging-standard')!;
    expect(src.sections!.length).toBeGreaterThan(0);
    for (const s of src.sections!) expect(s.textDigest, s.heading).toMatch(/^[0-9a-f]{64}$/);
  });

  it('escapes, the other quotes, a no-break space, a trailing space, a heading level: the section is the same', async () => {
    edit(SUP, (h, at, all) => {
      h.level = 3;
      const p = all[at + 1]!;
      p.content = [
        {
          text: `${SUPPLEMENTARY_SENTENCE.replace(/’/g, "'")
            .replace('(author ruling', '\\(author ruling')
            .replace('2026)', '2026\\)')
            .replace(': Cosmology', ':\u00A0Cosmology')}  `,
        },
      ];
    });
    const { source, pin } = await section(SUP);
    // The document's version decides the source's state (fail closed, unchanged)…
    expect(source.state).toBe('changed');
    // …and the section says its words did not move.
    expect(pin.state).toBe('same');
    const status = await packs().governance('arkona');
    expect(status.supplementary).toMatchObject({ tags: ['Cosmology', 'Chronology', 'Setting Framework'] });
    expect(status.supplementary?.state).not.toBe('unreadable');
  });

  it('a word changed: the section is changed', async () => {
    edit('Exact Tag Grammar', (_h, at, all) => {
      all[at + 1]!.content = [{ text: 'The rules of the Exact Tag Grammar, amended.' }];
    });
    expect((await section('Exact Tag Grammar')).pin.state).toBe('changed');
    // The supplementary section is still the same words.
    expect((await section(SUP)).pin.state).toBe('same');
  });

  it('a pinned heading one letter off: refused, did you mean, with the pin it should match', async () => {
    edit('Excluded Routine Tags', (h) => {
      h.content = [{ text: 'Excluded Routine Tag' }];
    });
    const { pin } = await section('Excluded Routine Tags');
    expect(pin).toMatchObject({ state: 'missing', didYouMean: 'Excluded Routine Tag' });
    let e: PackError | null = null;
    try {
      await packs().commands.approve('owner', 'arkona');
    } catch (x) {
      e = x as PackError;
    }
    expect(e?.code).toBe('GOVERNANCE_SECTION_MISSING');
    expect(e?.message).toContain(
      'Controlled Native Tagging Standard has no section “Excluded Routine Tags” (did you mean “Excluded Routine Tag”? The pin expects “Excluded Routine Tags”)',
    );
  });
});
