/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call -- route JSON */
/**
 * W3a (ADR 0112): the trial wiki and the Wiki review page's routes, behind the owner session: clone and throw away
 * the trial; list revisions in words; revert (a revert too); overlap questions with both versions, settled; the live
 * wiki refuses writes while it is a shadow. No LegendKeeper request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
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

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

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
    expect(first).toMatchObject({ revision: edit1, author: 'mcp:Claude desktop/writer', state: 'applied' });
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

  it('refuses a bad choice and an unknown revision', async () => {
    const bad = await stack.post('/api/admin/wiki/questions/q_x/settle?wiki=trial', { choice: 'maybe' });
    expect(bad.status).toBe(400);
    const none = await stack.post('/api/admin/wiki/revisions/r_0000000000000000/revert?wiki=trial');
    expect(none.status).toBe(404);
  });
});
