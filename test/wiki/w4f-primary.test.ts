/**
 * W4f (ADR 0135): the wiki is primary, and what W3a built for the shadow period goes.
 *
 * - The trial wiki's file (and its -wal and -shm) is deleted by a once-only start-up pass, its size in the log line; the
 *   second start does nothing (a file there then is left alone: nothing clones it again). On the imported fixture world.
 * - Where that file is: the retired WIKI_TRIAL_DB_PATH while the env file still names it, else beside the wiki; never the
 *   wiki's own file or the bridge's; nothing for a wiki in memory.
 * - Once the wiki has been primary, the bridge refuses to start with WIKI_MODE=shadow, saying why.
 * - No tool takes a `wiki` argument any more, and every description stays under the limit.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { retiredTrialOption } from '../../src/runtime.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { markPrimary } from '../../src/wiki/mode.js';
import { WikiService } from '../../src/wiki/service.js';
import { startupPasses } from '../../src/wiki/startup.js';
import { WikiError } from '../../src/wiki/store.js';
import { startStack } from '../tools/helpers.js';
import { buildFixture, PROJECT } from './import/fixture.js';
import { ARKONA_CALENDAR } from './helpers.js';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'w4f-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function logger() {
  const lines: { obj: Record<string, unknown>; msg: string }[] = [];
  const at = (obj: Record<string, unknown>, msg: string) => void lines.push({ obj, msg });
  return { lines, log: { info: at, warn: at } };
}

describe('the trial wiki is deleted, once', () => {
  it('deletes its file, -wal and -shm at the first start, logging the size; the second start does nothing', async () => {
    const dir = tmp();
    const f = buildFixture();
    const svc = WikiService.open(join(dir, 'wiki.db'));
    await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona' });
    const before = readFileSync(join(dir, 'wiki.db')).length;
    const trial = join(dir, 'wiki-trial.db');
    writeFileSync(trial, Buffer.alloc(4096, 1));
    writeFileSync(`${trial}-wal`, Buffer.alloc(1000, 2));
    writeFileSync(`${trial}-shm`, Buffer.alloc(24, 3));

    const first = logger();
    const r = startupPasses(svc, first.log, { trialPath: trial });
    const pass = r.upgrades.find((u) => u.name === 'w4f-trial-wiki-deleted')!;
    expect(pass.counts).toEqual({
      files: 3,
      bytes: 5120,
      megabytes: 0,
      deleted: [`${trial} (4096 bytes)`, `${trial}-wal (1000 bytes)`, `${trial}-shm (24 bytes)`],
    });
    for (const p of [trial, `${trial}-wal`, `${trial}-shm`]) expect(existsSync(p)).toBe(false);
    const line = first.lines.find((l) => l.obj.upgrade === 'w4f-trial-wiki-deleted')!;
    expect(line.msg).toBe(
      'wiki upgrade: the trial wiki’s file deleted (W3a’s copy for trying changes; the wiki is primary)',
    );
    expect(line.obj).toMatchObject({ files: 3, bytes: 5120 });
    // The wiki itself is untouched: its file, its entities.
    expect(existsSync(join(dir, 'wiki.db'))).toBe(true);
    expect(svc.entity('arkona', 'Mehrana al-Khalid').uid).toMatch(/^e_/);
    expect(before).toBeGreaterThan(0);

    // The second start: the pass is recorded, so a file there now is never touched.
    writeFileSync(trial, 'left alone');
    const second = logger();
    const again = startupPasses(svc, second.log, { trialPath: trial });
    expect(again.upgrades.map((u) => u.name)).not.toContain('w4f-trial-wiki-deleted');
    expect(second.lines.some((l) => l.obj.upgrade === 'w4f-trial-wiki-deleted')).toBe(false);
    expect(readFileSync(trial, 'utf8')).toBe('left alone');
    svc.close();
  });

  it('a bridge with no trial file records the pass with nothing deleted', () => {
    const svc = WikiService.open(':memory:');
    svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
    const r = startupPasses(svc, undefined, {});
    expect(r.upgrades.find((u) => u.name === 'w4f-trial-wiki-deleted')!.counts).toEqual({
      files: 0,
      bytes: 0,
      megabytes: 0,
      deleted: [],
    });
    svc.close();
  });

  it('finds the file: the retired setting while the env file names it, else beside the wiki; never the wiki or the bridge', () => {
    expect(retiredTrialOption('/srv/wiki.db', '/srv/bridge.db', undefined)).toEqual({
      retiredTrialPath: '/srv/wiki-trial.db',
    });
    expect(retiredTrialOption('/srv/wiki.db', '/srv/bridge.db', ' /data/old-trial.db ')).toEqual({
      retiredTrialPath: '/data/old-trial.db',
    });
    expect(retiredTrialOption('/srv/wiki.db', '/srv/bridge.db', '/srv/wiki.db')).toEqual({});
    expect(retiredTrialOption('/srv/wiki.db', '/srv/bridge.db', '/srv/bridge.db')).toEqual({});
    expect(retiredTrialOption(':memory:', ':memory:', undefined)).toEqual({});
  });
});

describe('the way back to shadow is retired', () => {
  it('a bridge in shadow refuses a wiki that has been primary, saying why, and leaves no wiki attached', async () => {
    const stack = await startStack({ env: { WIKI_ENABLED: 'true' } });
    try {
      const name = stack.runtime.projects.agentDefault().name;
      const svc = WikiService.open(':memory:');
      svc.createWiki(name, 'Arkona', ARKONA_CALENDAR);
      // Never primary: attached as before.
      stack.runtime.wiki.attach(svc);
      expect(stack.runtime.wiki.wiki()).toBe(svc);
      stack.runtime.wiki.attach(null);
      markPrimary(svc.db, Date.UTC(2026, 11, 20, 12));
      let refused: unknown;
      try {
        stack.runtime.wiki.attach(svc);
      } catch (e) {
        refused = e;
      }
      expect(refused).toBeInstanceOf(WikiError);
      expect((refused as WikiError).code).toBe('SHADOW_AFTER_PRIMARY');
      expect((refused as WikiError).message).toMatch(
        /^WIKI_MODE=shadow is refused: the wiki .* has been primary since .*Set WIKI_MODE=primary and start again/,
      );
      expect(stack.runtime.wiki.wiki()).toBeNull();
      svc.close();
    } finally {
      stack.runtime.wiki.attach(null);
      await stack.close();
    }
  });
});

describe('no tool takes a wiki argument', () => {
  const deps = {
    selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
    projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
  } as unknown as ToolDeps;

  it.each(['shadow', 'primary'] as const)('in %s', (mode) => {
    const tools = [...wikiTools(deps, () => null, { mode }), ...wikiWriteTools(deps, () => null, { mode })];
    expect(tools.length).toBeGreaterThan(30);
    for (const t of tools) {
      const shape = (t.inputSchema as unknown as { shape?: Record<string, unknown> }).shape;
      expect(shape, t.name).toBeDefined();
      expect(Object.keys(shape!), t.name).not.toContain('wiki');
      expect(t.description, t.name).not.toMatch(/trial/i);
      expect(t.description.length, t.name).toBeLessThan(900);
    }
  });
});
