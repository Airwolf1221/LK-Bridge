/**
 * R4 A1-16 (ADR 0061 amendment 1): the watchdog's list of running work has no gaps.
 *
 * - A request is running until the bridge has answered it, whether its client waited or not: during the Snapshots
 *   freeze (amendment 2) nine `GET /snapshots` were still running long after their clients had gone, and the old
 *   `onRequestAbort` hook took each off the list at the abort. A POST whose client went away was never taken off at all
 *   (no response, so no `onResponse`; its body read, so no `onRequestAbort`). The live stream (a hijacked reply) ends with
 *   its connection.
 * - Work the runtime's BackgroundRunner runs ("Run audit now", the governance check after a publication, a job's
 *   follow-up) registers as a task, named by its label, while it runs.
 *
 * Registration only: nothing here measures time (the timing tests are scale.test.ts).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BackgroundRunner } from '../../src/background.js';
import { processActivities } from '../../src/observability/watchdog.js';
import { startAdminStack, until, type AdminStack } from '../admin/helpers.js';

const running = () => processActivities.running().map((a) => `${a.kind} ${a.name}`);

describe('the runtime’s background work registers as a task while it runs', () => {
  it('a triggered run, by its label, until it ends (a failure too)', async () => {
    const b = new BackgroundRunner({ debounceMs: 1 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    b.trigger('governance:p1', 'the governance check after a publication', () => gate);
    await until(() => running().includes('task the governance check after a publication'));
    release();
    await b.settled();
    expect(running()).not.toContain('task the governance check after a publication');
    b.trigger('k', 'a check that fails', () => Promise.reject(new Error('no')));
    await b.settled();
    expect(running()).not.toContain('task a check that fails');
  });

  it('tracked work (Run audit now, a job’s follow-up), until it settles', async () => {
    const b = new BackgroundRunner();
    let release!: () => void;
    const work = new Promise<void>((r) => (release = r));
    const tracked = b.track('the audit run (Run audit now)', work);
    expect(running()).toContain('task the audit run (Run audit now)');
    release();
    await tracked;
    expect(running()).not.toContain('task the audit run (Run audit now)');
  });

  it('a run its stop aborts, until it has ended', async () => {
    const b = new BackgroundRunner({ debounceMs: 1 });
    b.trigger('k', 'a long check', (signal) => {
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => setTimeout(() => reject(signal.reason as Error), 20)),
      );
    });
    await until(() => running().includes('task a long check'));
    const stopping = b.stop(1000);
    expect(running()).toContain('task a long check'); // still winding down
    expect(await stopping).toBe(true);
    expect(running()).not.toContain('task a long check');
  });
});

describe('a request is running until the bridge has answered it', () => {
  let stack: AdminStack;
  beforeAll(async () => {
    stack = await startAdminStack();
    await stack.runtime.ready;
  });
  afterAll(() => stack.close());

  /** Sends `method path` with the owner's session, holds its LegendKeeper read (`read`), and aborts it once held. */
  async function abortWhileHeld(method: 'GET' | 'POST', path: string, read: RegExp) {
    const held = stack.gate((m, url) => m === 'GET' && read.test(url));
    let closed = false;
    const onRequest = (req: IncomingMessage, res: ServerResponse) => {
      if (req.url === path) res.once('close', () => (closed = true));
    };
    stack.bridge.app.server.on('request', onRequest);
    const client = new AbortController();
    const sent = fetch(stack.base + path, {
      method,
      headers: {
        cookie: stack.cookie,
        origin: 'https://lk.example.test',
        ...(method === 'POST' ? { 'content-type': 'application/json', 'x-csrf-token': stack.csrf } : {}),
      },
      ...(method === 'POST' ? { body: '{}' } : {}),
      signal: client.signal,
    }).catch(() => undefined);
    await until(() => held.waiting() === 1);
    client.abort();
    await sent;
    await until(() => closed); // the server has seen the client go
    stack.bridge.app.server.off('request', onRequest);
    return held;
  }

  it('a GET whose client has gone stays on the list while its handler runs, and leaves it when answered', async () => {
    // The Overview's health check reads the project live.
    const held = await abortWhileHeld('GET', '/api/admin/overview?refresh=true', /\/projects\/proj_mock\/$/);
    expect(running()).toContain('request GET /api/admin/overview');
    held.releaseAll();
    await until(() => !running().includes('request GET /api/admin/overview'));
  });

  it('a POST whose client has gone leaves the list once its handler has answered (it never did)', async () => {
    const name = stack.runtime.projects.list()[0]!.name;
    const path = `/api/admin/projects/${name}/verify`;
    // Checking the project's key again lists the key's projects.
    const held = await abortWhileHeld('POST', path, /\/api\/v3\/projects\/$/);
    expect(running()).toContain(`request POST ${path}`);
    held.releaseAll();
    await until(() => !running().includes(`request POST ${path}`));
  });

  it('the live stream is on the list while it is open, and leaves it with its connection', async () => {
    const client = new AbortController();
    const res = await fetch(stack.base + '/api/admin/stream', {
      headers: { cookie: stack.cookie },
      signal: client.signal,
    });
    expect(res.status).toBe(200);
    expect(running()).toContain('request GET /api/admin/stream');
    client.abort();
    await until(() => !running().includes('request GET /api/admin/stream'));
  });
});
