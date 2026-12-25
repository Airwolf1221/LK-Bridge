/**
 * R2.1 (ADR 0152): the owner's controls in the reader for documents, entities and maps. Each is one revision by the
 * owner, on Wiki review, made with the version the reader read it at (a record changed since is refused with a plain
 * message, nothing saved), undone by Revert; nothing is ever deleted outright.
 *
 * - **Renaming a document** (`renameDocument`): `update_document` with its version; a name another of the entity's
 *   documents has (case and accents ignored) is refused, saying so. Its old address keeps working (the reader finds a
 *   document by any name in its history).
 * - **Ordering documents** (`orderDocuments`): `order_documents`, manual (every document, in order, with the versions
 *   read) or automatic (Sort A–Z).
 */
import * as z from 'zod';
import { eventSequence } from './sequence.js';
import { normName } from './checks/names.js';
import { mapRuns, type BlockContent } from './content.js';
import { applyOwner } from './owner-facts.js';
import type { ApplyResult } from './revisions.js';
import type { WikiService } from './service.js';
import { DESCRIPTION_KIND, DESCRIPTION_NAME, rulingStands, WikiError } from './store.js';

const DOC = /^d_[0-9a-z]{16}$/;
const ENTITY = /^e_[0-9a-z]{16}$/;

/** What every owner's save answers. */
export interface OwnerSaved {
  readonly revision: string;
  readonly message: string;
  readonly findings: { uid: string; kind: string; text: string }[];
}

export const STALE_WORDS =
  'This changed since the page was read (in another tab, by an agent, or by a revert). Nothing was saved: reload the page and try again.';

/** An owner's revision, with a version conflict said plainly. */
export function applyOwnerPlain(
  svc: WikiService,
  slug: string,
  ops: readonly unknown[],
  bases: Record<string, number>,
  summary: string,
): ApplyResult {
  try {
    return applyOwner(svc, slug, ops, bases, summary);
  } catch (e) {
    if (e instanceof WikiError && e.code === 'CONFLICT')
      throw new WikiError('CONFLICT', STALE_WORDS, e.details);
    throw e;
  }
}

export const saved = (r: ApplyResult, words: string): OwnerSaved => ({
  revision: r.revision,
  message: `${words} as ${r.revision}: Revert on Wiki review undoes it.`,
  findings: (r.findings ?? []).map((f) => ({ uid: f.uid, kind: f.kind, text: f.text })),
});

export const moveEventSchema = z
  .object({
    event: z.string().regex(ENTITY),
    direction: z.enum(['earlier', 'later']),
    neighbour: z.string().regex(ENTITY),
  })
  .strict();

export function moveEvent(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof moveEventSchema>,
): OwnerSaved {
  const seq = eventSequence(svc.store, svc.wiki(slug).id);
  const e = seq.events.get(input.event);
  if (!e?.day || seq.info(e.uid).moves?.[input.direction] !== input.neighbour)
    throw new WikiError('CONFLICT', STALE_WORDS);
  const events = seq.days.get(e.day)!.map((x) => x.uid);
  const i = events.indexOf(e.uid),
    j = events.indexOf(input.neighbour);
  events[i] = input.neighbour;
  events[j] = e.uid;
  const summary = `Moved “${e.name}” ${input.direction} in the day`;
  return saved(applyOwnerPlain(svc, slug, [{ op: 'order_day', events }], {}, summary), summary);
}

function liveDocument(svc: WikiService, slug: string, uid: string) {
  const w = svc.wiki(slug);
  const row = svc.db
    .prepare<
      [string, number],
      { id: number; uid: string; name: string; entity_id: number | null; deleted: number; version: number }
    >('SELECT id, uid, name, entity_id, deleted, version FROM documents WHERE uid = ? AND wiki_id = ?')
    .get(uid, w.id);
  if (!row || row.deleted || row.entity_id === null) throw new WikiError('NOT_FOUND', `No document ${uid}.`);
  return { ...row, entity: svc.store.entity(row.entity_id) };
}

// ------------------------------------------------------------------------------------------------ renaming

export const renameDocumentSchema = z
  .object({
    document: z.string().regex(DOC),
    version: z.number().int().positive(),
    name: z.string().min(1).max(200),
  })
  .strict();

export function renameDocument(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof renameDocumentSchema>,
): OwnerSaved & { name: string } {
  const d = liveDocument(svc, slug, input.document);
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (!name) throw new WikiError('INVALID', 'Give the document a name.');
  if (name === d.name)
    throw new WikiError('INVALID', `It is already called “${name}”: nothing would change.`);
  const clash = svc.db
    .prepare<[number, number], { name: string }>(
      "SELECT name FROM documents WHERE entity_id = ? AND deleted = 0 AND kind = 'entity' AND id <> ?",
    )
    .all(d.entity.id, d.id)
    .find((o) => normName(o.name) === normName(name));
  if (clash)
    throw new WikiError(
      'INVALID',
      `${d.entity.display_name} already has a document called “${clash.name}”. Choose another name.`,
    );
  const r = applyOwnerPlain(
    svc,
    slug,
    [{ op: 'update_document', document: d.uid, name }],
    { [`document:${d.uid}`]: input.version },
    `Renamed the document “${d.name}” of ${d.entity.display_name} “${name}” in the reader`,
  );
  return { ...saved(r, `Renamed “${d.name}” “${name}”`), name };
}

// ------------------------------------------------------------------------------------------------ order

export const orderDocumentsSchema = z
  .object({
    entity: z.string().regex(ENTITY),
    /** Every document of the entity, in the order wanted, each with the version read. */
    documents: z
      .array(z.object({ uid: z.string().regex(DOC), version: z.number().int().positive() }).strict())
      .min(1)
      .max(500)
      .optional(),
    /** Sort A–Z: back to automatic order. */
    automatic: z.literal(true).optional(),
  })
  .strict()
  .refine((o) => (o.documents === undefined) !== (o.automatic === undefined), {
    message: 'give the documents in order, or automatic, not both',
  });

export function orderDocuments(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof orderDocumentsSchema>,
): OwnerSaved {
  const e = svc.store.entity(input.entity);
  if (e.wiki_id !== svc.wiki(slug).id || e.deleted)
    throw new WikiError('NOT_FOUND', `No entity ${input.entity}.`);
  if (input.automatic) {
    const r = applyOwnerPlain(
      svc,
      slug,
      [{ op: 'order_documents', entity: e.uid, automatic: true }],
      {},
      `Sorted the documents of ${e.display_name} A–Z (automatic order) in the reader`,
    );
    return saved(r, `${e.display_name}’s documents are back in automatic order`);
  }
  const docs = input.documents!;
  const r = applyOwnerPlain(
    svc,
    slug,
    [{ op: 'order_documents', entity: e.uid, documents: docs.map((d) => d.uid) }],
    Object.fromEntries(docs.map((d) => [`document:${d.uid}`, d.version])),
    `Arranged the documents of ${e.display_name} in the reader`,
  );
  return saved(r, `Arranged ${e.display_name}’s documents`);
}

// ------------------------------------------------------------------------------------------------ deleting a document

/**
 * R2.1 (ADR 0152, part 2): the passages elsewhere that link to this document's passages (`#b_…` links in their prose),
 * by document, with how many links each holds: listed first in the Delete dialog. Prose links to a passage are not
 * kept as references, so the blocks holding any block link at all are read once and matched here.
 */
export function passageLinksTo(
  svc: WikiService,
  slug: string,
  document: string,
): {
  document: { uid: string; name: string };
  entity: { uid: string; name: string } | null;
  links: number;
}[] {
  const d = liveDocument(svc, slug, document);
  const own = new Set(
    svc.db
      .prepare<[number], { uid: string }>('SELECT uid FROM blocks WHERE document_id = ? AND deleted = 0')
      .all(d.id)
      .map((b) => b.uid),
  );
  if (!own.size) return [];
  const rows = svc.db
    .prepare<
      [number, number],
      { content: string; duid: string; dname: string; euid: string | null; ename: string | null }
    >(
      `SELECT b.content, d.uid AS duid, d.name AS dname, e.uid AS euid, e.display_name AS ename
         FROM blocks b JOIN documents d ON d.id = b.document_id LEFT JOIN entities e ON e.id = d.entity_id
        WHERE d.wiki_id = ? AND d.id <> ? AND b.deleted = 0 AND d.deleted = 0 AND b.content LIKE '%#b\\_%' ESCAPE '\\'`,
    )
    .all(svc.wiki(slug).id, d.id);
  const out = new Map<
    string,
    { document: { uid: string; name: string }; entity: { uid: string; name: string } | null; links: number }
  >();
  for (const r of rows) {
    const n = [...r.content.matchAll(/#(b_[0-9a-z]{16})/g)].filter((m) => own.has(m[1]!)).length;
    if (!n) continue;
    const cur = out.get(r.duid) ?? {
      document: { uid: r.duid, name: r.dname },
      entity: r.euid ? { uid: r.euid, name: r.ename ?? '' } : null,
      links: 0,
    };
    cur.links += n;
    out.set(r.duid, cur);
  }
  return [...out.values()];
}

// ------------------------------------------------------------------------------------------------ deleting an entity

interface Named {
  readonly uid: string;
  readonly name: string;
}

/** R2.1 (ADR 0152, part 4): what deleting an entity takes with it, and what refers to it (grouped). */
export interface EntityDeletePreview {
  readonly entity: Named & { readonly type: string; readonly typeLabel: string; readonly version: number };
  readonly goes: {
    readonly documents: readonly (Named & { readonly chars: number; readonly of: string })[];
    readonly facts: number;
    readonly names: readonly string[];
    readonly lives: readonly Named[];
    readonly points: number;
    /** For a map: its features (they go with it; its art stays in the library). */
    readonly features: readonly (Named & { readonly type: string })[];
  };
  readonly refers: {
    readonly mentions: readonly { document: Named; entity: Named | null; count: number }[];
    readonly facts: readonly { subject: Named; property: string; count: number }[];
    readonly links: readonly { from: Named; rel: string }[];
    readonly collections: readonly Named[];
    readonly timelines: readonly Named[];
    readonly features: readonly (Named & { readonly map: Named })[];
    readonly maps: readonly Named[];
    readonly images: readonly Named[];
  };
  /** Open questions and rulings naming it: plain text withdraws questions and refuses rulings. */
  readonly held: { readonly questions: number; readonly rulings: number; readonly externalPoints?: string[] };
  /** Something refers to it: the owner chooses send-to or plain text. */
  readonly referred: boolean;
  /** Mentions of one of its lives (send-to is not offered for those: a life is merged, not redirected). */
  readonly lifeReferences: number;
  /** What happens, in a sentence, for each choice. */
  readonly words: { readonly plain: string; readonly send: string | null; readonly simple: string };
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

function entityIn(svc: WikiService, slug: string, ref: string) {
  const w = svc.wiki(slug);
  const e = svc.store.entity(svc.entity(slug, ref).uid);
  if (e.wiki_id !== w.id || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${ref}.`);
  return e;
}

/** What deleting `ref` would do (see EntityDeletePreview); changes nothing. */
export function entityDeletePreview(
  svc: WikiService,
  slug: string,
  ref: string,
  to?: string,
): EntityDeletePreview {
  const e = entityIn(svc, slug, ref);
  const w = svc.wiki(slug);
  const db = svc.db;
  const lives = db
    .prepare<[number], { id: number; uid: string; display_name: string }>(
      'SELECT id, uid, display_name FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal, id',
    )
    .all(e.id);
  const family = [e.id, ...lives.map((l) => l.id)];
  const marks = family.map(() => '?').join(', ');
  const name = (id: number): Named => {
    const x = svc.store.entity(id);
    return { uid: x.uid, name: x.display_name };
  };
  const documents = db
    .prepare<number[], { uid: string; name: string; chars: number | null; of: string }>(
      `SELECT d.uid, d.name, x.display_name AS of,
              (SELECT SUM(length(b.text)) FROM blocks b WHERE b.document_id = d.id AND b.deleted = 0) AS chars
         FROM documents d JOIN entities x ON x.id = d.entity_id
        WHERE d.entity_id IN (${marks}) AND d.deleted = 0 ORDER BY d.entity_id <> ?, d.name`,
    )
    .all(...family, e.id)
    .map((d) => ({ uid: d.uid, name: d.name, chars: d.chars ?? 0, of: d.of }));
  const ownDocs = new Set(
    db
      .prepare<number[], { id: number }>(`SELECT id FROM documents WHERE entity_id IN (${marks})`)
      .all(...family)
      .map((r) => r.id),
  );
  const facts = db
    .prepare<number[], { n: number }>(
      `SELECT COUNT(*) AS n FROM facts WHERE subject_id IN (${marks}) AND deleted = 0 AND property <> 'name'`,
    )
    .get(...family)!.n;
  const names = db
    .prepare<number[], { v: string }>(
      `SELECT DISTINCT value_text AS v FROM facts WHERE subject_id IN (${marks}) AND deleted = 0 AND property = 'name' AND value_text IS NOT NULL ORDER BY id`,
    )
    .all(...family)
    .map((r) => r.v);
  const points = db
    .prepare<number[], { n: number }>(
      `SELECT COUNT(*) AS n FROM points WHERE entity_id IN (${marks}) AND state <> 'withdrawn'`,
    )
    .get(...family)!.n;
  const isMap = db
    .prepare<[number], { x: number }>('SELECT 1 AS x FROM maps WHERE entity_id = ? AND deleted = 0')
    .get(e.id);
  const ownFeatures = isMap
    ? db
        .prepare<[number], { uid: string; name: string; type: string }>(
          'SELECT uid, name, type FROM map_features WHERE map_id = ? AND deleted = 0 ORDER BY name, id',
        )
        .all(e.id)
    : [];

  // What refers to it (or one of its lives), from outside what goes with it.
  const mentionRows = db
    .prepare<number[], { doc: number; entity: number | null; content: string }>(
      `SELECT DISTINCT b.id, b.document_id AS doc, d.entity_id AS entity, b.content FROM refs r
         JOIN blocks b ON b.id = r.from_id AND b.deleted = 0 JOIN documents d ON d.id = b.document_id AND d.deleted = 0
        WHERE r.from_kind = 'block' AND r.to_kind = 'entity' AND r.rel = 'mention' AND r.to_id IN (${marks})`,
    )
    .all(...family)
    .filter((r) => !ownDocs.has(r.doc));
  // Each mention counted (a passage may hold several), those of a life apart.
  const familyUids = new Map(family.map((id) => [svc.store.entity(id).uid, id]));
  const mentionCounts = new Map<number, { entity: number | null; count: number }>();
  let lifeReferences = 0;
  for (const r of mentionRows) {
    const c = mentionCounts.get(r.doc) ?? { entity: r.entity, count: 0 };
    mapRuns(JSON.parse(r.content) as BlockContent, (run) => {
      for (const i of run)
        if (i.type === 'mention' && familyUids.has(i.entity)) {
          c.count++;
          if (i.entity !== e.uid) lifeReferences++;
        }
      return run;
    });
    mentionCounts.set(r.doc, c);
  }
  const mentions = [...mentionCounts.entries()].map(([doc, c]) => {
    const d = svc.store.document(doc);
    return {
      document: { uid: d.uid, name: d.name },
      entity: c.entity !== null ? name(c.entity) : null,
      count: c.count,
    };
  });
  const factRows = db
    .prepare<number[], { subject: number; property: string; type: string; target: number }>(
      `SELECT f.subject_id AS subject, f.property, s.type_key AS type, COALESCE(f.value_entity, f.side_entity) AS target
         FROM facts f JOIN entities s ON s.id = f.subject_id
        WHERE f.deleted = 0 AND (f.value_entity IN (${marks}) OR f.side_entity IN (${marks}))
       UNION ALL
       SELECT f.subject_id, f.property, s.type_key, r.to_id FROM refs r JOIN facts f ON f.id = r.from_id AND f.deleted = 0
         JOIN entities s ON s.id = f.subject_id
        WHERE r.from_kind = 'fact' AND r.to_kind = 'entity' AND r.to_id IN (${marks})
          AND f.value_entity IS NOT r.to_id AND f.side_entity IS NOT r.to_id`,
    )
    .all(...family, ...family, ...family)
    .filter((r) => !family.includes(r.subject));
  const images = new Map<number, Named>();
  const factGroups = new Map<string, { subject: Named; property: string; count: number }>();
  for (const r of factRows) {
    if (r.target !== e.id) lifeReferences++;
    if (r.type === 'image' && r.property === 'depicts') {
      images.set(r.subject, name(r.subject));
      continue;
    }
    const k = `${r.subject}|${r.property}`;
    const g = factGroups.get(k) ?? { subject: name(r.subject), property: r.property, count: 0 };
    g.count++;
    factGroups.set(k, g);
  }
  const links = db
    .prepare<number[], { from: number; rel: string }>(
      `SELECT from_entity AS "from", rel FROM links WHERE to_entity IN (${marks}) AND from_entity NOT IN (${marks})
       UNION ALL SELECT l.from_entity, l.rel FROM links l JOIN documents d ON d.id = l.to_document
        WHERE d.entity_id IN (${marks}) AND d.deleted = 0 AND l.from_entity NOT IN (${marks})`,
    )
    .all(...family, ...family, ...family, ...family)
    .map((l) => ({ from: name(l.from), rel: l.rel }));
  const like = (table: 'collections' | 'timelines', col: string) =>
    db
      .prepare<[number], { uid: string; title: string; text: string }>(
        `SELECT uid, title, ${col} AS text FROM ${table} WHERE wiki_id = ? AND deleted = 0`,
      )
      .all(w.id)
      .filter((r) => r.text && [e.uid, ...lives.map((l) => l.uid)].some((u) => r.text.includes(u)))
      .map((r) => ({ uid: r.uid, name: r.title }));
  const collections = like('collections', "CASE WHEN kind = 'list' THEN items ELSE '' END");
  const timelines = like('timelines', 'lanes');
  const features = db
    .prepare<number[], { uid: string; name: string; map: number }>(
      `SELECT uid, name, map_id AS map FROM map_features WHERE entity_id IN (${marks}) AND deleted = 0 AND map_id <> ? ORDER BY map_id, name`,
    )
    .all(...family, e.id)
    .map((f) => ({ uid: f.uid, name: f.name || '(unnamed)', map: name(f.map) }));
  const maps = db
    .prepare<number[], { id: number }>(
      `SELECT DISTINCT map_id AS id FROM map_places JOIN maps ON entity_id = map_id WHERE place_id IN (${marks}) AND deleted = 0`,
    )
    .all(...family)
    .map((m) => name(m.id));
  const externalPoints = svc.store.externalPoints(family);
  const held = {
    ...(externalPoints.length ? { externalPoints } : {}),
    questions: svc.store.openQuestionsNaming(family).length,
    rulings: db
      .prepare<number[], { n: number }>(
        `SELECT COUNT(*) AS n FROM ruling_scope s JOIN rulings r ON r.id = s.ruling_id
          WHERE s.item_kind = 'entity' AND s.item_id IN (${marks}) AND ${rulingStands(db)}`,
      )
      .get(...family)!.n,
  };
  const refers = {
    mentions,
    facts: [...factGroups.values()],
    links,
    collections,
    timelines,
    features,
    maps,
    images: [...images.values()],
  };
  const mentionCount = mentions.reduce((n, m) => n + m.count, 0);
  const parts = [
    externalPoints.length
      ? plural(externalPoints.length, 'point linked to another entity', 'points linked to other entities')
      : '',
    held.questions ? plural(held.questions, 'open question') : '',
    held.rulings ? plural(held.rulings, 'ruling') : '',
    mentionCount ? `${plural(mentionCount, 'mention')} in ${plural(mentions.length, 'document')}` : '',
    refers.facts.length
      ? plural(
          refers.facts.reduce((n, f) => n + f.count, 0),
          'fact',
        )
      : '',
    links.length ? plural(links.length, 'link') : '',
    collections.length ? plural(collections.length, 'collection entry', 'collection entries') : '',
    timelines.length ? plural(timelines.length, 'timeline lane') : '',
    features.length ? plural(features.length, 'map feature') : '',
    maps.length ? plural(maps.length, 'map', 'maps') : '',
    images.size ? plural(images.size, 'image') : '',
  ].filter(Boolean);
  const referred = parts.length > 0;
  const goesWords = [
    documents.length ? `${plural(documents.length, 'document')}` : '',
    lives.length ? plural(lives.length, 'life', 'lives') : '',
    ownFeatures.length ? plural(ownFeatures.length, 'feature') : '',
  ].filter(Boolean);
  const head = `Deletes ${e.display_name}${goesWords.length ? ` with its ${list(goesWords)}` : ''}`;
  const plainDetail = [
    held.questions ? `${plural(held.questions, 'open question')} withdrawn` : '',
    mentionCount
      ? `${plural(mentionCount, 'mention')} in ${plural(mentions.length, 'document')} become plain text`
      : '',
    refers.facts.length || images.size
      ? `${plural(refers.facts.reduce((n, f) => n + f.count, 0) + images.size, 'fact')} naming it ${refers.facts.reduce((n, f) => n + f.count, 0) + images.size === 1 ? 'is' : 'are'} withdrawn`
      : '',
    links.length || collections.length || timelines.length
      ? `${list([links.length ? plural(links.length, 'link') : '', collections.length ? plural(collections.length, 'collection entry', 'collection entries') : '', timelines.length ? plural(timelines.length, 'timeline lane') : ''].filter(Boolean))} removed`
      : '',
    features.length || maps.length
      ? `${list([features.length ? plural(features.length, 'map feature') : '', maps.length ? plural(maps.length, 'map') : ''].filter(Boolean))} unlinked`
      : '',
  ].filter(Boolean);
  const target = to
    ? (() => {
        try {
          return entityIn(svc, slug, to);
        } catch {
          return null;
        }
      })()
    : null;
  return {
    entity: {
      uid: e.uid,
      name: e.display_name,
      type: e.type_key,
      typeLabel: svc.store.typeDef(w.id, e.type_key)?.label ?? e.type_key,
      version: e.version,
    },
    goes: {
      documents,
      facts,
      names,
      lives: lives.map((l) => ({ uid: l.uid, name: l.display_name })),
      points,
      features: ownFeatures.map((f) => ({ uid: f.uid, name: f.name || '(unnamed)', type: f.type })),
    },
    refers,
    held,
    referred,
    lifeReferences,
    words: {
      simple: `${head}. Nothing refers to it.`,
      plain: `${head}; ${plainDetail.length ? list(plainDetail) : 'nothing refers to it'}.`,
      send: referred
        ? `${head}; ${list(parts)} ${parts.length === 1 && !/s$/.test(parts[0]!) ? 'is' : 'are'} sent to ${target ? target.display_name : 'the entity you choose'}.`
        : null,
    },
  };
}

function list(xs: readonly string[]): string {
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

export const deleteEntitySchema = z
  .object({
    entity: z.string().regex(ENTITY),
    version: z.number().int().positive(),
    /** Only when something refers to it: send it to another entity, or keep the words as plain text. */
    references: z.enum(['send', 'plain']).optional(),
    to: z.string().regex(ENTITY).optional(),
  })
  .strict()
  .refine((o) => o.references !== 'send' || o.to !== undefined, {
    message: 'choose the entity to send them to',
  });

/**
 * One owner revision deleting an entity with everything that goes with it: a map's features and its map; a person's
 * lives (each the same way); its documents (retired, any typed links to them following the entity); then the entity,
 * what refers to it sent to another entity (the existing redirect) or left as plain words. Revert restores it all.
 */
export function deleteEntityOwner(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof deleteEntitySchema>,
): OwnerSaved & { words: string } {
  const p = entityDeletePreview(svc, slug, input.entity, input.to);
  const e = svc.store.entity(p.entity.uid);
  // FB-140 (ADR 0162): an image is deleted for good through the bin (its page's Delete for good), never here.
  if (e.type_key === 'image')
    throw new WikiError(
      'INVALID',
      `${e.display_name} is an image: delete it for good from its page or the Gallery (Delete for good), which puts it in the bin first.`,
    );
  if (p.referred && !input.references)
    throw new WikiError(
      'INVALID',
      `Things refer to ${e.display_name}: choose whether to send them to another entity or keep their words as plain text.`,
    );
  const mode = p.referred ? input.references! : 'plain';
  let to: string | null = null;
  if (mode === 'send') {
    const t = entityIn(svc, slug, input.to!);
    if (t.id === e.id) throw new WikiError('INVALID', 'Choose another entity to send them to.');
    if (t.type_key === 'image' || e.type_key === 'image')
      throw new WikiError(
        'INVALID',
        'An image’s references cannot be sent to another entity: keep the words as plain text.',
      );
    if (p.lifeReferences)
      throw new WikiError(
        'INVALID',
        `${plural(p.lifeReferences, 'reference')} name${p.lifeReferences === 1 ? 's' : ''} one of ${e.display_name}’s lives, and a life’s references cannot be sent to another entity here: keep the words as plain text, or merge the person.`,
      );
    to = t.uid;
  }
  const ops: unknown[] = [];
  const db = svc.db;
  const retireAll = (entityId: number) => {
    for (const d of db
      .prepare<[number], { id: number; uid: string }>(
        'SELECT id, uid FROM documents WHERE entity_id = ? AND deleted = 0 ORDER BY id',
      )
      .all(entityId)) {
      const linked = db
        .prepare<[number], { x: number }>('SELECT 1 AS x FROM links WHERE to_document = ? LIMIT 1')
        .get(d.id);
      ops.push({
        op: 'retire_document',
        document: d.uid,
        ...(linked ? { redirect: svc.store.entity(entityId).uid } : {}),
      });
    }
  };
  if (
    p.goes.features.length ||
    db.prepare('SELECT 1 FROM maps WHERE entity_id = ? AND deleted = 0').get(e.id)
  ) {
    for (const f of p.goes.features) ops.push({ op: 'delete_feature', feature: f.uid });
    ops.push({ op: 'delete_map', map: e.uid });
  }
  for (const l of p.goes.lives) {
    retireAll(svc.store.entity(l.uid).id);
    ops.push({ op: 'delete_entity', entity: l.uid, plain: true });
  }
  retireAll(e.id);
  ops.push(
    to
      ? { op: 'delete_entity', entity: e.uid, redirect: to }
      : { op: 'delete_entity', entity: e.uid, plain: true },
  );
  const words = !p.referred ? p.words.simple : mode === 'send' ? p.words.send! : p.words.plain;
  const r = applyOwnerPlain(
    svc,
    slug,
    ops,
    { [`entity:${e.uid}`]: input.version },
    `${words.replace(/\.$/, '')} (in the reader)`,
  );
  return { ...saved(r, `Deleted ${e.display_name}`), words };
}

// ------------------------------------------------------------------------------------------------ descriptions

/** R2.2 (ADR 0152, part 6): the owner's “Add a description”. */
export const newDescriptionSchema = z.object({ entity: z.string().regex(ENTITY) }).strict();

/**
 * R2.2: the entity's description to edit: the one it has (even empty), else a new one made as a revision (with one empty
 * passage, as a new document is), which the reader then opens in its editor. Its words are written as any document's.
 */
export function newDescription(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof newDescriptionSchema>,
): { document: string; made: boolean; revision?: string; message?: string } {
  const w = svc.wiki(slug);
  const e = svc.store.entity(input.entity);
  if (e.deleted || e.wiki_id !== w.id) throw new WikiError('NOT_FOUND', 'That entity is not in this wiki.');
  const had = svc.db
    .prepare<[number], { uid: string }>(
      `SELECT uid FROM documents WHERE entity_id = ? AND kind = '${DESCRIPTION_KIND}' AND deleted = 0`,
    )
    .get(e.id);
  if (had) return { document: had.uid, made: false };
  const r = applyOwnerPlain(
    svc,
    slug,
    [
      { op: 'create_document', ref: '$d', entity: e.uid, name: DESCRIPTION_NAME, description: true },
      { op: 'insert_block', document: '$d', content: { type: 'paragraph', content: [] } },
    ],
    {},
    `Made a description of ${e.display_name} in the reader`,
  );
  const s = saved(r, `A description of ${e.display_name} was made`);
  return { document: r.refs.$d!, made: true, revision: s.revision, message: s.message };
}
