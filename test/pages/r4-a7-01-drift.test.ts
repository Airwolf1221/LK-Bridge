/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed JSON tool results */
/**
 * R4 A7-01: a field LegendKeeper adds to a block, a run or a mention (one the vendored spec does not define, and the
 * bridge never sent) is API drift, never a difference, at any depth. The comparison names it; a page write's verify
 * records it once a day on the Errors page and still reads "verified". A field the plan sent, or one the spec defines,
 * is compared as before.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareStoredBlocks, sameRuns } from '../../src/jobs/verify-blocks.js';
import { pagesWorld, type PagesWorld } from './world.js';

type Obj = Record<string, unknown>;
const para = (id: string, ...content: Obj[]): { id: string; kind: string; content: Obj[] } => ({
  id,
  kind: 'paragraph',
  content,
});

describe('R4 A7-01: the comparison of stored blocks with the plan', () => {
  it('a block, run or mention field neither the plan nor the spec has is named, not a difference, at any depth', () => {
    const planned = [
      para('p1', { text: 'The city of ' }, { mention: { resourceId: 'r1', text: 'Aurel' } }),
      {
        id: 't1',
        kind: 'table',
        children: [
          {
            id: 'tr1',
            kind: 'tableRow',
            children: [{ id: 'tc1', kind: 'tableCell', children: [para('p2', { text: 'Deep' })] }],
          },
        ],
      },
    ];
    const stored = structuredClone(planned) as any[];
    stored[0].pos = 0;
    stored[0].content[0].color = null;
    stored[0].content[1].color = null;
    stored[0].content[1].mention.kind = 'page';
    const cell = stored[1].children[0].children[0];
    cell.children[0].pos = 1;
    cell.children[0].content[0].fontSize = 'large';
    stored[1].children[0].shade = 'none';
    const r = compareStoredBlocks(planned, stored);
    expect(r).toMatchObject({ ok: true, count: 0 });
    expect(r.apiDrift).toEqual([
      'ParagraphBlock.pos',
      'Run.color',
      'Run.fontSize',
      'Run.mention.kind',
      'TableRowBlock.shade',
    ]);
    // The reviewer's cases: a stored paragraph carrying `pos`, a run carrying `color`.
    expect(
      compareStoredBlocks(
        [para('b3', { text: 'New text.' })],
        [{ ...para('b3', { text: 'New text.' }), pos: 0 }],
      ).ok,
    ).toBe(true);
    expect(
      compareStoredBlocks(
        [para('b3', { text: 'New text.' })],
        [para('b3', { text: 'New text.', color: null })],
      ).ok,
    ).toBe(true);
  });

  it('a field the plan sent, or one the spec defines, still counts', () => {
    // The plan sent `color` (ADR 0022 decision 6's run field): LegendKeeper storing another value is a difference.
    const sent = [para('p1', { text: 'Red', color: '#ff0000' })];
    const r = compareStoredBlocks(sent, [para('p1', { text: 'Red', color: '#00ff00' })]);
    expect(r.ok).toBe(false);
    expect(r.differences[0]!.path).toBe('[0].content[0].color');
    // `width` is an image block's own field in the spec: LegendKeeper storing one the plan lacks is a difference.
    const image = { id: 'i1', kind: 'image', url: 'https://assets.test/a.png' };
    const w = compareStoredBlocks([image], [{ ...image, width: 300 }]);
    expect(w.ok).toBe(false);
    expect(w.apiDrift).toEqual([]);
    // An infobox's row is a property (its `rank` is the spec's there), not a block of that kind.
    const infobox = {
      id: 'ib1',
      kind: 'infobox',
      rows: [{ id: 'kv1', kind: 'keyValue', title: 'Stats', rows: [] }],
    };
    const stored = structuredClone(infobox) as any;
    stored.rows[0].rank = 'a0';
    const ib = compareStoredBlocks([infobox], [stored]);
    expect(ib.ok).toBe(false);
    expect(ib.differences[0]!.path).toBe('[0].rows[0].rank');
    // A block of a kind the spec does not know is compared whole.
    expect(
      compareStoredBlocks([{ id: 'x1', kind: 'sparkle' }], [{ id: 'x1', kind: 'sparkle', glow: 1 }]).ok,
    ).toBe(false);
  });

  it('sidebar runs compare the same way (sameRuns)', () => {
    expect(sameRuns([{ text: 'Main' }], [{ text: 'Main', color: null }])).toBe(true);
    expect(sameRuns([{ text: 'Main', bold: true }], [{ text: 'Main' }])).toBe(false);
  });
});

// ================================================================================================ a page write's verify

let w: PagesWorld;
let c: Client;
beforeAll(async () => {
  // LegendKeeper adds a field to every paragraph and every run (the vendored spec has neither).
  w = await pagesWorld({ drift: { ParagraphBlock: { textAlign: 'start' }, Run: { color: null } } });
  c = await w.stack.connect();
});
afterAll(() => w?.close());

describe('R4 A7-01: a page write on a page whose paragraphs and runs carry a field the spec lacks', () => {
  it('reads back verified, names the field, and records it once as API drift', async () => {
    w.setPage('miyabi', [
      { id: 'mh1', kind: 'heading', level: 1, content: [{ text: 'Asagiri Miyabi' }] },
      para('mp1', { text: 'A Foxian shrine maiden.' }),
    ]);
    const call = (markdown: string) =>
      w.stack.call(c, 'write_page', { project: 'test', page: 'miyabi01', mode: 'append', markdown });
    const r = await call('She keeps the lower shrine.');
    expect(r.isError, r.text).toBe(false);
    expect(r.body).toMatchObject({ status: 'written', verified: true });
    expect(r.body.warning).toBeUndefined();
    // The model holds what was written; only LegendKeeper's answers carry the extra fields.
    expect(JSON.stringify(w.stored('miyabi').blocks)).not.toMatch(/textAlign|color/);
    const job = w.stack.runtime.engine.queries.getJob('proj_mock', String(r.body.jobId))!;
    expect(job.result).toMatchObject({ verified: true });
    const drift = () =>
      w.stack.runtime.engine.queries
        .listErrors('proj_mock', { limit: 100 })
        .filter((e) => e.code === 'API_DRIFT');
    const named = drift().map((e) => e.message);
    expect(named.some((m) => m.includes('“textAlign”') && m.includes('ParagraphBlock'))).toBe(true);
    expect(named.some((m) => m.includes('“color”') && m.includes('Run'))).toBe(true);
    // Once a day: a second write records nothing new.
    const n = drift().length;
    const again = await call('And the upper one.');
    expect(again.body).toMatchObject({ status: 'written', verified: true });
    expect(drift()).toHaveLength(n);
  });
});
