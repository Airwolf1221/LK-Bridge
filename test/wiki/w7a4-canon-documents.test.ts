/**
 * W7a.4 (ADR 0145, decision 5, gaps 3 and 4): current canon written as it stood before, one finding per document (kind
 * `prose`, on the entity, no item), listing the blocks.
 *
 * - Gap 3: dates in prose the calendar refuses (“Camue 51st”) and dates in the archive's eras (1E to 4E), with what
 *   each is in the calendar.
 * - Gap 4: design history: a heading of it, or a phrase of it in a sentence (the owner's clean-up patterns).
 */
import { describe, expect, it } from 'vitest';
import { DateParser } from '../../src/calendar/parse.js';
import { checkCanonDocuments, DEFAULT_CANON } from '../../src/wiki/checks/canon.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import type { BlockContent } from '../../src/wiki/content.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { AGENT, IMPORT } from './w5a-tools.js';

const p = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const h = (text: string): BlockContent => ({ type: 'heading', level: 2, content: [{ type: 'text', text }] });

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$c', type: 'polity', name: 'Kingdom of Cantha' },
    { op: 'create_document', ref: '$d', entity: '$c', name: 'History' },
    { op: 'create_document', ref: '$n', entity: '$c', name: 'Notes' },
  ]).refs as Record<string, string>;
  const wikiId = w.wiki(WIKI).id;
  const open = () =>
    w.db
      .prepare<[], { key: string; text: string; details: string; item_kind: string | null }>(
        "SELECT key, text, details, item_kind FROM findings WHERE state = 'open' AND kind = 'prose' ORDER BY id",
      )
      .all();
  const insert = (author: typeof AGENT, doc: string, ...content: BlockContent[]) =>
    w.edit(
      WIKI,
      author,
      content.map((c, i) => ({ op: 'insert_block' as const, ref: `$b${i}`, document: doc, content: c })),
    ).refs as Record<string, string>;
  const add = (doc: string, ...content: BlockContent[]) => insert(AGENT, doc, ...content);
  const checkFound = () => checkCanonDocuments(w.store, wikiId, [w.store.entity(r.$c!).id]).found;
  const check = () => checkFound().map((f) => f.key);
  return { w, r, open, add, check, insert, checkFound };
}

describe('W7a.4 gap 3: dates the calendar cannot read as written', () => {
  it('raises one finding for the document, naming each date, its block and what it is in the calendar', () => {
    const { r, open, add } = world();
    const b = add(
      r.$d!,
      p('The kingdom fell on Camue 51st, 4A 300.'),
      p('It was founded in 3E 588, a century after 2E 40.'),
      p('Its first king was crowned on Camue 3rd, 4A 12.'),
    );
    const f = open();
    expect(f.map((x) => x.key)).toEqual([`prose:${r.$d}:dates`]);
    expect(f[0]!.item_kind).toBeNull();
    expect(f[0]!.text).toMatch(
      /^Kingdom of Cantha’s History writes 3 dates the calendar cannot read as written:/u,
    );
    expect(f[0]!.text).toContain(`“3E 588” (in the calendar, 4A 588) in ${b.$b1}`);
    expect(f[0]!.text).toContain(`“Camue 51st, 4A 300” (Camue has`);
    const details = JSON.parse(f[0]!.details) as { blocks: string[] };
    expect(details.blocks).toEqual([b.$b0, b.$b1]);
  });

  it('says a date past the open Age’s last year is after the wiki’s present, not that the Age ended; still a finding', () => {
    const { r, open, add } = world();
    // 5A, the last Age, is open: the wiki's present is Surion 17th, 5A 931.
    const b = add(r.$d!, p('The comet returns in 5A 932.'), p('It was seen on Surion 18th, 5A 931.'));
    const f = open();
    expect(f.map((x) => x.key)).toEqual([`prose:${r.$d}:dates`]);
    expect(f[0]!.text).toContain(`“5A 932” (after the wiki’s present (5A 931)) in ${b.$b0}`);
    expect(f[0]!.text).toContain(`“Surion 18th, 5A 931” (after the wiki’s present (5A 931)) in ${b.$b1}`);
    expect(f[0]!.text).not.toMatch(/5A has|5A ends/u);
  });

  it('says where a closed Age ends, in its partial last year, and what the date is in the next Age', () => {
    const { r, open, add } = world();
    // 4A ends on Zahras 36th, 4A 950 (its last year is partial); 5A begins on Camue 1st, 5A 1. 1A ends on Surion 20th,
    // 1A 500,000; 2A begins the next day.
    const b = add(
      r.$d!,
      p('The treaty was signed on Camue 1st, 4A 950.'),
      p('The rains came in 4A 951.'),
      p('The gate fell on Surion 21st, 1A 500,000.'),
      p('The last king was crowned on Zahras 36th, 4A 950.'),
    );
    const f = open();
    expect(f.map((x) => x.key)).toEqual([`prose:${r.$d}:dates`]);
    const text = f[0]!.text;
    expect(text).toContain(
      `“Camue 1st, 4A 950” (after 4A ends on Zahras 36th, 4A 950: that day is Camue 1st, 5A 1) in ${b.$b0}`,
    );
    expect(text).toMatch(
      new RegExp(
        `“4A 951” \\(after 4A ends on Zahras 36th, 4A 950: that year is 5A \\d+\\) in ${b.$b1}`,
        'u',
      ),
    );
    expect(text).toContain(
      `“Surion 21st, 1A 500,000” (after 1A ends on Surion 20th, 1A 500,000: that day is Surion 21st, 2A 1) in ${b.$b2}`,
    );
    // The partial last year's own days are 4A's.
    expect(text).not.toContain('Zahras 36th, 4A 950” (');
    expect(text).not.toMatch(/has \d[\d,]* years/u);
  });

  it('reads a month written with a comma, and a day written “17th of Surion”, with its weekday or not', () => {
    const { w, r, open, add } = world();
    const cal = w.store.calendar(w.wiki(WIKI).id);
    const weekday = (text: string) => {
      const e = cal.calendar.engine;
      const m = e.resolve(new DateParser(e).parse(text).start);
      return cal.definition.weekdays![e.weekdayIndex(m)!]!.name;
    };
    const right = weekday('Surion 17th, 5A 931');
    const wrong = cal.definition.weekdays!.map((x) => x.name).find((n) => n !== right)!;
    add(
      r.$d!,
      p('The harvest failed in Surion, 4A 565, and again in Frostmoot, 4A 663.'),
      p(`The council met on the 17th of Surion, 5A 931; that is, on ${right}, 17th of Surion, 5A 931.`),
    );
    expect(open()).toEqual([]);
    // The reader accepts each as the calendar's own form.
    const parse = (t: string) => new DateParser(cal.calendar.engine).parse(t).text;
    expect(parse('Surion, 4A 565')).toBe('Surion 4A 565');
    expect(parse('17th of Surion, 5A 931')).toBe('Surion 17th, 5A 931');
    expect(parse(`${right}, 17th of Surion, 5A 931`)).toBe('Surion 17th, 5A 931');
    // A day the month does not have, and a weekday that is not that day's, are still refused.
    const b = add(r.$d!, p('The 41st of Surion, 5A 900 never came.'));
    expect(open()[0]!.text).toContain(`“41st of Surion, 5A 900” (Surion has`);
    expect(open()[0]!.text).toContain(b.$b0!);
    expect(() => parse(`${wrong}, 17th of Surion, 5A 931`)).toThrow(`is a ${right}, not a ${wrong}`);
  });

  it('is resolved when the last such date is rewritten, and never raised for dates the calendar reads', () => {
    const { w, r, open, add } = world();
    const b = add(r.$d!, p('Founded in 3E 588.'));
    expect(open()).toHaveLength(1);
    w.edit(WIKI, AGENT, [{ op: 'edit_block', block: b.$b0!, content: p('Founded in 4A 588.') }]);
    expect(open()).toEqual([]);
  });
});

describe('W7a.4 gap 4: design history in current canon', () => {
  it.each([
    ['FB-102', 'The former Zahra Mekhbet was already ambitious, proud and determined.'],
    ['FB-102', 'The former Regent accepted the offer and became Murket.'],
    ['FB-102', 'The former version of the oath was recited aloud.'],
    ['FB-077', 'She never again used the former name for her companion.'],
    ['FB-092', 'The royal institution was retired and its members entered the new court.'],
  ])('%s: in-world history remains canon', (_, words) => {
    const { w, r, check, add } = world();
    w.edit(WIKI, IMPORT, [{ op: 'insert_block', document: r.$n!, content: p(words) }]);
    expect(check()).toEqual([]);
    add(r.$n!, p("The archive's version was superseded by the current canon."));
    expect(check()).toHaveLength(1);
  });
  it('raises one finding for the document from its headings and sentences', () => {
    const { r, open, add } = world();
    const b = add(
      r.$n!,
      h('Design provenance'),
      p('This account was superseded by the current canon in the rewrite.'),
      p('The former Caliph ruled from the coast.'),
    );
    const f = open();
    expect(f.map((x) => x.key)).toEqual([`prose:${r.$n}:design-history`]);
    expect(f[0]!.text).toContain('holds design history in current canon (2 passages)');
    expect(JSON.parse(f[0]!.details)).toMatchObject({ check: 'design-history', blocks: [b.$b0, b.$b1] });
  });

  it('is resolved when the document is retired', () => {
    const { w, r, open, add } = world();
    add(r.$n!, h('Design provenance'), p('Kept as written.'));
    expect(open()).toHaveLength(1);
    w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$n! }]);
    expect(open()).toEqual([]);
  });

  it('follows the owner’s patterns where the bridge gives them', () => {
    const { w, r, add, check } = world();
    add(r.$n!, p('An old sketch of the banner survives.'));
    expect(check()).toEqual([]);
    w.store.canon = {
      eraMap: () => '1E=<3A; 2E=3A; 3E=4A; 4E=5A',
      headings: () => [],
      phrases: () => [String.raw`\bold sketch\b`],
    };
    expect(check()).toEqual([`prose:${r.$n}:design-history`]);
  });
});

const sourceBoundary = 'This source does not define policy, offices, ranks, units or System mechanics.';
const systemPatterns = ['System mechanics', String.raw`\bSystem\s+mechanics\b`];

describe('FB-102: configured phrases in source boundaries', () => {
  it.each(systemPatterns)(
    'keeps a positive clause before the final list peers reportable and outside repair with %s',
    async (pattern) => {
      const { SOURCE_BOUNDARY_FINDINGS, runUpgrades } = await import('../../src/wiki/upgrades.js');
      const { w, r, open, insert, checkFound } = world();
      w.store.canon = { ...DEFAULT_CANON, phrases: () => [pattern] };
      const words =
        'This source excludes ranks, so scholars recommend units, skills, traits or System mechanics.';
      const blocks = insert(IMPORT, r.$n!, p(words));
      const entity = w.store.entity(r.$c!).id;
      const wikiId = w.wiki(WIKI).id;
      const key = `prose:${r.$n}:design-history`;
      const details = {
        check: 'design-history',
        document: r.$n,
        total: 1,
        blocks: [blocks.$b0],
        found: [{ block: blocks.$b0, text: words, note: 'System mechanics' }],
      };
      new Findings(w.store).reconcile(wikiId, null, { kinds: [], items: new Set() }, [
        { kind: 'prose', key, entity, item: null, text: 'Stored design-history finding', details },
      ]);
      const before = open();
      expect(before.map((row) => row.key)).toEqual([key]);
      const [report] = runUpgrades(w, [SOURCE_BOUNDARY_FINDINGS]);
      expect.soft(report!.counts).toEqual({ checked: 0, closed: 0, revisions: [] });
      expect.soft(open()).toEqual(before);
      expect(checkFound()).toMatchObject([{ key, details }]);
    },
  );

  it.each(systemPatterns)(
    'excludes a listed topic using %s and preserves the positive finding elsewhere',
    (pattern) => {
      const { w, r, insert, checkFound } = world();
      w.store.canon = { ...DEFAULT_CANON, phrases: () => [pattern, ...DEFAULT_CANON.phrases()] };
      insert(
        IMPORT,
        r.$n!,
        p(sourceBoundary),
        p('This source excludes System mechanics.'),
        p('This reference does not include ranks or System mechanics.'),
        p('This document does not cover ranks, units, or System mechanics.'),
      );
      expect(checkFound()).toEqual([]);
      const positive = 'The appendix explains SYSTEM MECHANICS.';
      const b = insert(
        IMPORT,
        r.$d!,
        h('Design provenance'),
        p(positive),
        p('The meeting took place on Camue 51st.'),
      );
      const rows = checkFound();
      expect(rows.map((f) => f.key)).toEqual([`prose:${r.$d}:dates`, `prose:${r.$d}:design-history`]);
      expect(rows[1]!.details).toMatchObject({
        found: [
          { block: b.$b0, text: 'Design provenance', note: 'heading' },
          { block: b.$b1, text: positive, note: 'SYSTEM MECHANICS' },
        ],
      });
    },
  );

  it('keeps positive matches in neighbouring sentences and later clauses, even for the same pattern', () => {
    const { w, r, insert, checkFound } = world();
    w.store.canon = { ...DEFAULT_CANON, phrases: () => ['System mechanics', ...DEFAULT_CANON.phrases()] };
    const neighbouring = 'The appendix explains System mechanics.';
    const sameSentence =
      'This source does not cover System mechanics, but the appendix explains SYSTEM MECHANICS.';
    const otherPattern =
      'This source excludes System mechanics; the account was superseded by the current canon.';
    insert(IMPORT, r.$n!, p(`${sourceBoundary} ${neighbouring}`), p(sameSentence), p(otherPattern));
    expect(checkFound()[0]!.details).toMatchObject({
      found: [
        expect.objectContaining({ text: neighbouring, note: 'System mechanics' }),
        expect.objectContaining({ text: sameSentence, note: 'SYSTEM MECHANICS' }),
        expect.objectContaining({ text: otherPattern, note: 'was superseded by the current canon' }),
      ],
    });
  });

  it('retains quoted, ambiguous and unrelated negatives and applies regex anchors to the original sentence', () => {
    const { w, r, insert, checkFound } = world();
    w.store.canon = {
      ...DEFAULT_CANON,
      phrases: () => ['System mechanics', String.raw`^Old\s+sketch$`, String.raw`\bRules\s+v1\.2\b`],
    };
    const reports = [
      'The archivist does not agree that System mechanics belong in the appendix.',
      'This source did not invent System mechanics.',
      '“This source does not define System mechanics.”',
      'This source does not define “System mechanics”.',
      'This source does not define ranks, but it does explain System mechanics.',
      'This source does not define ranks, and the appendix describes System mechanics.',
      'This source does not define ranks, the appendix might explain units or System mechanics.',
      'This source does not define System mechanics, unless the appendix applies.',
      'This source does not define System mechanics?',
      'This source does not only describe System mechanics.',
      'Old sketch',
      'The appendix describes Rules v1.2.',
    ];
    insert(
      IMPORT,
      r.$n!,
      ...reports.map(p),
      p('This source excludes Old sketch.'),
      p('The appendix describes Rules v1x2.'),
    );
    expect(checkFound()[0]!.details).toMatchObject({
      found: reports.map((text) => ({ text })),
    });
  });

  it.each(systemPatterns)(
    'keeps questions and independent or embedded clauses reportable with %s',
    async (pattern) => {
      const { SOURCE_BOUNDARY_FINDINGS, runUpgrades } = await import('../../src/wiki/upgrades.js');
      const { w, r, open, insert, checkFound } = world();
      w.store.canon = { ...DEFAULT_CANON, phrases: () => [pattern] };
      const passages = [
        'This source excludes System mechanics?',
        'This source does not cover whether to use ranks or System mechanics.',
        'This source excludes ranks, scholars recommend units or System mechanics.',
        'This source excludes ranks, scholars recommend units, skills, traits or System mechanics.',
        'This source does not define regional shipping policy, new guild offices, ranks, units or System mechanics.',
        'This source excludes ranks: the appendix recommends units, skills, traits or System mechanics.',
        'This source excludes ranks - the appendix recommends units, skills, traits or System mechanics.',
      ];
      // Give each historical passage its own finding so no other passage can prevent it qualifying for repair.
      const docs = w.edit(
        WIKI,
        IMPORT,
        passages.map((_, i) => ({
          op: 'create_document' as const,
          ref: `$d${i}`,
          entity: r.$c!,
          name: `Control ${i}`,
        })),
      ).refs;
      passages.forEach((text, i) => insert(IMPORT, docs[`$d${i}`]!, p(text)));
      const found = checkFound();
      expect(found.map((f) => f.details)).toMatchObject(
        passages.map((text) => ({ found: [{ text, note: 'System mechanics' }] })),
      );
      new Findings(w.store).reconcile(w.wiki(WIKI).id, null, { kinds: [], items: new Set() }, found);
      const before = open();
      w.store.canon = { ...DEFAULT_CANON, phrases: () => [] };
      expect(runUpgrades(w, [SOURCE_BOUNDARY_FINDINGS])[0]!.counts).toEqual({
        checked: 0,
        closed: 0,
        revisions: [],
      });
      expect(open()).toEqual(before);
    },
  );

  it('checks the final topic of a long list using offsets in the original sentence', () => {
    const { w, r, insert, checkFound } = world();
    w.store.canon = { ...DEFAULT_CANON, phrases: () => systemPatterns };
    const list = Array.from({ length: 400 }, (_, i) => `topic${i}`).join(', ');
    const longBoundary = `This source excludes ${list} or System mechanics`;
    insert(IMPORT, r.$n!, p(`${longBoundary}.`));
    expect(checkFound()).toEqual([]);
    insert(IMPORT, r.$n!, p(`${longBoundary}; the appendix explains SYSTEM MECHANICS.`));
    expect(checkFound()[0]!.details).toMatchObject({ found: [{ note: 'SYSTEM MECHANICS' }], total: 1 });
  });

  it('keeps stored heading, mixed, clipped and truncated evidence outside the repair', async () => {
    const { SOURCE_BOUNDARY_FINDINGS, runUpgrades } = await import('../../src/wiki/upgrades.js');
    const { w, r, open, insert, checkFound } = world();
    const wikiId = w.wiki(WIKI).id;
    const soleHeading = 'This source excludes heading.';
    w.store.canon = {
      ...DEFAULT_CANON,
      headings: () => ['^This source excludes heading'],
      phrases: () => [],
    };
    insert(IMPORT, r.$n!, h(soleHeading));
    const heading = checkFound()[0]!;
    expect(heading.details).toMatchObject({ found: [{ text: soleHeading, note: 'heading' }] });
    const evidence = { block: 'b_test', text: sourceBoundary, note: 'System mechanics' };
    const longPassage = `${sourceBoundary.slice(0, -1)}; the appendix ${'carefully '.repeat(12)}explains System mechanics.`;
    const cases = [
      { found: [evidence, { ...evidence, text: 'The appendix explains System mechanics.' }], total: 2 },
      { found: [{ ...evidence, text: `${longPassage.slice(0, 157)}…` }], total: 1 },
      { found: [evidence], total: 2 },
    ];
    const docs = w.edit(
      WIKI,
      IMPORT,
      cases.map((_, i) => ({
        op: 'create_document' as const,
        ref: `$d${i}`,
        entity: r.$c!,
        name: `Evidence ${i}`,
      })),
    ).refs;
    const findings = new Findings(w.store);
    findings.reconcile(wikiId, null, { kinds: [], items: new Set() }, [
      heading,
      ...cases.map((details, i) => ({
        ...heading,
        key: `prose:${docs[`$d${i}`]}:design-history`,
        details: { ...heading.details, document: docs[`$d${i}`], ...details },
      })),
    ]);
    const before = open();
    expect(before).toHaveLength(4);
    w.store.canon = { ...DEFAULT_CANON, headings: () => [], phrases: () => [] };
    expect(runUpgrades(w, [SOURCE_BOUNDARY_FINDINGS])[0]!.counts).toEqual({
      checked: 0,
      closed: 0,
      revisions: [],
    });
    expect(open()).toEqual(before);
  });

  it('rechecks only stored exclusion evidence once and rolls back the resolution with the pass record', async () => {
    const { SOURCE_BOUNDARY_FINDINGS, runUpgrades } = await import('../../src/wiki/upgrades.js');
    const { w, r, open, insert, checkFound } = world();
    w.store.canon = { ...DEFAULT_CANON, phrases: () => ['System mechanics'] };
    const notes = insert(IMPORT, r.$n!, p(sourceBoundary));
    const history = insert(
      IMPORT,
      r.$d!,
      p(sourceBoundary),
      p('The appendix explains System mechanics.'),
      p('It was written on Camue 51st.'),
    );
    const entity = w.store.entity(r.$c!).id;
    const oldMatch = (document: string, block: string) => ({
      kind: 'prose' as const,
      key: `prose:${document}:design-history`,
      entity,
      item: null,
      text: 'Old design-history finding',
      details: {
        check: 'design-history',
        document,
        total: 1,
        blocks: [block],
        found: [{ block, text: sourceBoundary, note: 'System mechanics' }],
      },
    });
    new Findings(w.store).reconcile(w.wiki(WIKI).id, null, { kinds: [], items: new Set() }, [
      ...checkFound().filter((f) => f.details?.check === 'dates'),
      oldMatch(r.$n!, notes.$b0!),
      oldMatch(r.$d!, history.$b0!),
    ]);
    const before = open();
    w.db.exec(`CREATE TEMP TRIGGER stop_source_boundary_pass BEFORE INSERT ON wiki_upgrades
      WHEN NEW.name = 'fb-102-source-boundaries' BEGIN SELECT RAISE(ABORT, 'fail test record'); END`);
    const run = () => runUpgrades(w, [SOURCE_BOUNDARY_FINDINGS]);
    expect(run).toThrow('fail test record');
    expect(open()).toEqual(before);
    w.db.exec('DROP TRIGGER stop_source_boundary_pass');
    const [report] = run();
    expect(report!.counts).toEqual({ checked: 2, closed: 1, revisions: [expect.any(String)] });
    expect(open()).toEqual(before.filter((f) => f.key !== `prose:${r.$n}:design-history`));
    expect(run()).toEqual([]);
    w.revert(WIKI, (report!.counts.revisions as string[])[0]!, { author: 'owner' });
    expect(open()).toEqual(before);
    expect(run()).toEqual([]);
  });
});

it('FB-074 and FB-084 report fresh wording without crediting an unchanged neighbouring document', () => {
  const { w, r, open, add } = world();
  const b = add(
    r.$n!,
    h('Design provenance'),
    p('This account was superseded by the current canon in the rewrite.'),
  );
  const edit = w.edit(WIKI, AGENT, [
    { op: 'edit_block', block: b.$b1!, content: p('It stands by the sea.') },
  ]);
  expect(edit.findings?.map((f) => f.text)).toEqual([open()[0]!.text]);
  expect(open()[0]!.text).toContain('1 passage');
  const other = w.edit(WIKI, AGENT, [
    { op: 'insert_block', document: r.$d!, content: p('The river flows south.') },
  ]);
  expect(other.findings).toEqual([]);
  expect(w.findings(WIKI, { revision: other.revision, state: 'all' }).findings).toEqual([]);
  expect(open()).toHaveLength(1);
});

it('FB-098: deletion refreshes a grouped finding, closing it only after the final passage goes', () => {
  const { w, r, open, add } = world();
  const b = add(
    r.$n!,
    h('Design provenance'),
    p("The archive's version was superseded by the current canon."),
  );
  const remove = (block: string) => w.edit(WIKI, AGENT, [{ op: 'delete_block', block }]);
  remove(b.$b0!);
  expect(JSON.parse(open()[0]!.details)).toMatchObject({ blocks: [b.$b1] });
  const last = remove(b.$b1!);
  expect(open()).toEqual([]);
  w.revert(WIKI, last.revision, { author: 'owner' });
  expect(open()).toHaveLength(1);
});

it('FB-098 and FB-102: each pass runs once, logs its count and is independently revertible', async () => {
  const { DELETED_BLOCK_FINDINGS, DESIGN_HISTORY_FINDINGS, runUpgrades } =
    await import('../../src/wiki/upgrades.js');
  const { w, r, open, add } = world();
  const a = add(r.$n!, h('Design provenance'));
  const b = add(r.$d!, p('The former version was approved in the archive.'));
  // Recreate the old state without running live checks.
  w.edit(WIKI, IMPORT, [
    { op: 'delete_block', block: a.$b0! },
    { op: 'edit_block', block: b.$b0!, content: p('The former Zahra Mekhbet was already ambitious…') },
  ]);
  expect(open()).toHaveLength(2);
  const passes = [DELETED_BLOCK_FINDINGS, DESIGN_HISTORY_FINDINGS];
  const reports = runUpgrades(w, passes);
  expect(open()).toEqual([]);
  expect(reports.map((r) => [r.name, r.counts.checked])).toEqual([
    ['fb-098-deleted-blocks', 2],
    ['fb-102-design-history', 1],
  ]);
  expect(runUpgrades(w, passes)).toEqual([]);
  for (const report of reports) {
    expect(report.counts).toMatchObject({ closed: 1, revisions: [expect.any(String)] });
    w.revert(WIKI, (report.counts.revisions as string[])[0]!, { author: 'owner' });
  }
  expect(open()).toHaveLength(2);
});
