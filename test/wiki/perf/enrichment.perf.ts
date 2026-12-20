import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, inject, it } from 'vitest';
import { registerOverview } from '../../../src/admin/routes/overview.js';
import type { RouteContext } from '../../../src/admin/routes/util.js';
import { WikiService } from '../../../src/wiki/service.js';
import { dueIndex } from '../../../src/wiki/enrichment-due.js';
import { Enrichment } from '../../../src/wiki/enrichment.js';
import { EVENT_CATEGORIES } from '../../../src/wiki/upgrades.js';
import { MULTIPLIER, record, sample, stats } from './results.js';

const path = inject('wikiPerfWorld');
const wiki = 'arkona';

// The full handler with a local project and stubbed credentials. No network.
function overviewApp(svc: WikiService) {
  const api = Fastify();
  const project = { name: wiki, id: null, status: 'unverified', keyValid: null };
  registerOverview(api, {
    now: Date.now,
    deps: {
      services: { credentials: { totpRequired: () => false, warnings: () => [] } },
      runtime: {
        projects: { defaultProject: () => project, list: () => [], notes: [] },
        secrets: { state: () => ({}) },
        wiki: { wiki: () => svc, mode: 'primary' },
      },
    },
  } as unknown as RouteContext);
  return api;
}

it('answers Overview in under 50 ms with enrichment baselines throughout the scale world', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'enrichment-'));
  const file = join(dir, 'wiki.db');
  copyFileSync(path, file);
  const svc = WikiService.open(file);
  const api = overviewApp(svc);
  try {
    const { events } = JSON.parse(readFileSync(path + '.sample.json', 'utf8')) as { events: string[] };
    EVENT_CATEGORIES.run(svc, {});
    // Leave a slice of history and some never-enriched pages for next.
    const n = svc.db
      .prepare(
        `INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,outcome,revisions)
      SELECT e.id,(SELECT max(application_seq)-500 FROM revisions),e.type_key,v.checklist_version,v.fields_version,'fixture',1,'enriched','[]'
      FROM entities e JOIN enrichment_types v ON v.wiki_id=e.wiki_id AND v.type_key=e.type_key
      WHERE e.deleted=0 AND e.person_id IS NULL AND e.id%20<>0`,
      )
      .run().changes;
    console.log('Pages with credit', n);
    const startRebuild = performance.now();
    await dueIndex(svc).rebuild();
    console.log('Rebuild ms', performance.now() - startRebuild);
    const queue = new Enrichment(svc, wiki);
    const get = async () => {
      const start = performance.now();
      const res = await api.inject('/overview');
      const ms = performance.now() - start;
      expect(res.statusCode, res.body.slice(0, 100)).toBe(200);
      expect(res.json<{ wiki: { enrichment: unknown[] } }>().wiki.enrichment.length).toBeGreaterThan(0);
      return ms;
    };
    await get();
    const times = [];
    for (let i = 0; i < 5; i++) times.push(await get());
    const overview = record({ name: 'Overview with enrichment', unit: 'ms', ...stats(times), budget: 50 });
    console.log(overview);
    console.log('status', stats(sample(5, () => queue.status('event'))));
    console.log('next', stats(sample(5, () => queue.next({ type: 'event' }))));
    const apply = [];
    for (const subject of events.slice(150, 156)) {
      const draft = svc.openRevision(wiki, { author: 'owner' });
      svc.addOperations(draft, [
        { op: 'set_fact', subject, property: 'category', value: { enum: 'Military' } },
      ]);
      const start = performance.now();
      svc.apply(draft);
      apply.push(performance.now() - start);
    }
    console.log('apply', stats(apply.slice(1)));
    const draft = svc.openRevision(wiki, { author: 'owner' });
    svc.addOperations(
      draft,
      events
        .slice(0, 150)
        .map((subject) => ({ op: 'set_fact', subject, property: 'category', value: { enum: 'Military' } })),
    );
    await dueIndex(svc).drain();
    // Probe the entire interval, including deferred work, with three simultaneous
    // dashboard requests after commit. The browser test covers the live UI.
    const rss = () => process.memoryUsage.rss() / 1048576;
    const initial = rss();
    let peak = initial;
    let last = performance.now();
    let longest = 0;
    const tick = () => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      peak = Math.max(peak, rss());
    };
    const timer = setInterval(tick, 1);
    try {
      await delay(5);
      const start = performance.now();
      svc.apply(draft);
      const applied = performance.now() - start;
      const refreshed = dueIndex(svc).drain();
      await delay(1);
      const responses = await Promise.all(
        Array.from({ length: 3 }, () => api.inject('/overview?parts=unreviewedRevisions')),
      );
      await refreshed;
      tick();
      console.log('150 categories', { applied, longest, initial, peak, end: rss() });
      for (const r of responses)
        expect(r.json()).toEqual({ wiki: { unreviewedRevisions: expect.any(Number) as unknown } });
      expect(longest).toBeLessThan(100 * MULTIPLIER);
    } finally {
      clearInterval(timer);
    }
    expect(overview.p95).toBeLessThan(50 * MULTIPLIER);
  } finally {
    await api.close();
    svc.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
