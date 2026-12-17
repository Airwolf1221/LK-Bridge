/**
 * FB-072 (ADR 0149): the world for the binary endpoint and ChatGPT's file source as `wiki_image` uses them. The whole
 * bridge in primary (the real server, `/uploads/<id>` and the MCP transport) with the frozen image world attached, and a
 * local https server on loopback that plays the outside: ChatGPT's file store (`/f/<name>`: a status, a redirect or a
 * streamed body) and an image host (`/img/<name>`), both at `assets.test` and `storage.test`. Fixtures and mocks only.
 *
 * It replaces the LegendKeeper-era images world (test/images/world.ts) for the tests of what FB-072 kept: the endpoint,
 * its capability store and the guarded file download.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import type { Client } from '@modelcontextprotocol/client';
import { parseOutboundPortAllowlist } from '../../src/auth/ports.js';
import {
  DEFAULT_IMAGE_SETTINGS,
  DEFAULT_TOOLS_SETTINGS,
  type ImageSettings,
  type ToolsSettings,
} from '../../src/config/index.js';
import type { GuardOptions } from '../../src/mcp/tools/upload-http.js';
import { startStack, type Stack } from '../tools/helpers.js';
import { imageWorld, type ImageWorld } from '../wiki/w5a-world.js';
import { certificate } from './world.js';

export { fixture } from './world.js';

export const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export interface Answer {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Record<string, unknown>;
}

/** A call's answer: its JSON, its text, the budget footer, and how many content parts (thumbnails follow the text). */
type Called = Awaited<ReturnType<Stack['call']>> & { readonly parts: number };

export interface WikiUploadWorld {
  readonly stack: Stack;
  /** The attached wiki (the frozen image world). */
  readonly x: ImageWorld;
  /** The stack's project's wiki slug. */
  readonly wiki: string;
  readonly port: number;
  /** The image pipeline's directory (upload-tmp/ is under it). */
  readonly dataDir: string;
  readonly guard: GuardOptions;
  /** ChatGPT-style files at `https://assets.test:<port>/f/<name>`: a status, a redirect or a streamed body. */
  readonly files: Map<string, { status: number; location?: string; type?: string; body?: Buffer }>;
  /** What the file route saw (host and path) and how many body bytes it wrote. */
  readonly fileStats: { requests: string[]; bytesSent: number };
  /** Images at `https://assets.test:<port>/img/<name>`. */
  readonly web: Map<string, { type: string; body: Buffer }>;
  fileUrl(name: string, host?: string): string;
  /** `wiki_image` with these arguments, on a new connection (the default token's, or `token`'s). */
  call(args: Record<string, unknown>, token?: string): Promise<Called>;
  /** `wiki_image { prepare }` for `file`: the answer, its upload id and its capability. */
  prepare(
    file: Buffer,
    o?: { type?: string; name?: string; bytes?: number; sha256?: string },
    token?: string,
  ): Promise<{ r: Called; upload: string; capability: string }>;
  /** A raw POST to the bridge (node:http, so a body can be sent slowly or cut short). */
  post(
    path: string,
    o?: {
      body?: Buffer;
      headers?: Record<string, string>;
      chunks?: { data: Buffer; delayMs: number }[];
      lengthHeader?: number;
    },
  ): Promise<Answer>;
  /** The number of images in the wiki. */
  images(): number;
  close(): Promise<void>;
}

export const auth = (token: string): Record<string, string> => ({ authorization: `Upload ${token}` });

export async function wikiUploadWorld(
  o: {
    readonly images?: Partial<ImageSettings>;
    readonly tools?: Partial<ToolsSettings>;
    readonly env?: Record<string, string>;
    readonly logStream?: Writable;
    /** The address guard the bridge uses, from the world's own (which lets the test hosts through on loopback). */
    readonly guard?: (base: GuardOptions) => GuardOptions;
  } = {},
): Promise<WikiUploadWorld> {
  const { key, cert } = certificate();
  const files = new Map<string, { status: number; location?: string; type?: string; body?: Buffer }>();
  const fileStats = { requests: [] as string[], bytesSent: 0 };
  const web = new Map<string, { type: string; body: Buffer }>();
  const server: Server = createServer({ key, cert }, (req, res) => {
    const url = (req.url ?? '').split('?')[0]!;
    if (req.method === 'GET' && url.startsWith('/f/')) {
      fileStats.requests.push(`${req.headers.host ?? ''}${req.url ?? ''}`);
      const f = files.get(url.slice(3));
      if (!f) return void res.writeHead(404).end();
      if (f.location) return void res.writeHead(f.status, { location: f.location }).end();
      const body = f.body ?? Buffer.alloc(0);
      res.writeHead(f.status, { 'content-type': f.type ?? 'application/octet-stream' });
      let at = 0;
      const pump = () => {
        while (at < body.length && !res.destroyed) {
          const chunk = body.subarray(at, at + 16_384);
          at += chunk.length;
          fileStats.bytesSent += chunk.length;
          if (!res.write(chunk)) return void res.once('drain', pump);
        }
        if (!res.destroyed) res.end();
      };
      pump();
      return;
    }
    if (req.method === 'GET' && url.startsWith('/img/')) {
      const img = web.get(url.slice(5));
      if (!img) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': img.type, 'content-length': img.body.length });
      return void res.end(img.body);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const base: GuardOptions = {
    resolve: (host) =>
      Promise.resolve(host.endsWith('.test') ? [{ address: '127.0.0.1', family: 4 as const }] : []),
    ca: cert,
    allowAddress: (a) => a === '127.0.0.1',
    allowedPorts: parseOutboundPortAllowlist(`storage.test:${port},assets.test:${port}`),
  };
  const guard = o.guard ? o.guard(base) : base;
  const dataDir = mkdtempSync(join(tmpdir(), 'lkb-wiki-uploads-'));
  const x = await imageWorld();
  const stack = await startStack({
    env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary', WIKI_IMAGE_DIR: x.dir, ...o.env },
    uploadGuard: guard,
    ...(o.logStream ? { logStream: o.logStream } : {}),
    tools: {
      ...o.tools,
      upload: { ...DEFAULT_TOOLS_SETTINGS.upload, ...o.tools?.upload },
      images: {
        ...DEFAULT_IMAGE_SETTINGS,
        dataDir,
        // A test container's disk may be small.
        stagingMinFreeBytes: 0,
        ...o.images,
      },
    },
  });
  // The frozen wiki is named for the stack's project.
  const wiki = stack.runtime.projects.agentDefault().name;
  x.svc.db.prepare('UPDATE wikis SET slug = ?').run(wiki);
  stack.runtime.wiki.attach(x.svc);

  // The answer's text, then (after an import) its thumbnails as images: the stack's parser takes the text alone.
  const call: WikiUploadWorld['call'] = async (args, token) => {
    const client = await stack.connect(token);
    const res = await client.callTool({ name: 'wiki_image', arguments: args });
    const parts = res.content as { type: string; text?: string }[];
    const text = parts.find((c) => c.type === 'text')?.text ?? '';
    const lines = text.split('\n');
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(lines.slice(0, -1).join('\n')) as Record<string, unknown>;
    } catch {
      body = { unparsed: text };
    }
    return { body, text, footer: lines.at(-1) ?? '', isError: res.isError === true, parts: parts.length };
  };

  const post: WikiUploadWorld['post'] = (path, p = {}) => {
    const url = new URL(path, stack.base);
    return new Promise((resolve, reject) => {
      const req = request(
        url,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/octet-stream',
            ...(p.lengthHeader !== undefined
              ? { 'content-length': String(p.lengthHeader) }
              : p.body
                ? { 'content-length': String(p.body.length) }
                : {}),
            ...p.headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let body: Record<string, unknown>;
            try {
              body = JSON.parse(text) as Record<string, unknown>;
            } catch {
              body = { text };
            }
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
          });
        },
      );
      req.on('error', reject);
      if (p.chunks) {
        const chunks = p.chunks;
        void (async () => {
          for (const c of chunks) {
            await new Promise((r) => setTimeout(r, c.delayMs));
            if (req.destroyed) return;
            req.write(c.data);
          }
          req.end();
        })();
      } else {
        if (p.body) req.write(p.body);
        req.end();
      }
    });
  };

  return {
    stack,
    x,
    wiki,
    port,
    dataDir,
    guard,
    files,
    fileStats,
    web,
    fileUrl: (name, host = 'assets.test') => `https://${host}:${port}/f/${name}`,
    call,
    async prepare(file, p = {}, token) {
      const r = await call(
        {
          prepare: {
            sha256: p.sha256 ?? sha(file),
            bytes: p.bytes ?? file.length,
            type: p.type ?? 'image/png',
            name: p.name ?? 'portrait.png',
          },
        },
        token,
      );
      const header = typeof r.body.header === 'string' ? r.body.header : '';
      return { r, upload: String(r.body.upload), capability: header.replace(/^Authorization: Upload /, '') };
    },
    post,
    images: () =>
      x.svc.db
        .prepare<[], { n: number }>(
          "SELECT COUNT(*) AS n FROM entities WHERE type_key = 'image' AND deleted = 0",
        )
        .get()!.n,
    async close() {
      stack.runtime.wiki.attach(null);
      await stack.close();
      x.close();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** The error code of a refused call. */
export const codeOf = (r: { body: Record<string, unknown> }): string | undefined =>
  (r.body.error as { code?: string } | undefined)?.code;

export type { Client };
