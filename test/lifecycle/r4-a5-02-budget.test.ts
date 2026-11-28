/* eslint-disable @typescript-eslint/no-unsafe-assignment -- an asymmetric matcher (expect.any) in an object literal */
/**
 * R4 A5-02: a set change lists its set live (level by level). When the rate budget answers the listing instead
 * (`BUDGET_EXHAUSTED`, with its retry time), the agent was told that the set "could not be listed" (SET_UNREADABLE):
 * a wrong reason, with no time to retry at. Now the budget's answer is the call's answer, as it is.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MockRequest, MockResponse } from '../contract/mock-lk.js';
import { PROJECT } from '../tools/helpers.js';
import { seedSet } from './sets.js';
import { lifecycleWorld, type LifecycleWorld } from './world.js';

let w: LifecycleWorld;
let client: Client;
beforeAll(async () => {
  w = await lifecycleWorld();
  client = await w.stack.connect();
});
afterAll(async () => w.close());

describe('R4 A5-02: a set whose listing meets the rate budget', () => {
  it('is answered BUDGET_EXHAUSTED with its retry time, not SET_UNREADABLE', async () => {
    const s = await seedSet(w, 'authoritative');
    const retry = w.stack.runtime.projects.client(PROJECT)!.governor.settings.retry as {
      maxShortWaitMs: number;
    };
    const short = retry.maxShortWaitMs;
    retry.maxShortWaitMs = 200;
    // The listing of the set's root answered by LegendKeeper's 429, its Retry-After longer than an agent's read waits.
    let hit = false;
    const every = /./;
    const routes = [...w.overrides.entries()];
    w.overrides.clear();
    w.overrides.set(every, (req: MockRequest): MockResponse | undefined => {
      if (hit || req.method !== 'GET' || req.query.parentId !== s.root) return undefined;
      hit = true;
      return {
        status: 429,
        body: { code: 'RATE_LIMITED', message: 'Too many requests', requestId: 'r-a502' },
        headers: { 'retry-after': '1' },
      };
    });
    for (const [re, fn] of routes) w.overrides.set(re, fn);
    try {
      const r = await w.stack.call(client, 'archive_page', {
        project: 'test',
        page: s.root,
        subtree: true,
        dryRun: true,
      });
      expect(hit).toBe(true);
      expect(r.isError, r.text).toBe(true);
      expect(r.body.error, r.text).toMatchObject({ code: 'BUDGET_EXHAUSTED', retryAt: expect.any(String) });
    } finally {
      w.overrides.delete(every);
      retry.maxShortWaitMs = short;
    }
  });
});
