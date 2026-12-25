/** ADR 0160. All readers and handouts use the same computation. Only a
 * completed enrichment advances its baseline. A citation is an exception for
 * that exact change, never a jump over a concurrent edit. */
import { createHash } from 'node:crypto';
import { checklistChanges, connectedChange } from './enrichment-changes.js';
import type { Reason, Check, EnrichmentCounts } from './enrichment-types.js';
import { wikiChanged } from './events.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';
import { SWEEP_HOLD_MS, Sweeps } from './sweep.js';

import { computePages, priority, summary, type Outcome, type Version, dueIndex } from './enrichment-due.js';

// A handout masks the stored reasons only while it is active.
const activeHold = "h.entity_id=d.entity_id AND h.state='held' AND h.expires>?";

const reservationId = (token: string) => createHash('sha256').update(token).digest('hex');

interface Scope {
  type?: string | undefined;
  workstream?: string | undefined;
}
/**
 * FB-145: what is new in the page's type since it was last enriched. Always given for a type change that made it due;
 * for a page due for another reason, given when the type changed since and something is new (a field added without
 * asking for every page again included).
 */
function whatsNew(
  svc: WikiService,
  wikiId: number,
  p: { type: string; checklist: number; fields: number; previous: Version | null; reasons: Reason[] },
) {
  const was = p.previous;
  if (!was) return {};
  if (p.reasons.some((r) => r.kind === 'checklist'))
    return { checklistChanges: checklistChanges(svc, wikiId, p.type, was) };
  if (p.type === was.type && p.checklist <= was.checklist && p.fields <= was.fields) return {};
  const changes = checklistChanges(svc, wikiId, p.type, was);
  return Object.values(changes).some((x) => x.length) ? { checklistChanges: changes } : {};
}

// ADR 0157's shared subject index does not cover the map or point journals.
// Consult those journals only when validating a citation (ADR 0160).
export function citationTouchesPage(svc: WikiService, page: number, revision: number, applied: number) {
  const db = svc.db;
  if (db.prepare('SELECT 1 FROM revision_entities WHERE person_id=? AND revision_id=?').get(page, revision))
    return true;
  const uid = svc.store.uidOf('entity', page);
  // TOOL-5: a fact whose value is the page or one of its lives, before or after (an event made for it, its
  // participant above all). Only for citing: this never makes a page due or raises a check.
  if (
    db
      .prepare(
        `SELECT 1 FROM changes c, json_each(json_array(c.before ->> '$.value.entity', c.after ->> '$.value.entity')) v
       WHERE c.revision_id=@revision AND c.item_kind='fact'
         AND v.value IN (SELECT uid FROM entities WHERE id=@page OR person_id=@page) LIMIT 1`,
      )
      .get({ revision, page })
  )
    return true;
  if (
    db
      .prepare(
        `SELECT 1 FROM map_changes WHERE revision_id=? AND
     ((kind='map' AND item_id=?) OR (kind='feature' AND ? IN (before ->> '$.map',after ->> '$.map'))) LIMIT 1`,
      )
      .get(revision, page, uid)
  )
    return true;

  // Guards capture both sides, including a transfer and its inverse. A point
  // belongs to one entity regardless of how many scope items the guard lists.
  // For legacy creations, record_point itself names the original entity.
  const owners = db
    .prepare<[number, number], { owner: number }>(
      `SELECT owner.value AS owner FROM side_effects s,
       json_each(json_array(s.do_stmt ->> '$.guard.before[0].entity_id',
                            s.do_stmt ->> '$.guard.after[0].entity_id')) owner
     WHERE s.revision_id=? AND owner.type='integer'
       AND s.do_stmt ->> '$.guard.query.sql' LIKE '%FROM points p LEFT JOIN point_items %'
     UNION
     SELECT e.id FROM revisions r, json_each(r.ops) op
     JOIN entities e ON e.uid=op.value ->> '$.entity' AND e.wiki_id=r.wiki_id
     WHERE r.id=? AND r.reverts IS NULL AND op.value ->> '$.op'='record_point'`,
    )
    .all(revision, revision);
  // A life may since have moved. Read its last recorded entity image at
  // application, or its first later before-image when early history is absent.
  return owners.some(
    ({ owner }) =>
      owner === page ||
      !!db
        .prepare(
          `SELECT 1 WHERE COALESCE(
        (SELECT c.after FROM changes c JOIN revisions r ON r.id=c.revision_id
         WHERE c.item_kind='entity' AND c.item_id=@owner AND r.application_seq<=@applied
         ORDER BY r.application_seq DESC,c.id DESC LIMIT 1),
        (SELECT c.before FROM changes c JOIN revisions r ON r.id=c.revision_id
         WHERE c.item_kind='entity' AND c.item_id=@owner AND r.application_seq>@applied
         ORDER BY r.application_seq,c.id LIMIT 1)
      ) ->> '$.person' = @uid`,
        )
        .get({ owner, applied, uid }),
  );
}

/** TOOL-5: marks revisions as enrichment; returns how many were not marked before. Each is queued as a plain id (its whole circle). */
export function markEnrichment(svc: WikiService, ids: readonly number[]) {
  const fix = svc.db.prepare('INSERT OR IGNORE INTO enrichment_fixes VALUES(?)');
  const pending = svc.db.prepare('INSERT OR IGNORE INTO enrichment_pending VALUES(?)');
  let marked = 0;
  for (const id of ids) {
    marked += fix.run(id).changes;
    pending.run(id);
  }
  return marked;
}

export class Enrichment {
  constructor(
    readonly svc: WikiService,
    readonly wiki: string,
    readonly author = 'owner',
    private readonly principal?: string,
    private readonly log?: { warn(o: object, message: string): void },
    private readonly cap = 100,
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
        {
          checks: number;
          total: number;
          holds: string;
          neverState: number;
          dueState: number;
          waitingState: number;
          enriched: number;
        } & Record<(typeof priority)[number], number>
      >(
        `
      SELECT count(*) total,coalesce(sum(check_count),0) checks,
        json_group_array(json_object('entity',d.uid,'name',d.name,'connection',h.author,'until',h.expires)
          ORDER BY h.expires,d.uid) FILTER(WHERE h.entity_id IS NOT NULL) holds,
        count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='never') neverState,
        count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='due') dueState,count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='waiting') waitingState,count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='enriched') enriched,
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
    const states = {
      never: row.neverState,
      due: row.dueState,
      waiting: row.waitingState,
      enriched: row.enriched,
    };
    return {
      type,
      total: row.total,
      checks: row.checks,
      // TOOL-5: a waiting page is still due, counted apart.
      due: states.never + states.due + states.waiting,
      states: { ...states, inProgress: inProgress.length },
      reasons: Object.fromEntries(priority.map((k) => [k, row[k]])),
      reserved: inProgress.length,
      inProgress,
    };
  }
  overview(): EnrichmentCounts[] {
    // UI-1: the reasons come from the stored mask in the same query, counted as status() counts them.
    return this.db
      .prepare<
        [number, number],
        Omit<EnrichmentCounts, 'reasons'> & Record<`r_${(typeof priority)[number]}`, number>
      >(
        `SELECT d.type_key type,count(*) FILTER(WHERE h.entity_id IS NULL AND d.priority IS NOT NULL) due,
        count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='never') never,
        count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='waiting') waiting,
        count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='enriched') enriched,
        count(h.entity_id) inProgress,sum(check_count) checks,count(*) total,
        ${priority.map((key, i) => `count(*) FILTER(WHERE h.entity_id IS NULL AND d.mask & ${1 << i}) AS "r_${key}"`).join(',')},
        coalesce((SELECT definition ->> 'label' FROM types
        WHERE wiki_id=d.wiki_id AND key=d.type_key ORDER BY approved DESC,version DESC LIMIT 1),d.type_key) label
      FROM enrichment_due d LEFT JOIN enrichment_handed h ON ${activeHold}
      WHERE d.wiki_id=? GROUP BY d.type_key ORDER BY d.type_key`,
      )
      .all(this.svc.store.now(), this.wikiId)
      .map(({ r_owner, r_never, r_own, r_checklist, ...t }) => ({
        ...t,
        reasons: { owner: r_owner, never: r_never, own: r_own, checklist: r_checklist },
      }));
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
          state: 'due' | 'never' | 'enriched' | 'waiting';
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
    return {
      flagged,
      counts: this.overview().find((t) => t.type === type),
      pages: this.stored(entities, type).map(({ id: _id, ...page }) => page),
    };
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
    const checks = this.db
      .prepare<[number], { checks: string }>('SELECT checks FROM enrichment_due WHERE entity_id=?')
      .get(p.id)!;
    return { ...page, history, checks: JSON.parse(checks.checks) as Check[] };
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

  // Principal filtering is part of each query. Only the dashboard asks for all connections.
  private reservations(scope: { principal: string } | { owner: true; entity?: string }) {
    const where =
      'e.wiki_id=@wiki AND h.expires>@now' +
      ('principal' in scope ? ' AND h.principal_id=@principal' : scope.entity ? ' AND e.uid=@entity' : '');
    return this.db
      .prepare<
        { wiki: number; now: number; principal?: string; entity?: string },
        {
          kind: 'page' | 'check';
          handout: string;
          entity: string;
          name: string;
          type: string;
          connection: string;
          expires: number;
          deleted: number;
          neighbour: string | null;
          changed: string | null;
        }
      >(
        `SELECT 'page' kind,h.token handout,e.uid entity,e.display_name name,h.type_key type,h.author connection,
        h.expires,e.deleted,NULL neighbour,NULL changed FROM enrichment_handed h JOIN entities e ON e.id=h.entity_id
        WHERE h.state='held' AND ${where}
        UNION ALL
        SELECT 'check',h.token,e.uid,e.display_name,e.type_key,h.author,h.expires,e.deleted,n.uid,n.display_name
        FROM enrichment_check_holds h JOIN entities e ON e.id=h.entity_id
        JOIN entities n ON n.id=h.neighbour AND n.wiki_id=e.wiki_id
        WHERE h.resolved_at IS NULL AND ${where}
        ORDER BY expires,entity,neighbour`,
      )
      .all({ wiki: this.wikiId, now: this.svc.store.now(), ...scope });
  }

  /**
   * TOOL-9 (brief #342): what this connection holds here, after its chat was shortened. In brief: each page and check
   * handout with when it was given and (a page's) workstream, optionally of one workstream only, and its open sweep
   * runs. `recoverOne` gives one page or check in full, as next or checks gave it.
   */
  recover(o: { workstream?: string | undefined } = {}) {
    const brief = this.heldHere();
    if (o.workstream) this.stream(o.workstream);
    const shown = o.workstream ? brief.filter((r) => r.workstream === o.workstream) : brief;
    return {
      handouts: shown,
      runs: new Sweeps(this.svc, this.wiki, this.author, this.principal).openRuns().runs,
      more: 'recover with handout gives one in full; wiki_revision show without revision lists your open drafts',
    };
  }

  /** TOOL-9: one handout this connection holds, in full, as next or checks gave it. */
  recoverOne(handout: string) {
    const h = this.heldHere().find((r) => r.handout === handout);
    if (!h)
      throw new WikiError(
        'NOT_FOUND',
        'This connection holds no such handout here: recover without handout lists those it holds.',
      );
    return h.kind === 'page' ? { page: this.pageAgain(h) } : { check: this.checkAgain(h) };
  }

  private heldHere() {
    if (!this.principal) throw new WikiError('INVALID', 'Recover handouts on the original connection.');
    const rows = this.reservations({ principal: this.principal });
    const streams = this.db.prepare<[string], { workstream: string | null }>(
      'SELECT w.uid workstream FROM enrichment_handed h LEFT JOIN workstreams w ON w.id=h.workstream_id WHERE h.token=?',
    );
    return rows.map((r) => {
      const workstream = r.kind === 'page' ? (streams.get(r.handout)?.workstream ?? null) : null;
      return {
        ...r,
        given: new Date(r.expires - SWEEP_HOLD_MS).toISOString(),
        ...(workstream ? { workstream } : {}),
      };
    });
  }

  /** TOOL-9: a held page as next gave it (its reasons, the earlier attempt to resume, its workstream). */
  private pageAgain(h: {
    handout: string;
    entity: string;
    given: string;
    expires: number;
    workstream?: string;
  }) {
    const held = this.db
      .prepare<
        [string],
        { id: number; application_seq: number; checklist_version: number; fields_version: number }
      >(
        'SELECT entity_id id,application_seq,checklist_version,fields_version FROM enrichment_handed WHERE token=?',
      )
      .get(h.handout)!;
    const p = computePages(this.svc, this.wikiId, [held.id], { ownOnly: true })[0];
    const resume = p?.attempt && p.outcome !== 'enriched' ? this.resumeOf(p.attempt) : null;
    return {
      ...(p ? summary(p) : { entity: h.entity }),
      handout: h.handout,
      given: h.given,
      expires: h.expires,
      ...(h.workstream ? { workstream: h.workstream } : {}),
      application_seq: held.application_seq,
      checklistVersion: held.checklist_version,
      fieldsVersion: held.fields_version,
      ...(resume && p ? { resume: { ...resume, note: p.note, outcome: p.outcome } } : {}),
      ...(p ? whatsNew(this.svc, this.wikiId, p) : {}),
    };
  }

  /** TOOL-9: a held check as checks gave it (the change to compare). */
  private checkAgain(h: {
    handout: string;
    entity: string;
    name: string;
    type: string;
    given: string;
    expires: number;
  }) {
    const held = this.db
      .prepare<[string], { id: number; neighbour: number }>(
        'SELECT entity_id id,neighbour FROM enrichment_check_holds WHERE token=?',
      )
      .get(h.handout)!;
    const page = computePages(this.svc, this.wikiId, [held.id], {
      pairs: new Map([[held.id, [held.neighbour]]]),
    })[0];
    const c = page?.checks.find((x) => x.neighbour === held.neighbour);
    return {
      handout: h.handout,
      entity: h.entity,
      name: h.name,
      type: h.type,
      given: h.given,
      expires: h.expires,
      ...(c
        ? {
            neighbour: c.entity,
            change: connectedChange(this.svc, this.wiki, held.id, c.entity, c.revisions, c.baseline),
          }
        : { nothing: 'The check no longer stands (its neighbour changed back or was merged): release it.' }),
    };
  }

  private resumeOf(attempt: number) {
    const r = this.db
      .prepare<[number], { workstream: string | null; title: string | null; revisions: string }>(
        'SELECT w.uid workstream,w.title,a.revisions FROM enrichments a LEFT JOIN workstreams w ON w.id=a.workstream_id WHERE a.id=?',
      )
      .get(attempt);
    return r ? { ...r, revisions: JSON.parse(r.revisions) as string[] } : null;
  }

  /**
   * TOOL-9 (brief #342): one page's enrichment state, and why: enriched, due (its reasons), waiting after a skipped or
   * partly done attempt, or in progress (held by a connection until when), with its last attempt.
   */
  pageStatus(entity: string) {
    const uid = this.svc.store.follow(this.svc.store.entity(this.svc.resolveMention(this.wiki, entity))).uid;
    const p = this.stored([uid])[0];
    if (!p)
      throw new WikiError(
        'NOT_FOUND',
        `${entity} is not a page enrichment works on (a life or an image is not).`,
      );
    const last = this.db
      .prepare<[number], { outcome: Outcome; note: string | null; at: number }>(
        'SELECT outcome,note,recorded_at at FROM enrichments WHERE entity_id=? ORDER BY id DESC LIMIT 1',
      )
      .get(p.id);
    const why =
      p.state === 'inProgress'
        ? `Handed to ${p.connection} until ${new Date(p.until!).toISOString()}.`
        : p.state === 'enriched'
          ? 'Enriched, and nothing since makes it due.'
          : p.state === 'waiting'
            ? 'Due, but waiting after a skipped or partly done attempt with nothing changed since: next with retry: true takes it.'
            : p.state === 'never'
              ? 'Due: never enriched.'
              : 'Due: see reasons.';
    const { id: _id, ...page } = p;
    return {
      ...page,
      why,
      ...(last
        ? {
            lastAttempt: {
              outcome: last.outcome,
              at: new Date(last.at).toISOString(),
              ...(last.note ? { note: last.note } : {}),
            },
          }
        : {}),
    };
  }

  // A dashboard row must not disclose a token or match a reissue (SQLite can reuse a rowid).
  ownerHolds() {
    return this.reservations({ owner: true }).map(({ handout, ...row }) => ({
      ...row,
      reservation: reservationId(handout),
    }));
  }

  releaseByOwner(entity: string, reservation: string) {
    this.db
      .transaction(() => {
        const current = this.reservations({ owner: true, entity }).find(
          (h) => reservationId(h.handout) === reservation,
        );
        if (!current)
          throw new WikiError('INVALID', 'This reservation is no longer active. Refresh the list.');
        this.returnHold(current.kind, current.handout, 'Released by owner');
      })
      .immediate();
    wikiChanged({ wiki: this.wiki, change: 'enrichment', scope: { entities: [entity] } });
    return { released: true, entity };
  }

  // FB-119: every current page and check handout of one connection (the author label), optionally of one type.
  releaseConnection(connection: string, type?: string) {
    const entities = this.db
      .transaction(() => {
        const holds = this.reservations({ owner: true }).filter(
          (h) => h.connection === connection && (type === undefined || h.type === type),
        );
        const reason = `Owner released all of ${connection}'s handouts`;
        for (const h of holds) this.returnHold(h.kind, h.handout, reason);
        return holds.map((h) => h.entity);
      })
      .immediate();
    if (entities.length)
      wikiChanged({ wiki: this.wiki, change: 'enrichment', scope: { entities: [...new Set(entities)] } });
    return { released: entities.length, connection, ...(type === undefined ? {} : { type }) };
  }

  // Called only inside the immediate transaction that established ownership and liveness.
  private returnHold(kind: 'page' | 'check', handout: string, reason: string) {
    if (kind === 'page') {
      this.db
        .prepare("UPDATE enrichment_handed SET state='released',release_reason=? WHERE token=?")
        .run(reason.trim(), handout);
    } else {
      // As at expiry, discard only the reservation. A resolved row would advance the check baseline.
      this.db
        .prepare('DELETE FROM enrichment_check_holds WHERE token=? AND resolved_at IS NULL')
        .run(handout);
    }
  }

  // Both admission paths call this under BEGIN IMMEDIATE, across all projects in this store.
  private batchSize(now: number, limit?: number) {
    const holder = this.principal ? 'principal_id=@holder' : 'principal_id IS NULL AND author=@holder';
    const { total } = this.db
      .prepare<{ now: number; holder: string }, { total: number }>(
        `SELECT (SELECT count(*) FROM enrichment_handed WHERE state='held' AND expires>@now AND ${holder})
          + (SELECT count(*) FROM enrichment_check_holds WHERE resolved_at IS NULL AND expires>@now AND ${holder}) total`,
      )
      .get({ now, holder: this.principal ?? this.author })!;
    const remaining = this.cap - total;
    if (remaining <= 0)
      throw new WikiError(
        'INVALID',
        `This connection has ${total} open handouts (limit ${this.cap}). Record or release pages, or resolve or release checks first. Use recover in the original project to list them.`,
      );
    return Math.max(0, Math.min(remaining, 20, limit ?? 5));
  }

  /** TOOL-5: when next has nothing to give, why: finished, pages waiting (use retry), or pages held, and until when. */
  private nothingToGive(o: Scope & { retry?: boolean | undefined }, stream: number | null, now: number) {
    const row = this.db
      .prepare<
        { now: number; wiki: number; scope: string | number; principal: string | null; author: string },
        { waiting: number; others: number; mine: number; until: number | null }
      >(
        `SELECT count(*) FILTER(WHERE h.entity_id IS NULL AND d.state='waiting') waiting,
          count(h.entity_id) FILTER(WHERE NOT ${this.mine}) others,
          count(h.entity_id) FILTER(WHERE ${this.mine}) mine,
          min(h.expires) FILTER(WHERE NOT ${this.mine}) until
        FROM enrichment_due d LEFT JOIN enrichment_handed h ON h.entity_id=d.entity_id AND h.state='held' AND h.expires>@now
        WHERE d.wiki_id=@wiki AND d.priority IS NOT NULL AND ${
          o.type
            ? 'd.type_key=@scope'
            : `d.entity_id IN (SELECT t.person_id FROM revision_entities t JOIN revisions r ON r.id=t.revision_id
             WHERE r.workstream_id=@scope AND r.application_seq IS NOT NULL)`
        }`,
      )
      .get({
        now,
        wiki: this.wikiId,
        scope: o.type || stream!,
        principal: this.principal ?? null,
        author: this.author,
      })!;
    const pages = (n: number) => (n === 1 ? '1 page' : `${n} pages`);
    const why = [
      row.waiting && !o.retry
        ? `${pages(row.waiting)} waiting after a skipped or partly done attempt, with nothing changed since: call next with retry: true for them.`
        : '',
      row.others
        ? `${pages(row.others)} held by other connections, the first until ${new Date(row.until!).toISOString()}.`
        : '',
      row.mine ? `${pages(row.mine)} already handed to you: record or release them.` : '',
    ].filter(Boolean);
    return {
      nothing: why.length
        ? why.join(' ')
        : o.retry
          ? 'No page is waiting.'
          : 'Finished: no page is due here.',
      waiting: row.waiting,
      heldElsewhere: row.others,
    };
  }
  private get mine() {
    return this.principal ? 'h.principal_id IS @principal' : 'h.principal_id IS NULL AND h.author=@author';
  }

  /**
   * Marks cited revisions as enrichment (`enrichment_fixes`) and queues each one's whole circle again, so the checks it
   * raised as an ordinary edit go. Called inside the transaction that validated them.
   */
  private markCited(revisions: readonly string[]) {
    markEnrichment(
      this.svc,
      revisions.map((uid) => this.svc.revisionOf(this.wiki, uid).id),
    );
  }
  private markRun(id: number | null) {
    if (id !== null) this.db.prepare('INSERT OR IGNORE INTO enrichment_runs VALUES(?)').run(id);
  }
  next(o: Scope & { limit?: number | undefined; retry?: boolean | undefined }) {
    if (!o.type && !o.workstream) throw new WikiError('INVALID', 'Give a type or workstream.');
    const result = this.db
      .transaction(() => {
        const stream = this.stream(o.workstream);
        this.markRun(stream);
        if (o.type) this.checkType(o.type);
        const now = this.svc.store.now();
        const ids = this.db
          .prepare<[number, number, string | number, number], { id: number }>(
            `
          SELECT d.entity_id id FROM enrichment_due d
          LEFT JOIN enrichment_handed h ON ${activeHold}
          WHERE d.wiki_id=? AND d.priority IS NOT NULL AND h.entity_id IS NULL
          AND d.state${o.retry ? "='waiting'" : "<>'waiting'"}
          AND ${
            o.type
              ? 'd.type_key=?'
              : `d.entity_id IN (SELECT t.person_id FROM revision_entities t JOIN revisions r ON r.id=t.revision_id
             WHERE r.workstream_id=? AND r.application_seq IS NOT NULL)`
          }
          ORDER BY ${o.retry ? '' : 'd.priority,'}d.last_attempt,d.name COLLATE NOCASE,d.uid LIMIT ?`,
          )
          .all(now, this.wikiId, o.type || stream!, this.batchSize(now, o.limit))
          .map((r) => r.id);
        const refreshed = new Map(
          computePages(this.svc, this.wikiId, ids, { ownOnly: true }).map((p) => [p.id, p]),
        );
        const picked = ids.flatMap((id) => {
          const page = refreshed.get(id);
          return page?.reasons.length && (!o.type || page.type === o.type) && (o.retry || !page.waiting)
            ? [page]
            : [];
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
        const expires = now + SWEEP_HOLD_MS;
        const replace = this.db.prepare(`UPDATE enrichment_handed SET state='replaced',replacement=?
          WHERE entity_id=? AND state='held' AND expires<=?`);
        const insert = this.db
          .prepare(`INSERT INTO enrichment_handed(entity_id,token,author,principal_id,expires,workstream_id,application_seq,type_key,checklist_version,fields_version,flag_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(id),0) FROM enrichment_flags WHERE entity_id=?))`);
        const entities = picked.map((p) => {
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
            ...whatsNew(this.svc, this.wikiId, p),
          };
        });
        return { expires, entities, ...(entities.length ? {} : this.nothingToGive(o, stream, now)) };
      })
      .immediate();
    if (result.entities.length || o.workstream)
      wikiChanged({
        wiki: this.wiki,
        change: 'enrichment',
        scope: { entities: result.entities.map((p) => p.entity) },
      });
    return result;
  }

  // Check ownership before disclosing a previous outcome or replacement.
  // Both callers hold an immediate transaction through the state change.
  private held(handout: string, now: number, action: 'record' | 'release') {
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
      h.author,h.principal_id,h.expires,h.state,h.recorded_at,h.outcome,
      (SELECT r.token FROM enrichment_handed r WHERE r.token=h.replacement AND r.principal_id=h.principal_id) replacement
      FROM enrichment_handed h JOIN entities e ON e.id=h.entity_id WHERE e.wiki_id=? AND h.token=?`,
      )
      .get(this.wikiId, handout);
    const refuse = (state: string, message: string): never => {
      this.log?.warn({ state, wiki: this.wiki }, 'Enrichment handout refused');
      throw new WikiError('INVALID', message);
    };
    if (!h)
      return refuse('missing', 'No such handout in this project. Check the token and project from next.');
    if (action === 'record' && !h.principal_id)
      return refuse(
        'legacy',
        'This handout has no connection id. Ask the owner to release it on Enrichment.',
      );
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
          h.replacement
            ? `This handout was replaced by ${h.replacement}. Check the later handout before continuing or call next.`
            : 'This handout was replaced. Call next again.',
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
    if (action === 'release' && !h.principal_id)
      return refuse(
        'legacy',
        'This handout has no connection id. Ask the owner to release it on Enrichment.',
      );
    if (h.deleted && action === 'record')
      return refuse(
        'deleted',
        'The page for this handout was deleted. Use release with the handout and a reason.',
      );
    return h;
  }

  release(handout: string, reason: string) {
    if (!reason.trim()) throw new WikiError('INVALID', 'Give a reason for releasing this handout.');
    const result = this.db
      .transaction(() => {
        const now = this.svc.store.now();
        const check = this.db
          .prepare<
            [number, string],
            {
              entity: string;
              neighbour: string;
              principal_id: string | null;
              expires: number;
              resolved_at: number | null;
            }
          >(
            `SELECT e.uid entity,n.uid neighbour,h.principal_id,h.expires,h.resolved_at
        FROM enrichment_check_holds h JOIN entities e ON e.id=h.entity_id
        JOIN entities n ON n.id=h.neighbour AND n.wiki_id=e.wiki_id WHERE e.wiki_id=? AND h.token=?`,
          )
          .get(this.wikiId, handout);
        if (check) {
          if (!this.principal || this.principal !== check.principal_id)
            throw new WikiError('INVALID', 'No check for this connection and project.');
          if (check.resolved_at !== null) throw new WikiError('INVALID', 'This check was already resolved.');
          if (check.expires <= now) throw new WikiError('INVALID', 'This check expired. Call checks again.');
          this.returnHold('check', handout, reason);
          return { released: handout, entity: check.entity, neighbour: check.neighbour, credited: false };
        }
        const h = this.held(handout, now, 'release');
        this.returnHold('page', handout, reason);
        return {
          released: handout,
          entity: h.uid,
          ...(h.deleted ? { sourceDeleted: true, credited: false } : {}),
        };
      })
      .immediate();
    wikiChanged({ wiki: this.wiki, change: 'enrichment', scope: { entities: [result.entity] } });
    return result;
  }

  // TOOL-5: every refused revision is named at once, so the agent can leave them out and send the rest.
  private validateEdits(page: number, seq: number, revisions: string[]) {
    const streams = new Set<number>();
    const refused: string[] = [];
    for (const uid of revisions) {
      const r = this.svc.revisionOf(this.wiki, uid);
      const why =
        !r.creator_principal || !this.principal
          ? 'cannot be cited without verified connection provenance'
          : r.creator_principal !== this.principal
            ? 'was created by another connection. Cite your own edits'
            : r.mixed_authorship
              ? 'includes changes to its draft by another or unidentified writer'
              : r.application_seq === null
                ? 'has not been applied'
                : r.application_seq <= seq
                  ? 'was applied before or at handout. Cite a later edit'
                  : !citationTouchesPage(this.svc, page, r.id, r.application_seq)
                    ? 'did not touch this page or its lives in the recorded history'
                    : null;
      if (why) refused.push(`Revision ${uid} ${why}.`);
      else if (r.workstream_id !== null) streams.add(r.workstream_id);
    }
    if (refused.length)
      throw new WikiError(
        'INVALID',
        `${refused.join(' ')} Leave ${refused.length === 1 ? 'it' : 'them'} out and send the rest${revisions.length > refused.length ? ` (${revisions.length - refused.length} can be cited)` : ''}.`,
      );
    return streams;
  }

  openChecks(type?: string, offset = 0) {
    if (type) this.checkType(type);
    return this.db
      .prepare<
        [number, string | null, string | null, number],
        { entity: string; name: string; neighbour: string; changed: string; revision: string }
      >(
        `SELECT d.uid entity,d.name,j.value ->> 'entity' neighbour,j.value ->> 'name' changed,j.value ->> 'revision' revision
       FROM enrichment_due d,json_each(d.checks) j WHERE d.wiki_id=? AND d.check_count>0 AND (? IS NULL OR d.type_key=?)
       ORDER BY j.value ->> 'oldest',d.uid,neighbour LIMIT 101 OFFSET ?`,
      )
      .all(this.wikiId, type ?? null, type ?? null, offset);
  }

  checks(o: { type?: string | undefined; limit?: number | undefined } = {}) {
    if (o.type) this.checkType(o.type);
    const result = this.db
      .transaction(() => {
        const now = this.svc.store.now();
        const expires = now + SWEEP_HOLD_MS;
        const rows = this.db
          .prepare<[number, string | null, string | null, number, number], { id: number; neighbour: number }>(
            `SELECT d.entity_id id,j.value ->> 'neighbour' neighbour
         FROM enrichment_due d,json_each(d.checks) j WHERE d.wiki_id=? AND d.check_count>0 AND (? IS NULL OR d.type_key=?)
         AND NOT EXISTS (SELECT 1 FROM enrichment_check_holds h WHERE h.entity_id=d.entity_id AND h.neighbour=j.value ->> 'neighbour' AND h.resolved_at IS NULL AND h.expires>?)
         ORDER BY j.value ->> 'oldest',d.uid,j.value ->> 'entity' LIMIT ?`,
          )
          .all(this.wikiId, o.type ?? null, o.type ?? null, now, this.batchSize(now, o.limit));
        // PERF-3: work out only the pairs handed out, never each page's whole circle. Two checks of one page share it.
        const pairs = new Map<number, number[]>();
        for (const { id, neighbour } of rows) pairs.set(id, [...(pairs.get(id) ?? []), neighbour]);
        const pages = new Map(
          computePages(this.svc, this.wikiId, [...pairs.keys()], { pairs }).map((p) => [p.id, p]),
        );
        const seq = this.db
          .prepare<[number], { seq: number }>(
            'SELECT max(application_seq) seq FROM revisions WHERE wiki_id=?',
          )
          .get(this.wikiId)!.seq;
        const reserve = this.db.prepare(
          'INSERT INTO enrichment_check_holds(token,entity_id,neighbour,author,principal_id,expires,application_seq) VALUES(?,?,?,?,?,?,?)',
        );
        const checks = rows.flatMap(({ id, neighbour }) => {
          const page = pages.get(id);
          const c = page?.checks.find((x) => x.neighbour === neighbour);
          if (!page || !c || (o.type && o.type !== page.type)) return [];
          const handout = this.svc.store.uid('en');
          this.db
            .prepare(
              'DELETE FROM enrichment_check_holds WHERE entity_id=? AND neighbour=? AND resolved_at IS NULL AND expires<=?',
            )
            .run(id, neighbour, now);
          reserve.run(handout, id, neighbour, this.author, this.principal ?? null, expires, seq);
          return [
            {
              handout,
              entity: page.entity,
              name: page.name,
              type: page.type,
              neighbour: c.entity,
              change: connectedChange(this.svc, this.wiki, id, c.entity, c.revisions, c.baseline),
            },
          ];
        });
        return { expires, checks };
      })
      .immediate();
    if (result.checks.length)
      wikiChanged({
        wiki: this.wiki,
        change: 'enrichment',
        scope: { entities: result.checks.map((c) => c.entity) },
      });
    return result;
  }

  resolve(o: {
    handout?: string | undefined;
    entity?: string | undefined;
    neighbour?: string | undefined;
    outcome?: 'consistent' | undefined;
    revisions?: string[] | undefined;
  }) {
    const revisions = [...new Set(o.revisions ?? [])];
    if (!!o.outcome === !!revisions.length || (o.outcome && o.outcome !== 'consistent'))
      throw new WikiError('INVALID', 'Give either consistent or the fixing revisions.');
    if (!o.handout && !o.entity) throw new WikiError('INVALID', 'Give the handout or entity from checks.');
    const result = this.db
      .transaction(() => {
        const now = this.svc.store.now();
        const held = this.db
          .prepare<
            {
              wiki: number;
              now: number;
              token: string | null;
              entity: string | null;
              neighbour: string | null;
              principal: string | null;
            },
            { id: number; entity: string; neighbour: string; token: string; seq: number }
          >(
            `SELECT e.id,e.uid entity,n.uid neighbour,h.token,h.application_seq seq FROM enrichment_check_holds h
         JOIN entities e ON e.id=h.entity_id JOIN entities n ON n.id=h.neighbour
         WHERE e.wiki_id=@wiki AND e.deleted=0 AND h.resolved_at IS NULL AND h.expires>@now
         AND (@token IS NULL OR h.token=@token) AND (@entity IS NULL OR e.uid=@entity) AND (@neighbour IS NULL OR n.uid=@neighbour)
         AND h.principal_id=@principal LIMIT 2`,
          )
          .all({
            wiki: this.wikiId,
            now,
            token: o.handout ?? null,
            entity: o.entity ?? null,
            neighbour: o.neighbour ?? null,
            principal: this.principal || null,
          });
        if (held.length !== 1)
          throw new WikiError(
            'INVALID',
            held.length
              ? 'Several checks held. Give the neighbour or handout.'
              : 'No live check for this connection and project.',
          );
        const h = held[0]!;
        this.validateEdits(h.id, h.seq, revisions);
        this.markCited(revisions);
        this.db
          .prepare('UPDATE enrichment_check_holds SET resolved_at=?,revisions=? WHERE token=?')
          .run(now, JSON.stringify(revisions), h.token);
        this.db.prepare('INSERT OR IGNORE INTO enrichment_dirty VALUES(?)').run(h.id);
        return h;
      })
      .immediate();
    return dueIndex(this.svc)
      .prioritise(result.id)
      .then(() => ({
        entity: result.entity,
        neighbour: result.neighbour,
        outcome: revisions.length ? 'fixed' : 'consistent',
        revisions,
      }));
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
        const h = this.held(o.handout, now, 'record');
        let stream = this.stream(o.workstream) ?? h.stream;
        if (h.stream !== null && stream !== h.stream)
          throw new WikiError('INVALID', 'Keep the workstream handed out.');
        const revisions = [...new Set(o.revisions ?? [])];
        const streams = this.validateEdits(h.id, h.seq, revisions);
        if (stream === null && streams.size === 1) stream = [...streams][0]!;
        this.markRun(stream);
        for (const id of streams) this.markRun(id);
        // TOOL-5: a cited revision is enrichment, whatever the outcome, as resolve's fixes are.
        this.markCited(revisions);
        this.db
          .prepare(
            `INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,workstream_id,outcome,note,revisions,handout_token)
      SELECT entity_id,application_seq,type_key,checklist_version,fields_version,author,?,?,?,?,?,token FROM enrichment_handed WHERE token=?`,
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
