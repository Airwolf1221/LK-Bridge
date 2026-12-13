/**
 * W2b (ADR 0108; design topic 3B): the owner's rulings that the import obeys. A ruling is a record (`rulings`: what
 * was decided, when, its scope and the owner's words); the instruction the import reads from it is kept beside it
 * (`ruling_instructions`). Three kinds:
 *
 * - `identity`: these pages are about one person, and some of them about one of the person's incarnations. Each page
 *   is assigned to the person or to one incarnation. The import never infers incarnations (from regnal numerals or
 *   anything else): only such a ruling makes them.
 * - `grouping` (W2b.2, ADR 0110): these pages are one entity (its name, type and other names): an index's subtree, or
 *   pages by name or pattern. It beats the generic grouping rules, and the type guard does not apply inside it.
 * - `image_authority`: a collection of images the owner explicitly approved (approved reference, alternative, mood,
 *   retired), named by the entity it depicts (`depicts`) or, since W2b.1 (ADR 0109), by a class of pages (`pageType`:
 *   a Reference Type and lifecycle). A per-entity ruling beats a page-type one where both cover an image. Everything no
 *   ruling covers is Unreviewed: authority is never inferred from where an image sits without the owner's ruling.
 *
 * The owner writes them in a JSON file (`wiki:import -- --rulings <file>`); the import records each one in the wiki
 * (a new ruling superseding the old when its words or instruction change) and every later run, the shadow sync's
 * included, reads them from the wiki. A page is named by its id, or by its name (with or without the `[BSRC]`-style
 * prefix; case ignored), where `*` matches any run of characters.
 */
import { readFileSync } from 'node:fs';
import * as z from 'zod';
import { classifyName } from '../../tree/classify.js';
import type { WikiService } from '../service.js';
import { derivedUid } from './blocks.js';
import { normKey } from './mapping.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');
const pages = z.array(z.string().min(1)).min(1);

export const identityRulingSchema = z
  .object({
    kind: z.literal('identity'),
    key: z.string().min(1),
    summary: z.string().min(1).optional(),
    words: z.string().min(1),
    decidedOn: day,
    person: z.object({ name: z.string().min(1), pages }).strict(),
    incarnations: z
      .array(
        z
          .object({
            name: z.string().min(1),
            aliases: z.array(z.string().min(1)).optional(),
            /** As the owner wrote it (`4A 492`): a born fact where it reads as one date. */
            born: z.string().min(1).optional(),
            pages,
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

/**
 * W2b.1 (ADR 0109): the page-type form of an image ruling. It covers every image on a page of this Reference Type and
 * lifecycle; the depicted entity is the page's own (a relationship page's art: the relationship and its participants).
 */
export const imagePageTypeSchema = z
  .object({
    /** The pages' Reference Type, as the sidebar writes it (case ignored; a pack's role of that name counts too). */
    referenceType: z.string().min(1),
    lifecycle: z.enum(['Authoritative', 'Working', 'Archived']),
  })
  .strict();

export const imageAuthorityRulingSchema = z
  .object({
    kind: z.literal('image_authority'),
    key: z.string().min(1),
    summary: z.string().min(1).optional(),
    words: z.string().min(1),
    decidedOn: day,
    /** The per-entity form: the depicted entity (its exact name, a page id, or an entity uid). */
    depicts: z.string().min(1).optional(),
    /** The page-type form (W2b.1): images on pages of one Reference Type and lifecycle. */
    pageType: imagePageTypeSchema.optional(),
    /** Pages (names or ids) or LegendKeeper document ids the collection is limited to (absent: all its images). */
    within: z.array(z.string().min(1)).optional(),
    /** LegendKeeper asset ids the collection is limited to. */
    assets: z.array(z.string().min(1)).optional(),
    authority: z.enum(['approved_reference', 'alternative', 'mood', 'retired']),
  })
  .strict()
  .refine((r) => (r.depicts === undefined) !== (r.pageType === undefined), {
    message: 'an image ruling names either `depicts` (one entity) or `pageType` (a class of pages), not both',
  });

/**
 * W2b.2 (ADR 0110): a grouping ruling. These pages are one entity: its name, type and other names, and the pages it
 * gathers (an index's whole subtree, named by the index's name with its page id as a pin, and pages by name or
 * pattern). It beats the import's generic grouping rules, and the type guard does not apply inside it: every page it
 * gathers is one of the entity's documents, whatever its Reference Type.
 */
export const groupingRulingSchema = z
  .object({
    kind: z.literal('grouping'),
    key: z.string().min(1),
    summary: z.string().min(1).optional(),
    words: z.string().min(1),
    decidedOn: day,
    entity: z
      .object({
        name: z.string().min(1),
        /** The wiki type (culture, polity, place…). */
        type: z.string().min(1),
        otherNames: z.array(z.string().min(1)).optional(),
      })
      .strict(),
    gathers: z
      .object({
        /** Indexes whose whole subtree the entity gathers: by name, with the index's page id when known (it wins). */
        subtrees: z
          .array(z.object({ index: z.string().min(1), id: z.string().min(1).optional() }).strict())
          .optional(),
        /** Pages by id or name (with or without the prefix; `*` matches anything; case ignored). */
        pages: z.array(z.string().min(1)).optional(),
      })
      .strict()
      .refine((g) => (g.subtrees?.length ?? 0) + (g.pages?.length ?? 0) > 0, {
        message: 'a grouping ruling gathers at least one subtree or page',
      }),
  })
  .strict();

export const rulingSchema = z.discriminatedUnion('kind', [
  identityRulingSchema,
  imageAuthorityRulingSchema,
  groupingRulingSchema,
]);
export const rulingsFileSchema = z.object({ rulings: z.array(rulingSchema) }).strict();

export type IdentityRuling = z.infer<typeof identityRulingSchema>;
export type ImageAuthorityRuling = z.infer<typeof imageAuthorityRulingSchema>;
export type GroupingRuling = z.infer<typeof groupingRulingSchema>;
export type OwnerRuling = z.infer<typeof rulingSchema>;

export class RulingsFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RulingsFileError';
  }
}

/** Reads and checks a rulings file (keys unique). */
export function readRulingsFile(path: string): OwnerRuling[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new RulingsFileError(
      `${path} cannot be read as JSON: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const r = rulingsFileSchema.safeParse(raw);
  if (!r.success)
    throw new RulingsFileError(
      `${path} is not a rulings file: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  const keys = new Set<string>();
  for (const x of r.data.rulings) {
    if (keys.has(x.key)) throw new RulingsFileError(`${path}: the key “${x.key}” is used twice.`);
    keys.add(x.key);
  }
  return r.data.rulings;
}

/** The uid of a ruling's record for one version of its instruction. */
const rulingUid = (wiki: string, key: string, fp: string) =>
  derivedUid('w', `${wiki}|owner-ruling:${key}:${fp}`).replace(/^w_/, 'ru_');

const canonicalJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    typeof x === 'object' && x !== null && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x as Record<string, unknown>)
            .sort()
            .map((k) => [k, (x as Record<string, unknown>)[k]]),
        )
      : x,
  );

const summaryOf = (r: OwnerRuling): string =>
  r.summary ??
  (r.kind === 'identity'
    ? `${r.person.name}: one person, ${r.incarnations.length} incarnation${r.incarnations.length === 1 ? '' : 's'} (${r.incarnations.map((i) => i.name).join('; ')})`
    : r.kind === 'grouping'
      ? `${r.entity.name} (${r.entity.type}): one entity${r.entity.otherNames?.length ? `, also called ${r.entity.otherNames.join('; ')}` : ''}`
      : r.pageType
        ? `Images on ${r.pageType.lifecycle} ${r.pageType.referenceType} pages: ${r.authority.replace(/_/g, ' ')}`
        : `Images of ${r.depicts ?? '?'}: ${r.authority.replace(/_/g, ' ')}`);

export interface StoredRuling {
  readonly key: string;
  readonly uid: string;
  readonly ruling: OwnerRuling;
}

/** The rulings recorded in a wiki (none when it does not exist yet). */
export function storedRulings(svc: WikiService, wiki: string): StoredRuling[] {
  let w: number;
  try {
    w = svc.wiki(wiki).id;
  } catch {
    return [];
  }
  const rows = svc.db
    .prepare(
      `SELECT i.key, i.body, r.uid FROM ruling_instructions i JOIN rulings r ON r.id = i.ruling_id
        WHERE i.wiki_id = ? ORDER BY i.key`,
    )
    .all(w) as { key: string; body: string; uid: string }[];
  const out: StoredRuling[] = [];
  for (const r of rows) {
    const p = rulingSchema.safeParse(JSON.parse(r.body));
    if (p.success) out.push({ key: r.key, uid: r.uid, ruling: p.data });
  }
  return out;
}

/**
 * The rulings a run obeys: those recorded in the wiki, with the file's laid over them (a file's ruling replaces the
 * recorded one of the same key). Each with the uid its record has, or will have once recorded.
 */
export function effectiveRulings(
  svc: WikiService,
  wiki: string,
  file: readonly OwnerRuling[] = [],
): StoredRuling[] {
  const by = new Map(storedRulings(svc, wiki).map((r) => [r.key, r]));
  for (const r of file)
    by.set(r.key, { key: r.key, uid: rulingUid(wiki, r.key, canonicalJson(r)), ruling: r });
  return [...by.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}

/**
 * Records the file's rulings in the wiki: a ruling record (`create_ruling`, superseding the key's earlier record when
 * its words or instruction changed) and its instruction. Returns what it did, in words.
 */
export function recordRulings(
  svc: WikiService,
  wiki: string,
  file: readonly OwnerRuling[],
  author: string,
  scopeOf: (r: OwnerRuling) => string[],
): { recorded: string[]; unchanged: string[] } {
  const w = svc.wiki(wiki).id;
  const recorded: string[] = [];
  const unchanged: string[] = [];
  for (const r of file) {
    const body = canonicalJson(r);
    const uid = rulingUid(wiki, r.key, body);
    const had = svc.db
      .prepare(
        'SELECT i.body, ru.uid FROM ruling_instructions i JOIN rulings ru ON ru.id = i.ruling_id WHERE i.wiki_id = ? AND i.key = ?',
      )
      .get(w, r.key) as { body: string; uid: string } | undefined;
    if (had && had.body === body) {
      unchanged.push(r.key);
      continue;
    }
    if (!svc.db.prepare('SELECT 1 FROM rulings WHERE uid = ?').get(uid))
      svc.edit(wiki, { author, summary: `Owner's ruling: ${summaryOf(r)}` }, [
        {
          op: 'create_ruling',
          summary: summaryOf(r),
          words: r.words,
          decidedOn: r.decidedOn,
          scope: scopeOf(r),
          ...(had ? { supersedes: had.uid } : {}),
          uid,
        },
      ]);
    const id = (svc.db.prepare('SELECT id FROM rulings WHERE uid = ?').get(uid) as { id: number }).id;
    const now = Date.now();
    svc.db
      .prepare(
        `INSERT INTO ruling_instructions (wiki_id, key, kind, ruling_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (wiki_id, key) DO UPDATE SET kind = excluded.kind, ruling_id = excluded.ruling_id, body = excluded.body,
           updated_at = excluded.updated_at`,
      )
      .run(w, r.key, r.kind, id, body, now, now);
    recorded.push(r.key);
  }
  return { recorded, unchanged };
}

/** A page selector as a test: a page id, or its name (raw or display; `*` matches anything; case ignored). */
export function pageMatcher(selector: string): (page: { id: string; rawName: string }) => boolean {
  const sel = selector.trim();
  if (!sel.includes('*') && !/\s/.test(sel) && !sel.includes('['))
    return (p) =>
      p.id === sel ||
      normKey(p.rawName) === normKey(sel) ||
      normKey(classifyName(p.rawName).displayName) === normKey(sel);
  const rx = new RegExp(
    `^${normKey(sel)
      .split('*')
      .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
    'u',
  );
  return (p) =>
    p.id === sel || rx.test(normKey(p.rawName)) || rx.test(normKey(classifyName(p.rawName).displayName));
}

// ------------------------------------------------------------------------------------------------ names (W2b, A)

/** A name with the note written in brackets after it (`Mehrana I al-Khalid (retrospective first regnal name)`). */
export interface NamedNote {
  readonly name: string;
  readonly note: string | null;
}

/**
 * An Aliases row's names, split on its top-level separators only (`;` and `,` outside brackets): a bracketed note is a
 * note on the name before it, never a name of its own (“Yasmin (no regnal numeral)” is one name with a note).
 */
export function parseAliases(text: string): NamedNote[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ';' || ch === ',')) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  const out: NamedNote[] = [];
  for (const raw of parts) {
    const t = raw.trim();
    if (!t) continue;
    const notes: string[] = [];
    let name = t;
    // Every bracketed run is a note (one at the end, or several).
    name = name.replace(/\s*[([{]([^()[\]{}]*)[)\]}]\s*/gu, (_m, inner: string) => {
      if (inner.trim()) notes.push(inner.trim());
      return ' ';
    });
    // An unclosed bracket: the rest is a note.
    const open = name.search(/[([{]/u);
    if (open >= 0) {
      const rest = name.slice(open + 1).trim();
      if (rest) notes.push(rest);
      name = name.slice(0, open);
    }
    name = name.replace(/\s+/g, ' ').trim();
    if (!name) continue;
    out.push({ name, note: notes.length ? notes.join('; ') : null });
  }
  return out;
}

/**
 * The name a Subject row gives, without the descriptor written after it: after an em or en dash, a colon, an opening
 * bracket or (W2b.1) a hyphen with a space on each side (“Mehrana al-Khalid — enduring personality and later-life
 * development” and “Yue Bailu - Magic & Martial Practice” → the name alone). An unspaced hyphen is part of the name
 * (al-Khalid, Ak-Orda, Devlet-i Aliyye-i Mehraniye, Raiko-no-Ichibane).
 */
export function subjectName(text: string): string {
  const cut = text.search(/\s*[—–:([{]|\s+-\s+/u);
  return (cut > 0 ? text.slice(0, cut) : text).replace(/\s+/g, ' ').trim();
}
