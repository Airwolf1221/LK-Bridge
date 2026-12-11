/**
 * A1 (ADR 0101): a governance finding is re-checked by reading the governance page it is on live (its tabs, blocks
 * kept) and running the governance check over the model: still present, then gone once the tab is corrected in the app.
 * Real stack: the F4a world (Character Architecture's old `write_lk` call on the AI REPOSITORY root's tab).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Finding } from '../../src/audits/types.js';
import { PROJECT, f4aWorld, type F4aWorld } from '../packs/f4a-world.js';

vi.setConfig({ testTimeout: 120_000 });

let w: F4aWorld;
beforeAll(async () => {
  w = await f4aWorld();
  await w.snapshot();
}, 180_000);
afterAll(async () => {
  await w?.close();
});

const audits = () => w.stack.runtime.audits;
const writeLk = (): Finding =>
  audits()
    .list(PROJECT, { category: ['governance'], acknowledged: 'include', limit: 500 })
    .findings.find((f) => f.evidence.name === 'write_lk' && f.state === 'open')!;

describe('A1: governance re-check', () => {
  it('reads the governance page live and runs the governance check: still present, then gone once corrected', async () => {
    const f = writeLk();
    expect(f.pageId).not.toBeNull();
    expect(audits().recheckOf(PROJECT, f)).toEqual({ mode: 'pages', pages: 1 });
    const before = w.stack.mock.calls.length;
    const same = await audits().recheck('owner', PROJECT, f.id);
    expect(same).toMatchObject({
      status: 'still_present',
      mode: 'pages',
      pages: 1,
      check: 'the governance check',
    });
    const calls = w.stack.mock.calls.slice(before);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(calls.some((c) => c.path.includes(`/docs/${w.governanceDocs.architecture}/blocks`))).toBe(true);
    // Corrected in the app: the old call replaced by get_bridge_guide.
    const doc = w.repo.blocks.get(w.governanceDocs.architecture)! as {
      version: number;
      blocks: { id: string; content?: unknown }[];
    };
    doc.blocks = doc.blocks.map((b) =>
      b.id === 'ca3'
        ? {
            ...b,
            content: [
              { text: 'Before any intake, call ' },
              { text: 'get_bridge_guide', code: true },
              { text: '.' },
            ],
          }
        : b,
    );
    doc.version++;
    const gone = await audits().recheck('owner', PROJECT, f.id);
    expect(gone).toMatchObject({ status: 'gone', mode: 'pages', pages: 1 });
    // The other governance findings were not touched by it.
    expect(
      audits()
        .list(PROJECT, { category: ['governance'], acknowledged: 'include', limit: 500 })
        .findings.filter((x) => x.state === 'open').length,
    ).toBeGreaterThan(0);
  });
});
