/**
 * #407: the binary endpoint test (test/images/endpoint.test.ts) once saw a leftover `<name>.bin.part` after a refused
 * upload. A refusal removed the temporary file straight after `out.destroy()`, without waiting for the write stream to
 * close; when the stream's open was still under way, the file was created after the removal and stayed (the regular
 * sweep leaves `.part` files to live uploads, so only a restart cleared it).
 *
 * Here the temporary file's open is held back on purpose, so the refusal always comes before it, and nothing may be
 * left once the refusal is answered.
 */
import { createHash } from 'node:crypto';
import type * as realFs from 'node:fs';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** How long each open of a `.part` file is held back. */
const OPEN_DELAY_MS = 60;

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof realFs>();
  const slowOpen = ((path: realFs.PathLike, flags: unknown, mode: unknown, cb: unknown) =>
    setTimeout(
      () => (actual.open as (...a: unknown[]) => void)(path, flags, mode, cb),
      OPEN_DELAY_MS,
    )) as unknown as typeof actual.open;
  const createWriteStream = ((path: realFs.PathLike, options?: Record<string, unknown>) =>
    String(path).endsWith('.part')
      ? actual.createWriteStream(path, { ...options, fs: { ...actual, open: slowOpen } })
      : actual.createWriteStream(path, options)) as typeof actual.createWriteStream;
  return { ...actual, createWriteStream };
});

const { runMigrations } = await import('../../src/db/migrate.js');
const { openDatabase } = await import('../../src/db/open.js');
const { ReceiveError, UploadSlots } = await import('../../src/images/slots.js');
const { ImageStore } = await import('../../src/images/store.js');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a refused upload keeps no temporary file (#407)', () => {
  let dir: string;
  let db: ReturnType<typeof openDatabase>;
  let slots: InstanceType<typeof UploadSlots>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lkb-407-'));
    db = openDatabase(':memory:');
    runMigrations(db);
    db.prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p1', 'w', 0, 0)").run();
    slots = new UploadSlots(new ImageStore(db, Date.now), join(dir, 'upload-tmp'));
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const claimed = (body: Buffer) => {
    const p = slots.prepare({
      projectId: 'p1',
      principalId: 'agent',
      sha256: createHash('sha256').update(body).digest('hex'),
      byteLength: body.length,
      contentType: 'image/png',
      name: 'x',
    });
    return slots.claim(p.uploadId, `Upload ${p.token}`);
  };

  it('#407 a body longer than declared, refused before the temporary file is open, leaves nothing behind', async () => {
    const declared = Buffer.alloc(32, 1);
    const slot = claimed(declared);
    const err = await slots
      .receive(slot, Readable.from([Buffer.alloc(64, 1)]), { bodyTimeoutMs: 5000, idleTimeoutMs: 5000 })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(ReceiveError);
    expect((err as InstanceType<typeof ReceiveError>).refusal).toBe('too_large');
    // Nothing is there when the refusal is answered, and nothing turns up once any held-back open has finished.
    expect(readdirSync(slots.dir)).toEqual([]);
    await sleep(OPEN_DELAY_MS * 2);
    expect(readdirSync(slots.dir)).toEqual([]);
  });
});
