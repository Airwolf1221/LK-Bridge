/**
 * W2b (ADR 0108), amendments A and B of 12 December 2026, on a Mehrana-shaped world: a Personality & Lifestyle page
 * whose Subject carries a descriptor, regnal-numbered pages whose Subjects are her aliases, aliases with bracketed
 * notes, and the owner's identity ruling that makes two incarnations of one person. Nothing infers incarnations: without
 * the ruling she is one entity with no second incarnation, and listed as a candidate.
 */
import { describe, expect, it } from 'vitest';
import { runImport } from '../../../src/wiki/import/importer.js';
import { summarise, type ImportReport } from '../../../src/wiki/import/report.js';
import { parseAliases, subjectName, type OwnerRuling } from '../../../src/wiki/import/rulings.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, type PageSpec } from './fixture.js';

const WIKI = 'arkona';
const t = (text: string) => ({ text });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
const p = (id: string, text: string) => ({ id, kind: 'paragraph', content: [t(text)] });

const page = (
  id: string,
  parentId: string,
  name: string,
  rt: string,
  subject: string,
  more: unknown[] = [],
): PageSpec => ({
  id,
  parentId,
  name,
  rows: [row('a', 'Reference Type', t(rt)), row('b', 'Subject', t(subject)), ...more],
  docs: [{ id: `d-${id}`, name: 'Main', blocks: [p(`${id}1`, `${name} text.`)] }],
});

function specs(): PageSpec[] {
  return [
    { id: 'root', parentId: null, name: 'AI REPOSITORY' },
    { id: 'chars', parentId: 'root', name: '[INDEX] Characters' },
    { id: 'mehrana', parentId: 'chars', name: '[INDEX] Mehrana al-Khalid' },
    page(
      'core',
      'mehrana',
      '[BSRC] Mehrana al-Khalid - Character Core',
      'Character Core',
      'Mehrana al-Khalid',
      [
        row('c', 'Canonical Display Name', t('Mehrana al-Khalid')),
        row(
          'd',
          'Aliases',
          t(
            'Mehrana I al-Khalid (retrospective first regnal name); Mehrana II al-Khalid (second regnal name)',
          ),
        ),
      ],
    ),
    page(
      'pl',
      'mehrana',
      '[BSRC] Mehrana al-Khalid - Personality & Lifestyle',
      'Character Personality & Lifestyle Reference',
      'Mehrana al-Khalid — enduring personality and later-life individual development',
    ),
    page(
      'm1bio',
      'mehrana',
      '[BSRC] Mehrana I al-Khalid - Biography',
      'Character Biography',
      'Mehrana I al-Khalid',
      [row('c', 'Naming Culture', t('Ulkuni'))],
    ),
    page(
      'm2bio',
      'mehrana',
      '[BSRC] Mehrana II al-Khalid - Biography',
      'Character Biography',
      'Mehrana II al-Khalid',
      [row('c', 'Naming Culture', t('Azraqi'))],
    ),
    page(
      'first',
      'mehrana',
      '[BSRC] Mehrana al-Khalid - First Incarnation Historical Reference',
      'Character Biography',
      'Mehrana al-Khalid: her first incarnation',
    ),
    page(
      'cont',
      'mehrana',
      '[BSRC] Mehrana al-Khalid - Reincarnational Continuity',
      'Character Biography',
      'Mehrana al-Khalid (across both lives)',
    ),
    { id: 'yasmin', parentId: 'chars', name: '[INDEX] Yasmin al-Rashid' },
    page(
      'ycore',
      'yasmin',
      '[BSRC] Yasmin al-Rashid - Character Core',
      'Character Core',
      'Yasmin al-Rashid',
      [row('c', 'Aliases', t('Yasmin of the Reeds; Queen Yasmin (styled so in 5A, no regnal numeral)'))],
    ),
    { id: 'darius', parentId: 'chars', name: '[INDEX] Darius al-Fars' },
    page('dcore', 'darius', '[BSRC] Darius al-Fars - Character Core', 'Character Core', 'Darius al-Fars'),
    page('d2', 'darius', '[BSRC] Darius II al-Fars - Biography', 'Character Biography', 'Darius al-Fars'),
    // A likely split (listed, never merged): “Darius” beside “Darius al-Fars”.
    page('dsolo', 'chars', '[BSRC] Darius - Character Core', 'Character Core', 'Darius'),
  ];
}

const RULES = {
  referenceTypes: {
    categories: [
      {
        category: 'Character',
        types: [
          { name: 'Character Core', role: 'Character Core' },
          { name: 'Character Biography', role: 'Biography' },
          { name: 'Character Personality & Lifestyle Reference', role: 'Personality & Lifestyle' },
        ],
      },
    ],
  },
  consistency: { present: '5A 931', approxMargin: 5 },
};

export const MEHRANA_RULING: OwnerRuling = {
  kind: 'identity',
  key: 'mehrana-al-khalid',
  words:
    'Mehrana al-Khalid is one person with two incarnations: Mehrana al-Ulkun, the Founder al-Khalid, and Mehrana al-Azraq, born 4A 492.',
  decidedOn: '2026-12-12',
  person: {
    name: 'Mehrana al-Khalid',
    pages: [
      'Mehrana al-Khalid - Character Core',
      'Mehrana al-Khalid - Personality & Lifestyle',
      'Mehrana al-Khalid - Reincarnational Continuity',
      'Mehrana al-Khalid - Character Art',
    ],
  },
  incarnations: [
    {
      name: 'Mehrana al-Ulkun',
      aliases: ['Founder al-Khalid'],
      pages: ['Mehrana I al-Khalid - *', 'Mehrana al-Khalid - First Incarnation Historical Reference'],
    },
    { name: 'Mehrana al-Azraq', born: '4A 492', pages: ['Mehrana II al-Khalid - *'] },
  ],
};

async function imported(rulings?: OwnerRuling[]): Promise<{ svc: WikiService; r: ImportReport }> {
  const f = buildFixture({ specs: specs(), rules: RULES });
  const svc = WikiService.open(':memory:');
  const r = await runImport(svc, new BridgeReader(f.db), f.world, {
    wiki: WIKI,
    ...(rulings ? { rulings } : {}),
  });
  return { svc, r };
}

const docNames = (svc: WikiService, uid: string) =>
  svc
    .entity(WIKI, uid)
    .documents.map((d) => d.name)
    .sort();

describe('names (amendment A)', () => {
  it('drops a Subject’s descriptor after a dash, a colon or a bracket, never a hyphen in a name', () => {
    expect(
      subjectName('Mehrana al-Khalid — enduring personality and later-life individual development'),
    ).toBe('Mehrana al-Khalid');
    expect(subjectName('Mehrana al-Khalid – notes')).toBe('Mehrana al-Khalid');
    expect(subjectName('Mehrana al-Khalid: her first incarnation')).toBe('Mehrana al-Khalid');
    expect(subjectName('Mehrana al-Khalid (across both lives)')).toBe('Mehrana al-Khalid');
    expect(subjectName('Mehrana I al-Khalid')).toBe('Mehrana I al-Khalid');
  });

  it('splits aliases on top-level separators only, a bracketed note a note on its name', () => {
    expect(
      parseAliases(
        'Mehrana I al-Khalid (retrospective first regnal name); Mehrana II al-Khalid (second regnal name)',
      ),
    ).toEqual([
      { name: 'Mehrana I al-Khalid', note: 'retrospective first regnal name' },
      { name: 'Mehrana II al-Khalid', note: 'second regnal name' },
    ]);
    expect(parseAliases('Yasmin of the Reeds; Queen Yasmin (styled so in 5A, no regnal numeral)')).toEqual([
      { name: 'Yasmin of the Reeds', note: null },
      { name: 'Queen Yasmin', note: 'styled so in 5A, no regnal numeral' },
    ]);
  });
});

describe('Mehrana without a ruling', () => {
  it('is one entity: the descriptive Subject and the regnal-numbered pages join her, and no incarnation is inferred', async () => {
    const { svc, r } = await imported();
    expect(r.failures).toEqual([]);
    const all = svc.db
      .prepare(
        "SELECT display_name FROM entities WHERE type_key = 'character' AND deleted = 0 ORDER BY display_name",
      )
      .all() as { display_name: string }[];
    expect(all.map((x) => x.display_name)).toEqual([
      'Darius',
      'Darius al-Fars',
      'Mehrana al-Khalid',
      'Yasmin al-Rashid',
    ]);
    // The pages W2a.2's whole-string comparison split from her, each with how it was joined again.
    expect(r.grouping.rejoined.map((x) => x.page)).toEqual([
      '[BSRC] Mehrana al-Khalid - First Incarnation Historical Reference',
      '[BSRC] Mehrana al-Khalid - Personality & Lifestyle',
      '[BSRC] Mehrana al-Khalid - Reincarnational Continuity',
      '[BSRC] Mehrana I al-Khalid - Biography',
      '[BSRC] Mehrana II al-Khalid - Biography',
    ]);
    expect(r.grouping.likelySplits).toEqual([
      {
        type: 'character',
        names: ['Darius', 'Darius al-Fars'],
        why: 'one name is the other’s with more words after it',
      },
    ]);
    const m = svc.entity(WIKI, 'Mehrana al-Khalid');
    // Only the first life the person is made with.
    expect(m.incarnations).toHaveLength(1);
    expect(docNames(svc, m.uid)).toHaveLength(6);
    // Her aliases are two names with their notes, and nothing like “second regnal name)”.
    const aliases = svc.db
      .prepare(
        "SELECT f.value_text, f.note FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'alias' AND f.deleted = 0 ORDER BY f.value_text",
      )
      .all(m.uid) as { value_text: string; note: string }[];
    expect(aliases.map((a) => a.value_text)).toEqual(['Mehrana I al-Khalid', 'Mehrana II al-Khalid']);
    expect(aliases[0]!.note).toContain('retrospective first regnal name');
    // Yasmin's note is not an alias.
    const y = svc.db
      .prepare(
        "SELECT f.value_text FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.display_name = 'Yasmin al-Rashid' AND f.property = 'alias' AND f.deleted = 0 ORDER BY 1",
      )
      .all() as { value_text: string }[];
    expect(y.map((a) => a.value_text)).toEqual(['Queen Yasmin', 'Yasmin of the Reeds']);
    // She and Darius are listed as candidates for a ruling; no ruling is made.
    expect(r.identity.candidates.map((c) => c.subject).sort()).toEqual([
      'Darius al-Fars',
      'Mehrana al-Khalid',
    ]);
    expect(r.identity.rulings).toEqual([]);
    // The printed summary names them.
    const text = summarise(r);
    expect(text).toContain(
      '  - [BSRC] Mehrana II al-Khalid - Biography → Mehrana al-Khalid (Subject “Mehrana II al-Khalid”: ',
    );
    expect(text).toContain('Likely splits (1; never merged, for the owner):');
    expect(text).toContain('  - character: Darius / Darius al-Fars');
    expect(text).toContain("candidates for an owner's ruling, never inferred");
  });
});

describe('Mehrana with the owner’s identity ruling (amendment B)', () => {
  it('makes one person with two incarnations, each page’s documents on the person or its incarnation', async () => {
    const { svc, r } = await imported([MEHRANA_RULING]);
    expect(r.failures).toEqual([]);
    const m = svc.entity(WIKI, 'Mehrana al-Khalid');
    expect(m.type).toBe('character');
    expect(m.incarnations.map((i) => i.name)).toEqual(['Mehrana al-Ulkun', 'Mehrana al-Azraq']);
    expect(docNames(svc, m.uid)).toEqual([
      'Character Core',
      'Personality & Lifestyle',
      'Reincarnational Continuity',
    ]);
    expect(docNames(svc, m.incarnations[0]!.uid)).toHaveLength(2);
    expect(docNames(svc, m.incarnations[1]!.uid)).toHaveLength(1);
    const ruling = r.identity.rulings[0]!;
    expect(ruling).toMatchObject({ ruling: 'mehrana-al-khalid', applied: true, merged: [] });
    // The Character Art page is not in this world: the ruling says so.
    expect(ruling.unmatched).toEqual(['Mehrana al-Khalid - Character Art']);
    expect(ruling.incarnations[1]).toEqual({
      name: 'Mehrana al-Azraq',
      pages: ['[BSRC] Mehrana II al-Khalid - Biography'],
    });
    // The ruling is a record with the owner's words; her second incarnation's birth and her first's alias cite it.
    const rec = svc.db
      .prepare('SELECT uid, words, decided_on FROM rulings WHERE summary LIKE ?')
      .get('Mehrana al-Khalid:%') as {
      uid: string;
      words: string;
      decided_on: string;
    };
    expect(rec.words).toBe(MEHRANA_RULING.words);
    const cites = (uid: string, property: string) =>
      svc.db
        .prepare(
          'SELECT f.value_text, f.value_date, f.rulings FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = ? AND f.deleted = 0',
        )
        .all(uid, property) as { value_text: string | null; value_date: string | null; rulings: string }[];
    const born = cites(m.incarnations[1]!.uid, 'born');
    expect(born).toHaveLength(1);
    expect(JSON.parse(born[0]!.value_date!)).toMatchObject({ kind: 'year' });
    expect(JSON.parse(born[0]!.rulings)).toEqual([rec.uid]);
    expect(cites(m.uid, 'alias').map((a) => a.value_text)).toContain('Founder al-Khalid');
    // Each incarnation's culture is its own.
    expect(cites(m.incarnations[0]!.uid, 'culture').map((c) => c.value_text)).toEqual(['Ulkuni']);
    expect(cites(m.incarnations[1]!.uid, 'culture').map((c) => c.value_text)).toEqual(['Azraqi']);
    // Darius is still a candidate; Mehrana, ruled, is not.
    expect(r.identity.candidates.map((c) => c.subject)).toEqual(['Darius al-Fars']);
  });

  it('obeys the recorded ruling on a later run without the file, and changes nothing', async () => {
    const f = buildFixture({ specs: specs(), rules: RULES });
    const svc = WikiService.open(':memory:');
    await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, rulings: [MEHRANA_RULING] });
    const again = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    expect(again.revisions).toBe(0);
    expect(svc.entity(WIKI, 'Mehrana al-Khalid').incarnations).toHaveLength(2);
  });
});

describe('Unresolved Material (amendment D)', () => {
  const h = (id: string, level: number, text: string) => ({ id, kind: 'heading', level, content: [t(text)] });
  const li = (id: string, text: string, nested?: string) => ({
    id,
    kind: 'listItem',
    children: [
      p(`${id}p`, text),
      ...(nested
        ? [
            {
              id: `${id}n`,
              kind: 'bulletList',
              children: [{ id: `${id}ni`, kind: 'listItem', children: [p(`${id}np`, nested)] }],
            },
          ]
        : []),
    ],
  });
  const withSections = (): PageSpec[] =>
    specs().map((s) =>
      s.id === 'pl'
        ? {
            ...s,
            docs: [
              {
                id: 'd-pl',
                name: 'Main',
                blocks: [
                  p('pl1', 'She is patient.'),
                  h('plh', 2, 'Unresolved Material'),
                  {
                    id: 'pll',
                    kind: 'bulletList',
                    children: [
                      li('q1', 'Whether her patience survived the second life.'),
                      li('q2', 'What she called the Founder’s sword', 'Possibly “Ulkun’s Tooth”.'),
                    ],
                  },
                  p('plx', 'A paragraph beside the list is not an item.'),
                  h('plh2', 2, 'Sources'),
                  p('pls', 'Not a question.'),
                ],
              },
            ],
          }
        : s.id === 'm2bio'
          ? {
              ...s,
              docs: [
                {
                  id: 'd-m2bio',
                  name: 'Main',
                  blocks: [
                    h('m2h', 1, 'Unresolved material'),
                    p('m2q1', 'The year of her second coronation.'),
                    h('m2sub', 3, 'A subheading inside the section'),
                    p('m2q2', 'Who stood regent in her minority.'),
                  ],
                },
              ],
            }
          : s,
    );
  const questions = (svc: WikiService) =>
    svc.db
      .prepare(
        `SELECT q.text, q.kind, q.state, e.uid AS item, (SELECT COUNT(*) FROM question_items x WHERE x.question_id = q.id AND x.item_kind = 'fact') AS facts
           FROM questions q JOIN question_items i ON i.question_id = q.id AND i.item_kind = 'entity'
           JOIN entities e ON e.id = i.item_id ORDER BY q.id`,
      )
      .all() as { text: string; kind: string; state: string; item: string; facts: number }[];

  it('imports each item as an open question on the page’s entity (or its incarnation), worded as written', async () => {
    const f = buildFixture({ specs: withSections(), rules: RULES });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, {
      wiki: WIKI,
      rulings: [MEHRANA_RULING],
    });
    const m = svc.entity(WIKI, 'Mehrana al-Khalid');
    expect(questions(svc)).toEqual([
      {
        text: 'Whether her patience survived the second life.',
        kind: 'open',
        state: 'open',
        item: m.uid,
        facts: 0,
      },
      {
        text: 'What she called the Founder’s sword\nPossibly “Ulkun’s Tooth”.',
        kind: 'open',
        state: 'open',
        item: m.uid,
        facts: 0,
      },
      // No list in the section: each paragraph is an item, and a lower heading does not end the section.
      {
        text: 'The year of her second coronation.',
        kind: 'open',
        state: 'open',
        item: m.incarnations[1]!.uid,
        facts: 0,
      },
      {
        text: 'Who stood regent in her minority.',
        kind: 'open',
        state: 'open',
        item: m.incarnations[1]!.uid,
        facts: 0,
      },
    ]);
    expect(r.questions.created).toBe(4);
    expect(r.questions.pages).toEqual([
      { page: '[BSRC] Mehrana al-Khalid - Personality & Lifestyle', count: 2 },
      { page: '[BSRC] Mehrana II al-Khalid - Biography', count: 2 },
    ]);
    // The words stay in the page too: the section's blocks are not dropped.
    expect(
      svc.db
        .prepare('SELECT COUNT(*) AS n FROM blocks_fts WHERE blocks_fts MATCH \'"regent in her minority"\'')
        .get(),
    ).toEqual({ n: 1 });
    // A re-run creates none again, and a question answered meanwhile is left answered.
    const q = svc.db.prepare('SELECT uid FROM questions ORDER BY id LIMIT 1').get() as { uid: string };
    svc.edit(WIKI, { author: 'owner' }, [{ op: 'answer_question', question: q.uid, answer: 'It did.' }]);
    const again = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    expect(again.questions.created).toBe(0);
    expect(again.revisions).toBe(0);
    expect(questions(svc).map((x) => x.state)).toEqual(['answered', 'open', 'open', 'open']);
  });
});

describe('the shipped rulings file', () => {
  it('reads, and holds the Mehrana ruling as the amendment gives it', async () => {
    const { readRulingsFile } = await import('../../../src/wiki/import/rulings.js');
    const [m, ...rest] = readRulingsFile(
      new URL('../../../docs/rulings/wiki-rulings.json', import.meta.url).pathname,
    );
    expect(m).toMatchObject({ kind: 'identity', key: 'mehrana-al-khalid', person: MEHRANA_RULING.person });
    expect(m!.kind === 'identity' && m!.incarnations).toEqual(MEHRANA_RULING.incarnations);
    // W2b.1 (ADR 0109): the owner's page-type image ruling, in the owner's exact words. (W2b.2's grouping rulings follow
    // it; w2b2.test.ts reads them.)
    expect(rest.filter((r) => r.kind !== 'grouping')).toEqual([
      {
        kind: 'image_authority',
        key: 'authoritative-character-art',
        summary: 'Images on Authoritative Character Art pages: approved references',
        words:
          "Images on an Authoritative Character Art page are approved references. This covers all 34 such pages, including Nesrin Karahan's, whose Scope does not use the word 'approved'. Images anywhere else arrive as Unreviewed. (Owner's ruling, 12 December 2026.)",
        decidedOn: '2026-12-12',
        pageType: { referenceType: 'Character Art', lifecycle: 'Authoritative' },
        authority: 'approved_reference',
      },
    ]);
  });
});
