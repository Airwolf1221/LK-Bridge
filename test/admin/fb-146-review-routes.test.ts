/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call -- route JSON */
/**
 * FB-146, part 2 (issue #272): Review's routes for loose ends, behind the owner session. A revision's loose ends are
 * listed on their own (never among its findings, nor in the open-findings number); “Fine as it is” closes one; “All
 * fine” needs the confirmation and the count the owner saw. Saving a fact in the reader answers with the quiet note.
 * No LegendKeeper request.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ARKONA_CALENDAR } from '../wiki/helpers.js';
import { WikiService } from '../../src/wiki/service.js';
import { AGENT, world, written } from '../wiki/fb146-world.js';
import { startAdminStack, type AdminStack } from './helpers.js';

let stack: AdminStack;
let live: WikiService;
let name: string;
let x: ReturnType<typeof world>;

beforeAll(async () => {
  stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  name = stack.runtime.projects.agentDefault().name;
  live = WikiService.open(':memory:', { liveChecks: true });
  live.createWiki(name, 'Arkona', ARKONA_CALENDAR);
  x = world(live, name);
  stack.runtime.wiki.attach(live);
});

afterAll(async () => {
  stack.runtime.wiki.attach(null);
  live.close();
  await stack.close();
});

describe('FB-146 Review routes for loose ends', () => {
  it('FB-146 lists a revision’s loose ends apart from its findings, and closes them as the owner says', async () => {
    const r = live.edit(name, AGENT, [{ op: 'set_fact', fact: x.refs.$date!, value: { date: x.NEW } }]);
    const review = await stack.get('/api/admin/wiki/review?state=all');
    expect(review.status, review.text).toBe(200);
    expect(review.json.openFindings).toBe(0);
    expect(review.json.items.find((i: any) => i.revision === r.revision)).toMatchObject({
      openFindings: 0,
      looseEnds: 2,
    });
    const detail = await stack.get(`/api/admin/wiki/review/${r.revision}`);
    expect(detail.json.findings).toEqual([]);
    // The findings list: a filter of their own, never among the rest.
    expect((await stack.get('/api/admin/wiki/findings?kind=loose_end')).json.total).toBe(2);
    expect((await stack.get('/api/admin/wiki/findings?notKind=loose_end')).json.total).toBe(0);

    const list = await stack.get(`/api/admin/wiki/review/${r.revision}/loose-ends`);
    expect(list.status, list.text).toBe(200);
    expect(list.json.open.map((o: any) => o.item.uid)).toEqual([x.refs.$own, x.refs.$hers]);

    const one = await stack.post(`/api/admin/wiki/findings/${list.json.open[0].finding}/fine`, {
      reason: 'as first planned',
    });
    expect(one.status, one.text).toBe(200);
    expect(one.json.finding).toMatchObject({ state: 'resolved', reason: 'as first planned' });

    // “All fine” wants the confirmation, then the count the owner saw.
    const path = `/api/admin/wiki/review/${r.revision}/loose-ends/fine`;
    expect((await stack.post(path, { count: 1 })).status).toBe(400);
    expect((await stack.post(path, { count: 2, confirm: true })).status).toBe(409);
    const all = await stack.post(path, { count: 1, confirm: true });
    expect(all.status, all.text).toBe(200);
    expect(all.json.closed).toBe(1);
    expect((await stack.get(`/api/admin/wiki/review/${r.revision}/loose-ends`)).json.open).toEqual([]);
  });

  it('FB-146 the owner’s fact save answers with the quiet note, and is saved', async () => {
    const back = written(live, x.OLD, name);
    // Put the old date back first, so the passages (which still say it) match again: none are loose.
    const undo = await stack.post('/api/admin/wiki/edit/facts', {
      changes: [{ fact: x.refs.$date, value: { date: { kind: 'point', text: back } } }],
    });
    expect(undo.status, undo.text).toBe(200);
    const save = await stack.post('/api/admin/wiki/edit/facts', {
      changes: [{ fact: x.refs.$date, value: { date: { kind: 'point', text: x.newWords } } }],
    });
    expect(save.status, save.text).toBe(200);
    expect(save.json.message).toMatch(/^Saved as r_/);
    expect(save.json.looseEnds?.note).toMatch(/still says? /);
  });
});
