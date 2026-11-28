/**
 * R4 B10: the governance checks' false drift and near misses, on the real section texts of the pack's seed.
 *
 * False drift: a Markdown escape (`\[NAV\]`), curly for straight quotes (and the reverse), a trailing space, a no-break
 * space, a word joiner pasted with the text, a heading level the pack does not pin: none is a change of the words, so none
 * is reported. Each parsed section reads the same; the automation's managed paragraph is not "edited"; a pinned
 * section's words digest is the same, and the source status shows the section as `same`.
 *
 * Near misses: a heading or line one character or one word from the one expected is named ("did you mean …"), with the
 * expected text; several equally near are never guessed between; a real change of the words still counts.
 */
import { describe, expect, it } from 'vitest';
import { inspect, managedCode, paragraphText } from '../../src/automation/governance.js';
import { SWITCHABLE } from '../../src/automation/registry.js';
import type { ChangeRow, ParagraphRow } from '../../src/automation/store.js';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import { govText, nearExcerpt, nearMiss, oneApart } from '../../src/packs/govtext.js';
import { indexTagSectionText, parseIndexTagSection } from '../../src/packs/indextax/rules.js';
import {
  parseSection,
  sameVocabulary,
  spliceSection,
  type VocabularyLists,
} from '../../src/packs/reftypes/vocabulary.js';
import {
  headingKey,
  parseSupplementaryTags,
  pinnedSections,
  sectionBlocksOf,
} from '../../src/packs/sections.js';
import { samePin } from '../../src/packs/service.js';
import { SUPPLEMENTARY_SENTENCE } from '../sandbox/governance-blocks.js';

type Obj = Record<string, unknown>;
const RULES = ARKONA_PACK.rules;
const heading = (text: string, level = 2, id = `h-${text}`): Obj => ({
  id,
  kind: 'heading',
  level,
  content: [{ text }],
});
const para = (text: string, id = `p-${text.slice(0, 24)}`): Obj => ({
  id,
  kind: 'paragraph',
  content: [{ text }],
});

/**
 * What an editor or a paste does to a text without changing its words: brackets, parentheses and full stops escaped as
 * Markdown, the curly apostrophes straightened (and straight ones curled), a no-break space after each colon, a word
 * joiner, a trailing space.
 */
function mangle(s: string): string {
  return `${s
    .replace(/([[\]()])/g, '\\$1')
    .replace(/’/g, '\uE000')
    .replace(/'/g, '’')
    .replace(/\uE000/g, "'")
    .replace(/: /g, ':\u00A0')
    .replace(/ index/, '\u2060 index')} `;
}

/** The blocks with every paragraph's text mangled (headings as they are). */
const mangled = (blocks: readonly Obj[]): Obj[] =>
  blocks.map((b) =>
    b.kind === 'heading' || !Array.isArray(b.content)
      ? b
      : {
          ...b,
          content: (b.content as Obj[]).map((r) =>
            typeof r.text === 'string' ? { ...r, text: mangle(r.text) } : r,
          ),
        },
  );

describe('govText and nearMiss (R4 B10)', () => {
  it('folds escapes, quotes, no-break and invisible spaces and trailing spaces, and nothing else', () => {
    expect(govText('Navigation index (\\[NAV\\]):\u00A0Navigation\\.  ')).toBe(
      'Navigation index ([NAV]): Navigation.',
    );
    expect(govText('the subject’s “primary” tag')).toBe(`the subject's "primary" tag`);
    expect(govText('the subject’s tag', { quotes: false })).toBe('the subject’s tag');
    expect(govText('Bridge automation retag\\_correction:\u2060')).toBe(
      'Bridge automation retag_correction:',
    );
    // Case, wording and other punctuation still count.
    expect(govText('Character Index: Character.')).not.toBe(govText('Character index: Character.'));
    expect(govText('Character index; Character.')).not.toBe(govText('Character index: Character.'));
  });

  it('a near miss is one character or one word away, unique; one character is nearer than one word', () => {
    expect(nearMiss('Approved Supplementary Tags', ['Exact Tag Grammar', 'Approved Suplementary Tags'])).toBe(
      'Approved Suplementary Tags',
    );
    expect(
      nearMiss('Approved Supplementary Tags', ['Approved Supplemental Tags', 'Excluded Routine Tags']),
    ).toBe('Approved Supplemental Tags');
    // Several equally near: no guess.
    expect(nearMiss('Character index', ['Polity index', 'Culture index'])).toBeNull();
    // A character slip wins over the other kinds' labels, each a word away.
    expect(nearMiss('Character index', ['Polity index', 'Charater index', 'Culture index'])).toBe(
      'Charater index',
    );
    // An exact match is no miss; two words changed is no near miss.
    expect(nearMiss('Exact Tag Grammar', ['Exact Tag Grammar', 'Exact Tag Gramar'])).toBeNull();
    expect(nearMiss('Approved Supplementary Tags', ['Excluded Routine Tags'])).toBeNull();
    expect(oneApart('the canon guard is never bypassed', 'the canon guard is never skipped')).toBe(true);
    expect(oneApart('the canon guard is never bypassed', 'the lifecycle guard is always bypassed')).toBe(
      false,
    );
  });
});

describe('the Navigation and Subject Index Tags section (the seed’s text, R4 B10)', () => {
  const rules = RULES.indexTaxonomy!;
  const section = [heading(rules.section), ...indexTagSectionText(rules).map((t) => para(t))];
  const plain = parseIndexTagSection(section);

  it('reads the same with escapes, the other quotes, no-break spaces, a word joiner and trailing spaces', () => {
    expect(plain).toMatchObject({ ok: true, navTag: rules.navTag, narrativeGrammar: true });
    const m = mangled(section);
    expect((m[2]!.content as Obj[])[0]!.text).toBe(
      'Navigation\u2060 index \\(\\[NAV\\]\\):\u00A0Navigation. ',
    );
    expect(parseIndexTagSection(m)).toEqual(plain);
  });

  it('a line one character from a kind’s label: did you mean, with the expected form', () => {
    const typo = section.map((b) =>
      (b.content as Obj[])[0]!.text === 'Character index: Character.'
        ? para('Charater index: Character.')
        : b,
    );
    const r = parseIndexTagSection(typo);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toMatch(/does not state the tag of: character /);
    expect(r.reason).toContain(
      'did you mean the line “Charater index: Character.”? The expected form: “Character index: <tag>.”',
    );
  });

  it('a line that is simply gone names no other kind’s line as a near miss', () => {
    const gone = section.filter((b) => (b.content as Obj[])[0]!.text !== 'Character index: Character.');
    const r = parseIndexTagSection(gone);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).not.toMatch(/did you mean/);
  });
});

describe('the Approved Supplementary Tags sentence (the Tagging Standard’s words, R4 B10)', () => {
  const section = [heading(RULES.retag!.supplementary!.section), para(SUPPLEMENTARY_SENTENCE)];

  it('reads the same list with escapes, the other quotes, no-break spaces and trailing spaces', () => {
    const plain = parseSupplementaryTags(section);
    expect(plain).toMatchObject({ ok: true, tags: ['Cosmology', 'Chronology', 'Setting Framework'] });
    const m = mangled(section);
    expect((m[1]!.content as Obj[])[0]!.text).toMatch(/Grammar's provision .* \\\(author ruling/);
    expect(parseSupplementaryTags(m)).toEqual(plain);
  });

  it('“permited supplementary tags”: did you mean, with the expected words', () => {
    const r = parseSupplementaryTags([
      section[0]!,
      para(
        SUPPLEMENTARY_SENTENCE.replace(
          'as permitted supplementary tags on',
          'as permited supplementary tags on',
        ),
      ),
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.reason).toContain(
        'did you mean “permited supplementary tags”? The expected words: “permitted supplementary tags”',
      );
  });
});

describe('the Reference Type Vocabulary (the seed’s lists, as the bridge writes them, R4 B10)', () => {
  const rt = RULES.referenceTypes!;
  const lists: VocabularyLists = { rule: rt.rule, categories: rt.categories, specialist: rt.specialist };
  const spliced = spliceSection([heading(rt.under, 1)], rt.under, rt.section, lists);
  if (!spliced.ok) throw new Error(spliced.reason);

  it('reads the same vocabulary with escapes, the other quotes, no-break spaces and trailing spaces', () => {
    const plain = parseSection(sectionBlocksOf(spliced.blocks, rt.section));
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect(sameVocabulary(plain.vocabulary, lists)).toBe(true);
    const m = parseSection(sectionBlocksOf(mangled(spliced.blocks), rt.section));
    expect(m.ok, m.ok ? '' : m.reason).toBe(true);
    if (m.ok) expect(sameVocabulary(m.vocabulary, lists)).toBe(true);
  });

  it('a type renamed (one letter) is still a different vocabulary', () => {
    const first = lists.categories[0]!;
    const renamed: VocabularyLists = {
      ...lists,
      categories: [
        {
          ...first,
          types: [{ ...first.types[0]!, name: `${first.types[0]!.name}s` }, ...first.types.slice(1)],
        },
        ...lists.categories.slice(1),
      ],
    };
    expect(sameVocabulary(renamed, lists)).toBe(false);
  });
});

describe('the automation’s managed paragraph (its own words, R4 B10)', () => {
  const entry = SWITCHABLE.find((e) => e.code === 'retag_correction')!;
  const changes: ChangeRow[] = [
    {
      id: 1,
      projectId: 'p',
      code: entry.code,
      from: 'off',
      to: 'propose',
      principal: 'owner',
      at: Date.UTC(2026, 10, 24),
      reason: null,
      governanceJobId: null,
      governanceState: 'written',
    },
  ];
  const text = paragraphText(entry, changes);
  const row: ParagraphRow = {
    projectId: 'p',
    code: entry.code,
    resourceId: 'r',
    documentId: 'd',
    blockId: 'auto0001',
    text,
    jobId: null,
    updatedAt: 0,
  };
  const o = { heading: RULES.automation!.section, sweepMarker: RULES.automation!.sweepMarker };
  const doc = (t: string, id = 'auto0001') => [
    heading(RULES.automation!.section),
    para(
      'Assign Block IDs Sweep (owner approval, 17 November 2026): enabling it is the activation.',
      'sweep001',
    ),
    para(t, id),
  ];

  it('the bridge’s text with escapes (the marker’s underscore), the other quotes and stray spaces: no edit', () => {
    const m = mangle(text).replace('retag_correction', 'retag\\_correction');
    expect(m).not.toBe(text);
    expect(managedCode(para(m))).toBe('retag_correction');
    expect(inspect(doc(m), [row], o)).toEqual({ found: true, problems: [] });
  });

  it('one word changed: edited, and did you mean the bridge’s words, the page’s beside them', () => {
    const edited = text.replace(
      'pauses the code for the owner’s review',
      'halts the code for the owner’s review',
    );
    const [p] = inspect(doc(edited), [row], o).problems;
    expect(p).toMatchObject({ code: 'retag_correction', state: 'edited' });
    expect(p!.didYouMean?.expected).toMatch(/…a change a guard refuses pauses the code for the owner's…/);
    expect(p!.didYouMean?.found).toMatch(/…a change a guard refuses halts the code for the owner's…/);
  });

  it('two words changed: edited, with no near miss to name', () => {
    const edited = text.replace(
      'pauses the code for the owner’s review',
      'halts the run for the owner’s review',
    );
    const [p] = inspect(doc(edited), [row], o).problems;
    expect(p).toMatchObject({ state: 'edited' });
    expect(p!.didYouMean).toBeUndefined();
  });

  it('the marker mistyped (the paragraph no longer the bridge’s): missing, and did you mean that paragraph', () => {
    const typo = text.replace('Bridge automation retag_correction:', 'Bridge automaton retag_correction:');
    const [p] = inspect(doc(typo, 'other001'), [row], o).problems;
    expect(p).toMatchObject({ code: 'retag_correction', state: 'missing' });
    expect(p!.didYouMean).toEqual({
      expected: 'Bridge automation retag_correction:',
      found: 'Bridge automaton retag_correction:',
    });
  });

  it('nearExcerpt quotes the words around the difference', () => {
    expect(
      nearExcerpt(
        'one two three four five six seven eight nine ten',
        'one two three four five SIX seven eight nine ten',
        2,
      ),
    ).toEqual({
      expected: '…four five SIX seven eight…',
      found: '…four five six seven eight…',
    });
  });
});

describe('a pinned section’s words (R4 B10)', () => {
  const sup = RULES.retag!.supplementary!.section;
  const doc = (o: { level?: number; text?: string; runs?: Obj[]; heading?: string } = {}) => [
    heading('Controlled Native Tagging Standard', 1, 'top00001'),
    heading('Exact Tag Grammar', 2, 'gram0001'),
    para('The grammar.', 'gram0002'),
    heading(o.heading ?? sup, o.level ?? 2, 'supp0001'),
    { id: 'supp0002', kind: 'paragraph', content: o.runs ?? [{ text: o.text ?? SUPPLEMENTARY_SENTENCE }] },
    heading('Navigation and Subject Index Tags', 2, 'navi0001'),
  ];
  const at = (blocks: Obj[]) => pinnedSections(blocks, [sup])[0]!;
  const base = at(doc());

  it('escapes, quotes, stray spaces, a heading level, other block ids, a run split in two: the same words', () => {
    const same = [
      at(mangled(doc())),
      at(doc({ level: 3 })),
      at(doc().map((b) => ({ ...b, id: `${b.id as string}x` }))),
      at(
        doc({
          runs: [
            { text: SUPPLEMENTARY_SENTENCE.slice(0, 40) },
            { text: `${SUPPLEMENTARY_SENTENCE.slice(40)}  ` },
          ],
        }),
      ),
    ];
    for (const s of same) {
      expect(s.digest).not.toBe(base.digest);
      expect(s.textDigest).toBe(base.textDigest);
      expect(samePin({ heading: sup, digest: base.digest!, textDigest: base.textDigest! }, s)).toBe(true);
      // An approval made before R4 recorded no words digest: it compares the blocks alone.
      expect(samePin({ heading: sup, digest: base.digest! }, s)).toBe(false);
    }
  });

  it('a word, a mark or a list changed: different words', () => {
    const changed = [
      at(doc({ text: SUPPLEMENTARY_SENTENCE.replace('Setting Framework', 'Setting Frameworks') })),
      at(
        doc({
          runs: [
            { text: SUPPLEMENTARY_SENTENCE.slice(0, 40) },
            { text: SUPPLEMENTARY_SENTENCE.slice(40), bold: true },
          ],
        }),
      ),
    ];
    for (const s of changed) {
      expect(s.textDigest).not.toBe(base.textDigest);
      expect(samePin({ heading: sup, digest: base.digest!, textDigest: base.textDigest! }, s)).toBe(false);
    }
  });

  it('a heading one character or one word from the pin: did you mean', () => {
    expect(at(doc({ heading: 'Approved Suplementary Tags' }))).toMatchObject({
      found: null,
      digest: null,
      didYouMean: 'Approved Suplementary Tags',
    });
    expect(at(doc({ heading: 'Approved Supplemental Tags' })).didYouMean).toBe('Approved Supplemental Tags');
    expect(at(doc({ heading: 'Permitted Tags' })).didYouMean).toBeUndefined();
    expect(headingKey('Approved Suplementary Tags')).not.toBe(headingKey(sup));
  });
});
