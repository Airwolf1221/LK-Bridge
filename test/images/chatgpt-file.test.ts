/**
 * v3 F2 (ADR 0049 decision 11), FB-072 (ADR 0149): ChatGPT's conversation file, now `wiki_image`'s `file`, as ChatGPT
 * fills it in (`{ download_url, file_id, mime_type?, file_name? }`; OpenAI Apps SDK, "Define file inputs"). The tool's
 * descriptor carries `_meta["openai/fileParams"]: ["file"]`. The bridge downloads the file during the call through the
 * guarded transport of the `url` source (https, public addresses, the port allow-list, pinned DNS, the size capped while
 * streaming, a timeout, at most 3 redirects each re-checked); the magic bytes decide what it is. The download_url is a
 * capability: never logged, stored or returned. Against a mock file server only.
 */
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { codeOf, fixture, wikiUploadWorld, type WikiUploadWorld } from './wiki-world.js';

let w: WikiUploadWorld | undefined;
let logs: string[] = [];
afterEach(async () => {
  await w?.close();
  w = undefined;
  logs = [];
});

const sink = () =>
  new Writable({
    write(chunk: Buffer, _enc, done) {
      logs.push(chunk.toString('utf8'));
      done();
    },
  });

async function world(o: Parameters<typeof wikiUploadWorld>[0] = {}) {
  w = await wikiUploadWorld({ logStream: sink(), ...o });
  return w;
}
const file = (name: string, extra: Record<string, unknown> = {}) => ({
  download_url: w!.fileUrl(name),
  file_id: `file-${name}`,
  ...extra,
});
const message = (r: { body: Record<string, unknown> }) =>
  String((r.body.error as { message?: string }).message);

describe('the tool descriptor', () => {
  it('tools/list shows _meta["openai/fileParams"] as ["file"], and the file schema has exactly the four properties', async () => {
    await world();
    const c = await w!.stack.connect();
    const t = (await c.listTools()).tools.find((x) => x.name === 'wiki_image')!;
    expect(t._meta).toEqual({ 'openai/fileParams': ['file'] });
    const schema = (t.inputSchema.properties as Record<string, Record<string, unknown>>).file!;
    expect(Object.keys(schema.properties as object).sort()).toEqual([
      'download_url',
      'file_id',
      'file_name',
      'mime_type',
    ]);
    expect(schema.required).toEqual(['download_url', 'file_id']);
    expect(schema.additionalProperties).toBe(false);
  });
});

describe('the download', () => {
  it('is downloaded and imported: one new image, named from file_name without its extension', async () => {
    await world();
    const before = w!.images();
    w!.files.set('portrait', { status: 200, type: 'application/octet-stream', body: fixture('alpha.png') });
    const r = await w!.call({ file: file('portrait', { file_name: 'Portrait of Rhea.PNG' }) });
    expect(r.isError, r.text).toBe(false);
    expect((r.body.images as { name: string; new: boolean }[]).map((i) => [i.name, i.new])).toEqual([
      ['Portrait of Rhea', true],
    ]);
    expect(w!.images()).toBe(before + 1);
    expect(w!.fileStats.requests).toHaveLength(1);
  });

  it('a read-only connection is refused before anything is fetched', async () => {
    await world();
    w!.files.set('later', { status: 200, type: 'image/png', body: fixture('alpha.png') });
    const { token } = w!.stack.newToken('reader', 'read');
    const r = await w!.call({ file: file('later') }, token);
    expect(r.isError).toBe(true);
    expect(w!.fileStats.requests).toEqual([]);
  });

  it('a redirect to another public host is followed; to a private address it is refused; the fourth is refused', async () => {
    await world();
    w!.files.set('hop', { status: 302, location: w!.fileUrl('blob', 'storage.test') });
    w!.files.set('blob', { status: 200, body: fixture('alpha.png') });
    const ok = await w!.call({ file: file('hop', { file_name: 'Hopped.png' }) });
    expect(ok.isError, ok.text).toBe(false);
    expect(w!.fileStats.requests.map((x) => x.split(':')[0])).toEqual(['assets.test', 'storage.test']);

    w!.files.set('private', { status: 302, location: 'https://10.0.0.7/f/blob' });
    expect(codeOf(await w!.call({ file: file('private') }))).toBe('UPLOAD_URL_REFUSED');

    for (let i = 1; i <= 4; i++) w!.files.set(`r${i}`, { status: 302, location: w!.fileUrl(`r${i + 1}`) });
    w!.files.set('r5', { status: 200, body: fixture('alpha.png') });
    expect(codeOf(await w!.call({ file: file('r1') }))).toBe('UPLOAD_URL_REFUSED');
  });

  it('an http URL, and a private or loopback address, are refused before anything is fetched', async () => {
    await world();
    for (const download_url of [
      `http://assets.test:${w!.port}/f/x`,
      'https://192.168.1.4/f/x',
      'https://127.0.0.2/f/x',
    ]) {
      const r = await w!.call({ file: { download_url, file_id: 'f1' } });
      expect(codeOf(r), download_url).toBe('UPLOAD_URL_REFUSED');
    }
    expect(w!.fileStats.requests).toEqual([]);
  });

  it('an oversize file is refused part-way, before the whole body is read', async () => {
    // A file may be a ZIP, so its cap is IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES.
    await world({ images: { archiveMaxUncompressedBytes: 64 * 1024 } });
    const big = Buffer.concat([fixture('alpha.png'), Buffer.alloc(8 * 1024 * 1024, 7)]);
    w!.files.set('big', { status: 200, body: big });
    const r = await w!.call({ file: file('big') });
    expect(codeOf(r)).toBe('UPLOAD_TOO_LARGE');
    await new Promise((res) => setTimeout(res, 100));
    expect(w!.fileStats.bytesSent).toBeLessThan(big.length);
  });

  it('mime_type is never trusted: the magic bytes decide', async () => {
    await world();
    const before = w!.images();
    w!.files.set('fake', {
      status: 200,
      type: 'image/png',
      body: Buffer.from('not an image at all, honest'),
    });
    const r = await w!.call({ file: file('fake', { mime_type: 'image/png' }) });
    expect(codeOf(r)).toBe('UPLOAD_NOT_AN_IMAGE');
    expect(w!.images()).toBe(before);
  });

  it('a 403 is FILE_URL_EXPIRED, saying how to get a fresh link, and is never retried', async () => {
    await world();
    w!.files.set('gone', { status: 403 });
    const r = await w!.call({ file: file('gone') });
    expect(codeOf(r)).toBe('FILE_URL_EXPIRED');
    expect(message(r)).toContain(
      'Call wiki_image import again with the same attachment so ChatGPT issues a fresh link; if that fails, ask the user to attach the image again.',
    );
    expect(w!.fileStats.requests).toHaveLength(1);
  });
});

describe('the request', () => {
  it('a file with no download_url or file_id is refused before anything is fetched', async () => {
    await world();
    expect((await w!.call({ file: { download_url: w!.fileUrl('x') } })).isError).toBe(true);
    expect((await w!.call({ file: { file_id: 'f' } })).isError).toBe(true);
    expect(w!.fileStats.requests).toEqual([]);
  });

  it('download_url appears in no log line, answer, audit row, tool-call row or error row', async () => {
    await world();
    w!.files.set('secret', { status: 200, body: fixture('alpha.png') });
    w!.files.set('gone', { status: 403 });
    const needle = 'capability-token-123';
    const ok = await w!.call({
      file: {
        download_url: `${w!.fileUrl('secret')}?sig=${needle}`,
        file_id: 'file-secret',
        file_name: 'Secret.png',
      },
    });
    expect(ok.isError, ok.text).toBe(false);
    const failed = await w!.call({
      file: { download_url: `${w!.fileUrl('gone')}?sig=${needle}`, file_id: 'file-gone' },
    });
    expect(codeOf(failed)).toBe('FILE_URL_EXPIRED');
    for (const r of [ok, failed]) expect(r.text).not.toContain(needle);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toContain(needle);
    const db = w!.stack.db;
    for (const table of ['audit_log', 'tool_calls', 'errors'])
      expect(JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()).includes(needle), table).toBe(false);
    // Nor in the wiki: its revisions, batches and image facts.
    const wiki = w!.x.svc.db;
    for (const { name } of wiki
      .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all())
      expect(JSON.stringify(wiki.prepare(`SELECT * FROM "${name}"`).all()).includes(needle), name).toBe(
        false,
      );
  });
});
