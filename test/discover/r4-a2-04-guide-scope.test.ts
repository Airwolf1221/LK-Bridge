/**
 * R4 A2-04 (v3 F12, ADR 0081 D1, D4 and amendment 1): the bridge guide no longer describes the removed rails, the pack's
 * per-tool switches or proposals that no longer happen at scope write, and the passages the review named say what
 * happens at each scope.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getSection } from '../../src/markdown/index.js';

const guide = readFileSync(new URL('../../docs/bridge-guide.md', import.meta.url), 'utf8');
/** The guide with its line breaks folded, so a phrase is found across a wrapped line. */
const flat = guide.replace(/\s+/g, ' ');

describe('the bridge guide at scope write (R4 A2-04)', () => {
  it('drops the false claims: one approval, the switches, the rails, the bulk rail, the link-only proposal', () => {
    for (const re of [
      /one proposal, one approval/,
      /Preview first, then one proposal\./,
      /follows its switch in the pack/,
      /the owner's switch/,
      /proposed because: text removal/,
      /10 pages or fewer run directly/,
      /More than 10 pages is a proposal/,
      /Still a proposal at scope `write`/,
      /the bridge makes ONE proposal editing every page that disagrees/,
      /is resumed by the owner on the dashboard \(it ran work the owner approved\)/,
      /the owner resumes or reverts it on the dashboard/,
      /Apply deterministic tag corrections \(a proposal\)/,
      /the owner can propose skipped items again/,
    ])
      expect(flat, String(re)).not.toMatch(re);
  });

  it('says what happens at each scope where it named a proposal', () => {
    expect(flat).toMatch(
      /`promote_page` with `subtree: true` on the index and a `destination` \(normally the race index\): ONE job at scope `write` \(on the owner's Review page, with Revert; only when the owner asked for it in this conversation\), ONE proposal at scope `propose`/,
    );
    expect(flat).toMatch(/to change the whole set as ONE job \(at scope `propose` ONE proposal/);
    expect(flat).toMatch(
      /at scope `write` it runs directly at any size \(on the owner's Review page, with Revert\)/,
    );
    expect(flat).toMatch(
      /A chronology link you choose on its own .* is direct too, and its Revert takes the link off/,
    );
    expect(flat).toMatch(/`lk_api_write` and `lk_api_batch` do not check for a split/);
    expect(flat).toMatch(/your own direct job \(scope `write`\) with `bridge_job_resume`/);
  });

  it('leaves “How to decide” as it was (another change trims it)', () => {
    // I1.2 (ADR 0096): the cap of guides.test.ts, raised by the pointer to "Current canon only" (9,854 → 9,938).
    expect(getSection(guide, 'How to decide').markdown.length).toBeLessThan(9938);
  });
});
