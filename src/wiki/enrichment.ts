/** ADR 0160. All readers and handouts use the same computation. Only a
 * completed check advances the baseline. A citation is an exception for
 * that exact change, never a jump over a concurrent edit. */
import { changesSince, checklistChanges, connectedChange, latestTypeEdit } from './enrichment-changes.js';
import type { Reason } from './enrichment-types.js';
import { wikiChanged } from './events.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';
import { SWEEP_HOLD_MS } from './sweep.js';

type Outcome = 'enriched' | 'partly' | 'skipped';
interface Version {
  type: string;
  checklist: number;
  fields: number;
}
interface Candidate extends Version {
  id: number;
  entity: string;
  name: string;
  seq: number | null;
  last: number | null;
  previousType: string | null;
  oldChecklist: number | null;
  oldFields: number | null;
  attempt: number | null;
  outcome: Outcome | null;
  note: string | null;
  held: number;
  credit: number | null;
}
const priority = ['owner', 'never', 'partly', 'skipped', 'own', 'checklist', 'connected'] as const;
interface Page extends Candidate {
  reasons: Reason[];
  previous: Version | null;
}
function summary(p: Page) {
  const state: 'enriched' | 'never' | 'due' = !p.reasons.length
    ? 'enriched'
    : p.outcome === null
      ? 'never'
      : 'due';
  return { entity: p.entity, name: p.name, type: p.type, state, last: p.last, reasons: p.reasons };
}
interface Scope {
  type?: string | undefined;
  workstream?: string | undefined;
}
export class Enrichment {
  constructor(
    readonly svc: WikiService,
    readonly wiki: string,
    readonly author = 'owner',
  ) {}
  private get db() {
    return this.svc.db;
  }
  private get wikiId() {
    return this.svc.wiki(this.wiki).id;
  }
  private stream(uid: string | undefined) {
    if (!uid) return null;
    const w = this.db
      .prepare<[number, string], { id: number }>('SELECT id FROM workstreams WHERE wiki_id=? AND uid=?')
      .get(this.wikiId, uid);
    if (!w) throw new WikiError('NOT_FOUND', 'Unknown workstream in this wiki.');
    return w.id;
  }
  private checkType(type: string) {
    if (!this.svc.store.typeDef(this.wikiId, type))
      throw new WikiError('NOT_FOUND', `Unknown type “${type}”.`);
  }
  private pages(type?: string, stream?: number | null, entities?: string[]) {
    if (type) this.checkType(type);
    const rows = this.db
      .prepare<
        { now: number; wiki: number; type: string | null; stream: number | null; entities: string | null },
        Candidate
      >(
        `SELECT e.id,e.uid entity,e.display_name name,e.type_key type,v.checklist_version checklist,v.fields_version fields,
    c.id credit,c.application_seq seq,c.type_key previousType,c.checklist_version oldChecklist,c.fields_version oldFields,
    a.id attempt,a.recorded_at last,a.outcome,a.note,h.entity_id IS NOT NULL held
   FROM entities e JOIN enrichment_types v ON v.wiki_id=e.wiki_id AND v.type_key=e.type_key
   LEFT JOIN enrichments c ON c.id=coalesce(
     (SELECT max(id) FROM enrichments WHERE entity_id=e.id AND outcome='enriched'),
     (SELECT min(id) FROM enrichments WHERE entity_id=e.id AND outcome='partly'))
   LEFT JOIN enrichments a ON a.id=(SELECT max(id) FROM enrichments WHERE entity_id=e.id)
   LEFT JOIN enrichment_handed h ON h.entity_id=e.id AND h.expires>@now
   WHERE e.wiki_id=@wiki AND e.deleted=0 AND e.person_id IS NULL AND (@type IS NULL OR e.type_key=@type)
   AND (@stream IS NULL OR e.id IN (SELECT t.person_id FROM revision_entities t JOIN revisions r ON r.id=t.revision_id
             WHERE r.workstream_id=@stream AND r.application_seq IS NOT NULL))
   AND (@entities IS NULL OR e.uid IN (SELECT value FROM json_each(@entities)))
   ORDER BY e.display_name COLLATE NOCASE,e.uid`,
      )
      .all({
        now: this.svc.store.now(),
        wiki: this.wikiId,
        type: type ?? null,
        stream: stream ?? null,
        entities: entities ? JSON.stringify(entities) : null,
      });
    const pages = new Map<number, Page>();
    const typeRevisions = new Map<string, ReturnType<typeof latestTypeEdit>>();
    const retype = this.db.prepare<[number, number], { uid: string }>(`
      SELECT r.uid FROM changes c JOIN revisions r ON r.id=c.revision_id
      WHERE c.item_kind='entity' AND c.item_id=? AND r.application_seq>?
        AND r.housekeeping=0 AND r.author NOT GLOB 'bridge (*)'
        AND c.before ->> 'type' IS NOT c.after ->> 'type'
      ORDER BY r.application_seq DESC LIMIT 1`);
    const bases: { id: number; seq: number }[] = [];
    for (const row of rows) {
      const reasons: Reason[] = [];
      const previous =
        row.seq === null
          ? null
          : { type: row.previousType!, checklist: row.oldChecklist!, fields: row.oldFields! };
      if (!previous) reasons.push({ kind: 'never' });
      else {
        bases.push({ id: row.id, seq: row.seq! });
        if (
          row.type !== previous.type ||
          row.checklist > previous.checklist ||
          row.fields > previous.fields
        ) {
          if (!typeRevisions.has(row.type))
            typeRevisions.set(row.type, latestTypeEdit(this.svc, this.wikiId, row.type));
          const change = typeRevisions.get(row.type);
          const moved = row.type !== previous.type ? retype.get(row.id, row.seq!) : null;
          if (moved) reasons.push({ kind: 'checklist', revision: moved.uid });
          else if (change && change.seq > row.seq!) reasons.push({ kind: 'checklist', revision: change.uid });
          else if (change === undefined && row.type === previous.type)
            reasons.push({ kind: 'checklist', revision: null });
        }
      }
      if (row.outcome && row.outcome !== 'enriched') reasons.push({ kind: row.outcome, note: row.note! });
      pages.set(row.id, { ...row, previous, reasons });
    }
    for (const f of this.db
      .prepare<[number], { id: number; origin: string; note: string | null; at: number }>(
        'SELECT entity_id id,origin,note,flagged_at at FROM enrichment_flags f JOIN entities e ON e.id=f.entity_id WHERE e.wiki_id=? ORDER BY f.id',
      )
      .all(this.wikiId))
      pages.get(f.id)?.reasons.push({ kind: 'owner', origin: f.origin, note: f.note, at: f.at });
    const changes = changesSince(this.svc, bases);
    if (changes.length) {
      const cited = new Set(
        this.db
          .prepare<[string], { key: string }>(
            `SELECT a.entity_id||':'||j.value AS key
       FROM json_each(?) p JOIN enrichments a ON a.entity_id=p.value ->> 'id' AND a.id>=p.value ->> 'credit'
       JOIN json_each(a.revisions) j`,
          )
          .all(JSON.stringify([...pages.values()].map(({ id, credit }) => ({ id, credit }))))
          .map((x) => x.key),
      );
      for (const { page, entity, name, revision, own } of changes) {
        if (cited.has(page + ':' + revision)) continue;
        pages
          .get(page)!
          .reasons.push(own ? { kind: 'own', revision } : { kind: 'connected', entity, name, revision });
      }
    }
    for (const p of pages.values())
      p.reasons.sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind));
    return [...pages.values()];
  }

  status(type: string) {
    const pages = this.pages(type);
    const states = { never: 0, due: 0, enriched: 0 };
    const reasons = Object.fromEntries(priority.map((k) => [k, 0]));
    for (const page of pages) {
      states[summary(page).state]++;
      for (const kind of new Set(page.reasons.map((r) => r.kind))) reasons[kind] = reasons[kind]! + 1;
    }
    return {
      type,
      total: pages.length,
      due: states.never + states.due,
      states,
      reasons,
      reserved: pages.filter((p) => p.held).length,
    };
  }
  overview() {
    const counts = new Map<string, number>();
    for (const p of this.pages()) if (p.reasons.length) counts.set(p.type, (counts.get(p.type) ?? 0) + 1);
    return [...counts]
      .sort()
      .map(([type, due]) => ({ type, due, label: this.svc.store.typeDef(this.wikiId, type)?.label ?? type }));
  }
  list(type: string, entities: string[]) {
    const flagged = !!this.db
      .prepare(
        'SELECT 1 FROM enrichment_flags f JOIN entities e ON e.id=f.entity_id WHERE e.wiki_id=? AND f.origin=? AND e.deleted=0 LIMIT 1',
      )
      .get(this.wikiId, type);
    return { flagged, pages: this.pages(type, null, entities).map(summary) };
  }
  detail(entity: string) {
    const p = this.pages(undefined, null, [entity])[0];
    if (!p) throw new WikiError('NOT_FOUND', 'Unknown page in this wiki.');
    const history = this.db
      .prepare<
        [number],
        Version & {
          author: string;
          at: number;
          outcome: Outcome;
          note: string | null;
          workstream: string | null;
          title: string | null;
          inferred: number;
          revisions: string;
          application_seq: number;
        }
      >(
        `SELECT a.author,a.recorded_at at,a.outcome,a.note,a.application_seq,a.type_key type,a.checklist_version checklist,a.fields_version fields,
     w.uid workstream,w.title,a.inferred,a.revisions FROM enrichments a LEFT JOIN workstreams w ON w.id=a.workstream_id
     WHERE a.entity_id=? ORDER BY a.id DESC`,
      )
      .all(p.id)
      .map((r) => ({ ...r, inferred: !!r.inferred, revisions: JSON.parse(r.revisions) as string[] }));
    return { ...summary(p), history };
  }
  flag(target: { entity?: string | undefined; type?: string | undefined }, on: boolean, note?: string) {
    const { type, entity } = target;
    if (!!type === !!entity) throw new WikiError('INVALID', 'Choose a page or a type.');
    if (type) this.checkType(type);
    const count = this.db
      .transaction(() => {
        const ids = this.db
          .prepare<[number, string], { id: number }>(
            `SELECT id FROM entities WHERE wiki_id=? AND deleted=0 AND person_id IS NULL AND ${type ? 'type_key' : 'uid'}=?`,
          )
          .all(this.wikiId, type || entity!);
        if (entity && !ids.length) throw new WikiError('NOT_FOUND', 'Unknown page in this wiki.');
        if (!on) {
          const deleted = this.db
            .prepare(
              `DELETE FROM enrichment_flags WHERE entity_id IN (SELECT id FROM entities WHERE wiki_id=?) AND ${type ? 'origin=?' : 'entity_id=?'}`,
            )
            .run(this.wikiId, type || ids[0]!.id);
          return deleted.changes;
        }
        const clear = this.db.prepare('DELETE FROM enrichment_flags WHERE entity_id=? AND origin=?');
        const add = this.db.prepare(
          'INSERT INTO enrichment_flags(entity_id,origin,note,flagged_at) VALUES (?,?,?,?)',
        );
        const at = this.svc.store.now();
        for (const { id } of ids) {
          clear.run(id, type ?? '');
          add.run(id, type ?? '', note?.trim() || null, at);
        }
        return ids.length;
      })
      .immediate();
    wikiChanged({
      wiki: this.wiki,
      change: 'enrichment',
      scope: type ? { types: [type] } : { entities: [entity!] },
    });
    return { count };
  }

  next(o: Scope & { limit?: number | undefined }) {
    if (!o.type && !o.workstream) throw new WikiError('INVALID', 'Give a type or workstream.');
    return this.db
      .transaction(() => {
        const stream = this.stream(o.workstream);
        const picked = this.pages(o.type, o.type ? null : stream)
          .filter((p) => p.reasons.length && !p.held)
          .sort(
            (a, b) =>
              priority.indexOf(a.reasons[0]!.kind) - priority.indexOf(b.reasons[0]!.kind) ||
              (a.last ?? 0) - (b.last ?? 0),
          )
          .slice(0, o.limit ?? 5);
        // One wiki watermark covers every neighbour, including ones added later.
        const seq = this.db
          .prepare<[number], { n: number }>(
            'SELECT COALESCE(MAX(application_seq),0) n FROM revisions WHERE wiki_id=?',
          )
          .get(this.wikiId)!.n;
        const resume = this.db.prepare<
          [number],
          { workstream: string | null; title: string | null; revisions: string }
        >(`
       SELECT w.uid workstream,w.title,a.revisions FROM enrichments a LEFT JOIN workstreams w ON w.id=a.workstream_id WHERE a.id=?`);
        const expires = this.svc.store.now() + SWEEP_HOLD_MS;
        const insert = this.db
          .prepare(`INSERT OR REPLACE INTO enrichment_handed(entity_id,token,author,expires,workstream_id,application_seq,type_key,checklist_version,fields_version,flag_id)
       VALUES (?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(id),0) FROM enrichment_flags WHERE entity_id=?))`);
        return {
          expires,
          entities: picked.map((p) => {
            const handout = this.svc.store.uid('en');
            insert.run(p.id, handout, this.author, expires, stream, seq, p.type, p.checklist, p.fields, p.id);
            const prior = p.attempt && p.outcome !== 'enriched' ? resume.get(p.attempt) : null;
            const connected = p.reasons.filter((r) => r.kind === 'connected');
            return {
              ...summary(p),
              handout,
              application_seq: seq,
              checklistVersion: p.checklist,
              fieldsVersion: p.fields,
              ...(prior
                ? {
                    resume: {
                      ...prior,
                      revisions: JSON.parse(prior.revisions) as string[],
                      note: p.note,
                      outcome: p.outcome,
                    },
                  }
                : {}),
              checkOnly: connected.length === p.reasons.length,
              ...(connected.length
                ? {
                    changes: connected.map((r) =>
                      connectedChange(this.svc, this.wiki, p.id, r.entity, r.revision),
                    ),
                  }
                : {}),
              ...(p.previous && p.reasons.some((r) => r.kind === 'checklist')
                ? { checklistChanges: checklistChanges(this.svc, this.wikiId, p.type, p.previous) }
                : {}),
            };
          }),
        };
      })
      .immediate();
  }

  record(o: {
    handout: string;
    outcome: Outcome;
    note?: string | undefined;
    revisions?: string[] | undefined;
    workstream?: string | undefined;
  }) {
    const note = o.note?.trim() || null;
    if (o.outcome !== 'enriched' && !note)
      throw new WikiError('INVALID', 'Say what is left or why you skipped this page.');
    const result = this.db
      .transaction(() => {
        const now = this.svc.store.now();
        const h = this.db
          .prepare<
            [number, string, string, number],
            { id: number; uid: string; seq: number; stream: number | null; flag: number }
          >(
            `SELECT e.id,e.uid,h.application_seq seq,h.workstream_id stream,h.flag_id flag FROM enrichment_handed h JOIN entities e ON e.id=h.entity_id
       WHERE e.wiki_id=? AND e.deleted=0 AND h.token=? AND h.author=? AND h.expires>?`,
          )
          .get(this.wikiId, o.handout, this.author, now);
        if (!h)
          throw new WikiError('INVALID', 'Missing, expired or already recorded handout for this connection.');
        let stream = this.stream(o.workstream) ?? h.stream;
        if (h.stream !== null && stream !== h.stream)
          throw new WikiError('INVALID', 'Keep the workstream handed out.');
        const revisions = [...new Set(o.revisions ?? [])];
        const streams = new Set<number>();
        for (const uid of revisions) {
          const r = this.svc.revisionOf(this.wiki, uid);
          if (r.workstream_id !== null) streams.add(r.workstream_id);
          if (
            r.author !== this.author ||
            r.application_seq === null ||
            r.application_seq <= h.seq ||
            !this.db
              .prepare('SELECT 1 FROM revision_entities WHERE person_id=? AND revision_id=?')
              .get(h.id, r.id)
          )
            throw new WikiError(
              'INVALID',
              `Cite your own applied edits to this page or its lives after handout (${uid}).`,
            );
        }
        if (stream === null && streams.size === 1) stream = [...streams][0]!;
        this.db
          .prepare(
            `INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,workstream_id,outcome,note,revisions)
      SELECT entity_id,application_seq,type_key,checklist_version,fields_version,author,?,?,?,?,? FROM enrichment_handed WHERE entity_id=?`,
          )
          .run(now, stream, o.outcome, note, JSON.stringify(revisions), h.id);
        if (o.outcome === 'enriched')
          this.db.prepare('DELETE FROM enrichment_flags WHERE entity_id=? AND id<=?').run(h.id, h.flag);
        this.db.prepare('DELETE FROM enrichment_handed WHERE entity_id=?').run(h.id);
        return summary(this.pages(undefined, null, [h.uid])[0]!);
      })
      .immediate();
    wikiChanged({ wiki: this.wiki, change: 'enrichment', scope: { entities: [result.entity] } });
    return { outcome: o.outcome, ...result };
  }
}
