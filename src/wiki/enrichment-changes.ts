/** ADR 0159. Expand the requested pages once, in both directions. A reference
 * to a fact reaches its subject. Only a participant edge can cross a shared
 * event or relationship. Neither enrichment records nor flags are revisions. */
import type { WikiService } from './service.js';
import type { BlockState, FactState, ItemKind, ItemState } from './store.js';
import { textChange } from './text-change.js';
import { describeChange } from './wording.js';
import { factSentence } from './review.js';
import type { TypeDefinition } from './types.js';

export function changesSince(svc: WikiService, pages: { id: number; seq: number }[]) {
  if (!pages.length) return [];
  return svc.db
    .prepare<[string], { page: number; entity: string; name: string; revision: string; own: number }>(
      `WITH base AS MATERIALIZED (
    SELECT value ->> 'id' AS page, value ->> 'seq' AS seq FROM json_each(?)
  ), members AS MATERIALIZED (
    SELECT page, page AS id FROM base UNION ALL
    SELECT page,e.id FROM base JOIN entities e ON e.person_id=page WHERE e.deleted=0
  ), docs AS MATERIALIZED (
    SELECT m.page,d.id FROM members m JOIN documents d ON d.entity_id=m.id WHERE d.deleted=0
  ), properties AS MATERIALIZED (
    SELECT m.page,f.id FROM members m JOIN facts f ON f.subject_id=m.id WHERE f.deleted=0
  ), outgoing AS (
    SELECT p.page,r.to_kind,r.to_id FROM properties p JOIN refs r ON r.from_kind='fact' AND r.from_id=p.id
    UNION ALL
    SELECT d.page,r.to_kind,r.to_id FROM docs d JOIN blocks b ON b.document_id=d.id AND b.deleted=0
      JOIN refs r ON r.from_kind='block' AND r.from_id=b.id
  ), incoming AS (
    SELECT m.page,r.from_kind,r.from_id FROM members m JOIN refs r ON r.to_kind='entity' AND r.to_id=m.id
    UNION ALL
    SELECT p.page,r.from_kind,r.from_id FROM properties p JOIN refs r ON r.to_kind='fact' AND r.to_id=p.id
  ), edges(page,id) AS (
    SELECT page,to_id FROM outgoing WHERE to_kind='entity'
    UNION ALL SELECT page,f.subject_id FROM outgoing JOIN facts f ON to_kind='fact' AND f.id=to_id
    UNION ALL SELECT page,f.subject_id FROM incoming JOIN facts f ON from_kind='fact' AND f.id=from_id WHERE f.deleted=0
    UNION ALL SELECT page,d.entity_id FROM incoming JOIN blocks b ON from_kind='block' AND b.id=from_id
      JOIN documents d ON d.id=b.document_id WHERE b.deleted=0 AND d.deleted=0
    UNION ALL SELECT m.page,COALESCE(l.to_entity,d.entity_id) FROM members m JOIN links l ON l.from_entity=m.id
      LEFT JOIN documents d ON d.id=l.to_document
    UNION ALL SELECT page,l.from_entity FROM members m JOIN links l ON l.to_entity=m.id
    UNION ALL SELECT page,l.from_entity FROM docs d JOIN links l ON l.to_document=d.id
    UNION ALL SELECT m.page,b.value_entity FROM members m
      JOIN facts a ON a.value_entity=m.id AND a.property='participant' AND a.deleted=0
      JOIN entities ev ON ev.id=a.subject_id AND ev.type_key IN ('event','relationship') AND ev.deleted=0
      JOIN facts b ON b.subject_id=ev.id AND b.property='participant' AND b.deleted=0
  ), neighbours AS MATERIALIZED (
    SELECT page,page AS person FROM base
    UNION SELECT page,COALESCE(e.person_id,e.id) FROM edges JOIN entities e ON e.id=edges.id
  )
  SELECT DISTINCT n.page,e.uid entity,e.display_name name,r.uid revision,n.page=n.person own,r.application_seq
  FROM neighbours n JOIN base ON base.page=n.page
  JOIN entities e ON e.id=n.person JOIN entities p ON p.id=n.page AND p.wiki_id=e.wiki_id
  JOIN revision_entities t ON t.person_id=n.person JOIN revisions r ON r.id=t.revision_id
  WHERE r.application_seq>base.seq ORDER BY own DESC,r.application_seq,e.uid`,
    )
    .all(JSON.stringify(pages));
}

/** Limit the diff to the changed neighbour and its lives, even for a batch revision. */
export function connectedChange(
  svc: WikiService,
  wiki: string,
  page: number,
  entity: string,
  revision: string,
) {
  const rev = svc.revisionOf(wiki, revision);
  const person = svc.store.entity(entity).id;
  const say = svc.sayer(rev.wiki_id);
  const passages = svc.db
    .prepare<[number, number, number, number], { document: string; block: string; text: string }>(
      `SELECT DISTINCT d.uid document,b.uid block,b.text FROM entities target
 JOIN refs r ON r.to_kind='entity' AND r.to_id=target.id AND r.from_kind='block' AND r.rel='mention'
 JOIN blocks b ON b.id=r.from_id AND b.deleted=0 JOIN documents d ON d.id=b.document_id AND d.deleted=0
 JOIN entities x ON x.id=d.entity_id AND x.deleted=0
 WHERE (target.id=? OR target.person_id=?) AND (x.id=? OR x.person_id=?) ORDER BY d.id,b.position`,
    )
    .all(person, person, page, page);
  const rows = svc.db
    .prepare<[number, number, number], { kind: ItemKind; id: number; before: string | null; after: string }>(
      `WITH subjects AS (SELECT e.uid FROM revision_entities t JOIN entities e ON e.id=t.entity_id
   WHERE t.revision_id=? AND t.person_id=?),
 images AS (SELECT c.id,c.item_kind,c.item_id,i.value AS image FROM changes c,json_each(json_array(c.before,c.after)) i
   WHERE c.revision_id=? AND i.value IS NOT NULL),
 relevant AS (
 SELECT i.id FROM images i WHERE CASE i.item_kind
   WHEN 'entity' THEN (SELECT uid FROM entities WHERE id=i.item_id)
   WHEN 'fact' THEN i.image ->> 'subject'
   WHEN 'document' THEN i.image ->> 'entity'
   WHEN 'block' THEN (SELECT COALESCE(
     (SELECT after FROM changes WHERE item_kind='document' AND item_id=d.id AND id<=i.id ORDER BY id DESC LIMIT 1),
     (SELECT before FROM changes WHERE item_kind='document' AND item_id=d.id AND id>i.id ORDER BY id LIMIT 1),
     json_object('entity',e.uid)) ->> 'entity'
     FROM documents d LEFT JOIN entities e ON e.id=d.entity_id WHERE d.uid=i.image ->> 'document')
   END IN (SELECT uid FROM subjects)),
 grouped AS (SELECT min(id) a,max(id) b FROM changes WHERE id IN (SELECT id FROM relevant)
   GROUP BY item_kind,item_id ORDER BY a LIMIT 13)
 SELECT a.item_kind kind,a.item_id id,a.before,b.after FROM grouped
 JOIN changes a ON a.id=grouped.a JOIN changes b ON b.id=grouped.b`,
    )
    .all(rev.id, person, rev.id);
  const diff = rows.slice(0, 12).map((row) => {
    const before = row.before ? (JSON.parse(row.before) as ItemState) : null;
    const after = JSON.parse(row.after) as ItemState;
    const uid = svc.store.uidOf(row.kind, row.id);
    const change = { kind: row.kind, uid, before, after };
    if (row.kind === 'block' || row.kind === 'fact') {
      const render = (s: ItemState | null, past: boolean) =>
        !s || s.deleted
          ? ''
          : row.kind === 'block'
            ? say.blockText((s as BlockState).content)
            : factSentence(s as FactState, say, past);
      const edit = textChange({ page: entity, before: render(before, true), after: render(after, false) });
      if (edit) return { uid, before: edit.before, after: edit.after };
    }
    return { uid, change: describeChange(change, say).slice(0, 600) };
  });
  return { entity, revision, summary: rev.summary, diff, more: rows.length > 12, passages };
}

export function checklistChanges(
  svc: WikiService,
  wikiId: number,
  type: string,
  previous: { type: string; checklist: number; fields: number },
) {
  const current = svc.store.typeDef(wikiId, type)!;
  const read = (version: number) => {
    const row = svc.db
      .prepare<[number, string, number], { definition: string }>(
        'SELECT definition FROM types WHERE wiki_id=? AND key=? AND version=?',
      )
      .get(wikiId, previous.type, version);
    return row ? (JSON.parse(row.definition) as TypeDefinition) : null;
  };
  const old = read(previous.fields);
  const lines = (d: TypeDefinition | null) =>
    d?.checklist
      ?.split('\n')
      .map((s) => s.trim())
      .filter(Boolean) ?? [];
  const was = lines(read(previous.checklist));
  const now = lines(current);
  return {
    newItems: now.filter((x) => !was.includes(x)),
    removedItems: was.filter((x) => !now.includes(x)),
    newFields: current.fields.filter((f) => !old?.fields.some((o) => o.key === f.key)),
    changedFields: current.fields.filter((f) =>
      old?.fields.some((o) => o.key === f.key && JSON.stringify(o) !== JSON.stringify(f)),
    ),
    removedFields:
      old?.fields.filter((o) => !current.fields.some((f) => o.key === f.key)).map((o) => o.key) ?? [],
    newStages: current.lifecycle?.filter((x) => !old?.lifecycle?.includes(x)) ?? [],
  };
}
