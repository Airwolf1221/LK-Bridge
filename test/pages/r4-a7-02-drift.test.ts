/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- parsed JSON tool results */
/**
 * R4 A7-02: blocks read from LegendKeeper are written back in ONE write shape (src/lk/spec-fields.ts, `blocksForWrite`):
 * a field LegendKeeper returns that the vendored spec does not define is left out (the write format refuses it) and
 * named; a run whose only unknown part is a mark keeps its text, and only a run without text, mention or break is an
 * inline icon. write_page edits an existing block on a page whose blocks carry such a field; a block whose runs carry
 * one stays a Markdown keep region (ADR 0022 decision 6), kept as LegendKeeper holds it.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blocksForWrite } from '../../src/lk/spec-fields.js';
import { planBlockwise } from '../../src/pages/blockwise.js';
import { validateBlockOp } from '../../src/pages/blockwise-job.js';
import { isUnwritableRun, unwritableBlocks } from '../../src/snapshots/canonical.js';
import { pagesWorld, type PagesWorld } from './world.js';

type Obj = Record<string, any>;
const para = (id: string, ...content: Obj[]) => ({ id, kind: 'paragraph', content });

describe('R4 A7-02: the write shape', () => {
  it('leaves out every field the spec does not define, keeps a marked run’s text, and names what it left out', () => {
    const read = [
      {
        ...para('b1', { text: 'The city of Aurel', bold: true, color: 'red' }, { text: ' stands.' }),
        pos: 0,
      },
      {
        id: 'q1',
        kind: 'quote',
        pos: 1,
        children: [para('b2', { mention: { resourceId: 'r1', text: 'Aurel', kind: 'page' } })],
      },
      para('b3', { text: 'A shrine ' }, { icon: { glyph: 'torii' } }),
      { id: 'u1', kind: 'unsupported', version: 'v3' },
    ];
    const s = blocksForWrite(read);
    expect(s.blocks).toEqual([
      para('b1', { text: 'The city of Aurel', bold: true }, { text: ' stands.' }),
      { id: 'q1', kind: 'quote', children: [para('b2', { mention: { resourceId: 'r1', text: 'Aurel' } })] },
      // An inline icon is kept exactly as it is: it stays what the write format cannot take.
      para('b3', { text: 'A shrine ' }, { icon: { glyph: 'torii' } }),
      { id: 'u1', kind: 'unsupported' },
    ]);
    expect(s.dropped).toEqual([
      { field: 'ParagraphBlock.pos', count: 1, run: false, blocks: ['b1'] },
      { field: 'QuoteBlock.pos', count: 1, run: false, blocks: ['q1'] },
      { field: 'Run.color', count: 1, run: true, blocks: ['b1'] },
      { field: 'Run.mention.kind', count: 1, run: true, blocks: ['b2'] },
    ]);
    expect([...s.runBlocks].sort()).toEqual(['b1', 'b2']);
    // The blocks given are not changed.
    expect((read[0] as Obj).pos).toBe(0);
    // Only a run with no text, mention or break is an inline icon.
    expect(isUnwritableRun({ text: 'The city of Aurel', bold: true, color: 'red' })).toBe(false);
    expect(isUnwritableRun({ icon: { glyph: 'torii' } })).toBe(true);
    expect(unwritableBlocks(read).map((f) => `${f.blockId}:${f.what}`)).toEqual([
      'b3:inline-icon',
      'u1:unsupported',
    ]);
  });

  it('a block-by-block edit of a block carrying a field the spec lacks is planned, and sent without it', () => {
    const current = [
      { id: 'b1', kind: 'paragraph', pos: 0, content: [{ text: 'Hello world.' }] },
      { id: 'b2', kind: 'paragraph', pos: 1, content: [{ text: 'Second.' }] },
    ];
    const edited = [{ ...current[0], content: [{ text: 'Hello, changed world.' }] }, current[1]];
    const plan = planBlockwise(current, edited, { validate: (op) => validateBlockOp('r1', 'd1', op) });
    expect(plan.ok, JSON.stringify(plan)).toBe(true);
    if (!plan.ok) return;
    expect(plan.ops).toEqual([
      {
        op: 'replaceBlock',
        id: 'b1',
        block: { id: 'b1', kind: 'paragraph', content: [{ text: 'Hello, changed world.' }] },
      },
    ]);
    // A block that differs only in such a field is no change to write.
    const moved = [current[0], { ...current[1], pos: 7 }];
    const none = planBlockwise(current, moved);
    expect(none).toMatchObject({ ok: true, empty: true });
  });
});

// ================================================================================================ write_page

let w: PagesWorld;
let c: Client;
beforeAll(async () => {
  w = await pagesWorld();
  c = await w.stack.connect();
});
afterAll(() => w?.close());

const page = () => [
  { id: 'mh1', kind: 'heading', level: 1, content: [{ text: 'Asagiri Miyabi' }] },
  para('mp1', { text: 'A Foxian shrine maiden.' }),
  { id: 'mh2', kind: 'heading', level: 2, content: [{ text: 'Biography' }] },
  para('mp2', { text: 'Born on Kumikas 1st, 4A 881.' }),
];
const call = (args: Record<string, unknown>) =>
  w.stack.call(c, 'write_page', { project: 'test', page: 'miyabi01', ...args });
const puts = (since: number) =>
  w
    .blockRequests('miyabi')
    .slice(since)
    .filter((r) => r.method === 'PUT');

describe('R4 A7-02: write_page on a page whose blocks carry a field the spec lacks', () => {
  it('edits an existing block: one write of the whole page, the field left out and named, verified', async () => {
    w.stack.mock.drift = { ParagraphBlock: { textAlign: 'start' }, HeadingBlock: { textAlign: 'start' } };
    try {
      w.setPage('miyabi', page());
      const since = w.blockRequests('miyabi').length;
      const r = await call({
        mode: 'replace_section',
        section: 'Biography',
        markdown: '## Biography\n\nBorn on Kumikas 2nd, 4A 881.',
      });
      expect(r.isError, r.text).toBe(false);
      expect(r.body).toMatchObject({ status: 'written', verified: true });
      expect(r.body.apiDrift.leftOut).toEqual(['HeadingBlock.textAlign', 'ParagraphBlock.textAlign']);
      const sent = puts(since);
      expect(sent).toHaveLength(1);
      expect(JSON.stringify(sent[0]!.body)).not.toMatch(/textAlign/);
      expect(w.stored('miyabi').blocks).toEqual([
        ...page().slice(0, 3),
        para('mp2', { text: 'Born on Kumikas 2nd, 4A 881.' }),
      ]);
    } finally {
      w.stack.mock.drift = undefined;
    }
  });

  it('a block whose runs carry such a field is kept as LegendKeeper holds it: the edit goes block by block', async () => {
    w.stack.mock.drift = { Run: { fontSize: 'large' } };
    try {
      w.setPage('miyabi', page());
      const since = w.blockRequests('miyabi').length;
      const r = await call({ mode: 'append', markdown: 'She keeps the lower shrine.' });
      expect(r.isError, r.text).toBe(false);
      expect(r.body).toMatchObject({ status: 'written', verified: true });
      expect(r.body.blockwise).toMatchObject({ inserts: 1, replaces: 0, deletes: 0 });
      expect(puts(since)).toHaveLength(0);
      expect(w.stored('miyabi').blocks.slice(0, 4)).toEqual(page());
    } finally {
      w.stack.mock.drift = undefined;
    }
  });
});
