/**
 * I1.2 (ADR 0097, part 8): the clean-up's detection, its accounting check and its cuts, and CANON_ONLY_LINT's refuse
 * mode (unit level; the world test drives them through the stack).
 */
import { describe, expect, it } from 'vitest';
import type { TextUnit } from '../../src/appraisal/extract.js';
import { checkAccounting, clauseOf, detectPage, uniqueItems } from '../../src/cleanup/detect.js';
import { cutBlocks } from '../../src/cleanup/write.js';
import {
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
} from '../../src/config/canon-defaults.js';
import { canonOnly } from '../../src/mcp/tools/write-job.js';

const re = (xs: readonly string[]) => xs.map((x) => new RegExp(x, 'iu'));
const opts = { headings: re(DEFAULT_CLEANUP_HEADING_PATTERNS), phrases: re(DEFAULT_CLEANUP_PHRASE_PATTERNS) };
const u = (unit: TextUnit['unit'], blockId: string, text: string, section: string): TextUnit => ({
  unit,
  text,
  documentId: 'doc1',
  blockId,
  field: null,
  section,
});

const DHU_QAR: TextUnit[] = [
  u('heading', 'h1', 'The battle', 'The battle'),
  u('text', 'p1', 'The Caliph Harun led the charge; the former Caliph watched from the walls.', 'The battle'),
  u(
    'text',
    'p2',
    'The battle ended at dusk; the former date 3A 14 was not adopted by the court.',
    'The battle',
  ),
  u('heading', 'h2', 'Design history', 'Design history'),
  u('text', 'p3', 'Originally the battle was set at the Ashen Ford in 3A 12.', 'Design history'),
  u('heading', 'h3', 'Pre-rewrite notes', 'Design history > Pre-rewrite notes'),
  u('text', 'p4', 'The Ashen Ford draft named Qasim as the victor.', 'Design history > Pre-rewrite notes'),
  u('heading', 'h4', 'Aftermath', 'Aftermath'),
  u('text', 'p5', 'The tribes kept the field.', 'Aftermath'),
];

describe('detection', () => {
  const found = detectPage('dhuqar01', DHU_QAR, opts);

  it('a section by its heading, with its nested sections, and nothing after it', () => {
    const sec = found.filter((f) => f.kind === 'section');
    expect(sec).toHaveLength(1);
    expect(sec[0]!.heading).toBe('Design history');
    expect(sec[0]!.blockIds).toEqual(['h2', 'p3', 'h3', 'p4']);
  });

  it('a clause by its phrase; “the former Caliph” is not design history', () => {
    const clauses = found.filter((f) => f.kind !== 'section');
    expect(clauses.map((f) => f.text)).toEqual(['the former date 3A 14 was not adopted by the court.']);
    expect(clauses[0]!.kind).toBe('clause');
    expect(found.some((f) => /former Caliph/u.test(f.text))).toBe(false);
  });

  it('a bracket is a clause', () => {
    const s = 'Shuelat was founded in 2A 61,481 (the former 1E 13,519 date) by the clans.';
    const at = s.indexOf('the former');
    expect(clauseOf(s, at, 10)).toBe('(the former 1E 13,519 date)');
  });
});

describe('accounting', () => {
  const removed = 'Originally the battle was set at the Ashen Ford in 3A 12, with Qasim and 4,000 riders.';

  it('names, dates and figures are the items', () => {
    const items = uniqueItems(removed).map((i) => i.text);
    expect(items).toEqual(expect.arrayContaining(['Ashen Ford', '3A 12', 'Qasim', '4,000']));
  });

  it('every item accounted for, present verified; unaccounted and unverified refused; moved listed', () => {
    const stands = (item: string) => item === 'Qasim';
    const bad = checkAccounting(removed, [{ item: '3A 12', as: 'superseded', note: '2A 74,840' }], stands);
    expect(bad.ok).toBe(false);
    expect(bad.unaccounted.map((i) => i.text)).toEqual(expect.arrayContaining(['Ashen Ford', '4,000']));
    const unverified = checkAccounting(
      removed,
      [
        { item: '3A 12', as: 'superseded', note: 'the current date' },
        { item: 'Ashen Ford', as: 'present' },
        { item: 'Qasim', as: 'present' },
        { item: '4,000', as: 'moved', where: 'armyref1' },
      ],
      stands,
    );
    expect(unverified.ok).toBe(false);
    expect(unverified.unverified.map((x) => x.item)).toEqual(['Ashen Ford']);
    expect(unverified.moved).toEqual(['4,000']);
  });
});

describe('cuts', () => {
  const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });

  it('a last clause takes its semicolon, leaving a full stop; a section’s blocks go; other blocks stay as they are', () => {
    const body = [
      para('p2', 'The battle ended at dusk; the former date 3A 14 was not adopted by the court.'),
      { id: 'h2', kind: 'heading', level: 2, content: [{ text: 'Design history' }] },
      para('p3', 'Originally the battle was set at the Ashen Ford.'),
      para('p5', 'The tribes kept the field.'),
    ];
    const { after } = cutBlocks(body, {
      cuts: [{ blockId: 'p2', text: 'the former date 3A 14 was not adopted by the court.' }],
      removeBlocks: ['h2', 'p3'],
    });
    expect(after).toEqual([
      para('p2', 'The battle ended at dusk.'),
      para('p5', 'The tribes kept the field.'),
    ]);
  });

  it('never drops an unsupported block', () => {
    const body = [{ id: 'u1', kind: 'unsupported' }];
    expect(() => cutBlocks(body, { cuts: [], removeBlocks: ['u1'] })).toThrow(/unsupported/u);
  });
});

describe('CANON_ONLY_LINT', () => {
  const pd = (mode: 'warn' | 'refuse' | null) =>
    ({
      project: { id: 'p' },
      services: {
        canonLint: () => Promise.resolve(mode ? { mode, findings: [{ kind: 'phrase', text: 'x' }] } : null),
      },
    }) as never;

  it('refuse: an error, nothing written; warn: a note on the result; none: nothing', async () => {
    const spec = { proposal: { operation: { page: { id: 'a' }, markdown: 'x' } } };
    const r = await canonOnly(pd('refuse'), 'write_page', spec);
    expect(r.refuse?.error.code).toBe('CANON_ONLY');
    const w = await canonOnly(pd('warn'), 'write_page', spec);
    expect(w.warn?.findings).toHaveLength(1);
    expect(await canonOnly(pd(null), 'write_page', spec)).toEqual({});
  });
});
