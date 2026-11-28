/**
 * R4 A7-01: Review's text check (src/review/revert-plan.ts, `planText`) the day LegendKeeper adds a field to every
 * paragraph and every run (the vendored spec has neither). A page the job wrote before the field appeared still reads as
 * the job left it, so its Revert is not refused as "changed since": it is planned, runs, and puts the page back.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LkBlock } from '../../src/markdown/index.js';
import { pagesWorld, type PagesWorld } from '../pages/world.js';
import { jobOf, revertAndWait } from './r2-revert/helpers.js';

let w: PagesWorld;
let c: Client;
beforeAll(async () => {
  w = await pagesWorld();
  c = await w.stack.connect();
});
afterAll(() => w?.close());

const page = (): LkBlock[] => [
  { id: 'mh1', kind: 'heading', level: 1, content: [{ text: 'Asagiri Miyabi' }] },
  { id: 'mp1', kind: 'paragraph', content: [{ text: 'A Foxian shrine maiden.' }] },
  { id: 'mh2', kind: 'heading', level: 2, content: [{ text: 'Biography' }] },
  { id: 'mp2', kind: 'paragraph', content: [{ text: 'Born on Kumikas 1st, 4A 881.' }] },
];

describe('R4 A7-01: a page-text Revert once LegendKeeper adds a field', () => {
  it('is planned and run, not refused as changed since the job', async () => {
    w.setPage('miyabi', page());
    const r = await w.stack.call(c, 'write_page', {
      project: 'test',
      page: 'miyabi01',
      mode: 'replace_section',
      section: 'Biography',
      markdown: '## Biography\n\nBorn on Kumikas 2nd, 4A 881, at the lower shrine.',
    });
    expect(r.body, r.text).toMatchObject({ status: 'written', verified: true });
    const jobId = jobOf(r);
    expect(JSON.stringify(w.stored('miyabi').blocks)).toContain('at the lower shrine');

    w.stack.mock.drift = { ParagraphBlock: { textAlign: 'start' }, Run: { color: null } };
    try {
      const { r: rv, job } = await revertAndWait(w.stack, jobId);
      expect(rv.status, JSON.stringify(rv)).toBe('submitted');
      expect(job?.status, JSON.stringify(job?.lastError ?? null)).toBe('succeeded');
      // The page holds its text as it was before the job (the model keeps what was written: no extra field).
      expect(w.stored('miyabi').blocks).toEqual(page());
    } finally {
      w.stack.mock.drift = undefined;
    }
  });
});
