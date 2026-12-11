/**
 * A1 (ADR 0101; the guard ADR 0100 decision 3 asks for): every layered list setting's defaults are fingerprinted here,
 * generation by generation. When a default list changes in code, this test fails until the list as it was is recorded
 * as an earlier generation (src/config/canon-defaults.ts) and the new list has a generation id of its own. Nobody has to
 * remember: the failure says what to do.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LAYERED_LISTS, type LayeredListDef } from '../../src/config/layered-lists.js';

/**
 * The recorded generations of each layered list's defaults: generation id → fingerprint (the first 16 hex digits of the
 * SHA-256 of the list's JSON). The last entry of each is the current one. Update this ONLY as the failure below says.
 */
const RECORDED: Readonly<Record<string, readonly (readonly [id: string, fingerprint: string])[]>> = {
  CLEANUP_HEADING_PATTERNS: [
    ['i1.2', '9bca9cb5b078ced7'],
    ['c1.1', '803e606cc5d22717'],
  ],
  CLEANUP_PHRASE_PATTERNS: [
    ['i1.2', '879153b5e5c51f87'],
    ['c1.1', '3c28bd6626529815'],
  ],
  RETIRED_TERM_STOPLIST: [['i1.2', '99349e9477f60397']],
};

const fingerprint = (values: readonly string[]): string =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 16);

const HOW = (key: string) =>
  [
    `The built-in defaults of ${key} changed.`,
    'ADR 0100 decision 3: the list as it was must be kept as an earlier generation, or an owner’s saved list is',
    'matched against the wrong defaults (a default you added would read as their removal, a retired one as their addition).',
    'To fix it:',
    `  1. In src/config/canon-defaults.ts, copy the PREVIOUS ${key} defaults (from git) into a constant of their own and`,
    '     add them to the generations list before the current one, with their old id and label;',
    '  2. give the current defaults a NEW generation id and label (for example the work item and date);',
    '  3. if a new default replaces an old one, say so in `replaces` (src/config/layered-lists.ts);',
    '  4. add the new generation’s id and fingerprint to RECORDED in this test (the failure prints it).',
  ].join('\n');

const generations = (d: LayeredListDef) => [
  ...d.history.map((g) => [g.id, fingerprint(g.values)] as const),
  [d.current.id, fingerprint(d.defaults)] as const,
];

type Gen = readonly (readonly [string, string])[];

/** Null when the generations match the record; otherwise what is wrong and what to do. */
function verdict(key: string, have: Gen, recorded: Gen): string | null {
  const [currentId, currentPrint] = have[have.length - 1]!;
  const known = recorded.find(([id]) => id === currentId);
  // 1. The current defaults under a recorded id must be exactly what was recorded for it.
  if (known && known[1] !== currentPrint)
    return `${HOW(key)}\n\nThe defaults are still called generation “${currentId}” but are not the list recorded for it (${known[1]}; now ${currentPrint}).`;
  // 2. A new current generation: the previous current one must now be among the earlier generations, unchanged.
  if (!known) {
    const [prevId, prevPrint] = recorded[recorded.length - 1]!;
    const kept = have.slice(0, -1).find(([id]) => id === prevId);
    if (!kept || kept[1] !== prevPrint)
      return `${HOW(key)}\n\nGeneration “${prevId}” (${prevPrint}) is no longer kept as it was among the earlier generations.`;
    return `${key} has a new generation “${currentId}”, and the one before it is kept. Record it: add ['${currentId}', '${currentPrint}'] to RECORDED.${key} in test/c12/default-generations.test.ts.`;
  }
  // 3. Every recorded generation is still there, unchanged, in order.
  if (JSON.stringify(have) !== JSON.stringify(recorded))
    return `${HOW(key)}\n\nThe generations no longer match the record: ${JSON.stringify(have)} against ${JSON.stringify(recorded)}.`;
  return null;
}

describe('the layered lists’ default generations (ADR 0100 decision 3)', () => {
  it('every layered list setting has its generations recorded here', () => {
    const missing = Object.keys(LAYERED_LISTS).filter((k) => !Object.hasOwn(RECORDED, k));
    expect(
      missing,
      `New layered list setting(s) ${missing.join(', ')}: add each to RECORDED in this test with its generations: ${JSON.stringify(
        Object.fromEntries(missing.map((k) => [k, generations(LAYERED_LISTS[k]!)])),
      )}`,
    ).toEqual([]);
  });

  for (const [key, def] of Object.entries(LAYERED_LISTS))
    it(`${key}: the current defaults are a recorded generation, and every earlier one is kept as it was`, () => {
      const v = verdict(key, generations(def), RECORDED[key] ?? []);
      if (v) expect.fail(v);
    });

  it('a default list changed in place, or without keeping the old one, fails with the instructions', () => {
    const key = 'CLEANUP_PHRASE_PATTERNS';
    const def = LAYERED_LISTS[key]!;
    const rec = RECORDED[key]!;
    const changed = fingerprint([...def.defaults, String.raw`\bnew phrase\b`]);
    // Changed in place (same generation id).
    expect(verdict(key, [...generations(def).slice(0, -1), [def.current.id, changed]], rec)).toMatch(
      /earlier generation[\s\S]*still called generation “c1\.1”/,
    );
    // A new id, but the old list dropped.
    expect(verdict(key, [...generations(def).slice(0, -1), ['a1', changed]], rec)).toMatch(
      /“c1\.1” .* is no longer kept/,
    );
    // Done right: the old list kept, the new one under its own id: only the record is left to update.
    expect(verdict(key, [...generations(def), ['a1', changed]], rec)).toMatch(
      /new generation “a1”.*Record it/,
    );
    expect(verdict(key, generations(def), rec)).toBeNull();
  });
});
