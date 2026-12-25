/**
 * WRITE-5 (issue #303): merging, renaming and reverting never quietly lose a detail.
 *
 * 1. A merge keeps facts apart that differ in status, point or side; where two are the same, their notes are joined,
 *    each once.
 * 2. A rename leaves aliases and retrospective names alone (ADR 0150: aliases run alongside).
 * 3. A date that moves from one event to another recalculates what is anchored to the event it left, too; a start-up
 *    pass recalculates every anchored date once (positions only).
 * 4. Two passages never share one place: a free position when restoring or appending, and order by position then id.
 * 5. A deduction whose source is put back to exactly what it rested on is no longer flagged, and its finding closes.
 * 6. Retracting a fact: what cites it cites a live twin instead; without one it is named, an established citer gets a
 *    finding, and an edit to the citer is no longer refused for a reference it already had.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent } from '../../src/wiki/content.js';
import { DateProblem } from '../../src/wiki/dates.js';
import type { WikiService } from '../../src/wiki/service.js';
import type { FactRow } from '../../src/wiki/store.js';
import { ANCHORED_DATES_RECALCULATED, runUpgrades, UPGRADES } from '../../src/wiki/upgrades.js';
import { at, day, importTypedWiki, WIKI } from './helpers.js';

const OWNER = { author: 'owner' };
const AGENT = { author: 'mcp:claude-desktop/writer' };
const para = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });

const factsOf = (w: WikiService, entity: string, property: string) =>
  w.db
    .prepare<[string, string], FactRow>(
      `SELECT f.* FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(entity, property);

const openFindings = (w: WikiService, kind: string) =>
  w.db
    .prepare<[string], { key: string; text: string }>(
      "SELECT key, text FROM findings WHERE kind = ? AND state = 'open' ORDER BY id",
    )
    .all(kind);

/** Two places, each with a polity it lies in: the same value, the second differing in `field`. */
function mergedPlaces(w: WikiService, first: Record<string, unknown>, second: Record<string, unknown>) {
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$p', type: 'place', name: 'Rangawan' },
    { op: 'create_entity', ref: '$a', type: 'place', name: 'Ashar' },
    { op: 'create_entity', ref: '$b', type: 'place', name: 'Ashar Town' },
    {
      op: 'set_fact',
      ref: '$fa',
      subject: '$a',
      property: 'contained_in',
      value: { entity: '$p' },
      ...first,
    },
    {
      op: 'set_fact',
      ref: '$fb',
      subject: '$b',
      property: 'contained_in',
      value: { entity: '$p' },
      ...second,
    },
  ]).refs as Record<'$p' | '$a' | '$b' | '$fa' | '$fb', string>;
  w.edit(WIKI, OWNER, [{ op: 'merge_entities', from: r.$b, into: r.$a }]);
  return { ...r, kept: factsOf(w, r.$a, 'contained_in') };
}

describe('1. a merge never weakens a fact', () => {
  it('WRITE-5 an established fact with a note stays apart from an unresolved one (status)', () => {
    const w = importTypedWiki(1);
    const u = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Somewhere' },
      { op: 'record_point', ref: '$u', entity: '$e', text: 'Which polity holds it?' },
    ]).refs;
    const r = mergedPlaces(
      w,
      { status: 'unresolved', point: u.$u },
      { status: 'established', note: 'The owner: settled in chat.' },
    );
    expect(r.kept.map((f) => f.status).sort()).toEqual(['established', 'unresolved']);
    expect(r.kept.find((f) => f.status === 'established')!.note).toBe('The owner: settled in chat.');
  });

  it('WRITE-5 facts citing different points stay apart (point)', () => {
    const w = importTypedWiki(2);
    const u = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Somewhere' },
      { op: 'record_point', ref: '$u1', entity: '$e', text: 'Which polity first?' },
      { op: 'record_point', ref: '$u2', entity: '$e', text: 'Which polity later?' },
    ]).refs;
    const r = mergedPlaces(w, { status: 'unresolved', point: u.$u1 }, { status: 'unresolved', point: u.$u2 });
    expect(r.kept).toHaveLength(2);
  });

  it('WRITE-5 participants on different sides stay apart (side)', () => {
    const w = importTypedWiki(3);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$c', type: 'character', name: 'Tamar' },
      { op: 'create_entity', ref: '$a', type: 'event', name: 'The Siege of Ashar' },
      { op: 'create_entity', ref: '$b', type: 'event', name: 'Siege of Ashar' },
      {
        op: 'set_fact',
        subject: '$a',
        property: 'participant',
        value: { entity: '$c' },
        side: { text: 'east' },
      },
      {
        op: 'set_fact',
        subject: '$b',
        property: 'participant',
        value: { entity: '$c' },
        side: { text: 'west' },
      },
    ]).refs as Record<string, string>;
    w.edit(WIKI, OWNER, [{ op: 'merge_entities', from: r.$b!, into: r.$a! }]);
    expect(
      factsOf(w, r.$a!, 'participant')
        .map((f) => f.side_text)
        .sort(),
    ).toEqual(['east', 'west']);
  });

  it('WRITE-5 two of the same fold into one, their notes joined without repeats', () => {
    const w = importTypedWiki(4);
    const r = mergedPlaces(
      w,
      { note: 'From the census.\nCopied from the atlas.' },
      { note: 'Copied from the atlas.\nThe owner: settled in chat.' },
    );
    expect(r.kept).toHaveLength(1);
    expect(r.kept[0]!.note).toBe('From the census.\nCopied from the atlas.\nThe owner: settled in chat.');
  });
});

describe('2. a rename leaves aliases alone', () => {
  it('WRITE-5 aliases and retrospective names stay open through a rename', () => {
    const w = importTypedWiki(5);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$c', type: 'place', name: 'Ashar' },
      {
        op: 'set_fact',
        ref: '$al',
        subject: '$c',
        property: 'name',
        role: 'alias',
        value: { text: 'Old Ashar' },
      },
    ]).refs as Record<string, string>;
    w.edit(WIKI, OWNER, [
      {
        op: 'rename_entity',
        entity: r.$c!,
        name: 'First Ashar',
        start: day(5300, 'jan', 1),
        retrospective: true,
      },
    ]);
    w.edit(WIKI, AGENT, [
      { op: 'rename_entity', entity: r.$c!, name: 'New Ashar', start: day(5400, 'jan', 1) },
    ]);
    const names = factsOf(w, r.$c!, 'name');
    const open = (text: string) => names.find((f) => f.value_text === text)!.end_date;
    expect(open('Old Ashar')).toBeNull();
    expect(open('First Ashar')).toBeNull();
    expect(open('Ashar')).not.toBeNull();
    expect(open('New Ashar')).toBeNull();
  });
});

/** Every live fact's stored positions, checked against a fresh calculation: those that would move. */
function misplaced(w: WikiService): string[] {
  const wiki = w.wiki(WIKI).id;
  const out: string[] = [];
  const ids = w.db.prepare<[], { id: number }>('SELECT id FROM facts WHERE deleted = 0 ORDER BY id').all();
  try {
    w.db.transaction(() => {
      for (const { id } of ids) {
        const f = w.store.fact(id);
        try {
          if (w.store.recompute(wiki, f)) out.push(f.uid);
        } catch (e) {
          if (!(e instanceof DateProblem)) throw e;
        }
      }
      throw new Rollback();
    })();
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return out;
}
class Rollback extends Error {}

describe('3. undoing a merge of events leaves nothing on the wrong date', () => {
  function twoEvents(w: WikiService) {
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$x', type: 'event', name: 'The Siege of Ashar' },
      { op: 'create_entity', ref: '$y', type: 'event', name: 'The Fall of Kesh' },
      { op: 'set_fact', subject: '$x', property: 'date', value: { date: day(5400, 'jan', 1) } },
      { op: 'set_fact', subject: '$y', property: 'date', value: { date: day(5410, 'feb', 3) } },
      { op: 'create_entity', ref: '$p', type: 'place', name: 'Rangawan' },
      { op: 'create_entity', ref: '$q', type: 'place', name: 'Ashar' },
      {
        op: 'set_fact',
        ref: '$fx',
        subject: '$q',
        property: 'contained_in',
        value: { entity: '$p' },
        start: at('$x'),
      },
      { op: 'create_entity', ref: '$s', type: 'place', name: 'Kesh' },
      {
        op: 'set_fact',
        ref: '$fy',
        subject: '$s',
        property: 'contained_in',
        value: { entity: '$p' },
        start: at('$y'),
      },
    ]).refs as Record<string, string>;
    return r;
  }

  it('WRITE-5 every stored position matches a fresh one after merging, reverting and reverting again', () => {
    const w = importTypedWiki(6);
    const r = twoEvents(w);
    expect(misplaced(w)).toEqual([]);
    const merge = w.edit(WIKI, AGENT, [{ op: 'merge_entities', from: r.$x!, into: r.$y! }]);
    expect(misplaced(w)).toEqual([]);
    const back = w.revert(WIKI, merge.revision, OWNER);
    expect(misplaced(w)).toEqual([]);
    // Ashar counts from the siege again, ten years before Kesh counts from the fall.
    expect(w.store.fact(r.$fx!).start_lo).toBeLessThan(w.store.fact(r.$fy!).start_lo);
    w.revert(WIKI, back.revision, OWNER);
    expect(misplaced(w)).toEqual([]);
  });

  it('WRITE-5 a merge into an undated event, reverted: what counts from it no longer counts from the other’s date', () => {
    const w = importTypedWiki(18);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$x', type: 'event', name: 'The Siege of Ashar' },
      { op: 'create_entity', ref: '$y', type: 'event', name: 'The Fall of Kesh' },
      { op: 'set_fact', subject: '$x', property: 'date', value: { date: day(5400, 'jan', 1) } },
      { op: 'create_entity', ref: '$p', type: 'place', name: 'Rangawan' },
      { op: 'create_entity', ref: '$s', type: 'place', name: 'Kesh' },
    ]).refs as Record<string, string>;
    const merge = w.edit(WIKI, AGENT, [{ op: 'merge_entities', from: r.$x!, into: r.$y! }]);
    // Written while the fall held the siege's date.
    const fy = w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$fy',
        subject: r.$s!,
        property: 'contained_in',
        value: { entity: r.$p! },
        start: at(r.$y!),
      },
    ]).refs.$fy!;
    const dated = w.store.fact(fy).start_lo;
    expect(misplaced(w)).toEqual([]);
    const back = w.revert(WIKI, merge.revision, OWNER);
    expect(misplaced(w)).toEqual([]);
    expect(w.store.fact(fy).start_lo).not.toBe(dated);
    w.revert(WIKI, back.revision, OWNER);
    expect(misplaced(w)).toEqual([]);
    expect(w.store.fact(fy).start_lo).toBe(dated);
  });

  it('WRITE-5 the start-up pass recalculates anchored dates once, positions only', () => {
    const w = importTypedWiki(7);
    const r = twoEvents(w);
    // A position left behind (as the bug left them): stored wrong, its date as written.
    const f = w.store.fact(r.$fx!);
    w.db
      .prepare('UPDATE facts SET start_lo = start_lo + 86400, start_hi = start_hi + 86400 WHERE id = ?')
      .run(f.id);
    const revisions = w.db.prepare('SELECT count(*) AS n FROM revisions').get();
    const findings = w.db.prepare('SELECT count(*) AS n FROM findings').get();
    expect(UPGRADES).toContain(ANCHORED_DATES_RECALCULATED);
    const [report] = runUpgrades(w, [ANCHORED_DATES_RECALCULATED]);
    expect(report!.counts).toEqual({ examined: 2, moved: 1, unplaced: 0 });
    expect(w.store.fact(r.$fx!)).toMatchObject({
      start_lo: f.start_lo,
      start_hi: f.start_hi,
      start_date: f.start_date,
    });
    expect(w.db.prepare('SELECT count(*) AS n FROM revisions').get()).toEqual(revisions);
    expect(w.db.prepare('SELECT count(*) AS n FROM findings').get()).toEqual(findings);
    expect(runUpgrades(w, [ANCHORED_DATES_RECALCULATED])).toEqual([]);
  });
});

describe('4. two passages never share one place', () => {
  const positions = (w: WikiService, doc: string) =>
    w.db
      .prepare<[string], { uid: string; position: string }>(
        `SELECT b.uid, b.position FROM blocks b JOIN documents d ON d.id = b.document_id
          WHERE d.uid = ? AND b.deleted = 0 ORDER BY b.position, b.id`,
      )
      .all(doc);
  function page(w: WikiService) {
    return w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Ashar' },
      { op: 'create_document', ref: '$d', entity: '$e', name: 'History' },
      { op: 'insert_block', ref: '$b1', document: '$d', content: para('First.') },
      { op: 'insert_block', ref: '$b2', document: '$d', content: para('Second.') },
    ]).refs as Record<string, string>;
  }
  const unique = (ps: { position: string }[]) => new Set(ps.map((p) => p.position)).size === ps.length;

  it('WRITE-5 delete the last passage, append a new last, revert the deletion: each has its own place', () => {
    const w = importTypedWiki(8);
    const r = page(w);
    const del = w.edit(WIKI, OWNER, [{ op: 'delete_block', block: r.$b2! }]);
    const add = w.edit(WIKI, OWNER, [
      { op: 'insert_block', ref: '$n', document: r.$d!, content: para('New last.') },
    ]);
    w.revert(WIKI, del.revision, OWNER);
    const ps = positions(w, r.$d!);
    expect(ps.map((p) => p.uid)).toEqual([r.$b1, r.$b2, add.refs.$n]);
    expect(unique(ps)).toBe(true);
    // “Insert before the second” lands before the second, never before the first.
    const ins = w.edit(WIKI, OWNER, [
      { op: 'insert_block', ref: '$i', document: r.$d!, before: r.$b2!, content: para('Between.') },
    ]);
    expect(positions(w, r.$d!).map((p) => p.uid)).toEqual([r.$b1, ins.refs.$i, r.$b2, add.refs.$n]);
  });

  it('WRITE-5 a move to the end and an append in one revision each take their own place', () => {
    const w = importTypedWiki(9);
    const r = page(w);
    const both = w.edit(WIKI, OWNER, [
      { op: 'move_block', block: r.$b1! },
      { op: 'insert_block', ref: '$n', document: r.$d!, content: para('Appended.') },
    ]);
    const ps = positions(w, r.$d!);
    expect(unique(ps)).toBe(true);
    expect(ps.map((p) => p.uid)).toEqual([r.$b2, r.$b1, both.refs.$n]);
  });

  it('WRITE-5 a passage put back where a later one now stands goes just after it', () => {
    const w = importTypedWiki(10);
    const r = page(w);
    const del = w.edit(WIKI, OWNER, [{ op: 'delete_block', block: r.$b2! }]);
    const p2 = w.store.block(r.$b2!).position;
    // A passage written straight into the deleted one's place (as before this fix).
    const add = w.edit(WIKI, OWNER, [
      { op: 'insert_block', ref: '$n', document: r.$d!, content: para('Later.') },
    ]);
    w.db.prepare('UPDATE blocks SET position = ? WHERE uid = ?').run(p2, add.refs.$n);
    w.revert(WIKI, del.revision, OWNER);
    const ps = positions(w, r.$d!);
    expect(unique(ps)).toBe(true);
    expect(ps.map((p) => p.uid)).toEqual([r.$b1, add.refs.$n, r.$b2]);
  });
});

describe('5. a deduction whose source is put back', () => {
  function deduced(w: WikiService) {
    return w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'place', name: 'Rangawan' },
      { op: 'create_entity', ref: '$o', type: 'place', name: 'Kesh' },
      { op: 'create_entity', ref: '$a', type: 'place', name: 'Ashar' },
      { op: 'create_entity', ref: '$b', type: 'place', name: 'Ashar Town' },
      { op: 'set_fact', ref: '$s', subject: '$a', property: 'contained_in', value: { entity: '$p' } },
      {
        op: 'set_fact',
        ref: '$d',
        subject: '$b',
        property: 'contained_in',
        value: { entity: '$p' },
        status: 'deduction',
        sources: ['$s'],
      },
    ]).refs as Record<string, string>;
  }

  it('WRITE-5 put back by a revert: the flag clears and its finding closes', () => {
    const w = importTypedWiki(11);
    const r = deduced(w);
    const change = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$s!, value: { entity: r.$o! } }]);
    expect(w.store.fact(r.$d!).stale).toBe(1);
    expect(openFindings(w, 'deduction').map((f) => f.key)).toContain(`deduction:${r.$d}`);
    w.revert(WIKI, change.revision, OWNER);
    expect(w.store.fact(r.$d!).stale).toBe(0);
    expect(openFindings(w, 'deduction').map((f) => f.key)).not.toContain(`deduction:${r.$d}`);
  });

  it('WRITE-5 put back by hand: the flag clears too', () => {
    const w = importTypedWiki(12);
    const r = deduced(w);
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$s!, value: { entity: r.$o! } }]);
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$s!, value: { entity: r.$p! } }]);
    expect(w.store.fact(r.$d!).stale).toBe(0);
  });

  it('WRITE-5 a source changed to something else stays flagged', () => {
    const w = importTypedWiki(13);
    const r = deduced(w);
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$s!, value: { entity: r.$o! } }]);
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$s!, value: { entity: r.$p! }, note: 'Checked again.' }]);
    expect(w.store.fact(r.$d!).stale).toBe(1);
    expect(openFindings(w, 'deduction').map((f) => f.key)).toContain(`deduction:${r.$d}`);
  });
});

describe('6. retracting a fact never leaves what cites it uneditable', () => {
  /** A place in a polity twice over (a duplicate), and a third fact citing the duplicate. */
  function cited(w: WikiService, twin: boolean) {
    return w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'place', name: 'Rangawan' },
      { op: 'create_entity', ref: '$a', type: 'place', name: 'Ashar' },
      { op: 'create_entity', ref: '$b', type: 'place', name: 'Ashar Town' },
      ...(twin
        ? [{ op: 'set_fact', ref: '$t', subject: '$a', property: 'contained_in', value: { entity: '$p' } }]
        : []),
      {
        op: 'set_fact',
        ref: '$dup',
        subject: '$a',
        property: 'contained_in',
        value: { entity: '$p' },
        start: day(5400, 'jan', 1),
      },
      {
        op: 'set_fact',
        ref: '$c',
        subject: '$b',
        property: 'contained_in',
        value: { entity: '$p' },
        sources: ['$dup'],
      },
    ]).refs as Record<string, string>;
  }

  it('WRITE-5 with a live twin, by retract_fact alone: what cites it cites the twin, and the answer says so', () => {
    const w = importTypedWiki(14);
    const r = cited(w, true);
    const out = w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$dup! }]);
    expect(JSON.parse(w.store.fact(r.$c!).sources)).toEqual([r.$t]);
    expect(out.retractions?.join(' ')).toContain(`cites ${r.$t}, its twin, instead`);
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$c!, note: 'Checked.' }]);
  });

  it('WRITE-5 with a live twin, after a merge of events: the citer follows the twin', () => {
    const w = importTypedWiki(15);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$x', type: 'event', name: 'The Siege of Ashar' },
      { op: 'create_entity', ref: '$y', type: 'event', name: 'Siege of Ashar' },
      { op: 'set_fact', ref: '$dx', subject: '$x', property: 'date', value: { date: day(5400, 'jan', 1) } },
      {
        op: 'set_fact',
        ref: '$dy',
        subject: '$y',
        property: 'date',
        value: { date: day(5400, 'jan', 1) },
        status: 'deduction',
        sources: ['$dx'],
      },
      { op: 'create_entity', ref: '$q', type: 'place', name: 'Ashar' },
      { op: 'create_entity', ref: '$p', type: 'place', name: 'Rangawan' },
      {
        op: 'set_fact',
        ref: '$c',
        subject: '$q',
        property: 'contained_in',
        value: { entity: '$p' },
        sources: ['$dy'],
      },
    ]).refs as Record<string, string>;
    w.edit(WIKI, OWNER, [{ op: 'merge_entities', from: r.$y!, into: r.$x! }]);
    // The two dates differ in status, so both are kept on the survivor; the duplicate is then retracted.
    expect(factsOf(w, r.$x!, 'date')).toHaveLength(2);
    w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$dy! }]);
    expect(JSON.parse(w.store.fact(r.$c!).sources)).toEqual([r.$dx]);
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$c!, note: 'Checked.' }]);
  });

  it('WRITE-5 without a twin: the retraction names what cites it, the citer gets a finding and stays editable', () => {
    const w = importTypedWiki(16);
    const r = cited(w, false);
    const preview = w.previewEdit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$dup! }]).result;
    expect(preview.retractions?.join(' ')).toContain(r.$c);
    const out = w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$dup! }]);
    expect(out.retractions?.join(' ')).toContain(`${r.$c} still cites it`);
    expect(openFindings(w, 'deduction').map((f) => f.key)).toContain(`deduction:${r.$c}`);
    // Any edit to the citing fact goes through, whatever it changes.
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$c!, note: 'Checked.' }]);
    // Dropping the retracted source closes the finding.
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$c!, sources: [] }]);
    expect(openFindings(w, 'deduction').map((f) => f.key)).not.toContain(`deduction:${r.$c}`);
  });

  it('WRITE-5 a new reference to a retracted fact is still refused', () => {
    const w = importTypedWiki(17);
    const r = cited(w, false);
    w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$dup! }]);
    const more = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$z', type: 'place', name: 'Kesh' }])
      .refs as Record<string, string>;
    expect(() =>
      w.edit(WIKI, AGENT, [
        {
          op: 'set_fact',
          subject: more.$z!,
          property: 'contained_in',
          value: { entity: r.$p! },
          sources: [r.$dup!],
        },
      ]),
    ).toThrow(/retracted/);
  });
});
