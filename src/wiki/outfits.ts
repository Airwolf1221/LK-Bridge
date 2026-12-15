/**
 * W5a (ADR 0133; design topic 7, “Outfits and artefacts are entities with the dates they apply”): outfits become
 * entities. Two once-only passes at start (src/wiki/upgrades.ts), each one revision by the import, revertible on Review:
 *
 * - `w5a-outfits`: the `outfit` type and the image type whose `outfit` names one, defined (approved: the owner's
 *   decision of 15 December 2026); then each image's text outfit fact made an outfit entity: one per distinct text per
 *   wearer (each person the image depicts), worn by them. The fact keeps its uid, dates, sources, status and authorship
 *   (its value changes); an image depicting several people gains a fact for each further wearer, with the same dates,
 *   sources and status.
 * - `w5a-lk-outfits`: the LegendKeeper-era outfit records (v3 F7, ADR 0070: `art_outfits`, with their aliases and
 *   pieces) carried over from the bridge's database: each record an outfit entity (an existing one of that name worn by
 *   the same character reused), its aliases alias names; each piece's image given the outfit fact, matched through
 *   `image_lk`'s asset id. What cannot be matched is listed, never guessed.
 */
import type { Db } from '../db/open.js';
import type { DateSpec } from './dates.js';
import { IMAGE, OUTFIT } from './import/mapping.js';
import type { WikiService } from './service.js';
import { typeDefinitionSchema } from './types.js';

/** The import's own author and tool: an upgrade's revision is the import's (src/wiki/upgrades.ts). */
const BY = { author: 'importer', tool: 'import' } as const;
/** At most this many lines in a logged list (the rest counted). */
const LIST_MAX = 200;

const norm = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

function listed(lines: string[]): string[] {
  return lines.length > LIST_MAX
    ? [...lines.slice(0, LIST_MAX), `…and ${lines.length - LIST_MAX} more`]
    : lines;
}

/** The type definitions W5a needs, approved, in each wiki where they differ (a new version, as types are changed). */
export function defineGalleryTypes(svc: WikiService): { defined: number } {
  let defined = 0;
  for (const w of svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all())
    for (const [key, def] of [
      ['outfit', OUTFIT],
      ['image', IMAGE],
    ] as const) {
      const have = svc.db
        .prepare<[number, string], { definition: string }>(
          'SELECT definition FROM types WHERE wiki_id = ? AND key = ? AND approved = 1 ORDER BY version DESC LIMIT 1',
        )
        .get(w.id, key);
      if (have && have.definition === JSON.stringify(typeDefinitionSchema.parse(def))) continue;
      svc.store.defineType(w.id, key, def, true);
      defined++;
    }
  return { defined };
}

/** The entities an image depicts that wear clothes: people and lives; when it depicts none, everything it depicts. */
function wearersOf(db: Db, imageId: number): { id: number; uid: string; name: string }[] {
  const all = db
    .prepare<[number], { id: number; uid: string; name: string; type_key: string; person_id: number | null }>(
      `SELECT e.id, e.uid, e.display_name AS name, e.type_key, e.person_id FROM facts f
         JOIN entities e ON e.id = f.value_entity AND e.deleted = 0
        WHERE f.subject_id = ? AND f.property = 'depicts' AND f.deleted = 0 AND f.value_kind = 'entity'
        ORDER BY f.id`,
    )
    .all(imageId);
  const people = all.filter((e) => e.person_id !== null || PERSON_TYPES.has(e.type_key));
  const out = people.length ? people : all;
  const seen = new Set<number>();
  return out.filter((e) => !seen.has(e.id) && seen.add(e.id));
}
const PERSON_TYPES = new Set(['character', 'incarnation', 'deity', 'creature']);

interface FactRowLite {
  id: number;
  uid: string;
  subject_id: number;
  value_text: string;
  start_date: string | null;
  end_date: string | null;
  status: 'established' | 'deduction' | 'unresolved';
  sources: string;
}

/** `w5a-outfits`: the types, then each text outfit fact made an outfit entity. */
export function convertTextOutfits(svc: WikiService): Record<string, number> {
  const counts = {
    typesDefined: defineGalleryTypes(svc).defined,
    wikis: 0,
    textFacts: 0,
    outfitsCreated: 0,
    factsConverted: 0,
    factsAdded: 0,
    noWearer: 0,
  };
  for (const w of svc.db
    .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
    .all()) {
    const rows = svc.db
      .prepare<[number], FactRowLite>(
        `SELECT f.id, f.uid, f.subject_id, f.value_text, f.start_date, f.end_date, f.status, f.sources FROM facts f
           JOIN entities e ON e.id = f.subject_id AND e.deleted = 0 AND e.type_key = 'image'
          WHERE f.wiki_id = ? AND f.property = 'outfit' AND f.deleted = 0 AND f.value_kind = 'text'
          ORDER BY f.id`,
      )
      .all(w.id);
    if (!rows.length) continue;
    counts.wikis++;
    const ops: unknown[] = [];
    /** wearer id (or 0 for none) + text → the outfit's local ref. */
    const made = new Map<string, string>();
    const outfit = (wearer: { id: number; uid: string } | null, text: string): string => {
      const key = `${wearer?.id ?? 0}|${norm(text)}`;
      const hit = made.get(key);
      if (hit) return hit;
      const ref = `$outfit${made.size + 1}`;
      made.set(key, ref);
      ops.push({ op: 'create_entity', ref, type: 'outfit', name: text.trim(), distinct: true });
      if (wearer)
        ops.push({ op: 'set_fact', subject: ref, property: 'worn_by', value: { entity: wearer.uid } });
      counts.outfitsCreated++;
      return ref;
    };
    const dates = (r: FactRowLite) => ({
      ...(r.start_date ? { start: JSON.parse(r.start_date) as DateSpec } : {}),
      ...(r.end_date ? { end: JSON.parse(r.end_date) as DateSpec } : {}),
    });
    for (const r of rows) {
      counts.textFacts++;
      const wearers = wearersOf(svc.db, r.subject_id);
      if (!wearers.length) counts.noWearer++;
      const [first, ...rest] = wearers.length ? wearers : [null];
      ops.push({ op: 'set_fact', fact: r.uid, value: { entity: outfit(first ?? null, r.value_text) } });
      counts.factsConverted++;
      const sources = JSON.parse(r.sources) as string[];
      for (const x of rest) {
        ops.push({
          op: 'set_fact',
          subject: svc.store.uidOf('entity', r.subject_id),
          property: 'outfit',
          value: { entity: outfit(x, r.value_text) },
          ...dates(r),
          status: r.status,
          ...(sources.length ? { sources } : {}),
        });
        counts.factsAdded++;
      }
    }
    svc.edit(
      w.slug,
      {
        ...BY,
        summary: `Outfits are entities (W5a, ADR 0133): ${counts.factsConverted} image outfit fact${counts.factsConverted === 1 ? '' : 's'} now name an outfit`,
      },
      ops,
    );
  }
  return counts;
}

/** What the LegendKeeper-era carry-over reads from the bridge's database. */
export interface LkOutfitSource {
  readonly db: Db;
  /** A project's wiki slug, or null. */
  readonly slugOf: (projectId: string) => string | null;
}

const hasTable = (db: Db, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;

/** `w5a-lk-outfits`: the LegendKeeper-era outfit records carried over. */
export function carryLkOutfits(svc: WikiService, src: LkOutfitSource): Record<string, number | string[]> {
  const counts = {
    records: 0,
    outfitsCreated: 0,
    outfitsReused: 0,
    aliases: 0,
    pieces: 0,
    piecesMatched: 0,
    imagesGivenOutfit: 0,
  };
  const unmatchedPieces: string[] = [];
  const unmatchedCharacters: string[] = [];
  const noWiki: string[] = [];
  if (!hasTable(src.db, 'art_outfits')) return { ...counts, unmatchedPieces, unmatchedCharacters, noWiki };
  defineGalleryTypes(svc);
  const records = src.db
    .prepare<[], { id: string; project_id: string; character_name: string; name: string }>(
      'SELECT id, project_id, character_name, name FROM art_outfits ORDER BY project_id, character_name, name, id',
    )
    .all();
  const aliasesOf = src.db.prepare<[string], { alias: string }>(
    'SELECT alias FROM art_outfit_aliases WHERE outfit_id = ? ORDER BY at, alias',
  );
  const piecesOf = src.db.prepare<[string], { asset_id: string; name: string }>(
    'SELECT asset_id, name FROM art_outfit_pieces WHERE outfit_id = ? ORDER BY added_at, asset_id',
  );
  const byProject = new Map<string, typeof records>();
  for (const r of records) byProject.set(r.project_id, [...(byProject.get(r.project_id) ?? []), r]);
  for (const [projectId, list] of byProject) {
    const slug = src.slugOf(projectId);
    const w = slug
      ? svc.db
          .prepare<[string], { id: number; slug: string }>('SELECT id, slug FROM wikis WHERE slug = ?')
          .get(slug)
      : undefined;
    if (!w) {
      noWiki.push(`${list.length} outfit record${list.length === 1 ? '' : 's'} of project ${projectId}`);
      continue;
    }
    const ops: unknown[] = [];
    let refs = 0;
    /** The images (entity id) already given an outfit (entity uid or local ref) in this pass. */
    const given = new Set<string>();
    const imageOf = svc.db.prepare<[number, string], { entity_id: number }>(
      `SELECT k.entity_id FROM image_lk k JOIN entities e ON e.id = k.entity_id AND e.deleted = 0
        WHERE k.wiki_id = ? AND k.lk_ref = ? AND k.entity_id IS NOT NULL`,
    );
    const characters = svc.db.prepare<[string, number], { id: number; uid: string }>(
      `SELECT DISTINCT e.id, e.uid FROM entities e JOIN facts f ON f.subject_id = e.id AND f.deleted = 0
         AND f.property IN ('name', 'alias') AND f.value_text = ? COLLATE NOCASE
        WHERE e.wiki_id = ? AND e.deleted = 0 AND e.person_id IS NULL AND e.type_key IN ('character', 'deity', 'creature')`,
    );
    for (const rec of list) {
      counts.records++;
      // The pieces' images, matched through the asset id.
      const pieces = piecesOf.all(rec.id);
      counts.pieces += pieces.length;
      const images: number[] = [];
      for (const p of pieces) {
        const hit = imageOf.get(w.id, `asset:${p.asset_id}`);
        if (hit) {
          images.push(hit.entity_id);
          counts.piecesMatched++;
        } else
          unmatchedPieces.push(
            `${rec.character_name} / ${rec.name}: “${p.name}” (asset ${p.asset_id}) is no image in the wiki`,
          );
      }
      // The wearer: the character of that name, alone; else the one person every matched piece depicts.
      const named = characters.all(rec.character_name, w.id);
      let wearer: { id: number; uid: string } | null = named.length === 1 ? named[0]! : null;
      if (!wearer && images.length) {
        const sets = images.map((i) => new Set(wearersOf(svc.db, i).map((x) => x.id)));
        const common = [...sets[0]!].filter((id) => sets.every((s) => s.has(id)));
        if (common.length === 1) wearer = { id: common[0]!, uid: svc.store.uidOf('entity', common[0]!) };
      }
      if (!wearer)
        unmatchedCharacters.push(
          `${rec.character_name} (outfit “${rec.name}”): ${named.length > 1 ? `${named.length} characters bear the name` : 'no character of that name'}; the outfit is made without a wearer`,
        );
      // An outfit of that name worn by the same character already (a text outfit converted, say) is reused.
      const existing = wearer
        ? svc.db
            .prepare<[number, string, number], { uid: string; id: number }>(
              `SELECT e.uid, e.id FROM entities e JOIN facts f ON f.subject_id = e.id AND f.deleted = 0
                 AND f.property = 'worn_by' AND f.value_entity = ?
                WHERE e.type_key = 'outfit' AND e.deleted = 0 AND e.display_name = ? COLLATE NOCASE AND e.wiki_id = ?
                ORDER BY e.id LIMIT 1`,
            )
            .get(wearer.id, rec.name.trim(), w.id)
        : undefined;
      let outfit: string;
      const held = new Set<string>();
      if (existing) {
        outfit = existing.uid;
        counts.outfitsReused++;
        for (const a of svc.db
          .prepare<[number], { value_text: string }>(
            "SELECT value_text FROM facts WHERE subject_id = ? AND property IN ('name', 'alias') AND deleted = 0",
          )
          .all(existing.id))
          held.add(norm(a.value_text));
      } else {
        outfit = `$lk${++refs}`;
        ops.push({ op: 'create_entity', ref: outfit, type: 'outfit', name: rec.name.trim(), distinct: true });
        if (wearer)
          ops.push({ op: 'set_fact', subject: outfit, property: 'worn_by', value: { entity: wearer.uid } });
        counts.outfitsCreated++;
        held.add(norm(rec.name));
      }
      for (const a of aliasesOf.all(rec.id)) {
        if (held.has(norm(a.alias))) continue;
        held.add(norm(a.alias));
        ops.push({ op: 'set_fact', subject: outfit, property: 'alias', value: { text: a.alias.trim() } });
        counts.aliases++;
      }
      for (const i of images) {
        const key = `${i}|${outfit}`;
        if (given.has(key)) continue;
        given.add(key);
        if (
          !outfit.startsWith('$') &&
          svc.db
            .prepare(
              "SELECT 1 FROM facts WHERE subject_id = ? AND property = 'outfit' AND deleted = 0 AND value_entity = ?",
            )
            .get(i, existing!.id)
        )
          continue;
        ops.push({
          op: 'set_fact',
          subject: svc.store.uidOf('entity', i),
          property: 'outfit',
          value: { entity: outfit },
        });
        counts.imagesGivenOutfit++;
      }
    }
    if (ops.length)
      svc.edit(
        w.slug,
        {
          ...BY,
          summary: `LegendKeeper-era outfits carried over (W5a, ADR 0133): ${list.length} record${list.length === 1 ? '' : 's'}`,
        },
        ops,
      );
  }
  return {
    ...counts,
    unmatchedPieces: listed(unmatchedPieces),
    unmatchedCharacters: listed(unmatchedCharacters),
    noWiki,
  };
}
