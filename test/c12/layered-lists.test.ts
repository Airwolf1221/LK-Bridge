/**
 * C1.2 (ADR 0100): list settings layered over their defaults: merge order and de-duplication, removing a default,
 * additions with notes, converting a plain list (the owner's literal case included), validation that names the bad
 * entry, and "new since you last looked" after the defaults change.
 */
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  CLEANUP_DEFAULTS_GENERATIONS,
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
} from '../../src/config/canon-defaults.js';
import {
  LAYERED_LISTS,
  ListSettingError,
  convertPlain,
  currentSeen,
  effectiveList,
  effectiveListOf,
  layeredText,
  newSinceSeen,
  normaliseLayered,
  parseListSetting,
  type LayeredListDef,
} from '../../src/config/layered-lists.js';
import { loadToolsConfig } from '../../src/config/tools.js';

const PHRASES = LAYERED_LISTS.CLEANUP_PHRASE_PATTERNS!;
const HEADINGS = LAYERED_LISTS.CLEANUP_HEADING_PATTERNS!;
/**
 * W7a.4 (ADR 0145): the one term list, RETIRED_TERM_STOPLIST, was retired with the inconsistency engine; the `terms`
 * kind is tested on a list of the test's own.
 */
const TERM_DEFAULTS: readonly string[] = ['the', 'and', 'tall', 'short', 'young'];
const STOP: LayeredListDef = {
  key: 'TEST_TERMS',
  kind: 'terms',
  defaults: TERM_DEFAULTS,
  current: { id: 't1', label: 'T1' },
  history: [],
  replaces: {},
  maxEntries: 500,
  maxLength: 60,
};

/** The owner's two System patterns (stored beside the defaults before C1.2). */
const SYSTEM_A = String.raw`\bSystem (?:mechanics|ledger|records?)\b`;
const SYSTEM_B = String.raw`\bprogression ledger\b`;

const I12_PHRASES = CLEANUP_DEFAULTS_GENERATIONS.phrase[0]!.values;

describe('the effective list', () => {
  it('is the defaults in their order, then the additions in theirs, de-duplicated', () => {
    const raw = layeredText({
      add: [
        { value: 'zeta' },
        { value: 'alpha' },
        { value: 'zeta' },
        { value: DEFAULT_CLEANUP_PHRASE_PATTERNS[0]! },
      ],
      remove: [],
    });
    const list = effectiveList('CLEANUP_PHRASE_PATTERNS', raw);
    expect(list.slice(0, DEFAULT_CLEANUP_PHRASE_PATTERNS.length)).toEqual([
      ...DEFAULT_CLEANUP_PHRASE_PATTERNS,
    ]);
    expect(list.slice(DEFAULT_CLEANUP_PHRASE_PATTERNS.length)).toEqual(['zeta', 'alpha']);
    expect(new Set(list).size).toBe(list.length);
  });

  it('nothing stored, or the empty layer, is the defaults', () => {
    expect(effectiveList('CLEANUP_HEADING_PATTERNS', undefined)).toEqual([
      ...DEFAULT_CLEANUP_HEADING_PATTERNS,
    ]);
    expect(effectiveList('CLEANUP_HEADING_PATTERNS', '{"add":[],"remove":[]}')).toEqual([
      ...DEFAULT_CLEANUP_HEADING_PATTERNS,
    ]);
    // The loader's default is the empty layer.
    expect(effectiveList('CLEANUP_PHRASE_PATTERNS', loadToolsConfig({}).cleanupPhrasePatterns)).toEqual([
      ...DEFAULT_CLEANUP_PHRASE_PATTERNS,
    ]);
  });

  it('removing a default takes it out, and only it', () => {
    const gone = DEFAULT_CLEANUP_PHRASE_PATTERNS[2]!;
    const list = effectiveList('CLEANUP_PHRASE_PATTERNS', JSON.stringify({ add: [], remove: [gone] }));
    expect(list).not.toContain(gone);
    expect(list).toEqual(DEFAULT_CLEANUP_PHRASE_PATTERNS.filter((p) => p !== gone));
  });

  it('a removal of a former default carries to the default that replaces it', () => {
    const v = normaliseLayered(HEADINGS, { add: [], remove: [String.raw`\bprovenance\b`] });
    const replaced = Object.keys(HEADINGS.replaces);
    expect(v.remove).toEqual(replaced);
    const list = effectiveList('CLEANUP_HEADING_PATTERNS', layeredText(v));
    for (const r of replaced) expect(list).not.toContain(r);
  });

  it('additions keep their notes; a note is optional', () => {
    const v = normaliseLayered(PHRASES, {
      add: [
        { value: SYSTEM_A, note: '  The System’s mechanics were retired (R1).  ' },
        { value: SYSTEM_B },
        SYSTEM_B,
      ],
      remove: [],
    });
    expect(v.add).toEqual([
      { value: SYSTEM_A, note: 'The System’s mechanics were retired (R1).' },
      { value: SYSTEM_B },
    ]);
    expect(JSON.parse(layeredText(v))).toEqual({
      add: [{ value: SYSTEM_A, note: 'The System’s mechanics were retired (R1).' }, { value: SYSTEM_B }],
      remove: [],
    });
  });

  it('terms compare without case and are kept lower-cased', () => {
    const raw = JSON.stringify({ add: [{ value: 'Sword' }, { value: 'THE' }], remove: ['Tall'] });
    const list = effectiveListOf(STOP, parseListSetting(STOP, raw));
    expect(list).toContain('sword');
    expect(list).not.toContain('tall');
    expect(list.filter((t) => t === 'the')).toHaveLength(1);
  });
});

describe('validation names the bad entry', () => {
  it('a pattern that does not compile', () => {
    expect(() =>
      normaliseLayered(PHRASES, { add: [{ value: 'fine' }, { value: String.raw`\b(open` }] }),
    ).toThrow(/CLEANUP_PHRASE_PATTERNS: addition 2 \(“\\b\(open”\) is not a regular expression/u);
    expect(() => parseListSetting(PHRASES, JSON.stringify(['ok', '[x']))).toThrow(/entry 2 \(“\[x”\)/u);
  });

  it('a removal that never was a default, an unknown part, a term with a comma', () => {
    expect(() => normaliseLayered(PHRASES, { remove: ['nope'] })).toThrow(
      /removal 1 \(“nope”\) is not a built-in default/u,
    );
    expect(() => normaliseLayered(PHRASES, { add: [], extra: 1 })).toThrow(ListSettingError);
    expect(() => normaliseLayered(STOP, { add: ['a, b'] })).toThrow(/addition 1 \(“a, b”\) holds a comma/u);
  });

  it('the loader refuses what the page would', () => {
    expect(() => loadToolsConfig({ CLEANUP_PHRASE_PATTERNS: JSON.stringify({ add: ['(('] }) })).toThrow(
      /addition 1/u,
    );
  });
});

describe('converting a plain list', () => {
  it('THE OWNER’S CASE: the defaults plus two System patterns become exactly those two additions, nothing removed', () => {
    const stored = JSON.stringify([...DEFAULT_CLEANUP_PHRASE_PATTERNS, SYSTEM_A, SYSTEM_B]);
    const parsed = parseListSetting(PHRASES, stored);
    expect(parsed.form).toBe('plain');
    const c = convertPlain(PHRASES, parsed.form === 'plain' ? parsed.values : []);
    expect(c.value).toEqual({ add: [{ value: SYSTEM_A }, { value: SYSTEM_B }], remove: [] });
    expect(c.retired).toEqual([]);
    expect(c.seen).toEqual([...DEFAULT_CLEANUP_PHRASE_PATTERNS]);
  });

  it('THE OWNER’S CASE, saved against the I1.2 defaults (before C1.1): the same two additions, nothing removed', () => {
    const stored = JSON.stringify([...I12_PHRASES, SYSTEM_A, SYSTEM_B]);
    const parsed = parseListSetting(PHRASES, stored);
    const c = convertPlain(PHRASES, parsed.form === 'plain' ? parsed.values : []);
    expect(c.generation.id).toBe('i1.2');
    expect(c.value).toEqual({ add: [{ value: SYSTEM_A }, { value: SYSTEM_B }], remove: [] });
    // "pre-rewrite" was a default then and was retired by C1.1: not the owner's addition.
    expect(c.retired).toEqual([I12_PHRASES[0], String.raw`\bpre-rewrite\b`]);
    // C1.1's new defaults were never seen by the owner: they show as new, and they apply.
    const news = newSinceSeen(PHRASES, c.seen).map((n) => n.value);
    expect(news).toEqual(DEFAULT_CLEANUP_PHRASE_PATTERNS.filter((p) => !I12_PHRASES.includes(p)));
    expect(effectiveList('CLEANUP_PHRASE_PATTERNS', layeredText(c.value))).toEqual([
      ...DEFAULT_CLEANUP_PHRASE_PATTERNS,
      SYSTEM_A,
      SYSTEM_B,
    ]);
  });

  it('entries in the defaults are implied, others added, defaults missing removed', () => {
    const missing = DEFAULT_CLEANUP_PHRASE_PATTERNS[1]!;
    const values = [...DEFAULT_CLEANUP_PHRASE_PATTERNS.filter((p) => p !== missing), 'extra one'];
    const c = convertPlain(PHRASES, values);
    expect(c.value).toEqual({ add: [{ value: 'extra one' }], remove: [missing] });
    // The effective list holds what the plain list held.
    expect(new Set(effectiveList('CLEANUP_PHRASE_PATTERNS', layeredText(c.value)))).toEqual(new Set(values));
  });

  it('a term list as a comma-separated line', () => {
    const line = [...TERM_DEFAULTS.filter((t) => t !== 'tall'), 'Sword'].join(', ');
    const parsed = parseListSetting(STOP, line);
    const c = convertPlain(STOP, parsed.form === 'plain' ? parsed.values : []);
    expect(c.value).toEqual({ add: [{ value: 'sword' }], remove: ['tall'] });
  });

  it('the recorded I1.2 generation is exactly the I1.2 code (commit d82e812)', () => {
    let source: string;
    try {
      source = execFileSync('git', ['show', 'd82e812:src/config/canon-defaults.ts'], { encoding: 'utf8' });
    } catch {
      return; // not a full clone: nothing to compare with
    }
    // Each I1.2 pattern appears in that file as written.
    for (const p of [...I12_PHRASES, ...CLEANUP_DEFAULTS_GENERATIONS.heading[0]!.values])
      expect(source).toContain(`String.raw\`${p}\``);
  });
});

describe('new since you last looked', () => {
  /** This version's phrase list, with one default added in a later version. */
  const later: LayeredListDef = {
    ...PHRASES,
    defaults: [...PHRASES.defaults, String.raw`\bnewly found phrase\b`],
    history: [...PHRASES.history, { ...PHRASES.current, values: PHRASES.defaults }],
    current: { id: 'next', label: 'next' },
  };

  it('a default added in code since the owner looked is new; acknowledging clears it', () => {
    const seen = currentSeen(PHRASES);
    expect(newSinceSeen(PHRASES, seen)).toEqual([]);
    expect(newSinceSeen(later, seen)).toEqual([{ value: String.raw`\bnewly found phrase\b`, replaces: [] }]);
    expect(newSinceSeen(later, currentSeen(later))).toEqual([]);
  });

  it('a changed default is new, with what it replaced', () => {
    const was = currentSeen(LAYERED_LISTS.CLEANUP_HEADING_PATTERNS!).filter(
      (k) => !Object.keys(HEADINGS.replaces).includes(k),
    );
    const news = newSinceSeen(HEADINGS, [...was, String.raw`\bprovenance\b`]);
    expect(news).toHaveLength(2);
    expect(news.every((n) => n.replaces.includes(String.raw`\bprovenance\b`))).toBe(true);
  });

  it('a removed default stays removed when the defaults change; the new one arrives', () => {
    const owner = { add: [{ value: SYSTEM_A }], remove: [PHRASES.defaults[0]!] };
    const value = normaliseLayered(later, owner);
    const list = effectiveList('CLEANUP_PHRASE_PATTERNS', layeredText(value));
    expect(list).not.toContain(PHRASES.defaults[0]);
    expect(list).toContain(SYSTEM_A);
    // Through the later definition: the new default arrives without any save.
    expect(effectiveListOf(later, { form: 'layered', value })).toContain(String.raw`\bnewly found phrase\b`);
  });
});
