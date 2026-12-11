/**
 * I1.3 (ADR 0102, parts 5 and 6): the clean-up write LegendKeeper refused on Ayullid Caliphate - Polity (11 December
 * 2026: INVALID_CONTENT) and the junk its item list showed, reproduced at unit level.
 *
 * The page's shape: eight retained-account sections (a heading and its text each) removed whole, a bold lead-in trimmed
 * out of a paragraph, and a list item whose only text is cut. The planned document must hold nothing the editor
 * refuses (no empty text node, no formatting on empty text, no empty paragraph left by a cut, no empty list item or
 * list, no separator left dangling), every block that stays keeps its id, and an unsupported block is never dropped.
 * The accounting lists only real items, per block, never a heading's words nor words run across a heading and the text
 * after it.
 */
import { describe, expect, it } from 'vitest';
import { checkAccounting, uniqueItems } from '../../src/cleanup/detect.js';
import { cutBlocks } from '../../src/cleanup/write.js';
import { prepareEdit, tidyRuns, validateEdit } from '../../src/text/normalise.js';

type Obj = Record<string, unknown>;
const para = (id: string, ...content: Obj[]) => ({ id, kind: 'paragraph', content });
const t = (text: string, marks: Obj = {}) => ({ text, ...marks });
const heading = (id: string, text: string, level = 2) => ({ id, kind: 'heading', level, content: [t(text)] });

const RETAINED = [
  'Original Non-current Sources Retained',
  'Original Ak-Orda Account',
  'History Legacy Source',
  'Retained Chronicle of the Founding',
  'Retained Account of the Schism',
  'Retained Account of the Tribute',
  'Retained Genealogy',
  'Retained Note on the Seal',
];

/** Ayullid Caliphate - Polity, as it stood (block ids as LegendKeeper gives them). */
function ayullid(): Obj[] {
  const body: Obj[] = [
    heading('ah0000001', 'Ayullid Caliphate', 1),
    para(
      'ap0000001',
      t('Legacy note:', { bold: true }),
      t(' The Ayullid Caliphate rules the Sands from Qadir.'),
    ),
    {
      id: 'al0000001',
      kind: 'bulletList',
      children: [
        { id: 'ai0000001', kind: 'listItem', children: [para('aq0000001', t('Capital: Qadir.'))] },
        {
          id: 'ai0000002',
          kind: 'listItem',
          children: [para('aq0000002', t('Original Ak-Orda tribute rolls retained.'))],
        },
      ],
    },
    { id: 'ar0000001', kind: 'rule' },
  ];
  RETAINED.forEach((h, n) => {
    body.push(heading(`ah10000${n}`, h, 3));
    body.push(
      para(
        `ap10000${n}`,
        t(`The Ak-Orda account placed the founding in 2A ${400 + n}, under Emir Ruqayya ${n + 1}.`),
      ),
    );
  });
  body.push({ id: 'ar0000002', kind: 'rule' });
  body.push(heading('ah0000009', 'Government', 2));
  body.push(para('ap0000009', t('The Caliph rules with the Council of Wells.')));
  body.push({ id: 'au0000001', kind: 'unsupported' });
  return body;
}

const removeBlocks = RETAINED.flatMap((_h, n) => [`ah10000${n}`, `ap10000${n}`]);
const cuts = [
  { blockId: 'ap0000001', text: 'Legacy note:' },
  { blockId: 'aq0000002', text: 'Original Ak-Orda tribute rolls retained.' },
];

function walk(list: readonly unknown[], f: (b: Obj, parent: Obj | null) => void, parent: Obj | null = null) {
  for (const b of list) {
    const o = b as Obj;
    f(o, parent);
    if (Array.isArray(o.children)) walk(o.children, f, o);
  }
}

describe('I1.3: the Ayullid clean-up writes a document LegendKeeper accepts', () => {
  it('the eight sections, the bold lead-in and the list item fragment: nothing the editor refuses', () => {
    const body = ayullid();
    const { after } = cutBlocks(body, { cuts, removeBlocks });
    // The bridge's own check of the editor's rules finds nothing.
    expect(validateEdit(body, after)).toEqual([]);
    walk(after, (b) => {
      for (const r of (b.content as Obj[] | undefined) ?? []) {
        if (typeof r.text !== 'string') continue;
        expect(r.text, JSON.stringify(b)).not.toBe('');
        if (r.text.trim() === '') expect(r.bold ?? r.italic ?? r.link, JSON.stringify(r)).toBeUndefined();
      }
      if (['bulletList', 'orderedList', 'listItem'].includes(String(b.kind)))
        expect((b.children as unknown[]).length, JSON.stringify(b)).toBeGreaterThan(0);
    });
    // The bold lead-in is gone, its paragraph reads properly and keeps its id.
    const lead = after.find((b) => b.id === 'ap0000001')!;
    expect(lead.content).toEqual([t('The Ayullid Caliphate rules the Sands from Qadir.')]);
    // The cut list item goes whole (no empty item); the list keeps the other.
    const list = after.find((b) => b.id === 'al0000001')!;
    expect((list.children as Obj[]).map((c) => c.id)).toEqual(['ai0000001']);
    // The eight sections are gone; the two separators that framed them do not stand side by side.
    const ids = after.map((b) => b.id);
    for (const id of removeBlocks) expect(ids).not.toContain(id);
    const kinds = after.map((b) => b.kind);
    for (let n = 1; n < kinds.length; n++)
      expect(kinds[n - 1] === 'rule' && kinds[n] === 'rule', kinds.join(',')).toBe(false);
    // What stays keeps its ids; the unsupported block is never dropped.
    expect(ids).toEqual(expect.arrayContaining(['ah0000001', 'ah0000009', 'ap0000009', 'au0000001']));
  });

  it('a planned document that still breaks a rule is refused before sending, with its block and why', () => {
    const body = ayullid();
    const bad = body.map((b) =>
      b.id === 'ap0000009' ? { ...b, content: [t('', { bold: true }), t('The Caliph rules.')] } : b,
    );
    // The normaliser tidies what a cut leaves (formatting on empty text, an emptied list)...
    const tidied = prepareEdit(body, [...bad, { id: 'al0000009', kind: 'bulletList', children: [] }]);
    expect(tidied.ok).toBe(true);
    if (tidied.ok) {
      expect(tidied.after.find((b) => b.id === 'ap0000009')!.content).toEqual([t('The Caliph rules.')]);
      expect(tidied.after.some((b) => b.id === 'al0000009')).toBe(false);
    }
    // ...and the check refuses what it cannot tidy (an empty table it may not take out), with the block and why.
    const emptied = [...body, { id: 'at0000009', kind: 'table', children: [] }];
    const refused = prepareEdit(body, emptied);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.blockId).toBe('at0000009');
      expect(refused.why).toMatch(
        /LegendKeeper would refuse it: .*container\.empty|holds at least one block/u,
      );
    }
  });

  it('tidyRuns: empty text goes, formatting on whitespace goes, neighbours merge, seams keep one space', () => {
    expect(
      tidyRuns([t('', { bold: true }), t(' ', { italic: true }), t('A'), t(' b'), t(' ', { bold: true })], {
        trim: true,
      }),
    ).toEqual([t('A b')]);
    expect(tidyRuns([t('Ruled by '), t('Ruqayya', { bold: true }), t('.')], { trim: false })).toEqual([
      t('Ruled by '),
      t('Ruqayya', { bold: true }),
      t('.'),
    ]);
  });
});

describe('I1.3: the Ayullid item list holds real items only', () => {
  // The removed text as the clean-up records it: each section's heading line, then its text.
  const removed = RETAINED.map(
    (h, n) => `${h}\nThe Ak-Orda account placed the founding in 2A ${400 + n}, under Emir Ruqayya ${n + 1}.`,
  ).join('\n');

  it('no heading’s words, nothing run across a heading and the text after it, no duplicates', () => {
    const items = uniqueItems(removed, { headings: RETAINED }).map((i) => i.text);
    for (const junk of [
      'Original Non-current Sources Retained',
      'Original Ak-Orda The',
      'History Legacy Source',
    ])
      expect(items).not.toContain(junk);
    expect(items.some((i) => /\n/u.test(i))).toBe(false);
    expect(items).toEqual(expect.arrayContaining(['Ak-Orda', '2A 400', '2A 407']));
    expect(new Set(items).size).toBe(items.length);
    // A figure inside a date is not an item of its own.
    expect(items).not.toContain('400');
  });

  it('the accounting asks only for those items', () => {
    const check = checkAccounting(removed, [], () => false, { headings: RETAINED });
    expect(check.ok).toBe(false);
    const asked = check.unaccounted.map((i) => i.text);
    expect(asked).not.toContain('Original Non-current Sources Retained');
    expect(asked).not.toContain('History Legacy Source');
    expect(asked).toEqual(expect.arrayContaining(['Ak-Orda']));
  });
});
