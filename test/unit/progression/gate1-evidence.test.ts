import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { it } from 'vitest';

// Exercise the owner's entry point in CI. Its targeted child suite excludes
// this file and --check compares both generated documents without modifying them.
it('reproduces the Gate 1 evidence pack and the complete rule parity export', async () => {
  await promisify(execFile)('npm', ['run', 'progression:evidence', '--', '--check']);
}, 240_000);
