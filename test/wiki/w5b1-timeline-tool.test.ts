/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * W5b.1 (ADR 0140): `wiki_timeline`, for agents. read with names and a range, overlaps (`together`), paged; list; save,
 * change and delete only with the owner's words, each a revision reverted exactly; the guide's topic. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import { WIKI_GUIDE } from '../../src/mcp/tools/wiki-write.js';
import { freshWiki } from './helpers.js';
import { buildTimelineWorld } from './w5b1-timeline-world.js';
import { call, toolsOf } from './w5a-tools.js';
import { WIKI } from './helpers.js';

function world() {
  const svc = freshWiki(52);
  const w = buildTimelineWorld(svc, WIKI);
  return { svc, w, tools: toolsOf(svc) };
}

const WORDS = 'Please save a timeline of Kael and Mehrana for me.';

describe('wiki_timeline', () => {
  it('is described within the limits, with its rule; the guide has a topic under 1,600 characters', () => {
    const { tools } = world();
    const t = tools.get('wiki_timeline')!;
    expect(t.description.length).toBeLessThan(900);
    expect(t.description).toMatch(
      /save, change, delete: ONLY when the owner asked in this conversation, with ownerWords/,
    );
    expect(WIKI_GUIDE.timelines!.length).toBeLessThan(1600);
    expect(t.access).toBe('write');
  });

  it('reads lanes by name over a range: marks with uid, date as written, precision, truth, role and side', async () => {
    const { tools, w } = world();
    const r = await call(tools, 'wiki_timeline', {
      action: 'read',
      entities: ['Kael Dorn', 'Mehrana the Twice-Born'],
      from: '5A 840',
      to: '5A 850',
    });
    expect(r.isError).toBe(false);
    expect(r.body.lanes.map((l: { name: string }) => l.name)).toEqual([
      'Kael Dorn',
      'Mehrana the Twice-Born',
    ]);
    expect(r.body.range).toEqual({ from: '5A 840', to: '5A 850' });
    const siege = r.body.marks.find((m: { name: string }) => m.name === 'Siege of the Ford');
    expect(siege).toMatchObject({
      uid: w.siege,
      date: '5A 846 – 5A 848',
      precision: 'lasting from one date to another',
      truth: 'true',
      role: 'defender',
      side: 'the Ward',
      lane: 'Kael Dorn',
    });
    // Out of the range: the founding (5A 821) is not there.
    expect(r.body.marks.map((m: { name: string }) => m.name)).not.toContain('Founding of the Ward');
    // The undated are said, never placed.
    expect(r.body.lanes[0].rows.find((x: { row: string }) => x.row === 'Events').undated).toEqual([
      'A Night Unremembered (it has no date)',
    ]);
  });

  it('says what overlaps: who was alive while another held an office', async () => {
    const { tools } = world();
    const r = await call(tools, 'wiki_timeline', {
      action: 'read',
      entities: ['Mehrana the Twice-Born', 'Kael Dorn'],
      fields: ['life'],
    });
    expect(r.body.together).toContain('Mehrana alive while Kael the Returned alive: 5A 907–5A 930');
    expect(r.body.lanes[1].rows.map((x: { row: string }) => x.row)).toEqual(['Life']);
  });

  it('pages, and a field filter keeps only those rows', async () => {
    const { tools } = world();
    const first = await call(tools, 'wiki_timeline', { action: 'read', entities: ['Kael Dorn'], limit: 3 });
    expect(first.body.marks).toHaveLength(3);
    expect(first.body.next).toBe(3);
    const second = await call(tools, 'wiki_timeline', {
      action: 'read',
      entities: ['Kael Dorn'],
      limit: 3,
      offset: 3,
    });
    expect(second.body.marks[0].name).not.toBe(first.body.marks[0].name);
    const office = await call(tools, 'wiki_timeline', {
      action: 'read',
      entities: ['Kael Dorn'],
      fields: ['office'],
    });
    expect(office.body.marks.map((m: { name: string; row: string }) => [m.row, m.name])).toEqual([
      ['Office held: Warden of Red Ford', 'Warden of Red Ford'],
    ]);
  });

  it('reads the whole wiki narrowed, and a collection', async () => {
    const { tools } = world();
    const r = await call(tools, 'wiki_timeline', { action: 'read', all: { participant: 'Tarek Voss' } });
    expect(r.body.marks.map((m: { name: string }) => m.name)).toEqual([
      'Siege of the Ford',
      'Battle of Red Ford',
    ]);
  });

  it('save is refused without the owner’s words; with them it is a revision, changed on its version, deleted, reverted', async () => {
    const { tools, svc, w } = world();
    const refused = await call(tools, 'wiki_timeline', {
      action: 'save',
      title: 'Kael and Mehrana',
      entities: ['Kael Dorn'],
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/OWNER_WORDS_REQUIRED|the owner’s/);
    expect((await call(tools, 'wiki_timeline', { action: 'list' })).body.timelines).toEqual([]);

    const saved = await call(tools, 'wiki_timeline', {
      action: 'save',
      title: 'Kael and Mehrana',
      entities: ['Kael Dorn', 'Mehrana the Twice-Born'],
      from: '5A 800',
      ownerWords: WORDS,
    });
    expect(saved.isError).toBe(false);
    const list = (await call(tools, 'wiki_timeline', { action: 'list' })).body.timelines;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: 'Kael and Mehrana', from: '5A 800', version: 1, lanes: 2 });
    const uid = list[0].uid as string;
    // Agents read it by name.
    const read = await call(tools, 'wiki_timeline', {
      action: 'read',
      timeline: 'kael-and-mehrana',
      fields: ['life'],
    });
    expect(read.body.lanes.map((l: { uid: string }) => l.uid)).toEqual([w.kael, w.mehrana]);

    const stale = await call(tools, 'wiki_timeline', {
      action: 'change',
      timeline: uid,
      version: 1,
      title: 'Renamed',
      ownerWords: 'Rename it to Renamed.',
    });
    expect(stale.isError).toBe(false);
    const again = await call(tools, 'wiki_timeline', {
      action: 'change',
      timeline: uid,
      version: 1,
      title: 'Older',
      ownerWords: 'Rename it to Older.',
    });
    expect(again.isError).toBe(true);
    expect(again.text).toMatch(/was changed while you had it open/);
    const del = await call(tools, 'wiki_timeline', {
      action: 'delete',
      timeline: uid,
      version: 2,
      ownerWords: 'Delete that timeline.',
    });
    expect(del.isError).toBe(false);
    expect((await call(tools, 'wiki_timeline', { action: 'list' })).body.timelines).toEqual([]);
    svc.revert(WIKI, del.body.revision, { author: 'owner' });
    expect((await call(tools, 'wiki_timeline', { action: 'list' })).body.timelines[0]).toMatchObject({
      title: 'Renamed',
      version: 4,
    });
  });
});
