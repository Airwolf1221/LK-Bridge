/** ADR 0160. Evidence comes from the subject and journal of an enrichment
 * workstream. An incidental mention of enrichment in a summary proves nothing. */
import { plainText } from './content.js';
import { wikiChanged } from './events.js';
import type { WikiService } from './service.js';
import { WikiError, type BlockState } from './store.js';
import type { Upgrade } from './upgrades.js';
import { workstreamJournal } from './workstreams.js';

interface Stream {
  id: number;
  title: string;
  state: string;
  decisions: string;
  opened_by: string | null;
}
interface Subject {
  id: number;
  uid: string;
  type: string;
  created: number | null;
  creator: number | null;
}
interface Evidence {
  id: number;
  seq: number;
  at: number;
  author: string;
  uid: string;
}
type Kind = 'enriched' | 'covered' | 'progress';
interface Inference {
  entity: number;
  stream: number;
  kind: Kind;
  at: number;
  seq: number;
  author: string;
  revisions: string[];
  note: string;
}

function typeNames(svc: WikiService, wiki: number) {
  const names = new Map<string, string>();
  for (const key of svc.store.typeKeys(wiki)) {
    for (const label of [key, svc.store.typeDef(wiki, key)!.label]) {
      const s = label.toLowerCase().replaceAll('_', ' ');
      names.set(s, key);
      names.set(
        /[^aeiou]y$/.test(s) ? s.slice(0, -1) + 'ies' : s + (/(?:s|sh|ch|x|z)$/.test(s) ? 'es' : 's'),
        key,
      );
    }
  }
  return names;
}
function subjectOf(svc: WikiService, slug: string, title: string, names: Map<string, string>) {
  const subject = title.slice(title.indexOf(':') + 1).trim();
  const stripped = subject
    .toLowerCase()
    .replace(/^all\s+/, '')
    .replaceAll('_', ' ');
  const batch = /\s+(?:#|part\s+)?\d+(?:\s*(?:[-–—]|to)\s*\d+)?$/;
  const parts = stripped
    .replace(batch, '')
    .split(/,|&|\band\b/)
    .map((s) => s.trim())
    .filter(Boolean);
  const types = parts.map((p) => names.get(p));
  if (types.length && types.every((t) => t !== undefined))
    return { types: new Set(types), batch: batch.test(stripped), id: null };
  try {
    const e = svc.store.entity(svc.resolveMention(slug, subject));
    return { id: e.person_id ?? e.id, types: new Set<string>(), batch: false };
  } catch (err) {
    if (err instanceof WikiError && (err.code === 'INVALID' || err.code === 'NOT_FOUND')) return null;
    throw err;
  }
}
// Be conservative. A numbered batch gives no reliable membership for the
// untouched pages. A negative hand-off cannot establish blanket coverage.
function unfinished(text: string) {
  const s = text
    .toLowerCase()
    .replace(
      /\b(?:none|nothing|no (?:entities|pages|work|items)) (?:left(?: undone)?|remain(?:ing)?|outstanding|undone|skipped)\b|\bno (?:omissions|exceptions|outstanding work)\b/g,
      '',
    );
  return /\b(?:left|leaving|needs? (?:work|attention|review|checking|finishing|enrichment)|awaiting|out of scope|resume|continue|not yet|not all|remain\w*|except\w*|outstanding|defer\w*|omit\w*|missed|skip\w*|pending|incomplete|un\w*(?:done|finished|checked|reviewed|enriched|touched|processed)|partial\w*|still|todo|to do|to finish|to complete|to revisit|to follow|next batch|(?:to be|not) (?:started|done|finished|covered|reviewed|enriched|completed?|checked|processed)|did not|could not|couldn.t)\b/.test(
    s,
  );
}

function inferWiki(svc: WikiService, wiki: number, slug: string) {
  const db = svc.db;
  const names = typeNames(svc, wiki);
  const pages = db
    .prepare<[number], Subject>(
      `SELECT e.id,e.uid,e.type_key type,r.applied_at created,r.workstream_id creator
 FROM entities e LEFT JOIN revisions r ON r.id=e.created_rev WHERE e.wiki_id=? AND e.deleted=0 AND e.person_id IS NULL`,
    )
    .all(wiki);
  const streams = db
    .prepare<[number], Stream>("SELECT * FROM workstreams WHERE wiki_id=? AND title LIKE 'Enrichment:%'")
    .all(wiki);
  const changes = db.prepare<
    [number, number],
    Evidence & { person: number }
  >(`SELECT DISTINCT t.person_id person,r.id,r.uid,r.author,r.applied_at at,r.application_seq seq
   FROM revisions r JOIN revision_entities t ON t.revision_id=r.id
   WHERE r.wiki_id=? AND r.workstream_id=? AND r.application_seq IS NOT NULL AND r.applied_at IS NOT NULL AND t.inferred=0
   ORDER BY seq`);
  const atClose = db.prepare<[number, number], { seq: number }>(
    `SELECT coalesce(max(application_seq),0) seq FROM revisions WHERE wiki_id=? AND applied_at<=?`,
  );
  const edits = db.prepare<[number, number], { kind: string; before: string | null; after: string }>(`
   SELECT c.item_kind kind,c.before,c.after FROM changes c
   LEFT JOIN facts f ON c.item_kind='fact' AND f.id=c.item_id
   LEFT JOIN blocks b ON c.item_kind='block' AND b.id=c.item_id
   LEFT JOIN documents d ON d.id=CASE c.item_kind WHEN 'block' THEN b.document_id WHEN 'document' THEN c.item_id END
   JOIN entities e ON e.id=COALESCE(f.subject_id,d.entity_id,CASE WHEN c.item_kind='entity' THEN c.item_id END)
   WHERE c.revision_id=? AND COALESCE(e.person_id,e.id)=?`);
  const incidentalLinks = db.prepare<
    [number],
    { id: number }
  >(`SELECT DISTINCT json_extract(s.do_stmt,'$.params[1]') id
   FROM revisions r JOIN side_effects s ON s.revision_id=r.id WHERE r.workstream_id=? AND r.application_seq IS NOT NULL
   AND json_extract(s.do_stmt,'$.sql') LIKE 'INSERT INTO links %'`);
  const result: Inference[] = [];
  const enrichmentIds = new Set(streams.map((s) => s.id));
  for (const s of streams) {
    const subject = subjectOf(svc, slug, s.title, names);
    if (!subject) continue;
    const close = workstreamJournal(s).findLast((e) => e.kind === 'close');
    const closed = s.state === 'closed';
    const cover =
      closed && close && subject.types.size > 0 && !subject.batch && !unfinished(close.text) ? close : null;
    const seq = cover ? atClose.get(wiki, cover.at)!.seq : 0;
    const linked = new Set(incidentalLinks.all(s.id).map((r) => r.id));
    const byPage = new Map<number, Evidence[]>();
    for (const r of changes.all(wiki, s.id)) {
      const group = byPage.get(r.person) ?? [];
      group.push(r);
      byPage.set(r.person, group);
    }
    for (const p of pages) {
      if (p.id !== subject.id && !subject.types.has(p.type)) continue;
      const touched = byPage.get(p.id);
      if (!touched) {
        if (
          !cover ||
          linked.has(p.id) ||
          p.created === null ||
          p.created > cover.at ||
          p.creator === s.id ||
          (p.creator !== null && enrichmentIds.has(p.creator) && svc.isStub(p.id))
        )
          continue;
        result.push({
          entity: p.id,
          stream: s.id,
          seq,
          at: cover.at,
          author: cover.author ?? s.opened_by ?? 'Not recorded',
          kind: 'covered',
          revisions: [],
          note: `Inferred: covered by ${s.title}, no changes`,
        });
        continue;
      }
      // Require evidence on this page. Linking existing words on a neighbour
      // leaves their plain text unchanged. Creation alone may just be a stub.
      let substantive = false,
        prose = false;
      for (const r of touched) {
        for (const edit of edits.all(r.id, p.id)) {
          if (edit.kind !== 'block') {
            substantive = true;
            continue;
          }
          const before = edit.before ? (JSON.parse(edit.before) as BlockState) : null;
          const after = JSON.parse(edit.after) as BlockState;
          if (!after.deleted && plainText(after.content).trim()) prose = true;
          if (
            !before ||
            after.deleted !== before.deleted ||
            plainText(after.content) !== plainText(before.content)
          )
            substantive = true;
        }
      }
      if (!substantive || (p.creator === s.id && !prose)) continue;
      const last = touched.at(-1)!;
      result.push({
        entity: p.id,
        stream: s.id,
        seq: last.seq,
        at: last.at,
        author: last.author,
        kind: closed ? 'enriched' : 'progress',
        revisions: touched.map((r) => r.uid),
        note: closed ? `Inferred from ${s.title}` : `Workstream still open. Inferred from ${s.title}`,
      });
    }
  }
  return result;
}

export const ENRICHMENT_INFERRED: Upgrade = {
  name: 'enrichment-workstreams',
  words: 'inferred enrichment from workstreams by type and outcome',
  run(svc) {
    const insert = svc.db
      .prepare(`INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,
     author,recorded_at,workstream_id,outcome,note,revisions,inferred,inference)
     SELECT e.id,?,e.type_key,v.checklist_version,v.fields_version,?,?,?,?,?,?,1,?
     FROM entities e JOIN enrichment_types v ON v.wiki_id=e.wiki_id AND v.type_key=e.type_key WHERE e.id=?`);
    for (const w of svc.db.prepare<[], { id: number; slug: string }>('SELECT id,slug FROM wikis').all()) {
      for (const r of inferWiki(svc, w.id, w.slug).sort((a, b) => a.seq - b.seq || a.at - b.at)) {
        insert.run(
          r.seq,
          r.author,
          r.at,
          r.stream,
          r.kind === 'progress' ? 'partly' : 'enriched',
          r.note,
          JSON.stringify(r.revisions),
          r.kind,
          r.entity,
        );
      }
    }
    const counts: Record<string, number> = { enriched: 0, covered: 0, progress: 0 };
    for (const r of svc.db
      .prepare<[], { type: string; kind: Kind; n: number }>(
        'SELECT type_key type,inference kind,count(*) n FROM enrichments WHERE inferred=1 GROUP BY type_key,inference',
      )
      .all()) {
      counts[r.kind] = counts[r.kind]! + r.n;
      counts[r.type + '.' + r.kind] = r.n;
    }
    counts.never = svc.db
      .prepare<[], { n: number }>(
        'SELECT count(*) n FROM entities e WHERE deleted=0 AND person_id IS NULL AND NOT EXISTS(SELECT 1 FROM enrichments a WHERE a.entity_id=e.id)',
      )
      .get()!.n;
    return counts;
  },
};

export function inferences(svc: WikiService, wiki: string) {
  return svc.db
    .prepare<
      [number],
      {
        entity: string;
        name: string;
        type: string;
        workstream: string;
        title: string;
        kind: Kind;
        at: number;
      }
    >(
      `
 SELECT e.uid entity,e.display_name name,a.type_key type,w.uid workstream,w.title,a.inference kind,a.recorded_at at
 FROM enrichments a JOIN entities e ON e.id=a.entity_id JOIN workstreams w ON w.id=a.workstream_id
 WHERE e.wiki_id=? AND a.inferred=1 ORDER BY w.title,w.id,a.type_key,e.display_name`,
    )
    .all(svc.wiki(wiki).id);
}

export function clearInferences(
  svc: WikiService,
  wiki: string,
  o: { entity?: string | undefined; workstream?: string | undefined },
) {
  if (!!o.entity === !!o.workstream) throw new WikiError('INVALID', 'Choose a page or a workstream.');
  const target = o.entity
    ? 'entity_id IN (SELECT id FROM entities WHERE wiki_id=? AND uid=?)'
    : 'workstream_id IN (SELECT id FROM workstreams WHERE wiki_id=? AND uid=?)';
  const args = [svc.wiki(wiki).id, o.entity || o.workstream!];
  const count = svc.db
    .transaction(() => {
      // A handout based on an inference can no longer establish coverage.
      svc.db
        .prepare(
          `UPDATE enrichment_handed SET state='cancelled' WHERE state='held' AND entity_id IN (SELECT entity_id FROM enrichments WHERE inferred=1 AND ${target})`,
        )
        .run(...args);
      return svc.db.prepare(`DELETE FROM enrichments WHERE inferred=1 AND ${target}`).run(...args).changes;
    })
    .immediate();
  if (count) wikiChanged({ wiki, change: 'enrichment', scope: { entities: o.entity ? [o.entity] : 'many' } });
  return { count };
}
