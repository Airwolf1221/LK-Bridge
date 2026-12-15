/**
 * W2b (ADR 0108): the import's image pass. It runs before the content pass, so a document's image blocks are written
 * pointing at the wiki's own file and never carry a LegendKeeper address into the wiki's history.
 *
 * 1. Every image is listed from the design's three sources (migration C) and the sidebars: the asset library, images in
 *    documents, the base images of maps, and sidebar images. Two addresses of one asset are one image.
 * 2. Its bytes come from the snapshot store first (the snapshots already hold them). Only an image no snapshot holds is
 *    fetched, through the injected fetcher (the running bridge's governed snapshot fetcher, paced and budgeted like
 *    every other read); without one it stays `missing`, listed, for the running bridge to fetch.
 * 3. It is stored once (src/wiki/images/store.ts): converted to WebP at quality 90 once, or a WebP kept byte for byte.
 *    Source bytes stored before are not converted again, and a re-run with nothing new reads no bytes at all.
 * 4. Each stored file is one image entity per wiki, with facts: what it depicts (an image on a Character Art page
 *    depicts the page's entity; on a relationship page, the relationship and both participants), its authority
 *    (Unreviewed, unless an owner's ruling approved its collection: never inferred from where it sits), and its period
 *    (a Character Art page's "Visual State / Period", the text kept, a date only where the whole text reads cleanly).
 * 5. Where each LegendKeeper image came from is recorded by asset id or by a fingerprint of its address, never by the
 *    address itself (`image_lk`).
 */
import { createHash } from 'node:crypto';
import type { SnapshotSource } from '../../audits/reader.js';
import type { DateSpec } from '../dates.js';
import { newUid } from '../ids.js';
import { ImageError, mapLimit, type WikiImageFiles } from '../images/store.js';
import type { WikiService } from '../service.js';
import { derivedUid, type LocalImageOf } from './blocks.js';
import type { World } from './source.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    isObj(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  );
}

export type ImageOrigin = 'library' | 'document' | 'map' | 'sidebar' | 'page';

export const AUTHORITIES = ['approved_reference', 'alternative', 'mood', 'retired', 'unreviewed'] as const;
export type Authority = (typeof AUTHORITIES)[number];

/** What the import knows of a page, for its images' facts. */
export interface ImagePageInfo {
  /** The page's name (for the report). */
  readonly name: string;
  /** The entities its images depict (empty: the import does not say). */
  readonly depicts: readonly string[];
  /** The page's "Visual State / Period", with its date where the whole text reads as one. */
  readonly period: { readonly text: string; readonly date: DateSpec | null } | null;
}

/**
 * An owner's ruling approving a collection's authority (ruling_instructions, kind `image_authority`): per entity
 * (`depicts`) or, since W2b.1 (ADR 0109), per page type (`pages`: the pages of its Reference Type and lifecycle).
 */
export interface AuthorityRuling {
  readonly key: string;
  readonly rulingUid: string;
  /** The per-entity form: the depicted entity's uid (null for a page-type ruling). */
  readonly depicts: string | null;
  /** The page-type form: the ids of the pages it covers (null for a per-entity ruling). */
  readonly pages: readonly string[] | null;
  /** LegendKeeper document ids or page ids the collection is limited to (empty: all of the entity's images). */
  readonly within: readonly string[];
  /** LegendKeeper asset ids the collection is limited to (empty: any). */
  readonly assets: readonly string[];
  readonly authority: Exclude<Authority, 'unreviewed'>;
  readonly decidedOn: string;
}

export interface ImagePassOptions {
  readonly svc: WikiService;
  readonly wiki: string;
  readonly author: string;
  readonly importVersion: string;
  readonly world: World;
  readonly source: SnapshotSource;
  readonly files: WikiImageFiles;
  readonly concurrency: number;
  /** The governed fetch of an image no snapshot holds (the running bridge's); absent: such an image stays missing. */
  readonly fetch?: (url: string) => Promise<Uint8Array | null>;
  /**
   * A change run's pages: only an image on one of them is fetched (a sync re-imports a few pages, and must not spend
   * the budget again on every image still missing elsewhere: those wait for their own page's change or the owner's run).
   */
  readonly fetchOnly?: ReadonlySet<string>;
  readonly pageInfo: (pageId: string) => ImagePageInfo | null;
  readonly rulings: readonly AuthorityRuling[];
  /** Plan and compare only: read and count, store and write nothing. */
  readonly dryRun?: boolean;
  readonly log?: (m: string) => void;
  /** OPS1 (ADR 0111): the images settled so far (held, fetched, missing or refused) of those the pass holds. */
  readonly progress?: (done: number, total: number) => void;
}

export interface ImagesReport {
  /** LegendKeeper images listed, by where they appear (an image in two places counts in each). */
  listed: { total: number; library: number; document: number; map: number; sidebar: number; page: number };
  /** Of those: held locally, still missing, refused (not an image the wiki takes). */
  local: number;
  missing: { ref: string; asset: string | null; pages: string[]; why: string }[];
  refused: { ref: string; asset: string | null; pages: string[]; why: string }[];
  /** Where the bytes came from this run. */
  bytes: { fromSnapshots: number; fetched: number; reused: number };
  /** Stored files: new this run, converted, kept byte for byte (WebP), and two assets sharing one file. */
  files: { total: number; written: number; converted: number; webpPassthrough: number; shared: number };
  entities: { total: number; created: number; updated: number; unchanged: number };
  depicts: { images: number; facts: number; none: number };
  authority: {
    unreviewed: number;
    ruled: number;
    rulingsUsed: string[];
    /**
     * W2b.1: each ruling, with the images it covers, those whose authority it decided (a per-entity ruling beats a
     * page-type one), and for a page-type ruling the pages of its class.
     */
    byRuling: {
      key: string;
      form: 'entity' | 'page_type';
      pages: number | null;
      covers: number;
      decides: number;
    }[];
  };
  period: { images: number; dated: number; undated: { page: string; text: string }[] };
  ms: { total: number; converting: number };
}

export const emptyImagesReport = (): ImagesReport => ({
  listed: { total: 0, library: 0, document: 0, map: 0, sidebar: 0, page: 0 },
  local: 0,
  missing: [],
  refused: [],
  bytes: { fromSnapshots: 0, fetched: 0, reused: 0 },
  files: { total: 0, written: 0, converted: 0, webpPassthrough: 0, shared: 0 },
  entities: { total: 0, created: 0, updated: 0, unchanged: 0 },
  depicts: { images: 0, facts: 0, none: 0 },
  authority: { unreviewed: 0, ruled: 0, rulingsUsed: [], byRuling: [] },
  period: { images: 0, dated: 0, undated: [] },
  ms: { total: 0, converting: 0 },
});

/** The record key of a LegendKeeper image: its asset id, else a fingerprint of its address (never the address). */
export const lkRefOf = (url: string, assetId: string | null): string =>
  assetId ? `asset:${assetId}` : `url:${sha(url)}`;

/** The image entity of a stored file in a wiki. */
export const imageEntityUid = (wiki: string, fileSha: string): string =>
  derivedUid('e', `${wiki}|image:${fileSha}`);

interface Ref {
  readonly lkRef: string;
  readonly urls: Set<string>;
  assetId: string | null;
  snapshotSha: string | null;
  readonly origins: Set<ImageOrigin>;
  readonly pages: Set<string>;
  /** LegendKeeper documents (and pages) it appears in, for an owner's ruling's `within`. */
  readonly within: Set<string>;
  readonly names: string[];
  file?: string;
  state?: 'local' | 'missing' | 'refused';
  why?: string;
  sourceSha?: string | null;
}

/** Every string in a piece that is one of `wanted`, with the image block's alt and title where it is one. */
function urlsIn(piece: unknown, wanted: ReadonlySet<string>, out: Map<string, string[]>): void {
  const walk = (v: unknown, depth: number): void => {
    if (depth > 200) return;
    if (typeof v === 'string') {
      if (wanted.has(v) && !out.has(v)) out.set(v, []);
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    if (!isObj(v)) return;
    const url = str(v.url) ?? str(v.src);
    if (url && wanted.has(url)) {
      const names = out.get(url) ?? [];
      for (const n of [str(v.title), str(v.alt), str(v.name)])
        if (n && n.trim() && !names.includes(n.trim())) names.push(n.trim());
      out.set(url, names);
    }
    for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(piece, 0);
}

export class ImagePass {
  readonly report = emptyImagesReport();
  private readonly refs = new Map<string, Ref>();
  private readonly byUrl = new Map<string, Ref>();
  private readonly local = new Map<string, { file: string; image: string }>();

  constructor(private readonly o: ImagePassOptions) {}

  /** The wiki's copy of an image address, for the content pass. */
  readonly localOf: LocalImageOf = (url) => this.local.get(url) ?? null;

  async run(): Promise<ImagesReport> {
    const t0 = Date.now();
    await this.list();
    await this.store();
    if (!this.o.dryRun) this.writeEntities();
    else
      for (const r of this.refs.values())
        if (r.state === 'local' && r.file)
          for (const u of r.urls)
            this.local.set(u, { file: r.file, image: imageEntityUid(this.o.wiki, r.file) });
    this.report.ms.total = Date.now() - t0;
    return this.report;
  }

  // ------------------------------------------------------------------------------------------------ listing

  private refFor(url: string): Ref {
    const known = this.byUrl.get(url);
    if (known) return known;
    const img = this.o.world.images.get(url);
    const assetId = img?.assetId ?? this.o.world.assets.get(url) ?? null;
    const key = lkRefOf(url, assetId);
    let r = this.refs.get(key);
    if (!r) {
      r = {
        lkRef: key,
        urls: new Set(),
        assetId,
        snapshotSha: null,
        origins: new Set(),
        pages: new Set(),
        within: new Set(),
        names: [],
      };
      this.refs.set(key, r);
    }
    r.urls.add(url);
    r.snapshotSha = r.snapshotSha ?? img?.sha256 ?? null;
    this.byUrl.set(url, r);
    return r;
  }

  private async list() {
    const { world, source } = this.o;
    for (const w of world.pages.values()) {
      if (w.images.size === 0) continue;
      const found = new Set<string>();
      const note = (urls: Map<string, string[]>, origin: ImageOrigin, within: string | null) => {
        for (const [u, names] of urls) {
          const r = this.refFor(u);
          r.origins.add(origin);
          r.pages.add(w.id);
          r.within.add(w.id);
          if (within) r.within.add(within);
          for (const n of names) if (!r.names.includes(n)) r.names.push(n);
          found.add(u);
        }
      };
      if (w.sidebarSha) {
        const m = new Map<string, string[]>();
        urlsIn(await source.piece(w.sidebarSha), w.images, m);
        note(m, 'sidebar', null);
      }
      for (const d of w.docs.values()) {
        const piece = await source.piece(d.sha256);
        const m = new Map<string, string[]>();
        if (d.type === 'map') {
          const settings = isObj(piece) && isObj(piece.settings) ? piece.settings : {};
          urlsIn(settings.mapImage, w.images, m);
          note(m, 'map', d.id);
          const rest = new Map<string, string[]>();
          urlsIn(piece, w.images, rest);
          for (const u of m.keys()) rest.delete(u);
          note(rest, 'map', d.id);
        } else {
          urlsIn(piece, w.images, m);
          note(m, 'document', d.id);
        }
      }
      if (w.resourceSha) {
        const m = new Map<string, string[]>();
        urlsIn(await source.piece(w.resourceSha), w.images, m);
        for (const u of found) m.delete(u);
        note(m, 'page', null);
      }
      // An address the page's entry names that no piece holds now (a piece missing from the store): still listed.
      const rest = new Map<string, string[]>();
      for (const u of w.images) if (!found.has(u)) rest.set(u, []);
      note(rest, 'page', null);
    }
    // The asset library, with each asset's name.
    const names = new Map<string, string>();
    if (world.libraryPiece) {
      const lib = await source.piece(world.libraryPiece);
      for (const a of isObj(lib) && Array.isArray(lib.assets) ? (lib.assets as unknown[]) : [])
        if (isObj(a) && str(a.url) && str(a.name)) names.set(str(a.url)!, str(a.name)!);
    }
    for (const u of world.library) {
      const r = this.refFor(u);
      r.origins.add('library');
      const n = names.get(u);
      if (n && !r.names.includes(n)) r.names.unshift(n);
    }
    for (const r of this.refs.values()) {
      this.report.listed.total++;
      for (const o of r.origins) this.report.listed[o]++;
    }
  }

  // ------------------------------------------------------------------------------------------------ bytes and files

  private async store() {
    const { svc } = this.o;
    const w = this.wikiId();
    const prior = new Map<string, { state: string; source_sha256: string | null; file: string | null }>();
    if (w !== null)
      for (const r of svc.db
        .prepare(
          `SELECT l.lk_ref, l.state, l.source_sha256, i.file_sha256 AS file FROM image_lk l
             LEFT JOIN images i ON i.entity_id = l.entity_id WHERE l.wiki_id = ?`,
        )
        .all(w) as { lk_ref: string; state: string; source_sha256: string | null; file: string | null }[])
        prior.set(r.lk_ref, r);
    const list = [...this.refs.values()];
    let done = 0;
    // Two images with the same bytes are read and converted once: the first of each set of bytes goes first, the rest
    // then find its file.
    const firstOf = new Set<string>();
    const firsts: Ref[] = [];
    const rest: Ref[] = [];
    for (const r of list) {
      if (r.snapshotSha && firstOf.has(r.snapshotSha)) rest.push(r);
      else {
        if (r.snapshotSha) firstOf.add(r.snapshotSha);
        firsts.push(r);
      }
    }
    this.o.progress?.(0, list.length);
    for (const batch of [firsts, rest])
      await mapLimit(batch, Math.max(1, this.o.concurrency), async (r) => {
        await this.storeOne(r, prior.get(r.lkRef));
        if (++done % 100 === 0) this.o.log?.(`… ${done} of ${list.length} images`);
        this.o.progress?.(done, list.length);
      });
    const shared = new Map<string, number>();
    for (const r of list) {
      if (r.state === 'local') {
        this.report.local++;
        shared.set(r.file!, (shared.get(r.file!) ?? 0) + 1);
      } else {
        const entry = {
          ref: r.lkRef,
          asset: r.assetId,
          pages: [...r.pages]
            .map((p) => this.o.pageInfo(p)?.name ?? this.o.world.pages.get(p)?.name ?? p)
            .sort(),
          why: r.why ?? '',
        };
        (r.state === 'refused' ? this.report.refused : this.report.missing).push(entry);
      }
    }
    this.report.files.total = shared.size;
    this.report.files.shared = [...shared.values()].filter((n) => n > 1).length;
  }

  private async storeOne(
    r: Ref,
    had: { state: string; source_sha256: string | null; file: string | null } | undefined,
  ): Promise<void> {
    const { files, source } = this.o;
    // Held before, from the same bytes (or fetched before, with no snapshot copy since): nothing to read.
    if (
      had?.state === 'local' &&
      had.file &&
      (r.snapshotSha === null || had.source_sha256 === r.snapshotSha) &&
      files.present(had.file)
    ) {
      r.state = 'local';
      r.file = had.file;
      r.sourceSha = had.source_sha256;
      this.report.bytes.reused++;
      return;
    }
    if (this.o.dryRun) {
      // A check reads no bytes and stores nothing: an image not held yet is reported as such.
      r.state = 'missing';
      r.why = 'not held by the wiki yet (a check stores nothing)';
      return;
    }
    if (r.snapshotSha) {
      const known = files.fromSource(r.snapshotSha);
      if (known && files.present(known.sha256)) {
        r.state = 'local';
        r.file = known.sha256;
        r.sourceSha = r.snapshotSha;
        this.report.bytes.reused++;
        return;
      }
    }
    let bytes: Uint8Array | null = null;
    let fromSnapshot = false;
    if (r.snapshotSha && source.bytes) {
      bytes = await source.bytes(r.snapshotSha);
      fromSnapshot = bytes !== null;
    }
    let fetchWhy: string | null = null;
    const mayFetch = !this.o.fetchOnly || [...r.pages].some((p) => this.o.fetchOnly!.has(p));
    if (!bytes && this.o.fetch && mayFetch) {
      try {
        bytes = await this.o.fetch([...r.urls][0]!);
        if (!bytes) fetchWhy = 'LegendKeeper no longer has it';
      } catch (e) {
        fetchWhy = e instanceof Error ? e.message : String(e);
      }
    }
    if (!bytes && this.o.fetch && !mayFetch) {
      r.state = 'missing';
      r.why = `${r.snapshotSha ? 'its snapshot copy cannot be read from the store' : 'no snapshot holds its bytes'}; not fetched by this change run (its page was not changed): the next run over its page fetches it`;
      return;
    }
    if (!bytes) {
      r.state = 'missing';
      r.why = r.snapshotSha
        ? `its snapshot copy cannot be read from the store${fetchWhy ? `, and fetching it failed: ${fetchWhy}` : ''}`
        : this.o.fetch
          ? `no snapshot holds its bytes, and fetching it failed: ${fetchWhy ?? 'no answer'}`
          : 'no snapshot holds its bytes, and this run cannot fetch it: the running bridge fetches it through the governor when a change snapshot takes its page, or at once with POST /api/admin/wiki/images/fetch (runbook, “Wiki images”)';
      return;
    }
    if (fromSnapshot) this.report.bytes.fromSnapshots++;
    else this.report.bytes.fetched++;
    try {
      const s = await files.put(bytes);
      r.state = 'local';
      r.file = s.sha256;
      r.sourceSha = createHash('sha256').update(bytes).digest('hex');
      this.report.ms.converting += s.ms;
      if (s.reused === null) this.report.files.written++;
      if (s.reused !== 'source') {
        if (s.mode === 'converted') this.report.files.converted++;
        else this.report.files.webpPassthrough++;
      }
    } catch (e) {
      r.state = 'refused';
      r.why =
        e instanceof ImageError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e);
    }
  }

  // ------------------------------------------------------------------------------------------------ entities

  private wikiId(): number | null {
    try {
      return this.o.svc.wiki(this.o.wiki).id;
    } catch {
      return null;
    }
  }

  private writeEntities() {
    const { svc, wiki } = this.o;
    const w = svc.wiki(wiki).id;
    const byFile = new Map<string, Ref[]>();
    for (const r of this.refs.values())
      if (r.state === 'local' && r.file) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
    this.report.entities.total = byFile.size;
    // 1. The image entities this run needs and the wiki lacks.
    const create: unknown[] = [];
    for (const [file, refs] of byFile) {
      const uid = imageEntityUid(wiki, file);
      if (svc.store.versionOf('entity', uid) !== null) continue;
      create.push({
        op: 'create_entity',
        type: 'image',
        name: this.nameOf(file, refs),
        uid,
        nameUid: derivedUid('f', `${wiki}|name:image:${file}`),
      });
      this.report.entities.created++;
    }
    for (let i = 0; i < create.length; i += 400)
      svc.edit(
        wiki,
        { author: this.o.author, summary: `Import: ${Math.min(400, create.length - i)} images` },
        create.slice(i, i + 400),
      );
    // 2. Each image's facts, changed only where the target differs from what the import wrote before.
    const ops: unknown[] = [];
    const keys: { key: string; entity: string; fp: string; facts: [string, string, string][] }[] = [];
    const flush = () => {
      if (!ops.length) return;
      svc.edit(
        wiki,
        { author: this.o.author, summary: `Import: the facts of ${keys.length} images` },
        ops.splice(0),
      );
    };
    const used = new Set<string>();
    for (const a of this.o.rulings) this.tally(a);
    const putKeys = () => {
      const db = svc.db;
      db.transaction(() => {
        for (const k of keys.splice(0)) {
          db.prepare(
            "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'entity', ?, ?) ON CONFLICT (wiki_id, key) DO UPDATE SET source = excluded.source",
          ).run(w, k.key, k.entity, k.fp);
          db.prepare(
            "DELETE FROM import_keys WHERE wiki_id = ? AND key >= ? AND key < ? AND item_kind = 'fact'",
          ).run(w, `fact:${k.key}:`, `fact:${k.key};`);
          const put = db.prepare(
            "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'fact', ?, ?)",
          );
          for (const [fk, u, src] of k.facts) put.run(w, fk, u, src);
        }
      })();
    };
    for (const [file, refs] of byFile) {
      const entity = imageEntityUid(wiki, file);
      const target = this.factsOf(refs, used);
      const key = `image:${file}`;
      const fp = sha(canonical({ v: this.o.importVersion, f: [...target.entries()].sort() }));
      const had = svc.db
        .prepare('SELECT source FROM import_keys WHERE wiki_id = ? AND key = ?')
        .get(w, key) as { source: string } | undefined;
      if (had?.source === fp) {
        this.report.entities.unchanged++;
        continue;
      }
      if (had) this.report.entities.updated++;
      const prior = new Map(
        (
          svc.db
            .prepare(
              "SELECT key, item_uid, source FROM import_keys WHERE wiki_id = ? AND key >= ? AND key < ? AND item_kind = 'fact'",
            )
            .all(w, `fact:${key}:`, `fact:${key};`) as { key: string; item_uid: string; source: string }[]
        ).map((r) => [r.key, r]),
      );
      const facts: [string, string, string][] = [];
      for (const [k, f] of target) {
        const fkey = `fact:${key}:${k}`;
        const uid = derivedUid('f', `${wiki}|${fkey}`);
        const src = sha(canonical(f));
        facts.push([fkey, uid, src]);
        const prev = prior.get(fkey);
        prior.delete(fkey);
        const body = {
          value: f.value,
          start: f.start ?? null,
          end: f.end ?? null,
          ...(f.rulings ? { rulings: f.rulings } : {}),
        };
        if (!prev || svc.store.versionOf('fact', uid) === null)
          ops.push({ op: 'set_fact', subject: entity, property: f.property, ...body, uid });
        else if (prev.source !== src) ops.push({ op: 'set_fact', fact: uid, ...body });
      }
      for (const gone of prior.values())
        if (svc.store.versionOf('fact', gone.item_uid) !== null && !svc.store.fact(gone.item_uid).deleted)
          ops.push({ op: 'retract_fact', fact: gone.item_uid });
      keys.push({ key, entity, fp, facts });
      if (ops.length >= 400) {
        flush();
        putKeys();
      }
    }
    flush();
    putKeys();
    this.report.authority.rulingsUsed = [...used].sort();
    // 3. The records that are not facts: each image's file, and where each LegendKeeper image came from.
    const now = Date.now();
    const db = svc.db;
    db.transaction(() => {
      const img = db.prepare(
        'INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?) ON CONFLICT (entity_id) DO NOTHING',
      );
      // W5a (ADR 0133): each image the import holds is in the wiki's "LegendKeeper import" batch (made the first time).
      let batch = db
        .prepare<[number], { id: number }>(
          "SELECT id FROM image_batches WHERE wiki_id = ? AND source = 'legendkeeper' ORDER BY id LIMIT 1",
        )
        .get(w)?.id;
      if (batch === undefined && byFile.size)
        batch = Number(
          db
            .prepare(
              `INSERT INTO image_batches (uid, wiki_id, name, source, created_at, finished_at)
               VALUES (?, ?, 'LegendKeeper import', 'legendkeeper', ?, ?)`,
            )
            .run(newUid('ib'), w, now, now).lastInsertRowid,
        );
      const member = db.prepare(
        'INSERT INTO image_batch_items (batch_id, image_id) VALUES (?, ?) ON CONFLICT DO NOTHING',
      );
      for (const file of byFile.keys()) {
        const e = svc.store.entity(imageEntityUid(wiki, file));
        img.run(e.id, w, file);
        if (batch !== undefined) member.run(batch, e.id);
      }
      const lk = db.prepare(
        `INSERT INTO image_lk (wiki_id, lk_ref, asset_id, origins, state, reason, source_sha256, entity_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (wiki_id, lk_ref) DO UPDATE SET asset_id = excluded.asset_id, origins = excluded.origins,
           state = excluded.state, reason = excluded.reason, source_sha256 = excluded.source_sha256,
           entity_id = excluded.entity_id, updated_at = excluded.updated_at`,
      );
      for (const r of this.refs.values()) {
        const e = r.state === 'local' && r.file ? svc.store.entity(imageEntityUid(wiki, r.file)).id : null;
        lk.run(
          w,
          r.lkRef,
          r.assetId,
          JSON.stringify([...r.origins].sort()),
          r.state ?? 'missing',
          r.why ?? '',
          r.sourceSha ?? null,
          e,
          now,
        );
      }
    })();
    for (const r of this.refs.values())
      if (r.state === 'local' && r.file)
        for (const u of r.urls) this.local.set(u, { file: r.file, image: imageEntityUid(wiki, r.file) });
  }

  /** W2b.1: a ruling's line in the report (made on first use, in the rulings' order). */
  private tally(a: AuthorityRuling): ImagesReport['authority']['byRuling'][number] {
    const list = this.report.authority.byRuling;
    let t = list.find((x) => x.key === a.key);
    if (!t) {
      t = {
        key: a.key,
        form: a.depicts !== null ? 'entity' : 'page_type',
        pages: a.pages ? a.pages.length : null,
        covers: 0,
        decides: 0,
      };
      list.push(t);
    }
    return t;
  }

  private nameOf(file: string, refs: readonly Ref[]): string {
    for (const r of refs) for (const n of r.names) if (n.trim()) return n.trim().slice(0, 200);
    return `Image ${file.slice(0, 12)}`;
  }

  private factsOf(refs: readonly Ref[], used: Set<string>) {
    const facts = new Map<
      string,
      { property: string; value: unknown; start?: DateSpec; end?: DateSpec; rulings?: string[] }
    >();
    const depicts = new Set<string>();
    const periods = new Map<string, DateSpec | null>();
    const pages = new Set<string>();
    for (const r of refs)
      for (const p of r.pages) {
        pages.add(p);
        const info = this.o.pageInfo(p);
        if (!info) continue;
        for (const e of info.depicts) depicts.add(e);
        if (info.period && info.depicts.length) periods.set(info.period.text, info.period.date);
      }
    for (const e of [...depicts].sort())
      facts.set(`depicts:${e}`, { property: 'depicts', value: { entity: e } });
    if (depicts.size) {
      this.report.depicts.images++;
      this.report.depicts.facts += depicts.size;
    } else this.report.depicts.none++;
    // Authority: an owner's ruling whose collection holds this image, else Unreviewed. A per-entity ruling beats a
    // page-type one (W2b.1); within a form, the latest decided first.
    const within = new Set<string>();
    const assets = new Set<string>();
    for (const r of refs) {
      for (const x of r.within) within.add(x);
      if (r.assetId) assets.add(r.assetId);
    }
    const covering = this.o.rulings
      .filter(
        (a) =>
          (a.depicts !== null ? depicts.has(a.depicts) : (a.pages ?? []).some((p) => pages.has(p))) &&
          (a.within.length === 0 || a.within.some((x) => within.has(x))) &&
          (a.assets.length === 0 || a.assets.some((x) => assets.has(x))),
      )
      .sort((a, b) =>
        (a.depicts === null) !== (b.depicts === null)
          ? a.depicts === null
            ? 1
            : -1
          : a.decidedOn < b.decidedOn
            ? 1
            : a.decidedOn > b.decidedOn
              ? -1
              : a.key < b.key
                ? -1
                : 1,
      );
    for (const a of covering) this.tally(a).covers++;
    const ruling = covering[0];
    if (ruling) {
      this.tally(ruling).decides++;
      facts.set('authority', {
        property: 'authority',
        value: { enum: ruling.authority },
        rulings: [ruling.rulingUid],
      });
      used.add(ruling.key);
      this.report.authority.ruled++;
    } else {
      facts.set('authority', { property: 'authority', value: { enum: 'unreviewed' } });
      this.report.authority.unreviewed++;
    }
    let n = 0;
    for (const [text, date] of [...periods.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      facts.set(`period:${n++}`, {
        property: 'period',
        value: { text },
        ...(date ? { start: date, end: date } : {}),
      });
      if (date) this.report.period.dated++;
    }
    if (periods.size) this.report.period.images++;
    return facts;
  }

  /** The period texts no date could be read from, by page (filled by the importer, which knows the pages). */
  notePeriodUndated(page: string, text: string) {
    this.report.period.undated.push({ page, text });
  }
}
