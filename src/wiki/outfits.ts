/**
 * W5a (ADR 0133; design topic 7, “Outfits and artefacts are entities with the dates they apply”): outfits become
 * entities. Two once-only passes at start (src/wiki/upgrades.ts), each one revision by the import, revertible on Review:
 *
 * - `w5a-outfits`: the `outfit` type and the image type whose `outfit` names one, defined (approved: the owner's
 *   decision of 15 December 2026); then each image's text outfit fact made an outfit entity: one per distinct text per
 *   wearer (each person the image depicts), worn by them. The fact keeps its uid, dates, sources, status and authorship
 *   (its value changes); an image depicting several people gains a fact for each further wearer, with the same dates,
 *   sources and status.
 * - `w5a-lk-outfits`: the LegendKeeper-era outfit records (v3 F7, ADR 0070) carried over from the bridge's database.
 *   It ran on the owner's wiki; W7a.3 (ADR 0145, decision 4) retired it with the importer's read-only view of that
 *   database, and it now only records itself (src/wiki/upgrades.ts).
 */
import type { Db } from '../db/open.js';
import type { DateSpec } from './dates.js';
import { IMAGE, OUTFIT, typeDefinitionSchema } from './types.js';
import type { WikiService } from './service.js';

/** The import's own author and tool: an upgrade's revision is the import's (src/wiki/upgrades.ts). */
const BY = { author: 'importer', tool: 'import' } as const;

const norm = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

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
