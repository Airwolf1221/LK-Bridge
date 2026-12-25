/**
 * W5a.2 (ADR 0134; design topic 7, the reader's gallery): what the reader's gallery shows, and the owner's edits of it.
 *
 * Reads (as of the reader's date: an image whose period is dated shows only within those dates):
 *
 * - {@link entityGallery}: an entity's Gallery tab. Approved references first, then alternatives, then mood, each
 *   grouped by outfit, then split only by a dated period or a short form (UI-4, src/wiki/period-heading.ts); a person's
 *   includes its lives' images, labelled by life; couple art is listed in
 *   each depicted entity's gallery (the same image, never a copy). Unreviewed images come in a section of their own
 *   (shown collapsed, with a count); retired ones only when asked.
 * - {@link imagePage}: an image's own page: the image, what it depicts (and whose main portrait it is), its outfits and
 *   periods, its notes, its links (a sequence in order), the documents it is embedded in, and its batches.
 * - {@link galleryList}: the wiki-wide Gallery page: filtered by authority, depicts, outfit, period, batch or
 *   unidentified, oldest first, paged; with the Unreviewed count it opens on.
 *
 * Edits, each one owner revision (revertible on Wiki review, live on the wiki event): {@link saveImageNote},
 * {@link changeImageLink}, {@link makeMainPortrait}, and {@link bulkChange} (many images, one revision). The image's own
 * facts are edited in place through the reader's fact editor, as any entity's.
 */
import * as z from 'zod';
import {
  AUTHORITY_ORDER,
  authorityOf,
  authorityRank,
  imageApplies,
  selfAndLives,
  type AuthorityLevel,
  type GalleryImage,
  type Moment,
  galleryImage,
  imagesDepicting,
} from './gallery.js';
import {
  ARTIST_FIELD,
  CREDIT_NOTE_FIELD,
  SOURCE_FIELD,
  isUnknownArtist,
  normCredit,
} from './images/credits.js';
import { imageNoteState, noteVersion, regionSchema, IMAGE_LINK_RELS, type Region } from './images/records.js';
import { imageUrlOf } from './images/store.js';
import { thumbUrlOf } from './images/thumbs.js';
import { cleanTextDate } from './written-dates.js';
import { byHeading, outfitHeading, type PeriodHeading } from './period-heading.js';
import { applyOwner, dateInputSchema, readDateInput } from './owner-facts.js';
import { readerHref } from './render.js';
import { resolve } from './reader.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';

export const AUTHORITY_LABELS: Record<AuthorityLevel, string> = {
  approved_reference: 'Approved references',
  alternative: 'Alternatives',
  mood: 'Mood',
  unreviewed: 'Unreviewed',
  retired: 'Retired',
};

/** An image as the reader's grids show it. */
export interface GalleryTile {
  readonly uid: string;
  readonly name: string;
  readonly href: string;
  readonly src: string;
  readonly thumb: string;
  readonly large: string;
  readonly width: number;
  readonly height: number;
  readonly authority: AuthorityLevel;
  readonly life: { uid: string; name: string } | null;
  readonly outfits: readonly { uid: string; name: string }[];
  readonly periods: readonly { text: string; dated: boolean }[];
  readonly applies: boolean;
  /** FB-148: its credits: the artists (“Unknown” when the owner chose “Artist unknown”), the source and a note. */
  readonly artists: readonly string[];
  readonly source: string | null;
  readonly creditNote: string | null;
}

export function tileOf(svc: WikiService, g: GalleryImage): GalleryTile {
  const e = svc.store.entity(g.id);
  return {
    uid: g.uid,
    name: g.name,
    href: readerHref(e.slug),
    src: imageUrlOf(g.sha),
    thumb: thumbUrlOf(g.sha, 320),
    large: thumbUrlOf(g.sha, 1280),
    width: g.width,
    height: g.height,
    authority: g.authority,
    life: g.life,
    outfits: g.outfits,
    periods: g.periods,
    applies: g.applies,
    artists: g.artists,
    source: g.source,
    creditNote: g.creditNote,
  };
}

/** UI-4: a smaller heading under an outfit (null label: the pictures whose periods give none, shown first). */
export interface GalleryPart {
  readonly key: string;
  readonly label: string | null;
  readonly images: readonly GalleryTile[];
}

/** UI-4: one outfit (or set worn together), its pictures in order, split by period only where the period says something. */
export interface GalleryGroup {
  readonly key: string;
  readonly label: string;
  readonly images: readonly GalleryTile[];
  readonly parts: readonly GalleryPart[];
}

export interface GallerySection {
  readonly authority: AuthorityLevel;
  readonly label: string;
  readonly count: number;
  readonly groups: readonly GalleryGroup[];
}

/** UI-4 (ADR 0134): pictures grouped by outfit, by uid; named outfits by name, “No outfit given” last. */
export function groupByOutfit(svc: WikiService, imgs: readonly GalleryImage[]): GalleryGroup[] {
  type Part = { h: PeriodHeading | null; images: GalleryTile[] };
  const groups = new Map<string, { key: string; label: string; parts: Map<string, Part> }>();
  for (const g of imgs) {
    const o = outfitHeading(g.outfits);
    const grp = groups.get(o.key) ?? { ...o, parts: new Map<string, Part>() };
    const pk = g.period?.key ?? '';
    const part = grp.parts.get(pk) ?? { h: g.period, images: [] };
    part.images.push(tileOf(svc, g));
    grp.parts.set(pk, part);
    groups.set(o.key, grp);
  }
  return [...groups.values()]
    .sort(
      (x, y) =>
        Number(x.key === '') - Number(y.key === '') ||
        x.label.localeCompare(y.label) ||
        x.key.localeCompare(y.key),
    )
    .map((grp) => {
      const parts = [...grp.parts.entries()]
        .sort(([, a], [, b]) => byHeading(a.h, b.h))
        .map(([key, p]) => ({ key, label: p.h?.label ?? null, images: p.images }));
      return { key: grp.key, label: grp.label, images: parts.flatMap((p) => p.images), parts };
    });
}

/** An entity's Gallery tab, as of `q`. */
export function entityGallery(
  svc: WikiService,
  slug: string,
  ref: string,
  q: Moment | null,
  o: { retired?: boolean } = {},
): {
  entity: { uid: string; name: string; type: string };
  sections: GallerySection[];
  unreviewed: { count: number; images: GalleryTile[] };
  retired: { count: number; images: GalleryTile[] | null };
  otherPeriods: number;
  total: number;
} {
  const w = svc.wiki(slug);
  const arrival = resolve(svc, slug, ref);
  const e = svc.store.entity(arrival.uid);
  const all = imagesDepicting(svc, w.id, selfAndLives(svc.db, e.id), q);
  const shown = all.filter((g) => g.applies);
  const of = (a: AuthorityLevel) => shown.filter((g) => g.authority === a);
  const sections: GallerySection[] = (['approved_reference', 'alternative', 'mood'] as const)
    .map((a) => {
      const imgs = of(a);
      const ordered = groupByOutfit(svc, imgs);
      return { authority: a, label: AUTHORITY_LABELS[a], count: imgs.length, groups: ordered };
    })
    .filter((s) => s.count > 0);
  const retired = of('retired');
  return {
    entity: { uid: e.uid, name: e.display_name, type: e.type_key },
    sections,
    unreviewed: { count: of('unreviewed').length, images: of('unreviewed').map((g) => tileOf(svc, g)) },
    retired: { count: retired.length, images: o.retired ? retired.map((g) => tileOf(svc, g)) : null },
    otherPeriods: all.length - shown.length,
    total: all.length,
  };
}

/** The image entity a reference names, live, in this wiki. */
function imageIn(svc: WikiService, slug: string, ref: string) {
  const w = svc.wiki(slug);
  const uid = resolve(svc, slug, ref).uid;
  const e = svc.store.follow(svc.store.entity(uid));
  if (e.wiki_id !== w.id || e.deleted) throw new WikiError('NOT_FOUND', `No image ${ref}.`);
  if (e.type_key !== 'image') throw new WikiError('INVALID', `${e.display_name} is not an image.`);
  return e;
}

/** An image's own page. */
export function imagePage(svc: WikiService, slug: string, ref: string, q: Moment | null) {
  const e = imageIn(svc, slug, ref);
  const g = galleryImage(svc, e.id, q);
  if (!g) throw new WikiError('NOT_FOUND', `${e.display_name} has no stored file.`);
  const depicts = svc.db
    .prepare<[number], { fact: string; id: number }>(
      "SELECT uid AS fact, value_entity AS id FROM facts WHERE subject_id = ? AND property = 'depicts' AND deleted = 0 AND value_entity IS NOT NULL ORDER BY id",
    )
    .all(e.id)
    .map((d) => {
      const t = svc.store.entity(d.id);
      const portraits = svc.db
        .prepare<[number, number], { uid: string; start_date: string | null; end_date: string | null }>(
          "SELECT uid, start_date, end_date FROM facts WHERE subject_id = ? AND property = 'main_portrait' AND deleted = 0 AND value_entity = ? ORDER BY id",
        )
        .all(t.id, e.id);
      return {
        fact: d.fact,
        uid: t.uid,
        name: t.display_name,
        type: t.type_key,
        href: readerHref(t.slug),
        mainPortrait: portraits.map((p) => p.uid),
      };
    });
  const notes = svc.db
    .prepare<[number], { uid: string; region: string; text: string; canon: number | null; rulings: string }>(
      'SELECT uid, region, text, canon, rulings FROM image_notes WHERE image_id = ? AND deleted = 0 ORDER BY id',
    )
    .all(e.id)
    .map((n) => {
      const region = JSON.parse(n.region) as Region;
      const canon = n.canon === null ? null : n.canon === 1;
      const rulings = JSON.parse(n.rulings) as string[];
      return {
        uid: n.uid,
        region,
        text: n.text,
        canon,
        rulings: rulings.length,
        // DASH-8 (#330): the form sends it back, so a change made meanwhile is not undone.
        version: noteVersion({ region, text: n.text, canon, rulings }),
      };
    });
  const linkRows = svc.db
    .prepare<
      [number, number],
      { from_image: number; rel: string; to_image: number; position: number | null }
    >(
      `SELECT from_image, rel, to_image, position FROM image_links WHERE (from_image = ? OR to_image = ?)
        ORDER BY rel, from_image, COALESCE(position, 1e9), to_image`,
    )
    .all(e.id, e.id);
  const tile = (id: number) => {
    const x = galleryImage(svc, id, q);
    return x ? tileOf(svc, x) : null;
  };
  const links = linkRows
    .map((l) => {
      const other = l.from_image === e.id ? l.to_image : l.from_image;
      const t = tile(other);
      return t
        ? {
            rel: l.rel,
            direction: l.from_image === e.id ? ('outgoing' as const) : ('incoming' as const),
            position: l.position,
            image: t,
          }
        : null;
    })
    .filter((x) => x !== null);
  // A sequence in order: the sequences it heads, and those it is in (with their heads), each from first to last.
  const sequences = [...new Set(linkRows.filter((l) => l.rel === 'sequence').map((l) => l.from_image))].map(
    (head) => ({
      head: tile(head),
      images: svc.db
        .prepare<[number], { to_image: number }>(
          "SELECT to_image FROM image_links WHERE from_image = ? AND rel = 'sequence' ORDER BY COALESCE(position, 1e9), to_image",
        )
        .all(head)
        .map((r) => tile(r.to_image))
        .filter((x) => x !== null),
    }),
  );
  const documents = svc.db
    .prepare<[string], { uid: string; name: string; entity_id: number | null }>(
      `SELECT DISTINCT d.uid, d.name, d.entity_id FROM blocks b JOIN documents d ON d.id = b.document_id
        WHERE b.deleted = 0 AND d.deleted = 0 AND instr(b.content, ?) > 0 ORDER BY d.name`,
    )
    .all(`"image":"${e.uid}"`)
    .map((d) => {
      const owner = d.entity_id !== null ? svc.store.entity(d.entity_id) : null;
      return {
        uid: d.uid,
        name: d.name,
        entity: owner ? { uid: owner.uid, name: owner.display_name } : null,
        href: owner ? `${readerHref(owner.slug)}/${d.uid}` : `/ui/w/doc/${d.uid}`,
      };
    });
  const batches = svc.db
    .prepare<[number], { uid: string; name: string; file_name: string | null; held: number }>(
      `SELECT b.uid, b.name, i.file_name, i.held FROM image_batch_items i JOIN image_batches b ON b.id = i.batch_id
        WHERE i.image_id = ? ORDER BY b.id`,
    )
    .all(e.id)
    .map((b) => ({ uid: b.uid, name: b.name, file: b.file_name, held: b.held === 1 }));
  return {
    ...tileOf(svc, g),
    depicts,
    notes,
    links,
    sequences,
    documents,
    batches,
  };
}

// ------------------------------------------------------------------------------------------- the Gallery page

export const galleryFilterSchema = z
  .object({
    authority: z.enum([...AUTHORITY_ORDER, 'all']).optional(),
    depicts: z.string().min(1).max(300).optional(),
    outfit: z.string().min(1).max(300).optional(),
    period: z.string().min(1).max(200).optional(),
    batch: z
      .string()
      .regex(/^ib_[0-9a-z]{16}$/)
      .optional(),
    unidentified: z.boolean().optional(),
    /** FB-148: the images by an artist (compared with case, spacing and punctuation set aside). */
    artist: z.string().trim().min(1).max(200).optional(),
    /** FB-148: the images with no artist recorded (“Artist unknown” is recorded). */
    noArtist: z.boolean().optional(),
  })
  .strict();
export type GalleryFilter = z.infer<typeof galleryFilterSchema>;

const AUTHORITY_SQL = `COALESCE((SELECT a.value_text FROM facts a WHERE a.subject_id = e.id AND a.property = 'authority'
  AND a.deleted = 0 ORDER BY a.id DESC LIMIT 1), 'unreviewed')`;

/** The images the Gallery page lists: the filter's, oldest first, a page at a time after the image id `after`. */
/** W5a: the images with no ruling on their authority yet (the Gallery's Unreviewed; W4f: Overview's Wiki card too). */
export function unreviewedImages(svc: WikiService, wikiId: number): number {
  return svc.db
    .prepare<[number], { n: number }>(
      `SELECT COUNT(*) AS n FROM images i CROSS JOIN entities e ON i.entity_id = e.id
        WHERE e.deleted = 0 AND e.wiki_id = ? AND ${AUTHORITY_SQL} = 'unreviewed'`,
    )
    .get(wikiId)!.n;
}

/**
 * FB-148: the artists recorded on the wiki's images, for the Gallery page's filter: each once (as first written, the
 * same name in another case or spacing counted with it), with how many live images it is recorded on, A–Z.
 */
export function galleryArtists(svc: WikiService, wikiId: number): { name: string; count: number }[] {
  const by = new Map<string, { name: string; images: Set<number> }>();
  for (const r of svc.db
    .prepare<[number], { subject_id: number; t: string }>(
      `SELECT a.subject_id, a.value_text AS t FROM facts a JOIN entities e ON e.id = a.subject_id
        WHERE a.wiki_id = ? AND a.property = '${ARTIST_FIELD}' AND a.deleted = 0 AND e.deleted = 0
          AND a.value_text IS NOT NULL ORDER BY a.id`,
    )
    .all(wikiId)) {
    const n = normCredit(r.t);
    const x = by.get(n) ?? { name: r.t, images: new Set<number>() };
    x.images.add(r.subject_id);
    by.set(n, x);
  }
  return [...by.values()]
    .map((x) => ({ name: x.name, count: x.images.size }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en-GB', { sensitivity: 'base' }));
}

export function galleryList(
  svc: WikiService,
  slug: string,
  f: GalleryFilter,
  page: { after?: number; limit: number },
  q: Moment | null,
): {
  total: number;
  unreviewed: number;
  images: (GalleryTile & { id: number })[];
  next: number | null;
  batches: { uid: string; name: string; source: string; state: string; count: number; createdAt: number }[];
  artists: { name: string; count: number }[];
} {
  const w = svc.wiki(slug);
  const where: string[] = ['e.deleted = 0', 'e.wiki_id = ?'];
  const params: (number | string)[] = [w.id];
  const authority =
    f.authority ??
    (f.unidentified || f.batch || f.depicts || f.outfit || f.artist || f.noArtist ? 'all' : 'unreviewed');
  if (authority !== 'all') {
    where.push(`${AUTHORITY_SQL} = ?`);
    params.push(authority);
  }
  if (f.unidentified)
    where.push(
      "NOT EXISTS (SELECT 1 FROM facts d WHERE d.subject_id = e.id AND d.property = 'depicts' AND d.deleted = 0)",
    );
  if (f.depicts) {
    const t = svc.store.entity(resolve(svc, slug, f.depicts).uid);
    const ids = selfAndLives(svc.db, t.id);
    where.push(
      `EXISTS (SELECT 1 FROM facts d WHERE d.subject_id = e.id AND d.property = 'depicts' AND d.deleted = 0
        AND d.value_entity IN (${ids.map(() => '?').join(', ')}))`,
    );
    params.push(...ids);
  }
  if (f.outfit) {
    const t = svc.store.entity(resolve(svc, slug, f.outfit).uid);
    where.push(
      "EXISTS (SELECT 1 FROM facts o WHERE o.subject_id = e.id AND o.property = 'outfit' AND o.deleted = 0 AND o.value_entity = ?)",
    );
    params.push(t.id);
  }
  if (f.period) {
    where.push(
      "EXISTS (SELECT 1 FROM facts p WHERE p.subject_id = e.id AND p.property = 'period' AND p.deleted = 0 AND p.value_text LIKE ? ESCAPE '\\')",
    );
    params.push(`%${f.period.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  }
  if (f.artist) {
    // Compared as the credits compare names; the few artist facts of a wiki are read once, not per image.
    const want = normCredit(f.artist);
    const ids = svc.db
      .prepare<[number], { subject_id: number; t: string }>(
        `SELECT a.subject_id, a.value_text AS t FROM facts a WHERE a.wiki_id = ? AND a.property = '${ARTIST_FIELD}'
          AND a.deleted = 0 AND a.value_text IS NOT NULL`,
      )
      .all(w.id)
      .filter((r) => normCredit(r.t) === want)
      .map((r) => r.subject_id);
    where.push(`e.id IN (SELECT value FROM json_each(?))`);
    params.push(JSON.stringify(ids));
  }
  if (f.noArtist)
    where.push(
      `NOT EXISTS (SELECT 1 FROM facts a WHERE a.subject_id = e.id AND a.property = '${ARTIST_FIELD}' AND a.deleted = 0)`,
    );
  if (f.batch) {
    const b = svc.db
      .prepare<[string, number], { id: number }>('SELECT id FROM image_batches WHERE uid = ? AND wiki_id = ?')
      .get(f.batch, w.id);
    if (!b) throw new WikiError('NOT_FOUND', `No batch ${f.batch}.`);
    where.push('e.id IN (SELECT image_id FROM image_batch_items WHERE batch_id = ?)');
    params.push(b.id);
  }
  const from = `FROM entities e JOIN images i ON i.entity_id = e.id WHERE ${where.join(' AND ')}`;
  const total = svc.db
    .prepare<(number | string)[], { n: number }>(`SELECT COUNT(*) AS n ${from}`)
    .get(...params)!.n;
  const ids = svc.db
    .prepare<(number | string)[], { id: number }>(`SELECT e.id ${from} AND e.id > ? ORDER BY e.id LIMIT ?`)
    .all(...params, page.after ?? 0, page.limit + 1)
    .map((r) => r.id);
  const images = ids
    .slice(0, page.limit)
    .map((id) => galleryImage(svc, id, q))
    .filter((g) => g !== null)
    .map((g) => ({ ...tileOf(svc, g), id: g.id }));
  const unreviewed = unreviewedImages(svc, w.id);
  const batches = svc.db
    .prepare<
      [number],
      { uid: string; name: string; source: string; state: string; count: number; created_at: number }
    >(
      `SELECT b.uid, b.name, b.source, b.state, b.created_at,
              (SELECT COUNT(*) FROM image_batch_items i WHERE i.batch_id = b.id) AS count
         FROM image_batches b WHERE b.wiki_id = ? ORDER BY b.created_at DESC, b.id DESC LIMIT 200`,
    )
    .all(w.id)
    .map((b) => ({
      uid: b.uid,
      name: b.name,
      source: b.source,
      state: b.state,
      count: b.count,
      createdAt: b.created_at,
    }));
  return {
    total,
    unreviewed,
    images,
    next: ids.length > page.limit ? (images[images.length - 1]?.id ?? null) : null,
    batches,
    artists: galleryArtists(svc, w.id),
  };
}

// ------------------------------------------------------------------------------------------- the owner's edits

const UID = /^e_[0-9a-z]{16}$/;
const NOTE = /^in_[0-9a-z]{16}$/;

export const imageNoteEditSchema = z
  .object({
    image: z.string().regex(UID),
    /** Absent: a new note. */
    note: z.string().regex(NOTE).optional(),
    region: regionSchema.optional(),
    text: z.string().trim().min(1).max(2000).optional(),
    /** true: what the region shows is canon; false: it is not; null: a note only. */
    canon: z.boolean().nullable().optional(),
    delete: z.literal(true).optional(),
    /** DASH-8 (#330): the note's version the form was opened on (the image page's `notes[].version`). */
    version: z.string().min(1).max(64).optional(),
  })
  .strict();

const canonWords = (c: boolean | null) =>
  c === null ? 'a note only' : c ? 'what it shows is canon' : 'what it shows is not canon';

/** Adds, moves, rewords or deletes a note pinned to an image: one owner revision. */
export function saveImageNote(svc: WikiService, slug: string, input: z.infer<typeof imageNoteEditSchema>) {
  const img = imageIn(svc, slug, input.image);
  let op: Record<string, unknown>;
  let words: string;
  if (!input.note) {
    if (!input.region || !input.text) throw new WikiError('INVALID', 'A new note has a region and words.');
    op = {
      op: 'add_image_note',
      image: img.uid,
      region: input.region,
      text: input.text,
      ...(input.canon !== undefined ? { canon: input.canon } : {}),
    };
    words = `Added a note to ${img.display_name}`;
  } else if (input.delete) {
    op = { op: 'delete_image_note', note: input.note };
    words = `Deleted a note on ${img.display_name}`;
  } else {
    // DASH-8 (#330): a form opened before an agent changed the note is refused, saying what it says now; the form
    // sends only what the owner changed, so saving again keeps the agent's other changes.
    if (input.version !== undefined) {
      const cur = imageNoteState(svc.store, input.note);
      if (cur && !cur.state.deleted && cur.wikiId === svc.wiki(slug).id) {
        const now = noteVersion(cur.state);
        // DASH-8b (#394): a drag sends only the region; refused, the note goes back where it is now.
        const move = input.region !== undefined && input.text === undefined && input.canon === undefined;
        if (now !== input.version)
          throw new WikiError(
            'CONFLICT',
            move
              ? 'Not moved: this note was moved or changed since the picture was opened. It is back where it is now; drag it again to move it.'
              : `Not changed: this note was changed since you opened it. It now reads “${cur.state.text}” (${canonWords(cur.state.canon)}). Your changes are still in the form: save again to put them over it (only what you changed is sent).`,
            {
              note: input.note,
              version: now,
              text: cur.state.text,
              canon: cur.state.canon,
              region: cur.state.region,
            },
          );
      }
    }
    op = {
      op: 'edit_image_note',
      note: input.note,
      ...(input.region ? { region: input.region } : {}),
      ...(input.text ? { text: input.text } : {}),
      ...(input.canon !== undefined ? { canon: input.canon } : {}),
    };
    words =
      input.region && !input.text
        ? `Moved a note on ${img.display_name}`
        : `Changed a note on ${img.display_name}`;
  }
  const r = applyOwner(svc, slug, [op], {}, words);
  return { revision: r.revision };
}

export const imageLinkEditSchema = z
  .object({
    from: z.string().regex(UID),
    rel: z.enum(IMAGE_LINK_RELS),
    to: z.string().regex(UID),
    position: z.number().int().min(0).max(100000).optional(),
    remove: z.literal(true).optional(),
  })
  .strict();

/** Links two images (a variant, the same outfit, a sequence and its place), or unlinks them: one owner revision. */
export function changeImageLink(svc: WikiService, slug: string, input: z.infer<typeof imageLinkEditSchema>) {
  const from = imageIn(svc, slug, input.from);
  const to = imageIn(svc, slug, input.to);
  const op = input.remove
    ? { op: 'unlink_images', from: from.uid, rel: input.rel, to: to.uid }
    : {
        op: 'link_images',
        from: from.uid,
        rel: input.rel,
        to: to.uid,
        ...(input.position !== undefined ? { position: input.position } : {}),
      };
  const r = applyOwner(
    svc,
    slug,
    [op],
    {},
    `${input.remove ? 'Unlinked' : 'Linked'} ${from.display_name} and ${to.display_name} (${input.rel.replace('_', ' ')})`,
  );
  return { revision: r.revision };
}

export const mainPortraitSchema = z
  .object({
    image: z.string().regex(UID),
    entity: z.string().regex(UID),
    start: dateInputSchema.optional(),
    end: dateInputSchema.optional(),
  })
  .strict();

/**
 * Makes an image an entity's main portrait (from and to optional dates): one owner revision. The owner's choice is an
 * approved reference: an image not yet one is approved in the same revision (the owner rules by choosing it). An
 * undated choice replaces the entity's earlier undated one; a dated one stands beside the others, the latest begun
 * holding where they overlap.
 */
export function makeMainPortrait(svc: WikiService, slug: string, input: z.infer<typeof mainPortraitSchema>) {
  const img = imageIn(svc, slug, input.image);
  const who = svc.store.follow(svc.store.entity(input.entity));
  const ops: unknown[] = [];
  const authority = svc.db
    .prepare<[number], { uid: string; v: string | null }>(
      "SELECT uid, value_text AS v FROM facts WHERE subject_id = ? AND property = 'authority' AND deleted = 0 ORDER BY id DESC LIMIT 1",
    )
    .get(img.id);
  if (authority?.v !== 'approved_reference')
    ops.push(
      authority
        ? { op: 'set_fact', fact: authority.uid, value: { enum: 'approved_reference' } }
        : { op: 'set_fact', subject: img.uid, property: 'authority', value: { enum: 'approved_reference' } },
    );
  const start = input.start ? readDateInput(svc, slug, input.start).date : null;
  const end = input.end ? readDateInput(svc, slug, input.end).date : null;
  if (!start && !end)
    for (const f of svc.db
      .prepare<[number], { uid: string }>(
        "SELECT uid FROM facts WHERE subject_id = ? AND property = 'main_portrait' AND deleted = 0 AND start_date IS NULL AND end_date IS NULL",
      )
      .all(who.id))
      ops.push({ op: 'retract_fact', fact: f.uid });
  ops.push({
    op: 'set_fact',
    subject: who.uid,
    property: 'main_portrait',
    value: { entity: img.uid },
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
  });
  const r = applyOwner(svc, slug, ops, {}, `Made ${img.display_name} ${who.display_name}’s main portrait`);
  return { revision: r.revision };
}

const uidList = z.array(z.string().regex(UID)).max(500);

export const bulkChangeSchema = z
  .object({
    images: z.array(z.string().regex(UID)).min(1).max(2000),
    authority: z.enum(AUTHORITY_ORDER).optional(),
    depicts: z.object({ add: uidList.optional(), remove: uidList.optional() }).strict().optional(),
    outfit: z.object({ add: uidList.optional(), remove: uidList.optional() }).strict().optional(),
    period: z
      .object({
        add: z.string().trim().min(1).max(200).optional(),
        remove: z.string().trim().min(1).max(200).optional(),
      })
      .strict()
      .optional(),
    /** FB-148: the credits: artists added or removed; the source and the note set (null takes them away). */
    artist: z
      .object({
        add: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
        remove: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
      })
      .strict()
      .optional(),
    source: z.string().trim().min(1).max(500).nullable().optional(),
    creditNote: z.string().trim().min(1).max(500).nullable().optional(),
    summary: z.string().trim().min(1).max(300).optional(),
  })
  .strict();
export type BulkChange = z.infer<typeof bulkChangeSchema>;

/**
 * The operations that give `images` a batch's or a bulk change's choices: an authority (the image's single value, set),
 * entities depicted and outfits added or removed, a period added or removed. Nothing for a value an image already has.
 */
/**
 * A period's fact: its words, and, when they read as a date of the world's calendar ("4A 300"), that date as its start
 * and end, as the LegendKeeper import dates one (so the image applies only then); a form ("her youth") stays undated.
 */
export function periodFact(svc: WikiService, wikiId: number, text: string): Record<string, unknown> {
  let date: unknown;
  try {
    date = cleanTextDate(svc.store.calendar(wikiId), text);
  } catch {
    date = null; // A wiki without a calendar: the period stays words.
  }
  return { value: { text }, ...(date ? { start: date, end: date } : {}) };
}

export function choiceOps(
  svc: WikiService,
  imageIds: readonly number[],
  c: Omit<BulkChange, 'images' | 'summary'>,
  subjectOf: (id: number) => string = (id) => svc.store.entity(id).uid,
  /**
   * W5a.3 (ADR 0139): an agent's change cites the owner's rulings for an authority other than unreviewed; its authority
   * then comes after the image's other facts, so the revision checks the rulings against what the image depicts.
   */
  o: { rulings?: readonly string[] } = {},
): unknown[] {
  const ops: unknown[] = [];
  const facts = svc.db.prepare<
    [number, string],
    { uid: string; value_text: string | null; value_entity: number | null }
  >(
    'SELECT uid, value_text, value_entity FROM facts WHERE subject_id = ? AND property = ? AND deleted = 0 ORDER BY id',
  );
  const entityIds = (uids: readonly string[] | undefined) =>
    (uids ?? []).map((u) => svc.store.follow(svc.store.entity(u)));
  const addDepicts = entityIds(c.depicts?.add);
  const removeDepicts = entityIds(c.depicts?.remove);
  const addOutfits = entityIds(c.outfit?.add);
  const removeOutfits = entityIds(c.outfit?.remove);
  for (const o of [...addOutfits, ...removeOutfits])
    if (o.type_key !== 'outfit') throw new WikiError('INVALID', `${o.display_name} is not an outfit.`);
  const wikiOf = (id: number) => svc.store.entity(id).wiki_id;
  const cites = (o.rulings?.length ?? 0) > 0 && c.authority !== undefined && c.authority !== 'unreviewed';
  for (const id of imageIds) {
    const subject = subjectOf(id);
    const authority: unknown[] = [];
    if (c.authority) {
      const had = facts.all(id, 'authority');
      const last = had[had.length - 1];
      const rulings = cites ? { rulings: [...o.rulings!] } : {};
      if (!last)
        authority.push({
          op: 'set_fact',
          subject,
          property: 'authority',
          value: { enum: c.authority },
          ...rulings,
        });
      else if (last.value_text !== c.authority)
        authority.push({ op: 'set_fact', fact: last.uid, value: { enum: c.authority }, ...rulings });
    }
    if (!cites) ops.push(...authority);
    for (const [prop, add, remove] of [
      ['depicts', addDepicts, removeDepicts],
      ['outfit', addOutfits, removeOutfits],
    ] as const) {
      if (!add.length && !remove.length) continue;
      const had = facts.all(id, prop);
      for (const t of add)
        if (!had.some((f) => f.value_entity === t.id))
          ops.push({ op: 'set_fact', subject, property: prop, value: { entity: t.uid } });
      for (const t of remove)
        for (const f of had.filter((x) => x.value_entity === t.id))
          ops.push({ op: 'retract_fact', fact: f.uid });
    }
    if (c.period?.add || c.period?.remove) {
      const had = facts.all(id, 'period');
      if (c.period.add && !had.some((f) => f.value_text === c.period!.add))
        ops.push({
          op: 'set_fact',
          subject,
          property: 'period',
          ...periodFact(svc, wikiOf(id), c.period.add),
        });
      if (c.period.remove)
        for (const f of had.filter((x) => x.value_text === c.period!.remove))
          ops.push({ op: 'retract_fact', fact: f.uid });
    }
    // FB-148: the credits. An artist is compared with case, spacing and punctuation set aside.
    if (c.artist?.add?.length || c.artist?.remove?.length) {
      const had = facts.all(id, ARTIST_FIELD);
      const has = (a: string) =>
        had.some((f) => f.value_text !== null && normCredit(f.value_text) === normCredit(a));
      const removing = new Set((c.artist.remove ?? []).map(normCredit));
      for (const f of had)
        if (f.value_text !== null && removing.has(normCredit(f.value_text)))
          ops.push({ op: 'retract_fact', fact: f.uid });
      const adding = [...new Map((c.artist.add ?? []).map((a) => [normCredit(a), a])).values()];
      // “Artist unknown” and a named artist do not stand together: choosing one takes the other away.
      const unknownChosen = adding.some(isUnknownArtist);
      for (const f of had)
        if (
          f.value_text !== null &&
          !removing.has(normCredit(f.value_text)) &&
          adding.length &&
          (unknownChosen ? !isUnknownArtist(f.value_text) : isUnknownArtist(f.value_text))
        )
          ops.push({ op: 'retract_fact', fact: f.uid });
      for (const a of adding)
        if (!has(a)) ops.push({ op: 'set_fact', subject, property: ARTIST_FIELD, value: { text: a } });
    }
    for (const [prop, value] of [
      [SOURCE_FIELD, c.source],
      [CREDIT_NOTE_FIELD, c.creditNote],
    ] as const) {
      if (value === undefined) continue;
      const had = facts.all(id, prop);
      if (value === null) {
        for (const f of had) ops.push({ op: 'retract_fact', fact: f.uid });
        continue;
      }
      const [first, ...rest] = had;
      if (!first) ops.push({ op: 'set_fact', subject, property: prop, value: { text: value } });
      else if (first.value_text !== value)
        ops.push({ op: 'set_fact', fact: first.uid, value: { text: value } });
      for (const f of rest) ops.push({ op: 'retract_fact', fact: f.uid });
    }
    if (cites) ops.push(...authority);
  }
  return ops;
}

/** One change to many images (the Gallery page's selection): one owner revision, or nothing when nothing changes. */
export function bulkChange(
  svc: WikiService,
  slug: string,
  input: BulkChange,
): { revision: string | null; images: number; changes: number } {
  const w = svc.wiki(slug);
  const ids = [...new Set(input.images)].map((u) => {
    const e = svc.store.follow(svc.store.entity(u));
    if (e.wiki_id !== w.id || e.deleted || e.type_key !== 'image')
      throw new WikiError('NOT_FOUND', `No image ${u}.`);
    return e.id;
  });
  const ops = choiceOps(svc, ids, input);
  if (!ops.length) return { revision: null, images: ids.length, changes: 0 };
  const what = [
    input.authority ? `authority ${input.authority.replace('_', ' ')}` : null,
    input.depicts ? 'what they depict' : null,
    input.outfit ? 'outfit' : null,
    input.period ? 'period' : null,
    input.artist || input.source !== undefined || input.creditNote !== undefined ? 'credits' : null,
  ]
    .filter(Boolean)
    .join(', ');
  const r = applyOwner(
    svc,
    slug,
    ops,
    {},
    input.summary ?? `Gallery: ${what} of ${ids.length} image${ids.length === 1 ? '' : 's'}`,
  );
  return { revision: r.revision, images: ids.length, changes: ops.length };
}

/** Whether an image applies as of `q` (re-exported for the routes). */
export { imageApplies, authorityOf, authorityRank };
