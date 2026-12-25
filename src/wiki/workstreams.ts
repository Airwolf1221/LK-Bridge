/** ADR 0155. Service shared by the owner's desk and wiki_workstream.
 * The journal is append-only. Its one-based positions are stable decision ids,
 * including for old decisions without a recorded author. */
import { createHash } from 'node:crypto';
import { Dashes } from './dashes.js';
import { wikiChanged } from './events.js';
import { entryName, shownStatus } from './feedback.js';
import { NOT_WITHDRAWN, OPEN_QUESTION } from './question-state.js';
import { touchedEntities, whoOf } from './review.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';

interface Entry {
  text: string;
  at: number;
  author?: string;
  kind?: 'rename' | 'close' | 'reopen';
  retired?: { author: string; at: number };
}
interface Row {
  id: number;
  uid: string;
  title: string;
  state: 'active' | 'closed';
  decisions: string;
  created_at: number;
  opened_by: string | null;
}
const actor = (author?: string | null) => (author ? whoOf(author, false).connection : 'Not recorded');
export function workstreamJournal(row: Pick<Row, 'decisions'>) {
  const entries = JSON.parse(row.decisions) as Entry[];
  // Old closes and reopens were stored as sentences among the decisions.
  for (const e of entries) {
    if (e.author || e.kind) continue;
    if (/^Closed(?:\.$|: )/.test(e.text)) e.kind = 'close';
    if (/^Reopened(?:\.$|: )/.test(e.text)) e.kind = 'reopen';
    if (e.kind) e.text = e.text.replace(/^(Closed|Reopened)(?:\.|: )/, '');
  }
  return entries;
}

function rowOf(svc: WikiService, wiki: string, uid: string) {
  const r = svc.db
    .prepare<[number, string], Row>('SELECT * FROM workstreams WHERE wiki_id=? AND uid=?')
    .get(svc.wiki(wiki).id, uid);
  if (!r) throw new WikiError('NOT_FOUND', `No workstream ${uid} in this wiki.`);
  return r;
}
export function workstreamChanged(wiki: string, uid: string) {
  wikiChanged({ wiki, change: 'workstream', scope: { workstreams: [uid] } });
}
function words(s: string, limit: number, dashes: Dashes, where: string) {
  const value = s.trim();
  if (!value || value.length > limit)
    throw new WikiError('INVALID', `Enter between 1 and ${limit} characters.`);
  return dashes.text(value, 'workstreams', where);
}

export function openWorkstream(
  svc: WikiService,
  wiki: string,
  title: string,
  author: string,
  dashes = new Dashes(),
) {
  const uid = svc.store.uid('w');
  svc.db
    .prepare('INSERT INTO workstreams(uid,wiki_id,title,created_at,opened_by) VALUES(?,?,?,?,?)')
    .run(uid, svc.wiki(wiki).id, words(title, 200, dashes, uid), svc.store.now(), author);
  workstreamChanged(wiki, uid);
  return uid;
}

/**
 * DASH-8b (#394): the version of a workstream's title, as the dashboard's rename form sends it back: a fingerprint of
 * the title (workstreams keep no version column), so a rename made from an older title is refused.
 */
export function workstreamTitleVersion(title: string): string {
  return createHash('sha256').update(title).digest('hex').slice(0, 16);
}

export type WorkstreamAction =
  | { action: 'rename'; title: string; version?: string | undefined }
  | { action: 'decide'; decision: string }
  | { action: 'retire'; decisionId: number }
  | { action: 'close' | 'reopen'; summary?: string };

export function changeWorkstream(
  svc: WikiService,
  wiki: string,
  uid: string,
  action: WorkstreamAction,
  author: string,
) {
  const result = svc.db.transaction(() => {
    const r = rowOf(svc, wiki, uid);
    const entries = workstreamJournal(r);
    const dashes = new Dashes();
    const at = svc.store.now();
    switch (action.action) {
      case 'rename': {
        // DASH-8b (#394): renamed from a title changed since; an agent's rename names no version, and applies as before.
        if (action.version !== undefined && action.version !== workstreamTitleVersion(r.title))
          throw new WikiError(
            'CONFLICT',
            `Not renamed: the title was changed to “${r.title}” since you opened the form.`,
            { title: r.title, version: workstreamTitleVersion(r.title) },
          );
        r.title = words(action.title, 200, dashes, uid);
        entries.push({ kind: 'rename', text: r.title, author, at });
        break;
      }
      case 'decide':
        entries.push({ text: words(action.decision, 1000, dashes, uid), author, at });
        break;
      case 'retire': {
        const d = entries[action.decisionId - 1];
        if (!d || d.kind) throw new WikiError('NOT_FOUND', 'No such decision in this workstream.');
        if (d.retired) throw new WikiError('INVALID', 'That decision is already retired.');
        d.retired = { at, author };
        break;
      }
      case 'close':
      case 'reopen': {
        const state = action.action === 'close' ? 'closed' : 'active';
        if (r.state === state)
          throw new WikiError(
            'INVALID',
            `Workstream ${uid} is already ${state === 'closed' ? 'closed' : 'open'}.`,
          );
        r.state = state;
        entries.push({
          kind: action.action,
          text: action.summary === undefined ? '' : words(action.summary, 1000, dashes, uid),
          author,
          at,
        });
      }
    }
    svc.db
      .prepare('UPDATE workstreams SET title=?, state=?, decisions=? WHERE id=?')
      .run(r.title, r.state, JSON.stringify(entries), r.id);
    const decisionId =
      action.action === 'decide'
        ? entries.length
        : action.action === 'retire'
          ? action.decisionId
          : undefined;
    return {
      workstream: uid,
      ...(dashes.replacements.length ? { replacements: dashes.replacements } : {}),
      state: r.state,
      ...(decisionId ? { decisionId } : {}),
      summary: entries[(decisionId ?? entries.length) - 1]!.text,
    };
  })();
  workstreamChanged(wiki, uid);
  return result;
}

export function listWorkstreams(
  svc: WikiService,
  wiki: string,
  o: { state?: 'open' | 'closed' | 'all'; offset?: number; limit?: number; openFirst?: boolean } = {},
) {
  const w = svc.wiki(wiki);
  const state = o.state ?? 'open';
  const now = svc.store.now();
  const rows = svc.db
    .prepare<
      [number],
      Row & {
        n: number;
        last: number | null;
        questions: number;
        feedback: number;
        lastFeedback: number | null;
        lastAnswer: number | null;
      }
    >(
      `
      WITH reports AS (
        SELECT x.workstream_id, COUNT(*) AS total, MAX(f.updated_at) AS lastFeedback
          FROM workstream_feedback x JOIN feedback f ON f.id = x.feedback_id
         GROUP BY x.workstream_id
      )
      SELECT ws.*, COUNT(r.id) AS n, MAX(MAX(r.created_at, COALESCE(r.applied_at, 0))) AS last,
             (SELECT COUNT(*) FROM questions q WHERE q.workstream_id = ws.id AND ${OPEN_QUESTION}) AS questions,
             (SELECT MAX(q.answered_at) FROM questions q WHERE q.workstream_id = ws.id) AS lastAnswer,
             COALESCE(reports.total, 0) AS feedback, reports.lastFeedback
        FROM workstreams ws
        LEFT JOIN revisions r ON r.workstream_id = ws.id AND r.wiki_id = ws.wiki_id
        LEFT JOIN reports ON reports.workstream_id = ws.id
       WHERE ws.wiki_id = ?
       GROUP BY ws.id`,
    )
    .all(w.id)
    .filter((r) => state === 'all' || (state === 'closed') === (r.state === 'closed'))
    .map((r) => {
      const lastActivity = workstreamJournal(r).reduce(
        (m, e) => Math.max(m, e.at ?? 0, e.retired?.at ?? 0),
        Math.max(r.created_at, r.last ?? 0, r.lastFeedback ?? 0, r.lastAnswer ?? 0),
      );
      return {
        workstream: r.uid,
        name: r.title,
        state: r.state === 'active' ? ('open' as const) : ('closed' as const),
        openedAt: r.created_at,
        openedBy: r.opened_by,
        connection: actor(r.opened_by),
        lastActivity,
        quiet: now - lastActivity >= 7 * 86400000,
        revisions: r.n,
        questions: r.questions,
        feedback: r.feedback,
      };
    })
    .sort(
      (a, b) =>
        (o.openFirst ? Number(a.state === 'closed') - Number(b.state === 'closed') : 0) ||
        b.lastActivity - a.lastActivity ||
        a.workstream.localeCompare(b.workstream),
    );
  const offset = o.offset ?? 0;
  return { total: rows.length, workstreams: rows.slice(offset, offset + (o.limit ?? 50)) };
}

export function workstreamView(
  svc: WikiService,
  wiki: string,
  workstream: string,
  page?: { limit: number; after?: string },
) {
  const row = rowOf(svc, wiki, workstream);
  const entries = workstreamJournal(row).map((e, i) => ({
    ...e,
    id: i + 1,
    connection: actor(e.author),
    retired: e.retired ? { ...e.retired, connection: actor(e.retired.author) } : null,
  }));
  const decisionRecords = entries.filter((e) => !e.kind && !e.retired);
  const history = entries.filter((e) => e.kind);
  const questions = svc.db
    .prepare<[number], { uid: string; text: string; state: string }>(
      `SELECT q.uid,q.text,q.state FROM questions q WHERE q.workstream_id=? AND q.became_point IS NULL AND ${NOT_WITHDRAWN} ORDER BY q.id DESC`,
    )
    .all(row.id);
  const feedback = svc.db
    .prepare<[number], { number: number; title: string; status: string }>(
      `SELECT f.number,f.title,f.status FROM workstream_feedback x JOIN feedback f ON f.id=x.feedback_id WHERE x.workstream_id=? ORDER BY f.number DESC`,
    )
    .all(row.id)
    .map((f) => ({ entry: entryName(f.number), title: f.title, status: shownStatus(f.status) }));
  const wikiId = svc.wiki(wiki).id;
  const source = 'FROM revisions WHERE workstream_id=? AND wiki_id=?';
  const anchor = page?.after
    ? svc.db
        .prepare<[number, number, string], { at: number; seq: number; id: number }>(
          `SELECT COALESCE(applied_at,created_at) AS at,COALESCE(application_seq,0) AS seq,id ${source} AND uid=?`,
        )
        .get(row.id, wikiId, page.after)
    : null;
  if (page?.after && !anchor) throw new WikiError('INVALID', 'Restart show without revisionAfter.');
  const revisions = svc.db
    .prepare<number[], { uid: string; summary: string; state: string; author: string; at: number }>(
      `SELECT uid,summary,state,author,COALESCE(applied_at,created_at) AS at ${source}
 ${anchor ? 'AND (COALESCE(applied_at,created_at),COALESCE(application_seq,0),id)<(?,?,?)' : ''} ORDER BY at DESC,application_seq DESC,id DESC LIMIT ?`,
    )
    .all(row.id, wikiId, ...(anchor ? [anchor.at, anchor.seq, anchor.id] : []), page ? page.limit + 1 : -1)
    .map((r) => ({ ...r, connection: actor(r.author) }));
  const more = page && revisions.length > page.limit;
  if (more) revisions.pop();
  return {
    workstream,
    title: row.title,
    state: row.state,
    openedBy: row.opened_by,
    connection: actor(row.opened_by),
    openedAt: row.created_at,
    // TOOL-11: each decision once, in decisionRecords (its text, id and author); the bare list of texts is gone.
    decisionRecords,
    retiredDecisions: entries.filter((e) => e.retired),
    history,
    summary: row.state === 'closed' ? (history.findLast((e) => e.kind === 'close')?.text ?? null) : null,
    questions,
    feedback,
    revisions,
    ...(page
      ? {
          revisionTotal: svc.db
            .prepare<[number, number], { n: number }>(`SELECT count(*) n ${source}`)
            .get(row.id, wikiId)!.n,
          ...(more ? { next: { revisionAfter: revisions.at(-1)!.uid } } : {}),
        }
      : {}),
    entities: touchedEntities(svc, { workstreamId: row.id, wikiId }).entities,
  };
}
