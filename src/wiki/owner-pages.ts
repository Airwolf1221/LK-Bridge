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
import { normName } from './checks/names.js';
import { applyOwner } from './owner-facts.js';
import type { ApplyResult } from './revisions.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';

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
      'SELECT name FROM documents WHERE entity_id = ? AND deleted = 0 AND id <> ?',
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
