/**
 * W5a.2 (ADR 0134; design topic 7, "Import"): the gallery's art import. The owner drops files or a ZIP on the Gallery
 * page, chooses what the batch depicts, its outfit, period and authority (their own choice, default unreviewed), and
 * the bridge does the rest in the background, with progress:
 *
 * 1. Receiving. Each file is streamed to disk as it arrives (never held whole in memory), under a name the bridge
 *    chooses, in a folder of its own beside the image directory (never inside it: the off-site sync copies that). A file
 *    past UPLOAD_MAX_BYTES (a ZIP: past IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES), more files than
 *    IMAGE_ARCHIVE_MAX_ENTRIES, or more bytes in all than IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES is refused.
 * 2. Reading. A ZIP is read with the safe reader the staging archives use (src/images/archive-zip.ts): its limits on
 *    entries, each entry's and the total uncompressed size, compression ratio, unsafe and nested entries; an entry's
 *    name is information only, never a path. Anything that is not an image is skipped and listed.
 * 3. Storing. Each image is converted to WebP at quality 90 (a WebP kept byte for byte) by the wiki's image store,
 *    fingerprinted and deduplicated, at most WIKI_IMAGE_CONCURRENCY at once, off the event loop (sharp's threads); its
 *    320 px thumbnail is made then too.
 * 4. Recording. A file the wiki already holds makes no new image: the report lists it with the image it already is,
 *    and the batch's choices are applied to it only when "also apply to images already held" was ticked. New images
 *    are named from their tidied file names. All of it is ONE owner revision (revertible as a whole on Wiki review),
 *    and the batch (`image_batches`, migration 0020) records the choices, every image it brought or found, and the
 *    report. The same files imported again create nothing.
 *
 * Received files are removed once the batch is done (or discarded). A batch still running when the bridge stopped is
 * marked failed when next looked at: importing again reuses every image already stored.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import * as z from 'zod';
import { ArchiveError, listArchive, readArchiveEntry } from '../../images/archive-zip.js';
import { ImageError } from '../../images/convert.js';
import { sniffImageType } from '../../mcp/tools/upload-http.js';
import { wikiChanged } from '../events.js';
import { AUTHORITY_ORDER } from '../gallery.js';
import { choiceOps, periodFact } from '../gallery-page.js';
import { derivedUid } from '../import/blocks.js';
import { imageEntityUid } from '../import/images.js';
import { OWNER_AUTHOR } from '../revisions.js';
import type { WikiService } from '../service.js';
import { WikiError } from '../store.js';
import { mapLimit, WikiImageFiles } from './store.js';
import type { Thumbnails } from './thumbs.js';

export interface ArtImportLimits {
  /** One image's bytes (UPLOAD_MAX_BYTES). */
  readonly maxFileBytes: number;
  /** Files, or a ZIP's entries (IMAGE_ARCHIVE_MAX_ENTRIES). */
  readonly maxEntries: number;
  /** All the bytes of a batch, a ZIP's unpacked (IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES). */
  readonly maxTotalBytes: number;
  readonly maxPixels: number;
  readonly maxFrames: number;
  readonly timeoutMs: number;
}

/** The limits when the runtime gives none (the settings' defaults). */
export const DEFAULT_ART_LIMITS: ArtImportLimits = {
  maxFileBytes: 10 * 1024 * 1024,
  maxEntries: 300,
  maxTotalBytes: 2 * 1024 ** 3,
  maxPixels: 100_000_000,
  maxFrames: 300,
  timeoutMs: 60_000,
};

export const artChoicesSchema = z
  .object({
    /** Entities the batch depicts (uids). */
    depicts: z
      .array(z.string().regex(/^e_[0-9a-z]{16}$/))
      .max(50)
      .optional(),
    /** An outfit entity (uid). */
    outfit: z
      .string()
      .regex(/^e_[0-9a-z]{16}$/)
      .optional(),
    period: z.string().trim().min(1).max(200).optional(),
    /** The owner's own choice; default unreviewed. */
    authority: z.enum(AUTHORITY_ORDER).optional(),
    /** Apply these choices to files the wiki already holds too. */
    alsoHeld: z.boolean().optional(),
  })
  .strict();
export type ArtChoices = z.infer<typeof artChoicesSchema>;

export const UPLOAD_ID = /^au_[0-9a-z]{20}$/;

export interface ReceivedFile {
  readonly seq: number;
  readonly name: string;
  readonly bytes: number;
  readonly kind: 'zip' | 'image' | 'other';
}

export interface ArtReport {
  readonly files: number;
  readonly images: number;
  readonly created: { image: string; name: string; file: string }[];
  readonly held: { file: string; image: string; name: string; applied: boolean }[];
  readonly duplicates: { file: string; sameAs: string }[];
  readonly skipped: { file: string; reason: string }[];
  /** Files the wiki held once, whose image was since removed (a revert): not made again. */
  readonly removed: { file: string; image: string }[];
  readonly revision: string | null;
  readonly convertMs: number;
  /** The batch's revision (phase 3: deduplication, the operations and the one owner revision), conversion excluded. */
  readonly recordMs?: number;
  readonly ms: number;
  readonly error?: string;
}

export class ArtImportError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = 'ArtImportError';
  }
}

/** A file's name tidied into an image's name: no extension, separators as spaces, a capital first. */
export function tidyName(file: string): string {
  const base = file.split(/[\\/]/).pop() ?? file;
  const words = base
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/[_.+-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  if (!words) return 'Image';
  return words.charAt(0).toLocaleUpperCase('en-GB') + words.slice(1);
}

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

interface Entry {
  readonly name: string;
  readonly read: () => Promise<Buffer>;
}

interface Progress {
  phase: 'reading' | 'storing' | 'recording';
  done: number;
  total: number;
}

export interface ArtImportOptions {
  /** Where received files wait (beside the image directory, never in it). */
  readonly uploadDir: string;
  readonly imageDir: string;
  readonly concurrency: () => number;
  readonly limits: () => ArtImportLimits;
  readonly thumbs?: Thumbnails | null;
  /** Keeps the running work for a clean shutdown (the runtime's background runner). */
  readonly track?: (label: string, p: Promise<unknown>) => void;
  readonly now?: () => number;
}

export class ArtImports {
  private readonly progress = new Map<string, Progress>();
  private readonly now: () => number;

  constructor(private readonly o: ArtImportOptions) {
    this.now = o.now ?? Date.now;
  }

  private dirOf(upload: string): string {
    if (!UPLOAD_ID.test(upload)) throw new ArtImportError('INVALID', 'Not an upload.');
    return join(this.o.uploadDir, upload);
  }

  private async manifest(upload: string): Promise<ReceivedFile[]> {
    const p = join(this.dirOf(upload), 'manifest.json');
    if (!existsSync(p)) throw new ArtImportError('NOT_FOUND', 'No such upload: send the files again.', 404);
    return JSON.parse(await readFile(p, 'utf8')) as ReceivedFile[];
  }

  /**
   * Receives one file of an upload (a new upload when `upload` is absent), streamed to disk and refused past the
   * limits. Returns the upload's id and what was received.
   */
  async receive(
    upload: string | undefined,
    name: string,
    body: Readable,
    declared?: number,
  ): Promise<{ upload: string; file: ReceivedFile; files: number; bytes: number }> {
    const limits = this.o.limits();
    const id = upload ?? `au_${randomId()}`;
    const dir = this.dirOf(id);
    if (!upload) {
      await this.sweepOld();
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(join(dir, 'manifest.json'), '[]', { mode: 0o600 });
    }
    const files = await this.manifest(id);
    const total = files.reduce((n, f) => n + f.bytes, 0);
    if (files.length >= limits.maxEntries)
      throw new ArtImportError(
        'TOO_MANY_FILES',
        `A batch takes at most ${limits.maxEntries} files (IMAGE_ARCHIVE_MAX_ENTRIES): import the rest as another batch.`,
        413,
      );
    const room = Math.min(limits.maxTotalBytes - total, limits.maxTotalBytes);
    if (declared !== undefined && declared > room)
      throw new ArtImportError('TOO_LARGE', tooLarge(limits), 413);
    const seq = files.length;
    const path = join(dir, `${seq}.bin`);
    let got = 0;
    const head: number[] = [];
    const counter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        got += chunk.length;
        for (let i = 0; i < chunk.length && head.length < 16; i++) head.push(chunk[i]!);
        if (got > room) done(new ArtImportError('TOO_LARGE', tooLarge(limits), 413));
        else done(null, chunk);
      },
    });
    try {
      await pipeline(body, counter, createWriteStream(path, { mode: 0o600 }));
    } catch (e) {
      await rm(path, { force: true });
      throw e;
    }
    const isZip = ZIP_MAGIC.every((b, i) => head[i] === b);
    const kind: ReceivedFile['kind'] = isZip
      ? 'zip'
      : sniffImageType(Uint8Array.from(head)) !== null
        ? 'image'
        : 'other';
    if (kind !== 'zip' && got > limits.maxFileBytes) {
      await rm(path, { force: true });
      throw new ArtImportError(
        'TOO_LARGE',
        `${name} is ${got} bytes, more than one image may be (UPLOAD_MAX_BYTES, ${limits.maxFileBytes}).`,
        413,
      );
    }
    const file: ReceivedFile = { seq, name: name.slice(0, 300), bytes: got, kind };
    const next = [...files, file];
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(next), { mode: 0o600 });
    return { upload: id, file, files: next.length, bytes: total + got };
  }

  /** Removes an upload's received files (before or instead of importing them). */
  async discard(upload: string): Promise<void> {
    await rm(this.dirOf(upload), { recursive: true, force: true });
  }

  /** Uploads left behind (a closed page) for more than a day are removed when a new one starts. */
  private async sweepOld(): Promise<void> {
    if (!existsSync(this.o.uploadDir)) return;
    const cutoff = this.now() - 24 * 3600_000;
    for (const d of await readdir(this.o.uploadDir)) {
      if (!UPLOAD_ID.test(d)) continue;
      const p = join(this.o.uploadDir, d);
      try {
        if ((await stat(p)).mtimeMs < cutoff) await rm(p, { recursive: true, force: true });
      } catch {
        // Gone already.
      }
    }
  }

  /** Whether an import is running in this process. */
  get busy(): boolean {
    return this.progress.size > 0;
  }

  /**
   * Starts importing an upload as a batch, in the background; returns the batch's uid at once. One import runs at a
   * time.
   */
  async start(
    svc: WikiService,
    slug: string,
    upload: string,
    choices: ArtChoices,
    name?: string,
  ): Promise<{ batch: string }> {
    if (this.busy) throw new ArtImportError('BUSY', 'An import is running: wait for it to finish.', 409);
    const files = await this.manifest(upload);
    if (!files.length) throw new ArtImportError('INVALID', 'Choose some files to import first.');
    const w = svc.wiki(slug);
    // The choices name entities of this wiki: checked now, so a mistake is said before anything is stored.
    for (const u of [...(choices.depicts ?? []), ...(choices.outfit ? [choices.outfit] : [])]) {
      const e = svc.store.follow(svc.store.entity(u));
      if (e.wiki_id !== w.id || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${u}.`);
    }
    if (choices.outfit && svc.store.entity(choices.outfit).type_key !== 'outfit')
      throw new WikiError('INVALID', `${svc.store.entity(choices.outfit).display_name} is not an outfit.`);
    const uid = `ib_${randomBytes(8).toString('hex')}`;
    const label =
      name?.trim().slice(0, 200) ||
      (files.length === 1 ? files[0]!.name : `${files.length} files`) +
        `, ${new Date(this.now()).toISOString().slice(0, 10)}`;
    svc.db
      .prepare(
        `INSERT INTO image_batches (uid, wiki_id, name, source, choices, state, job_id, created_at)
         VALUES (?, ?, ?, 'upload', ?, 'running', ?, ?)`,
      )
      .run(uid, w.id, label, JSON.stringify(choices), `wiki-art:${uid}`, this.now());
    this.progress.set(uid, { phase: 'reading', done: 0, total: files.length });
    const p = this.run(svc, slug, uid, label, upload, files, choices)
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        this.finish(svc, uid, 'failed', { ...emptyReport(files.length), error: message });
      })
      .finally(() => {
        this.progress.delete(uid);
        wikiChanged({ wiki: slug, change: 'images' });
        void this.discard(upload).catch(() => undefined);
      });
    this.o.track?.(`wiki art import ${uid}`, p);
    return { batch: uid };
  }

  /** A batch as the Gallery page shows it: its state, progress while running, its report once done. */
  status(svc: WikiService, slug: string, batch: string) {
    const w = svc.wiki(slug);
    this.settleOrphans(svc, w.id);
    const b = svc.db
      .prepare<
        [string, number],
        {
          uid: string;
          name: string;
          source: string;
          choices: string;
          state: string;
          report: string | null;
          created_at: number;
          finished_at: number | null;
        }
      >(
        'SELECT uid, name, source, choices, state, report, created_at, finished_at FROM image_batches WHERE uid = ? AND wiki_id = ?',
      )
      .get(batch, w.id);
    if (!b) throw new WikiError('NOT_FOUND', `No batch ${batch}.`);
    return {
      uid: b.uid,
      name: b.name,
      source: b.source,
      choices: JSON.parse(b.choices) as ArtChoices,
      state: b.state,
      progress: this.progress.get(b.uid) ?? null,
      report: b.report ? (JSON.parse(b.report) as ArtReport) : null,
      createdAt: b.created_at,
      finishedAt: b.finished_at,
    };
  }

  /** A batch left running by a bridge that stopped is failed (its files are gone; importing again reuses all stored). */
  settleOrphans(svc: WikiService, wikiId: number): void {
    const running = svc.db
      .prepare<[number], { uid: string }>(
        "SELECT uid FROM image_batches WHERE wiki_id = ? AND state = 'running' AND source = 'upload'",
      )
      .all(wikiId);
    for (const r of running)
      if (!this.progress.has(r.uid))
        this.finish(svc, r.uid, 'failed', {
          ...emptyReport(0),
          error:
            'The bridge stopped while this batch was importing. Import the files again: every image already stored is reused, and nothing is made twice.',
        });
  }

  private finish(svc: WikiService, uid: string, state: 'done' | 'failed', report: ArtReport): void {
    svc.db
      .prepare('UPDATE image_batches SET state = ?, report = ?, finished_at = ? WHERE uid = ?')
      .run(state, JSON.stringify(report), this.now(), uid);
  }

  private async run(
    svc: WikiService,
    slug: string,
    uid: string,
    label: string,
    upload: string,
    files: readonly ReceivedFile[],
    choices: ArtChoices,
  ): Promise<void> {
    const started = this.now();
    const limits = this.o.limits();
    const dir = this.dirOf(upload);
    const prog = this.progress.get(uid)!;
    const skipped: ArtReport['skipped'] = [];
    // 1. The entries: each loose image, and each image of each ZIP.
    const entries: Entry[] = [];
    let unpacked = 0;
    for (const f of files) {
      const path = join(dir, `${f.seq}.bin`);
      if (f.kind === 'other') {
        skipped.push({ file: f.name, reason: 'Not an image (PNG, JPEG, GIF or WebP) or a ZIP.' });
        continue;
      }
      if (f.kind === 'image') {
        unpacked += f.bytes;
        entries.push({ name: f.name, read: () => readFile(path) });
        continue;
      }
      let listing;
      try {
        listing = await listArchive(path, f.bytes, {
          maxEntries: limits.maxEntries,
          maxUncompressedBytes: limits.maxTotalBytes,
          maxEntryBytes: limits.maxFileBytes,
          maxPixels: limits.maxPixels,
          maxFrames: limits.maxFrames,
        });
      } catch (e) {
        skipped.push({
          file: f.name,
          reason: e instanceof ArchiveError ? e.message : 'The ZIP could not be read.',
        });
        continue;
      }
      unpacked += listing.uncompressedBytes;
      for (const x of listing.entries) {
        const shown = `${f.name} › ${x.path}`;
        if (x.refused || !x.sha256) {
          skipped.push({ file: shown, reason: x.refused?.message ?? 'Not an image.' });
          continue;
        }
        const want = { seq: x.seq, path: x.path, sha256: x.sha256 };
        entries.push({ name: shown, read: () => readArchiveEntry(path, want, limits.maxFileBytes) });
      }
    }
    if (entries.length > limits.maxEntries)
      throw new ArtImportError(
        'TOO_MANY_FILES',
        `The batch holds ${entries.length} images, more than ${limits.maxEntries} (IMAGE_ARCHIVE_MAX_ENTRIES): nothing was imported. Split it.`,
      );
    if (unpacked > limits.maxTotalBytes) throw new ArtImportError('TOO_LARGE', tooLarge(limits));
    // 2. Each image stored (converted once, deduplicated), and its grid thumbnail made.
    prog.phase = 'storing';
    prog.total = entries.length;
    prog.done = 0;
    const store = new WikiImageFiles(svc.db, this.o.imageDir, {
      maxBytes: limits.maxFileBytes,
      maxPixels: limits.maxPixels,
      maxFrames: limits.maxFrames,
      timeoutMs: limits.timeoutMs,
    });
    let convertMs = 0;
    const stored = await mapLimit(entries, Math.max(1, Math.min(4, this.o.concurrency())), async (e) => {
      try {
        const bytes = await e.read();
        const s = await store.put(bytes);
        convertMs += s.ms;
        await this.o.thumbs?.ensure(s.sha256, 320).catch(() => false);
        return { name: e.name, sha: s.sha256 };
      } catch (err) {
        skipped.push({
          file: e.name,
          reason:
            err instanceof ImageError || err instanceof ArchiveError
              ? err.message
              : err instanceof Error
                ? err.message
                : String(err),
        });
        return null;
      } finally {
        prog.done++;
      }
    });
    // 3. One owner revision for the batch.
    prog.phase = 'recording';
    const recording = performance.now();
    const w = svc.wiki(slug);
    const bySha = new Map<string, string[]>();
    for (const s of stored) if (s) bySha.set(s.sha, [...(bySha.get(s.sha) ?? []), s.name]);
    const created: ArtReport['created'] = [];
    const held: ArtReport['held'] = [];
    const duplicates: ArtReport['duplicates'] = [];
    const removed: ArtReport['removed'] = [];
    const ops: unknown[] = [];
    const fresh: { sha: string; uid: string; file: string }[] = [];
    const heldIds: { id: number; file: string }[] = [];
    let k = 0;
    for (const [sha, names] of bySha) {
      const first = names[0]!;
      for (const n of names.slice(1)) duplicates.push({ file: n, sameAs: first });
      const had = svc.db
        .prepare<[number, string], { id: number; uid: string; name: string; deleted: number }>(
          `SELECT e.id, e.uid, e.display_name AS name, e.deleted FROM images i JOIN entities e ON e.id = i.entity_id
            WHERE i.wiki_id = ? AND i.file_sha256 = ?`,
        )
        .get(w.id, sha);
      if (had && had.deleted) {
        removed.push({ file: first, image: had.uid });
        continue;
      }
      if (had) {
        held.push({ file: first, image: had.uid, name: had.name, applied: choices.alsoHeld === true });
        heldIds.push({ id: had.id, file: first });
        continue;
      }
      const ref = `$img${k++}`;
      const entity = imageEntityUid(slug, sha);
      const imageName = tidyName(first.split(' › ').pop() ?? first);
      ops.push({
        op: 'create_entity',
        ref,
        type: 'image',
        name: imageName,
        uid: entity,
        nameUid: derivedUid('f', `${slug}|name:image:${sha}`),
        // A picture's name is a caption, not an identity: “Elsa 01” and “Elsa 02”, or two “portrait.png” in different
        // folders, are different images, so the near-duplicate name check (meant for people and places) stands aside.
        distinct: true,
      });
      ops.push(...newImageOps(ref, choices, choices.period ? periodFact(svc, w.id, choices.period) : null));
      fresh.push({ sha, uid: entity, file: first });
      created.push({ image: entity, name: imageName, file: first });
    }
    if (choices.alsoHeld && heldIds.length)
      ops.push(
        ...choiceOps(
          svc,
          heldIds.map((h) => h.id),
          {
            ...(choices.authority ? { authority: choices.authority } : {}),
            ...(choices.depicts?.length ? { depicts: { add: choices.depicts } } : {}),
            ...(choices.outfit ? { outfit: { add: [choices.outfit] } } : {}),
            ...(choices.period ? { period: { add: choices.period } } : {}),
          },
        ),
      );
    let revision: string | null = null;
    const now = this.now();
    svc.db.transaction(() => {
      if (ops.length) {
        const parts = [
          created.length ? `${created.length} new image${created.length === 1 ? '' : 's'}` : null,
          choices.alsoHeld && heldIds.length ? `choices applied to ${heldIds.length} already held` : null,
        ].filter(Boolean);
        revision = svc.edit(
          slug,
          { author: OWNER_AUTHOR, summary: `Art import “${label}”: ${parts.join('; ') || 'no change'}` },
          ops,
        ).revision;
      }
      const b = svc.db
        .prepare<[string], { id: number }>('SELECT id FROM image_batches WHERE uid = ?')
        .get(uid)!;
      const img = svc.db.prepare(
        'INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?) ON CONFLICT (entity_id) DO NOTHING',
      );
      const member = svc.db.prepare(
        'INSERT INTO image_batch_items (batch_id, image_id, file_name, held) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
      );
      for (const f of fresh) {
        const e = svc.store.entity(f.uid);
        img.run(e.id, w.id, f.sha);
        member.run(b.id, e.id, f.file, 0);
      }
      for (const h of heldIds) member.run(b.id, h.id, h.file, 1);
      this.finish(svc, uid, 'done', {
        files: files.length,
        images: entries.length,
        created,
        held,
        duplicates,
        skipped,
        removed,
        revision,
        convertMs,
        recordMs: Math.round(performance.now() - recording),
        ms: now - started,
      });
    })();
  }
}

/** The facts a new image of the batch starts with: the batch's choices. */
function newImageOps(ref: string, c: ArtChoices, period: Record<string, unknown> | null): unknown[] {
  return [
    { op: 'set_fact', subject: ref, property: 'authority', value: { enum: c.authority ?? 'unreviewed' } },
    ...(c.depicts ?? []).map((d) => ({
      op: 'set_fact',
      subject: ref,
      property: 'depicts',
      value: { entity: d },
    })),
    ...(c.outfit ? [{ op: 'set_fact', subject: ref, property: 'outfit', value: { entity: c.outfit } }] : []),
    ...(period ? [{ op: 'set_fact', subject: ref, property: 'period', ...period }] : []),
  ];
}

const emptyReport = (files: number): ArtReport => ({
  files,
  images: 0,
  created: [],
  held: [],
  duplicates: [],
  skipped: [],
  removed: [],
  revision: null,
  convertMs: 0,
  ms: 0,
});

const tooLarge = (l: ArtImportLimits) =>
  `A batch is at most ${l.maxTotalBytes} bytes in all (IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES): import the rest as another batch.`;

const randomId = () => {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  return Array.from(randomBytes(20), (b) => alphabet[b % 36]).join('');
};

/** The fingerprint of bytes (for tests and the report). */
export const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
