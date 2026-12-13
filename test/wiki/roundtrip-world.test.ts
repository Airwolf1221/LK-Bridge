/**
 * W3a (ADR 0111): the round trip on whole wikis: the W1 world generator's content, and the fixture worlds imported from
 * LegendKeeper's shapes (W2a, W2a.2: callouts, expands, secrets, layout columns, nested lists, tables with merged cells,
 * images, collections). Every document, written as agents read it and read back as a whole-document edit, changes
 * nothing; and the read-only command's report says so.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { openReadOnly, roundtripReport, shortDiff, summariseRoundtrip } from '../../src/wiki/roundtrip.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture } from './import/fixture.js';
import { ARKONA_CALENDAR } from './helpers.js';
import { buildRealShaped } from './import/realshape.js';
import { buildW2a2 } from './import/w2a2world.js';
import { generateWorld, PROVISIONAL, scaled } from './perf/world.js';

describe('the round trip on whole wikis', () => {
  it('is clean on the W1 world generator’s content', () => {
    const world = generateWorld(scaled(PROVISIONAL, 0.01), { seed: 5 });
    const r = roundtripReport(world.w);
    expect(r.failures.slice(0, 3)).toEqual([]);
    expect(r.blocks).toBeGreaterThan(500);
    expect(summariseRoundtrip(r)).toMatch(
      /^Round trip clean: \d+ blocks in \d+ documents all come back identical/m,
    );
  });

  it.each([
    ['the W2a fixture', () => buildFixture()],
    ['the real-shaped world', () => buildRealShaped()],
    ['the W2a.2 world (containers, layouts, tables, collections)', () => buildW2a2()],
  ])('is clean on %s, imported', async (_name, build) => {
    const f = build();
    const svc = WikiService.open(':memory:');
    await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
    const r = roundtripReport(svc);
    expect(r.failures).toEqual([]);
    expect(r.blocks).toBeGreaterThan(10);
  });

  it('reports a block that does not come back, with its document and a short diff, read-only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wiki-rt-'));
    try {
      const path = join(dir, 'wiki.db');
      const w = WikiService.open(path);
      w.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
      w.close();
      const ro = openReadOnly(path);
      expect(() => ro.db.prepare("INSERT INTO wikis (slug) VALUES ('x')").run()).toThrow();
      const r = roundtripReport(ro);
      expect(r).toMatchObject({ wikis: 1, documents: 0, failures: [] });
      ro.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // A block the reader cannot take back (a mention of an entity the wiki does not have) is reported, with its document.
    const w = WikiService.open(':memory:');
    w.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
    const res = w.edit('arkona', { author: 't' }, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Al-Qudah' },
      { op: 'create_document', ref: '$d', entity: '$e', name: 'Notes' },
      {
        op: 'insert_block',
        ref: '$b',
        document: '$d',
        content: { type: 'paragraph', content: [{ type: 'text', text: 'x' }] },
      },
    ]);
    w.db
      .prepare('UPDATE blocks SET content = ? WHERE uid = ?')
      .run(
        JSON.stringify({
          type: 'paragraph',
          content: [{ type: 'mention', entity: 'e_zzzzzzzzzzzzzzzz', words: 'Nowhere' }],
        }),
        res.refs.$b,
      );
    const bad = roundtripReport(w);
    expect(bad.failures).toEqual([
      expect.objectContaining({ document: res.refs.$d, documentName: 'Notes', kind: 'unreadable' }),
    ]);
    expect(summariseRoundtrip(bad)).toMatch(/Notes \(d_\w+\): unreadable[\s\S]*do not come back identical/);
    expect(shortDiff('{"a":"hello world"}', '{"a":"hello there"}')).toBe(
      'stored:    {"a":"hello [world]"}\nread back: {"a":"hello [there]"}',
    );
  });
});
