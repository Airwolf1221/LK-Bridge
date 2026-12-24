/**
 * FB-140 (ADR 0162): deleting an image for good, through a bin.
 *
 * 1. Where an image is used ({@link imageUses}): image blocks by image or file in every document kind, facts naming it
 *    (a main portrait, any value), links between images and notes pinned to it, maps (as the base image and as a
 *    painted image), mentions, collections and timeline lanes. One query per kind for every image asked about, each on
 *    an index (migration 0051's two indexes for the blocks; `refs_to`, `image_links_to`, `image_notes_image`,
 *    `maps_image`), never a scan of every block.
 * 2. Into the bin: the revision operation `bin_image` (src/wiki/revisions.ts) takes it off everything in 1, marks its
 *    entity deleted and puts a row in `image_bin` ({@link binImages}). Revert, or "Take out of the bin", puts it back.
 * 3. Deleted for good: {@link ImageBin}, a background job, once after the server is listening and then hourly, takes
 *    the rows that are due one at a time: marks the row `deleting`, runs 1 again (anything live using it puts the row
 *    back to `waiting`, with the reason), removes the file, every thumbnail, its tiles and any staged original, each
 *    off the event loop, then in one transaction its `images`, `image_sources` and `image_files` rows, marking the row
 *    `deleted`. A stop at any point is finished on the next run; a file already gone is no error. Every path is built
 *    from a checked 64-character fingerprint and checked to lie inside the image directory.
 * 4. The deleted fingerprints are also kept in `deleted-images.json` in the image directory (written whole to a
 *    temporary file and renamed), so a restore of an older database knows a missing file was deleted on purpose
 *    (src/wiki/images/verify.ts, deploy/restore.sh), and the next start deletes it again ({@link reconcileDeleted}).
 * 5. FB-140 part 2 (ADR 0162 amendment 1): the off-site copy on Drive. Once a run of the job has deleted files, it hands
 *    their fingerprints to `onDeleted` (the bridge leaves the off-site runner a `delete_images` request); the runner
 *    checks each against the list and the directory, and deletes it from Drive. Never while an image waits in the bin.
 */
import { existsSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { readdir, rm, stat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve, sep } from 'node:path';
import type { Db } from '../../db/open.js';
import type { WikiService } from '../service.js';
import { WikiError } from '../store.js';
import { FILE_SHA, relativePathOf } from './store.js';
import { THUMB_SIZES, thumbPathOf, thumbUrlOf } from './thumbs.js';
import { tileDirOf } from '../maps/tiles.js';
import { wikiChanged } from '../events.js';

/** The author of the bridge's revision that deletes again an image a restored older database still held. */
export const DELETED_IMAGES_AUTHOR = 'bridge (deleted-images)';
/** The file in the image directory that lists every image deleted for good. */
export const DELETED_LIST = 'deleted-images.json';
/** The wait in the bin, in days, when WIKI_IMAGE_BIN_DAYS is not set. */
export const DEFAULT_BIN_DAYS = 7;
/** The most images the owner puts in the bin at once (the Gallery's selection). */
export const OWNER_BIN_MAX = 200;
/** The most images an agent puts in the bin at once (wiki_delete's `images`). */
export const AGENT_BIN_MAX = 50;
const DAY = 86_400_000;
/** The job's interval (once at start-up, after the server is listening, then hourly). */
export const BIN_INTERVAL_MS = 3_600_000;

// ------------------------------------------------------------------------------------------- 1. where it is used

export type ImageUseKind =
  | 'block'
  | 'portrait'
  | 'fact'
  | 'image_link'
  | 'note'
  | 'map_base'
  | 'painted'
  | 'mention'
  | 'link'
  | 'collection'
  | 'lane';

export interface ImageUse {
  readonly kind: ImageUseKind;
  /** In words, for the owner's dialog and the tool's answer. */
  readonly words: string;
  /** The record that uses it (a block, fact, note, map, collection or timeline uid; a link's other image). */
  readonly item: string;
  /** The entity whose page it is on, where it has one. */
  readonly entity?: { uid: string; name: string };
}

export interface ImageRef {
  readonly id: number;
  readonly uid: string;
  /** The file's fingerprint (null when the image holds none any more). */
  readonly sha: string | null;
}

const quote = (s: string, max = 60) => `“${s.length > max ? `${s.slice(0, max - 1)}…` : s}”`;
const inList = (n: number) => Array.from({ length: n }, () => '?').join(', ');

/** Runs `fn` over `xs` in slices of at most 500 (SQLite's parameter limit stays far away). */
function sliced<T, R>(xs: readonly T[], fn: (part: T[]) => R[]): R[] {
  const out: R[] = [];
  for (let i = 0; i < xs.length; i += 500) out.push(...fn(xs.slice(i, i + 500)));
  return out;
}

/**
 * Every use of each image, by the image's entity id: see the module comment, 1. Uses within the image itself (its own
 * facts) are not uses; nor are deleted blocks, documents, facts, notes, maps, collections or timelines.
 */
export function imageUses(db: Db, wikiId: number, images: readonly ImageRef[]): Map<number, ImageUse[]> {
  const out = new Map<number, ImageUse[]>(images.map((i) => [i.id, []]));
  if (!images.length) return out;
  const byUid = new Map(images.map((i) => [i.uid, i.id]));
  const bySha = new Map<string, number>();
  for (const i of images) if (i.sha && FILE_SHA.test(i.sha)) bySha.set(i.sha, i.id);
  const ids = images.map((i) => i.id);
  const own = new Set(ids);
  const add = (id: number | undefined, u: ImageUse) => {
    if (id === undefined) return;
    const list = out.get(id)!;
    if (!list.some((x) => x.kind === u.kind && x.item === u.item)) list.push(u);
  };
  type BlockHit = {
    buid: string;
    key: string;
    dname: string;
    kind: string;
    euid: string | null;
    ename: string | null;
  };
  const blockSql = (path: '$.image' | '$.file', n: number) =>
    `SELECT b.uid AS buid, json_extract(b.content, '${path}') AS key, d.name AS dname, d.kind,
            e.uid AS euid, e.display_name AS ename
       FROM blocks b JOIN documents d ON d.id = b.document_id LEFT JOIN entities e ON e.id = d.entity_id
      WHERE json_extract(b.content, '$.type') = 'image' AND json_extract(b.content, '${path}') IN (${inList(n)})
        AND b.deleted = 0 AND d.deleted = 0 AND d.wiki_id = ?`;
  const blockUse = (h: BlockHit): ImageUse => ({
    kind: 'block',
    item: h.buid,
    words: `shown in ${h.kind === 'chapter' ? 'the chapter' : h.kind === 'description' ? 'the description' : 'the document'} ${quote(h.dname)}${h.ename ? ` of ${h.ename}` : ''}`,
    ...(h.euid ? { entity: { uid: h.euid, name: h.ename ?? h.euid } } : {}),
  });
  for (const h of sliced([...byUid.keys()], (p) =>
    db.prepare<unknown[], BlockHit>(blockSql('$.image', p.length)).all(...p, wikiId),
  ))
    add(byUid.get(h.key), blockUse(h));
  for (const h of sliced([...bySha.keys()], (p) =>
    db.prepare<unknown[], BlockHit>(blockSql('$.file', p.length)).all(...p, wikiId),
  ))
    add(bySha.get(h.key), blockUse(h));
  // Facts naming it (another entity's: a main portrait, any value, side or anchor) and mentions in prose, by the
  // reference index.
  type RefHit = { to_id: number; from_kind: string; from_id: number; rel: string };
  const refs = sliced(ids, (p) =>
    db
      .prepare<unknown[], RefHit>(
        `SELECT to_id, from_kind, from_id, rel FROM refs WHERE to_kind = 'entity' AND to_id IN (${inList(p.length)})`,
      )
      .all(...p),
  );
  const fact = db.prepare<
    [number],
    { uid: string; property: string; deleted: number; suid: string; sname: string; sid: number }
  >(
    `SELECT f.uid, f.property, f.deleted, s.uid AS suid, s.display_name AS sname, s.id AS sid
       FROM facts f JOIN entities s ON s.id = f.subject_id WHERE f.id = ?`,
  );
  const block = db.prepare<
    [number, number],
    { uid: string; dname: string; dkind: string; euid: string | null; ename: string | null }
  >(
    `SELECT b.uid, d.name AS dname, d.kind AS dkind, e.uid AS euid, e.display_name AS ename FROM blocks b
       JOIN documents d ON d.id = b.document_id LEFT JOIN entities e ON e.id = d.entity_id
      WHERE b.id = ? AND b.deleted = 0 AND d.deleted = 0 AND d.wiki_id = ?`,
  );
  for (const r of refs) {
    if (r.from_kind === 'fact') {
      const f = fact.get(r.from_id);
      if (!f || f.deleted || own.has(f.sid)) continue;
      add(r.to_id, {
        kind: f.property === 'main_portrait' ? 'portrait' : 'fact',
        item: f.uid,
        words:
          f.property === 'main_portrait'
            ? `the main portrait of ${f.sname}`
            : `a fact of ${f.sname} (${f.property.replace(/_/g, ' ')})`,
        entity: { uid: f.suid, name: f.sname },
      });
    } else if (r.from_kind === 'block' && r.rel === 'mention') {
      const b = block.get(r.from_id, wikiId);
      if (!b) continue;
      add(r.to_id, {
        kind: 'mention',
        item: b.uid,
        words: `mentioned in ${quote(b.dname)}${b.ename ? ` of ${b.ename}` : ''}`,
        ...(b.euid ? { entity: { uid: b.euid, name: b.ename ?? b.euid } } : {}),
      });
    }
  }
  // Facts whose value or side is it, where the reference index has no row (a value kept only in its column).
  for (const r of sliced(ids, (p) =>
    db
      .prepare<unknown[], { img: number; id: number }>(
        `SELECT value_entity AS img, id FROM facts WHERE deleted = 0 AND value_entity IN (${inList(p.length)})
         UNION SELECT side_entity, id FROM facts WHERE deleted = 0 AND side_entity IN (${inList(p.length)})`,
      )
      .all(...p, ...p),
  )) {
    const f = fact.get(r.id);
    if (!f || own.has(f.sid)) continue;
    add(r.img, {
      kind: f.property === 'main_portrait' ? 'portrait' : 'fact',
      item: f.uid,
      words:
        f.property === 'main_portrait'
          ? `the main portrait of ${f.sname}`
          : `a fact of ${f.sname} (${f.property.replace(/_/g, ' ')})`,
      entity: { uid: f.suid, name: f.sname },
    });
  }
  // Links between images, both ways, and links to it from other entities.
  for (const r of sliced(ids, (p) =>
    db
      .prepare<unknown[], { img: number; other: string; name: string; rel: string }>(
        `SELECT l.from_image AS img, e.uid AS other, e.display_name AS name, l.rel FROM image_links l
           JOIN entities e ON e.id = l.to_image WHERE l.wiki_id = ? AND l.from_image IN (${inList(p.length)})
         UNION ALL
         SELECT l.to_image, e.uid, e.display_name, l.rel FROM image_links l
           JOIN entities e ON e.id = l.from_image WHERE l.wiki_id = ? AND l.to_image IN (${inList(p.length)})`,
      )
      .all(wikiId, ...p, wikiId, ...p),
  ))
    add(r.img, {
      kind: 'image_link',
      item: r.other,
      words: `linked to the image ${quote(r.name)} (${r.rel.replace('_', ' ')})`,
    });
  for (const r of sliced(ids, (p) =>
    db
      .prepare<unknown[], { img: number; uid: string; name: string; rel: string }>(
        `SELECT l.to_entity AS img, e.uid, e.display_name AS name, l.rel FROM links l JOIN entities e ON e.id = l.from_entity
          WHERE l.to_entity IN (${inList(p.length)}) AND e.deleted = 0`,
      )
      .all(...p),
  ))
    if (!own.has(byUid.get(r.uid) ?? -1))
      add(r.img, {
        kind: 'link',
        item: r.uid,
        words: `linked from ${r.name} (${r.rel.replace('_', ' ')})`,
        entity: { uid: r.uid, name: r.name },
      });
  for (const r of sliced(ids, (p) =>
    db
      .prepare<unknown[], { img: number; uid: string; text: string }>(
        `SELECT image_id AS img, uid, text FROM image_notes WHERE deleted = 0 AND image_id IN (${inList(p.length)})`,
      )
      .all(...p),
  ))
    add(r.img, { kind: 'note', item: r.uid, words: `a note pinned to it: ${quote(r.text)}` });
  // Maps: the base image (by its column, indexed), and painted images (each live map's record; maps are few).
  for (const r of sliced(ids, (p) =>
    db
      .prepare<unknown[], { img: number; uid: string; name: string }>(
        `SELECT m.image_id AS img, e.uid, e.display_name AS name FROM maps m JOIN entities e ON e.id = m.entity_id
          WHERE m.deleted = 0 AND m.wiki_id = ? AND m.image_id IN (${inList(p.length)})`,
      )
      .all(wikiId, ...p),
  ))
    add(r.img, {
      kind: 'map_base',
      item: r.uid,
      words: `the base image of the map ${r.name}`,
      entity: { uid: r.uid, name: r.name },
    });
  const live = <T>(sql: string) => db.prepare<[number], T>(sql).all(wikiId);
  for (const m of live<{ uid: string; name: string; state: string }>(
    `SELECT e.uid, e.display_name AS name, m.state FROM maps m JOIN entities e ON e.id = m.entity_id
      WHERE m.wiki_id = ? AND m.deleted = 0`,
  )) {
    const painted = (JSON.parse(m.state) as { painted?: { image: string; name: string }[] }).painted ?? [];
    for (const p of painted)
      add(byUid.get(p.image), {
        kind: 'painted',
        item: m.uid,
        words: `a painted image of the map ${m.name}${p.name ? ` (${p.name})` : ''}`,
        entity: { uid: m.uid, name: m.name },
      });
  }
  for (const c of live<{ uid: string; title: string; items: string }>(
    "SELECT uid, title, items FROM collections WHERE wiki_id = ? AND deleted = 0 AND kind = 'list'",
  ))
    for (const it of JSON.parse(c.items) as { entity: string }[])
      add(byUid.get(it.entity), {
        kind: 'collection',
        item: c.uid,
        words: `in the collection ${quote(c.title)}`,
      });
  for (const t of live<{ uid: string; title: string; lanes: string }>(
    'SELECT uid, title, lanes FROM timelines WHERE wiki_id = ? AND deleted = 0',
  ))
    for (const l of JSON.parse(t.lanes) as { kind: string; entity?: string; participant?: string }[]) {
      const img = byUid.get(l.entity ?? l.participant ?? '');
      if (img !== undefined)
        add(img, {
          kind: 'lane',
          item: t.uid,
          words: `followed by a lane of the timeline ${quote(t.title)}`,
        });
    }
  return out;
}

/** The images of this wiki named (uid, address or name), live or not, with their files. */
export function imagesOf(svc: WikiService, wikiId: number, refs: readonly string[]): ImageRef[] {
  return refs.map((r) => {
    const e = svc.store.follow(svc.store.entity(r));
    if (e.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No image ${r}.`);
    if (e.type_key !== 'image')
      throw new WikiError('INVALID', `${e.display_name} (${e.uid}) is a ${e.type_key}, not an image.`);
    const f = svc.db
      .prepare<[number], { sha: string }>('SELECT file_sha256 AS sha FROM images WHERE entity_id = ?')
      .get(e.id);
    return { id: e.id, uid: e.uid, sha: f?.sha ?? null };
  });
}

// ------------------------------------------------------------------------------------------- 2. into the bin

export type BinState = 'waiting' | 'deleting' | 'deleted' | 'restored';

export interface BinRow {
  id: number;
  uid: string;
  wiki_id: number;
  image_id: number;
  file_sha256: string;
  name: string;
  bytes: number;
  asked_by: string;
  owner_words: string | null;
  revision_id: number | null;
  binned_at: number;
  due_at: number;
  state: BinState;
  reason: string | null;
  forced: number;
  deleted_at: number | null;
  restored_at: number | null;
  restored_rev: number | null;
}

/** The days an image waits in the bin, from the setting (1 to 90), as the store has it. */
export function binDaysOf(svc: { store: { imageBinDays: (() => number) | null } }): number {
  const d = svc.store.imageBinDays?.() ?? DEFAULT_BIN_DAYS;
  return Math.min(90, Math.max(1, Math.round(d)));
}

/** The bin's row an image has now (waiting or being deleted), if any. */
export function binnedRow(db: Db, imageId: number): BinRow | undefined {
  return db
    .prepare<[number], BinRow>(
      "SELECT * FROM image_bin WHERE image_id = ? AND state IN ('waiting', 'deleting') ORDER BY id DESC LIMIT 1",
    )
    .get(imageId);
}

/** The bin's row of an image deleted for good, if it was. */
export function deletedRow(db: Db, imageId: number): BinRow | undefined {
  return db
    .prepare<[number], BinRow>(
      "SELECT * FROM image_bin WHERE image_id = ? AND state = 'deleted' ORDER BY id DESC LIMIT 1",
    )
    .get(imageId);
}

/** A date in words, as the bin says it (22 December 2026). */
export const dayWords = (ms: number): string =>
  new Date(ms).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

export interface BinPreviewImage {
  readonly uid: string;
  readonly name: string;
  readonly bytes: number;
  readonly authority: string | null;
  readonly approvedReference: boolean;
  /** It came from LegendKeeper: the frozen snapshot may still hold the original. */
  readonly fromLegendKeeper: boolean;
  readonly thumb: string | null;
  readonly uses: readonly ImageUse[];
  /** Why it cannot go in the bin (the base image of a map), if it cannot. */
  readonly refused?: string;
  readonly inBin?: { readonly goes: number };
}

/** What putting these images in the bin would do: each image, its uses, and whether it can go. Changes nothing. */
export function binPreview(
  svc: WikiService,
  slug: string,
  refs: readonly string[],
): {
  images: BinPreviewImage[];
  approvedReference: number;
  days: number;
  goes: number;
} {
  const w = svc.wiki(slug);
  const imgs = imagesOf(svc, w.id, refs);
  const uses = imageUses(svc.db, w.id, imgs);
  const days = binDaysOf(svc);
  const info = svc.db.prepare<
    [number],
    { name: string; deleted: number; bytes: number | null; authority: string | null; lk: number }
  >(
    `SELECT e.display_name AS name, e.deleted, f.bytes,
            (SELECT a.value_text FROM facts a WHERE a.subject_id = e.id AND a.property = 'authority' AND a.deleted = 0
              ORDER BY a.id DESC LIMIT 1) AS authority,
            EXISTS (SELECT 1 FROM image_lk k WHERE k.entity_id = e.id) AS lk
       FROM entities e LEFT JOIN images i ON i.entity_id = e.id LEFT JOIN image_files f ON f.sha256 = i.file_sha256
      WHERE e.id = ?`,
  );
  const images = imgs.map((i): BinPreviewImage => {
    const r = info.get(i.id)!;
    const u = uses.get(i.id) ?? [];
    const base = u.filter((x) => x.kind === 'map_base');
    const bin = binnedRow(svc.db, i.id);
    return {
      uid: i.uid,
      name: r.name,
      bytes: r.bytes ?? 0,
      authority: r.authority,
      approvedReference: r.authority === 'approved_reference',
      fromLegendKeeper: r.lk === 1,
      thumb: i.sha ? thumbUrlOf(i.sha, 320) : null,
      uses: u,
      ...(base.length
        ? {
            refused: `${r.name} is the base image of ${base.map((b) => `the map ${b.entity?.name ?? b.item}`).join(' and ')}: give the map another image first.`,
          }
        : bin
          ? { refused: `${r.name} is already in the bin.`, inBin: { goes: bin.due_at } }
          : r.deleted
            ? { refused: `${r.name} is deleted already.` }
            : !i.sha
              ? { refused: `${r.name} holds no file.` }
              : {}),
    };
  });
  return {
    images,
    approvedReference: images.filter((i) => i.approvedReference).length,
    days,
    goes: svc.store.now() + days * DAY,
  };
}

export interface BinResult {
  /** The revisions, one per image, in the order asked. */
  readonly revisions: readonly string[];
  readonly images: {
    uid: string;
    name: string;
    bin: string;
    revision: string;
    goes: number;
    takenOff: string[];
  }[];
}

/**
 * Puts images in the bin: one revision per image (a `bin_image` operation), all or none, each on Review with Revert,
 * so each can be taken out of the bin on its own. An agent's call needs the owner's words asking for it
 * (`ownerWords`); an agent never deletes now, empties the bin or shortens the wait.
 */
export function binImages(
  svc: WikiService,
  slug: string,
  refs: readonly string[],
  o: {
    author: string;
    principalId?: string;
    tool?: string;
    ownerWords?: string;
    summary?: string;
    agent: boolean;
  },
): BinResult {
  const max = o.agent ? AGENT_BIN_MAX : OWNER_BIN_MAX;
  if (!refs.length) throw new WikiError('INVALID', 'Name an image to put in the bin.');
  if (refs.length > max) throw new WikiError('INVALID', `At most ${max} images go in the bin at once.`);
  if (o.agent && !o.ownerWords?.trim())
    throw new WikiError(
      'OWNER_WORDS_REQUIRED',
      'Not deleted: deleting an image needs the owner’s own words asking for it in this conversation (ownerWords). Retire an image that is no longer canon instead (authority retired).',
    );
  const w = svc.wiki(slug);
  const imgs = imagesOf(svc, w.id, refs).filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i);
  const before = imageUses(svc.db, w.id, imgs);
  const done = svc.db.transaction(() =>
    imgs.map((img) => {
      const name = svc.store.entity(img.uid).display_name;
      const r = svc.edit(
        slug,
        {
          author: o.author,
          ...(o.principalId ? { principalId: o.principalId } : {}),
          ...(o.tool ? { tool: o.tool } : {}),
          summary: o.summary ?? `Put the image ${name} in the bin`,
        },
        [
          {
            op: 'bin_image',
            image: img.uid,
            ...(o.ownerWords?.trim() ? { ownerWords: o.ownerWords.trim() } : {}),
          },
        ],
      );
      const b = svc.db
        .prepare<[string], BinRow>(
          'SELECT b.* FROM image_bin b JOIN revisions r ON r.id = b.revision_id WHERE r.uid = ? ORDER BY b.id DESC LIMIT 1',
        )
        .get(r.revision)!;
      return {
        uid: img.uid,
        name: b.name,
        bin: b.uid,
        revision: r.revision,
        goes: b.due_at,
        takenOff: (before.get(img.id) ?? []).map((u) => u.words),
      };
    }),
  )();
  return { revisions: done.map((d) => d.revision), images: done };
}

/** The bin's rows asked for by uid, of this wiki. */
function binRows(db: Db, wikiId: number, uids: readonly string[]): BinRow[] {
  return uids.map((u) => {
    const r = db.prepare<[string], BinRow>('SELECT * FROM image_bin WHERE uid = ?').get(u);
    if (!r || r.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `Nothing in the bin is ${u}.`);
    return r;
  });
}

/**
 * "Take out of the bin": the revision that put it there is reverted (everything goes back, the row is marked
 * restored); a leftover, which no revision put there, only leaves the bin.
 */
export function takeOutOfBin(
  svc: WikiService,
  slug: string,
  bin: string,
  author: string,
): { revision: string | null } {
  const w = svc.wiki(slug);
  const [row] = binRows(svc.db, w.id, [bin]);
  if (row!.state !== 'waiting')
    throw new WikiError(
      row!.state === 'deleted' || row!.state === 'deleting' ? 'IMAGE_DELETED' : 'INVALID',
      row!.state === 'restored'
        ? `${row!.name} is out of the bin already.`
        : `${row!.name} was deleted for good${row!.deleted_at ? ` on ${dayWords(row!.deleted_at)}` : ''}.`,
    );
  if (row!.revision_id === null) {
    svc.db
      .prepare("UPDATE image_bin SET state = 'restored', restored_at = ? WHERE id = ? AND state = 'waiting'")
      .run(svc.store.now(), row!.id);
    wikiChanged({ change: 'images', wiki: slug });
    return { revision: null };
  }
  const rev = svc.db
    .prepare<[number], { uid: string }>('SELECT uid FROM revisions WHERE id = ?')
    .get(row!.revision_id)!;
  const r = svc.revert(slug, rev.uid, { author, summary: `Take ${row!.name} out of the bin` });
  return { revision: r.revision };
}

/** Makes rows due now (the owner's "Delete now"). The job then deletes them. Only rows still waiting are made due. */
export function dueNow(svc: WikiService, slug: string, bins: readonly string[]): number {
  const w = svc.wiki(slug);
  const now = svc.store.now();
  let n = 0;
  for (const r of binRows(svc.db, w.id, bins)) {
    if (r.state !== 'waiting') continue;
    n += svc.db.prepare('UPDATE image_bin SET due_at = ? WHERE id = ?').run(now, r.id).changes;
  }
  return n;
}

/** The most "Empty the bin" sends at once (the Bin view lists everything waiting). */
export const EMPTY_BIN_MAX = 5000;

/** One the owner listed that is no longer waiting when they emptied the bin, and why. */
export interface PassedOver {
  readonly bin: string;
  readonly name: string;
  readonly why: 'taken out' | 'deleted already';
}

/** Why a listed row is not waiting any more, in the owner's words. */
function passedOverOf(r: BinRow): PassedOver {
  return { bin: r.uid, name: r.name, why: r.state === 'restored' ? 'taken out' : 'deleted already' };
}

/**
 * DASH-5: "Empty the bin" makes due only the images the owner was shown (the Bin view's list, as "Delete now" sends
 * its one). One put in the bin since stays, and is counted; one taken out (or deleted) meanwhile is passed over, and
 * named.
 */
export function emptyListed(
  svc: WikiService,
  slug: string,
  bins: readonly string[],
): { due: number; passedOver: PassedOver[]; addedSince: number } {
  const w = svc.wiki(slug);
  const now = svc.store.now();
  const listed = new Set(bins);
  const passedOver: PassedOver[] = [];
  let due = 0;
  svc.db.transaction(() => {
    for (const r of binRows(svc.db, w.id, [...listed])) {
      // One the job is deleting now goes anyway; it is neither made due again nor passed over.
      if (r.state === 'deleting') continue;
      if (r.state !== 'waiting') {
        passedOver.push(passedOverOf(r));
        continue;
      }
      due += svc.db.prepare('UPDATE image_bin SET due_at = ? WHERE id = ?').run(now, r.id).changes;
    }
  })();
  const addedSince = svc.db
    .prepare<[number], { uid: string }>("SELECT uid FROM image_bin WHERE wiki_id = ? AND state = 'waiting'")
    .all(w.id)
    .filter((r) => !listed.has(r.uid)).length;
  return { due, passedOver, addedSince };
}

/**
 * DASH-5: "Take all of these out", after several were put in the bin together: each one's own revision is reverted (as
 * "Take out of the bin" does for one), and only those. One already out of the bin, or deleted, is passed over.
 */
export function takeAllOutOfBin(
  svc: WikiService,
  slug: string,
  bins: readonly string[],
  author: string,
): { revisions: string[]; passedOver: PassedOver[] } {
  const w = svc.wiki(slug);
  const rows = binRows(svc.db, w.id, [...new Set(bins)]);
  const revisions: string[] = [];
  const passedOver: PassedOver[] = [];
  for (const r of rows) {
    const now = svc.db.prepare<[number], BinRow>('SELECT * FROM image_bin WHERE id = ?').get(r.id)!;
    if (now.state !== 'waiting') {
      passedOver.push(passedOverOf(now));
      continue;
    }
    const t = takeOutOfBin(svc, slug, now.uid, author);
    if (t.revision) revisions.push(t.revision);
  }
  return { revisions, passedOver };
}

/**
 * Leftovers: files whose image entity was deleted before this change (so in no bin) and that nothing uses, with their
 * total size.
 */
export function leftovers(
  svc: WikiService,
  slug: string,
): {
  images: { uid: string; name: string; bytes: number; thumb: string }[];
  bytes: number;
} {
  const w = svc.wiki(slug);
  const rows = svc.db
    .prepare<[number], { id: number; uid: string; name: string; sha: string; bytes: number }>(
      `SELECT e.id, e.uid, e.display_name AS name, i.file_sha256 AS sha, COALESCE(f.bytes, 0) AS bytes
         FROM images i JOIN entities e ON e.id = i.entity_id LEFT JOIN image_files f ON f.sha256 = i.file_sha256
        WHERE i.wiki_id = ? AND e.deleted = 1
          AND NOT EXISTS (SELECT 1 FROM image_bin b WHERE b.image_id = e.id AND b.state IN ('waiting', 'deleting', 'deleted'))
        ORDER BY e.id`,
    )
    .all(w.id);
  const uses = imageUses(
    svc.db,
    w.id,
    rows.map((r) => ({ id: r.id, uid: r.uid, sha: r.sha })),
  );
  const free = rows.filter((r) => (uses.get(r.id) ?? []).length === 0);
  return {
    images: free.map((r) => ({ uid: r.uid, name: r.name, bytes: r.bytes, thumb: thumbUrlOf(r.sha, 320) })),
    bytes: free.reduce((s, r) => s + r.bytes, 0),
  };
}

/** Puts every leftover in the bin (nothing to take them off: they wait as any other, and leave it by "Take out"). */
export function binLeftovers(svc: WikiService, slug: string, author: string): number {
  const w = svc.wiki(slug);
  const now = svc.store.now();
  const due = now + binDaysOf(svc) * DAY;
  const list = leftovers(svc, slug).images;
  const ins = svc.db.prepare(
    `INSERT INTO image_bin (uid, wiki_id, image_id, file_sha256, name, bytes, asked_by, revision_id, binned_at, due_at)
     SELECT ?, ?, e.id, i.file_sha256, e.display_name, COALESCE(f.bytes, 0), ?, NULL, ?, ?
       FROM entities e JOIN images i ON i.entity_id = e.id LEFT JOIN image_files f ON f.sha256 = i.file_sha256
      WHERE e.uid = ?`,
  );
  svc.db.transaction(() => {
    for (const l of list) ins.run(svc.store.uid('bn'), w.id, author, now, due, l.uid);
  })();
  if (list.length) wikiChanged({ change: 'images', wiki: slug });
  return list.length;
}

export interface BinView {
  readonly days: number;
  readonly waiting: {
    bin: string;
    image: string;
    name: string;
    bytes: number;
    thumb: string;
    askedBy: string;
    ownerWords: string | null;
    binnedAt: number;
    goes: number;
    state: 'waiting' | 'deleting';
    reason: string | null;
    fromLegendKeeper: boolean;
  }[];
  /** `file`: the fingerprint (FB-140 part 2: what the off-site copy did with it is looked up by it). */
  readonly deleted: { bin: string; name: string; bytes: number; deletedAt: number | null; file: string }[];
  readonly leftovers: ReturnType<typeof leftovers>;
}

/** The Gallery's Bin view: what waits, what was deleted (by name and date, no picture) and the leftovers. */
export function binView(svc: WikiService, slug: string, o: { deletedLimit?: number } = {}): BinView {
  const w = svc.wiki(slug);
  const waiting = svc.db
    .prepare<[number], BinRow & { lk: number }>(
      `SELECT b.*, EXISTS (SELECT 1 FROM image_lk k WHERE k.entity_id = b.image_id) AS lk FROM image_bin b
        WHERE b.wiki_id = ? AND b.state IN ('waiting', 'deleting') ORDER BY b.due_at, b.id`,
    )
    .all(w.id);
  const deleted = svc.db
    .prepare<[number, number], BinRow>(
      "SELECT * FROM image_bin WHERE wiki_id = ? AND state = 'deleted' ORDER BY deleted_at DESC, id DESC LIMIT ?",
    )
    .all(w.id, o.deletedLimit ?? 200);
  return {
    days: binDaysOf(svc),
    waiting: waiting.map((b) => ({
      bin: b.uid,
      image: svc.store.uidOf('entity', b.image_id),
      name: b.name,
      bytes: b.bytes,
      thumb: thumbUrlOf(b.file_sha256, 320),
      askedBy: b.asked_by,
      ownerWords: b.owner_words,
      binnedAt: b.binned_at,
      goes: b.due_at,
      state: b.state as 'waiting' | 'deleting',
      reason: b.reason,
      fromLegendKeeper: b.lk === 1,
    })),
    deleted: deleted.map((b) => ({
      bin: b.uid,
      name: b.name,
      bytes: b.bytes,
      deletedAt: b.deleted_at,
      file: b.file_sha256,
    })),
    leftovers: leftovers(svc, slug),
  };
}

// ------------------------------------------------------------------------------------------- 4. the deleted list

export interface DeletedEntry {
  readonly sha256: string;
  readonly name: string;
  readonly deletedAt: string;
}

/** The images listed as deleted for good in the image directory (empty when there is no list, or it is unreadable). */
export function readDeletedList(dir: string): Map<string, DeletedEntry> {
  const out = new Map<string, DeletedEntry>();
  const p = join(dir, DELETED_LIST);
  if (!existsSync(p)) return out;
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as { images?: DeletedEntry[] };
    for (const e of j.images ?? [])
      if (typeof e.sha256 === 'string' && FILE_SHA.test(e.sha256)) out.set(e.sha256, e);
  } catch {
    // An unreadable list lists nothing: a restore then stops for every missing file, as before this change.
  }
  return out;
}

/** Writes the list whole, to a temporary file renamed into place (one fingerprint to a line, for the shell's grep). */
function writeDeletedList(dir: string, list: Map<string, DeletedEntry>): void {
  const p = join(dir, DELETED_LIST);
  const entries = [...list.values()].sort((a, b) => a.sha256.localeCompare(b.sha256));
  const body = [
    '{',
    '  "about": "Images deleted for good on purpose (FB-140, ADR 0162). A restore passes over these files when they are missing.",',
    '  "images": [',
    entries
      .map(
        (e, i) =>
          `    { "sha256": "${e.sha256}", "name": ${JSON.stringify(e.name)}, "deletedAt": ${JSON.stringify(e.deletedAt)} }${i < entries.length - 1 ? ',' : ''}`,
      )
      .join('\n'),
    '  ]',
    '}',
    '',
  ]
    .filter((l, i) => !(i === 3 && l === ''))
    .join('\n');
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, body, { mode: 0o640 });
  chmodSync(tmp, 0o640);
  renameSync(tmp, p);
}

/** Adds images to the list (once each). */
export function listDeleted(dir: string, add: readonly DeletedEntry[]): void {
  if (!add.length || !existsSync(dir)) return;
  const list = readDeletedList(dir);
  let changed = false;
  for (const e of add)
    if (FILE_SHA.test(e.sha256) && !list.has(e.sha256)) {
      list.set(e.sha256, e);
      changed = true;
    }
  if (changed) writeDeletedList(dir, list);
}

/** Takes fingerprints off the list (the same picture imported again). */
export function unlistDeleted(dir: string, shas: readonly string[]): number {
  if (!shas.length) return 0;
  const list = readDeletedList(dir);
  let n = 0;
  for (const s of shas) if (list.delete(s)) n++;
  if (n) writeDeletedList(dir, list);
  return n;
}

// ------------------------------------------------------------------------------------------- 3. deleted for good

/** A path inside the image directory, from a checked fingerprint only (anything else is refused before the disk). */
export function insideImageDir(dir: string, relative: string): string {
  const root = resolve(dir);
  const p = resolve(root, relative);
  if (!p.startsWith(root + sep)) throw new Error(`Not inside the image directory: ${relative}`);
  return p;
}

function checkedSha(sha: string): string {
  if (!FILE_SHA.test(sha)) throw new WikiError('INVALID', `Not an image fingerprint: ${sha.slice(0, 80)}`);
  return sha;
}

export interface BinRunReport {
  readonly deleted: number;
  readonly returned: number;
  readonly failed: number;
  readonly files: number;
  readonly bytes: number;
}

export interface ImageBinOptions {
  readonly dir: string;
  /** The art import's folder of received files (its staged originals), beside the image directory. */
  readonly stagingDir?: string;
  readonly wiki: () => WikiService | null;
  readonly log?: { info(o: object, m: string): void; warn(o: object, m: string): void };
  readonly now?: () => number;
  /** Seam for the tests: called after each step of a row (`files`, then `rows`), to stop the job there. */
  readonly afterStep?: (step: 'deleting' | 'files' | 'rows', bin: string) => void;
  /**
   * FB-140 part 2 (ADR 0162 amendment 1): the fingerprints whose files a run deleted for good and listed (never one
   * another wiki still uses), for the off-site copy to remove them from Drive. A failure is logged, never thrown: the
   * runner also finds them on the list.
   */
  readonly onDeleted?: (shas: readonly string[]) => Promise<unknown> | void;
}

/** The background job of step 3: see the module comment. */
export class ImageBin {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<BinRunReport> | null = null;
  private stopped = false;

  constructor(private readonly o: ImageBinOptions) {}

  /** Once now (after the server is listening), then hourly. */
  start(): void {
    if (this.timer || this.stopped) return;
    void this.run().catch(() => undefined);
    this.timer = setInterval(() => void this.run().catch(() => undefined), BIN_INTERVAL_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  /** Runs the due rows now (a run already going is awaited, then another made, so newly due rows are taken). */
  async run(): Promise<BinRunReport> {
    while (this.running) await this.running.catch(() => undefined);
    const p = this.runOnce();
    this.running = p;
    try {
      return await p;
    } finally {
      if (this.running === p) this.running = null;
    }
  }

  private async runOnce(): Promise<BinRunReport> {
    const svc = this.o.wiki();
    const report = { deleted: 0, returned: 0, failed: 0, files: 0, bytes: 0 };
    if (!svc) return report;
    const now = this.o.now ?? (() => svc.store.now());
    const due = svc.db
      .prepare<[number], BinRow>(
        "SELECT * FROM image_bin WHERE state = 'deleting' OR (state = 'waiting' AND due_at <= ?) ORDER BY id",
      )
      .all(now());
    const changed = new Set<string>();
    const gone: string[] = [];
    for (const row of due) {
      if (this.stopped) break;
      try {
        const r = await this.deleteOne(svc, row, now);
        if (r === 'returned') report.returned++;
        else {
          report.deleted++;
          report.files += r.files;
          report.bytes += r.bytes;
          if (r.listed) gone.push(row.file_sha256);
        }
        changed.add(
          svc.db.prepare<[number], { slug: string }>('SELECT slug FROM wikis WHERE id = ?').get(row.wiki_id)!
            .slug,
        );
      } catch (e) {
        report.failed++;
        this.o.log?.warn(
          { bin: row.uid, err: e instanceof Error ? e.message : String(e) },
          'wiki images: deleting from the bin failed',
        );
      }
    }
    for (const slug of changed) wikiChanged({ change: 'images', wiki: slug });
    if (gone.length && this.o.onDeleted)
      try {
        await this.o.onDeleted(gone);
      } catch (e) {
        this.o.log?.warn(
          { images: gone.length, err: e instanceof Error ? e.message : String(e) },
          'wiki images: the off-site copy was not asked to remove the deleted images (its next copy finds them)',
        );
      }
    if (report.deleted || report.returned || report.failed)
      this.o.log?.info({ ...report }, 'wiki images: the bin was emptied of what was due');
    return report;
  }

  /** One row: steps 1 to 3 (each finished on the next run if the job stops after it). */
  private async deleteOne(
    svc: WikiService,
    row: BinRow,
    now: () => number,
  ): Promise<'returned' | { files: number; bytes: number; listed: boolean }> {
    const db = svc.db;
    const sha = checkedSha(row.file_sha256);
    if (row.state === 'waiting') {
      db.prepare(
        "UPDATE image_bin SET state = 'deleting', reason = NULL WHERE id = ? AND state = 'waiting'",
      ).run(row.id);
      this.o.afterStep?.('deleting', row.uid);
    }
    // Never remove a file anything live still uses (not for a forced row: deleted on purpose before a restore).
    if (!row.forced) {
      const e = svc.store.entity(row.image_id);
      const uses = e.deleted
        ? (imageUses(db, row.wiki_id, [{ id: row.image_id, uid: e.uid, sha }]).get(row.image_id) ?? [])
        : [{ kind: 'block' as const, item: e.uid, words: 'the image is in the wiki again' }];
      if (uses.length) {
        const reason = `Not deleted on ${dayWords(now())}: it is in use again (${uses
          .slice(0, 3)
          .map((u) => u.words)
          .join('; ')}${uses.length > 3 ? `; and ${uses.length - 3} more` : ''}).`;
        db.prepare("UPDATE image_bin SET state = 'waiting', reason = ? WHERE id = ?").run(reason, row.id);
        this.o.log?.info(
          { bin: row.uid, uses: uses.length },
          'wiki images: an image in use again was not deleted',
        );
        return 'returned';
      }
    }
    // Another wiki's image of the same file keeps it (the file is stored once, whichever wiki uses it).
    const shared = db
      .prepare<[string, number], { n: number }>(
        'SELECT COUNT(*) AS n FROM images WHERE file_sha256 = ? AND entity_id <> ?',
      )
      .get(sha, row.image_id)!.n;
    let files = 0;
    let bytes = 0;
    if (!shared) {
      const sources = db
        .prepare<[string], { source_sha256: string; source_bytes: number }>(
          'SELECT source_sha256, source_bytes FROM image_sources WHERE file_sha256 = ?',
        )
        .all(sha);
      for (const rel of [relativePathOf(sha), ...THUMB_SIZES.map((s) => thumbPathOf(sha, s))]) {
        const r = await this.remove(insideImageDir(this.o.dir, rel));
        files += r.files;
        bytes += r.bytes;
      }
      const tiles = await this.remove(insideImageDir(this.o.dir, tileDirOf(sha)), true);
      files += tiles.files;
      bytes += tiles.bytes;
      const staged = await this.removeStaged(sources);
      files += staged.files;
      bytes += staged.bytes;
      // The list first: a restore after a stop between here and the rows still knows it went on purpose.
      listDeleted(this.o.dir, [{ sha256: sha, name: row.name, deletedAt: new Date(now()).toISOString() }]);
    }
    this.o.afterStep?.('files', row.uid);
    db.transaction(() => {
      db.prepare('DELETE FROM images WHERE entity_id = ? AND file_sha256 = ?').run(row.image_id, sha);
      if (!shared) {
        db.prepare('DELETE FROM image_sources WHERE file_sha256 = ?').run(sha);
        db.prepare('DELETE FROM map_tiles WHERE sha256 = ?').run(sha);
        db.prepare('DELETE FROM image_files WHERE sha256 = ?').run(sha);
      }
      db.prepare("UPDATE image_bin SET state = 'deleted', deleted_at = ?, reason = NULL WHERE id = ?").run(
        now(),
        row.id,
      );
    })();
    this.o.afterStep?.('rows', row.uid);
    this.o.log?.info(
      { bin: row.uid, files, bytes, shared: shared > 0 },
      'wiki images: an image was deleted for good',
    );
    return { files, bytes, listed: !shared };
  }

  /** Removes a file (or a directory, recursively) off the event loop; one already gone is no error. */
  private async remove(p: string, dir = false): Promise<{ files: number; bytes: number }> {
    let files = 0;
    let bytes = 0;
    try {
      const s = await stat(p);
      if (dir && s.isDirectory()) {
        const count = async (d: string): Promise<void> => {
          for (const e of await readdir(d, { withFileTypes: true })) {
            const c = join(d, e.name);
            if (e.isDirectory()) await count(c);
            else {
              files++;
              bytes += (await stat(c)).size;
            }
          }
        };
        await count(p);
      } else {
        files = 1;
        bytes = s.size;
      }
    } catch {
      return { files: 0, bytes: 0 };
    }
    await rm(p, { force: true, recursive: dir });
    return { files, bytes };
  }

  /** Any staged original of the image under the art import's folder (a received file whose bytes were its source). */
  private async removeStaged(
    sources: readonly { source_sha256: string; source_bytes: number }[],
  ): Promise<{ files: number; bytes: number }> {
    const root = this.o.stagingDir;
    if (!root || !sources.length || !existsSync(root)) return { files: 0, bytes: 0 };
    const want = new Map(sources.map((s) => [s.source_bytes, new Set<string>()]));
    for (const s of sources) want.get(s.source_bytes)!.add(s.source_sha256);
    let files = 0;
    let bytes = 0;
    const walk = async (d: string, depth: number): Promise<void> => {
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        const p = join(d, e.name);
        if (e.isDirectory()) {
          if (depth < 2) await walk(p, depth + 1);
          continue;
        }
        if (!e.isFile()) continue;
        const size = (await stat(p).catch(() => null))?.size;
        const shas = size === undefined ? undefined : want.get(size);
        if (!shas) continue;
        const h = createHash('sha256')
          .update(await readFile(p))
          .digest('hex');
        if (!shas.has(h)) continue;
        await rm(p, { force: true });
        files++;
        bytes += size!;
      }
    };
    await walk(resolve(root), 0);
    return { files, bytes };
  }
}

/**
 * At start-up (step 5): every image on the list that this database still holds (a restored older database) is put in
 * the bin again as `forced`, its entity deleted by one revision of the bridge's (blocks that show it read "Deleted
 * image"), so the job deletes it again; and every image the database records as deleted for good is on the list (the
 * list is written before the rows, so a stop between them leaves nothing unlisted, but a list restored from an older
 * copy may lack some). An image whose entity was made after its list entry's deletion is the same picture imported
 * again, never one a restored database held: it stays, and its fingerprint comes off the list (`unlisted`). Returns
 * the counts.
 */
export function reconcileDeleted(
  svc: WikiService,
  dir: string,
): { again: number; listed: number; unlisted: number } {
  if (!existsSync(dir)) return { again: 0, listed: 0, unlisted: 0 };
  const list = readDeletedList(dir);
  const add: DeletedEntry[] = [];
  let unlisted = 0;
  for (const r of svc.db
    .prepare<[], { sha: string; name: string; at: number | null }>(
      `SELECT b.file_sha256 AS sha, b.name, b.deleted_at AS at FROM image_bin b WHERE b.state = 'deleted'
         AND NOT EXISTS (SELECT 1 FROM image_files f WHERE f.sha256 = b.file_sha256)`,
    )
    .all())
    if (!list.has(r.sha))
      add.push({ sha256: r.sha, name: r.name, deletedAt: new Date(r.at ?? 0).toISOString() });
  listDeleted(dir, add);
  let again = 0;
  if (list.size) {
    const held = svc.db
      .prepare<
        [],
        {
          id: number;
          uid: string;
          wiki_id: number;
          sha: string;
          name: string;
          deleted: number;
          bytes: number | null;
          made: number | null;
        }
      >(
        `SELECT e.id, e.uid, e.wiki_id, i.file_sha256 AS sha, e.display_name AS name, e.deleted, f.bytes,
                COALESCE(cr.applied_at, cr.created_at) AS made
           FROM images i JOIN entities e ON e.id = i.entity_id LEFT JOIN image_files f ON f.sha256 = i.file_sha256
           LEFT JOIN revisions cr ON cr.id = e.created_rev`,
      )
      .all()
      .filter((r) => list.has(r.sha));
    const madeAfter = new Set<string>();
    const deletedAgain = new Set<string>();
    for (const h of held) {
      // A restored older database cannot hold an image made after the deletion: that is the same picture imported
      // again, whose fingerprint was left on the list (a stop between the import and taking it off). It is live and
      // stays; its fingerprint comes off the list instead.
      const gone = Date.parse(list.get(h.sha)!.deletedAt);
      if (h.made !== null && Number.isFinite(gone) && h.made > gone) {
        madeAfter.add(h.sha);
        continue;
      }
      deletedAgain.add(h.sha);
      if (binnedRow(svc.db, h.id)?.forced) continue;
      const slug = svc.db
        .prepare<[number], { slug: string }>('SELECT slug FROM wikis WHERE id = ?')
        .get(h.wiki_id)!.slug;
      const now = svc.store.now();
      let revisionId: number | null = null;
      if (!h.deleted) {
        const r = svc.edit(
          slug,
          {
            author: DELETED_IMAGES_AUTHOR,
            summary: `${h.name} was deleted for good before this database's backup was taken: deleted again`,
          },
          [{ op: 'delete_entity', entity: h.uid, plain: true }],
        );
        revisionId = svc.db
          .prepare<[string], { id: number }>('SELECT id FROM revisions WHERE uid = ?')
          .get(r.revision)!.id;
      }
      svc.db
        .prepare(
          `UPDATE image_bin SET state = 'restored', reason = 'restored database' WHERE image_id = ? AND state IN ('waiting', 'deleting')`,
        )
        .run(h.id);
      svc.db
        .prepare(
          `INSERT INTO image_bin (uid, wiki_id, image_id, file_sha256, name, bytes, asked_by, revision_id, binned_at, due_at,
             state, reason, forced) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'deleting', ?, 1)`,
        )
        .run(
          svc.store.uid('bn'),
          h.wiki_id,
          h.id,
          h.sha,
          list.get(h.sha)?.name ?? h.name,
          h.bytes ?? 0,
          DELETED_IMAGES_AUTHOR,
          revisionId,
          now,
          now,
          `Deleted for good on ${dayWords(Date.parse(list.get(h.sha)!.deletedAt) || now)}; the restored database still held it.`,
        );
      again++;
    }
    unlisted = unlistDeleted(
      dir,
      [...madeAfter].filter((s) => !deletedAgain.has(s)),
    );
  }
  return { again, listed: add.length, unlisted };
}

/**
 * Step 4: whether reverting a revision would bring back an image deleted for good (or being deleted): the image entity
 * itself undeleted, an image block showing it, a fact naming it, a map showing it, a note or link of it. The first such
 * image, with when it went; null when the revert brings none back.
 */
export function bringsBackDeleted(
  db: Db,
  wikiId: number,
  target: number,
): { name: string; at: number | null } | null {
  const gone = db
    .prepare<[number], { id: number; uid: string; sha: string; name: string; at: number | null }>(
      `SELECT b.image_id AS id, e.uid, b.file_sha256 AS sha, b.name, b.deleted_at AS at FROM image_bin b
         JOIN entities e ON e.id = b.image_id WHERE b.wiki_id = ? AND b.state IN ('deleting', 'deleted')`,
    )
    .all(wikiId);
  if (!gone.length) return null;
  const byId = new Map(gone.map((g) => [g.id, g]));
  const byUid = new Map(gone.map((g) => [g.uid, g]));
  const bySha = new Map(gone.map((g) => [g.sha, g]));
  const hit = (g: (typeof gone)[number] | undefined) => (g ? { name: g.name, at: g.at } : null);
  for (const c of db
    .prepare<[number], { kind: string; item_id: number; before: string | null }>(
      'SELECT item_kind AS kind, item_id, before FROM changes WHERE revision_id = ? ORDER BY id',
    )
    .all(target)) {
    if (c.before === null) continue;
    const b = JSON.parse(c.before) as Record<string, unknown>;
    if (b.deleted === true) continue;
    if (c.kind === 'entity') {
      const h = hit(byId.get(c.item_id));
      if (h) return h;
    } else if (c.kind === 'block') {
      const content = b.content as { type?: string; image?: string; file?: string } | undefined;
      if (content?.type === 'image') {
        const h = hit(byUid.get(content.image ?? '') ?? bySha.get(content.file ?? ''));
        if (h) return h;
      }
    } else if (c.kind === 'fact') {
      const v = b.value as { entity?: string } | undefined;
      const side = b.side as { entity?: string } | undefined;
      const h = hit(
        byUid.get(v?.entity ?? '') ??
          byUid.get(side?.entity ?? '') ??
          byUid.get(typeof b.subject === 'string' ? b.subject : ''),
      );
      if (h) return h;
    }
  }
  for (const m of db
    .prepare<[number], { before: string | null }>(
      "SELECT before FROM map_changes WHERE revision_id = ? AND kind = 'map'",
    )
    .all(target)) {
    if (m.before === null) continue;
    const st = JSON.parse(m.before) as { image?: string; painted?: { image: string }[]; deleted?: boolean };
    if (st.deleted) continue;
    for (const u of [st.image ?? '', ...(st.painted ?? []).map((p) => p.image)]) {
      const h = hit(byUid.get(u));
      if (h) return h;
    }
  }
  for (const r of db
    .prepare<[number], { image_id: number; before: string | null }>(
      'SELECT image_id, before FROM image_changes WHERE revision_id = ?',
    )
    .all(target)) {
    if (r.before === null) continue;
    const st = JSON.parse(r.before) as { from?: string; to?: string; image?: string; deleted?: boolean };
    if (st.deleted) continue;
    const h = hit(byId.get(r.image_id) ?? byUid.get(st.from ?? '') ?? byUid.get(st.to ?? ''));
    if (h) return h;
  }
  return null;
}

/**
 * After a revert (src/wiki/revisions.ts): an image whose bin revision was reverted, and which is live again, leaves the
 * bin (`restored`); an image taken out by a revert that is itself reverted, and deleted again, goes back in to wait.
 */
export function afterRevert(db: Db, target: number, rev: number, now: number): void {
  for (const r of db
    .prepare<[number], { id: number; image_id: number }>(
      "SELECT id, image_id FROM image_bin WHERE revision_id = ? AND state = 'waiting'",
    )
    .all(target))
    if (!(
      db.prepare<[number], { deleted: number }>('SELECT deleted FROM entities WHERE id = ?').get(r.image_id)
        ?.deleted ?? 1
    ))
      db.prepare(
        "UPDATE image_bin SET state = 'restored', restored_at = ?, restored_rev = ? WHERE id = ?",
      ).run(now, rev, r.id);
  for (const r of db
    .prepare<[number], { id: number; image_id: number; due_at: number }>(
      "SELECT id, image_id, due_at FROM image_bin WHERE restored_rev = ? AND state = 'restored'",
    )
    .all(target))
    if (
      db.prepare<[number], { deleted: number }>('SELECT deleted FROM entities WHERE id = ?').get(r.image_id)
        ?.deleted
    )
      db.prepare(
        "UPDATE image_bin SET state = 'waiting', restored_at = NULL, restored_rev = NULL, due_at = ? WHERE id = ?",
      ).run(Math.max(r.due_at, now), r.id);
}

/** Whether a file is an image deleted for good (its record gone, its row in the bin deleted). */
export function deletedImageName(db: Db, sha: string): string | null {
  if (!FILE_SHA.test(sha)) return null;
  if (db.prepare('SELECT 1 FROM image_files WHERE sha256 = ?').get(sha)) return null;
  return (
    db
      .prepare<[string], { name: string }>(
        "SELECT name FROM image_bin WHERE file_sha256 = ? AND state = 'deleted' ORDER BY id DESC LIMIT 1",
      )
      .get(sha)?.name ?? null
  );
}
