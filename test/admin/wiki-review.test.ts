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
import { Findings } from '../../src/wiki/checks/findings.js';
import { checkCanonDocuments, DEFAULT_CANON } from '../../src/wiki/checks/canon.js';
import type { WikiService } from '../../src/wiki/service.js';
import { frozenWiki, worldFor } from '../wiki/frozen/worlds.js';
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
  live = frozenWiki(worldFor('fixture', name));
  stack.runtime.wiki.attach(live);
});

afterAll(async () => {
  stack.runtime.wiki.attach(null);
  live.close();
  await stack.close();
  rmSync(dir, { recursive: true, force: true });
});

it('only the dashboard owner can inspect, approve and revoke an exact source-boundary reference', async () => {
  const beforeSettings = live.store.canon;
  live.store.canon = { ...DEFAULT_CANON, phrases: () => ['System mechanics'] };
  try {
    const sentence =
      'This source does not define universal logistics doctrine, new military institutions, ranks, units or System mechanics.';
    const refs = live.edit(name, { author: 'importer' }, [
      { op: 'create_entity', ref: '$e', type: 'polity', name: 'Approval fixture' },
      { op: 'create_document', ref: '$d', entity: '$e', name: 'Reference' },
      {
        op: 'insert_block',
        ref: '$b',
        document: '$d',
        content: { type: 'paragraph', content: [{ type: 'text', text: sentence }] },
      },
    ]).refs;
    const wiki = live.wiki(name).id;
    const findings = new Findings(live.store);
    const [row] = findings.reconcile(
      wiki,
      null,
      { kinds: [], items: new Set() },
      checkCanonDocuments(live.store, wiki, [live.store.entity(refs.$e!).id]).found,
    ).raised;
    const path = `/api/admin/wiki/findings/${row!.uid}/source-boundaries`;
    const preview = await stack.get(path);
    expect(preview.status, preview.text).toBe(200);
    expect(preview.json.passages).toMatchObject([
      { document: refs.$d, block: refs.$b, sentence, phrase: 'System mechanics' },
    ]);
    const body = { version: preview.json.passages[0].version, reason: 'Checked the source boundary' };
    const profile = stack.policy.commands.createProfile('owner', {
      label: 'Approval test agent',
      kind: 'other',
    });
    const pat = stack.services.pats.create({ name: 'agent fixture', profileId: profile.id }).token;
    const agent = { cookie: null, authorization: `Bearer ${pat}` };
    expect((await stack.get(path, agent)).status).toBe(401);
    expect((await stack.post(path, body, agent)).status).toBe(401);
    expect((await stack.post(path, body, { csrf: null })).status).toBe(403);
    expect((await stack.post(path, body, { origin: 'https://other.test' })).status).toBe(403);
    expect((await stack.post(path, { ...body, version: '0'.repeat(64) })).status).toBe(409);
    expect((await stack.post(path, { ...body, reason: '' })).status).toBe(400);
    expect(findings.finding(row!.uid).state).toBe('open');
    const approved = await stack.post(path, body);
    expect(approved.status, approved.text).toBe(200);
    expect(findings.finding(row!.uid).state).toBe('resolved');
    const list = '/api/admin/wiki/source-boundary-approvals';
    const result = await stack.get(list);
    expect(result.json.approvals).toMatchObject([
      { active: true, approvedBy: stack.services.config.owner.username, reason: body.reason },
    ]);
    const revoke = `${list}/${result.json.approvals[0].id}/revoke`;
    expect((await stack.post(revoke, { reason: 'Redo review' }, agent)).status).toBe(401);
    expect((await stack.post(revoke, { reason: 'Redo review' }, { csrf: null })).status).toBe(403);
    expect((await stack.post(revoke, { reason: 'Redo review' })).status).toBe(200);
    expect((await stack.get(list)).json.approvals).toEqual([]);
    expect(findings.list(wiki, { entity: row!.entity_id! }).findings[0]!.key).toBe(row!.key);
    expect(live.store.block(refs.$b!).text).toBe(sentence);
  } finally {
    live.store.canon = beforeSettings;
  }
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

    // WRITE-4 (ADR 0169): a version other than the one shown is refused, with the passage's words now.
    const stale = await stack.post(`/api/admin/wiki/questions/${q.question}/settle`, {
      choice: 'put_back',
      seen: '0000000000000000',
    });
    expect(stale.status, stale.text).toBe(409);
    expect(stale.json.error.message).toContain('It now reads: Tarek Voss was a duellist; once.');
    expect(q.nowVersion).toMatch(/^[0-9a-f]{16}$/);
    const s = await stack.post(`/api/admin/wiki/questions/${q.question}/settle`, {
      choice: 'put_back',
      seen: q.nowVersion,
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

  it('filters the complete history before counting and paging, with stable ties', async () => {
    const author = 'mcp:Atlas/nightly';
    const workstream = w.workstream(name, 'Trade routes', author);
    const entity = w.entity(name, 'Tarek Voss').uid;
    const ids = ['Winter', 'Spring', 'Summer'].map(
      (season, i) =>
        w.edit(name, { author: i === 1 ? 'mcp:Atlas/writer' : author, workstream }, [
          { op: 'open_question', ref: '$q', text: season + ' voyage?', items: i === 1 ? [] : [entity] },
        ]).refs.$q!,
    );
    const list = async (query: string, state = 'answered') => {
      const r = await stack.get('/api/admin/wiki/questions?state=' + state + '&' + query);
      expect(r.status, r.text).toBe(200);
      return r.json as { total: number; questions: { question: string }[] };
    };
    const stream = 'workstream=' + workstream;
    const open = await list(stream + '&limit=1&offset=1', 'open');
    expect(open.total).toBe(3);
    expect(open.questions).toHaveLength(1);
    for (const [i, id] of ids.entries()) {
      w.answerQuestion(name, id, { answer: i === 1 ? 'By river.' : 'By sea.' });
      w.db
        .prepare('UPDATE questions SET created_at=?, answered_at=? WHERE uid=?')
        .run(100 + i, 1000 + (i === 0 ? 1 : 0), id);
    }
    w.markAnswer(name, ids[1]!, {
      answerVersion: w.questions(name, { uid: ids[1]!, state: 'answered' }).questions[0]!.answerVersion!,
      outcome: 'nothing_to_change',
      reason: 'Already recorded.',
    });
    // TOOL-6: the revision cited names the question, so it has to do with what it asks.
    const revision = w.edit(name, { author, summary: `Follow-up to ${ids[2]!}` }, [
      { op: 'open_question', text: 'A follow-up?' },
    ]).revision;
    const marked = w.markAnswer(name, ids[2]!, {
      answerVersion: w.questions(name, { uid: ids[2]!, state: 'answered' }).questions[0]!.answerVersion!,
      outcome: 'carried_out',
      revisions: [revision],
    });
    const match = async (query: string, expected: string[]) => {
      const r = await list(stream + '&' + query);
      expect(r.total).toBe(expected.length);
      expect(r.questions.map((q: { question: string }) => q.question)).toEqual(expected);
    };
    await match('', [ids[0]!, ids[2]!, ids[1]!]);
    await match('sort=asked&direction=asc', ids);
    await match('sort=asked&direction=desc', [...ids].reverse());
    await match('sort=answered&direction=asc', [ids[1]!, ids[2]!, ids[0]!]);
    await match('carryOut=to_carry_out', [ids[0]!]);
    await match('carryOut=nothing_to_change', [ids[1]!]);
    await match('carryOut=carried_out', [ids[2]!]);
    await match('connection=Atlas', [ids[0]!, ids[2]!, ids[1]!]);
    await match('connection=Elsewhere', []);
    await match('entity=' + entity, [ids[0]!, ids[2]!]);
    await match('text=RIVER', [ids[1]!]);
    await match('text=winter', [ids[0]!]);
    await match('answeredFrom=1970-01-01T00:00:01.001Z', [ids[0]!]);
    await match('answeredBefore=1970-01-01T00:00:01.001Z', [ids[2]!, ids[1]!]);
    const page = await list(stream + '&connection=Atlas&entity=' + entity + '&text=sea&offset=1&limit=1');
    expect(page.total).toBe(2);
    expect(page.questions).toMatchObject([
      { question: ids[2], records: [{ uid: entity }], workstream: { uid: workstream } },
    ]);
    const back = await stack.post('/api/admin/wiki/questions/' + ids[2] + '/to-carry-out', {
      reason: 'Check the tide.',
      decisionVersion: marked.carryOut!.decisionVersion,
    });
    expect(back.json.question.history).toMatchObject([
      { reason: 'Check the tide.', previous: { revisions: [revision] } },
    ]);
    await match('carryOut=to_carry_out', [ids[0]!, ids[2]!]);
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
    const marked = w.markAnswer(name, q, {
      answerVersion: w.questions(name, { uid: q, state: 'answered' }).questions[0]!.answerVersion!,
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
    expect((await stack.post(`/api/admin/wiki/questions/${q}/to-carry-out`, { reason: ' ' })).status).toBe(
      400,
    );
    const r = await stack.post(`/api/admin/wiki/questions/${q}/to-carry-out`, {
      reason: 'Check his birth date.',
      decisionVersion: marked.carryOut!.decisionVersion,
    });
    expect(r.json.question.history).toMatchObject([
      { reason: 'Check his birth date.', previous: { reason: 'His page says the elder.' } },
    ]);
    expect(r.status, r.text).toBe(200);
    expect(r.json.question.carryOut).toEqual({ state: 'to_carry_out' });
    expect((await stack.post(`/api/admin/wiki/questions/${q}/to-carry-out`, {})).status).toBe(400);
    expect((await stack.get('/api/admin/wiki/questions?state=nonsense')).status).toBe(400);
  });

  it('FB-113 sets a nothing-to-change answer back using the answered table’s decision version', async () => {
    // TOOL-6: not the words of the question above, which the owner has already answered.
    const tarek = w.entity(name, 'Tarek Voss').uid;
    const q = w.edit(name, { author: 'mcp:Claude desktop/writer' }, [
      { op: 'open_question', ref: '$q', text: 'Is Tarek the younger of the two?', items: [tarek] },
    ]).refs.$q!;
    w.answerQuestion(name, q, { answer: 'No.' });
    const queue = await stack.get('/api/admin/wiki/questions?state=to_carry_out');
    expect(queue.status, queue.text).toBe(200);
    expect(queue.json.questions.map((x: { question: string }) => x.question)).toContain(q);
    w.markAnswer(name, q, {
      answerVersion: w.questions(name, { uid: q, state: 'answered' }).questions[0]!.answerVersion!,
      outcome: 'nothing_to_change',
      reason: 'His page says the elder.',
      author: 'mcp:a',
    });
    // Simulate a decision without a stored version (the column is nullable).
    w.db
      .prepare(
        'UPDATE answer_outcomes SET decision_version=NULL WHERE question_id=(SELECT id FROM questions WHERE uid=?)',
      )
      .run(q);
    const answered = await stack.get('/api/admin/wiki/questions?state=answered&uid=' + q);
    const decision = answered.json.questions[0].carryOut;
    expect(decision).toMatchObject({
      decisionVersion: expect.stringMatching(/.+/),
      state: 'nothing_to_change',
      reason: 'His page says the elder.',
    });
    expect(
      (
        await stack.post(`/api/admin/wiki/questions/${q}/to-carry-out`, {
          reason: ' ',
          decisionVersion: decision.decisionVersion,
        })
      ).status,
    ).toBe(400);
    const stale = await stack.post(`/api/admin/wiki/questions/${q}/to-carry-out`, {
      reason: 'Check his birth date.',
      decisionVersion: 'old',
    });
    expect(stale.status).toBe(409);
    expect(stale.json.error.message).toContain('The decision has changed');
    const r = await stack.post(`/api/admin/wiki/questions/${q}/to-carry-out`, {
      reason: 'Check his birth date.',
      decisionVersion: decision.decisionVersion,
    });
    expect(r.json.question.history).toMatchObject([
      { reason: 'Check his birth date.', previous: { reason: 'His page says the elder.' } },
    ]);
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
