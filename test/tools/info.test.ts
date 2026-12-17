import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, PROJECT, type Stack } from './helpers.js';

/**
 * `bridge_info` asks LegendKeeper nothing. Before W7a.2 (ADR 0145) it read the project and its members live
 * (getProject, listMembers) to report the key's role; LegendKeeper is frozen and the role went from the answer, so the
 * chunk 6 and F-21 regressions here (the lookup's paths, its errors recorded against the system principal) went with it.
 */
let stack: Stack;

beforeAll(async () => {
  stack = await startStack({});
});
afterAll(() => stack.close());

describe('bridge_info', () => {
  it('names the caller’s project and sends LegendKeeper no request, even with a read-scope connection', async () => {
    const caller = stack.newToken('info-caller', 'read');
    const c = await stack.connect(caller.token);
    const before = stack.mock.calls.length;
    const info = await stack.call(c, 'bridge_info');
    expect(info.isError).toBe(false);
    expect(info.body.project).toBe('test');
    expect(info.body.projectInfo).toMatchObject({ id: PROJECT, name: 'test' });
    expect(info.body.principalId).toBe(caller.patId);
    expect(info.body).not.toHaveProperty('key');
    expect(stack.mock.calls.slice(before)).toEqual([]);
    await c.close();
  });
});
