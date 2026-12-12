/**
 * W2a: the import, run in a fresh Node process by the import budgets, so its time and peak memory are its own.
 *
 *   import-probe.ts <scale> <dir>   seeds <dir>/bridge.db, imports the LK-shaped world at <scale> times Arkona into
 *                                   <dir>/wiki.db (the bridge database opened read-only, as on the server), then runs
 *                                   the import again (nothing changed: nothing written), and prints one JSON line.
 */
import { join } from 'node:path';
import { runImport } from '../../../src/wiki/import/importer.js';
import { BridgeReader, openBridgeReadOnly } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { LK_PROJECT, lkWorld } from './lkworld.js';

const [scaleArg, dir] = process.argv.slice(2) as [string, string];
const scale = Number(scaleArg);
const world = lkWorld(scale);
const bridgePath = join(dir, 'bridge.db');
const wikiPath = join(dir, 'wiki.db');
world.seedBridge(bridgePath);

const bridge = openBridgeReadOnly(bridgePath);
const svc = WikiService.open(wikiPath, { bridgeDbPath: bridgePath });
let peakHeap = 0;
const timer = setInterval(() => {
  peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
}, 200);
const t0 = performance.now();
const r = await runImport(svc, new BridgeReader(bridge), world.source, {
  wiki: 'arkona',
  project: LK_PROJECT,
});
const ms = performance.now() - t0;
const rssAfterFirst = process.resourceUsage().maxRSS / 1024;
const t1 = performance.now();
const again = await runImport(svc, new BridgeReader(bridge), world.source, {
  wiki: 'arkona',
  project: LK_PROJECT,
});
const againMs = performance.now() - t1;
clearInterval(timer);
const blocks = (svc.db.prepare('SELECT COUNT(*) AS n FROM blocks').get() as { n: number }).n;
const entities = (svc.db.prepare('SELECT COUNT(*) AS n FROM entities').get() as { n: number }).n;
svc.close();
bridge.close();
console.log(
  JSON.stringify({
    scale,
    counts: world.counts,
    ms,
    maxRssMB: rssAfterFirst,
    peakHeapMB: peakHeap / 1024 / 1024,
    againMs,
    againRevisions: again.revisions,
    failures: r.failures.length,
    firstFailure: r.failures[0] ?? null,
    revisions: r.revisions,
    wiki: { blocks, entities },
    report: {
      pages: r.pages,
      unclassified: r.unclassified,
      mentions: {
        total: r.mentions.total,
        resolved: r.mentions.resolved,
        unresolved: r.mentions.unresolved.length,
      },
      events: { total: r.events.total, dated: r.events.dated, undated: r.events.undated.length },
      images: r.images,
      lifeDates: r.lifeDates.imported,
      facts: { mapped: r.facts.mapped, written: r.facts.written },
    },
  }),
);
