/**
 * WRITE-4b (issue #423; ADR 0169, amended on the owner's decision of 25 December 2026): a ruling made by an answer whose
 * revision was reverted before migration 0056 (when a revert left rulings standing) is withdrawn by a once-only start-up
 * pass, in one revision that reverting puts back. A ruling recorded with `wiki_ruling` and reverted the old way is left
 * standing, and counted.
 */
import { describe, expect, it } from 'vitest';
import type { WikiService } from '../../src/wiki/service.js';
import { REVERTED_ANSWERS_RULINGS, runUpgrades, UPGRADES } from '../../src/wiki/upgrades.js';
import { freshWiki, WIKI } from './helpers.js';

/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers */

const OWNER = { author: 'owner' };
const AGENT = { author: 'mcp:Claude desktop/writer' };

/** A question about Mehrana, answered by the owner as a ruling. */
function answered(w: WikiService, answer = 'Blue', type = 'character') {
  const r = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$m', type, name: 'Mehrana' }]).refs as {
    $m: string;
  };
  const asked = w.edit(WIKI, AGENT, [
    { op: 'open_question', ref: '$q', text: 'What colour were Mehrana’s eyes?', items: [r.$m] },
  ]).refs as { $q: string };
  const a = w.answerQuestion(WIKI, asked.$q, { answer, ruling: { summary: `Her eyes were ${answer}` } });
  return { m: r.$m, q: asked.$q, answer: a.revision, ruling: a.ruling! };
}

/** Reverts `revision` as a revert did before migration 0056: whatever rulings it made are left standing. */
function revertTheOldWay(w: WikiService, revision: string): string {
  const back = w.revert(WIKI, revision, OWNER);
  const id = w.db
    .prepare<[string], { id: number }>('SELECT id FROM revisions WHERE uid = ?')
    .get(back.revision)!.id;
  w.db.prepare('DELETE FROM ruling_withdrawals WHERE revision_id = ?').run(id);
  w.db
    .prepare("DELETE FROM side_effects WHERE revision_id = ? AND do_stmt LIKE '%ruling_withdrawals%'")
    .run(id);
  return back.revision;
}

const pass = (w: WikiService) => runUpgrades(w, [REVERTED_ANSWERS_RULINGS])[0]!;
const citing = (w: WikiService, m: string, ruling: string, text = 'Blue-eyed') =>
  w.edit(WIKI, AGENT, [
    { op: 'set_fact', subject: m, property: 'divinity', value: { text }, rulings: [ruling] },
  ]);
const count = (w: WikiService, table: string) =>
  w.db.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;

describe('WRITE-4b the rulings of answers reverted before WRITE-4', () => {
  it('WRITE-4b an answer reverted the old way: the pass withdraws its ruling in one revision', () => {
    const w = freshWiki(41);
    const x = answered(w, 'Blue', 'place');
    revertTheOldWay(w, x.answer);
    expect(w.store.rulingWithdrawal(x.ruling)).toBeNull();
    // Answered again in words only: the old ruling is all that holds up deleting the page.
    w.answerQuestion(WIKI, x.q, { answer: 'Nobody knows.' });
    expect(() => w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity: x.m }])).toThrow(/1 ruling/);
    expect(UPGRADES).toContain(REVERTED_ANSWERS_RULINGS);
    const revisions = count(w, 'revisions');
    const findings = count(w, 'findings');
    const due = count(w, 'enrichment_due');
    const questions = w.db.prepare('SELECT uid, state, answer FROM questions ORDER BY id').all();

    const report = pass(w);
    expect(report.counts).toMatchObject({ withdrawn: 1, rulings: [x.ruling], rulingsLeft: 0, left: [] });
    const [rev] = report.counts.revisions as string[];
    expect(rev).toMatch(/^r_/);
    expect(count(w, 'revisions')).toBe(revisions + 1);
    expect(w.store.rulingWithdrawal(x.ruling)).toEqual({ revision: rev, at: expect.any(Number) });
    const row = w.revisions.revision(rev!);
    expect(row).toMatchObject({ author: 'bridge (write4b-reverted-answers-rulings-withdrawn)' });
    expect(row.summary).toContain(`${x.ruling} (“Her eyes were Blue”)`);
    // Nothing else changes, and nothing is made due or raised.
    expect(count(w, 'findings')).toBe(findings);
    expect(count(w, 'enrichment_due')).toBe(due);
    expect(w.db.prepare('SELECT uid, state, answer FROM questions ORDER BY id').all()).toEqual(questions);
    expect(w.db.prepare('SELECT words FROM rulings WHERE uid = ?').get(x.ruling)).toEqual({ words: 'Blue' });

    // Refused as a new citation, shown as withdrawn, holding nothing up.
    expect(() => citing(w, x.m, x.ruling)).toThrow(
      new RegExp(`Ruling ${x.ruling} was withdrawn by ${rev} .*it can't be cited`),
    );
    expect(w.rulingsAbout(WIKI, [x.m]).rulings).toEqual([
      expect.objectContaining({ ruling: x.ruling, withdrawn: expect.objectContaining({ by: rev }) }),
    ]);
    w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity: x.m }]);
    expect(w.store.entity(x.m).deleted).toBe(1);
  });

  it('WRITE-4b what rests on the ruling stays, is listed in the revision’s words, and shows it withdrawn', () => {
    const w = freshWiki(42);
    const x = answered(w);
    citing(w, x.m, x.ruling);
    const fact = w.db
      .prepare<[string], { uid: string }>(
        `SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'divinity'`,
      )
      .get(x.m)!.uid;
    revertTheOldWay(w, x.answer);
    const report = pass(w);
    const [rev] = report.counts.revisions as string[];
    expect(w.revisions.revision(rev!).summary).toContain(`, on which ${fact} still rests`);
    expect(w.store.factState(w.store.fact(fact)).rulings).toEqual([x.ruling]);
    expect(w.why(fact).rulings[0]).toMatchObject({ uid: x.ruling, withdrawn: { by: rev } });
  });

  it('WRITE-4b an answer reverted and then re-applied is left standing', () => {
    const w = freshWiki(43);
    const x = answered(w);
    const back = revertTheOldWay(w, x.answer);
    w.revert(WIKI, back, OWNER);
    const report = pass(w);
    expect(report.counts).toMatchObject({ withdrawn: 0, rulings: [], revisions: [] });
    expect(w.store.rulingWithdrawal(x.ruling)).toBeNull();
  });

  it('WRITE-4b a ruling already withdrawn by a revert is left alone', () => {
    const w = freshWiki(44);
    const x = answered(w);
    const back = w.revert(WIKI, x.answer, OWNER);
    const report = pass(w);
    expect(report.counts).toMatchObject({ withdrawn: 0, revisions: [] });
    expect(w.store.rulingWithdrawal(x.ruling)).toEqual({ revision: back.revision, at: expect.any(Number) });
    expect(count(w, 'ruling_withdrawals')).toBe(1);
  });

  it('WRITE-4b a wiki_ruling revision reverted the old way is left standing and counted', () => {
    const w = freshWiki(45);
    const x = answered(w);
    revertTheOldWay(w, x.answer);
    const owned = w.edit(WIKI, OWNER, [
      {
        op: 'create_ruling',
        ref: '$r',
        summary: 'Mehrana is tall',
        words: 'She is tall.',
        decidedOn: '2026-12-01',
      },
    ]);
    const own = (owned.refs as { $r: string }).$r;
    revertTheOldWay(w, owned.revision);
    const report = pass(w);
    expect(report.counts).toMatchObject({ withdrawn: 1, rulings: [x.ruling], rulingsLeft: 1, left: [own] });
    expect(w.store.rulingWithdrawal(own)).toBeNull();
  });

  it('WRITE-4b reverting the pass’s revision restores every ruling it withdrew, and says so', () => {
    const w = freshWiki(46);
    const a = answered(w, 'Blue');
    const b = answered(w, 'Grey');
    revertTheOldWay(w, a.answer);
    revertTheOldWay(w, b.answer);
    const report = pass(w);
    expect(report.counts).toMatchObject({ withdrawn: 2, rulings: [a.ruling, b.ruling] });
    const [rev] = report.counts.revisions as string[];
    const back = w.revert(WIKI, rev!, OWNER);
    for (const x of [a, b]) expect(w.store.rulingWithdrawal(x.ruling)).toBeNull();
    expect(back.revert!.standAgain).toEqual([
      { ruling: a.ruling, summary: 'Her eyes were Blue' },
      { ruling: b.ruling, summary: 'Her eyes were Grey' },
    ]);
    expect(w.revertInWords(back)).toContain(`put back the ruling ${a.ruling} (“Her eyes were Blue”)`);
    citing(w, a.m, a.ruling);
    // And reverting that withdraws them again.
    w.revert(WIKI, back.revision, OWNER);
    for (const x of [a, b]) expect(w.store.rulingWithdrawal(x.ruling)).toMatchObject({ revision: rev });
  });

  it('WRITE-4b running start-up twice withdraws nothing the second time', () => {
    const w = freshWiki(47);
    const x = answered(w);
    revertTheOldWay(w, x.answer);
    expect(pass(w).counts).toMatchObject({ withdrawn: 1 });
    expect(runUpgrades(w, [REVERTED_ANSWERS_RULINGS])).toEqual([]);
    // Even forgotten, the pass finds nothing left to do.
    w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(REVERTED_ANSWERS_RULINGS.name);
    expect(pass(w).counts).toMatchObject({ withdrawn: 0, revisions: [] });
    expect(count(w, 'ruling_withdrawals')).toBe(1);
  });

  it('WRITE-4b with nothing to withdraw: no revision, and counts of none', () => {
    const w = freshWiki(48);
    answered(w);
    const revisions = count(w, 'revisions');
    expect(pass(w).counts).toEqual({
      checked: 1,
      withdrawn: 0,
      rulings: [],
      revisions: [],
      rulingsLeft: 0,
      left: [],
      ms: expect.any(Number),
    });
    expect(count(w, 'revisions')).toBe(revisions);
  });
});
