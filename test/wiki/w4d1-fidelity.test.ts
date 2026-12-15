/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * W4d.1 (ADR 0128): data fidelity and integrity, from the first enrichment's feedback (BR-…). Fixtures only: a fresh
 * wiki in memory, or the fixture world imported; never the live wiki.
 *
 * 1. Spans: an event that lasted is a span (true throughout), apart from a bounded date (one moment between two)
 *    (BR-023).
 * 2. Contests follow their facts (BR-019).
 * 3. Findings follow the facts they cite (BR-020), and one claim on one block is one finding (BR-026).
 * 4. Automatic references never collide across a revision ($n1, BR-004, BR-014).
 * 5. Periods include their end day; overlapping one-at-a-time facts are warned of, never refused (BR-015).
 * 6. As of a date, the name an entity lived under (BR-024).
 * 7. Sweep runs do not double up (the owner's observation of two runs reviewing the same entities).
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { WIKI_GUIDE, wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { judgeEventDate } from '../../src/wiki/asof.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import { DUPLICATE_REASON, resolveDuplicateFindings } from '../../src/wiki/checks/recheck.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { describeDate, rangeOf, type DateSpec } from '../../src/wiki/dates.js';
import { cleanTextDate, writtenDateSpec } from '../../src/wiki/import/dates.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { WikiService } from '../../src/wiki/service.js';
import { startupPasses } from '../../src/wiki/startup.js';
import { runUpgrades, SPANS_FROM_TIMELINE_RANGES, CONTESTS_RECALCULATED } from '../../src/wiki/upgrades.js';
import { checkedWiki, freshWiki, WIKI } from './helpers.js';
import { buildFixture } from './import/fixture.js';

const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const AGENT = { author: 'mcp:Claude desktop/writer' };
const OWNER = { author: 'owner' };

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

function toolsOf(svc: WikiService): Map<string, McpToolProvider> {
  return new Map(
    [
      ...wikiTools(
        deps,
        () => svc,
        () => null,
        { mode: 'primary' },
      ),
      ...wikiWriteTools(
        deps,
        () => svc,
        () => null,
        { mode: 'primary', sweepCap: () => 50 },
      ),
    ].map((x) => [x.name, x]),
  );
}

async function call(tools: Map<string, McpToolProvider>, name: string, args: Record<string, unknown>) {
  const tool = tools.get(name)!;
  const r = await tool.handler(tool.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}

// ------------------------------------------------------------------------------------------------------------ 1. spans

describe('1. spans', () => {
  const w = freshWiki();
  const cal = w.calendar(WIKI);
  const say = (d: DateSpec) => describeDate(cal, d, (u) => u);

  it('“A – B” is a span, “between A and B” bounded, and both cover the same moments', () => {
    const span = writtenDateSpec(cal, 'Surion 17th - 27th, 5A 910');
    const between = writtenDateSpec(cal, 'between Surion 17th, 5A 910 and Surion 27th, 5A 910');
    expect('date' in span && span.date.kind).toBe('span');
    expect('date' in between && between.date.kind).toBe('bounded');
    const s = (span as { date: DateSpec }).date;
    const b = (between as { date: DateSpec }).date;
    expect(say(s)).toBe('Surion 17th, 5A 910 – Surion 27th, 5A 910');
    expect(say(b)).toBe('between Surion 17th, 5A 910 and Surion 27th, 5A 910');
    expect(rangeOf(cal, s, () => null)).toEqual(rangeOf(cal, b, () => null));
    // Each end at its own precision: a span of years.
    const years = writtenDateSpec(cal, '5A 900 - 5A 910') as { date: DateSpec };
    expect(years.date).toMatchObject({ kind: 'span', from: { kind: 'year' }, to: { kind: 'year' } });
  });

  it('refuses in words what it cannot store, never cutting it short (BR-023)', () => {
    const bad = writtenDateSpec(cal, 'between Surion 17th, 5A 910 and whenever');
    expect(bad).toMatchObject({ why: expect.stringMatching(/^the latest it can be/) });
    expect('why' in writtenDateSpec(cal, 'Surion 17th - Blursday, 5A 910')).toBe(true);
  });

  it('a span is true throughout as of any day in it; a bounded date only possibly', () => {
    const s = (writtenDateSpec(cal, 'Surion 17th - 27th, 5A 910') as { date: DateSpec }).date;
    const b = (
      writtenDateSpec(cal, 'between Surion 17th, 5A 910 and Surion 27th, 5A 910') as { date: DateSpec }
    ).date;
    const q = rangeOf(cal, cleanTextDate(cal, 'Surion 20th, 5A 910')!, () => null);
    expect(
      judgeEventDate(
        cal,
        s,
        rangeOf(cal, s, () => null),
        q,
      ),
    ).toBe('true');
    expect(
      judgeEventDate(
        cal,
        b,
        rangeOf(cal, b, () => null),
        q,
      ),
    ).toBe('possibly');
    const after = rangeOf(cal, cleanTextDate(cal, 'Surion 28th, 5A 910')!, () => null);
    expect(
      judgeEventDate(
        cal,
        s,
        rangeOf(cal, s, () => null),
        after,
      ),
    ).toBe('false');
  });

  it('a fact’s start, a birth and a death are moments: a span there is refused in words', () => {
    const s = (writtenDateSpec(cal, 'Surion 17th - 27th, 5A 910') as { date: DateSpec }).date;
    expect(() =>
      w.edit(WIKI, OWNER, [
        { op: 'create_entity', ref: '$x', type: 'character', name: 'Ilyas Haddad', firstLife: '$x1' },
        { op: 'set_fact', subject: '$x1', property: 'title', value: { text: 'Envoy' }, start: s },
      ]),
    ).toThrow(/start is one moment, not a span/);
    expect(() =>
      w.edit(WIKI, OWNER, [
        { op: 'create_entity', ref: '$x', type: 'character', name: 'Ilyas Haddad', firstLife: '$x1' },
        { op: 'set_fact', subject: '$x1', property: 'born', value: { date: s } },
      ]),
    ).toThrow(/A birth is a moment, not a span/);
  });

  it('an event that lasted is true as of a day within it, in the as-of view and drawn as a bar in the chronology', () => {
    const v = freshWiki(3);
    const c = v.calendar(WIKI);
    const s = (writtenDateSpec(c, 'Surion 17th - 27th, 5A 910') as { date: DateSpec }).date;
    v.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$b', type: 'character', name: 'Yue Bailu', firstLife: '$b1' },
      { op: 'create_entity', ref: '$e', type: 'event', name: 'The long blackout' },
      { op: 'set_fact', subject: '$e', property: 'date', value: { date: s } },
      { op: 'set_fact', subject: '$e', property: 'participant', value: { entity: '$b' } },
    ]);
    const at = v.asOf(WIKI, 'Yue Bailu', cleanTextDate(c, 'Surion 20th, 5A 910')!);
    expect(at.events.map((e) => [e.name, e.truth])).toEqual([['The long blackout', 'true']]);
  });

  it('the time guide says the difference in one line, and that a period includes its end day', () => {
    expect(WIKI_GUIDE.time).toMatch(
      /A span lasted from one date to another .* while “between A and B” is one moment/,
    );
    expect(WIKI_GUIDE.time).toMatch(/A period includes its end day/);
    expect(WIKI_GUIDE.overview).toMatch(/canon, time, findings/);
  });
});

describe('1. the upgrade: the import’s timeline ranges become spans, on the imported fixture world', () => {
  it('converts the bounded timeline dates the import stored, once, as one revertible import revision, with counts', async () => {
    const f = buildFixture();
    const svc = WikiService.open(':memory:', { liveChecks: true });
    await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    // As the import before W4d.1 stored it: The Red Ford's range as a bounded date (same positions), and no upgrades.
    const ford = svc.db
      .prepare<[], { id: number; uid: string; value_date: string; updated_rev: number }>(
        `SELECT f.id, f.uid, f.value_date, f.updated_rev FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE e.display_name = 'The Red Ford' AND f.property = 'date'`,
      )
      .get()!;
    expect(JSON.parse(ford.value_date).kind).toBe('span');
    const bounded = JSON.stringify({ ...JSON.parse(ford.value_date), kind: 'bounded' });
    svc.db.prepare('UPDATE facts SET value_date = ? WHERE id = ?').run(bounded, ford.id);
    const ch = svc.db
      .prepare<[number], { id: number; after: string }>(
        "SELECT id, after FROM changes WHERE item_kind = 'fact' AND item_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(ford.id)!;
    const after = JSON.parse(ch.after);
    after.value.date.kind = 'bounded';
    svc.db.prepare('UPDATE changes SET after = ? WHERE id = ?').run(JSON.stringify(after), ch.id);
    svc.db.exec('DELETE FROM wiki_upgrades');
    const before = svc.db.prepare('SELECT value_lo, value_hi FROM facts WHERE id = ?').get(ford.id);

    const logged: string[] = [];
    const report = startupPasses(svc, { info: (_o: unknown, m: string) => logged.push(m), warn: () => {} });
    const spans = report.upgrades.find((u) => u.name === SPANS_FROM_TIMELINE_RANGES.name)!;
    expect(spans.counts).toMatchObject({ wikis: 1, examined: 1, converted: 1, ageYears: 0, notImports: 0 });
    expect(logged.some((m) => /wiki upgrade/.test(m))).toBe(true);
    const now = svc.store.fact(ford.uid);
    expect(JSON.parse(now.value_date!).kind).toBe('span');
    // A span covers the same moments: positions unchanged.
    expect(svc.db.prepare('SELECT value_lo, value_hi FROM facts WHERE id = ?').get(ford.id)).toEqual(before);
    const rev = svc.db
      .prepare<[number], { uid: string; author: string; summary: string }>(
        'SELECT uid, author, summary FROM revisions WHERE id = ?',
      )
      .get(now.updated_rev!)!;
    expect(rev.author).toBe('importer');
    expect(rev.summary).toMatch(/timeline ranges are spans/);
    // Never twice.
    expect(runUpgrades(svc)).toEqual([]);
    // Revertible.
    svc.revert(WIKI, rev.uid, OWNER);
    expect(JSON.parse(svc.store.fact(ford.uid).value_date!).kind).toBe('bounded');
    svc.close();
  });

  it('leaves a date an agent or the owner has written since, and an Age-year clip', () => {
    const w = freshWiki();
    const cal = w.calendar(WIKI);
    const b = (writtenDateSpec(cal, 'between Isar 3rd, 5A 910 and Isar 5th, 5A 910') as { date: DateSpec })
      .date;
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'A disputed landing' },
      { op: 'set_fact', subject: '$e', property: 'date', value: { date: b } },
    ]).refs;
    w.db
      .prepare(
        "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid) VALUES (1, 'subject:event:doc:1', 'entity', ?)",
      )
      .run(r.$e);
    w.db.exec('DELETE FROM wiki_upgrades');
    const [rep] = runUpgrades(w, [SPANS_FROM_TIMELINE_RANGES]);
    expect(rep!.counts).toMatchObject({ examined: 1, converted: 0, notImports: 1 });
  });
});

// --------------------------------------------------------------------------------------------------------- 2. contests

describe('2. contests follow their facts (BR-019)', () => {
  function folded() {
    const w = freshWiki();
    w.defineType(
      WIKI,
      'culture',
      {
        label: 'Culture',
        fields: [{ key: 'homeland', label: 'Homeland', value: 'entity', single: true }],
      },
      { approved: true },
    );
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$c', type: 'culture', name: 'Canthan' },
      { op: 'create_entity', ref: '$f', type: 'culture', name: 'Canthan Culture - Foundations & Identity' },
      { op: 'create_entity', ref: '$h1', type: 'place', name: 'Cantha' },
      { op: 'create_entity', ref: '$h2', type: 'place', name: 'Old Cantha' },
      { op: 'create_document', entity: '$f', name: 'Foundations' },
      { op: 'set_fact', ref: '$hc', subject: '$c', property: 'homeland', value: { entity: '$h1' } },
      { op: 'set_fact', ref: '$hf', subject: '$f', property: 'homeland', value: { entity: '$h2' } },
    ]).refs as Record<string, string>;
    w.edit(WIKI, AGENT, [{ op: 'fold_entity', from: r.$f, into: r.$c }]);
    const contest = () =>
      w.db
        .prepare<[], { state: string }>('SELECT state FROM contests')
        .all()
        .map((x) => x.state);
    return { w, r, contest };
  }

  it('a fold-in contests two homelands; retracting one settles it, and reverting that opens it again', () => {
    const { w, r, contest } = folded();
    expect(contest()).toEqual(['open']);
    expect(w.store.fact(r.$hc!).contest_id).not.toBeNull();
    const now = cleanTextDate(w.calendar(WIKI), '5A 905')!;
    const judged = () => w.asOf(WIKI, r.$c!, now).facts.find((f) => f.property === 'homeland')!;
    const retract = w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$hf }]);
    expect(contest()).toEqual(['settled']);
    // The survivor is judged as written, no longer contested.
    expect(judged().truth).not.toBe('contested');
    w.revert(WIKI, retract.revision, OWNER);
    expect(contest()).toEqual(['open']);
  });

  it('changing one claim to agree settles it too', () => {
    const { w, r, contest } = folded();
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$hf, value: { entity: r.$h1 } }]);
    expect(contest()).toEqual(['settled']);
  });

  it('the one-off pass settles a contest left open by a retraction made before, and an owner’s settle sticks', () => {
    const { w, r, contest } = folded();
    w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$hf }]);
    // As before W4d.1: the contest stayed open.
    w.db.exec("UPDATE contests SET state = 'open'");
    w.db.exec('DELETE FROM wiki_upgrades');
    const [rep] = runUpgrades(w, [CONTESTS_RECALCULATED]);
    expect(rep!.counts).toEqual({ checked: 1, settled: 1 });
    expect(contest()).toEqual(['settled']);
  });
});

// --------------------------------------------------------------------------------------------------------- 3. findings

describe('3. findings follow the facts they cite (BR-020, BR-026)', () => {
  function soraya() {
    const w = checkedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const r = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$s', type: 'character', name: 'Soraya bint al-Noor', firstLife: '$s1' },
      { op: 'set_fact', ref: '$born', subject: '$s1', property: 'born', value: { date: d('5A 800') } },
      { op: 'set_fact', ref: '$died', subject: '$s1', property: 'died', value: { date: d('5A 850') } },
    ]).refs as Record<string, string>;
    return { w, d, r };
  }

  it('retracting the death a lifespan finding rests on resolves it (never dismisses it)', () => {
    const { w, d, r } = soraya();
    const late = w.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: r.$s1, property: 'title', value: { text: 'Vizier' }, start: d('5A 860') },
    ]);
    expect(late.findings!.map((f) => f.kind)).toEqual(['lifespan']);
    const fix = w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$died }]);
    expect(fix.resolved!.map((f) => f.uid)).toEqual([late.findings![0]!.uid]);
    expect(new Findings(w.store).finding(late.findings![0]!.uid).state).toBe('resolved');
  });

  it('the one-off pass resolves a finding left open on a retracted fact, and duplicates on one claim', () => {
    const { w, d, r } = soraya();
    const late = w.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: r.$s1, property: 'title', value: { text: 'Vizier' }, start: d('5A 860') },
    ]);
    const uid = late.findings![0]!.uid;
    // As before W4d.1: the death retracted and the finding left open.
    w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$died }]);
    w.db
      .prepare(
        "UPDATE findings SET state = 'open', closed_rev = NULL, closed_at = NULL, reason = NULL WHERE uid = ?",
      )
      .run(uid);
    w.db.exec('DELETE FROM wiki_upgrades');
    const reps = runUpgrades(w);
    const follow = reps.find((x) => x.name === 'w4d1-findings-follow-facts')!;
    expect(follow.counts).toMatchObject({ resolved: 1, lifespanResolved: 1 });
    expect(new Findings(w.store).finding(uid).state).toBe('resolved');
  });

  it('two open prose findings on one block for one claim: the later is resolved as a duplicate', () => {
    const { w, r } = soraya();
    const doc = w.edit(WIKI, OWNER, [
      { op: 'create_document', ref: '$d', entity: r.$s, name: 'Bio' },
      { op: 'insert_block', ref: '$b', document: '$d', content: p(t('Soraya was a Vitra.')) },
    ]).refs as Record<string, string>;
    const block = w.store.block(doc.$b!);
    const details = JSON.stringify({
      block: doc.$b,
      person: 'e_x',
      property: 'species',
      written: 'Vitra',
      date: null,
    });
    const ins = w.db.prepare(
      "INSERT INTO findings (uid, wiki_id, kind, key, entity_id, item_kind, item_id, text, details, state, created_at) VALUES (?, 1, 'prose', ?, NULL, 'block', ?, ?, ?, 'open', ?)",
    );
    ins.run('fi_aaaaaaaaaaaaaaaa', 'prose:a', block.id, 'Soraya was a Vitra: not her species.', details, 1);
    ins.run('fi_bbbbbbbbbbbbbbbb', 'prose:b', block.id, 'Soraya was a Vitra: not her species.', details, 2);
    expect(resolveDuplicateFindings(w.store)).toEqual({ resolved: 1 });
    const f = new Findings(w.store);
    expect(f.finding('fi_aaaaaaaaaaaaaaaa').state).toBe('open');
    expect(f.finding('fi_bbbbbbbbbbbbbbbb').state).toBe('resolved');
    expect(DUPLICATE_REASON).toMatch(/duplicate/i);
  });
});

// ---------------------------------------------------------------------------------------------------- 4. references

describe('4. automatic references never collide across a revision (BR-004, BR-014)', () => {
  it('two and three empty documents, with different numbers of inserts, in one revision and in successive edits', async () => {
    const w = freshWiki();
    const tools = toolsOf(w);
    const docs = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Qadir' },
      { op: 'create_document', ref: '$a', entity: '$e', name: 'One' },
      { op: 'create_document', ref: '$b', entity: '$e', name: 'Two' },
      { op: 'create_document', ref: '$c', entity: '$e', name: 'Three' },
    ]).refs as Record<string, string>;
    const rev = (await call(tools, 'wiki_revision', { action: 'open', summary: 'Three documents at once' }))
      .body.revision as string;
    const add = await call(tools, 'wiki_revision', {
      action: 'add',
      revision: rev,
      markdown: [
        { document: docs.$a, section: docs.$a, markdown: 'First of one.\n\nSecond of one.' },
        { document: docs.$b, section: docs.$b, markdown: 'Only of two.' },
        { document: docs.$c, section: docs.$c, markdown: 'First of three.\n\nSecond.\n\nThird.' },
      ],
    });
    expect(add.isError, add.text).toBe(false);
    // A later wiki_edit into the same draft takes fresh refs too.
    const more = await call(tools, 'wiki_edit', {
      document: docs.$a,
      section: docs.$a,
      markdown: 'And one more.',
      revision: rev,
    });
    expect(more.isError, more.text).toBe(false);
    const applied = await call(tools, 'wiki_revision', { action: 'apply', revision: rev });
    expect(applied.isError, applied.text).toBe(false);
    expect(w.document(docs.$a!).blocks.map((b) => b.text)).toEqual([
      'First of one.',
      'Second of one.',
      'And one more.',
    ]);
    expect(w.document(docs.$c!).blocks).toHaveLength(3);
    expect(w.document(docs.$b!).blocks.map((b) => b.text)).toEqual(['Only of two.']);
  });
});

// ------------------------------------------------------------------------------------------------ 5. periods, overlap

describe('5. a period includes its end day; overlaps are warned of, never refused (BR-015)', () => {
  it('a reign that ends on the day the next begins: both hold that day, and the preview names both facts and the day', async () => {
    const w = freshWiki();
    const tools = toolsOf(w);
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'polity', name: 'Kingdom of Ashar' },
      { op: 'create_entity', ref: '$a', type: 'character', name: 'Ashar the Elder' },
      { op: 'create_entity', ref: '$b', type: 'character', name: 'Ashar the Younger' },
      {
        op: 'set_fact',
        ref: '$s1',
        subject: '$p',
        property: 'sovereign',
        value: { entity: '$a' },
        end: d('Isar 1st, 5A 900'),
      },
    ]).refs as Record<string, string>;
    // As of its end day, the first reign still holds.
    const asOf = w.asOf(WIKI, r.$p!, d('Isar 1st, 5A 900'));
    expect(asOf.facts.find((f) => f.property === 'sovereign')!.truth).toBe('true');
    const rev = (await call(tools, 'wiki_revision', { action: 'open' })).body.revision as string;
    await call(tools, 'wiki_revision', {
      action: 'add',
      revision: rev,
      operations: [
        {
          op: 'set_fact',
          subject: r.$p,
          property: 'sovereign',
          value: { entity: r.$b },
          start: d('Isar 1st, 5A 900'),
        },
      ],
    });
    const pv = await call(tools, 'wiki_revision', { action: 'preview', revision: rev });
    expect(pv.isError, pv.text).toBe(false);
    expect(pv.body.overlapWarnings).toHaveLength(1);
    expect(pv.body.overlapWarnings[0].facts).toContain(r.$s1);
    expect(pv.body.overlapWarnings[0].days).toBe('on Isar 1st, 5A 900');
    expect(pv.body.overlapWarnings[0].text).toMatch(/Ashar the Younger.*Ashar the Elder/);
    // A warning, not a refusal: it applies.
    const ap = await call(tools, 'wiki_revision', { action: 'apply', revision: rev });
    expect(ap.isError, ap.text).toBe(false);
    expect(ap.body.overlapWarnings).toHaveLength(1);
  });

  it('a year-only end that merely may reach the next start is not warned of; nor are many-at-once properties', () => {
    const w = freshWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'polity', name: 'Kingdom of Ashar' },
      { op: 'create_entity', ref: '$a', type: 'character', name: 'Ashar the Elder' },
      { op: 'create_entity', ref: '$b', type: 'character', name: 'Ashar the Younger' },
      { op: 'set_fact', subject: '$p', property: 'sovereign', value: { entity: '$a' }, end: d('5A 900') },
      {
        op: 'set_fact',
        subject: '$p',
        property: 'sovereign',
        value: { entity: '$b' },
        start: d('Selyros 3rd, 5A 900'),
      },
      { op: 'create_entity', ref: '$q', type: 'polity', name: 'Shenxia' },
      { op: 'set_fact', subject: '$p', property: 'claimed_by', value: { entity: '$a' } },
      { op: 'set_fact', subject: '$p', property: 'claimed_by', value: { entity: '$q' } },
    ]);
    expect(r.overlaps).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------------------- 6. as of

describe('6. as of a date, the name it lived under (BR-024)', () => {
  it('wiki_entity asOf gives nameAsOf beside the present name; the reader heads the page with it', async () => {
    const w = freshWiki();
    const tools = toolsOf(w);
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    w.edit(WIKI, OWNER, [
      {
        op: 'create_entity',
        ref: '$s',
        type: 'character',
        name: 'Soraya Rangawan',
        firstLife: '$s1',
        nameStart: d('5A 800'),
      },
      { op: 'rename_entity', entity: '$s', name: 'Soraya bint al-Noor', start: d('5A 830') },
    ]);
    const then = await call(tools, 'wiki_entity', { entity: 'Soraya bint al-Noor', asOf: '5A 810' });
    expect(then.isError, then.text).toBe(false);
    expect(then.body.name).toBe('Soraya bint al-Noor');
    expect(then.body.nameAsOf).toBe('Soraya Rangawan');
    const now = await call(tools, 'wiki_entity', { entity: 'Soraya bint al-Noor' });
    expect(now.body.nameAsOf).toBeUndefined();
    expect(w.asOf(WIKI, 'Soraya bint al-Noor', d('5A 840')).livedName).toBe('Soraya bint al-Noor');
  });
});

// ------------------------------------------------------------------------------------------------------ 7. sweeps

describe('7. sweep runs do not double up', () => {
  function world() {
    let now = Date.UTC(2026, 11, 12);
    const w = WikiService.open(':memory:', { now: () => now, liveChecks: false });
    w.createWiki(WIKI, 'Arkona', freshWiki().calendar(WIKI).definition);
    w.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'place', name: 'Qadir' },
      { op: 'create_entity', type: 'place', name: 'Ashar' },
      { op: 'create_entity', type: 'place', name: 'Cantha' },
      { op: 'create_entity', type: 'place', name: 'Shenxia' },
    ]);
    return { w, tools: toolsOf(w), advance: (ms: number) => (now += ms) };
  }
  const names = (b: any) => (b.entities as any[]).map((e) => e.name as string).sort();

  it('a second run leaves out what an unfinished, active run still holds, until it records them', async () => {
    const { tools } = world();
    const a = await call(tools, 'wiki_sweep', { action: 'next', limit: 2 });
    const b = await call(tools, 'wiki_sweep', { action: 'next', limit: 4 });
    expect(b.isError, b.text).toBe(false);
    const held = names(a.body);
    expect(names(b.body).filter((n) => held.includes(n))).toEqual([]);
    expect(names(b.body)).toHaveLength(2);
    // Once the first run records one, another run may have it again.
    await call(tools, 'wiki_sweep', {
      action: 'record',
      run: a.body.run,
      entity: a.body.entities[0].entity,
      outcome: 'clean',
    });
    const c = await call(tools, 'wiki_sweep', { action: 'next', limit: 4 });
    expect(names(c.body)).toContain(a.body.entities[0].name);
    expect(names(c.body)).not.toContain(a.body.entities[1].name);
  });

  it('a run summarised, or idle for six hours, holds nothing', async () => {
    const { tools, advance } = world();
    const a = await call(tools, 'wiki_sweep', { action: 'next', limit: 2 });
    advance(6 * 60 * 60 * 1000 + 1000);
    const b = await call(tools, 'wiki_sweep', { action: 'next', limit: 4 });
    expect(names(b.body)).toHaveLength(4);
    const c = await call(tools, 'wiki_sweep', { action: 'next', limit: 2 });
    await call(tools, 'wiki_sweep', { action: 'summary', run: c.body.run });
    const d = await call(tools, 'wiki_sweep', { action: 'next', limit: 4 });
    expect(names(d.body)).toEqual(expect.arrayContaining(names(c.body)));
    expect(a.isError).toBe(false);
  });
});
