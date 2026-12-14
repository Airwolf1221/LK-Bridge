/**
 * OPS3 (ADR 0115): progress that moves. The first import of Arkona on 14 December 2026 printed "… 0 of 2403 subjects"
 * 27 times while its entities were created in batches: the count added only updated and unchanged subjects (a first
 * import's are "written"), and creating the entities, a phase of its own, said nothing. Now the phases are listed at
 * the start, each is named as it begins, entity creation has its own count, and the subjects' count is every subject
 * handled. Fixtures only.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IMPORT_PHASES, runImport, type ImportProgress } from '../../../src/wiki/import/importer.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, type Built } from './fixture.js';

let g: Built;
let wiki: WikiService;
let dir: string;
beforeEach(() => {
  g = buildFixture();
  wiki = WikiService.open(':memory:');
  dir = mkdtempSync(join(tmpdir(), 'lkb-wiki-progress-'));
});
afterEach(() => {
  wiki.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('a first import says where it is', () => {
  it('lists its phases, names each as it starts, counts the entities it creates and every subject it handles', async () => {
    const lines: string[] = [];
    const seen: ImportProgress[] = [];
    const r = await runImport(wiki, new BridgeReader(g.db), g.world, {
      wiki: 'arkona',
      imageDir: dir,
      batch: 1,
      log: (m) => lines.push(m),
      onProgress: (p) => seen.push(p),
    });
    const text = lines.join('\n');
    expect(lines[0]).toBe(
      `This import goes through 6 phases: ${IMPORT_PHASES.write.map((p, i) => `${i + 1}. ${p}`).join('; ')}.`,
    );
    for (let i = 1; i <= 6; i++) expect(text).toMatch(new RegExp(`^Phase ${i} of 6: `, 'm'));
    // In order.
    const at = (i: number) => lines.findIndex((l) => l.startsWith(`Phase ${i} of 6:`));
    for (let i = 1; i < 6; i++) expect(at(i)).toBeLessThan(at(i + 1));

    const created = r.entities.created;
    expect(created).toBeGreaterThan(0);
    expect(text).toMatch(
      new RegExp(
        `^Phase 3 of 6: creating the entities the wiki does not have yet \\(${created.toLocaleString('en-GB')} to create, in batches of 400\\)`,
        'm',
      ),
    );
    expect(text).toContain(
      `… creating entities: ${created.toLocaleString('en-GB')} of ${created.toLocaleString('en-GB')}`,
    );
    const ent = seen.filter((p) => p.phase === 'entities');
    expect(ent.at(-1)?.entities).toEqual({ done: created, total: created });

    // The subjects' count moves from the first report: never stuck at 0.
    const counts = [...text.matchAll(/^… writing subjects: ([\d,]+) of ([\d,]+) \(/gm)].map((m) =>
      Number(m[1]!.replace(/,/g, '')),
    );
    expect(counts.length).toBeGreaterThan(1);
    expect(counts[0]).toBeGreaterThan(0);
    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeGreaterThan(counts[i - 1]!);
    expect(text).not.toMatch(/… 0 of \d+ subjects/);
  });

  it('a second import creates nothing and says so; a check lists its own phases', async () => {
    await runImport(wiki, new BridgeReader(g.db), g.world, { wiki: 'arkona', imageDir: dir });
    const lines: string[] = [];
    await runImport(wiki, new BridgeReader(g.db), g.world, {
      wiki: 'arkona',
      imageDir: dir,
      log: (m) => lines.push(m),
    });
    expect(lines).toContain(
      'Phase 3 of 6: creating the entities the wiki does not have yet (none to create) ...',
    );
    const check: string[] = [];
    await runImport(wiki, new BridgeReader(g.db), g.world, {
      wiki: 'arkona',
      imageDir: dir,
      dryRun: true,
      kind: 'check',
      log: (m) => check.push(m),
    });
    expect(check[0]).toMatch(
      /^This check goes through 5 phases: 1\. reading the snapshots; .*4\. comparing the subjects with the wiki \(nothing is written\); 5\. finishing\.$/,
    );
  });
});
