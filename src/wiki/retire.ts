/**
 * W4e (ADR 0132): retiring a document. A document is retired, never erased: it and its blocks stay in history, and leave
 * the entity's tabs, the reader, search and as-of answers. This module reads what a retirement would do (its preview);
 * the operation itself (`retire_document`) is applied by the revision's applier, which uses the same reading so the
 * preview and the change never differ.
 *
 * - Typed links to the document (`links.to_document`) are refused unless a redirect names another document or the
 *   entity itself; with one, each is re-pointed there by what the link joins (its natural key, never its id).
 * - Facts the document owns move, never lost: to `factsTo` (another document of the same entity), or to the entity.
 * - Unresolved points and open questions that cite its blocks keep the item; they are listed.
 * - Open findings on its blocks are resolved (never dismissed), with the reason "document retired".
 * - A routing document (one the import made from a LegendKeeper [INDEX] page) lists every entity it mentions that the
 *   owning entity does not otherwise reach (no typed link, no relationship, no mention in its other documents): a
 *   warning, never a refusal.
 */
import { OPEN_QUESTION } from './question-state.js';
import { describer } from './asof.js';
import { RETIRED_FINDING_REASON } from './checks/findings.js';
import {
  kindOfUid,
  WikiError,
  type DocumentRow,
  type EntityRow,
  type FactRow,
  type WikiStore,
} from './store.js';

/** The reason an open finding on a retired document's block is resolved with. */
export const RETIRED_REASON = RETIRED_FINDING_REASON;

export interface RetireInput {
  readonly document: string;
  /** Another document (d_…), or the owning entity itself (e_…): where links to the document lead instead. */
  readonly redirect?: string | undefined;
  /** Another document of the same entity, for the facts the document owns (default: the entity itself). */
  readonly factsTo?: string | undefined;
}

export interface Named {
  readonly uid: string;
  readonly name: string;
}

export interface LinkTarget extends Named {
  readonly kind: 'entity' | 'document';
}

export interface RetirePreview {
  readonly document: Named & { readonly entity: Named; readonly blocks: number; readonly routing: boolean };
  /** The facts it owns, and where each moves. */
  readonly facts: readonly { readonly uid: string; readonly words: string; readonly to: LinkTarget }[];
  /** The typed links to it, and where each is re-pointed (null: no redirect given, so the retirement is refused). */
  readonly links: readonly {
    readonly from: Named;
    readonly rel: 'depends_on' | 'related';
    readonly to: LinkTarget | null;
    /** True when re-pointing it would make a link the entity already has, or a link to itself: it is removed. */
    readonly absorbed?: true;
  }[];
  /** True when links point at it and no redirect was given: the retirement would be refused. */
  readonly needsRedirect: boolean;
  /** Where links may be redirected: the entity itself and its other documents. */
  readonly redirectChoices: readonly LinkTarget[];
  /** Unresolved points and open questions citing its blocks (or the document): kept, shown "in a retired document". */
  readonly points: readonly { readonly uid: string; readonly text: string; readonly entity: Named }[];
  readonly questions: readonly { readonly uid: string; readonly text: string }[];
  /** Open findings on its blocks: resolved, with the reason "document retired". */
  readonly findings: readonly { readonly uid: string; readonly kind: string; readonly text: string }[];
  /** A routing document: the entities it mentions that the owner does not otherwise reach (a warning). */
  readonly notReached: readonly (Named & { readonly type: string })[];
  /** The preview in a few sentences. */
  readonly words: string;
}

/** The resolved parts of a retirement, for the preview and the applier alike. */
export interface RetirePlan {
  readonly doc: DocumentRow;
  readonly owner: EntityRow;
  readonly redirect:
    | { readonly kind: 'entity'; readonly entity: EntityRow }
    | { readonly kind: 'document'; readonly doc: DocumentRow }
    | null;
  readonly factsTo: DocumentRow | null;
}

/** Checks a retirement's arguments and resolves them; throws in words when one does not fit. */
export function planRetire(store: WikiStore, wikiId: number, input: RetireInput): RetirePlan {
  let doc: DocumentRow;
  try {
    doc = store.document(input.document);
  } catch {
    throw new WikiError('NOT_FOUND', `No document ${input.document}.`);
  }
  if (doc.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No document ${input.document}.`);
  if (doc.deleted) {
    const r = retiredBy(store, doc);
    throw new WikiError(
      'NOT_FOUND',
      r ? `${doc.name} (${doc.uid}) is already retired, by ${r}.` : `Document ${doc.uid} has been deleted.`,
    );
  }
  if (doc.entity_id === null)
    throw new WikiError(
      'INVALID',
      `${doc.name} is a ${doc.kind} document of the wiki, not of an entity: only an entity's document is retired (a narrative is changed with the fiction tools).`,
    );
  const owner = store.entity(doc.entity_id);
  let redirect: RetirePlan['redirect'] = null;
  if (input.redirect !== undefined) {
    const kind = kindOfUid(input.redirect);
    if (kind === 'document') {
      const d = store.document(input.redirect);
      if (d.wiki_id !== wikiId || d.deleted)
        throw new WikiError('NOT_FOUND', `No document ${input.redirect}.`);
      if (d.id === doc.id)
        throw new WikiError(
          'INVALID',
          'A retired document cannot be its own redirect: name another document, or the entity.',
        );
      redirect = { kind: 'document', doc: d };
    } else if (kind === 'entity') {
      const e = store.follow(store.entity(input.redirect));
      if (e.id !== store.follow(owner).id)
        throw new WikiError(
          'INVALID',
          `A retired document's links lead to another document or to its own entity (${owner.display_name}, ${owner.uid}), not to ${e.display_name}: to send them elsewhere, name a document of that entity.`,
        );
      redirect = { kind: 'entity', entity: owner };
    } else
      throw new WikiError(
        'INVALID',
        `The redirect is a document (d_…) or the entity itself (e_…), not ${input.redirect}.`,
      );
  }
  let factsTo: DocumentRow | null = null;
  if (input.factsTo !== undefined) {
    const d = store.document(input.factsTo);
    if (d.wiki_id !== wikiId || d.deleted) throw new WikiError('NOT_FOUND', `No document ${input.factsTo}.`);
    if (d.id === doc.id)
      throw new WikiError('INVALID', 'The facts cannot stay on the document being retired.');
    if (d.entity_id !== doc.entity_id)
      throw new WikiError(
        'INVALID',
        `${d.name} is not a document of ${owner.display_name}: the facts move to another of its documents, or to the entity.`,
      );
    factsTo = d;
  }
  return { doc, owner, redirect, factsTo };
}

/** The links to a document, as the links table holds them. */
export interface LinkRow {
  readonly wiki_id: number;
  readonly from_entity: number;
  readonly rel: 'depends_on' | 'related';
  readonly to_entity: number | null;
  readonly to_document: number | null;
  readonly to_view: string | null;
}

export function linksTo(store: WikiStore, docId: number): LinkRow[] {
  return store.db
    .prepare<[number], LinkRow>(
      'SELECT wiki_id, from_entity, rel, to_entity, to_document, to_view FROM links WHERE to_document = ? ORDER BY id',
    )
    .all(docId);
}

/** Where a link to the retired document leads under the plan's redirect (its new natural key), or null for none. */
export function repointedKey(plan: RetirePlan, l: LinkRow): LinkRow | null {
  const r = plan.redirect;
  if (!r) return null;
  if (r.kind === 'entity') return { ...l, to_entity: r.entity.id, to_document: null };
  return { ...l, to_entity: l.to_entity === null ? null : r.doc.entity_id, to_document: r.doc.id };
}

export function ownedFacts(store: WikiStore, docId: number): FactRow[] {
  return store.db
    .prepare<[number], FactRow>('SELECT * FROM facts WHERE document_id = ? AND deleted = 0 ORDER BY id')
    .all(docId);
}

/** The open findings on the document's standing blocks. */
export function findingsOn(store: WikiStore, docId: number) {
  return store.db
    .prepare<[number], { id: number; uid: string; kind: string; text: string }>(
      `SELECT f.id, f.uid, f.kind, f.text FROM findings f JOIN blocks b ON b.id = f.item_id
        WHERE f.item_kind = 'block' AND f.state = 'open' AND b.document_id = ? AND b.deleted = 0 ORDER BY f.id`,
    )
    .all(docId);
}

/** The revision that retired a document (its uid), or null when it was not retired (deleted another way, or live). */
export function retiredBy(store: WikiStore, doc: DocumentRow): string | null {
  if (!doc.deleted) return null;
  const rev = store.db
    .prepare<[number], { uid: string; ops: string; result: string | null }>(
      `SELECT r.uid, r.ops, r.result FROM changes c JOIN revisions r ON r.id = c.revision_id
        WHERE c.item_kind = 'document' AND c.item_id = ? ORDER BY c.id DESC LIMIT 1`,
    )
    .get(doc.id);
  if (!rev) return null;
  // The revision that last deleted it retired it when, followed back through reverts, it comes to a retire_document of
  // this document an even number of reverts away (a revert of a revert of a retirement retires it again).
  const row = store.db.prepare<[string], { id: number; ops: string; reverts: number | null }>(
    'SELECT id, ops, reverts FROM revisions WHERE uid = ?',
  );
  const byId = store.db.prepare<[number], { id: number; ops: string; reverts: number | null }>(
    'SELECT id, ops, reverts FROM revisions WHERE id = ?',
  );
  let cur = row.get(rev.uid);
  for (let depth = 0; cur && depth < 50; depth++) {
    if (cur.reverts === null) {
      const retires = (JSON.parse(cur.ops) as { op: string; document?: string }[]).some(
        (o) => o.op === 'retire_document' && o.document === doc.uid,
      );
      return retires && depth % 2 === 0 ? rev.uid : null;
    }
    cur = byId.get(cur.reverts);
  }
  return null;
}

/** A deleted document in words: “the retired document “Name” of Entity (d_…), retired by r_…”, or deleted. */
export function goneWords(store: WikiStore, d: DocumentRow): string {
  const by = retiredBy(store, d);
  const of = d.entity_id !== null ? ` of ${store.entity(d.entity_id).display_name}` : '';
  return by
    ? `the retired document “${d.name}”${of} (${d.uid}), retired by ${by}: revert that to change it.`
    : `the deleted document ${d.uid}.`;
}

/** What a retirement would do, in data and in words. */
export function previewRetire(store: WikiStore, wikiId: number, input: RetireInput): RetirePreview {
  const plan = planRetire(store, wikiId, input);
  const { doc, owner } = plan;
  const db = store.db;
  const named = (e: EntityRow): Named => ({ uid: e.uid, name: e.display_name });
  const target = (to: LinkRow): LinkTarget =>
    to.to_document !== null
      ? {
          kind: 'document',
          uid: store.uidOf('document', to.to_document),
          name: store.document(to.to_document).name,
        }
      : { kind: 'entity', ...named(store.entity(to.to_entity!)) };
  const exists = db.prepare(
    'SELECT 1 FROM links WHERE wiki_id = ? AND from_entity = ? AND rel = ? AND to_entity IS ? AND to_document IS ? AND to_view IS ?',
  );
  const links = linksTo(store, doc.id).map((l) => {
    const next = repointedKey(plan, l);
    const absorbed =
      next !== null &&
      (next.from_entity === next.to_entity && next.to_document === null
        ? true
        : exists.get(
            next.wiki_id,
            next.from_entity,
            next.rel,
            next.to_entity,
            next.to_document,
            next.to_view,
          ) !== undefined);
    return {
      from: named(store.entity(l.from_entity)),
      rel: l.rel,
      to: next ? target(next) : null,
      ...(absorbed ? { absorbed: true as const } : {}),
    };
  });
  const say = describer(store, wikiId);
  const factTo: LinkTarget = plan.factsTo
    ? { kind: 'document', uid: plan.factsTo.uid, name: plan.factsTo.name }
    : { kind: 'entity', ...named(owner) };
  const facts = ownedFacts(store, doc.id).map((f) => ({
    uid: f.uid,
    words: factWords(store, f, say),
    to: factTo,
  }));
  const blocks = db
    .prepare<[number], { n: number }>(
      'SELECT COUNT(*) AS n FROM blocks WHERE document_id = ? AND deleted = 0',
    )
    .get(doc.id)!.n;
  const points = db
    .prepare<[number], { uid: string; text: string; entity_id: number }>(
      `SELECT DISTINCT p.uid, p.text, p.entity_id FROM points p JOIN point_items i ON i.point_id = p.id
         JOIN blocks b ON i.item_kind = 'block' AND b.id = i.item_id
        WHERE b.document_id = ? AND p.state = 'open' ORDER BY p.id`,
    )
    .all(doc.id)
    .map((p) => ({ uid: p.uid, text: p.text, entity: named(store.entity(p.entity_id)) }));
  const questions = db
    .prepare<[number, number], { uid: string; text: string }>(
      `SELECT DISTINCT q.uid, q.text FROM questions q JOIN question_items i ON i.question_id = q.id
        WHERE ${OPEN_QUESTION} AND ((i.item_kind = 'block' AND i.item_id IN (SELECT id FROM blocks WHERE document_id = ?))
           OR (i.item_kind = 'document' AND i.item_id = ?)) ORDER BY q.id`,
    )
    .all(doc.id, doc.id);
  const findings = findingsOn(store, doc.id).map(({ uid, kind, text }) => ({ uid, kind, text }));
  const routing =
    db
      .prepare<[number, string], { routing: number }>(
        'SELECT routing FROM import_documents WHERE wiki_id = ? AND document_uid = ?',
      )
      .get(wikiId, doc.uid)?.routing === 1;
  const notReached = routing ? unreached(store, doc, owner) : [];
  const redirectChoices: LinkTarget[] = [
    { kind: 'entity', ...named(owner) },
    ...db
      .prepare<[number, number], { uid: string; name: string }>(
        "SELECT uid, name FROM documents WHERE entity_id = ? AND deleted = 0 AND kind = 'entity' AND id <> ? ORDER BY id",
      )
      .all(owner.id, doc.id)
      .map((d) => ({ kind: 'document' as const, uid: d.uid, name: d.name })),
  ];
  const needsRedirect = links.length > 0 && plan.redirect === null;
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const words = [
    `Retires “${doc.name}” of ${owner.display_name} (${n(blocks, 'block')}): it leaves the entity's tabs, the reader, search and as-of answers, and stays in history; Revert restores it.`,
    facts.length
      ? `${n(facts.length, 'fact')} it owns move to ${factTo.kind === 'entity' ? `${factTo.name} itself` : `“${factTo.name}”`}.`
      : '',
    links.length
      ? needsRedirect
        ? `${n(links.length, 'typed link')} point at it: give a redirect (another document, or the entity itself), or it is refused.`
        : `${n(links.length, 'typed link')} to it ${links.length === 1 ? 'is' : 'are'} re-pointed to ${links[0]!.to!.kind === 'entity' ? `${links[0]!.to!.name} itself` : `“${links[0]!.to!.name}”`}.`
      : '',
    points.length || questions.length
      ? `${[points.length ? n(points.length, 'unresolved point') : '', questions.length ? n(questions.length, 'open question') : ''].filter(Boolean).join(' and ')} cite it and keep the item (shown as in a retired document).`
      : '',
    findings.length
      ? `${n(findings.length, 'open finding')} on its blocks ${findings.length === 1 ? 'is' : 'are'} resolved (${RETIRED_REASON}).`
      : '',
    routing
      ? notReached.length
        ? `It is a LegendKeeper index: ${n(notReached.length, 'entity', 'entities')} it mentions ${notReached.length === 1 ? 'is' : 'are'} not otherwise reached from ${owner.display_name} (no typed link, relationship or mention in its other documents): ${notReached
            .slice(0, 12)
            .map((e) => e.name)
            .join(
              ', ',
            )}${notReached.length > 12 ? ', …' : ''}. Link them first, unless they are deliberately left.`
        : `It is a LegendKeeper index, and everything it mentions is reached otherwise.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    document: { uid: doc.uid, name: doc.name, entity: named(owner), blocks, routing },
    facts,
    links,
    needsRedirect,
    redirectChoices,
    points,
    questions,
    findings,
    notReached,
    words,
  };
}

function factWords(store: WikiStore, f: FactRow, say: ReturnType<typeof describer>): string {
  const s = store.factState(f);
  const v =
    s.value.kind === 'text'
      ? s.value.text
      : s.value.kind === 'enum'
        ? s.value.value
        : s.value.kind === 'number'
          ? String(s.value.number)
          : s.value.kind === 'entity'
            ? store.entity(s.value.entity).display_name
            : s.value.kind === 'recurring'
              ? say.recurring(s.value.recurring)
              : say.date(s.value.date);
  return `${store.entity(f.subject_id).display_name}: ${f.property}${f.role ? ` (${f.role})` : ''} ${v}`;
}

/**
 * The entities a routing document mentions that its owner does not otherwise reach: no typed link from the owner (or
 * its person or lives), no relationship or entity-valued fact between them, and no mention in its other documents.
 */
function unreached(store: WikiStore, doc: DocumentRow, owner: EntityRow): (Named & { type: string })[] {
  const db = store.db;
  const selves = new Set<number>([owner.id]);
  if (owner.person_id !== null) selves.add(owner.person_id);
  for (const { id } of db
    .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
    .all(owner.person_id ?? owner.id))
    selves.add(id);
  const me = [...selves];
  const marks = me.map(() => '?').join(', ');
  const mentioned = db
    .prepare<[number], { id: number }>(
      `SELECT DISTINCT r.to_id AS id FROM refs r JOIN blocks b ON b.id = r.from_id
        WHERE r.from_kind = 'block' AND r.rel = 'mention' AND r.to_kind = 'entity' AND b.document_id = ? AND b.deleted = 0`,
    )
    .all(doc.id)
    .map((r) => r.id);
  const reached = new Set<number>();
  for (const { id } of db
    .prepare<number[], { id: number }>(
      `SELECT DISTINCT r.to_id AS id FROM refs r JOIN blocks b ON b.id = r.from_id JOIN documents d ON d.id = b.document_id
        WHERE r.from_kind = 'block' AND r.rel = 'mention' AND r.to_kind = 'entity' AND b.deleted = 0 AND d.deleted = 0
          AND d.entity_id IN (${marks}) AND d.id <> ?`,
    )
    .all(...me, doc.id))
    reached.add(id);
  for (const { id } of db
    .prepare<number[], { id: number }>(
      `SELECT to_entity AS id FROM links WHERE from_entity IN (${marks}) AND to_entity IS NOT NULL
       UNION SELECT from_entity AS id FROM links WHERE to_entity IN (${marks})
       UNION SELECT value_entity AS id FROM facts WHERE subject_id IN (${marks}) AND value_kind = 'entity' AND deleted = 0
       UNION SELECT subject_id AS id FROM facts WHERE value_entity IN (${marks}) AND value_kind = 'entity' AND deleted = 0
       UNION SELECT o.value_entity AS id FROM facts p JOIN facts o ON o.subject_id = p.subject_id
          AND o.property = 'participant' AND o.deleted = 0
        WHERE p.property = 'participant' AND p.deleted = 0 AND p.value_entity IN (${marks})`,
    )
    .all(...me, ...me, ...me, ...me, ...me))
    reached.add(id);
  const out: (Named & { type: string })[] = [];
  for (const id of mentioned) {
    if (selves.has(id) || reached.has(id)) continue;
    const e = store.entity(id);
    if (e.deleted) continue;
    // A life is reached when its person is, and the other way round.
    if ((e.person_id !== null && reached.has(e.person_id)) || selves.has(e.person_id ?? -1)) continue;
    out.push({ uid: e.uid, name: e.display_name, type: e.type_key });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
