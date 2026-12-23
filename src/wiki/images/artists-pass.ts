/**
 * FB-148 (the owner's decision of 22 December 2026): the once-only start-up pass `image-artists-from-titles`. The
 * image type gains its credits (artist, source, credit note), and the artists already in titles move to them, taken
 * only from evidence:
 *
 * - a. an alias or title ending “drawn by <artist> <32 hex>” (a file's name, as the import titled it) gives the
 *   artist; when the title's last part is that same artist (case, spacing, punctuation and a bracketed start of that
 *   same fingerprint set aside), it is taken off and the title's spelling of the name is used;
 * - b. with no such alias: a last part that is a name with a handle, “Tam (pixiv12345678)”;
 * - c. with no such alias: a last part that a. or b. established as an artist on some other image (a handle's name on
 *   its own, “Tam”, is that artist, recorded as “Tam (pixiv12345678)”);
 * - d. the batch's `credit` (W5a.3), where there is one and a. to c. gave nothing: a name or handle is the artist,
 *   anything more the credit note.
 *
 * Anything else is left alone and counted. Titles that become the same get a number in their present order (“… - 01”,
 * “… - 02”); a title with its own number keeps it. A title shortened only by the artist and fingerprint gets no new
 * alias (the existing aliases stay, the original file names among them); old addresses still lead to the image. A
 * placed image's caption loses a last part that is that image's own artist, and nothing else.
 *
 * One revision signed `bridge (image-artists-from-titles)`, revertible, so that no page becomes due for enrichment.
 * Every image is examined, retired ones included, with a few queries for the whole wiki rather than a few per image.
 */
import type { Upgrade } from '../upgrades.js';
import {
  ARTIST_FIELD,
  CREDIT_FIELD_DEFS,
  CREDIT_NOTE_FIELD,
  drawnByOf,
  normCredit,
  splitCredit,
  titleParts,
} from './credits.js';

export const ARTISTS_PASS_NAME = 'image-artists-from-titles';
export const ARTISTS_PASS_AUTHOR = `bridge (${ARTISTS_PASS_NAME})`;

/** A name with an account in brackets: “Tam (pixiv12345678)”. */
const NAME_WITH_HANDLE = /^\S.*?\s*\(\s*[\p{L}_]*\d{6,}[\p{L}\p{N}_]*\s*\)$/u;
/** A bracketed start of a fingerprint at the end: “lintree (d0a5be41)”. */
const SHORT_FP = /\s*\(\s*([0-9a-f]{8})\s*\)\s*$/iu;
/** A last part that is (or ends in) its own number: “Illustration 09”, “02”. */
const OWN_NUMBER = /\d+$/u;

interface Img {
  readonly id: number;
  readonly uid: string;
  readonly title: string;
  readonly nameFacts: string[];
  readonly aliases: string[];
  readonly artists: string[];
  readonly hasNote: boolean;
  readonly credit: string | null;
}

interface Plan {
  readonly img: Img;
  artist: string | null;
  note: string | null;
  rule: 'a' | 'b' | 'c' | 'd' | null;
  title: string;
}

/** The last part without a bracketed start of the given fingerprint (or any, when none is given). */
function lastWithoutFp(last: string, fp?: string): string {
  const m = SHORT_FP.exec(last);
  if (!m) return last;
  if (fp && !fp.startsWith(m[1]!.toLowerCase())) return last;
  return last.slice(0, m.index).trim();
}

const join = (parts: readonly string[]) => parts.join(' - ');

/** The number given to the n-th of titles that would be the same: 01, 02 … (three digits past 99). */
const numbered = (n: number, of: number) => String(n).padStart(of > 99 ? 3 : 2, '0');

export const IMAGE_ARTISTS_FROM_TITLES: Upgrade = {
  name: ARTISTS_PASS_NAME,
  words:
    'images’ credits added (artist, source, credit note), and the artists in titles moved to them, from evidence only',
  run(svc) {
    const t0 = performance.now();
    const wikis = svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
      .all();
    const counts = {
      wikis: wikis.length,
      examined: 0,
      byAlias: 0,
      byHandle: 0,
      byOtherImage: 0,
      byBatchCredit: 0,
      creditNotes: 0,
      titlesShortened: 0,
      titlesNumbered: 0,
      captionsShortened: 0,
      noArtist: 0,
      hadArtist: 0,
      fieldsAdded: 0,
    };
    const revisions: string[] = [];
    for (const w of wikis) {
      const def = svc.store.typeDef(w.id, 'image');
      if (!def) continue;
      const ops: Record<string, unknown>[] = [];
      for (const f of CREDIT_FIELD_DEFS)
        if (!def.fields.some((x) => x.key === f.key)) {
          ops.push({ op: 'add_field', type: 'image', field: { ...f } });
          counts.fieldsAdded++;
        }

      // Every image (retired ones included), with its name facts, aliases, artists and the latest batch credit.
      const rows = svc.db
        .prepare<[number], { id: number; uid: string; title: string }>(
          "SELECT id, uid, display_name AS title FROM entities WHERE wiki_id = ? AND type_key = 'image' AND deleted = 0 ORDER BY id",
        )
        .all(w.id);
      const facts = svc.db
        .prepare<[number], { subject_id: number; property: string; value_text: string | null }>(
          `SELECT f.subject_id, f.property, f.value_text FROM facts f JOIN entities e ON e.id = f.subject_id
            WHERE e.wiki_id = ? AND e.type_key = 'image' AND e.deleted = 0 AND f.deleted = 0
              AND f.property IN ('name', 'alias', '${ARTIST_FIELD}', '${CREDIT_NOTE_FIELD}') ORDER BY f.id`,
        )
        .all(w.id);
      const credits = new Map(
        svc.db
          .prepare<[number], { image_id: number; credit: string }>(
            `SELECT i.image_id, i.credit FROM image_batch_items i JOIN image_batches b ON b.id = i.batch_id
              WHERE b.wiki_id = ? AND i.credit IS NOT NULL AND trim(i.credit) <> '' ORDER BY i.batch_id`,
          )
          .all(w.id)
          .map((r) => [r.image_id, r.credit] as const),
      );
      const imgs = new Map<number, Img>(
        rows.map((r) => [
          r.id,
          {
            ...r,
            nameFacts: [],
            aliases: [],
            artists: [],
            hasNote: false,
            credit: credits.get(r.id) ?? null,
          },
        ]),
      );
      for (const f of facts) {
        const i = imgs.get(f.subject_id);
        if (!i || f.value_text === null) continue;
        if (f.property === 'name') i.nameFacts.push(f.value_text);
        else if (f.property === 'alias') i.aliases.push(f.value_text);
        else if (f.property === ARTIST_FIELD) i.artists.push(f.value_text);
        else (i as { hasNote: boolean }).hasNote = true;
      }
      counts.examined += imgs.size;

      // a. and b. first, for every image; then c. from what they established; then d.
      const plans: Plan[] = [];
      const established = new Map<string, string>();
      for (const img of imgs.values()) {
        if (img.artists.length) {
          counts.hadArtist++;
          continue;
        }
        const plan: Plan = { img, artist: null, note: null, rule: null, title: img.title };
        plans.push(plan);
        const parts = titleParts(img.title);
        const last = parts[parts.length - 1]!;
        const own = drawnByOf(img.title);
        const alias = own ?? img.aliases.map(drawnByOf).find((d) => d !== null) ?? null;
        if (alias) {
          plan.rule = 'a';
          plan.artist = alias.artist;
          if (own) plan.title = own.before.replace(/[\s,;:_-]+$/u, '') || img.title;
          else if (
            parts.length > 1 &&
            normCredit(lastWithoutFp(last, alias.fingerprint)) === normCredit(alias.artist)
          ) {
            plan.artist = lastWithoutFp(last, alias.fingerprint);
            plan.title = join(parts.slice(0, -1));
          }
        } else if (parts.length > 1 && NAME_WITH_HANDLE.test(last)) {
          plan.rule = 'b';
          plan.artist = last;
          plan.title = join(parts.slice(0, -1));
        }
        if (plan.artist && !established.has(normCredit(plan.artist)))
          established.set(normCredit(plan.artist), plan.artist);
      }
      // c. also knows a handle's name on its own (“Tam” of “Tam (pixiv12345678)”), recorded in the full form.
      const byName = new Map<string, string>();
      for (const artist of established.values()) {
        const bare = artist.replace(/\s*\(.*\)\s*$/u, '').trim();
        const n = normCredit(bare);
        if (bare !== artist && n && !established.has(n) && !byName.has(n)) byName.set(n, artist);
      }
      for (const plan of plans) {
        if (plan.rule) continue;
        const parts = titleParts(plan.img.title);
        const last = parts[parts.length - 1]!;
        const bare = lastWithoutFp(last);
        const full = byName.get(normCredit(bare));
        if (parts.length > 1 && (established.has(normCredit(bare)) || full)) {
          plan.rule = 'c';
          plan.artist = full ?? bare;
          plan.title = join(parts.slice(0, -1));
          continue;
        }
        if (plan.img.credit) {
          const c = splitCredit(plan.img.credit);
          if (c.artist) {
            plan.rule = 'd';
            plan.artist = c.artist;
            if (parts.length > 1 && normCredit(bare) === normCredit(c.artist))
              plan.title = join(parts.slice(0, -1));
          } else if (c.creditNote && !plan.img.hasNote) {
            plan.note = c.creditNote;
          }
        }
      }

      // Titles that would be the same are numbered, in their present order; one with its own number keeps it.
      const taken = new Map<string, number>();
      for (const img of imgs.values()) {
        const n = normCredit(img.title);
        taken.set(n, (taken.get(n) ?? 0) + 1);
      }
      const changed = plans.filter((p) => p.title !== p.img.title);
      for (const p of changed) {
        const n = normCredit(p.img.title);
        taken.set(n, (taken.get(n) ?? 1) - 1);
      }
      const groups = new Map<string, Plan[]>();
      for (const p of changed) {
        const n = normCredit(p.title);
        groups.set(n, [...(groups.get(n) ?? []), p]);
      }
      for (const [n, group] of groups) {
        const clash = group.length + (taken.get(n) ?? 0) > 1;
        const last = titleParts(group[0]!.title).at(-1)!;
        if (!clash || OWN_NUMBER.test(last)) continue;
        let k = 0;
        for (const p of group) {
          let t: string;
          do t = `${p.title} - ${numbered(++k, group.length)}`;
          while ((taken.get(normCredit(t)) ?? 0) > 0);
          taken.set(normCredit(t), 1);
          p.title = t;
          counts.titlesNumbered++;
        }
      }

      // The operations: each title as the image's one name fact (no alias for it), its artist, its note.
      const nameUid = svc.db.prepare<[number], { uid: string }>(
        "SELECT uid FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 ORDER BY id",
      );
      const ownArtist = new Map<number, string>();
      for (const p of plans) {
        if (p.rule === 'a') counts.byAlias++;
        else if (p.rule === 'b') counts.byHandle++;
        else if (p.rule === 'c') counts.byOtherImage++;
        else if (p.rule === 'd') counts.byBatchCredit++;
        else counts.noArtist++;
        if (p.title !== p.img.title) {
          counts.titlesShortened++;
          const names = nameUid.all(p.img.id);
          if (names.length === 1) ops.push({ op: 'set_fact', fact: names[0]!.uid, value: { text: p.title } });
          else ops.push({ op: 'rename_entity', entity: p.img.uid, name: p.title });
        }
        if (p.artist) {
          ops.push({ op: 'set_fact', subject: p.img.uid, property: ARTIST_FIELD, value: { text: p.artist } });
          ownArtist.set(p.img.id, p.artist);
        }
        if (p.note) {
          ops.push({
            op: 'set_fact',
            subject: p.img.uid,
            property: CREDIT_NOTE_FIELD,
            value: { text: p.note },
          });
          counts.creditNotes++;
        }
      }

      // Captions of placed images: a last part that is that image's own artist is taken off; nothing else changes.
      if (ownArtist.size) {
        const byUid = new Map([...ownArtist].map(([id, a]) => [imgs.get(id)!.uid, normCredit(a)] as const));
        const blocks = svc.db
          .prepare<[number], { id: number; uid: string }>(
            `SELECT b.id, b.uid FROM blocks b JOIN documents d ON d.id = b.document_id
              WHERE d.wiki_id = ? AND b.deleted = 0 AND d.deleted = 0 AND instr(b.content, '"image":"e_') > 0 ORDER BY b.id`,
          )
          .all(w.id);
        for (const b of blocks) {
          const content = svc.store.blockState(svc.store.block(b.id)).content;
          let shortened = 0;
          const strip = (o: Record<string, unknown>, artist: string): Record<string, unknown> => {
            const next = { ...o };
            for (const key of ['title', 'alt'] as const) {
              const cap = o[key];
              if (typeof cap !== 'string') continue;
              const parts = titleParts(cap);
              if (parts.length > 1 && normCredit(lastWithoutFp(parts.at(-1)!)) === artist) {
                next[key] = join(parts.slice(0, -1));
                shortened++;
              }
            }
            return next;
          };
          // An image block holds its image and caption at its top level (an inline one, under attrs).
          const walk = (node: unknown): unknown => {
            if (Array.isArray(node)) return node.map(walk);
            if (!node || typeof node !== 'object') return node;
            let o: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(node as Record<string, unknown>)) o[k] = walk(v);
            if (o.type !== 'image') return o;
            const own = typeof o.image === 'string' ? byUid.get(o.image) : undefined;
            if (own) o = strip(o, own);
            const attrs = o.attrs as Record<string, unknown> | undefined;
            const inner = attrs && typeof attrs.image === 'string' ? byUid.get(attrs.image) : undefined;
            if (attrs && inner) o.attrs = strip(attrs, inner);
            return o;
          };
          const next = walk(content);
          if (!shortened) continue;
          counts.captionsShortened += shortened;
          ops.push({ op: 'edit_block', block: b.uid, content: next });
        }
      }
      if (!ops.length) continue;
      const r = svc.edit(
        w.slug,
        {
          author: ARTISTS_PASS_AUTHOR,
          summary: `Image credits (FB-148; the owner’s decision of 22 December 2026): ${[
            counts.fieldsAdded ? 'artist, source and credit note added to images' : null,
            changed.length || plans.some((p) => p.artist)
              ? 'the artists in titles moved to the credits'
              : null,
          ]
            .filter(Boolean)
            .join('; ')}`,
        },
        ops,
      );
      revisions.push(r.revision);
    }
    return { ...counts, revisions, ms: Math.round(performance.now() - t0) };
  },
};
