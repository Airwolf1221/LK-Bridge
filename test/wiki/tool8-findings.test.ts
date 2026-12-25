/**
 * TOOL-8 (brief #341; audit of the tools agents use, findings T-10, T-11, T-15 and T-18): findings close once they are
 * put right, and dismissing one mutes only that one.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { Sweeps } from '../../src/wiki/sweep.js';
import { checkedWiki, importTypedWiki, WIKI } from './helpers.js';
import { AGENT, call, IMPORT, OWNER, toolsOf } from './w5a-tools.js';

const p = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$c', type: 'polity', name: 'Kingdom of Cantha' },
    { op: 'create_entity', ref: '$e', type: 'polity', name: 'Empire of Esk' },
    { op: 'create_document', ref: '$d', entity: '$c', name: 'History' },
  ]).refs as Record<string, string>;
  const dates = () =>
    w.db
      .prepare<[], { uid: string; entity: string; state: string; text: string }>(
        `SELECT f.uid, e.uid AS entity, f.state, f.text FROM findings f JOIN entities e ON e.id = f.entity_id
          WHERE f.key LIKE 'prose:%:dates' ORDER BY f.id`,
      )
      .all();
  return { w, r, dates };
}

describe('TOOL-8 findings close once they are put right', () => {
  it('TOOL-8 a bad date on a moved document closes when corrected, and moved with it', () => {
    const { w, r, dates } = world();
    const b = w.edit(WIKI, AGENT, [
      {
        op: 'insert_block',
        ref: '$b',
        document: r.$d!,
        content: p('The kingdom fell on Camue 51st, 4A 300.'),
      },
    ]).refs.$b!;
    expect(dates()).toMatchObject([{ entity: r.$c, state: 'open' }]);
    w.edit(WIKI, AGENT, [{ op: 'rehome_document', document: r.$d!, to: r.$e!, facts: 'keep' }]);
    expect(dates()).toMatchObject([{ entity: r.$e, state: 'open' }]);
    w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: b, content: p('The kingdom fell on Camue 21st, 4A 300.') },
    ]);
    expect(dates()).toMatchObject([{ entity: r.$e, state: 'resolved' }]);
  });

  it('TOOL-8 a bad date on a merged page closes when corrected', () => {
    const { w, r, dates } = world();
    const b = w.edit(WIKI, AGENT, [
      {
        op: 'insert_block',
        ref: '$b',
        document: r.$d!,
        content: p('The kingdom fell on Camue 51st, 4A 300.'),
      },
    ]).refs.$b!;
    w.edit(WIKI, AGENT, [{ op: 'merge_entities', from: r.$c!, into: r.$e! }]);
    expect(dates()).toMatchObject([{ entity: r.$e, state: 'open' }]);
    w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: b, content: p('The kingdom fell on Camue 21st, 4A 300.') },
    ]);
    expect(dates()).toMatchObject([{ entity: r.$e, state: 'resolved' }]);
  });

  it('TOOL-8 marking a name not an entity closes its finding, with that reason, and a revert opens it again', () => {
    const { w, r } = world();
    w.edit(WIKI, OWNER, [
      { op: 'insert_block', document: r.$d!, content: p('Envoys came from Qasr Anbar that spring.') },
    ]);
    const unlinked = () =>
      w.db
        .prepare<[], { state: string; reason: string | null }>(
          "SELECT state, reason FROM findings WHERE kind = 'unlinked_name' ORDER BY id",
        )
        .all();
    expect(unlinked()).toEqual([{ state: 'open', reason: null }]);
    const marked = w.edit(WIKI, AGENT, [
      { op: 'resolve_name', name: 'Qasr Anbar', notEntity: 'a phrase' },
    ]).revision;
    expect(unlinked()).toEqual([{ state: 'resolved', reason: 'marked not an entity: a phrase' }]);
    w.revert(WIKI, marked, OWNER);
    expect(unlinked()).toEqual([{ state: 'open', reason: null }]);
  });

  /** The Tide Archive, dissolved in 5A 200, with a seat from 5A 250: “begins certainly after dissolution”. */
  function archive() {
    const w = checkedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const r = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$i', type: 'institution', name: 'The Tide Archive' },
      { op: 'create_entity', ref: '$a', type: 'event', name: 'The Archive founded' },
      { op: 'set_fact', subject: '$a', property: 'date', value: { date: d('5A 100') } },
      {
        op: 'set_fact',
        subject: '$a',
        property: 'participant',
        role: 'established',
        value: { entity: '$i' },
      },
      { op: 'create_entity', ref: '$b', type: 'event', name: 'The Archive closed' },
      { op: 'set_fact', ref: '$bd', subject: '$b', property: 'date', value: { date: d('5A 200') } },
      {
        op: 'set_fact',
        ref: '$end',
        subject: '$b',
        property: 'participant',
        role: 'dissolved',
        value: { entity: '$i' },
      },
      { op: 'create_entity', ref: '$pl', type: 'place', name: 'Qadir' },
      { op: 'set_fact', subject: '$i', property: 'seat', value: { entity: '$pl' }, start: d('5A 250') },
    ]).refs as Record<string, string>;
    const after = () =>
      w.db
        .prepare<[], { state: string }>("SELECT state FROM findings WHERE kind = 'lifespan' ORDER BY id")
        .all()
        .map((f) => f.state);
    expect(after()).toEqual(['open']);
    return { w, r, after };
  }

  it('TOOL-8 a retracted dissolution closes “begins certainly after dissolution”', () => {
    const { w, r, after } = archive();
    w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$end! }]);
    expect(after()).toEqual(['resolved']);
  });

  it('TOOL-8 a dissolution whose date is retracted closes “begins certainly after dissolution”', () => {
    const { w, r, after } = archive();
    w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$bd! }]);
    expect(after()).toEqual(['resolved']);
  });
});

describe('TOOL-8 dismissing one bad date mutes only that one', () => {
  const open = (w: ReturnType<typeof world>['w']) =>
    w.db
      .prepare<[], { uid: string; text: string; details: string }>(
        "SELECT uid, text, details FROM findings WHERE key LIKE 'prose:%' AND state = 'open' ORDER BY id",
      )
      .all();

  it('TOOL-8 a new bad date after a dismissal is raised, listing only what was not dismissed', () => {
    const { w, r } = world();
    const b = w.edit(WIKI, AGENT, [
      {
        op: 'insert_block',
        ref: '$b',
        document: r.$d!,
        content: p('The kingdom fell on Camue 51st, 4A 300.'),
      },
    ]).refs.$b!;
    w.dismissFinding(WIKI, open(w)[0]!.uid, 'a scribal joke');
    expect(open(w)).toEqual([]);
    const b2 = w.edit(WIKI, AGENT, [
      { op: 'insert_block', ref: '$b', document: r.$d!, content: p('Its king died on Isar 47th, 4A 310.') },
    ]).refs.$b!;
    const [f, ...rest] = open(w);
    expect(rest).toEqual([]);
    expect(f!.text).toContain(`“Isar 47th, 4A 310”`);
    expect(f!.text).toContain(b2);
    expect(f!.text).not.toContain('Camue 51st');
    expect(f!.text).toContain('1 the owner dismissed before is left out');
    expect((JSON.parse(f!.details) as { blocks: string[] }).blocks).toEqual([b2]);
    expect(b).not.toBe(b2);
  });

  it('TOOL-8 the same bad date again stays dismissed', () => {
    const { w, r } = world();
    const b = w.edit(WIKI, AGENT, [
      {
        op: 'insert_block',
        ref: '$b',
        document: r.$d!,
        content: p('The kingdom fell on Camue 51st, 4A 300.'),
      },
    ]).refs.$b!;
    w.dismissFinding(WIKI, open(w)[0]!.uid, '');
    // The passage edited, its bad date kept as it was.
    w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: b, content: p('The old kingdom fell on Camue 51st, 4A 300.') },
    ]);
    w.edit(WIKI, AGENT, [
      { op: 'insert_block', document: r.$d!, content: p('Nothing else happened that year.') },
    ]);
    expect(open(w)).toEqual([]);
  });

  it('TOOL-8 an old dismissal still covers what it listed, and no more', () => {
    const { w, r } = world();
    w.edit(WIKI, AGENT, [
      { op: 'insert_block', document: r.$d!, content: p('The kingdom fell on Camue 51st, 4A 300.') },
      { op: 'insert_block', document: r.$d!, content: p('Its king died on Isar 47th, 4A 310.') },
    ]);
    // Dismissed before this change: the row and its details are as the old code left them.
    w.dismissFinding(WIKI, open(w)[0]!.uid, '');
    w.edit(WIKI, AGENT, [
      { op: 'insert_block', document: r.$d!, content: p('Nothing else happened that year.') },
    ]);
    expect(open(w)).toEqual([]);
    w.edit(WIKI, AGENT, [
      { op: 'insert_block', document: r.$d!, content: p('A comet came on Zahras 40th, 4A 320.') },
    ]);
    const [f, ...rest] = open(w);
    expect(rest).toEqual([]);
    expect(f!.text).toContain('Zahras 40th');
    expect(f!.text).not.toMatch(/Camue 51st|Isar 47th/u);
  });

  it('TOOL-8 a dismissal whose listing was cut short still covers everything', () => {
    const { w, r } = world();
    w.edit(WIKI, AGENT, [
      { op: 'insert_block', document: r.$d!, content: p('The kingdom fell on Camue 51st, 4A 300.') },
    ]);
    const f = open(w)[0]!;
    // As a finding with more than 100 bad dates leaves it: the listing holds the first 100 of a larger total.
    const row = w.store.db
      .prepare<[string], { details: string }>('SELECT details FROM findings WHERE uid = ?')
      .get(f.uid)!;
    const details = { ...(JSON.parse(row.details) as Record<string, unknown>), total: 140 };
    w.store.db.prepare('UPDATE findings SET details = ? WHERE uid = ?').run(JSON.stringify(details), f.uid);
    w.dismissFinding(WIKI, f.uid, '');
    w.edit(WIKI, AGENT, [
      { op: 'insert_block', document: r.$d!, content: p('A comet came on Zahras 40th, 4A 320.') },
    ]);
    expect(open(w)).toEqual([]);
  });

  it('TOOL-8 dismissing design history mutes only the passages dismissed', () => {
    const { w, r } = world();
    w.edit(WIKI, AGENT, [
      {
        op: 'insert_block',
        document: r.$d!,
        content: p('This account was superseded by the current canon in the second draft.'),
      },
    ]);
    const first = open(w);
    expect(first.map((f) => JSON.parse(f.details) as { check: string })).toMatchObject([
      { check: 'design-history' },
    ]);
    w.dismissFinding(WIKI, first[0]!.uid, '');
    w.edit(WIKI, AGENT, [
      {
        op: 'insert_block',
        document: r.$d!,
        content: p('The harbour story was superseded by the current canon in the rewrite.'),
      },
    ]);
    const [f, ...rest] = open(w);
    expect(rest).toEqual([]);
    expect(f!.text).toContain('harbour');
    expect(f!.text).not.toContain('second draft');
  });
});

/** A sweep over one page: Mehrana (with a first life), her biography, handed out in a run. */
function sweepWorld() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana', firstLife: '$ml' },
    { op: 'create_document', ref: '$d', entity: '$m', name: 'Biography' },
    { op: 'insert_block', document: '$d', content: p('She rode north in her youth.') },
  ]).refs as Record<string, string>;
  const s = new Sweeps(w, WIKI, AGENT.author);
  const start = () => {
    const out = s.next({ cap: 5 });
    return { run: out.run, handout: out.entities as Record<string, unknown>[] };
  };
  return { w, r, s, start };
}

describe('TOOL-8 a dismissed sweep note doesn’t return when reworded', () => {
  it('TOOL-8 the same words stay dismissed, without asking', () => {
    const { w, r, s, start } = sweepWorld();
    const left = 'The border is described two ways.';
    const one = s.record({ run: start().run, entity: r.$m!, outcome: 'left', left });
    w.dismissFinding(WIKI, one.finding!, 'Deliberate.');
    const again = s.record({ run: start().run, entity: r.$m!, outcome: 'left', left });
    expect(again.finding).toBeUndefined();
    expect(again.note).toMatch(/dismissed this before/);
  });

  it('TOOL-8 a rewording asks first, records nothing, and stays dismissed when said to be the same', () => {
    const { w, r, s, start } = sweepWorld();
    const one = s.record({
      run: start().run,
      entity: r.$m!,
      outcome: 'left',
      left: 'The border is described two ways.',
    });
    w.dismissFinding(WIKI, one.finding!, 'Deliberate.');
    const { run, handout } = start();
    // The handout lists the page's notes, so most agents never need asking.
    expect(handout[0]!.sweepNotes).toEqual([
      { finding: one.finding, state: 'dismissed', text: 'The border is described two ways.' },
    ]);
    const reworded = {
      run,
      entity: r.$m!,
      outcome: 'left' as const,
      left: 'Two accounts of the border disagree.',
    };
    expect(() => s.record(reworded)).toThrow(
      /already has a sweep note.*Is this the same\?.*Nothing was recorded/su,
    );
    expect(s.latest()!.counts.reviewed).toBe(0);
    const same = s.record({ ...reworded, sameAs: one.finding! });
    expect(same.finding).toBeUndefined();
    expect(same.note).toMatch(/dismissed this before/);
    expect(w.findings(WIKI, { kind: 'sweep', state: 'open' }).total).toBe(0);
  });

  it('TOOL-8 a different note is raised when said to be different', () => {
    const { w, r, s, start } = sweepWorld();
    const one = s.record({
      run: start().run,
      entity: r.$m!,
      outcome: 'left',
      left: 'The border is described two ways.',
    });
    w.dismissFinding(WIKI, one.finding!, 'Deliberate.');
    const other = s.record({
      run: start().run,
      entity: r.$m!,
      outcome: 'left',
      left: 'Her birth year is missing.',
      different: true,
    });
    expect(other.finding).toMatch(/^fi_/);
    expect(w.findings(WIKI, { kind: 'sweep', state: 'open' }).findings.map((f) => f.text)).toEqual([
      'Her birth year is missing.',
    ]);
  });

  it('TOOL-8 recording a page fixed closes the notes the same run left, offers older ones, and the summary counts what is open', () => {
    const { w, r, s, start } = sweepWorld();
    const older = s.record({ run: start().run, entity: r.$m!, outcome: 'left', left: 'An older note.' });
    const { run } = start();
    const tonight = s.record({
      run,
      entity: r.$m!,
      outcome: 'left',
      left: 'Tonight’s note.',
      different: true,
    });
    const fix = w.edit(WIKI, AGENT, [
      { op: 'insert_block', document: r.$d!, content: p('She was born in the spring.') },
    ]).revision;
    const fixed = s.record({ run, entity: r.$m!, outcome: 'fixed', revisions: [fix] });
    expect(fixed.closedNotes).toEqual([tonight.finding]);
    expect(fixed.olderNotes).toEqual([{ finding: older.finding, text: 'An older note.' }]);
    expect(w.findings(WIKI, { kind: 'sweep', state: 'open' }).findings.map((f) => f.finding)).toEqual([
      older.finding,
    ]);
    const summary = s.summary(run);
    expect(summary.stillOpen).toBe(0);
  });
});

describe('TOOL-8 counts include a person’s lives', () => {
  it('TOOL-8 wiki_findings for a person and the handout count a finding on a life, saying which life', () => {
    const { w, r, start } = sweepWorld();
    const life = w.db
      .prepare<[string], { id: number }>('SELECT id FROM entities WHERE uid = ?')
      .get(r.$ml!)!.id;
    w.db
      .prepare(
        "INSERT INTO findings (uid, wiki_id, kind, key, entity_id, text, state, created_at) VALUES ('fi_life', ?, 'prose', 'life', ?, 'On a life.', 'open', 1)",
      )
      .run(w.wiki(WIKI).id, life);
    const listed = w.findings(WIKI, { entity: r.$m! });
    expect(listed.total).toBe(1);
    expect(listed.findings[0]).toMatchObject({ finding: 'fi_life', life: r.$ml });
    const { handout } = start();
    expect(handout[0]).toMatchObject({ openFindings: 1, openFindingsOnLives: { [r.$ml!]: 1 } });
  });
});

/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
describe('TOOL-8 wiki_sweep takes sameAs and different', () => {
  it('TOOL-8 wiki_sweep record asks about a rewording, then takes sameAs', async () => {
    const { w, r } = sweepWorld();
    const tools = toolsOf(w);
    const run = (await call(tools, 'wiki_sweep', { action: 'next', limit: 5 })).body.run as string;
    const first = await call(tools, 'wiki_sweep', {
      action: 'record',
      run,
      entity: r.$m,
      outcome: 'left',
      left: 'The border is described two ways.',
    });
    const finding = first.body.finding as string;
    const run2 = (await call(tools, 'wiki_sweep', { action: 'next', limit: 5 })).body.run as string;
    const reworded = {
      action: 'record',
      run: run2,
      entity: r.$m,
      outcome: 'left',
      left: 'Two border accounts.',
    };
    const asked = await call(tools, 'wiki_sweep', reworded);
    expect(asked.isError).toBe(true);
    expect(JSON.stringify(asked.body)).toContain('Is this the same?');
    const same = await call(tools, 'wiki_sweep', { ...reworded, sameAs: finding });
    expect(same.isError).toBe(false);
    expect(same.body.finding).toBe(finding);
    expect(w.findings(WIKI, { kind: 'sweep', state: 'open' }).total).toBe(1);
  });
});
