/** ADR 0160. All readers and handouts use the same computation. Only a
 * completed check advances the baseline. A citation is an exception for
 * that exact change, never a jump over a concurrent edit. */
import { checklistChanges, connectedChange } from './enrichment-changes.js';
import type { Reason } from './enrichment-types.js';
import { wikiChanged } from './events.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';
import { SWEEP_HOLD_MS } from './sweep.js';

import { computePages, priority, summary, type Outcome, type Version, dueIndex } from './enrichment-due.js';

// A handout masks the stored reasons only while it is active.
const activeHold = "h.entity_id=d.entity_id AND h.state='held' AND h.expires>?";

interface Scope {
  type?: string | undefined;
  workstream?: string | undefined;
}
export class Enrichment {
  constructor(
    readonly svc: WikiService,
    readonly wiki: string,
    readonly author = 'owner',
    private readonly principal?: string,
    private readonly log?: { warn(o: object, message: string): void },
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
  status(type: string) {
    this.checkType(type);
    const now = this.svc.store.now();
    const row = this.db
      .prepare<
        [number, number, string],
        { total: number; holds: string; neverState: number; dueState: number; enriched: number } & Record<
          (typeof priority)[number],
          number
        >
      >(
        `
      SELECT count(*) total,
        json_group_array(json_object('entity',d.uid,'name',d.name,'connection',h.author,'until',h.expires)
          ORDER BY h.expires,d.uid) FILTER(WHERE h.entity_id IS NOT NULL) holds,
        count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='never') neverState,
        count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='due') dueState,count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='enriched') enriched,
        ${priority.map((key, i) => `count(*) FILTER(WHERE h.entity_id IS NULL AND mask & ${1 << i}) AS "${key}"`).join(',')}
      FROM enrichment_due d LEFT JOIN enrichment_handed h ON ${activeHold}
      WHERE d.wiki_id=? AND d.type_key=?`,
      )
      .get(now, this.wikiId, type)!;
    const inProgress = JSON.parse(row.holds) as {
      entity: string;
      name: string;
      connection: string;
      until: number;
    }[];
    const states = { never: row.neverState, due: row.dueState, enriched: row.enriched };
    return {
      type,
      total: row.total,
      due: states.never + states.due,
      states: { ...states, inProgress: inProgress.length },
      reasons: Object.fromEntries(priority.map((k) => [k, row[k]])),
      reserved: inProgress.length,
      inProgress,
    };
  }
  overview() {
    return this.db
      .prepare<[number, number], { type: string; due: number; label: string }>(
        `
      SELECT type_key type,count(*) due,coalesce((SELECT definition ->> 'label' FROM types
        WHERE wiki_id=d.wiki_id AND key=d.type_key ORDER BY approved DESC,version DESC LIMIT 1),type_key) label
      FROM enrichment_due d WHERE wiki_id=? AND priority IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM enrichment_handed h WHERE ${activeHold})
      GROUP BY type_key ORDER BY type_key`,
      )
      .all(this.wikiId, this.svc.store.now());
  }
  private stored(entities: string[], type?: string) {
    return this.db
      .prepare<
        [number, number, string, string | null, string | null],
        {
          id: number;
          entity: string;
          name: string;
          type: string;
          last: number | null;
          state: 'due' | 'never' | 'enriched';
          reasons: string;
          connection: string | null;
          until: number | null;
        }
      >(
        `SELECT d.entity_id id,d.uid entity,d.name,d.type_key type,d.last_attempt last,d.state,d.reasons,h.author connection,h.expires until FROM enrichment_due d
      LEFT JOIN enrichment_handed h ON ${activeHold}
      WHERE d.wiki_id=? AND d.entity_id IN (SELECT id FROM entities WHERE uid IN (SELECT value FROM json_each(?)))
      AND (? IS NULL OR d.type_key=?) ORDER BY name COLLATE NOCASE,uid`,
      )
      .all(this.svc.store.now(), this.wikiId, JSON.stringify(entities), type ?? null, type ?? null)
      .map(({ connection, until, ...r }) => ({
        ...r,
        reasons: JSON.parse(r.reasons) as Reason[],
        ...(until !== null ? { state: 'inProgress' as const, connection: connection!, until } : {}),
      }));
  }
  list(type: string, entities: string[]) {
    this.checkType(type);
    const flagged = !!this.db
      .prepare(
        'SELECT 1 FROM enrichment_flags f JOIN entities e ON e.id=f.entity_id WHERE e.wiki_id=? AND f.origin=? AND e.deleted=0 LIMIT 1',
      )
      .get(this.wikiId, type);
    return { flagged, pages: this.stored(entities, type).map(({ id: _id, ...page }) => page) };
  }
  detail(entity: string) {
    const p = this.stored([entity])[0];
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
    const { id: _id, ...page } = p;
    return { ...page, history };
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
    const result = this.db
      .transaction(() => {
        const stream = this.stream(o.workstream);
        if (o.type) this.checkType(o.type);
        const ids = this.db
          .prepare<[number, number, string | number, number], { id: number }>(
            `
          SELECT d.entity_id id FROM enrichment_due d
          LEFT JOIN enrichment_handed h ON ${activeHold}
          WHERE d.wiki_id=? AND d.priority IS NOT NULL AND h.entity_id IS NULL
          AND ${
            o.type
              ? 'd.type_key=?'
              : `d.entity_id IN (SELECT t.person_id FROM revision_entities t JOIN revisions r ON r.id=t.revision_id
             WHERE r.workstream_id=? AND r.application_seq IS NOT NULL)`
          }
          ORDER BY d.priority,d.last_attempt,d.name COLLATE NOCASE,d.uid LIMIT ?`,
          )
          .all(this.svc.store.now(), this.wikiId, o.type || stream!, Math.max(0, Math.min(20, o.limit ?? 5)))
          .map((r) => r.id);
        const refreshed = new Map(computePages(this.svc, this.wikiId, ids).map((p) => [p.id, p]));
        const picked = ids.flatMap((id) => {
          const page = refreshed.get(id);
          return page?.reasons.length && (!o.type || page.type === o.type) ? [page] : [];
        });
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
        const now = this.svc.store.now();
        const expires = now + SWEEP_HOLD_MS;
        const replace = this.db.prepare(`UPDATE enrichment_handed SET state='replaced',replacement=?
          WHERE entity_id=? AND state='held' AND expires<=?`);
        const insert = this.db
          .prepare(`INSERT INTO enrichment_handed(entity_id,token,author,principal_id,expires,workstream_id,application_seq,type_key,checklist_version,fields_version,flag_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(id),0) FROM enrichment_flags WHERE entity_id=?))`);
        return {
          expires,
          entities: picked.map((p) => {
            const handout = this.svc.store.uid('en');
            replace.run(handout, p.id, now);
            insert.run(
              p.id,
              handout,
              this.author,
              this.principal ?? null,
              expires,
              stream,
              seq,
              p.type,
              p.checklist,
              p.fields,
              p.id,
            );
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
                      connectedChange(this.svc, this.wiki, p.id, r.entity, r.revisions, p.seq!),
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
    if (result.entities.length)
      wikiChanged({
        wiki: this.wiki,
        change: 'enrichment',
        scope: { entities: result.entities.map((p) => p.entity) },
      });
    return result;
  }

  // Check ownership before disclosing a previous outcome or replacement.
  // Both callers hold an immediate transaction through the state change.
  private held(handout: string, now: number) {
    const h = this.db
      .prepare<
        [number, string],
        {
          id: number;
          uid: string;
          seq: number;
          stream: number | null;
          flag: number;
          author: string;
          principal_id: string | null;
          expires: number;
          state: string;
          recorded_at: number | null;
          outcome: Outcome | null;
          replacement: string | null;
          deleted: number;
        }
      >(
        `SELECT e.id,e.uid,e.deleted,h.application_seq seq,h.workstream_id stream,h.flag_id flag,
      h.author,h.principal_id,h.expires,h.state,h.recorded_at,h.outcome,h.replacement
      FROM enrichment_handed h JOIN entities e ON e.id=h.entity_id WHERE e.wiki_id=? AND h.token=?`,
      )
      .get(this.wikiId, handout);
    const refuse = (state: string, message: string): never => {
      this.log?.warn({ handout, state, wiki: this.wiki }, 'Enrichment handout refused');
      throw new WikiError('INVALID', message);
    };
    if (!h)
      return refuse('missing', 'No such handout in this project. Check the token and project from next.');
    if (h.principal_id === null ? h.author !== this.author : h.principal_id !== this.principal)
      return refuse(
        'another_connection',
        'This handout belongs to another connection. Use the connection that called next.',
      );
    switch (h.state) {
      case 'recorded':
        return refuse(
          h.state,
          `This handout was already recorded at ${new Date(h.recorded_at!).toISOString()} as ${h.outcome}. Do not record it again.`,
        );
      case 'replaced':
        return refuse(
          h.state,
          `This handout was replaced by ${h.replacement}. Check the later handout before continuing or call next.`,
        );
      case 'released':
        return refuse(h.state, 'This handout was released. Call next for a new handout.');
      case 'cancelled':
        return refuse(
          h.state,
          'This handout was cancelled when inferred records were cleared. Call next again.',
        );
    }
    if (h.expires <= now)
      return refuse(
        'expired',
        `This handout expired at ${new Date(h.expires).toISOString()}. Call next again.`,
      );
    if (h.deleted)
      return refuse('deleted', 'The page for this handout was deleted. Call next for another page.');
    return h;
  }

  release(handout: string, reason: string) {
    if (!reason.trim()) throw new WikiError('INVALID', 'Give a reason for releasing this handout.');
    const result = this.db
      .transaction(() => {
        const h = this.held(handout, this.svc.store.now());
        this.db
          .prepare("UPDATE enrichment_handed SET state='released',release_reason=? WHERE token=?")
          .run(reason.trim(), handout);
        return { released: handout, entity: h.uid };
      })
      .immediate();
    wikiChanged({ wiki: this.wiki, change: 'enrichment', scope: { entities: [result.entity] } });
    return result;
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
        const h = this.held(o.handout, now);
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
      SELECT entity_id,application_seq,type_key,checklist_version,fields_version,author,?,?,?,?,? FROM enrichment_handed WHERE token=?`,
          )
          .run(now, stream, o.outcome, note, JSON.stringify(revisions), o.handout);
        if (o.outcome === 'enriched')
          this.db.prepare('DELETE FROM enrichment_flags WHERE entity_id=? AND id<=?').run(h.id, h.flag);
        this.db
          .prepare("UPDATE enrichment_handed SET state='recorded',recorded_at=?,outcome=? WHERE token=?")
          .run(now, o.outcome, o.handout);
        return h;
      })
      .immediate();
    return dueIndex(this.svc)
      .prioritise(result.id)
      .then(() => {
        const { id: _id, ...page } = this.stored([result.uid])[0]!;
        return { outcome: o.outcome, ...page };
      });
  }
}
