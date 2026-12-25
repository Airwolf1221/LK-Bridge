/**
 * Issue #414: `app.close()` must not wait for a keep-alive connection whose response was still being sent when the
 * close began (test/wiki/serve.test.ts's teardown timed out at 60 s in CI).
 */
import { PassThrough } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { closeIdleAsResponsesFinish } from '../../src/http/close-idle.js';

let app: FastifyInstance | undefined;
afterEach(async () => {
  app?.server.closeAllConnections();
  await app?.close();
  app = undefined;
});

/** A server whose one route sends its headers and first chunk at once, and the rest when `finish()` is called. */
async function slowBody(withFix: boolean) {
  const body = new PassThrough();
  app = Fastify({ return503OnClosing: true });
  if (withFix) closeIdleAsResponsesFinish(app);
  app.get('/slow', (_req, reply) => {
    body.write('first part, ');
    return reply.type('text/plain').send(body);
  });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  return { app, base, finish: () => body.end('the rest') };
}

describe('#414 closing the server while a response is still being sent', () => {
  it('closes the keep-alive connection once that response has finished, without waiting for its timeout', async () => {
    const s = await slowBody(true);
    const r = await fetch(`${s.base}/slow`);
    expect(r.status).toBe(200);
    expect(r.headers.get('connection')).toBe('keep-alive');
    const started = Date.now();
    let closed = false;
    const closing = s.app.close().then(() => (closed = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(closed).toBe(false); // the response is still going
    s.finish();
    expect(await r.text()).toBe('first part, the rest');
    await closing;
    expect(Date.now() - started).toBeLessThan(2_000); // Fastify's keep-alive timeout is 72 s
    app = undefined;
  });

  it('without it, the close is still waiting long after the response finished (the hang it fixes)', async () => {
    const s = await slowBody(false);
    const r = await fetch(`${s.base}/slow`);
    let closed = false;
    void s.app.close().then(() => (closed = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    s.finish();
    await r.text();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(closed).toBe(false);
  });
});
