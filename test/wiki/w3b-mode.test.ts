/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- tool JSON and asymmetric matchers */
/**
 * W3b (ADR 0114, part 10): WIKI_MODE. In shadow the live wiki refuses writes; in primary the import refuses to write
 * into the wiki unless told to rebuild, the write tools work on the live wiki (and default to it), LegendKeeper's
 * content tools for the AI repository are withdrawn and the MCP instructions point at wiki_guide. Going back is by the
 * setting before the first revision in primary, by restoring the backup after it; the switch-over check says which.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import {
  backToShadow,
  markPrimary,
  primaryRevisions,
  REPOSITORY_CONTENT_TOOLS,
  WIKI_PRIMARY_INSTRUCTIONS,
} from '../../src/wiki/mode.js';
import { WikiService } from '../../src/wiki/service.js';
import { judgeSwitchover, type SwitchoverFacts } from '../../src/wiki/switchover.js';
import { startStack, type Stack } from '../tools/helpers.js';
import { buildFixture, PROJECT } from './import/fixture.js';
import { ARKONA_CALENDAR } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

describe('the import and a primary wiki', () => {
  it('refuses a writing import into a primary wiki unless told to rebuild; a check run is never refused', async () => {
    const f = buildFixture();
    const svc = WikiService.open(':memory:');
    await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
    markPrimary(svc.db, Date.UTC(2026, 11, 14));
    await expect(
      runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false }),
    ).rejects.toMatchObject({ code: 'WIKI_PRIMARY', message: expect.stringContaining('--rebuild') });
    const check = await runImport(svc, new BridgeReader(f.db), f.world, {
      wiki: 'arkona',
      guard: false,
      dryRun: true,
      kind: 'check',
    });
    expect(check.failures).toEqual([]);
    const rebuilt = await runImport(svc, new BridgeReader(f.db), f.world, {
      wiki: 'arkona',
      guard: false,
      rebuild: true,
    });
    expect(rebuilt.failures).toEqual([]);
    svc.close();
  });
});

describe('going back to shadow', () => {
  it('clears primary when only a test edit and its revert were made; keeps it (restore first) after a real one', () => {
    const svc = WikiService.open(':memory:');
    svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
    const w = svc.wiki('arkona');
    svc.edit('arkona', { author: 'importer' }, [
      { op: 'create_entity', ref: '$e', type: 'polity', name: 'Ashar' },
    ]);
    const since = Date.now() - 1;
    markPrimary(svc.db, since);
    const test = svc.edit('arkona', { author: 'test' }, [
      { op: 'create_entity', ref: '$t', type: 'polity', name: 'Test polity' },
    ]);
    svc.revert('arkona', test.revision, { author: 'owner' });
    expect(primaryRevisions(svc.db, w.id, since)).toBe(0);
    expect(backToShadow(svc.db)).toEqual({ cleared: ['arkona'], needRestore: [] });

    // Primary again from a moment after everything so far (applied_at has millisecond resolution).
    const again = (svc.db.prepare('SELECT MAX(applied_at) AS t FROM revisions').get() as { t: number }).t + 1;
    while (Date.now() < again) {
      /* wait out the millisecond */
    }
    markPrimary(svc.db, again);
    svc.edit('arkona', { author: 'agent' }, [
      { op: 'create_entity', ref: '$r', type: 'polity', name: 'Real polity' },
    ]);
    expect(backToShadow(svc.db)).toEqual({ cleared: [], needRestore: [{ slug: 'arkona', revisions: 1 }] });
    svc.close();
  });
});

const READY: SwitchoverFacts = {
  wiki: 'arkona',
  mode: 'shadow',
  primarySince: null,
  newestFull: { id: 'snap_full', takenAt: 1_000 },
  newestSnapshot: { id: 'snap_change', takenAt: 2_000 },
  lastImport: { kind: 'change', lastSnapshot: 'snap_change', startedAt: 3_000, finishedAt: 4_000 },
  images: { clean: true, verdict: 'Clean: every image is local.' },
  shadow: { compared: 900, differences: 0 },
  lastWikiChange: 4_000,
  backup: { file: 'wiki-nightly-20261214T0300Z.db.gz', at: 5_000 },
  offsite: { at: 6_000 },
  primaryRevisions: 0,
  verification: null,
};

describe('the switch-over check', () => {
  it('says ready when steps 1 to 4 are, and leaves step 5 to the owner', () => {
    const c = judgeSwitchover(READY);
    expect(c.readyToSwitch).toBe(true);
    expect(c.verdict).toBe('Ready to switch over when the owner decides.');
    expect(c.steps.map((s) => s.state)).toEqual([
      'ready',
      'ready',
      'ready',
      'ready',
      'owner',
      'later',
      'later',
    ]);
    expect(c.goingBack).toMatch(/nothing to go back from/);
  });

  it('names what is not ready, and why', () => {
    const c = judgeSwitchover({
      ...READY,
      lastImport: { kind: 'full', lastSnapshot: 'snap_full', startedAt: 500, finishedAt: 900 },
      images: { clean: false, verdict: '2 images are missing.' },
      shadow: { compared: 900, differences: 3 },
      backup: { file: 'wiki-nightly-old.db.gz', at: 100 },
      offsite: null,
    });
    expect(c.readyToSwitch).toBe(false);
    expect(c.verdict).toBe('Not ready: steps 1, 2, 3, 4 still to do.');
    expect(c.steps[0]!.why).toMatch(/has not been imported since it was taken: run a catch-up/);
    expect(c.steps[1]!.why).toBe('2 images are missing.');
    expect(c.steps[2]!.why).toMatch(/^3 differences of 900 pages/);
    expect(c.steps[3]!.why).toMatch(/older than the wiki's last change.*no off-site copy yet/);
    expect(
      judgeSwitchover({ ...READY, lastImport: { ...READY.lastImport!, lastSnapshot: 'snap_full' } }).steps[0]!
        .why,
    ).toMatch(/but the newest is snap_change/);
  });

  it('in primary: asks for the test edit, then says verified; going back by the setting or by restoring', () => {
    const primary = {
      ...READY,
      mode: 'primary' as const,
      primarySince: 10_000,
      shadow: { compared: 900, differences: 7 },
      lkSincePrimary: { changeSnapshots: 0, frozenRuns: [], audits: 0 },
    };
    const unverified = judgeSwitchover(primary);
    expect(unverified.verdict).toBe('The wiki is primary: verify it with a test edit and its revert.');
    expect(unverified.steps.map((s) => s.state)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'done',
      'not_ready',
      'done',
    ]);
    expect(unverified.goingBack).toMatch(/set WIKI_MODE=shadow and restart/);
    const verified = judgeSwitchover({ ...primary, verification: { revision: 'r_test', revert: 'r_back' } });
    expect(verified.verdict).toBe('The wiki is primary and verified.');
    expect(verified.steps[5]!.why).toBe('Test edit r_test, reverted by r_back.');
    const later = judgeSwitchover({ ...primary, primaryRevisions: 4 });
    expect(later.goingBack).toMatch(/^4 revisions have been made in primary: restore the wiki backup/);
    expect(judgeSwitchover({ ...READY, mode: 'primary' }).goingBack).toMatch(/before restarting/);
  });

  it('W4b.2: once primary, reports LegendKeeper automation stopped, or what ran since', () => {
    const primary = {
      ...READY,
      mode: 'primary' as const,
      primarySince: 10_000,
      verification: { revision: 'r_test', revert: 'r_back' },
    };
    const stopped = judgeSwitchover({
      ...primary,
      lkSincePrimary: { changeSnapshots: 0, frozenRuns: [{ job: 'automation-run', runs: 0 }], audits: 0 },
    });
    expect(stopped.steps[6]).toMatchObject({
      step: 7,
      title: 'LegendKeeper automation stopped',
      state: 'done',
    });
    expect(stopped.steps[6]!.why).toMatch(/nightly full snapshot goes on/);
    expect(stopped.verdict).toBe('The wiki is primary and verified.');
    const ran = judgeSwitchover({
      ...primary,
      lkSincePrimary: { changeSnapshots: 2, frozenRuns: [{ job: 'automation-run', runs: 1 }], audits: 1 },
    });
    expect(ran.steps[6]!.state).toBe('not_ready');
    expect(ran.steps[6]!.why).toMatch(/2 change snapshots, automation-run ran 1 time, 1 audit/);
    expect(ran.verdict).toMatch(/LegendKeeper automation ran since: see step 7/);
    expect(judgeSwitchover({ ...primary, lkSincePrimary: null }).steps[6]!.state).toBe('not_ready');
    expect(judgeSwitchover(READY).steps[6]!.why).toMatch(/^In primary: every write to LegendKeeper/);
  });
});

describe('the write tools in primary', () => {
  it('write the live wiki by default; in shadow the default is the trial and the live wiki refuses', async () => {
    const svc = WikiService.open(':memory:');
    svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
    svc.edit('arkona', { author: 'importer' }, [
      { op: 'create_entity', ref: '$e', type: 'polity', name: 'Ashar' },
    ]);
    const tool = (mode: 'shadow' | 'primary') =>
      wikiWriteTools(
        deps,
        () => svc,
        () => null,
        { mode },
      ).find((t) => t.name === 'wiki_rename')!;
    const run = async (mode: 'shadow' | 'primary', extra: Record<string, unknown> = {}) => {
      const t = tool(mode);
      const r = await t.handler(
        t.inputSchema.parse({ entity: 'Ashar', name: 'Ashar Imperial', from: '5A 931', ...extra }),
        CTX,
      );
      return {
        body: JSON.parse((r.content[0] as { text: string }).text.split('\n')[0]!),
        isError: r.isError === true,
      };
    };
    // In shadow the default is the trial (here there is none); the live wiki, named, refuses.
    expect((await run('shadow')).body.error.code).toBe('WIKI_NO_TRIAL');
    const shadow = await run('shadow', { wiki: 'live' });
    expect(shadow.isError).toBe(true);
    expect(shadow.body.error.code).toBe('WIKI_SHADOW');
    const primary = await run('primary');
    expect(primary.isError).toBe(false);
    expect(primary.body.applied).toBe(true);
    svc.close();
  });
});

describe('the running bridge in primary', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await startStack({
      env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary', WIKI_SHADOW_SYNC: 'true' },
    });
  });
  afterAll(async () => {
    stack.runtime.wiki.attach(null);
    await stack.close();
  });

  it('withdraws the repository content tools, keeps the rest, stops the sync and points the instructions at the guide', () => {
    const names = new Set(stack.runtime.tools.map((t) => t.name));
    for (const n of REPOSITORY_CONTENT_TOOLS) expect(names.has(n), n).toBe(false);
    for (const n of ['wiki_edit', 'wiki_guide', 'wiki_search', 'list_projects', 'bridge_info'])
      expect(names.has(n), n).toBe(true);
    expect(stack.runtime.wiki.sync).toBeNull();
    expect(stack.runtime.instructions).toBe(WIKI_PRIMARY_INSTRUCTIONS);
    expect(WIKI_PRIMARY_INSTRUCTIONS).toContain('wiki_guide');
  });

  it('records the first start in primary on the attached wiki', () => {
    const svc = WikiService.open(':memory:');
    svc.createWiki(stack.runtime.projects.agentDefault().name, 'Test', ARKONA_CALENDAR);
    stack.runtime.wiki.attach(svc);
    const row = svc.db.prepare('SELECT primary_since FROM wikis').get() as { primary_since: number | null };
    expect(row.primary_since).toBeGreaterThan(0);
    stack.runtime.wiki.attach(null);
    svc.close();
  });
});
