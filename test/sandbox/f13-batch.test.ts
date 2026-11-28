/**
 * v3 F13 (ADR 0083), opt-in, WRITES then cleans up: a throwaway continent, a batch of three owners, a refused
 * create_many_resources and its suggested batch, a throwaway character renamed with exclude on one restatement, read
 * back live (test/sandbox/f13-batch.ts says what each step does and prints). Written for the owner; never run by an
 * agent or in CI. On the server:
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- f13-batch
 *
 * Clean-up: the throwaway index deleted with everything under it, and the character's set, in the run's own `finally`
 * and again in this file's `afterAll` (its own timeout); "already deleted" counts as cleaned.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { rawLk } from './f4b-probe.js';
import { formatF13Report, runF13Check } from './f13-batch.js';
import { createSoakRuntime, type SoakRuntime } from './soak.js';
import { cleanupAfterAll, sandboxRun } from './steps.js';
import { resolveSandboxTarget } from './target.js';

const projectName = process.env.LKB_SANDBOX_PROJECT;

describe.skipIf(!projectName)(
  'LegendKeeper sandbox: batches, creation steering, territories and item selection (F13)',
  () => {
    const steps = sandboxRun({ name: 'f13-batch' });
    let sb: SoakRuntime | undefined;
    afterAll(async () => {
      try {
        await cleanupAfterAll(steps);
      } finally {
        await sb?.close();
      }
    }, steps.hookTimeoutMs);

    it('the territory, the batch, the refusal and the rename with exclude, read back live', async () => {
      const target = resolveSandboxTarget(projectName);
      const started = await steps.step('runtime', 'the sandbox runtime started', () =>
        createSoakRuntime({
          apiKey: target.apiKey,
          project: target.name,
          ...(process.env.LK_BASE_URL ? { baseUrl: process.env.LK_BASE_URL } : {}),
        }),
      );
      sb = started;
      const raw = rawLk({
        lk: started.lk,
        projectId: started.projectId,
        apiKey: target.apiKey,
        ...(process.env.LK_BASE_URL ? { baseUrl: process.env.LK_BASE_URL } : {}),
      });
      const items = await runF13Check(started, raw, target.name, {
        bridgeDbPath: process.env.DB_PATH ?? './data/bridge.db',
        run: steps,
      });
      process.stdout.write(formatF13Report(items));
      expect(items.filter((i) => i.verdict === 'fail').map((i) => `${i.id}: ${i.detail}`)).toEqual([]);
    }, 1_800_000);
  },
);
