/**
 * C1.1 (ADR 0099): the pure rules beside the shared editor. The clean-up's detection as the owner corrected it
 * (addendum 11 and the mid-turn note on "rewrite"), Remove's negated clause (part 4), placeholder names (addendum 8),
 * offices several people hold (addendum 9), and Edit and apply's Markdown round trip.
 */
import { describe, expect, it } from 'vitest';
import type { TextUnit } from '../../src/appraisal/extract.js';
import { detectPage, exclusionKey } from '../../src/cleanup/detect.js';
import {
  CLEANUP_AMBIGUOUS_PATTERNS,
  CLEANUP_IN_WORLD_CONTEXT,
  CLEANUP_RESUMES_HEADING,
  CLEANUP_RETAINED_HEADING,
  CLEANUP_RETAINED_RUN_ON,
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
  isSharedOffice,
} from '../../src/config/canon-defaults.js';
import { isPlaceholderName, nameValuePredicate } from '../../src/consistency/service.js';
import { identityIndex, resolveIdentity } from '../../src/inconsistencies/evidence.js';
import { negatedClauseSpan, withoutNegatedClause } from '../../src/inconsistencies/retired.js';
import { editableInline, runsFromEditable } from '../../src/markdown/index.js';

const re = (xs: readonly string[]) => xs.map((x) => new RegExp(x, 'iu'));
const base = {
  headings: re(DEFAULT_CLEANUP_HEADING_PATTERNS),
  phrases: re(DEFAULT_CLEANUP_PHRASE_PATTERNS),
  ambiguous: re(CLEANUP_AMBIGUOUS_PATTERNS),
  inWorld: re(CLEANUP_IN_WORLD_CONTEXT),
  retained: new RegExp(CLEANUP_RETAINED_HEADING, 'iu'),
  resumes: new RegExp(CLEANUP_RESUMES_HEADING, 'iu'),
  runOn: new RegExp(CLEANUP_RETAINED_RUN_ON, 'iu'),
};
let n = 0;
const h = (text: string, section: string): TextUnit => ({
  unit: 'heading',
  text,
  documentId: 'doc1',
  blockId: `b${++n}`,
  field: null,
  section,
});
const p = (text: string, section: string | null): TextUnit => ({
  unit: 'text',
  text,
  documentId: 'doc1',
  blockId: `b${++n}`,
  field: null,
  section,
});

describe('clean-up detection (addendum 11)', () => {
  it('never a bare “Provenance” heading used in-world; the provenance of the text is still found', () => {
    const units = [
      h('Provenance Magic', 'Provenance Magic'),
      p('Provenance magic reads where a thing was made.', 'Provenance Magic'),
      h('Provenance', 'Provenance'),
      p('The Sabran race’s provenance lies in the eastern salt flats.', 'Provenance'),
      h('Visual Provenance', 'Visual Provenance'),
      p('Their banners show a crane.', 'Visual Provenance'),
      h('Design provenance', 'Design provenance'),
      p('This page was drafted from the 2024 notes.', 'Design provenance'),
    ];
    const found = detectPage('pg', units, base);
    expect(found.map((f) => f.heading)).toEqual(['Design provenance']);
  });

  it('“rewrite” is in-world where the passage or its section names Yue Bailu; ambiguous anywhere else', () => {
    const units = [
      h('The Spark', 'The Spark'),
      p('Yue Bailu walked into the archive at dawn.', 'The Spark'),
      p('After the rewrite, the river had always run west.', 'The Spark'),
      h('Notes', 'Notes'),
      p('The pre-rewrite text placed the river in the east.', 'Notes'),
      h('Pre-rewrite account', 'Pre-rewrite account'),
      p('Yue Bailu’s rewriting left the older river in no one’s memory.', 'Pre-rewrite account'),
    ];
    const found = detectPage('pg', units, base);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'sentence', ambiguous: true, matched: 'pre-rewrite' });
  });

  it('“author-facing” always marks design material, in a heading or a sentence', () => {
    const units = [
      h('Author-facing notes', 'Author-facing notes'),
      p('Keep the river ambiguous.', 'Author-facing notes'),
      h('Geography', 'Geography'),
      p('The river runs west. This is author-facing guidance for later drafts.', 'Geography'),
    ];
    const found = detectPage('pg', units, base);
    expect(found.map((f) => f.kind)).toEqual(['section', 'sentence']);
    expect(found[1]!.text).toBe('This is author-facing guidance for later drafts.');
  });

  it('finds the headings it missed: Archived National Detail, Original National Archive, Retired …', () => {
    const units = [
      h('Archived National Detail - Trade', 'Archived National Detail - Trade'),
      p('Salt was taxed at a tenth.', 'Archived National Detail - Trade'),
      h('Original National Archive - Founding', 'Original National Archive - Founding'),
      p('The city was founded by twelve clans.', 'Original National Archive - Founding'),
      h('Retired Lineage', 'Retired Lineage'),
      p('The old line ran through Qasim.', 'Retired Lineage'),
      h('A Retired General', 'A Retired General'),
      p('He keeps bees now.', 'A Retired General'),
    ];
    expect(detectPage('pg', units, base).map((f) => f.heading)).toEqual([
      'Archived National Detail - Trade',
      'Original National Archive - Founding',
      'Retired Lineage',
    ]);
  });

  it('the sections after a retained account’s heading, while they are of its kind', () => {
    const units = [
      h('Dhu-Qar', 'Dhu-Qar'),
      h('Retained account', 'Dhu-Qar > Retained account'),
      p('This account is kept for appraisal.', 'Dhu-Qar > Retained account'),
      h('Late Second-Age State', 'Dhu-Qar > Late Second-Age State'),
      p('The state paid tribute to the Caliphate.', 'Dhu-Qar > Late Second-Age State'),
      h('Bagh-e-Sitar Alchemical Inheritance', 'Dhu-Qar > Bagh-e-Sitar Alchemical Inheritance'),
      p('The alchemists kept the gardens.', 'Dhu-Qar > Bagh-e-Sitar Alchemical Inheritance'),
      h('Current administration', 'Dhu-Qar > Current administration'),
      p('A council of five governs.', 'Dhu-Qar > Current administration'),
      h('Trade', 'Dhu-Qar > Trade'),
      p('Dates and salt.', 'Dhu-Qar > Trade'),
    ];
    const found = detectPage('pg', units, base);
    // I1.4 (ADR 0103, part 7): only the "Late … State" form runs on; "Bagh-e-Sitar Alchemical Inheritance", the first
    // other heading, ends the run (before I1.4 it ran on to "Current administration").
    expect(found.map((f) => f.heading)).toEqual(['Retained account', 'Late Second-Age State']);
    expect(found[1]!.phrase).toMatch(/after the retained account/);
  });

  it('the owner’s new phrases', () => {
    const units = [
      p('This date supersedes the old reckoning of the founding.', null),
      p('The discarded draft named another heir.', null),
      p('The term “ashen” is retired for this people.', null),
      p('The removed paragraph gave a second capital.', null),
      p('The discarded spears lay in the river.', null),
    ];
    // The owner asked for "the discarded": an in-world use is found too, and "Not design history" excludes it.
    expect(detectPage('pg', units, base)).toHaveLength(5);
  });

  it('“Not design history” excludes the matched words', () => {
    const units = [p('The discarded spears lay in the river.', null), p('The removed paragraph went.', null)];
    const excluded = new Set([exclusionKey('The  discarded')]);
    const found = detectPage('pg', units, { ...base, excluded: (m) => excluded.has(m) });
    expect(found.map((f) => f.matched)).toEqual(['The removed']);
  });
});

describe('Remove: the negated clause (part 4)', () => {
  it('takes out the negated clause when the rest stands, else the sentence', () => {
    expect(withoutNegatedClause('Her hair is copper-auburn, not blonde.', 'blonde')).toBe(
      'Her hair is copper-auburn.',
    );
    expect(withoutNegatedClause('Her hair is copper-auburn rather than blonde, and long.', 'blonde')).toBe(
      'Her hair is copper-auburn, and long.',
    );
    expect(withoutNegatedClause('Her hair, never blonde, is long.', 'blonde')).toBe('Her hair is long.');
    expect(withoutNegatedClause('She was never blonde.', 'blonde')).toBe('');
    expect(withoutNegatedClause('Her hair is not blonde.', 'blonde')).toBe('');
    const s = 'Her hair is copper-auburn, not blonde.';
    const { start, end } = negatedClauseSpan(s, 'blonde');
    expect(s.slice(start, end)).toBe(', not blonde');
  });
});

describe('placeholder names (addendum 8)', () => {
  it('are never a name or an alias', () => {
    for (const v of [
      'Undefined',
      'None established',
      'None given',
      'None',
      'Not established',
      'Not yet established',
      'N/A',
      'n / a',
      'TBD',
    ])
      expect(isPlaceholderName(v), v).toBe(true);
    for (const v of ['Nonna Halvard', 'Undine', 'Nate', 'Mehrana al-Khalid'])
      expect(isPlaceholderName(v), v).toBe(false);
    const usable = nameValuePredicate(() => true, new Set());
    expect(usable('None established')).toBe(false);
    expect(usable('Leyla al-Azraq')).toBe(true);
  });
});

describe('offices several people hold (addendum 9)', () => {
  it('never resolve to one person, even when only one sidebar lists them; a titled alias still names its person', () => {
    expect(isSharedOffice('Hanimsultan')).toBe(true);
    expect(isSharedOffice('the Valide Sultan')).toBe(true);
    expect(isSharedOffice('Leyla al-Azraq')).toBe(false);
    const leyla = {
      identity: { id: 'leyla', name: 'Leyla al-Azraq' },
      subject: 'Leyla al-Azraq',
      names: {
        full: ['Leyla al-Azraq'],
        aliases: ['Hanimsultan', 'Valide Sultan Leyla'],
        given: 'Leyla',
        surname: null,
      },
    };
    const w = {
      characters: [leyla],
      continuityOf: () => 'Main CANON',
      nameValue: (v: string) => v.trim() !== '',
      compiled: { words: { titles: new Set<string>() } },
      byIdentity: new Map([['leyla', leyla]]),
      names: new Map(),
    };
    const index = identityIndex(w as never, []);
    expect(resolveIdentity(index, 'Hanimsultan')).toEqual([]);
    expect(resolveIdentity(index, 'Leyla al-Azraq').map((x) => x.subjectKey)).toEqual(['page:leyla']);
    // "Valide Sultan Leyla": the person inside the titled alias.
    expect(resolveIdentity(index, 'Leyla').map((x) => x.via)).toEqual(['title']);
  });
});

describe('Edit and apply’s Markdown (round trip)', () => {
  const runs = [
    { text: 'On ' },
    { text: 'Isar 30th, 4A 527', bold: true },
    { text: ', ' },
    { mention: { resourceId: 'r1', text: 'Mehrana al-Khalid' } },
    { text: ' rode out' },
    { break: true },
    { text: 'with ' },
    { text: 'her guard', italic: true },
    { text: ' and ' },
    { icon: { id: 'crown' } },
    { text: ' the banner.' },
  ];
  it('shows mentions as [[Name]] and an unwritable piece as a token, and reads them back unchanged', () => {
    const e = editableInline(runs);
    expect(e.markdown).toContain('**Isar 30th, 4A 527**');
    expect(e.markdown).toContain('[[Mehrana al-Khalid]]');
    expect(e.markdown).toContain('*her guard*');
    expect(e.markdown).toMatch(/⟦keep 1⟧/u);
    const back = runsFromEditable(e.markdown, runs);
    expect('runs' in back && back.runs).toEqual(runs);
  });
  it('refuses a text that drops a token: the piece is never dropped', () => {
    const e = editableInline(runs);
    const back = runsFromEditable(e.markdown.replace('⟦keep 1⟧', ''), runs);
    expect('why' in back && back.why).toMatch(/never dropped/);
  });
  it('an edit keeps the mention object as it was', () => {
    const e = editableInline(runs);
    const back = runsFromEditable(e.markdown.replace('4A 527', '4A 528'), runs);
    expect('runs' in back).toBe(true);
    if ('runs' in back) {
      expect(back.runs).toContainEqual({ text: 'Isar 30th, 4A 528', bold: true });
      expect(back.runs).toContainEqual({ mention: { resourceId: 'r1', text: 'Mehrana al-Khalid' } });
    }
  });
});
