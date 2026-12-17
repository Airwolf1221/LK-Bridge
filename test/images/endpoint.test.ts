/**
 * The single-use binary endpoint over real HTTP, in process (v2 D3, ADR 0041; FB-072, ADR 0149): `wiki_image
 * { prepare }`, then `POST /uploads/<upload_id>`, then `wiki_image { import: { images: [{ upload }] } }`. Every refusal
 * of the threat review is exercised. The endpoint and its rules are unchanged from the LegendKeeper era; FB-072 moved
 * its two ends from prepare_image_upload and upload_image to wiki_image.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { auth, codeOf, fixture, sha, wikiUploadWorld, type WikiUploadWorld } from './wiki-world.js';

let w: WikiUploadWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const prepare = (
  world: WikiUploadWorld,
  file: Buffer,
  o: { type?: string; name?: string } = {},
  token?: string,
) => world.prepare(file, o, token);

/** `wiki_image import` with one upload, on the default connection or `token`'s. */
const importUpload = (world: WikiUploadWorld, upload: string, token?: string) =>
  world.call({ import: { images: [{ upload }] } }, token);

describe('the binary endpoint', () => {
  it('prepare → POST → wiki_image import: one new image in the wiki, the slot consumed; the file is gone after', async () => {
    w = await wikiUploadWorld();
    const file = fixture('orientation-6.jpg');
    const before = w.images();
    const p = await prepare(w, file, { type: 'image/jpeg', name: 'Mehrana.JPG' });
    expect(p.r.isError, JSON.stringify(p.r.body)).toBe(false);
    const id = p.upload;
    const token = p.capability;
    expect(id).toMatch(/^upl_/);
    expect(Buffer.from(token, 'base64url').length).toBe(32); // 256 bits
    expect(p.r.body.endpoint).toMatchObject({ method: 'POST', url: `https://lk.example.test/uploads/${id}` });
    expect(p.r.body.bound).toEqual({ sha256: sha(file), bytes: file.length, type: 'image/jpeg' });
    const scripts = p.r.body.scripts as { python: string; curl: string };
    expect(scripts.python).toContain('hashlib.sha256');
    expect(scripts.python).not.toMatch(/^import (requests|httpx)/m);
    expect(scripts.curl).toContain('--data-binary');
    expect(scripts.curl).toContain(sha(file));
    expect(scripts.python).not.toContain(`?${token}`);
    // The capability is stored only as a hash.
    const slot = w.stack.runtime.images.store.slot(id)!;
    expect(slot.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(slot)).not.toContain(token);

    const r = await w.post(`/uploads/${id}`, { body: file, headers: auth(token) });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ status: 'received', upload_id: id, sha256: sha(file), bytes: file.length });
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect(r.headers['set-cookie']).toBeUndefined();

    const u = await importUpload(w, id);
    expect(u.isError, JSON.stringify(u.body)).toBe(false);
    const images = u.body.images as { name: string; new: boolean }[];
    expect(images.map((i) => [i.name, i.new])).toEqual([['Mehrana', true]]);
    expect(w.images()).toBe(before + 1);
    expect(w.stack.runtime.images.store.slot(id)!.state).toBe('consumed');
    expect(readdirSync(join(w.dataDir, 'upload-tmp'))).toEqual([]);
    // Used once: a second import with it is refused.
    const again = await importUpload(w, id);
    expect(codeOf(again)).toBe('UPLOAD_ID_USED');
  });

  it('refuses a missing, wrong, used or expired capability with ONE generic answer', async () => {
    w = await wikiUploadWorld();
    const file = fixture('alpha.png');
    const p = await prepare(w, file);
    const id = p.upload;
    const token = p.capability;
    const none = await w.post(`/uploads/${id}`, { body: file });
    const wrong = await w.post(`/uploads/${id}`, { body: file, headers: auth('A'.repeat(43)) });
    const bearer = await w.post(`/uploads/${id}`, {
      body: file,
      headers: { authorization: `Bearer ${token}` },
    });
    const unknown = await w.post(`/uploads/upl_${'A'.repeat(22)}`, { body: file, headers: auth(token) });
    const traversal = await w.post(`/uploads/..%2F..%2Fetc%2Fpasswd`, { body: file, headers: auth(token) });
    // The token in the URL is ignored.
    const inUrl = await w.post(`/uploads/${id}?token=${token}&capability=${token}`, { body: file });
    for (const r of [none, wrong, bearer, unknown, traversal, inUrl]) {
      expect(r.status).toBe(403);
      expect(r.body).toEqual({
        error: 'upload_refused',
        message: 'The upload was refused: no valid upload capability for this upload id.',
      });
    }
    // Still usable once, by its rightful holder.
    expect((await w.post(`/uploads/${id}`, { body: file, headers: auth(token) })).status).toBe(201);
    const reused = await w.post(`/uploads/${id}`, { body: file, headers: auth(token) });
    expect(reused.status).toBe(403);
    expect(reused.body.error).toBe('upload_refused');
    // Expired: 5 minutes after it was issued.
    const p2 = await prepare(w, file, { name: 'later' });
    w.stack.db
      .prepare('UPDATE image_upload_slots SET token_expires_at = ? WHERE id = ?')
      .run(Date.now() - 1, p2.upload);
    const expired = await w.post(`/uploads/${p2.upload}`, {
      body: file,
      headers: auth(p2.capability),
    });
    expect(expired.status).toBe(403);
    expect(expired.body.error).toBe('upload_refused');
  });

  it('is bound to its project and its connection', async () => {
    w = await wikiUploadWorld();
    const file = fixture('alpha.png');
    const p = await prepare(w, file);
    const id = p.upload;
    expect((await w.post(`/uploads/${id}`, { body: file, headers: auth(p.capability) })).status).toBe(201);
    // Another connection cannot use the received file.
    const other = w.stack.newToken('someone-else', 'write');
    expect(codeOf(await importUpload(w, id, other.token))).toBe('UPLOAD_ID_UNKNOWN');
    // Its own connection still can.
    expect((await importUpload(w, id)).isError).toBe(false);
    // Another project: the slot is not there.
    expect(
      w.stack.runtime.images.slots.slotFor(
        id,
        'another-project',
        w.stack.runtime.images.store.slot(id)!.principalId,
      ),
    ).toBeNull();
  });

  it('refuses a wrong hash, a wrong length, a wrong type and an oversized body, and keeps nothing', async () => {
    w = await wikiUploadWorld();
    const file = fixture('alpha.png');
    const tmp = join(w.dataDir, 'upload-tmp');
    // Wrong hash: same length, other bytes.
    let p = await prepare(w, file);
    const other = Buffer.from(file);
    other[file.length - 1] = other[file.length - 1]! ^ 0xff;
    let r = await w.post(`/uploads/${p.upload}`, {
      body: other,
      headers: auth(p.capability),
    });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('hash_mismatch');
    expect(w.stack.runtime.images.store.slot(p.upload)!.state).toBe('expired');
    // Shorter body.
    p = await prepare(w, file, { name: 'b' });
    r = await w.post(`/uploads/${p.upload}`, {
      body: file.subarray(0, 10),
      headers: auth(p.capability),
    });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('too_small');
    // Declared longer than prepared: refused before anything is read.
    p = await prepare(w, file, { name: 'c' });
    r = await w.post(`/uploads/${p.upload}`, {
      body: Buffer.concat([file, Buffer.alloc(100)]),
      headers: auth(p.capability),
    });
    expect(r.status).toBe(413);
    // Longer than prepared without a declared length (chunked): reading stops at length + 1.
    p = await prepare(w, file, { name: 'd' });
    r = await w.post(`/uploads/${p.upload}`, {
      chunks: [
        { data: file, delayMs: 0 },
        { data: Buffer.alloc(64 * 1024), delayMs: 10 },
      ],
      headers: { ...auth(p.capability), 'transfer-encoding': 'chunked' },
    });
    expect(r.status).toBe(413);
    expect(r.body.error).toBe('too_large');
    // A different magic-byte type than declared: a PNG declared as JPEG.
    p = await prepare(w, file, { name: 'e', type: 'image/jpeg' });
    r = await w.post(`/uploads/${p.upload}`, {
      body: file,
      headers: auth(p.capability),
    });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('type_mismatch');
    // Text pretending to be an image.
    const text = fixture('not-an-image.png');
    p = await prepare(w, text, { name: 'f' });
    r = await w.post(`/uploads/${p.upload}`, {
      body: text,
      headers: auth(p.capability),
    });
    expect(r.status).toBe(422);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('drops a slow body (slow-loris) and keeps nothing', async () => {
    w = await wikiUploadWorld({ images: { idleTimeoutMs: 1000, bodyTimeoutMs: 5000 } });
    const file = fixture('alpha.png');
    const p = await prepare(w, file);
    const r = await w
      .post(`/uploads/${p.upload}`, {
        chunks: [
          { data: file.subarray(0, 20), delayMs: 0 },
          { data: file.subarray(20), delayMs: 1600 },
        ],
        headers: auth(p.capability),
        lengthHeader: file.length,
      })
      .catch((e: Error) => ({ status: 0, headers: {}, body: { error: e.message } }));
    expect([408, 0]).toContain(r.status);
    expect(w.stack.runtime.images.store.slot(p.upload)!.state).toBe('expired');
    expect(readdirSync(join(w.dataDir, 'upload-tmp'))).toEqual([]);
  });

  it('rate-limits per address and per connection', async () => {
    w = await wikiUploadWorld({ images: { ratePerIpPerHour: 3, ratePerPrincipalPerHour: 2 } });
    const file = fixture('alpha.png');
    // prepare: 2 per connection per hour.
    const a = await prepare(w, file, { name: 'a' });
    await prepare(w, file, { name: 'b' });
    const c3 = await prepare(w, file, { name: 'c' });
    expect(codeOf(c3.r)).toBe('RATE_LIMITED');
    // The endpoint: 3 requests per address per hour, refused ones included.
    const bad = { body: file, headers: auth('B'.repeat(43)) };
    await w.post(`/uploads/${a.upload}`, bad);
    await w.post(`/uploads/${a.upload}`, bad);
    await w.post(`/uploads/${a.upload}`, bad);
    const limited = await w.post(`/uploads/${a.upload}`, {
      body: file,
      headers: auth(a.capability),
    });
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
  });

  it('is refused when the connection that prepared it has become read-only', async () => {
    w = await wikiUploadWorld();
    const file = fixture('alpha.png');
    const t = w.stack.newToken('demoted', 'write');
    const p = await prepare(w, file, {}, t.token);
    w.stack.runtime.policy.commands.setScope('owner', t.profileId, 'read');
    const r = await w.post(`/uploads/${p.upload}`, {
      body: file,
      headers: auth(p.capability),
    });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('upload_refused');
  });

  it('cleans its directory at start and expires unused files after 15 minutes', async () => {
    w = await wikiUploadWorld();
    const svc = w.stack.runtime.images;
    const tmp = join(w.dataDir, 'upload-tmp');
    // the directory appears with the first upload (ADR 0041): a leftover of an earlier run is what makes it exist here
    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, 'left-over.bin'), 'junk');
    expect(svc.slots.cleanAtStart()).toBe(1);
    expect(existsSync(join(tmp, 'left-over.bin'))).toBe(false);
    const file = fixture('alpha.png');
    const p = await prepare(w, file);
    const id = p.upload;
    expect((await w.post(`/uploads/${id}`, { body: file, headers: auth(p.capability) })).status).toBe(201);
    expect(readdirSync(tmp)).toHaveLength(1);
    w.stack.db.prepare('UPDATE image_upload_slots SET expires_at = ? WHERE id = ?').run(Date.now() - 1, id);
    expect(await svc.sweep()).toBe(1);
    expect(readdirSync(tmp)).toEqual([]);
    expect(svc.store.slot(id)!.state).toBe('expired');
    expect(codeOf(await importUpload(w, id))).toBe('UPLOAD_EXPIRED');
  });

  it('never logs the capability', async () => {
    w = await wikiUploadWorld();
    const file = fixture('alpha.png');
    const p = await prepare(w, file);
    const token = p.capability;
    await w.post(`/uploads/${p.upload}?token=${token}`, {
      body: file,
      headers: auth(token),
    });
    const audit = w.stack.db.prepare('SELECT * FROM audit_log').all();
    expect(JSON.stringify(audit)).not.toContain(token);
    const errors = w.stack.db.prepare('SELECT * FROM errors').all();
    expect(JSON.stringify(errors)).not.toContain(token);
  });
});
