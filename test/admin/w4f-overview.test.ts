/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- route JSON */
/**
 * W4f (ADR 0135) through the real admin stack, on the imported fixture world in primary: the Overview's Wiki card
 * (the wiki's name, since when it is primary, the revisions not reviewed, the questions waiting, the open feedback and
 * the unreviewed images), and the routes that went: the shadow sync's Wiki page and the trial wiki's. (The Overview's
 * own health check is LegendKeeper's; the card reads only the wiki.)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Sweeps } from '../../src/wiki/sweep.js';
import { Feedback } from '../../src/wiki/feedback.js';
import type { WikiService } from '../../src/wiki/service.js';
import { frozenWiki, worldFor } from '../wiki/frozen/worlds.js';
import { startAdminStack, type AdminStack } from './helpers.js';

let stack: AdminStack;
let live: WikiService;
let name: string;

beforeAll(async () => {
  stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  name = stack.runtime.projects.agentDefault().name;
  live = frozenWiki(worldFor('fixture', name));
  stack.runtime.wiki.attach(live);
});

afterAll(async () => {
  stack.runtime.wiki.attach(null);
  live.close();
  await stack.close();
});

describe('the Overview’s Wiki card', () => {
  it('gives the wiki’s name, since when it is primary, and what waits for the owner', async () => {
    const before = (await stack.get('/api/admin/overview')).json.wiki;
    expect(before).toMatchObject({ mode: 'primary', primarySince: expect.any(Number) });
    expect(typeof before.name).toBe('string');
    // An agent's revision, a question for the owner, an unresolved point (never counted as a question) and a report.
    const tarek = live.entity(name, 'Tarek Voss').uid;
    live.edit(name, { author: 'mcp:Claude desktop/writer', summary: 'A question' }, [
      { op: 'open_question', text: 'Is Tarek the elder?', items: [tarek] },
      { op: 'record_point', entity: tarek, text: 'His mother’s name.' },
    ]);
    new Feedback(live, name).report(
      {
        title: 'Something',
        kind: 'defect',
        severity: 'friction',
        report: {
          did: { tool: 'wiki_search' },
          happened: 'It happened.',
          expected: 'It should not.',
          canon: { effect: 'none' },
          confidence: 'unsure',
        },
      },
      { author: 'mcp:Claude desktop/writer', build: '1.0.2' },
    );
    const after = (await stack.get('/api/admin/overview')).json.wiki;
    expect(after.unreviewedRevisions).toBe(before.unreviewedRevisions + 1);
    expect(after.questionsWaiting).toBe(before.questionsWaiting + 1);
    expect(after.openFeedback).toBe(before.openFeedback + 1);
    // The Gallery's Unreviewed count, the same number.
    const gallery = await stack.get('/api/admin/wiki/gallery/list');
    expect(gallery.status, gallery.text).toBe(200);
    expect(after.unreviewedImages).toBe(gallery.json.unreviewed);
  });
});

describe('the routes that went', () => {
  it.each([
    ['GET', '/api/admin/wiki/status'],
    ['GET', '/api/admin/wiki/sync'],
    ['GET', '/api/admin/wiki/shadow'],
    ['GET', '/api/admin/wiki/images'],
    ['POST', '/api/admin/wiki/images/fetch'],
    ['GET', '/api/admin/wiki/trial'],
    ['POST', '/api/admin/wiki/trial/clone'],
    ['POST', '/api/admin/wiki/trial/discard'],
  ])('%s %s is not served', async (method, path) => {
    const r = method === 'GET' ? await stack.get(path) : await stack.post(path, {});
    expect(r.status).toBe(404);
  });
});

it('P-03 Overview reads the last outcome per page without closing, touching or releasing the run', async () => {
  const overview = async () =>
    (await stack.get('/api/admin/overview')).json.wiki.lastSweep as ReturnType<Sweeps['latest']>;
  const s = new Sweeps(live, name);
  expect(await overview()).toBeNull();
  const { run, entities } = s.next({ cap: 20, limit: 4 });
  const entity = entities[0]!.entity;
  const q = live.edit(name, { author: 'mcp:night' }, [
    { op: 'open_question', ref: '$q', text: 'Where was the ford?' },
  ]).refs.$q!;
  s.record({ run, entity, outcome: 'clean' });
  s.record({ run, entity, outcome: 'asked', questions: [q] });
  const snapshot = () => live.db.prepare('SELECT * FROM sweep_runs WHERE uid=?').get(run);
  const before = snapshot();
  expect(await overview()).toMatchObject({
    run,
    handedOut: 4,
    finishedAt: null,
    counts: { reviewed: 1, asked: 1, clean: 0, handedOutNotReviewed: 3 },
    reviewed: [{ entity, outcome: 'asked', questions: [q] }],
    labels: { [q]: 'Where was the ford?' },
  });
  expect(snapshot()).toEqual(before);
  s.record({ run, entity: entities[1]!.entity, outcome: 'left', left: 'The location is missing.' });
  s.summary(run);
  expect(await overview()).toMatchObject({
    finishedAt: expect.any(Number),
    counts: { reviewed: 2, left: 1, handedOutNotReviewed: 2 },
  });
  const another = s.next({ cap: 2 });
  expect((await overview())?.run).toBe(another.run);
  const held = another.entities.map((e) => e.entity);
  expect(s.next({ cap: 20 }).entities.filter((e) => held.includes(e.entity))).toEqual([]);
});
