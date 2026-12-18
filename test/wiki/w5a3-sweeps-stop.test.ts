/**
 * W5a.3 (ADR 0139): the last LegendKeeper sweeps stopped in primary. W7a.2 (ADR 0145) then removed every job that read
 * or wrote LegendKeeper on a schedule, and the "stopped" view with them: the scheduler has none of them, in either mode,
 * and bridge_info no longer lists stopped jobs. Their ids stay for the switch-over check, which reads their past runs.
 *
 * The scheduler runs on the policy rig's fake clock and mock LegendKeeper; nothing live is touched.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { wikiAndLegendKeeper } from '../../src/mcp/tools/bridge.js';
import { FROZEN_JOBS, LK_STOPS, STOPPED_AFTER_SWITCH_OVER } from '../../src/wiki/freeze.js';
import { maintenanceRig, type MaintenanceRig } from '../maintenance/helpers.js';

let m: MaintenanceRig | undefined;
afterEach(async () => {
  await m?.close();
  m = undefined;
});

const SWEEPS = ['tree-sweep', 'tree-check', 'asset-refresh', 'asset-check', 'templates-refresh'];

describe('the LegendKeeper jobs (W7a.2)', () => {
  it('are gone from the scheduler; the bridge’s own jobs remain', async () => {
    m = await maintenanceRig();
    const ids = m.maintenance.scheduler.list().map((j) => j.id);
    for (const id of FROZEN_JOBS) expect(ids, id).not.toContain(id);
    for (const id of ['connection-removal', 'database-prune', 'sqlite-optimise'])
      expect(ids, id).toContain(id);
  });

  it('no built-in job reads LegendKeeper', () => {
    const src = readFileSync('src/maintenance/jobs.ts', 'utf8');
    expect(src).not.toMatch(/usesLk: true/);
  });

  it('keep their ids for the switch-over check, which reads their past runs', () => {
    for (const id of [...SWEEPS, 'automation-run', 'audit-run', 'snapshot-full'])
      expect(FROZEN_JOBS.has(id), id).toBe(true);
    for (const id of [...SWEEPS, 'snapshot-full']) expect(STOPPED_AFTER_SWITCH_OVER.has(id), id).toBe(true);
    expect(STOPPED_AFTER_SWITCH_OVER.has('audit-run')).toBe(false);
    expect(LK_STOPS.join(' ')).toMatch(/tree sweeps and checks, and the template list refresh/);
  });
});

describe('bridge_info in primary', () => {
  it('keeps LegendKeeper’s frozen state and lists no stopped jobs', () => {
    const r = wikiAndLegendKeeper(
      { wikiState: () => ({ enabled: true, mode: 'primary', primarySince: null }) as never },
      'write',
    ) as { legendKeeper: Record<string, unknown> };
    expect(r.legendKeeper).toMatchObject({ state: 'frozen', canWrite: false });
    expect(r.legendKeeper.stoppedJobs).toBeUndefined();
  });
});
