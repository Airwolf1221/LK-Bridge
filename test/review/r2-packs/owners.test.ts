/**
 * R2-PACKS on the owners world (test/packs/owners-world.ts: Salahad, the race roster, the pinned governance sections):
 *
 * - ATK-07: pinned governance sections are matched by the FIRST heading of that name (src/packs/sections.ts:57-64), so a
 *   second section under a pinned heading is neither refused at approval nor reported as a pinned change; docs/packs.md
 *   says "A pinned section must be unambiguous";
 *
 * W7a.2 (ADR 0145): ATK-02, ATK-10 and ATK-11 went with `arkona_create_owner`, a withdrawn pack tool.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownersWorld, PINNED, type OwnersWorld } from '../../packs/owners-world.js';

let w: OwnersWorld;
beforeAll(async () => {
  w = await ownersWorld({ toolModes: 'seed' });
});
afterAll(async () => {
  await w?.close();
});

const packs = () => w.stack.runtime.packs;
describe('ATK-07: a pinned governance heading that appears twice', () => {
  const tagging = () => w.repo.blocks.get(w.governanceDocs.tagging)!;
  const heading = (id: string, text: string) => ({ id, kind: 'heading', level: 2, content: [{ text }] });
  const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });

  it('ATK-07a: a second “Exact Tag Grammar” section with new rules (added after the approved one) is reported as a pinned change', async () => {
    await packs().commands.approve('owner', 'arkona');
    // An agent (scope write: page text is not canon-gated) appends a second section under the pinned heading.
    const b = tagging();
    b.version++;
    b.blocks = [
      ...b.blocks,
      heading('r2dup1', 'Exact Tag Grammar'),
      para('r2dup2', 'Every page also carries the tag CANON-2, first.'),
    ];
    const status = await packs().governance('arkona');
    const src = status.sources.find((s) => s.key === 'tagging-standard')!;
    const pinned = src.sections?.find((s) => s.heading === PINNED.tagging[0]);
    expect(status.state).toBe('changed'); // the document's version decides (fail closed): held
    // Safe: the pinned section is not reported unchanged, and the owner is not told the change is outside the pins.
    expect({ state: pinned?.state, message: /outside its pinned sections/.test(status.message) }).not.toEqual(
      {
        state: 'same',
        message: true,
      },
    );
  });

  it('ATK-07b: the owner’s approval is refused while a pinned heading is ambiguous (two sections of that name)', async () => {
    let refused: string | null = null;
    try {
      await packs().commands.approve('owner', 'arkona');
    } catch (e) {
      refused = (e as { code?: string }).code ?? 'refused';
    }
    expect(refused).not.toBeNull();
    // Put the document back for the tests below and approve.
    const b = tagging();
    b.version++;
    b.blocks = b.blocks.filter((x) => !['r2dup1', 'r2dup2'].includes((x as { id: string }).id));
    await packs().commands.approve('owner', 'arkona');
  });
});
