/**
 * W2b (ADR 0108): the import with its image pass, run in a fresh Node process by the image budgets, so its time and
 * peak memory are its own.
 *
 *   image-probe.ts <scale> <dir> <images>   seeds <dir>/bridge.db, imports the LK-shaped world at <scale> times Arkona
 *                                           into <dir>/wiki.db with every image's bytes in the snapshot store (read
 *                                           from <images>, generated beforehand) and the image store at
 *                                           <dir>/wiki-images, at the default two conversions at once; then runs the
 *                                           import again (nothing changed: nothing written, nothing converted), and
 *                                           prints one JSON line.
 */
import { join } from 'node:path';
import { runImport } from '../../../src/wiki/import/importer.js';
import { BridgeReader, openBridgeReadOnly } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { LK_PROJECT, lkWorld } from './lkworld.js';

const [scaleArg, dir, images] = process.argv.slice(2) as [string, string, string];
const scale = Number(scaleArg);
const world = lkWorld(scale, 1, images);
const bridgePath = join(dir, 'bridge.db');
const wikiPath = join(dir, 'wiki.db');
const imageDir = join(dir, 'wiki-images');
world.seedBridge(bridgePath);

const bridge = openBridgeReadOnly(bridgePath);
const svc = WikiService.open(wikiPath, { bridgeDbPath: bridgePath });
const options = { wiki: 'arkona', project: LK_PROJECT, imageDir, imageConcurrency: 2 };
const t0 = performance.now();
const r = await runImport(svc, new BridgeReader(bridge), world.source, options);
const ms = performance.now() - t0;
const maxRssMB = process.resourceUsage().maxRSS / 1024;
const t1 = performance.now();
const again = await runImport(svc, new BridgeReader(bridge), world.source, options);
const againMs = performance.now() - t1;
const pass = r.imagePass!;
const passAgain = again.imagePass!;
const stored = svc.db
  .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes FROM image_files')
  .get() as {
  n: number;
  bytes: number;
};
svc.close();
bridge.close();
console.log(
  JSON.stringify({
    scale,
    counts: world.counts,
    ms,
    maxRssMB,
    againMs,
    againRevisions: again.revisions,
    failures: r.failures.length,
    firstFailure: r.failures[0] ?? null,
    images: {
      listed: pass.listed,
      local: pass.local,
      missing: pass.missing.length,
      firstMissing: pass.missing[0] ?? null,
      refused: pass.refused.length,
      bytes: pass.bytes,
      files: pass.files,
      ms: pass.ms,
      stored,
    },
    again: { bytes: passAgain.bytes, files: passAgain.files, ms: passAgain.ms },
  }),
);
