/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call -- route JSON */
/**
 * W3a (ADR 0113): the trial wiki and the Wiki review page's routes, behind the owner session: clone and throw away
 * the trial; list revisions in words; revert (a revert too); overlap questions with both versions, settled; the live
 * wiki refuses writes while it is a shadow. No LegendKeeper request.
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
import { startAdminStack, type AdminStack } from './helpers.js';

let dir: string;
let stack: AdminStack;
let live: WikiService;
let name: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'w3a-review-'));
  stack = await startAdminStack({
    env: { WIKI_ENABLED: 'true', WIKI_TRIAL_DB_PATH: join(dir, 'trial', 'wiki-trial.db') },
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

describe('the trial wiki routes', () => {
  it('say there is none, clone one with a clear result, and throw it away', async () => {
    const lk = stack.mock.calls.length;
    const none = await stack.get('/api/admin/wiki/trial');
    expect(none.status).toBe(200);
    expect(none.json).toMatchObject({ available: true, exists: false, slug: `${name}-trial` });
    const listed = await stack.get('/api/admin/wiki/revisions');
    expect(listed.status).toBe(404);
    expect(listed.json.error.code).toBe('WIKI_NO_TRIAL');

    const c = await stack.post('/api/admin/wiki/trial/clone');
    expect(c.status, c.text).toBe(200);
    expect(c.json.message).toMatch(/^Cloned .* into the trial wiki .*The live wiki is unchanged\.$/);
    const now = await stack.get('/api/admin/wiki/trial');
    expect(now.json).toMatchObject({ exists: true });
    expect(now.json.entities).toBeGreaterThan(0);

    const d = await stack.post('/api/admin/wiki/trial/discard');
    expect(d.json).toMatchObject({ discarded: true });
    expect(d.json.message).toMatch(/^Threw the trial wiki away/);
    expect((await stack.get('/api/admin/wiki/trial')).json.exists).toBe(false);
    expect(stack.mock.calls.length).toBe(lk);
  });
});

describe('the Wiki review routes', () => {
  let trial: WikiService;
  let block: string;
  let docUid: string;
  let edit1: string;

  beforeAll(async () => {
    await stack.post('/api/admin/wiki/trial/clone');
    trial = stack.runtime.wiki.trial!.wiki()!;
    const doc = trial.entity(`${name}-trial`, 'Tarek Voss').documents[0]!;
    docUid = doc.uid;
    block = trial.document(doc.uid).blocks.find((b) => b.content.type === 'paragraph')!.uid;
    // W3b: every name in new prose is linked (or a stub, or not an entity), so Tarek is a mention.
    const tarek = trial.entity(`${name}-trial`, 'Tarek Voss').uid;
    const paragraph = (text: string) => ({
      type: 'paragraph' as const,
      content: [
        { type: 'mention' as const, entity: tarek, words: 'Tarek Voss' },
        { type: 'text' as const, text: text.replace(/^Tarek Voss/u, '') },
      ],
    });
    edit1 = trial.edit(`${name}-trial`, { author: 'mcp:Claude desktop/writer', summary: 'Sharpen Tarek' }, [
      { op: 'edit_block', block, content: paragraph('Tarek Voss is a duellist of the river courts.') },
    ]).revision;
    // A later edit of the same words: reverting the first then leaves a question.
    trial.edit(`${name}-trial`, { author: 'owner', summary: 'Tarek again' }, [
      { op: 'edit_block', block, content: paragraph('Tarek Voss was a duellist, once.') },
    ]);
    // A housekeeping edit (punctuation only).
    trial.edit(`${name}-trial`, { author: 'mcp:Claude desktop/writer', housekeeping: true }, [
      { op: 'edit_block', block, content: paragraph('Tarek Voss was a duellist; once.') },
    ]);
  });

  it('lists revisions newest first, in words, with author, state, findings and whether each can be reverted', async () => {
    const r = await stack.get('/api/admin/wiki/revisions?wiki=trial');
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ wiki: 'trial', writable: true, slug: `${name}-trial` });
    const [hk, again, first] = r.json.revisions;
    expect(hk).toMatchObject({ housekeeping: true, canRevert: true, findings: [] });
    expect(again.summary).toBe('Tarek again');
    expect(first).toMatchObject({ revision: edit1, author: 'mcp:Claude desktop/writer', state: 'verified' });
    expect(first.changes.join('\n')).toMatch(/\{\+.*river courts.*\+\}/);
    // The import's revisions are there too; a large revision is described by its first changes only.
    const imp = r.json.revisions.at(-1);
    expect(imp.author).toBe('importer');
    expect(imp.changes.length).toBeLessThanOrEqual(30);
    const short = trial.reviewPage(`${name}-trial`, { changes: 1 }).revisions.at(-1)!;
    expect(short.changes).toHaveLength(1);
    expect(short.more).toBeGreaterThan(0);
  });

  it('reverts with a clear result; an overlap leaves a question with both versions, settled by the owner', async () => {
    const r = await stack.post(`/api/admin/wiki/revisions/${edit1}/revert?wiki=trial`);
    expect(r.status, r.text).toBe(200);
    expect(r.json.message).toMatch(new RegExp(`^Reverted ${edit1} as r_`));
    expect(r.json.message).toMatch(/left as a question/);
    const list = await stack.get('/api/admin/wiki/revisions?wiki=trial');
    const q = list.json.questions[0];
    expect(q).toMatchObject({ kind: 'block', uid: block, canPutBack: true });
    expect(q.now).toBe('Tarek Voss was a duellist; once.');
    expect(q.earlier).not.toBe(q.now);
    expect(list.json.revisions.find((x: any) => x.revision === edit1).revertedBy).toEqual([r.json.revision]);

    const s = await stack.post(`/api/admin/wiki/questions/${q.question}/settle?wiki=trial`, {
      choice: 'put_back',
    });
    expect(s.status, s.text).toBe(200);
    expect(s.json.message).toMatch(/^Put the earlier version back/);
    expect(trial.document(docUid).blocks.find((b) => b.uid === block)!.text).toBe(q.earlier);
    expect((await stack.get('/api/admin/wiki/revisions?wiki=trial')).json.questions).toEqual([]);

    // A revert of the revert.
    const back = await stack.post(`/api/admin/wiki/revisions/${r.json.revision}/revert?wiki=trial`);
    expect(back.status, back.text).toBe(200);
    expect(back.json.reverted).toBe(r.json.revision);
  });

  it('the live wiki lists its revisions but refuses a revert while it is a shadow', async () => {
    const l = await stack.get('/api/admin/wiki/revisions?wiki=live');
    expect(l.status).toBe(200);
    expect(l.json.writable).toBe(false);
    const rev = l.json.revisions[0].revision;
    const r = await stack.post(`/api/admin/wiki/revisions/${rev}/revert?wiki=live`);
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('WIKI_SHADOW');
  });

  it('lists the open findings and dismisses one with a reason, remembered so it is not raised again (W3b)', async () => {
    const slug = `${name}-trial`;
    const tarek = trial.store.entity(trial.entity(slug, 'Tarek Voss').uid);
    const findings = new Findings(trial.store);
    const raise = () =>
      findings.reconcile(trial.wiki(slug).id, null, { kinds: ['identity_copy'], items: new Set() }, [
        {
          kind: 'identity_copy',
          key: 'identity_copy:test',
          entity: tarek.id,
          item: null,
          text: 'The relationship page “Tarek & Ilse” gives Tarek Voss’s Naming Culture as “Rangawan”, but his own is “Khayali”.',
        },
      ]);
    expect(raise().raised).toHaveLength(1);
    const list = await stack.get('/api/admin/wiki/findings?wiki=trial&kind=identity_copy');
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
    const d = await stack.post(`/api/admin/wiki/findings/${uid}/dismiss?wiki=trial`, {
      reason: 'Khayali by choice',
    });
    expect(d.status, d.text).toBe(200);
    expect(d.json.message).toBe(`Dismissed ${uid} (“Khayali by choice”): it will not be raised again.`);
    expect((await stack.get('/api/admin/wiki/findings?wiki=trial&kind=identity_copy')).json.total).toBe(0);
    expect(raise().raised).toHaveLength(0);
    const twice = await stack.post(`/api/admin/wiki/findings/${uid}/dismiss?wiki=trial`, {});
    expect(twice.status).toBe(400);
    expect((await stack.get('/api/admin/wiki/findings?wiki=trial&kind=nonsense')).status).toBe(400);
    const none = await stack.post('/api/admin/wiki/findings/fi_0000000000000000/dismiss?wiki=trial', {});
    expect(none.status).toBe(404);
  });

  it('lists the wiki’s questions and answers one, made a ruling in the owner’s words (W3b part 9)', async () => {
    const slug = `${name}-trial`;
    const tarek = trial.entity(slug, 'Tarek Voss').uid;
    const asked = trial.edit(slug, { author: 'mcp:Claude desktop/writer' }, [
      { op: 'open_question', ref: '$q', text: 'Is Tarek the elder?', sides: ['yes', 'no'], items: [tarek] },
    ]).refs.$q!;
    const l = await stack.get('/api/admin/wiki/questions?wiki=trial');
    expect(l.status, l.text).toBe(200);
    expect(l.json.writable).toBe(true);
    expect(l.json.questions).toContainEqual(
      expect.objectContaining({
        question: asked,
        sides: ['yes', 'no'],
        askedBy: 'mcp:Claude desktop/writer',
      }),
    );
    const bad = await stack.post(`/api/admin/wiki/questions/${asked}/answer?wiki=trial`, { answer: ' ' });
    expect(bad.status).toBe(400);
    const a = await stack.post(`/api/admin/wiki/questions/${asked}/answer?wiki=trial`, {
      answer: 'Yes, by four years.',
      ruling: { summary: 'Tarek is the elder' },
    });
    expect(a.status, a.text).toBe(200);
    expect(a.json.message).toMatch(
      new RegExp(`^Answered ${asked} \\(r_\\w+\\); your words are now ruling ru_\\w+\\.`),
    );
    const done = await stack.get('/api/admin/wiki/questions?wiki=trial&state=answered');
    expect(done.json.questions).toContainEqual(
      expect.objectContaining({ question: asked, answer: 'Yes, by four years.', ruling: a.json.ruling }),
    );
    const again = await stack.post(`/api/admin/wiki/questions/${asked}/answer?wiki=trial`, { answer: 'No' });
    expect(again.status).toBe(400);
    // The live wiki shows its questions; while it is a shadow, answering there is refused.
    const live = await stack.get('/api/admin/wiki/questions?wiki=live');
    expect(live.json.writable).toBe(false);
    const refused = await stack.post(`/api/admin/wiki/questions/${asked}/answer?wiki=live`, { answer: 'x' });
    expect(refused.status).toBe(409);
    expect(refused.json.error.code).toBe('WIKI_SHADOW');
  });

  it('W4c.6: an answer to a question about a point settles the point when the owner says so', async () => {
    const slug = `${name}-trial`;
    const tarek = trial.entity(slug, 'Tarek Voss').uid;
    const { refs } = trial.edit(slug, { author: 'mcp:Claude desktop/writer' }, [
      { op: 'record_point', ref: '$u', entity: tarek, text: 'His mother’s name.' },
      { op: 'open_question', ref: '$q', text: 'What was Tarek’s mother called?', point: '$u' },
    ]);
    const l = await stack.get('/api/admin/wiki/questions?wiki=trial');
    expect(l.json.questions).toContainEqual(
      expect.objectContaining({
        question: refs.$q,
        point: { uid: refs.$u, text: 'His mother’s name.', state: 'open' },
      }),
    );
    // Points are not questions: never listed there.
    expect(l.json.questions.map((q: { text: string }) => q.text)).not.toContain('His mother’s name.');
    const bad = await stack.post(`/api/admin/wiki/questions/${refs.$q}/answer?wiki=trial`, {
      answer: 'Sabra.',
      settles: 'yes',
    });
    expect(bad.status).toBe(400);
    const a = await stack.post(`/api/admin/wiki/questions/${refs.$q}/answer?wiki=trial`, {
      answer: 'Sabra.',
      settles: true,
    });
    expect(a.status, a.text).toBe(200);
    expect(trial.store.point(refs.$u!)).toMatchObject({ state: 'settled', settlement: 'Sabra.' });
  });

  it('refuses a bad choice and an unknown revision', async () => {
    const bad = await stack.post('/api/admin/wiki/questions/q_x/settle?wiki=trial', { choice: 'maybe' });
    expect(bad.status).toBe(400);
    const none = await stack.post('/api/admin/wiki/revisions/r_0000000000000000/revert?wiki=trial');
    expect(none.status).toBe(404);
  });
});
