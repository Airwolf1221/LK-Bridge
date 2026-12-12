/**
 * W2b (ADR 0108): the wiki's images over HTTP, to the signed-in owner only. Never open to the world.
 *
 * `GET /wiki-images/<aa>/<bb>/<sha256>.webp`, where the name is the SHA-256 of the stored bytes (so a file never
 * changes: it is cached for a year, privately, and marked immutable). The bridge decides who may see an image; who sends
 * the bytes depends on `WIKI_IMAGE_SERVING`:
 *
 * - `bridge` (the default, needing no change to Caddy or to file permissions): the bridge streams the file from disk,
 *   with `Cache-Control: private, max-age=31536000, immutable`, an ETag of the fingerprint, and 304 for a copy the
 *   browser already holds.
 * - `caddy` (the design's "served straight from disk by the web server, not through Node"): the bridge answers an
 *   empty 200 with `X-Wiki-Image: granted` and the cache header, and Caddy's `handle_response` then serves the file
 *   from disk itself (deploy/Caddyfile.wiki-images, docs/runbook-deploy.md › "Wiki images"). The bridge still refuses a
 *   request without an owner session, so Caddy never serves an image the bridge has not granted.
 *
 * A request without a live owner session is refused (401), as is one from another site (403, by Sec-Fetch-Site: no
 * hotlinking). Looking at an image is not a use of the session (it does not extend it), like the dashboard's own
 * background requests. Only the exact fingerprint path is answered: anything else is a 404, before the disk is touched.
 */
import { createReadStream, statSync } from 'node:fs';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { OwnerAuth } from '../../auth/owner.js';
import { relativePathOf } from './store.js';
import { join } from 'node:path';

export const WIKI_IMAGE_PREFIX = '/wiki-images';
/** The response header that tells Caddy to serve the file (WIKI_IMAGE_SERVING=caddy). */
export const WIKI_IMAGE_GRANT_HEADER = 'x-wiki-image';
export const WIKI_IMAGE_CACHE = 'private, max-age=31536000, immutable';

export interface WikiImageServing {
  readonly owner: Pick<OwnerAuth, 'peekSession' | 'sessionCookie'>;
  /** The image directory, or null when the wiki is not open (every request then 404s). */
  readonly imageDir: () => string | null;
  readonly mode: () => 'bridge' | 'caddy';
}

const SHA = /^[0-9a-f]{64}$/;

const refuse = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply
    .code(status)
    .header('cache-control', 'no-store')
    .type('application/json; charset=utf-8')
    .send({ error: { code, message } });

export function registerWikiImages(app: FastifyInstance, o: WikiImageServing): void {
  app.get<{ Params: { a: string; b: string; file: string } }>(
    `${WIKI_IMAGE_PREFIX}/:a/:b/:file`,
    async (req, reply) => {
      reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer');
      const site = req.headers['sec-fetch-site'];
      if (site === 'cross-site' || site === 'same-site')
        return refuse(reply, 403, 'CROSS_SITE', 'Wiki images are shown only on the bridge’s own pages.');
      const token = req.cookies[o.owner.sessionCookie];
      if (!token || !o.owner.peekSession(token))
        return refuse(reply, 401, 'UNAUTHENTICATED', 'Sign in as the owner to see the wiki’s images.');
      const { a, b, file } = req.params;
      const sha = file.endsWith('.webp') ? file.slice(0, -'.webp'.length) : '';
      const dir = o.imageDir();
      if (!SHA.test(sha) || a !== sha.slice(0, 2) || b !== sha.slice(2, 4) || !dir)
        return refuse(reply, 404, 'NOT_FOUND', 'No such image.');
      const path = join(dir, relativePathOf(sha));
      let size: number;
      try {
        const st = statSync(path);
        if (!st.isFile()) throw new Error('not a file');
        size = st.size;
      } catch {
        return refuse(reply, 404, 'NOT_FOUND', 'No such image.');
      }
      reply.header('cache-control', WIKI_IMAGE_CACHE);
      if (o.mode() === 'caddy') return reply.code(200).header(WIKI_IMAGE_GRANT_HEADER, 'granted').send();
      const etag = `"${sha}"`;
      reply.header('etag', etag);
      const inm = req.headers['if-none-match'];
      if (typeof inm === 'string' && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === etag))
        return reply.code(304).send();
      return reply
        .code(200)
        .type('image/webp')
        .header('content-length', String(size))
        .send(createReadStream(path));
    },
  );
}
