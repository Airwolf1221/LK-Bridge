/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call -- route JSON */
/**
 * W3a (ADR 0113): the Wiki review page's routes, behind the owner session: list revisions in words; revert (a revert
 * too); overlap questions with both versions, settled; a wiki refuses writes while it is a shadow. W4f (ADR 0135): on the
 * imported fixture wiki in primary (the trial wiki is gone). No LegendKeeper request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture } from '../wiki/import/fixture.js';
import { inMode, startAdminStack, type AdminStack } from './helpers.js';

let dir: string;
let stack: AdminStack;
let live: WikiService;
let name: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'w3a-review-'));
  stack = await startAdminStack({
    env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' },
  });
  name = stack.runtime.projects.agentDefault().name;
  const f = buildFixture();
  live = WikiService.open(':memory:');
  await runImport(live, new BridgeReader(f.db), f.world, { wiki: name });
  stack.runtime.wiki.attach(live);
});

afterAll(async () => {
  stack.runtime.wiki.attach(null);
  live.close();
  await stack.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the Wiki review routes', () => {
  let w: WikiService;
  let block: string;
  let docUid: string;
  let edit1: string;

  beforeAll(() => {
    w = live;
    const doc = w.entity(name, 'Tarek Voss').documents[0]!;
    docUid = doc.uid;
    block = w.document(doc.uid).blocks.find((b) => b.content.type === 'paragraph')!.uid;
    // W3b: every name in new prose is linked (or a stub, or not an entity), so Tarek is a mention.
    const tarek = w.entity(name, 'Tarek Voss').uid;
    const paragraph = (text: string) => ({
      type: 'paragraph' as const,
      content: [
        { type: 'mention' as const, entity: tarek, words: 'Tarek Voss' },
        { type: 'text' as const, text: text.replace(/^Tarek Voss/u, '') },
      ],
    });
    edit1 = w.edit(name, { author: 'mcp:Claude desktop/writer', summary: 'Sharpen Tarek' }, [
      { op: 'edit_block', block, content: paragraph('Tarek Voss is a duellist of the river courts.') },
    ]).revision;
    // A later edit of the same words: reverting the first then leaves a question.
    w.edit(name, { author: 'owner', summary: 'Tarek again' }, [
      { op: 'edit_block', block, content: paragraph('Tarek Voss was a duellist, once.') },
    ]);
    // A housekeeping edit (punctuation only).
    w.edit(name, { author: 'mcp:Claude desktop/writer', housekeeping: true }, [
      { op: 'edit_block', block, content: paragraph('Tarek Voss was a duellist; once.') },
    ]);
  });

  it('lists revisions newest first, in words, with author, state, findings and whether each can be reverted', async () => {
    const r = await stack.get('/api/admin/wiki/revisions');
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ writable: true, slug: name });
    const [hk, again, first] = r.json.revisions;
    expect(hk).toMatchObject({ housekeeping: true, canRevert: true, findings: [] });
    expect(again.summary).toBe('Tarek again');
    expect(first).toMatchObject({ revision: edit1, author: 'mcp:Claude desktop/writer', state: 'verified' });
    expect(first.changes.join('\n')).toMatch(/\{\+.*river courts.*\+\}/);
    // The import's revisions are there too; a large revision is described by its first changes only.
    const imp = r.json.revisions.at(-1);
    expect(imp.author).toBe('importer');
    expect(imp.changes.length).toBeLessThanOrEqual(30);
    const short = w.reviewPage(name, { changes: 1 }).revisions.at(-1)!;
    expect(short.changes).toHaveLength(1);
    expect(short.more).toBeGreaterThan(0);
  });

  it('reverts with a clear result; an overlap leaves a question with both versions, settled by the owner', async () => {
    const r = await stack.post(`/api/admin/wiki/revisions/${edit1}/revert`);
    expect(r.status, r.text).toBe(200);
    expect(r.json.message).toMatch(new RegExp(`^Reverted ${edit1} as r_`));
    expect(r.json.message).toMatch(/left as a question/);
    const list = await stack.get('/api/admin/wiki/revisions');
    const q = list.json.questions[0];
    expect(q).toMatchObject({ kind: 'block', uid: block, canPutBack: true });
    expect(q.now).toBe('Tarek Voss was a duellist; once.');
    expect(q.earlier).not.toBe(q.now);
    expect(list.json.revisions.find((x: any) => x.revision === edit1).revertedBy).toEqual([r.json.revision]);

    const s = await stack.post(`/api/admin/wiki/questions/${q.question}/settle`, {
      choice: 'put_back',
    });
    expect(s.status, s.text).toBe(200);
    expect(s.json.message).toMatch(/^Put the earlier version back/);
    expect(w.document(docUid).blocks.find((b) => b.uid === block)!.text).toBe(q.earlier);
    expect((await stack.get('/api/admin/wiki/revisions')).json.questions).toEqual([]);

    // A revert of the revert.
    const back = await stack.post(`/api/admin/wiki/revisions/${r.json.revision}/revert`);
    expect(back.status, back.text).toBe(200);
    expect(back.json.reverted).toBe(r.json.revision);
  });

  it('a shadow wiki lists its revisions but refuses a revert', async () => {
    await inMode(stack, 'shadow', async () => {
      const l = await stack.get('/api/admin/wiki/revisions');
      expect(l.status).toBe(200);
      expect(l.json.writable).toBe(false);
      const rev = l.json.revisions[0].revision;
      const r = await stack.post(`/api/admin/wiki/revisions/${rev}/revert`);
      expect(r.status).toBe(409);
      expect(r.json.error.code).toBe('WIKI_SHADOW');
    });
  });

  it('lists the open findings and dismisses one with a reason, remembered so it is not raised again (W3b)', async () => {
    const slug = name;
    const tarek = w.store.entity(w.entity(slug, 'Tarek Voss').uid);
    const findings = new Findings(w.store);
    const raise = () =>
      findings.reconcile(w.wiki(slug).id, null, { kinds: ['identity_copy'], items: new Set() }, [
        {
          kind: 'identity_copy',
          key: 'identity_copy:test',
          entity: tarek.id,
          item: null,
          text: 'The relationship page “Tarek & Ilse” gives Tarek Voss’s Naming Culture as “Rangawan”, but his own is “Khayali”.',
        },
      ]);
    expect(raise().raised).toHaveLength(1);
    const list = await stack.get('/api/admin/wiki/findings?kind=identity_copy');
    expect(list.status, list.text).toBe(200);
    expect(list.json.findings).toEqual([
      expect.objectContaining({
        kind: 'identity_copy',
        state: 'open',
        entityName: 'Tarek Voss',
        raisedBy: null,
      }),
    ]);
    const uid = list.json.findings[0].finding;
    const d = await stack.post(`/api/admin/wiki/findings/${uid}/dismiss`, {
      reason: 'Khayali by choice',
    });
    expect(d.status, d.text).toBe(200);
    expect(d.json.message).toBe(`Dismissed ${uid} (“Khayali by choice”): it will not be raised again.`);
    expect((await stack.get('/api/admin/wiki/findings?kind=identity_copy')).json.total).toBe(0);
    expect(raise().raised).toHaveLength(0);
    const twice = await stack.post(`/api/admin/wiki/findings/${uid}/dismiss`, {});
    expect(twice.status).toBe(400);
    expect((await stack.get('/api/admin/wiki/findings?kind=nonsense')).status).toBe(400);
    const none = await stack.post('/api/admin/wiki/findings/fi_0000000000000000/dismiss', {});
    expect(none.status).toBe(404);
  });

  it('lists the pairs resolved as different events, and reopens one, checked again at once (W5b.2)', async () => {
    const date = JSON.parse(
      live.db
        .prepare<[], { value_date: string }>(
          `SELECT f.value_date FROM facts f JOIN entities e ON e.id = f.subject_id
            WHERE e.display_name = 'Coronation of Ashar' AND f.property = 'date' AND f.deleted = 0`,
        )
        .get()!.value_date,
    );
    const agent = { author: 'mcp:Claude desktop/writer' };
    for (const n of ['The Sack of Velm', 'Sack of Velm'])
      w.edit(name, agent, [
        { op: 'create_entity', ref: '$e', type: 'event', name: n, distinct: true },
        { op: 'set_fact', subject: '$e', property: 'date', value: { date } },
      ]);
    const open = await stack.get('/api/admin/wiki/findings?kind=same_event');
    expect(open.json.total).toBe(1);
    const uid = String(open.json.findings[0].finding);
    w.resolveFinding(name, uid, 'different events: two sacks of one town', [], agent.author);
    const listed = await stack.get('/api/admin/wiki/findings?state=resolved&different=1');
    expect(listed.status, listed.text).toBe(200);
    expect(listed.json.findings).toEqual([
      expect.objectContaining({
        finding: uid,
        reason: 'different events: two sacks of one town',
        different: { by: agent.author, at: expect.any(Number) },
      }),
    ]);
    const r = await stack.post(`/api/admin/wiki/findings/${uid}/reopen`, {});
    expect(r.status, r.text).toBe(200);
    expect(r.json.message).toBe(`Reopened ${uid}: the two events are listed again as likely one.`);
    expect((await stack.get('/api/admin/wiki/findings?state=resolved&different=1')).json.total).toBe(0);
    const again = await stack.post(`/api/admin/wiki/findings/${uid}/reopen`, {});
    expect(again.status).toBe(400);
    const none = await stack.post('/api/admin/wiki/findings/fi_0000000000000000/reopen', {});
    expect(none.status).toBe(404);
  });

  it('lists an occasion resolved as different events with its events, and reopens it from Review (W5b.3)', async () => {
    // A day: an occasion needs dates written to the day.
    const year = JSON.parse(
      live.db
        .prepare<[], { value_date: string }>(
          `SELECT f.value_date FROM facts f JOIN entities e ON e.id = f.subject_id
            WHERE e.display_name = 'Coronation of Ashar' AND f.property = 'date' AND f.deleted = 0`,
        )
        .get()!.value_date,
    ) as { kind: string; year?: number };
    const month = w.calendar(name).calendar.engine.definition.months[0]!.id;
    const date = { kind: 'exact', year: year.year ?? 1, month, day: 1 };
    const agent = { author: 'mcp:Claude desktop/writer' };
    const tarek = w.entity(name, 'Tarek Voss').uid;
    for (const n of ['The envoys kneel', 'Lanterns over the river', 'The amnesty proclaimed'])
      w.edit(name, agent, [
        { op: 'create_entity', ref: '$e', type: 'event', name: n, distinct: true },
        { op: 'set_fact', subject: '$e', property: 'date', value: { date } },
        { op: 'link', from: '$e', property: 'participant', to: tarek },
      ]);
    const open = await stack.get('/api/admin/wiki/findings?kind=same_event');
    const occ = (open.json.findings as { finding: string; occasion?: { events: unknown[] } }[]).find(
      (f) => f.occasion,
    )!;
    expect(occ.occasion!.events).toHaveLength(3);
    w.resolveFinding(
      name,
      occ.finding,
      'different events: the coronation’s three ceremonies',
      [],
      agent.author,
    );
    const listed = await stack.get('/api/admin/wiki/findings?state=resolved&different=1');
    expect(listed.json.findings).toEqual([
      expect.objectContaining({
        finding: occ.finding,
        occasion: expect.objectContaining({ pairs: 3, events: expect.any(Array) }),
      }),
    ]);
    const r = await stack.post(`/api/admin/wiki/findings/${occ.finding}/reopen`, {});
    expect(r.status, r.text).toBe(200);
    expect(r.json.message).toBe(
      `Reopened ${occ.finding}: the occasion’s 3 events are listed again, its pairs to decide anew.`,
    );
    expect((await stack.get('/api/admin/wiki/findings?state=resolved&different=1')).json.total).toBe(0);
  });

  it('shows whether each answer has been carried out, and the owner sets one back (W5b.3)', async () => {
    const tarek = w.entity(name, 'Tarek Voss').uid;
    const q = w.edit(name, { author: 'mcp:Claude desktop/writer' }, [
      { op: 'open_question', ref: '$q', text: 'Is Tarek the younger?', items: [tarek] },
    ]).refs.$q!;
    w.answerQuestion(name, q, { answer: 'No.' });
    const queue = await stack.get('/api/admin/wiki/questions?state=to_carry_out');
    expect(queue.status, queue.text).toBe(200);
    expect(queue.json.questions.map((x: { question: string }) => x.question)).toContain(q);
    w.markAnswer(name, q, {
      outcome: 'nothing_to_change',
      reason: 'His page says the elder.',
      author: 'mcp:a',
    });
    const answered = await stack.get('/api/admin/wiki/questions?state=answered');
    expect(
      answered.json.questions.find((x: { question: string }) => x.question === q).carryOut,
    ).toMatchObject({
      state: 'nothing_to_change',
      reason: 'His page says the elder.',
    });
    const r = await stack.post(`/api/admin/wiki/questions/${q}/to-carry-out`, {});
    expect(r.status, r.text).toBe(200);
    expect(r.json.question.carryOut).toEqual({ state: 'to_carry_out' });
    expect((await stack.post(`/api/admin/wiki/questions/${q}/to-carry-out`, {})).status).toBe(400);
    expect((await stack.get('/api/admin/wiki/questions?state=nonsense')).status).toBe(400);
  });

  it('lists the wiki’s questions and answers one, made a ruling in the owner’s words (W3b part 9)', async () => {
    const slug = name;
    const tarek = w.entity(slug, 'Tarek Voss').uid;
    const asked = w.edit(slug, { author: 'mcp:Claude desktop/writer' }, [
      { op: 'open_question', ref: '$q', text: 'Is Tarek the elder?', sides: ['yes', 'no'], items: [tarek] },
    ]).refs.$q!;
    const l = await stack.get('/api/admin/wiki/questions');
    expect(l.status, l.text).toBe(200);
    expect(l.json.writable).toBe(true);
    expect(l.json.questions).toContainEqual(
      expect.objectContaining({
        question: asked,
        sides: ['yes', 'no'],
        askedBy: 'mcp:Claude desktop/writer',
      }),
    );
    const bad = await stack.post(`/api/admin/wiki/questions/${asked}/answer`, { answer: ' ' });
    expect(bad.status).toBe(400);
    const a = await stack.post(`/api/admin/wiki/questions/${asked}/answer`, {
      answer: 'Yes, by four years.',
      ruling: { summary: 'Tarek is the elder' },
    });
    expect(a.status, a.text).toBe(200);
    expect(a.json.message).toMatch(
      new RegExp(`^Answered ${asked} \\(r_\\w+\\); your words are now ruling ru_\\w+\\.`),
    );
    const done = await stack.get('/api/admin/wiki/questions?state=answered');
    expect(done.json.questions).toContainEqual(
      expect.objectContaining({ question: asked, answer: 'Yes, by four years.', ruling: a.json.ruling }),
    );
    const again = await stack.post(`/api/admin/wiki/questions/${asked}/answer`, { answer: 'No' });
    expect(again.status).toBe(400);
    // A shadow wiki shows its questions; answering there is refused.
    await inMode(stack, 'shadow', async () => {
      const shadow = await stack.get('/api/admin/wiki/questions');
      expect(shadow.json.writable).toBe(false);
      const refused = await stack.post(`/api/admin/wiki/questions/${asked}/answer`, { answer: 'x' });
      expect(refused.status).toBe(409);
      expect(refused.json.error.code).toBe('WIKI_SHADOW');
    });
  });

  it('W4c.6: an answer to a question about a point settles the point when the owner says so', async () => {
    const slug = name;
    const tarek = w.entity(slug, 'Tarek Voss').uid;
    const { refs } = w.edit(slug, { author: 'mcp:Claude desktop/writer' }, [
      { op: 'record_point', ref: '$u', entity: tarek, text: 'His mother’s name.' },
      { op: 'open_question', ref: '$q', text: 'What was Tarek’s mother called?', point: '$u' },
    ]);
    const l = await stack.get('/api/admin/wiki/questions');
    expect(l.json.questions).toContainEqual(
      expect.objectContaining({
        question: refs.$q,
        point: { uid: refs.$u, text: 'His mother’s name.', state: 'open' },
      }),
    );
    // Points are not questions: never listed there.
    expect(l.json.questions.map((q: { text: string }) => q.text)).not.toContain('His mother’s name.');
    const bad = await stack.post(`/api/admin/wiki/questions/${refs.$q}/answer`, {
      answer: 'Sabra.',
      settles: 'yes',
    });
    expect(bad.status).toBe(400);
    const a = await stack.post(`/api/admin/wiki/questions/${refs.$q}/answer`, {
      answer: 'Sabra.',
      settles: true,
    });
    expect(a.status, a.text).toBe(200);
    expect(w.store.point(refs.$u!)).toMatchObject({ state: 'settled', settlement: 'Sabra.' });
  });

  it('refuses a bad choice and an unknown revision', async () => {
    const bad = await stack.post('/api/admin/wiki/questions/q_x/settle', { choice: 'maybe' });
    expect(bad.status).toBe(400);
    const none = await stack.post('/api/admin/wiki/revisions/r_0000000000000000/revert');
    expect(none.status).toBe(404);
  });
});
