/**
 * W4b.2 (ADR 0121): primary mode completed. Every bridge tool outside the wiki's own is classified (kept or withdrawn,
 * with the reason), the ADR's table is the classification's, and the running bridge in primary lists only what is kept;
 * LegendKeeper is frozen: its automation and audits are skipped, no change snapshot is taken, and the dashboard's
 * LegendKeeper-era actions are refused while their pages still read. Fixtures and the mock only.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_STAGES } from '../../src/mcp/tool-stages.js';
import {
  FROZEN_JOB_REASON,
  FROZEN_JOB_STOPPED,
  LK_JOBS_STOPPED_NOTE,
  LK_SWEEP_JOBS,
  FROZEN_JOBS,
  frozenAdminWrite,
  frozenNotice,
  LK_STOPS,
} from '../../src/wiki/freeze.js';
import { REPOSITORY_CONTENT_TOOLS } from '../../src/wiki/mode.js';
import {
  keptInPrimary,
  primaryCounts,
  primaryToolTable,
  PRIMARY_TOOLS,
} from '../../src/wiki/primary-tools.js';
import { startAdminStack, type AdminStack } from '../admin/helpers.js';

/** The engine's write observers: the snapshot service adds one, to take change snapshots (not in primary). */
const observers = (s: AdminStack) =>
  (s.runtime.engine as unknown as { writeObservers: Set<unknown> }).writeObservers.size;
let primaryObservers = -1;

const ADR = readFileSync(
  join(import.meta.dirname, '../../docs/adr/0121-w4b2-primary-and-nightly-sweeps.md'),
  'utf8',
);

describe('the tool classification', () => {
  it('classifies every bridge tool outside the wiki’s own, and nothing else', () => {
    // The bridge's tools; wiki_image, the wiki's own tool the table lists where it replaces arkona_get_art; and
    // wiki_collection (W4c.3, ADR 0124), listed for its rule.
    const listed = ['wiki_image', 'wiki_collection'];
    const bridge = Object.keys(TOOL_STAGES).filter((n) => !n.startsWith('wiki_') || listed.includes(n));
    expect(Object.keys(PRIMARY_TOOLS).sort()).toEqual([...bridge].sort());
    for (const [name, c] of Object.entries(PRIMARY_TOOLS)) expect(c.why.length, name).toBeGreaterThan(10);
  });

  it('keeps the bridge’s operations, the calendar, the project list and the snapshot listing; withdraws the rest', () => {
    expect(primaryCounts()).toEqual({ kept: 18, withdrawn: 110 });
    for (const n of [
      'bridge_info',
      'bridge_budget',
      'bridge_job_status',
      'bridge_journal_lookup',
      'bridge_errors_recent',
    ])
      expect(keptInPrimary(n), n).toBe(true);
    for (const n of ['calendar_date', 'list_calendars', 'list_projects', 'list_snapshots'])
      expect(keptInPrimary(n), n).toBe(true);
    for (const n of [
      'create_timeline_event',
      'create_map_feature',
      'arkona_add_character_art',
      'upload_image',
      'chronology_prose_fix',
      'legacy_dates',
      'undated_events',
      'arkona_identity_reconcile',
      'arkona_index_classify',
      'arkona_visual_hygiene',
      'inconsistency_sweep_queue',
      'cleanup_queue',
      'arkona_appraisal_fix',
      'arkona_retag_apply',
      'arkona_chapter_save',
      'arkona_brief',
      'arkona_as_of',
      'arkona_consistency',
      'arkona_working_digest',
      'restore_snapshot',
      'get_bridge_guide',
    ])
      expect(keptInPrimary(n), n).toBe(false);
    // W3b's withdrawn content tools are withdrawn still; every wiki tool is kept; anything unknown is withdrawn.
    for (const n of REPOSITORY_CONTENT_TOOLS) expect(keptInPrimary(n), n).toBe(false);
    for (const n of ['wiki_edit', 'wiki_sweep', 'wiki_story', 'wiki_collection'])
      expect(keptInPrimary(n), n).toBe(true);
    expect(keptInPrimary('lk_op_getResource')).toBe(false);
    expect(keptInPrimary('arkona_create_ship')).toBe(false);
  });

  it('is ADR 0121’s table, word for word, with its counts', () => {
    expect(ADR).toContain(primaryToolTable());
    expect(ADR).toContain('18 kept, 110 withdrawn');
  });
});

describe('the freeze', () => {
  it('refuses the dashboard’s LegendKeeper-era actions, never a read, and never the bridge’s own', () => {
    for (const [m, p] of [
      ['POST', '/audits/run'],
      ['POST', '/automation/run'],
      ['POST', '/tagging/batches'],
      ['POST', '/cleanup/proposals/1/accept'],
      ['POST', '/inconsistencies/fix'],
      ['POST', '/jobs/j_1/revert'],
      ['POST', '/proposals/p_1/approve'],
      ['POST', '/snapshots/restore'],
      ['POST', '/snapshots/full'],
      ['PUT', '/projects/arkona/chronology'],
      ['POST', '/staging/upload'],
    ] as const)
      expect(frozenAdminWrite(m, p), `${m} ${p}`).toBe(true);
    for (const [m, p] of [
      ['GET', '/audits'],
      ['GET', '/tagging/batches'],
      ['GET', '/snapshots'],
      ['POST', '/jobs/j_1/cancel'],
      ['POST', '/maintenance/snapshot-full/run'],
      ['POST', '/wiki/findings/fi_1/dismiss'],
      ['PUT', '/settings/config/WIKI_MODE'],
    ] as const)
      expect(frozenAdminWrite(m, p), `${m} ${p}`).toBe(false);
  });

  it('says since when', () => {
    expect(frozenNotice(Date.UTC(2026, 11, 20, 12))).toBe(
      'LegendKeeper is frozen since 20 December 2026: the wiki is primary.',
    );
    expect(frozenNotice(null)).toBe('LegendKeeper is frozen since the switch-over: the wiki is primary.');
    expect(LK_STOPS.join(' ')).toMatch(/change snapshots/);
  });
});

describe('the running bridge in primary', () => {
  let stack: AdminStack;
  beforeAll(async () => {
    stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  });
  afterAll(async () => {
    await stack.close();
  });

  it('takes no change snapshots (the snapshot service does not follow the engine’s writes)', async () => {
    await stack.runtime.snapshots.start();
    primaryObservers = observers(stack);
  });

  it('makes the job engine read-only: no write reaches LegendKeeper by any path', () => {
    expect(stack.runtime.engine.queries.controls().readOnly).toBe(true);
  });

  it('lists only the kept tools and the wiki’s', () => {
    const names = stack.runtime.tools.map((t) => t.name);
    expect(names.filter((n) => !keptInPrimary(n))).toEqual([]);
    for (const n of [
      'bridge_info',
      'list_projects',
      'calendar_date',
      'list_snapshots',
      'wiki_sweep',
      'wiki_story',
    ])
      expect(names, n).toContain(n);
  });

  it('skips the frozen maintenance jobs, by schedule or by hand, the full snapshot among them (OPS4)', async () => {
    expect(FROZEN_JOBS.has('snapshot-full')).toBe(true);
    const runsBefore = stack.db.prepare('SELECT COUNT(*) AS n FROM snapshot_runs').get() as { n: number };
    for (const id of FROZEN_JOBS) {
      const { done } = stack.runtime.maintenance.scheduler.runNow(id);
      const views = (await done) as unknown;
      expect(JSON.stringify(views), id).toContain(FROZEN_JOB_REASON);
    }
    // No full snapshot was started: no run was recorded.
    expect(stack.db.prepare('SELECT COUNT(*) AS n FROM snapshot_runs').get()).toEqual(runsBefore);
    const sampler = stack.runtime.maintenance.scheduler.runNow('budget-sampler');
    expect(JSON.stringify(await sampler.done)).not.toContain(FROZEN_JOB_REASON);
  });

  it('W5a.3: the Maintenance page shows the LegendKeeper sweeps stopped, and the session says which and why', async () => {
    const jobs = (
      (await stack.get('/api/admin/maintenance')).json as {
        jobs: { id: string; stopped?: string; nextRunAt: unknown }[];
      }
    ).jobs;
    for (const id of [
      'tree-sweep',
      'tree-check',
      'asset-refresh',
      'asset-check',
      'templates-refresh',
      'audit-run',
    ])
      expect(
        jobs.find((j) => j.id === id),
        id,
      ).toMatchObject({ stopped: FROZEN_JOB_STOPPED, nextRunAt: null });
    for (const id of ['database-prune', 'snapshot-verify', 'budget-sampler'])
      expect(jobs.find((j) => j.id === id)?.stopped, id).toBeUndefined();
    const s = (await stack.get('/api/admin/session')).json as {
      lkHistory: { stoppedJobs: { jobs: string[]; note: string } } | null;
    };
    expect(s.lkHistory?.stoppedJobs).toEqual({
      jobs: LK_SWEEP_JOBS.map((j) => j.name),
      note: LK_JOBS_STOPPED_NOTE,
    });
  });

  it('refuses the LegendKeeper-era actions with the notice, and still reads their pages', async () => {
    const r = await stack.post('/api/admin/audits/run', { confirm: true });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: { code: 'LK_FROZEN' } });
    expect((r.json as { error: { message: string } }).error.message).toMatch(
      /^LegendKeeper is frozen since .*: the wiki is primary\.$/,
    );
    expect((await stack.get('/api/admin/audits')).status).not.toBe(409);
  });

  it('tells the dashboard the mode (W4f: the Wiki page is gone; the date is on the Overview’s Wiki card)', async () => {
    const s = await stack.get('/api/admin/session');
    expect(s.json).toMatchObject({ wikiMode: 'primary' });
    // No wiki is open in this stack, so the Overview has no Wiki card (test/admin/w4f-overview.test.ts has it).
    expect(((await stack.get('/api/admin/overview')).json as { wiki: unknown }).wiki).toBeNull();
    expect((await stack.get('/api/admin/wiki/status')).status).toBe(404);
  });
});

describe('the running bridge in shadow', () => {
  let stack: AdminStack;
  beforeAll(async () => {
    stack = await startAdminStack({ env: { WIKI_ENABLED: 'true' } });
  });
  afterAll(async () => {
    await stack.close();
  });

  it('takes change snapshots: one more write observer than in primary', async () => {
    await stack.runtime.snapshots.start();
    expect(primaryObservers).toBeGreaterThanOrEqual(0);
    expect(observers(stack)).toBe(primaryObservers + 1);
  });

  it('lists the LegendKeeper tools, runs the jobs and refuses no action for the freeze', async () => {
    const names = stack.runtime.tools.map((t) => t.name);
    expect(names).toContain('write_page');
    expect(names).toContain('arkona_chapter_save');
    const { done } = stack.runtime.maintenance.scheduler.runNow('audit-run');
    expect(JSON.stringify(await done)).not.toContain(FROZEN_JOB_REASON);
    const r = await stack.post('/api/admin/audits/run', { confirm: true });
    expect(r.status).not.toBe(409);
    expect((await stack.get('/api/admin/session')).json).toMatchObject({
      wikiMode: 'shadow',
      primarySince: null,
    });
  });
});
