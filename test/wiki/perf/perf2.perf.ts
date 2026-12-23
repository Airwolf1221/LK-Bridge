/**
 * PERF-2 (ADR 0160, amendment of 23 December 2026): the enrichment queue's budgets, at the scale world.
 *
 * - The queue's time after a one-block enrichment edit to a page with 1,000 neighbours: under 1 s (it recomputes the
 *   page itself, never its circle). The same edit from an ordinary chat is reported, not budgeted: it still takes the
 *   whole circle.
 * - `wiki_enrichment record` with an empty queue: p95 under 100 ms.
 *
 * Nothing measured the queue before, so the hub is built here: a place with 1,000 typed links to it, every page
 * enriched.
 */
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, inject, it } from 'vitest';
import { dueIndex } from '../../../src/wiki/enrichment-due.js';
import { Enrichment } from '../../../src/wiki/enrichment.js';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, stats } from './results.js';

const path = inject('wikiPerfWorld');
const wiki = 'arkona';
const agent = { author: 'mcp:Claude desktop/writer', principalId: 'grant_perf2' };

it('PERF-2 queues only the page after an enrichment edit to a hub, and records quickly with an empty queue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf2-'));
  const file = join(dir, 'wiki.db');
  copyFileSync(path, file);
  const svc = WikiService.open(file);
  try {
    const { db } = svc;
    const { places } = JSON.parse(readFileSync(path + '.sample.json', 'utf8')) as { places: string[] };
    const hub = places[0]!;
    const hubId = svc.store.entity(hub).id;
    // The hub's own block, for the edits below.
    const block = svc.edit(wiki, { author: 'owner' }, [
      { op: 'create_document', entity: hub, name: 'PERF-2 notes', ref: '$d' },
      {
        op: 'insert_block',
        document: '$d',
        ref: '$b',
        content: { type: 'paragraph', content: [{ type: 'text', text: 'The harbour opened in spring.' }] },
      },
    ]).refs.$b!;
    const linked = db
      .prepare(
        `INSERT OR IGNORE INTO links(wiki_id,from_entity,rel,to_entity)
         SELECT wiki_id,id,'related',? FROM entities WHERE id<>? AND deleted=0 AND person_id IS NULL
         ORDER BY type_key='place' DESC,id LIMIT 1000`,
      )
      .run(hubId, hubId).changes;
    expect(linked).toBe(1000);
    db.exec(`INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,outcome,revisions)
      SELECT e.id,(SELECT max(application_seq) FROM revisions),e.type_key,v.checklist_version,v.fields_version,'fixture',1,'enriched','[]'
      FROM entities e JOIN enrichment_types v ON v.wiki_id=e.wiki_id AND v.type_key=e.type_key
      WHERE e.deleted=0 AND e.person_id IS NULL;
      DELETE FROM enrichment_pending; DELETE FROM enrichment_dirty;`);
    const index = dueIndex(svc);
    await index.drain();
    const run = svc.workstream(wiki, 'Enrichment: PERF-2', agent.author);
    const words = [
      'a new quay',
      'a customs house',
      'the lighthouse',
      'a dry dock',
      'the fish market',
      'a ropewalk',
    ];
    const queueTime = async (author: typeof agent & { workstream?: string }, i: number) => {
      svc.edit(wiki, author, [
        {
          op: 'edit_block',
          block,
          content: {
            type: 'paragraph',
            content: [{ type: 'text', text: `In year ${i} the town built ${words[i % 6]}.` }],
          },
        },
      ]);
      const start = performance.now();
      await index.drain();
      return performance.now() - start;
    };
    await queueTime({ ...agent, workstream: run }, 0);
    const narrow: number[] = [];
    for (let i = 1; i <= 6; i++) narrow.push(await queueTime({ ...agent, workstream: run }, i));
    const hubEdit = record({
      name: 'Enrichment queue after a run’s one-block edit to a page with 1,000 neighbours',
      unit: 'ms',
      ...stats(narrow),
      budget: 1000,
    });
    console.log(hubEdit);
    const ordinary = record({
      name: 'Enrichment queue after an ordinary chat’s one-block edit to a page with 1,000 neighbours',
      unit: 'ms',
      ...stats([await queueTime(agent, 7)]),
      budget: null,
    });
    console.log(ordinary);

    // record, each with an empty queue: owner flags make pages due, then one handout and record at a time.
    const owner = new Enrichment(svc, wiki, 'owner');
    const due = places.slice(1, 41);
    for (const entity of due) owner.flag({ entity }, true);
    await index.drain();
    const q = new Enrichment(svc, wiki, agent.author, agent.principalId);
    const records: number[] = [];
    for (let i = 0; i < due.length; i++) {
      await index.drain();
      expect(
        db.prepare('SELECT 1 FROM enrichment_pending UNION ALL SELECT 1 FROM enrichment_dirty').get(),
      ).toBeUndefined();
      const [h] = q.next({ type: 'place', limit: 1 }).entities;
      if (!h) break;
      const start = performance.now();
      await q.record({ handout: h.handout, outcome: 'enriched' });
      if (i >= 5) records.push(performance.now() - start);
    }
    expect(records.length).toBeGreaterThanOrEqual(30);
    const recorded = record({
      name: 'wiki_enrichment record with an empty queue',
      unit: 'ms',
      ...stats(records),
      budget: 100,
    });
    console.log(recorded);
    expect(hubEdit.max).toBeLessThan(1000 * MULTIPLIER);
    expect(recorded.p95).toBeLessThan(100 * MULTIPLIER);
  } finally {
    await dueIndex(svc).close();
    svc.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
