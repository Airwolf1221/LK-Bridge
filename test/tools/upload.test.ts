/**
 * The guarded download and the MCP body limit, as `wiki_image import` meets them (FB-072, ADR 0149; W7a.2, ADR 0145).
 * Before W7a.2 these were lk_upload_image's tests; the LegendKeeper upload (its signed PUT, the governor's retries and
 * the job's resume) went with it, and what is left is what every image from outside still passes through:
 *
 * - SSRF refusals (v1, F-19): private, loopback, link-local, credentialled and non-https addresses are refused before
 *   anything is fetched, with the production guard.
 * - Outbound ports (v1.0.1): 443 only unless OUTBOUND_EXTRA_PORTS_ALLOWLIST lists host:port, checked before any DNS
 *   lookup, and on every redirect hop.
 * - The /mcp body limit (chunk 8, F-05) fits UPLOAD_MAX_BYTES as base64, so the largest image arrives at the tool.
 *
 * Fixtures and loopback servers only.
 */
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_TOOLS_SETTINGS } from '../../src/config/tools.js';
import type { GuardOptions } from '../../src/mcp/tools/upload-http.js';
import { codeOf, fixture, wikiUploadWorld, type WikiUploadWorld } from '../images/wiki-world.js';

let w: WikiUploadWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const fromUrl = (url: string) => ({ import: { images: [{ url, name: 'x' }] } });
const message = (r: { body: Record<string, unknown> }) =>
  String((r.body.error as { message?: string }).message);

describe('SSRF refusals', () => {
  it('refuses private, loopback, link-local, credentialled and non-https image URLs; nothing is imported', async () => {
    // The production guard (no allowAddress), with DNS answering a private address for any name.
    w = await wikiUploadWorld({
      guard: () => ({ resolve: () => Promise.resolve([{ address: '10.0.0.5', family: 4 as const }]) }),
    });
    const before = w.images();
    for (const url of [
      'http://storage.test/a.png', // not https
      'https://127.0.0.1/a.png',
      'https://[::1]/a.png',
      'https://169.254.169.254/latest/meta-data',
      'https://10.1.2.3/a.png',
      'https://192.168.0.10/a.png',
      'https://user:pw@assets.test/a.png',
      'https://internal.test/a.png', // resolves to a private address
      'file:///etc/passwd',
    ]) {
      const r = await w.call(fromUrl(url));
      expect(r.isError, url).toBe(true);
      expect(codeOf(r), url).toBe('UPLOAD_URL_REFUSED');
    }
    expect(w.images()).toBe(before);
  });
});

describe('outbound ports: 443 only unless OUTBOUND_EXTRA_PORTS_ALLOWLIST lists host:port (F-19)', () => {
  it('refuses an image URL on another port before any DNS lookup or connection; allows a listed one', async () => {
    let lookups = 0;
    w = await wikiUploadWorld({
      guard: (g): GuardOptions => ({
        ...g,
        allowedPorts: new Set(),
        resolve: (h) => {
          lookups++;
          return g.resolve!(h);
        },
      }),
    });
    w.web.set('ok.png', { type: 'image/png', body: fixture('alpha.png') });
    const r = await w.call(fromUrl(`https://assets.test:${w.port}/img/ok.png`));
    expect(codeOf(r)).toBe('UPLOAD_URL_REFUSED');
    expect(message(r)).toMatch(/Only port 443/);
    expect(lookups).toBe(0);
    await w.close();

    w = await wikiUploadWorld(); // assets.test:<port> is listed
    w.web.set('ok.png', { type: 'image/png', body: fixture('alpha.png') });
    const ok = await w.call(fromUrl(`https://assets.test:${w.port}/img/ok.png`));
    expect(ok.isError, ok.text).toBe(false);
  });

  it('checks every redirect hop: a hop to an unlisted port is refused, a hop to a listed one is followed', async () => {
    // The world lists the test server's own host:port pairs; assets.test:22 and storage.test:8443 are not.
    w = await wikiUploadWorld();
    const world = w;
    for (const [i, to] of ['https://assets.test:22/f/ok', 'https://storage.test:8443/f/ok'].entries()) {
      world.files.set(`hop${i}`, { status: 302, location: to });
      world.fileStats.requests.length = 0;
      const r = await world.call(fromUrl(world.fileUrl(`hop${i}`)));
      expect(codeOf(r), to).toBe('UPLOAD_URL_REFUSED');
      // Only the first hop was sent: the refused one never was.
      expect(world.fileStats.requests, to).toEqual([`assets.test:${world.port}/f/hop${i}`]);
    }
    world.files.set('ok', { status: 200, type: 'image/png', body: fixture('alpha.png') });
    world.files.set('hop-ok', { status: 302, location: world.fileUrl('ok', 'storage.test') });
    world.fileStats.requests.length = 0;
    const ok = await world.call(fromUrl(world.fileUrl('hop-ok')));
    expect(ok.isError, ok.text).toBe(false);
    expect(world.fileStats.requests).toHaveLength(2);
  });
});

describe('the /mcp body limit fits UPLOAD_MAX_BYTES as base64 (chunk 8, F-05)', () => {
  it('an image just under the maximum, sent as base64, reaches the tool and is imported', async () => {
    w = await wikiUploadWorld();
    const max = DEFAULT_TOOLS_SETTINGS.upload.maxBytes;
    // Noise does not compress: an uncompressed PNG of random pixels, just under the maximum.
    const side = Math.floor(Math.sqrt((max - 64 * 1024) / 3));
    const raw = Buffer.alloc(side * side * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
    const image = await sharp(raw, { raw: { width: side, height: side, channels: 3 } })
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(image.length).toBeLessThan(max);
    expect(image.length).toBeGreaterThan(max * 0.9);
    const r = await w.call({ import: { images: [{ base64: image.toString('base64'), name: 'large' }] } });
    expect(r.isError, r.text.slice(0, 300)).toBe(false);
  }, 60_000);

  it('a body over the transport limit gets 413 after authentication, and an unauthenticated one gets 401 first', async () => {
    w = await wikiUploadWorld();
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'wiki_image',
        arguments: { import: { images: [{ base64: 'A'.repeat(15 * 1024 * 1024), name: 'x' }] } },
      },
    });
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    };
    const anonymous = await fetch(`${w.stack.base}/mcp`, { method: 'POST', headers, body });
    expect(anonymous.status).toBe(401);
    await anonymous.text();
    const authed = await fetch(`${w.stack.base}/mcp`, {
      method: 'POST',
      headers: { ...headers, authorization: `Bearer ${w.stack.token}` },
      body,
    });
    expect(authed.status).toBe(413);
    await authed.text();
  }, 60_000);
});
