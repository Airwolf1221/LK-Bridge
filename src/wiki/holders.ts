/**
 * TOOL-9 (brief #342, ADR 0170): a draft is its connection's. Only the connection that holds it, or the owner, may add
 * to it, take an operation out or put others in, apply it or abandon it; anyone may read and preview it. Its holder is
 * the connection that opened it (`revisions.creator_principal`) until another takes it over, which another may do,
 * by saying so (`takeOver: true`), only when the holder's connection no longer exists or the draft has not been
 * touched for a day. Each takeover is recorded beside the revision (migration 0057). A draft from before connections
 * were recorded (no creator) may be used by anyone, as before.
 *
 * The sweep runs' own check is in sweep.ts (`Sweeps`), with the same words.
 */
import { whoOf } from './review.js';
import { OWNER_AUTHOR, type RevisionRow } from './revisions.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';

/** How long a draft stays its holder's without a change before another connection may take it over. */
export const DRAFT_STALE_MS = 24 * 60 * 60 * 1000;

/** Who is asking: an agent's connection (its principal id and author label), or the owner. */
export interface Asker {
  readonly author: string;
  readonly principalId?: string | undefined;
}

/** Whether a principal's connection was removed (unknown ones count as live). */
export type ConnectionGone = (principalId: string) => boolean;

export const isOwner = (who: Asker): boolean => who.author === OWNER_AUTHOR;

/** A connection's name for a refusal: its author label as Review shows it. */
export const connectionWords = (author: string | null | undefined): string =>
  author ? whoOf(author, false).label : 'another connection';

interface Hold {
  readonly principal: string | null;
  readonly touched: number;
}

/** The connection that holds a draft now, and when that holder last changed it. */
export function draftHold(svc: WikiService, rev: RevisionRow): Hold {
  const h = svc.db
    .prepare<[number], { principal_id: string; touched_at: number }>(
      'SELECT principal_id, touched_at FROM draft_holds WHERE revision_id = ?',
    )
    .get(rev.id);
  return h
    ? { principal: h.principal_id, touched: h.touched_at }
    : { principal: rev.creator_principal, touched: rev.created_at };
}

/** The author label of a draft's holder: the creator's, or the last taker's. */
function holderAuthor(svc: WikiService, rev: RevisionRow, principal: string): string {
  const taken = svc.db
    .prepare<[number, string], { by_author: string }>(
      'SELECT by_author FROM draft_takeovers WHERE revision_id = ? AND by_principal = ? ORDER BY id DESC LIMIT 1',
    )
    .get(rev.id, principal);
  return taken?.by_author ?? rev.author;
}

export interface TakenOver {
  readonly from: string;
  readonly why: 'removed' | 'stale';
  readonly at: string;
}

/**
 * Refuses a change to a draft by any connection but its holder's (or the owner's), saying whose it is and what to do
 * instead; with `takeOver`, makes the asker its holder when the holder's connection is gone or the draft is stale,
 * and records it. A draft no longer a draft passes: what comes next says its state.
 */
export function mayChangeDraft(
  svc: WikiService,
  wiki: string,
  revision: string,
  who: Asker,
  o: { action: string; takeOver?: boolean | undefined; gone?: ConnectionGone | undefined },
): { takenOver?: TakenOver } {
  const rev = svc.revisionOf(wiki, revision);
  if (rev.state !== 'draft' || isOwner(who)) return {};
  const hold = draftHold(svc, rev);
  if (hold.principal === null || (who.principalId !== undefined && who.principalId === hold.principal))
    return {};
  const now = svc.store.now();
  const removed = o.gone?.(hold.principal) ?? false;
  const stale = now - hold.touched >= DRAFT_STALE_MS;
  const whose = connectionWords(holderAuthor(svc, rev, hold.principal));
  const touched = new Date(hold.touched).toISOString();
  if (o.takeOver && (removed || stale) && who.principalId !== undefined) {
    const why = removed ? 'removed' : 'stale';
    svc.db.transaction(() => {
      svc.db
        .prepare(
          `INSERT INTO draft_holds (revision_id, principal_id, touched_at) VALUES (?, ?, ?)
           ON CONFLICT (revision_id) DO UPDATE SET principal_id = excluded.principal_id, touched_at = excluded.touched_at`,
        )
        .run(rev.id, who.principalId, now);
      svc.db
        .prepare(
          'INSERT INTO draft_takeovers (revision_id, from_principal, by_principal, by_author, why, at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(rev.id, hold.principal, who.principalId, who.author, why, now);
    })();
    return { takenOver: { from: whose, why, at: new Date(now).toISOString() } };
  }
  const instead = `Read or preview it (wiki_revision show, preview), or open a draft of your own (wiki_revision open).`;
  const take =
    removed || stale
      ? ` ${removed ? 'Its connection no longer exists' : `It has not been touched since ${touched}`}: to carry it on yourself, repeat this call with takeOver: true (recorded on the revision).`
      : ' It can be taken over (takeOver: true) only once its connection is removed or it has gone a day untouched.';
  throw new WikiError(
    'ANOTHER_CONNECTION',
    `Draft ${rev.uid} is ${whose}’s: only that connection or the owner may ${o.action} it. ${instead}${take}`,
    { revision: rev.uid, holder: whose, touched, ...(removed ? { removed: true } : {}), stale },
  );
}

/** Marks a draft touched by its holder (after a change that connection made). */
export function touchDraft(svc: WikiService, wiki: string, revision: string, who: Asker): void {
  if (isOwner(who) || who.principalId === undefined) return;
  const rev = svc.revisionOf(wiki, revision);
  const hold = draftHold(svc, rev);
  if (hold.principal !== who.principalId) return;
  svc.db
    .prepare(
      `INSERT INTO draft_holds (revision_id, principal_id, touched_at) VALUES (?, ?, ?)
       ON CONFLICT (revision_id) DO UPDATE SET touched_at = excluded.touched_at`,
    )
    .run(rev.id, who.principalId, svc.store.now());
}

/** The takeovers recorded on a revision, oldest first, in words for its reader. */
export function takeoversOf(svc: WikiService, rev: RevisionRow) {
  return svc.db
    .prepare<[number], { from_principal: string; by_author: string; why: 'removed' | 'stale'; at: number }>(
      'SELECT from_principal, by_author, why, at FROM draft_takeovers WHERE revision_id = ? ORDER BY id',
    )
    .all(rev.id)
    .map((t) => ({
      by: connectionWords(t.by_author),
      why: t.why === 'removed' ? 'its connection was removed' : 'untouched for a day',
      at: new Date(t.at).toISOString(),
    }));
}

/** FB / TOOL-9: this connection's open drafts in this wiki (those it holds now), newest first, in brief. */
export function openDrafts(svc: WikiService, wiki: string, principalId: string | undefined, limit = 50) {
  if (principalId === undefined) return { drafts: [], total: 0 };
  const rows = svc.db
    .prepare<
      [number, string, string],
      {
        uid: string;
        summary: string;
        created_at: number;
        touched: number;
        ops: string;
        workstream: string | null;
      }
    >(
      `SELECT r.uid, r.summary, r.created_at, COALESCE(h.touched_at, r.created_at) AS touched, r.ops,
              w.uid AS workstream
         FROM revisions r
         LEFT JOIN draft_holds h ON h.revision_id = r.id
         LEFT JOIN workstreams w ON w.id = r.workstream_id
        WHERE r.wiki_id = ? AND r.state = 'draft'
          AND ((h.revision_id IS NULL AND r.creator_principal = ?) OR h.principal_id = ?)
        ORDER BY touched DESC, r.id DESC`,
    )
    .all(svc.wiki(wiki).id, principalId, principalId);
  return {
    drafts: rows.slice(0, limit).map((r) => ({
      revision: r.uid,
      summary: r.summary,
      opened: new Date(r.created_at).toISOString(),
      touched: new Date(r.touched).toISOString(),
      operations: (JSON.parse(r.ops) as unknown[]).length,
      ...(r.workstream ? { workstream: r.workstream } : {}),
    })),
    total: rows.length,
  };
}
