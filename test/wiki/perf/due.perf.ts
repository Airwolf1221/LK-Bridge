import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, inject, it } from 'vitest';
import { processActivities } from '../../../src/observability/watchdog.js';
import { WikiService } from '../../../src/wiki/service.js';
import { dueIndex } from '../../../src/wiki/enrichment-due.js';
import { openStream, startAdminStack, type SseConnection } from '../../admin/helpers.js';
import { record, stats } from './results.js';

const path = inject('wikiPerfWorld');
it('keeps three live dashboards responsive during agent edits and the entire due drain', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'due-'));
  const file = join(dir, 'wiki.db');
  copyFileSync(path, file);
  const svc = WikiService.open(file);
  const stack = await startAdminStack();
  const streams: SseConnection[] = [];
  try {
    const db = svc.db;
    const subjects = db
      .prepare<[], { id: number; uid: string }>(
        `
 SELECT e.id,e.uid FROM entities e JOIN facts f ON f.subject_id=e.id
 WHERE e.type_key='place' AND e.deleted=0 AND f.property='name' AND f.deleted=0
 GROUP BY e.id HAVING count(*)=1 ORDER BY e.id LIMIT 202`,
      )
      .all();
    expect(subjects).toHaveLength(202);
    // An old baseline on a hub forces the journal comparison even for a
    // single-page batch. All its neighbours have up-to-date credit.
    const hub = subjects[0]!.id;
    db.prepare(
      `INSERT OR IGNORE INTO links(wiki_id,from_entity,rel,to_entity)
 SELECT wiki_id,id,'related',? FROM entities WHERE id<>? AND deleted=0 AND person_id IS NULL ORDER BY type_key='place' DESC,id LIMIT 4000`,
    ).run(hub, hub);
    db.exec(`INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,outcome,revisions)
 SELECT e.id,(SELECT max(application_seq) FROM revisions),e.type_key,v.checklist_version,v.fields_version,'fixture',1,'enriched','[]'
 FROM entities e JOIN enrichment_types v ON v.wiki_id=e.wiki_id AND v.type_key=e.type_key
 WHERE e.deleted=0 AND e.person_id IS NULL;
 DELETE FROM enrichment_pending; DELETE FROM enrichment_dirty;`);
    db.prepare('UPDATE enrichments SET application_seq=application_seq-45000 WHERE entity_id=?').run(hub);
    const polity = db
      .prepare<[], { uid: string }>("SELECT uid FROM entities WHERE type_key='polity' ORDER BY id LIMIT 1")
      .get()!.uid;
    const drafts = [subjects.slice(0, 200), subjects.slice(200, 201), subjects.slice(201)].map((group) => {
      const draft = svc.openRevision('arkona', { author: 'mcp:fixture/writer' });
      svc.addOperations(
        draft,
        group.map(({ uid }) => ({ op: 'link', from: uid, property: 'claimed_by', to: polity })),
      );
      return draft;
    });
    for (let i = 0; i < 3; i++) {
      const stream = await openStream(stack);
      streams.push(stream);
      await stream.waitFor((f) => f.event === 'hello');
    }
    // Include the synchronous write, all worker round trips and the final
    // commit. Watchdog durations include waiting for the read-only worker.
    const times = new Map<string, number[]>();
    const active = new Map<number, { at: number; phase: string }>();
    const off = processActivities.subscribe((e) => {
      if (e.type === 'begin') {
        if (e.a.name === 'wiki:enrichment-due')
          active.set(e.a.id, { at: performance.now(), phase: String(e.a.fields.phase) });
      } else {
        const t = active.get(e.id);
        if (!t) return;
        const arr = times.get(t.phase) ?? [];
        arr.push(performance.now() - t.at);
        times.set(t.phase, arr);
        active.delete(e.id);
      }
    });
    const gaps: number[] = [];
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    };
    const timer = setInterval(tick, 1);
    const applied: number[] = [];
    try {
      await delay(5);
      const drains: Promise<void>[] = [];
      for (const draft of drafts) {
        const start = performance.now();
        svc.apply(draft);
        applied.push(performance.now() - start);
        drains.push(dueIndex(svc).drain());
        await delay(5);
      }
      await Promise.all(drains);
      tick();
    } finally {
      clearInterval(timer);
      off();
    }
    console.log({
      applied,
      phases: Object.fromEntries([...times].map(([phase, ms]) => [phase, stats(ms)])),
      gaps: stats(gaps),
    });
    for (const stream of streams) {
      await stream.waitFor(
        (f) => f.event === 'wiki' && JSON.stringify(f.data).includes('"change":"enrichment"'),
      );
      expect(
        stream.frames.filter(
          (f) => f.event === 'wiki' && JSON.stringify(f.data).includes('"change":"applied"'),
        ),
      ).toHaveLength(3);
    }
    expect(
      db.prepare('SELECT 1 FROM enrichment_pending UNION ALL SELECT 1 FROM enrichment_dirty').get(),
    ).toBeUndefined();
    // Other budget files can add older history to the shared scale world.
    // Check the hub's own change and all 201 neighbours from these drafts.
    const checks = db
      .prepare<[number, string], { revision: string; n: number }>(
        `
      SELECT j.value ->> 'revision' revision,count(*) n FROM enrichment_due d,json_each(d.checks) j
      WHERE d.entity_id=? AND j.value ->> 'revision' IN (SELECT value FROM json_each(?))
      GROUP BY j.value ->> 'revision'`,
      )
      .all(hub, JSON.stringify(drafts));
    expect(Object.fromEntries(checks.map((r) => [r.revision, r.n]))).toEqual({
      [drafts[0]!]: 199,
      [drafts[1]!]: 1,
      [drafts[2]!]: 1,
    });
    expect(
      db
        .prepare("SELECT reasons ->> '$[0].revision' revision FROM enrichment_due WHERE entity_id=?")
        .get(hub),
    ).toEqual({ revision: drafts[0] });
    expect(times.has('batch')).toBe(true);
    expect(times.get('invalidate')).toHaveLength(3);
    expect(active.size).toBe(0);
    const gap = record({
      name: 'Longest event-loop gap during enrichment',
      unit: 'ms',
      ...stats([stats(gaps).max]),
      budget: 100,
    });
    expect(gap.max).toBeLessThan(100);
  } finally {
    for (const stream of streams) stream.close();
    await stack.close();
    svc.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
