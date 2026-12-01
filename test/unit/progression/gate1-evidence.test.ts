import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('streams every event of a scenario when its trace is piped', async () => {
  const { stdout } = await promisify(execFile)(
    'npm',
    ['run', '--silent', 'progression:evidence', '--', '--scenario', 'S1'],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const steps = stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { record: { eventId: string } });
  expect(steps.map((step) => step.record.eventId)).toEqual(
    Array.from({ length: 9 }, (_, i) => 'S1-' + (i + 1)),
  );
});

// Exercise the owner's entry point in CI. Its targeted child suite excludes
// this file and --check compares both generated documents without modifying them.
it('reproduces the Gate 1 evidence pack and the complete rule parity export', async () => {
  await promisify(execFile)('npm', ['run', 'progression:evidence', '--', '--check']);
}, 240_000);
