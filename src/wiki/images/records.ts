/**
 * W5a (ADR 0133; design topic 7): an image's records that are not facts: the notes pinned to regions of it
 * (`image_notes`) and its links to other images (`image_links`). Each is changed only by a revision operation
 * (`add_image_note`, `edit_image_note`, `delete_image_note`, `link_images`, `unlink_images`), which records the whole
 * state before and after in `image_changes` (migration 0020), so a revert puts back exactly what was there.
 */
import { createHash } from 'node:crypto';
import * as z from 'zod';
import { canonical, WikiError, type WikiStore } from '../store.js';

/** A region of an image, in fractions of it (0 to 1) from its top-left corner. */
const fraction = z.number().min(0).max(1);
export const regionSchema = z.union([
  z
    .object({ kind: z.literal('rect'), x: fraction, y: fraction, w: fraction, h: fraction })
    .strict()
    .refine((r) => r.w > 0 && r.h > 0 && r.x + r.w <= 1.000001 && r.y + r.h <= 1.000001, {
      message: 'a rectangle has a width and a height, and lies within the image',
    }),
  z
    .object({
      kind: z.literal('polygon'),
      points: z
        .array(z.tuple([fraction, fraction]))
        .min(3)
        .max(200),
    })
    .strict(),
]);
export type Region = z.infer<typeof regionSchema>;

/** How two images are linked (design topic 7): a variant, the same outfit from another angle, a sequence. */
export const IMAGE_LINK_RELS = ['variant', 'same_outfit', 'sequence'] as const;
export type ImageLinkRel = (typeof IMAGE_LINK_RELS)[number];

/** A note's whole state, as recorded. */
export interface ImageNoteState {
  /** The image's uid. */
  readonly image: string;
  readonly region: Region;
  readonly text: string;
  /** true: what the region shows is canon; false: it is not; null: a note only. */
  readonly canon: boolean | null;
  /** The rulings it cites (uids). */
  readonly rulings: readonly string[];
  readonly deleted: boolean;
}

/**
 * DASH-8 (#330): a note's version, as the dashboard's note form sends it back: a fingerprint of what the owner or an
 * agent can change (its region, words, canon mark and rulings). Notes keep no version column; any change to one of
 * these gives another fingerprint, so a form opened before it is refused (`saveImageNote`).
 */
export function noteVersion(s: Pick<ImageNoteState, 'region' | 'text' | 'canon' | 'rulings'>): string {
  const { region, text, canon, rulings } = s;
  return createHash('sha256').update(canonical({ region, text, canon, rulings })).digest('hex').slice(0, 16);
}

/** A link's state (null: no such link). */
export interface ImageLinkState {
  readonly from: string;
  readonly rel: ImageLinkRel;
  readonly to: string;
  /** A sequence's place of `to` (null for the other kinds). */
  readonly position: number | null;
}

interface NoteRow {
  id: number;
  uid: string;
  wiki_id: number;
  image_id: number;
  region: string;
  text: string;
  canon: number | null;
  rulings: string;
  deleted: number;
}

/** A note's state, its image and its wiki; null when there is no such note. */
export function imageNoteState(
  store: WikiStore,
  uid: string,
): { state: ImageNoteState; imageId: number; wikiId: number } | null {
  const r = store.db.prepare<[string], NoteRow>('SELECT * FROM image_notes WHERE uid = ?').get(uid);
  if (!r) return null;
  return {
    imageId: r.image_id,
    wikiId: r.wiki_id,
    state: {
      image: store.entity(r.image_id).uid,
      region: JSON.parse(r.region) as Region,
      text: r.text,
      canon: r.canon === null ? null : r.canon === 1,
      rulings: JSON.parse(r.rulings) as string[],
      deleted: r.deleted === 1,
    },
  };
}

/** Writes a note's whole state (made when it does not exist). */
export function writeImageNote(
  store: WikiStore,
  wikiId: number,
  uid: string,
  s: ImageNoteState,
  author: string,
): void {
  const region = regionSchema.parse(s.region);
  const image = store.entity(s.image);
  if (image.wiki_id !== wikiId || image.type_key !== 'image')
    throw new WikiError('NOT_FOUND', `No image ${s.image}.`);
  const now = store.now();
  const canon = s.canon === null ? null : s.canon ? 1 : 0;
  const had = store.db.prepare('SELECT 1 FROM image_notes WHERE uid = ?').get(uid);
  if (had)
    store.db
      .prepare(
        'UPDATE image_notes SET image_id = ?, region = ?, text = ?, canon = ?, rulings = ?, deleted = ?, updated_at = ? WHERE uid = ?',
      )
      .run(
        image.id,
        JSON.stringify(region),
        s.text,
        canon,
        JSON.stringify(s.rulings),
        s.deleted ? 1 : 0,
        now,
        uid,
      );
  else
    store.db
      .prepare(
        `INSERT INTO image_notes (uid, wiki_id, image_id, region, text, canon, rulings, author, deleted, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        uid,
        wikiId,
        image.id,
        JSON.stringify(region),
        s.text,
        canon,
        JSON.stringify(s.rulings),
        author,
        s.deleted ? 1 : 0,
        now,
        now,
      );
}

/** A link's state; null when the two images are not linked so. */
export function imageLinkState(
  store: WikiStore,
  wikiId: number,
  from: number,
  rel: ImageLinkRel,
  to: number,
): ImageLinkState | null {
  const r = store.db
    .prepare<[number, number, string, number], { position: number | null }>(
      'SELECT position FROM image_links WHERE wiki_id = ? AND from_image = ? AND rel = ? AND to_image = ?',
    )
    .get(wikiId, from, rel, to);
  if (!r) return null;
  return { from: store.entity(from).uid, rel, to: store.entity(to).uid, position: r.position };
}

/** Writes a link (null removes it). */
export function writeImageLink(
  store: WikiStore,
  wikiId: number,
  from: number,
  rel: ImageLinkRel,
  to: number,
  s: ImageLinkState | null,
): void {
  if (s === null) {
    store.db
      .prepare('DELETE FROM image_links WHERE wiki_id = ? AND from_image = ? AND rel = ? AND to_image = ?')
      .run(wikiId, from, rel, to);
    return;
  }
  store.db
    .prepare(
      `INSERT INTO image_links (wiki_id, from_image, rel, to_image, position, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (wiki_id, from_image, rel, to_image) DO UPDATE SET position = excluded.position`,
    )
    .run(wikiId, from, rel, to, s.position, store.now());
}
