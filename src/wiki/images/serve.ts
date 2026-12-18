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
 *
 * W5a.2 (ADR 0134): `GET /wiki-images/thumbs/<size>/<aa>/<bb>/<sha256>.webp`, a thumbnail of an image (thumbs.ts), on
 * the same terms: the owner only, the same refusals, the same cache header, in both modes. The bridge makes the
 * thumbnail first if it is not on disk yet (so in `caddy` mode Caddy always finds the file it is granted); the existing
 * Caddy lines cover it unchanged, as its path is below `/wiki-images/`. Its ETag is the image's fingerprint and the size.
 *
 * W5c.1 (ADR 0142): `GET /wiki-images/tiles/<aa>/<bb>/<sha256>/<z>/<y>/<x>.webp`, a tile of a map's base image
 * (src/wiki/maps/tiles.ts), on the same terms. Tiles are cut in the background, never on a request: a tile not cut yet
 * is a 404, and the map page waits for its tiles (it shows their progress). The existing Caddy lines cover it unchanged.
 *
 * R2.1 (ADR 0152): the image itself (the first route) is the full-size file the owner uploaded, as WebP at its own
 * resolution; it is sent `image/webp` with `Content-Disposition: inline`, so “Open image in new tab” shows it in the
 * browser rather than downloading it (Caddy's file_server, in `caddy` mode, sends the type from the extension and no
 * disposition, which browsers also show inline).
 */
import { createReadStream, statSync } from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { OwnerAuth } from '../../auth/owner.js';
import { relativePathOf } from './store.js';
import { isThumbSize, ThumbnailBusyError, type Thumbnails } from './thumbs.js';
import { tilePath } from '../maps/tiles.js';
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
  /** W5a.2: the thumbnail maker, or null when the wiki is not open. */
  readonly thumbs?: () => Thumbnails | null;
}

const SHA = /^[0-9a-f]{64}$/;

const refuse = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply
    .code(status)
    .header('cache-control', 'no-store')
    .type('application/json; charset=utf-8')
    .send({ error: { code, message } });

export function registerWikiImages(app: FastifyInstance, o: WikiImageServing): void {
  /** The checks every image request passes first: another site, then the owner's session. */
  const admitted = (req: FastifyRequest, reply: FastifyReply): boolean => {
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer');
    const site = req.headers['sec-fetch-site'];
    if (site === 'cross-site' || site === 'same-site') {
      void refuse(reply, 403, 'CROSS_SITE', 'Wiki images are shown only on the bridge’s own pages.');
      return false;
    }
    const token = req.cookies[o.owner.sessionCookie];
    if (!token || !o.owner.peekSession(token)) {
      void refuse(reply, 401, 'UNAUTHENTICATED', 'Sign in as the owner to see the wiki’s images.');
      return false;
    }
    return true;
  };
  const shaOf = (a: string, b: string, file: string): string | null => {
    const sha = file.endsWith('.webp') ? file.slice(0, -'.webp'.length) : '';
    return SHA.test(sha) && a === sha.slice(0, 2) && b === sha.slice(2, 4) ? sha : null;
  };
  /** Sends a file that has been granted: Caddy's grant, a 304, or the bytes. */
  const send = (req: FastifyRequest, reply: FastifyReply, path: string, tag: string) => {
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
    const etag = `"${tag}"`;
    reply.header('etag', etag);
    const inm = req.headers['if-none-match'];
    if (typeof inm === 'string' && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === etag))
      return reply.code(304).send();
    // R2.1 (ADR 0152, part 1): shown in the browser at its stored resolution, never offered as a download.
    return reply
      .code(200)
      .type('image/webp')
      .header('content-disposition', 'inline')
      .header('content-length', String(size))
      .send(createReadStream(path));
  };

  app.get<{ Params: { a: string; b: string; file: string } }>(
    `${WIKI_IMAGE_PREFIX}/:a/:b/:file`,
    async (req, reply) => {
      if (!admitted(req, reply)) return reply;
      const { a, b, file } = req.params;
      const sha = shaOf(a, b, file);
      const dir = o.imageDir();
      if (!sha || !dir) return refuse(reply, 404, 'NOT_FOUND', 'No such image.');
      return send(req, reply, join(dir, relativePathOf(sha)), sha);
    },
  );

  app.get<{ Params: { size: string; a: string; b: string; file: string } }>(
    `${WIKI_IMAGE_PREFIX}/thumbs/:size/:a/:b/:file`,
    async (req, reply) => {
      if (!admitted(req, reply)) return reply;
      const { size, a, b, file } = req.params;
      const sha = shaOf(a, b, file);
      const n = /^\d{1,5}$/.test(size) ? Number(size) : NaN;
      const thumbs = o.thumbs?.() ?? null;
      if (!sha || !isThumbSize(n) || !thumbs) return refuse(reply, 404, 'NOT_FOUND', 'No such image.');
      try {
        if (!(await thumbs.ensure(sha, n))) return refuse(reply, 404, 'NOT_FOUND', 'No such image.');
      } catch (e) {
        if (e instanceof ThumbnailBusyError) {
          reply.header('retry-after', '2');
          return refuse(reply, 503, 'BUSY', e.message);
        }
        req.log.warn(
          { err: e instanceof Error ? e.message : String(e), sha },
          'a thumbnail could not be made',
        );
        return refuse(reply, 500, 'THUMBNAIL_FAILED', 'The thumbnail could not be made from the image.');
      }
      return send(req, reply, thumbs.pathOf(sha, n), `${sha}-${n}`);
    },
  );

  app.get<{ Params: { a: string; b: string; sha: string; z: string; y: string; x: string } }>(
    `${WIKI_IMAGE_PREFIX}/tiles/:a/:b/:sha/:z/:y/:x`,
    async (req, reply) => {
      if (!admitted(req, reply)) return reply;
      const { a, b, sha, z, y, x } = req.params;
      const rel = tilePath(a, b, sha, z, y, x);
      const dir = o.imageDir();
      if (!rel || !dir) return refuse(reply, 404, 'NOT_FOUND', 'No such tile.');
      return send(req, reply, join(dir, rel), `${sha}-${z}-${y}-${x}`);
    },
  );
}
