/**
 * v3 F15.3 (investigation), opt-in, WRITES then cleans up: does the version a block write answers equal the document's
 * version afterwards, and is a chained If-Match accepted, for updateBlock, insertBlock, deleteBlock and moveBlock, with
 * and without a mention (test/sandbox/block-versions-f15-3.ts says what each row does). Written for the owner; never
 * run by an agent or in CI. On the server:
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- block-versions-f15-3
 *
 * It prints a table; send back everything between the two rules of the report. NOTED rows are facts about LegendKeeper,
 * never failures; only a set-up or clean-up failure fails the run.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { formatBlockVersionsReport, runBlockVersionsCheck } from './block-versions-f15-3.js';
import { createSoakRuntime, type SoakRuntime } from './soak.js';
import { cleanupAfterAll, sandboxRun } from './steps.js';
import { resolveSandboxTarget } from './target.js';

const projectName = process.env.LKB_SANDBOX_PROJECT;

describe.skipIf(!projectName)(
  'LegendKeeper sandbox: block-write versions and chained If-Match (F15.3)',
  () => {
    const steps = sandboxRun({ name: 'block-versions-f15-3', cleanupTimeoutMs: 20 * 60_000 });
    let runtime: SoakRuntime | undefined;
    afterAll(async () => {
      try {
        await cleanupAfterAll(steps);
      } finally {
        await runtime?.close();
      }
    }, steps.hookTimeoutMs);

    it('measures the answered version and the chained write for each kind of block write, and cleans up', async () => {
      // Refuses (throws) before any request unless the project is a registered sandbox with a key.
      const target = resolveSandboxTarget(projectName);
      const sb = await steps.step('runtime', 'the sandbox runtime started', () =>
        createSoakRuntime({
          apiKey: target.apiKey,
          project: target.name,
          ...(process.env.LK_BASE_URL ? { baseUrl: process.env.LK_BASE_URL } : {}),
        }),
      );
      runtime = sb;
      const items = await runBlockVersionsCheck(sb, { apiKey: target.apiKey, run: steps });
      process.stdout.write(formatBlockVersionsReport(items));
      process.stdout.write(
        `requests: ${sb.counters.reads} reads, ${sb.counters.writes} writes (counted at the transport)\n`,
      );
      expect(items.filter((i) => i.verdict === 'fail').map((i) => `${i.id}: ${i.detail}`)).toEqual([]);
    }, 1_800_000);
  },
);
