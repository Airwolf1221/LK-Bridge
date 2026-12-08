/**
 * I1.1 (ADR 0096): measures the inconsistency sweeps on the synthetic scale world (test/inconsistencies/scale-world.ts:
 * 300 characters, the hero named in 1,834 passages over 1,200 lore pages). Never LegendKeeper, never the live bridge.
 *
 *   npx tsx scripts/measure-inconsistencies.ts
 *
 * Each line: the wall time, the longest stretch the event loop was held (a ticker asking for a turn after every one),
 * and a hash of the answer (declaration ids left out) to compare with the code before.
 */
import { createHash } from 'node:crypto';
import type { Inconsistencies } from '../src/inconsistencies/service.js';
import { longestStretch, PROJECT, scaleWorld } from '../test/inconsistencies/scale-world.js';

type Obj = Record<string, unknown>;
const hash = (x: unknown) =>
  createHash('sha1')
    .update(JSON.stringify(x).replace(/rd_[A-Za-z0-9_-]+/g, 'rd_X'))
    .digest('hex')
    .slice(0, 16);
const ms = (n: number) => `${Math.round(n)} ms`;

async function wholeQueue(inc: Inconsistencies): Promise<Obj[]> {
  const out: Obj[] = [];
  let cursor: string | undefined;
  for (;;) {
    const r = (await inc.queue(PROJECT, { limit: 50, ...(cursor ? { cursor } : {}) })) as {
      subjects: Obj[];
      nextCursor: string | null;
    };
    out.push(...r.subjects);
    cursor = r.nextCursor ?? undefined;
    if (!cursor) return out;
  }
}

async function pagedContext(inc: Inconsistencies, key: string): Promise<Obj[]> {
  const pages: Obj[] = [];
  let offset = 0;
  for (;;) {
    const r = (await inc.context(PROJECT, key, { limit: 500, offset })) as Obj & {
      nextOffset: number | null;
    };
    pages.push(r);
    if (r.nextOffset === null) return pages;
    offset = r.nextOffset;
  }
}

const line = (what: string, r: { ms: number; maxMs: number }, extra = '') =>
  console.log(
    `${what.padEnd(44)} ${ms(r.ms).padStart(9)}   longest stretch ${ms(r.maxMs).padStart(7)}   ${extra}`,
  );

{
  const s = scaleWorld();
  const q = await longestStretch(() => wholeQueue(s.inc));
  line('queue, whole (cold)', q, `due ${q.value.length}, hash ${hash(q.value)}`);
  line('queue, whole (again)', await longestStretch(() => wholeQueue(s.inc)));
  const c = await longestStretch(() => pagedContext(s.inc, s.hero.key));
  line('context, hero, paged (after the queue)', c, `hash ${hash(c.value)}`);
  const r = await longestStretch(() => s.inc.retiredItems(PROJECT));
  line('retired-description audit', r, `items ${r.value?.length}, hash ${hash(r.value)}`);
  console.log(`world builds: ${s.worlds()}`);
  s.close();
}
{
  const s = scaleWorld();
  const c = await longestStretch(() => pagedContext(s.inc, s.hero.key));
  line('context, hero, paged (cold)', c, `${c.value.length} pages, hash ${hash(c.value)}`);
  s.close();
}
{
  const s = scaleWorld();
  const keys = ['page:cid00000', 'page:cid00001', 'page:cid00002', 'page:cid00003'];
  const p = await longestStretch(() =>
    Promise.all([...keys, ...keys].map((k) => s.inc.context(PROJECT, k, { limit: 500, offset: 0 }))),
  );
  line('eight parallel contexts (cold)', p);
  s.close();
}
{
  const s = scaleWorld();
  if ('precompute' in s.inc) {
    const p = await longestStretch(() => s.inc.precompute(PROJECT));
    line('background precompute (cold)', p, JSON.stringify(p.value));
    line('queue, whole, after the precompute', await longestStretch(() => wholeQueue(s.inc)));
    const page = s.lore[7]!;
    s.editPage(page, [
      ...s.unitsOf(page),
      {
        unit: 'text',
        text: 'Ayla Varesh rode north.',
        documentId: 'dx',
        blockId: 'bx',
        field: null,
        section: 'Coda',
      },
    ]);
    const again = await longestStretch(() => s.inc.precompute(PROJECT));
    line('precompute after one page changed', again, JSON.stringify(again.value));
  }
  s.close();
}
