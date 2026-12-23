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
import { replaceDashes } from '../dashes.js';
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import * as z from 'zod';
import { RevisionScope } from '../scope.js';
import { ArchiveError, listArchive, archiveReader } from '../../images/archive-zip.js';
import { ImageError } from '../../images/convert.js';
import { sniffImageType } from '../../mcp/tools/upload-http.js';
import { wikiChanged } from '../events.js';
import { AUTHORITY_ORDER } from '../gallery.js';
import { choiceOps, periodFact } from '../gallery-page.js';
import { derivedUid, imageEntityUid } from '../ids.js';
import { binnedRow, unlistDeleted } from './bin.js';
import { OWNER_AUTHOR } from '../revisions.js';
import type { WikiService } from '../service.js';
import { WikiError } from '../store.js';
import {
  ARTIST_FIELD,
  CREDIT_NOTE_FIELD,
  SOURCE_FIELD,
  creditOps,
  creditsOf,
  sortFileTitle,
  type Credits,
} from './credits.js';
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
    /** FB-148: the batch's credits: who made the images, where they came from, a note. */
    artist: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
    source: z.string().trim().min(1).max(500).optional(),
    creditNote: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type ArtChoices = z.infer<typeof artChoicesSchema>;

/**
 * W5a.3 (ADR 0139): a batch's choices as recorded: the owner's (above), or an agent's, which may cite the owner's rulings
 * for an authority other than unreviewed (each must have what the image depicts in its scope; the revision checks it).
 */
export type BatchChoices = ArtChoices & { readonly rulings?: readonly string[] };

/**
 * W5a.3 (ADR 0139): one image an agent brings in, as wiki_image's `import` resolved it: data given in the conversation
 * (base64) or a public https address fetched through the guarded transport. `load` fetches or decodes it (and refuses
 * what is not an image, too large, or not public); only the host is ever kept of an address.
 */
export interface AgentSource {
  /** The image's name as the agent gave it (it names the new image), or null. */
  readonly name: string | null;
  /** The host it was fetched from; null for data given in the conversation. */
  readonly host: string | null;
  /** The artist and source as the agent was given them; null when none was known. */
  readonly credit: string | null;
  /** FB-148: the image's credits (its own, else the batch's; W5a.3's `credit` read into them). */
  readonly credits?: Credits;
  /** The image's bytes (data given in the conversation, or a public address). One of `load` or `toFile`. */
  readonly load?: () => Promise<Buffer>;
  /**
   * FB-072 (ADR 0149): a file that may be one image or a ZIP of images (a ChatGPT conversation file, or a prepared
   * upload), put at `path`: a file of the import's own, removed when the batch ends. A ZIP is read with the safe reader
   * the owner's import uses; each of its images is named from its file name, its folder kept for the report.
   */
  readonly toFile?: (path: string) => Promise<void>;
  /** FB-072: how the file is named in the report (its file name, or what it is). */
  readonly label?: string;
}

/** What the agent's batch records beside the images: who brought it in, and with which tool. */
export interface AgentBatch {
  readonly principalId?: string;
  readonly author: string;
  readonly tool?: string;
  /** The most bytes the batch may bring in, all its images together (WIKI_ART_IMPORT_MAX_BYTES). */
  readonly maxBytes: number;
  readonly name?: string;
}

/** Thrown by a source's `load`: a refusal with a stable code (the image is skipped, with the code and words). */
export interface SourceRefusal {
  readonly code?: string;
  readonly message: string;
}

export const UPLOAD_ID = /^au_[0-9a-z]{20}$/;

export interface ReceivedFile {
  readonly seq: number;
  readonly name: string;
  readonly bytes: number;
  readonly kind: 'zip' | 'image' | 'other';
}

/** W5a.3: where an agent's image came from (the host only; null for data) and its credit, when known. */
export interface Provenance {
  readonly host?: string | null;
  readonly credit?: string | null;
}

/**
 * FB-072 (ADR 0149): an image of an agent's ZIP: the folder it was in (null at the top level), and the outfit that
 * folder's name matches, among the outfits of what the batch depicts: suggested, never applied.
 */
export interface InFolder {
  readonly folder?: string | null;
  readonly suggestedOutfit?: { readonly outfit: string; readonly name: string };
}

export interface ArtReport {
  readonly files: number;
  readonly images: number;
  readonly created: ({
    image: string;
    name: string;
    file: string;
    sha?: string;
    /** FB-148: the artists recorded in its credits. */
    artists?: string[];
    /** FB-148: the artist the file's name gave (“drawn by …”), taken out of the title. */
    artistFromFileName?: string;
    /** FB-148: the title as the file's name had it, when something was taken off it. */
    fileTitle?: string;
  } & Provenance &
    InFolder)[];
  readonly held: ({
    file: string;
    image: string;
    name: string;
    applied: boolean;
    sha?: string;
  } & Provenance &
    InFolder)[];
  readonly duplicates: { file: string; sameAs: string }[];
  readonly skipped: { file: string; reason: string; code?: string }[];
  /** Files the wiki held once, whose image was since removed (a revert): not made again. */
  readonly removed: { file: string; image: string }[];
  /**
   * FB-140 (ADR 0162): files whose image waits in the bin: not made again (take it out of the bin instead). Absent in
   * reports made before.
   */
  readonly binned?: { file: string; image: string; name: string; goes: number }[];
  readonly revision: string | null;
  readonly convertMs: number;
  /** The batch's revision (phase 3: deduplication, the operations and the one owner revision), conversion excluded. */
  readonly recordMs?: number;
  readonly ms: number;
  readonly error?: string;
  /** W5a.3: the failure's stable code (TOO_LARGE, RULING_REQUIRED, …), when it has one. */
  readonly errorCode?: string;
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
  return replaceDashes(fileTitle(file)).out;
}

// Keep the original punctuation until the revision has recorded its replacements.
function fileTitle(file: string): string {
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
  readonly close?: () => void;
  readonly name: string;
  readonly read: () => Promise<Buffer>;
  /** W5a.3: an agent's image: its name for a new image, where it came from and its credit. */
  readonly imageName?: string | null;
  readonly host?: string | null;
  readonly credit?: string | null;
  /** FB-148: its credits, as the agent gave them (the owner's import takes the batch's). */
  readonly credits?: Credits;
  /** FB-148: its name is the file's (sorted out, never refused), not one the agent gave. */
  readonly fromFile?: boolean;
  /** FB-072: the ZIP folder it was in (null at the top level); absent for a loose image. */
  readonly folder?: string | null;
}

interface Progress {
  phase: 'fetching' | 'reading' | 'storing' | 'recording';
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

  private readonly pending = new Map<string, Promise<void>>();
  private readonly importing = new Set<string>();
  private async serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(id);
    let unlock!: () => void;
    const next = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    this.pending.set(id, next);
    try {
      await previous;
      if (this.importing.has(id)) throw new ArtImportError('BUSY', 'This upload is being imported.', 409);
      return await work();
    } finally {
      unlock();
      if (this.pending.get(id) === next) this.pending.delete(id);
    }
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
    return this.serial(id, async () => {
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
      const temp = join(dir, randomId() + '.tmp');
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
        await pipeline(body, counter, createWriteStream(temp, { mode: 0o600, flags: 'wx' }));
      } catch (e) {
        await rm(temp, { force: true });
        throw e;
      }
      const isZip = ZIP_MAGIC.every((b, i) => head[i] === b);
      const kind: ReceivedFile['kind'] = isZip
        ? 'zip'
        : sniffImageType(Uint8Array.from(head)) !== null
          ? 'image'
          : 'other';
      if (kind !== 'zip' && got > limits.maxFileBytes) {
        await rm(temp, { force: true });
        throw new ArtImportError(
          'TOO_LARGE',
          `${name} is ${got} bytes, more than one image may be (UPLOAD_MAX_BYTES, ${limits.maxFileBytes}).`,
          413,
        );
      }
      const file: ReceivedFile = { seq, name: name.slice(0, 300), bytes: got, kind };
      const next = [...files, file];
      const manifest = temp + '.json';
      try {
        await writeFile(manifest, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
        await rename(temp, path);
        await rename(manifest, join(dir, 'manifest.json'));
      } catch (e) {
        await Promise.all([manifest, temp, path].map((p) => rm(p, { force: true })));
        throw e;
      }
      return { upload: id, file, files: next.length, bytes: total + got };
    });
  }

  /** Removes an upload's received files (before or instead of importing them). */
  async discard(upload: string): Promise<void> {
    await this.serial(upload, () => rm(this.dirOf(upload), { recursive: true, force: true }));
  }

  /** Uploads left behind (a closed page) for more than a day are removed when a new one starts. */
  private async sweepOld(): Promise<void> {
    if (!existsSync(this.o.uploadDir)) return;
    const cutoff = this.now() - 24 * 3600_000;
    for (const d of await readdir(this.o.uploadDir)) {
      if (!UPLOAD_ID.test(d) && !AGENT_FILE.test(d)) continue;
      const p = join(this.o.uploadDir, d);
      try {
        if ((await stat(p)).mtimeMs < cutoff && !this.pending.has(d) && !this.importing.has(d))
          await rm(p, { recursive: true, force: true });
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
    return this.serial(upload, async () => {
      const files = await this.manifest(upload);
      if (!files.length) throw new ArtImportError('INVALID', 'Choose some files to import first.');
      const label =
        name?.trim().slice(0, 200) ||
        (files.length === 1 ? files[0]!.name : `${files.length} files`) +
          `, ${new Date(this.now()).toISOString().slice(0, 10)}`;
      const r = this.begin(svc, slug, label, choices, null, files.length, async () => {
        const skipped: ArtReport['skipped'] = [];
        return { ...(await this.entriesOf(upload, files, skipped)), skipped };
      });
      this.importing.add(upload);
      void r.done
        .finally(async () => {
          try {
            await rm(this.dirOf(upload), { recursive: true, force: true });
          } finally {
            this.importing.delete(upload);
          }
        })
        .catch(() => undefined);
      return { batch: r.batch };
    });
  }

  /**
   * W5a.3 (ADR 0139): an agent's import. The sources are fetched (or decoded) first, in the background, refusing the
   * whole batch past `maxBytes`; then each image is stored and recorded as the owner's import does, as ONE revision by
   * the agent (on Review, revertible), and the batch records the agent and each image's host and credit. Returns the
   * batch's uid at once and a promise of its end (the tool waits on it for a while, then hands the agent the batch to
   * follow with bridge_job_status).
   */
  startAgent(
    svc: WikiService,
    slug: string,
    sources: readonly AgentSource[],
    choices: BatchChoices,
    o: AgentBatch,
  ): { batch: string; done: Promise<void> } {
    if (this.busy)
      throw new ArtImportError(
        'BUSY',
        'Another art import is running: try again in a minute (bridge_job_status follows a batch you started).',
        409,
      );
    if (!sources.length) throw new ArtImportError('INVALID', 'Give at least one image to import.');
    const label =
      o.name?.trim().slice(0, 200) ||
      `${sources.length === 1 ? (sources[0]!.name ?? '1 image') : `${sources.length} images`} from an agent, ${new Date(this.now()).toISOString().slice(0, 10)}`;
    const files: string[] = [];
    const r = this.begin(svc, slug, label, choices, o, sources.length, async (uid) => {
      const prog = this.progress.get(uid)!;
      prog.phase = 'fetching';
      prog.total = sources.length;
      prog.done = 0;
      const skipped: ArtReport['skipped'] = [];
      const taken = new Set<string>();
      const entries: Entry[] = [];
      let total = 0;
      let unpacked = 0;
      const loaded = await mapLimit(
        sources.map((src, i) => ({ src, i })),
        Math.max(1, Math.min(4, this.o.concurrency())),
        async ({ src, i }) => {
          try {
            if (src.toFile) return { file: await this.fetchFile(src, files), src, i };
            return { bytes: await src.load!(), src, i };
          } catch (e) {
            const r = e as Partial<SourceRefusal>;
            return { error: { code: r.code, message: r.message ?? String(e) }, src, i };
          } finally {
            prog.done++;
          }
        },
      );
      for (const x of loaded) {
        const shown = uniqueName(
          x.src.label ??
            x.src.name ??
            (x.src.host ? `image ${x.i + 1} from ${x.src.host}` : `image ${x.i + 1}`),
          taken,
        );
        if ('error' in x && x.error) {
          skipped.push({
            file: shown,
            reason: x.error.message,
            ...(x.error.code ? { code: x.error.code } : {}),
          });
          continue;
        }
        if ('file' in x && x.file) {
          // FB-072 (ADR 0149): a file: one image, or a ZIP whose images are each an entry.
          const got = await this.fileEntries(x.file, x.src, shown, skipped);
          entries.push(...got.entries);
          total += got.loose;
          unpacked += got.unpacked;
          if (total > o.maxBytes) throw tooLargeAgent(o.maxBytes);
          continue;
        }
        const bytes = (x as { bytes: Buffer }).bytes;
        total += bytes.length;
        if (total > o.maxBytes) throw tooLargeAgent(o.maxBytes);
        entries.push({
          name: shown,
          read: () => Promise.resolve(bytes),
          imageName: x.src.name,
          host: x.src.host,
          credit: x.src.credit,
          ...(x.src.credits ? { credits: x.src.credits } : {}),
        });
      }
      return { entries, unpacked: total + unpacked, skipped };
    });
    void r.done.finally(() => Promise.all(files.map((f) => rm(f, { force: true }))).catch(() => undefined));
    return r;
  }

  /** FB-072 (ADR 0149): a source's file, put where the import keeps its own files (removed when the batch ends). */
  private async fetchFile(src: AgentSource, files: string[]): Promise<{ path: string; bytes: number }> {
    await mkdir(this.o.uploadDir, { recursive: true, mode: 0o700 });
    await this.sweepOld();
    const path = join(this.o.uploadDir, `af_${randomId()}`);
    files.push(path);
    await src.toFile!(path);
    return { path, bytes: (await stat(path)).size };
  }

  /**
   * FB-072 (ADR 0149): a fetched file as entries: one image (named as the agent named it, else from its file name), or
   * a ZIP's images (each named from its file name, its folder kept), read with the owner's import's safe reader and
   * limits. Anything else is skipped and listed.
   */
  private async fileEntries(
    f: { path: string; bytes: number },
    src: AgentSource,
    shown: string,
    skipped: ArtReport['skipped'],
  ): Promise<{ entries: Entry[]; loose: number; unpacked: number }> {
    const limits = this.o.limits();
    const head = Buffer.alloc(16);
    const fd = await open(f.path, 'r');
    try {
      await fd.read(head, 0, 16, 0);
    } finally {
      await fd.close();
    }
    if (ZIP_MAGIC.every((b, i) => head[i] === b)) {
      let listing;
      try {
        listing = await listArchive(f.path, f.bytes, {
          maxEntries: limits.maxEntries,
          maxUncompressedBytes: limits.maxTotalBytes,
          maxEntryBytes: limits.maxFileBytes,
          maxPixels: limits.maxPixels,
          maxFrames: limits.maxFrames,
        });
      } catch (e) {
        skipped.push({
          file: shown,
          reason: e instanceof ArchiveError ? e.message : 'The ZIP could not be read.',
          code: e instanceof ArchiveError ? e.code : 'ARCHIVE_INVALID',
        });
        return { entries: [], loose: 0, unpacked: 0 };
      }
      const entries: Entry[] = [];
      const reader = archiveReader(f.path, limits.maxEntries);
      for (const x of listing.entries) {
        const name = `${shown} › ${x.path}`;
        if (x.refused || !x.sha256) {
          skipped.push({
            file: name,
            reason: x.refused?.message ?? 'Not an image.',
            ...(x.refused ? { code: x.refused.code } : {}),
          });
          continue;
        }
        const want = { seq: x.seq, path: x.path, sha256: x.sha256 };
        const slash = x.path.lastIndexOf('/');
        entries.push({
          name,
          close: reader.close,
          read: () => reader.read(want, limits.maxFileBytes),
          imageName: fileTitle(x.path),
          fromFile: true,
          host: null,
          credit: src.credit,
          ...(src.credits ? { credits: src.credits } : {}),
          folder: slash > 0 ? x.path.slice(0, slash) : null,
        });
      }
      return { entries, loose: 0, unpacked: listing.uncompressedBytes };
    }
    if (sniffImageType(Uint8Array.from(head)) === null) {
      skipped.push({
        file: shown,
        reason: 'Not an image (PNG, JPEG, GIF or WebP) or a ZIP of images.',
        code: 'UPLOAD_NOT_AN_IMAGE',
      });
      return { entries: [], loose: 0, unpacked: 0 };
    }
    if (f.bytes > limits.maxFileBytes) {
      skipped.push({
        file: shown,
        reason: `It is ${f.bytes} bytes, more than one image may be (UPLOAD_MAX_BYTES, ${limits.maxFileBytes}).`,
        code: 'UPLOAD_TOO_LARGE',
      });
      return { entries: [], loose: 0, unpacked: 0 };
    }
    const bytes = await readFile(f.path);
    return {
      entries: [
        {
          name: shown,
          read: () => Promise.resolve(bytes),
          imageName: src.name ?? fileTitle(src.label ?? shown),
          ...(src.name ? {} : { fromFile: true }),
          host: null,
          credit: src.credit,
          ...(src.credits ? { credits: src.credits } : {}),
        },
      ],
      loose: bytes.length,
      unpacked: 0,
    };
  }

  /**
   * The batch row, its progress and its run in the background (shared by the owner's import and an agent's). Its
   * callers are async, so what it throws reaches theirs as a rejection.
   */
  private begin(
    svc: WikiService,
    slug: string,
    label: string,
    choices: BatchChoices,
    agent: AgentBatch | null,
    count: number,
    gather: (uid: string) => Promise<{ entries: Entry[]; unpacked: number; skipped: ArtReport['skipped'] }>,
  ): { batch: string; done: Promise<void> } {
    const w = svc.wiki(slug);
    // The choices name entities of this wiki: checked now, so a mistake is said before anything is stored.
    for (const u of [...(choices.depicts ?? []), ...(choices.outfit ? [choices.outfit] : [])]) {
      const e = svc.store.follow(svc.store.entity(u));
      if (e.wiki_id !== w.id || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${u}.`);
    }
    if (choices.outfit && svc.store.entity(choices.outfit).type_key !== 'outfit')
      throw new WikiError('INVALID', `${svc.store.entity(choices.outfit).display_name} is not an outfit.`);
    const uid = `ib_${randomBytes(8).toString('hex')}`;
    svc.db
      .transaction(() => {
        if (
          this.busy ||
          svc.db
            .prepare(
              "SELECT 1 FROM image_batches WHERE wiki_id=? AND source='upload' AND state='running' LIMIT 1",
            )
            .get(w.id)
        )
          throw new ArtImportError('BUSY', 'An import is running: wait for it to finish.', 409);
        svc.db
          .prepare(
            `INSERT INTO image_batches (uid, wiki_id, name, source, choices, state, job_id, created_at, author)
         VALUES (?, ?, ?, 'upload', ?, 'running', ?, ?, ?)`,
          )
          .run(
            uid,
            w.id,
            label,
            JSON.stringify(choices),
            `wiki-art:${uid}`,
            this.now(),
            agent?.author ?? null,
          );
      })
      .immediate();
    const scope = new RevisionScope(svc.store);
    scope.add('batches', uid);
    for (const entity of choices.depicts ?? []) scope.add('entities', entity);
    scope.add('entities', choices.outfit);
    wikiChanged({ wiki: slug, change: 'images', scope: { ...scope.result } });
    this.progress.set(uid, { phase: 'reading', done: 0, total: count });
    // Only wake a visible progress read, never re-list the gallery for
    // each file. The batch remains a single, reversible revision.
    let previous = '';
    const tick = setInterval(() => {
      const p = this.progress.get(uid);
      if (!p) return;
      const next = p.phase + '/' + p.done + '/' + p.total;
      if (next === previous) return;
      previous = next;
      wikiChanged({ wiki: slug, change: 'images', scope: { progress: [uid] } });
    }, 1000);
    const done = (async () => {
      const started = this.now();
      const g = await gather(uid);
      await this.run(svc, slug, uid, label, count, g.entries, g.unpacked, g.skipped, choices, agent, started);
    })()
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        const code = e instanceof ArtImportError || e instanceof WikiError ? e.code : undefined;
        this.finish(svc, uid, 'failed', {
          ...emptyReport(count),
          error: message,
          ...(code ? { errorCode: code } : {}),
        });
      })
      .finally(() => {
        clearInterval(tick);
        this.progress.delete(uid);
        scope.tryRead(() => {
          const rows = svc.db
            .prepare<[string], { uid: string }>(
              `SELECT e.uid FROM image_batch_items i
            JOIN image_batches b ON i.batch_id=b.id JOIN entities e ON e.id=i.image_id WHERE b.uid=? LIMIT 501`,
            )
            .all(uid);
          for (const row of rows) scope.add('images', row.uid);
        });
        wikiChanged({ wiki: slug, change: 'images', scope: scope.result });
      });
    this.o.track?.(`wiki art import ${uid}`, done);
    return { batch: uid, done };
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
          author: string | null;
        }
      >(
        'SELECT uid, name, source, choices, state, report, created_at, finished_at, author FROM image_batches WHERE uid = ? AND wiki_id = ?',
      )
      .get(batch, w.id);
    if (!b) throw new WikiError('NOT_FOUND', `No batch ${batch}.`);
    return {
      uid: b.uid,
      name: b.name,
      source: b.source,
      choices: JSON.parse(b.choices) as BatchChoices,
      // W5a.3: who imported it (null: the owner; an agent's revision author otherwise).
      author: b.author,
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

  /** The owner's upload as entries: each loose image, and each image of each ZIP (anything else skipped, listed). */
  private async entriesOf(
    upload: string,
    files: readonly ReceivedFile[],
    skipped: ArtReport['skipped'],
  ): Promise<{ entries: Entry[]; unpacked: number }> {
    const limits = this.o.limits();
    const dir = this.dirOf(upload);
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
      const reader = archiveReader(path, limits.maxEntries);
      for (const x of listing.entries) {
        const shown = `${f.name} › ${x.path}`;
        if (x.refused || !x.sha256) {
          skipped.push({ file: shown, reason: x.refused?.message ?? 'Not an image.' });
          continue;
        }
        const want = { seq: x.seq, path: x.path, sha256: x.sha256 };
        entries.push({
          name: shown,
          close: reader.close,
          read: () => reader.read(want, limits.maxFileBytes),
        });
      }
    }
    return { entries, unpacked };
  }

  private async run(
    svc: WikiService,
    slug: string,
    uid: string,
    label: string,
    files: number,
    entries: readonly Entry[],
    unpacked: number,
    skipped: ArtReport['skipped'],
    choices: BatchChoices,
    agent: AgentBatch | null,
    started: number,
  ): Promise<void> {
    const limits = this.o.limits();
    const prog = this.progress.get(uid)!;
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
        return { name: e.name, sha: s.sha256, entry: e };
      } catch (err) {
        skipped.push({
          file: e.name,
          reason:
            err instanceof ImageError || err instanceof ArchiveError
              ? err.message
              : err instanceof Error
                ? err.message
                : String(err),
          ...(err instanceof ImageError ? { code: 'UPLOAD_NOT_AN_IMAGE' } : {}),
        });
        return null;
      } finally {
        prog.done++;
      }
    }).finally(() => {
      for (const e of entries) e.close?.();
    });
    // 3. One revision for the batch: the owner's, or (W5a.3) the agent's.
    prog.phase = 'recording';
    const recording = performance.now();
    const w = svc.wiki(slug);
    const bySha = new Map<string, string[]>();
    const entryOf = new Map<string, Entry>();
    for (const s of stored)
      if (s) {
        bySha.set(s.sha, [...(bySha.get(s.sha) ?? []), s.name]);
        entryOf.set(s.name, s.entry);
      }
    // W5a.3: an agent's image says where it came from (the host only) and its credit, when known.
    const provenance = (file: string): Provenance & InFolder => {
      const e = entryOf.get(file);
      if (!agent || !e) return {};
      // FB-072 (ADR 0149): a ZIP's image says its folder, and the outfit the folder's name suggests (never applied).
      const outfit = e.folder ? suggest(e.folder) : null;
      return {
        host: e.host ?? null,
        credit: e.credit ?? null,
        ...(e.folder !== undefined ? { folder: e.folder } : {}),
        ...(outfit ? { suggestedOutfit: outfit } : {}),
      };
    };
    const suggest =
      agent && !choices.outfit && choices.depicts?.length ? outfitByFolder(svc, choices.depicts) : () => null;
    const created: ArtReport['created'] = [];
    const held: ArtReport['held'] = [];
    const duplicates: ArtReport['duplicates'] = [];
    const removed: ArtReport['removed'] = [];
    const binned: NonNullable<ArtReport['binned']> = [];
    const ops: unknown[] = [];
    const fresh: { sha: string; uid: string; file: string }[] = [];
    const heldIds: { id: number; file: string }[] = [];
    const rulings = agent ? (choices.rulings ?? []) : [];
    // FB-148: what a file's name may not keep in a title: the artists recorded anywhere, unless a depicted name.
    const wikiArtists = svc.db
      .prepare<[number], { t: string }>(
        `SELECT DISTINCT f.value_text AS t FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE f.wiki_id = ? AND f.property = 'artist' AND f.deleted = 0 AND e.deleted = 0 AND f.value_text IS NOT NULL`,
      )
      .all(w.id)
      .map((r) => r.t);
    const depictedNames = (choices.depicts ?? []).flatMap((d) =>
      svc.db
        .prepare<[string], { t: string }>(
          `SELECT f.value_text AS t FROM facts f JOIN entities e ON e.id = f.subject_id
            WHERE e.uid = ? AND f.property IN ('name', 'alias') AND f.deleted = 0 AND f.value_text IS NOT NULL`,
        )
        .all(d)
        .map((r) => r.t),
    );
    // A wiki whose image type has not had its credits yet (the start-up pass gives them) records none.
    const imageFields = new Set(svc.store.typeDef(w.id, 'image')?.fields.map((f) => f.key) ?? []);
    const fit = (c: Credits): Credits => ({
      artists: imageFields.has(ARTIST_FIELD) ? c.artists : [],
      source: imageFields.has(SOURCE_FIELD) ? c.source : null,
      creditNote: imageFields.has(CREDIT_NOTE_FIELD) ? c.creditNote : null,
    });
    const batchCredits = fit(creditsOf(choices));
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
        // FB-140 (ADR 0162): an image waiting in the bin is said to be there, and no second image is made.
        const bin = binnedRow(svc.db, had.id);
        if (bin) binned.push({ file: first, image: had.uid, name: had.name, goes: bin.due_at });
        else removed.push({ file: first, image: had.uid });
        continue;
      }
      if (had) {
        held.push({
          file: first,
          image: had.uid,
          name: had.name,
          applied: choices.alsoHeld === true,
          sha,
          ...provenance(first),
        });
        heldIds.push({ id: had.id, file: first });
        continue;
      }
      const ref = `$img${k++}`;
      // FB-140 (ADR 0162): the same picture imported after it was deleted for good is a new image in the ordinary way;
      // a uid is never reused, so its uid is the next of the file's.
      let generation = 1;
      const uidFor = (n: number) =>
        n === 1 ? imageEntityUid(slug, sha) : derivedUid('e', `${slug}|image:${sha}|${n}`);
      while (svc.db.prepare('SELECT 1 FROM entities WHERE uid = ?').get(uidFor(generation))) generation++;
      const entity = uidFor(generation);
      const entry = entryOf.get(first);
      const given = entry?.imageName?.trim();
      let credits = entry?.credits ? fit(entry.credits) : batchCredits;
      let imageName = given ? given.slice(0, 200) : fileTitle(first.split(' › ').pop() ?? first);
      // FB-148: a file's name is sorted out, never refused: “drawn by <artist> <32 hex>” becomes the artist (unless
      // the call gave one), and the title is what is left. A name the agent gave is the agent's: refused if it holds
      // the artist (the revision says so in words).
      let fromName: { artist?: string; title: string } | null = null;
      if (!given || entry?.fromFile) {
        const sorted = sortFileTitle(imageName, {
          own: credits.artists,
          wiki: wikiArtists,
          depicted: depictedNames,
        });
        if (sorted.changed || sorted.artist) {
          fromName = {
            title: imageName,
            ...(sorted.artist && !credits.artists.length ? { artist: sorted.artist } : {}),
          };
          if (fromName.artist) credits = fit({ ...credits, artists: [fromName.artist] });
          imageName = sorted.title;
        }
      }
      ops.push({
        op: 'create_entity',
        ref,
        type: 'image',
        name: imageName,
        uid: entity,
        nameUid: derivedUid('f', `${slug}|name:image:${sha}${generation === 1 ? '' : `|${generation}`}`),
        // A picture's name is a caption, not an identity: “Elsa 01” and “Elsa 02”, or two “portrait.png” in different
        // folders, are different images, so the near-duplicate name check (meant for people and places) stands aside.
        distinct: true,
      });
      ops.push(
        ...newImageOps(ref, choices, choices.period ? periodFact(svc, w.id, choices.period) : null, rulings),
        ...creditOps(ref, credits),
      );
      fresh.push({ sha, uid: entity, file: first });
      created.push({
        image: entity,
        name: replaceDashes(imageName).out,
        file: first,
        sha,
        ...provenance(first),
        ...(credits.artists.length ? { artists: [...credits.artists] } : {}),
        ...(fromName?.artist ? { artistFromFileName: fromName.artist } : {}),
        ...(fromName ? { fileTitle: fromName.title } : {}),
      });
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
            // FB-148: a file the wiki already holds keeps its credits unless alsoHeld is given.
            ...(batchCredits.artists.length ? { artist: { add: [...batchCredits.artists] } } : {}),
            ...(batchCredits.source ? { source: batchCredits.source } : {}),
            ...(batchCredits.creditNote ? { creditNote: batchCredits.creditNote } : {}),
          },
          undefined,
          agent ? { rulings } : undefined,
        ),
      );
    let revision: string | null = null;
    const now = this.now();
    // FB-140 (ADR 0162): a picture deleted for good and imported again is held again: off the list of deleted images,
    // before the new images are recorded. A failure here records nothing; a failure after it leaves a `deleted` row
    // whose file has no record, which the next start puts back on the list (reconcileDeleted). Never the other way
    // round, where a live image would stand on the list and the next start would delete it.
    if (fresh.length)
      unlistDeleted(
        this.o.imageDir,
        fresh.map((f) => f.sha),
      );
    svc.db.transaction(() => {
      if (ops.length) {
        const parts = [
          created.length ? `${created.length} new image${created.length === 1 ? '' : 's'}` : null,
          choices.alsoHeld && heldIds.length ? `choices applied to ${heldIds.length} already held` : null,
        ].filter(Boolean);
        revision = svc.edit(
          slug,
          {
            author: agent?.author ?? OWNER_AUTHOR,
            ...(agent?.principalId ? { principalId: agent.principalId } : {}),
            ...(agent?.tool ? { tool: agent.tool } : {}),
            summary: `Art import “${label}”: ${parts.join('; ') || 'no change'}`,
          },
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
        `INSERT INTO image_batch_items (batch_id, image_id, file_name, held, source_host, credit) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      );
      const meta = (file: string) => {
        const p = provenance(file);
        return [p.host ?? null, p.credit ?? null] as const;
      };
      for (const f of fresh) {
        const e = svc.store.entity(f.uid);
        img.run(e.id, w.id, f.sha);
        member.run(b.id, e.id, f.file, 0, ...meta(f.file));
      }
      for (const h of heldIds) member.run(b.id, h.id, h.file, 1, ...meta(h.file));
      this.finish(svc, uid, 'done', {
        files,
        images: entries.length,
        created,
        held,
        duplicates,
        skipped,
        removed,
        ...(binned.length ? { binned } : {}),
        revision,
        convertMs,
        recordMs: Math.round(performance.now() - recording),
        ms: now - started,
      });
    })();
  }
}

/**
 * The facts a new image of the batch starts with: the batch's choices. W5a.3: an agent's authority other than
 * unreviewed cites its rulings and comes after what the image depicts, so the revision checks the rulings against it.
 */
function newImageOps(
  ref: string,
  c: ArtChoices,
  period: Record<string, unknown> | null,
  rulings: readonly string[] = [],
): unknown[] {
  const authority = c.authority ?? 'unreviewed';
  const cites = rulings.length > 0 && authority !== 'unreviewed';
  const first = {
    op: 'set_fact',
    subject: ref,
    property: 'authority',
    value: { enum: authority },
    ...(cites ? { rulings: [...rulings] } : {}),
  };
  return [
    ...(cites ? [] : [first]),
    ...(c.depicts ?? []).map((d) => ({
      op: 'set_fact',
      subject: ref,
      property: 'depicts',
      value: { entity: d },
    })),
    ...(c.outfit ? [{ op: 'set_fact', subject: ref, property: 'outfit', value: { entity: c.outfit } }] : []),
    ...(period ? [{ op: 'set_fact', subject: ref, property: 'period', ...period }] : []),
    ...(cites ? [first] : []),
  ];
}

/** The words of a folder's or an outfit's name, compared without case, separators or spacing. */
const folderWords = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[_\-.+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('en-GB');

/**
 * FB-072 (ADR 0149): the outfit a ZIP folder's name suggests: one worn by what the batch depicts (or its person or its
 * lives) whose name or an alias matches the folder's last part. Suggested in the report, never applied.
 */
export function outfitByFolder(
  svc: WikiService,
  depicts: readonly string[],
): (folder: string) => { outfit: string; name: string } | null {
  const family = new Set<number>();
  for (const u of depicts) {
    const d = svc.store.follow(svc.store.entity(u));
    family.add(d.id);
    if (d.person_id !== null) family.add(d.person_id);
    for (const l of svc.db
      .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
      .all(d.person_id ?? d.id))
      family.add(l.id);
  }
  const byWords = new Map<string, { outfit: string; name: string } | null>();
  const add = (words: string, o: { outfit: string; name: string }) => {
    if (!words) return;
    const had = byWords.get(words);
    // Two outfits answering to the same words suggest neither.
    byWords.set(words, had === undefined || had?.outfit === o.outfit ? o : null);
  };
  for (const wearer of family)
    for (const o of svc.db
      .prepare<[number], { id: number; uid: string; name: string }>(
        `SELECT DISTINCT o.id, o.uid, o.display_name AS name FROM facts f JOIN entities o ON o.id = f.subject_id
          WHERE f.property = 'worn_by' AND f.deleted = 0 AND f.value_entity = ? AND o.deleted = 0 AND o.type_key = 'outfit'`,
      )
      .all(wearer)) {
      const shown = { outfit: o.uid, name: o.name };
      add(folderWords(o.name), shown);
      for (const a of svc.db
        .prepare<[number], { value_text: string | null }>(
          "SELECT value_text FROM facts WHERE subject_id = ? AND property = 'alias' AND deleted = 0",
        )
        .all(o.id))
        if (a.value_text) add(folderWords(a.value_text), shown);
    }
  return (folder) => byWords.get(folderWords(folder.split('/').filter(Boolean).pop() ?? '')) ?? null;
}

/** A name not yet taken in this batch (`portrait`, `portrait (2)`, …). */
function uniqueName(name: string, taken: Set<string>): string {
  const base = name.trim().slice(0, 200) || 'image';
  let n = base;
  for (let i = 2; taken.has(n); i++) n = `${base} (${i})`;
  taken.add(n);
  return n;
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

const tooLargeAgent = (max: number) =>
  new ArtImportError(
    'TOO_LARGE',
    `The images come to more than ${max} bytes in all (WIKI_ART_IMPORT_MAX_BYTES): nothing was imported. Import them in smaller calls.`,
    413,
  );

/** FB-072 (ADR 0149): an agent's fetched file, waiting in the upload folder while its batch runs. */
const AGENT_FILE = /^af_[0-9a-z]{20}$/;

const tooLarge = (l: ArtImportLimits) =>
  `A batch is at most ${l.maxTotalBytes} bytes in all (IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES): import the rest as another batch.`;

const randomId = () => {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  return Array.from(randomBytes(20), (b) => alphabet[b % 36]).join('');
};

/** The fingerprint of bytes (for tests and the report). */
export const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
