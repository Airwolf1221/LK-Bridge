/**
 * PERF-3: `wiki_enrichment checks` works out only the pairs it hands out. Budgets, at the scale world, with a page of
 * 1,000 neighbours and at least 50,000 open checks:
 *
 * - `checks` with a limit of 1: p95 under 300 ms;
 * - with a limit of 10: p95 under 600 ms.
 *
 * Reported, not budgeted: the part of a handout spent finding the oldest checks (the `json_each` scan and sort of every
 * stored check), for the owner's decision on storing open checks as rows.
 *
 * The hub is a place with 1,000 typed links to it, every page enriched, then an owner's edit and an ordinary chat's to
 * each neighbour. Ten new places linked to the hub alone hold the oldest checks, so every handout measured is one of
 * the hub's; the holds are cleared between samples, so each sample hands out the same checks. Owner's edits across the
 * world, a hundred blocks to a revision and some of them the hub's neighbours', then bring the stored checks past
 * 50,000.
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
const owner = { author: 'owner' };
const agent = { author: 'mcp:Claude desktop/writer', principalId: 'grant_perf3' };
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

it('PERF-3 hands out a check of a page with 1,000 neighbours quickly, among 50,000 open checks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf3-'));
  const file = join(dir, 'wiki.db');
  copyFileSync(path, file);
  const svc = WikiService.open(file);
  try {
    const { db } = svc;
    const { places } = JSON.parse(readFileSync(path + '.sample.json', 'utf8')) as { places: string[] };
    const hub = places[0]!;
    const hubId = svc.store.entity(hub).id;
    // A page's first live block, for an owner's edit to it.
    const firstBlocks = db.prepare<[number, number, number], { entity: number; block: string }>(
      `SELECT e.id entity,(SELECT b.uid FROM documents d JOIN blocks b ON b.document_id=d.id AND b.deleted=0
         WHERE d.entity_id=e.id AND d.deleted=0 ORDER BY d.id,b.position LIMIT 1) block
       FROM entities e WHERE e.id<>? AND e.deleted=0 AND e.person_id IS NULL AND block IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM links WHERE from_entity=e.id AND to_entity=?)
       ORDER BY e.id LIMIT ?`,
    );
    const neighbours = firstBlocks.all(hubId, hubId, 1000);
    expect(neighbours).toHaveLength(1000);
    const link = db.prepare(`INSERT INTO links(wiki_id,from_entity,rel,to_entity) VALUES (?,?,'related',?)`);
    const wikiId = svc.wiki(wiki).id;
    db.transaction(() => {
      for (const n of neighbours) link.run(wikiId, n.entity, hubId);
    })();
    db.exec(`INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,outcome,revisions)
      SELECT e.id,(SELECT max(application_seq) FROM revisions),e.type_key,v.checklist_version,v.fields_version,'fixture',1,'enriched','[]'
      FROM entities e JOIN enrichment_types v ON v.wiki_id=e.wiki_id AND v.type_key=e.type_key
      WHERE e.deleted=0 AND e.person_id IS NULL;
      DELETE FROM enrichment_pending; DELETE FROM enrichment_dirty;`);
    const index = dueIndex(svc);
    await index.drain();

    // Ten places in the hub's circle alone: the oldest checks, all of them the hub's.
    const quays = [
      'Amber',
      'Basalt',
      'Coral',
      'Driftwood',
      'Ember',
      'Flint',
      'Garnet',
      'Hazel',
      'Ivory',
      'Jasper',
    ];
    for (const name of quays)
      svc.edit(wiki, owner, [
        { op: 'create_entity', type: 'place', name: `${name} Quay`, ref: '$q', distinct: true },
        { op: 'set_link', from: '$q', rel: 'related', to: hub },
      ]);
    // An owner's edit and an ordinary chat's to each neighbour: the hub's circle has 2,000 changes to read, and more
    // from the batches below.
    let start = performance.now();
    for (const [author, words] of [
      [owner, 'paved'],
      [{ author: agent.author }, 'widened'],
    ] as const)
      neighbours.forEach((n, i) =>
        svc.edit(wiki, author, [
          {
            op: 'edit_block',
            block: n.block,
            content: paragraph(`The road to the hub was ${words} in year ${i}.`),
          },
        ]),
      );
    console.log('2,000 edits to the hub’s neighbours, ms', Math.round(performance.now() - start));
    start = performance.now();
    await index.drain();
    console.log('queue after them, ms', Math.round(performance.now() - start));

    // Owner's edits across the world (the hub's neighbours among them), a hundred to a revision, until 50,000 checks
    // are open.
    const open = () =>
      db.prepare<[], { n: number }>('SELECT coalesce(sum(check_count),0) n FROM enrichment_due').get()!.n;
    const others = db
      .prepare<[number], { block: string }>(
        `SELECT (SELECT b.uid FROM documents d JOIN blocks b ON b.document_id=d.id AND b.deleted=0
           WHERE d.entity_id=e.id AND d.deleted=0 ORDER BY d.id,b.position LIMIT 1) block
         FROM entities e WHERE e.deleted=0 AND e.person_id IS NULL AND block IS NOT NULL AND e.id<>?
         ORDER BY (e.id*7919)%10007,e.id`,
      )
      .all(hubId)
      .map((r) => r.block);
    start = performance.now();
    let batches = 0;
    for (let at = 0; open() < 50_000; at += 100, batches++) {
      expect(at, 'the world ran out of pages to edit').toBeLessThan(others.length);
      svc.edit(
        wiki,
        owner,
        others.slice(at, at + 100).map((block, i) => ({
          op: 'edit_block',
          block,
          content: paragraph(`Batch ${at}: the fields lie fallow ${i}.`),
        })),
      );
      await index.drain();
    }
    console.log('batches of 100', batches, 'ms', Math.round(performance.now() - start));
    const checks = open();
    const hubChecks = db
      .prepare<[number], { n: number }>('SELECT check_count n FROM enrichment_due WHERE entity_id=?')
      .get(hubId)!.n;
    console.log('open checks', checks, 'on the hub', hubChecks);
    expect(checks).toBeGreaterThanOrEqual(50_000);
    expect(hubChecks).toBeGreaterThanOrEqual(1000);

    const q = new Enrichment(svc, wiki, agent.author, agent.principalId, undefined, 10_000);
    const handOut = (limit: number) => {
      db.exec('DELETE FROM enrichment_check_holds');
      const begin = performance.now();
      const result = q.checks({ limit });
      const ms = performance.now() - begin;
      expect(result.checks).toHaveLength(limit);
      for (const c of result.checks) expect(c.entity).toBe(hub);
      return ms;
    };
    const measure = (limit: number, n: number) => {
      for (let i = 0; i < 3; i++) handOut(limit);
      return Array.from({ length: n }, () => handOut(limit));
    };
    const one = record({
      name: 'wiki_enrichment checks, limit 1, a page with 1,000 neighbours among 50,000 open checks',
      unit: 'ms',
      ...stats(measure(1, 30)),
      budget: 300,
    });
    console.log(one);
    const ten = record({
      name: 'wiki_enrichment checks, limit 10, a page with 1,000 neighbours among 50,000 open checks',
      unit: 'ms',
      ...stats(measure(10, 20)),
      budget: 600,
    });
    console.log(ten);

    // The part still spent finding the oldest checks: the same selection as `checks`, alone.
    const oldest = db.prepare(
      `SELECT d.entity_id id,j.value ->> 'neighbour' neighbour
       FROM enrichment_due d,json_each(d.checks) j WHERE d.wiki_id=? AND d.check_count>0 AND (? IS NULL OR d.type_key=?)
       AND NOT EXISTS (SELECT 1 FROM enrichment_check_holds h WHERE h.entity_id=d.entity_id AND h.neighbour=j.value ->> 'neighbour' AND h.resolved_at IS NULL AND h.expires>?)
       ORDER BY j.value ->> 'oldest',d.uid,j.value ->> 'entity' LIMIT ?`,
    );
    const scan = Array.from({ length: 23 }, () => {
      const begin = performance.now();
      oldest.all(wikiId, null, null, Date.now(), 10);
      return performance.now() - begin;
    }).slice(3);
    console.log(
      record({
        name: 'Finding the oldest open checks (json_each scan and sort), 50,000 open checks',
        unit: 'ms',
        ...stats(scan),
        budget: null,
      }),
    );
    expect(one.p95).toBeLessThan(300 * MULTIPLIER);
    expect(ten.p95).toBeLessThan(600 * MULTIPLIER);
  } finally {
    await dueIndex(svc).close();
    svc.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
