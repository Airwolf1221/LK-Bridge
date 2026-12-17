/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- route JSON */
/**
 * W5b.1 (ADR 0140): the timeline endpoints through the real admin stack: owner session only; the scale, a view of lanes
 * given in the address, a mark's panel, saved timelines read; saving, changing (a 409 on an old version), adding an
 * entity and deleting, each one owner revision. No route makes a LegendKeeper request.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WikiService } from '../../src/wiki/service.js';
import { timelineSearch } from '../../src/wiki/timeline-lanes.js';
import { ARKONA_CALENDAR } from '../wiki/helpers.js';
import { buildTimelineWorld } from '../wiki/w5b1-timeline-world.js';
import { startAdminStack } from './helpers.js';

const E = '/api/admin/wiki/edit';
const R = '/api/admin/wiki/read';

describe('timelines, the live wiki primary', () => {
  let stack: Awaited<ReturnType<typeof startAdminStack>>;
  let live: WikiService;
  let name: string;
  let x: ReturnType<typeof buildTimelineWorld>;
  beforeAll(async () => {
    stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
    name = stack.runtime.projects.agentDefault().name;
    live = WikiService.open(':memory:', { liveChecks: true });
    live.createWiki(name, 'Arkona', ARKONA_CALENDAR);
    x = buildTimelineWorld(live, name);
    stack.runtime.wiki.attach(live);
  });
  afterAll(async () => {
    stack.runtime.wiki.attach(null);
    live.close();
    await stack.close();
  });

  it('are for the owner’s session only', async () => {
    for (const path of [
      `${R}/timeline-scale`,
      `${R}/timeline-view?lane=all`,
      `${R}/timeline-mark?ref=x`,
      `${R}/timelines`,
      `${R}/saved-timeline?ref=x`,
      `${R}/timelines-of?entity=x`,
    ])
      expect((await stack.get(path, { cookie: null })).status, path).toBe(401);
    for (const path of ['/timeline', '/timeline/change', '/timeline/add', '/timeline/delete'])
      expect((await stack.post(E + path, {}, { cookie: null })).status, path).toBe(401);
  });

  it('reads the scale, lanes from the address, and a mark’s panel', async () => {
    const lk = stack.mock.calls.length;
    const scale = await stack.get(`${R}/timeline-scale`);
    expect(scale.status, scale.text).toBe(200);
    expect(scale.json.ages.map((a: any) => a.abbr)).toEqual(['AA', '1A', '2A', '3A', '4A', '5A']);
    expect(scale.json.calendar.definition).toBeTruthy();
    const q = timelineSearch({
      lanes: [
        { kind: 'entity', entity: 'Kael Dorn' },
        { kind: 'all', text: 'siege' },
      ],
    });
    const view = await stack.get(`${R}/timeline-view?${q}&width=1200`);
    expect(view.status, view.text).toBe(200);
    expect(view.json.lanes.map((l: any) => l.name)).toEqual(['Kael Dorn', 'Every event named “siege”']);
    const panel = await stack.get(`${R}/timeline-mark?ref=${x.siege}`);
    expect(panel.status, panel.text).toBe(200);
    expect(panel.json.kind).toBe('event');
    expect(
      panel.json.sides.map((g: any) => [g.side?.name, g.participants.map((p: any) => [p.name, p.role])]),
    ).toEqual([
      ['the Ward', [['Kael Dorn', 'defender']]],
      ['Voss', [['Tarek Voss', 'besieger']]],
    ]);
    expect(stack.mock.calls.length).toBe(lk);
  });

  it('save, change (a 409 on an old version), add an entity, delete: each one owner revision', async () => {
    const lk = stack.mock.calls.length;
    const made = await stack.post(`${E}/timeline`, {
      title: 'The Ford',
      lanes: [{ kind: 'entity', entity: x.kael }],
      from: '5A 800',
    });
    expect(made.status, made.text).toBe(200);
    expect(live.revisionOf(name, made.json.revision).author).toBe('owner');
    const uid = made.json.timeline.uid;
    const read = await stack.get(`${R}/saved-timeline?ref=the-ford&width=800`);
    expect(read.status, read.text).toBe(200);
    expect(read.json.view.lanes[0].name).toBe('Kael Dorn');
    const add = await stack.post(`${E}/timeline/add`, { timeline: uid, entity: 'Tarek Voss' });
    expect(add.status, add.text).toBe(200);
    expect(add.json.timeline.lanes).toBe(2);
    const of = await stack.get(`${R}/timelines-of?entity=${x.tarek}`);
    expect(of.json.timelines[0]).toMatchObject({ uid, has: true });
    const stale = await stack.post(`${E}/timeline/change`, { timeline: uid, version: 1, title: 'Old' });
    expect(stale.status).toBe(409);
    const renamed = await stack.post(`${E}/timeline/change`, { timeline: uid, version: 2, title: 'Fords' });
    expect(renamed.status, renamed.text).toBe(200);
    const gone = await stack.post(`${E}/timeline/delete`, { timeline: uid, version: 3 });
    expect(gone.status, gone.text).toBe(200);
    expect((await stack.get(`${R}/timelines`)).json.timelines).toEqual([]);
    expect(stack.mock.calls.length).toBe(lk);
  });
});
