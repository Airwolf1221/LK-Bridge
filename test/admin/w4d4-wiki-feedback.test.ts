/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- route JSON */
/**
 * W4d.4 (ADR 0131): the Feedback page's routes, behind the owner session. The live wiki's log is the default and the
 * owner may note and set statuses there while the wiki is a shadow (the log is not canon); fixed needs its version; the
 * brief is Markdown. No LegendKeeper request.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Feedback } from '../../src/wiki/feedback.js';
import type { WikiService } from '../../src/wiki/service.js';
import { frozenWiki, worldFor } from '../wiki/frozen/worlds.js';
import { startAdminStack, type AdminStack } from './helpers.js';

let stack: AdminStack;
let live: WikiService;
let name: string;
let tarek: string;

beforeAll(async () => {
  stack = await startAdminStack({ env: { WIKI_ENABLED: 'true' } });
  name = stack.runtime.projects.agentDefault().name;
  live = frozenWiki(worldFor('fixture', name));
  stack.runtime.wiki.attach(live);
  tarek = live.entity(name, 'Tarek Voss').uid;
  const log = new Feedback(live, name);
  log.report(
    {
      title: 'An empty document needs an anchor',
      kind: 'ergonomics',
      severity: 'friction',
      report: {
        did: { tool: 'wiki_edit', args: { markdown: 'A paragraph.' } },
        happened: 'Refused.',
        expected: 'Accepted at the start.',
        canon: { effect: 'prevented' },
        confidence: 'certain',
      },
      items: [tarek],
    },
    { author: 'mcp:Claude desktop/writer', toolsHash: 'f00dcafe', build: '1.0.2' },
  );
  log.report(
    {
      title: 'Ships have no type',
      kind: 'schema request',
      severity: 'blocks work',
      report: {
        did: { tool: 'wiki_set_facts' },
        happened: 'NOT_A_FIELD.',
        expected: 'A vessel type.',
        canon: { effect: 'prevented' },
        confidence: 'certain',
      },
    },
    { author: 'mcp:Claude desktop/writer' },
  );
});

afterAll(async () => {
  stack.runtime.wiki.attach(null);
  live.close();
  await stack.close();
});

describe('the Feedback routes', () => {
  it('list the live wiki’s log by default, with counts, filters and the open count', async () => {
    const lk = stack.mock.calls.length;
    const all = await stack.get('/api/admin/wiki/feedback');
    expect(all.status, all.text).toBe(200);
    expect(all.json).toMatchObject({ slug: name, total: 2, open: 2 });
    expect(all.json.entries.map((e: { entry: string }) => e.entry)).toEqual(['FB-002', 'FB-001']);
    const kind = await stack.get('/api/admin/wiki/feedback?kind=schema%20request');
    expect(kind.json.entries.map((e: { entry: string }) => e.entry)).toEqual(['FB-002']);
    const item = await stack.get(`/api/admin/wiki/feedback?item=${tarek}`);
    expect(item.json.total).toBe(1);
    expect((await stack.get('/api/admin/wiki/feedback?status=nonsense')).status).toBe(400);
    expect(stack.mock.calls.length).toBe(lk);
  });

  it('read one with its items opening in the reader', async () => {
    const r = await stack.get('/api/admin/wiki/feedback/FB-001');
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ entry: 'FB-001', toolsHash: 'f00dcafe', build: '1.0.2' });
    expect(r.json.items).toEqual([
      { uid: tarek, kind: 'entity', label: 'Tarek Voss', href: `/w/${tarek}`, exists: true },
    ]);
    expect((await stack.get('/api/admin/wiki/feedback/FB-099')).status).toBe(404);
  });

  it('take the owner’s note and status in the live wiki while it is a shadow; fixed needs its version', async () => {
    const noVersion = await stack.post('/api/admin/wiki/feedback/FB-001/note', {
      text: 'Done.',
      status: 'fixed',
    });
    expect(noVersion.status).toBe(400);
    expect(noVersion.json.error.message).toMatch(/fixed needs the version it was fixed in/);
    const fixed = await stack.post('/api/admin/wiki/feedback/FB-001/note', {
      text: 'Fixed in W4d.3.',
      status: 'fixed',
      fixedIn: '1.0.3',
    });
    expect(fixed.status, fixed.text).toBe(200);
    expect(fixed.json).toMatchObject({ entry: 'FB-001', status: 'fixed', notes: 1 });
    expect(fixed.json.message).toBe('FB-001 is now fixed; your note is kept with it.');
    const e = new Feedback(live, name).read('FB-001');
    expect(e).toMatchObject({ status: 'fixed', fixedIn: '1.0.3' });
    expect(e.notes[0]).toMatchObject({ author: 'owner', statusFrom: 'observed', statusTo: 'fixed' });
    const plain = await stack.post('/api/admin/wiki/feedback/FB-002/note', { text: 'Agreed.' });
    expect(plain.json.message).toBe('Your note is kept with FB-002.');
    // Waiting for the owner: FB-002 only (FB-001 waits for a retest).
    expect((await stack.get('/api/admin/wiki/feedback?status=todo')).json.entries).toMatchObject([
      { entry: 'FB-002' },
    ]);
    expect((await stack.get('/api/admin/wiki/feedback?status=fixed')).json.entries).toMatchObject([
      { entry: 'FB-001' },
    ]);
    expect((await stack.get('/api/admin/wiki/feedback?status=open')).json.total).toBe(2);
    expect((await stack.get('/api/admin/wiki/feedback')).json.open).toBe(1);
  });

  it('DASH-8b refuse a status chosen while the entry showed another, saying what it is now', async () => {
    // An agent reproduces FB-002 while the owner's page still shows observed.
    new Feedback(live, name).note(
      'FB-002',
      { text: 'Smaller.', status: 'reproduced' },
      { author: 'agent' },
      'agent',
    );
    const stale = await stack.post('/api/admin/wiki/feedback/FB-002/note', {
      text: 'Not one.',
      status: 'not a defect',
      seen: 'observed',
    });
    expect(stale.status, stale.text).toBe(409);
    expect(stale.json.error).toMatchObject({
      code: 'CONFLICT',
      details: { entry: 'FB-002', status: 'reproduced' },
    });
    expect(new Feedback(live, name).read('FB-002').status).toBe('reproduced');
    expect(
      (await stack.post('/api/admin/wiki/feedback/FB-002/note', { text: 'x', seen: 'nope' })).status,
    ).toBe(400);
    const current = await stack.post('/api/admin/wiki/feedback/FB-002/note', {
      text: 'Not one.',
      status: 'not a defect',
      seen: 'reproduced',
    });
    expect(current.status, current.text).toBe(200);
    expect(new Feedback(live, name).read('FB-002').status).toBe('not a defect');
  });

  it('give the chosen entries as Markdown for a build brief', async () => {
    const r = await stack.post('/api/admin/wiki/feedback/brief', { entries: ['FB-001', 'FB-002'] });
    expect(r.status, r.text).toBe(200);
    expect(r.json.markdown).toContain('## FB-001 — An empty document needs an anchor');
    expect(r.json.markdown).toContain('## FB-002 — Ships have no type');
    expect((await stack.post('/api/admin/wiki/feedback/brief', { entries: [] })).status).toBe(400);
  });
});
