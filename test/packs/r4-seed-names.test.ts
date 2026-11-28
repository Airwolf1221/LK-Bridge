/**
 * R4 B22: the seeds' names (docs/packs.md, "Naming a new seed"). A seed is `<pack>-<date>-<code>`; the next seed is
 * dated the newest seed's date or today, whichever is later, followed by the session's code, so it never sorts before a
 * seed it supersedes. The names already made stay, including those dated ahead of the calendar by parallel sessions
 * (`-11-28-f12`, `-11-29-f6d`): an owner's stored versions name them.
 */
import { describe, expect, it } from 'vitest';
import { PACK_SEEDS } from '../../src/packs/arkona.js';

/** A seed's date (`2026-11-29`), or null when its name has none. */
const dateOf = (seed: string): string | null => /-(\d{4}-\d{2}-\d{2})(?:-|$)/.exec(seed)?.[1] ?? null;

describe('the seeds’ names (R4 B22)', () => {
  for (const pack of PACK_SEEDS) {
    const supersedes = pack.supersedes ?? [];
    it(`${pack.id}: the current seed is not dated before any seed it supersedes`, () => {
      const date = dateOf(pack.seed);
      expect(date, `${pack.seed} has no date`).not.toBeNull();
      expect(pack.seed.startsWith(`${pack.id}-`), pack.seed).toBe(true);
      const newest = supersedes
        .map((s) => dateOf(s))
        .filter((d): d is string => d !== null)
        .sort()
        .at(-1);
      // A new seed's date is the newest one's or later: a later session never names its seed before the seed it replaces.
      if (newest !== undefined)
        expect(date! >= newest, `${pack.seed} is dated before ${newest}, the newest seed it supersedes`).toBe(
          true,
        );
    });

    it(`${pack.id}: every seed is named once, and the current seed is not among those it supersedes`, () => {
      expect(new Set(supersedes).size).toBe(supersedes.length);
      expect(supersedes).not.toContain(pack.seed);
      for (const s of supersedes) {
        expect(s.startsWith(`${pack.id}-`), s).toBe(true);
        expect(dateOf(s), `${s} has no date`).not.toBeNull();
      }
    });
  }
});
