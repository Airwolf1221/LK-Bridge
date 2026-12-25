import type { FastifyInstance } from 'fastify';

/**
 * Issue #414: once the server has begun to close, every connection is closed as soon as its response has finished.
 *
 * Fastify's close ends the connections that are idle at that moment, and Node's `server.close()` then waits for the
 * rest. A response whose headers went out before the close began, but whose body was still being sent, leaves a
 * keep-alive connection that becomes idle only afterwards, and nothing closes it until the keep-alive timeout (72 s in
 * Fastify) ends it. `app.close()` waited that long: `test/wiki/serve.test.ts`'s teardown, after a test that does not
 * read an image's body, timed out at 60 s under CI's load, and a restart waited for its two-second cut
 * (`stopBridgeForRestart`). Each response that finishes while the server is closing closes the idle connections again.
 */
export function closeIdleAsResponsesFinish(app: FastifyInstance): void {
  let closing = false;
  app.addHook('preClose', (done) => {
    closing = true;
    done();
  });
  app.server.on('request', (_req, res) => {
    res.once('finish', () => {
      // After Node's own handling of the finished response, which marks the connection idle.
      if (closing) setImmediate(() => app.server.closeIdleConnections());
    });
  });
}
