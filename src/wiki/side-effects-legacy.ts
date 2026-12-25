/**
 * WRITE-3 (brief #301; ADR 0157 amendment): reading journal entries written before PR #216 (20 December 2026), which
 * keep only a statement and its inverse, no rows before and after. ADR 0157 lets such an entry be reversed where its
 * recorded values establish what the reverse would change: the statement says what it wrote, so a record still holding
 * exactly that (and, for a move, with nothing now where it would go back to) can be put back. Anything else is left
 * alone, and the owner is asked in words: the record, the pages concerned and what it would have become.
 *
 * Every kind of statement the old code wrote is read here (taken from the code at 15357ca and earlier, not today's):
 * plain updates of a record by its key (points, questions, contests, findings, knowledge, image records, links by id),
 * a key column re-pointed (tags, question subjects, point scopes, ruling scopes), rows removed and put back (tags, links,
 * point scopes, question withdrawals, name decisions, the mentions of a retired document's passages), contests opened,
 * and a question's withdrawal reason. A statement in no form read here is refused, as before.
 */
import type { WikiStore } from './store.js';
import type { Stmt } from './side-effects.js';

type Value = string | number | null;
type Row = Record<string, Value>;

interface Update {
  readonly kind: 'update';
  readonly table: string;
  readonly set: Row;
  readonly where: string;
  readonly params: readonly Value[];
}
interface Delete {
  readonly kind: 'delete';
  readonly table: string;
  readonly where: string;
  readonly params: readonly Value[];
}
interface Insert {
  readonly kind: 'insert';
  readonly table: string;
  readonly rows: readonly Row[];
  /** `INSERT OR IGNORE` or `WHERE NOT EXISTS`: the insert may have done nothing, and the journal can't say. */
  readonly conditional: boolean;
}
/** `UPDATE questions SET details = json_set(details, '$.withdrawalReason', ?)` and its `json_remove`. */
interface Reason {
  readonly kind: 'reason';
  readonly id: Value;
  readonly value: Value | undefined;
}
type Parsed = Update | Delete | Insert | Reason;

/** Words for a record the revert could not put back (ADR 0157: no internal ids). */
export interface LegacyWords {
  readonly kind: 'point' | 'question' | 'record';
  /** A public uid: the point's, question's, finding's or contest's, else the first page's. */
  readonly uid: string;
  readonly what: string;
  readonly would: string;
  /** The pages concerned (entity uids). */
  readonly pages: readonly string[];
}

export type LegacyVerdict =
  | { readonly verdict: 'apply'; readonly verify: () => boolean }
  | { readonly verdict: 'restored' }
  | { readonly verdict: 'overlap'; readonly why: string };

const LITERAL = /^(?:\?|NULL|'(?:[^']|'')*'|-?\d+)$/i;

function literal(token: string, next: () => Value): Value {
  const t = token.trim();
  if (t === '?') return next();
  if (/^NULL$/i.test(t)) return null;
  if (t.startsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  return Number(t);
}

/** Splits on commas outside quotes and brackets. */
function split(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let cur = '';
  for (const ch of list) {
    if (ch === "'") quoted = !quoted;
    if (!quoted && ch === '(') depth++;
    if (!quoted && ch === ')') depth--;
    if (!quoted && depth === 0 && ch === ',') {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const countParams = (sql: string) => (sql.replace(/'(?:[^']|'')*'/g, '').match(/\?/g) ?? []).length;

/** One statement of the old journal in a form this module reads, or null. */
export function parseLegacy(stmt: Stmt): Parsed | null {
  const sql = stmt.sql.replace(/\s+/g, ' ').trim();
  const params = stmt.params;
  if (sql === "UPDATE questions SET details = json_set(details, '$.withdrawalReason', ?) WHERE id = ?")
    return { kind: 'reason', id: params[1] ?? null, value: params[0] ?? null };
  if (sql === "UPDATE questions SET details = json_remove(details, '$.withdrawalReason') WHERE id = ?")
    return { kind: 'reason', id: params[0] ?? null, value: undefined };

  let m = /^UPDATE(?: OR IGNORE)? (\w+) SET (.+?) WHERE (.+)$/.exec(sql);
  if (m) {
    const [, table, sets, where] = m;
    let i = 0;
    const next = () => params[i++] ?? null;
    const set: Row = {};
    for (const part of split(sets!)) {
      const a = /^(\w+) ?= ?(.+)$/.exec(part);
      if (!a || !LITERAL.test(a[2]!.trim())) return null;
      set[a[1]!] = literal(a[2]!, next);
    }
    if (countParams(where!) !== params.length - i) return null;
    return { kind: 'update', table: table!, set, where: where!, params: params.slice(i) };
  }
  m = /^DELETE FROM (\w+) WHERE (.+)$/.exec(sql);
  if (m) {
    if (countParams(m[2]!) !== params.length) return null;
    return { kind: 'delete', table: m[1]!, where: m[2]!, params };
  }
  // A contest opened: `INSERT ... ON CONFLICT (uid) DO UPDATE SET state = 'open'` reads as opening it by its uid.
  m =
    /^INSERT INTO contests \((.+?)\) VALUES \((.+?)\) ON CONFLICT \(uid\) DO UPDATE SET state = 'open'$/.exec(
      sql,
    );
  if (m) {
    const cols = split(m[1]!);
    return {
      kind: 'update',
      table: 'contests',
      set: { state: 'open' },
      where: 'uid = ?',
      params: [params[cols.indexOf('uid')] ?? null],
    };
  }
  // The mentions of a retired document's passages, put back from a JSON list.
  if (
    /^INSERT OR IGNORE INTO refs \(from_kind, from_id, to_kind, to_id, rel\) SELECT 'block', .+ FROM json_each\(\?\)$/.test(
      sql,
    )
  ) {
    const list = JSON.parse(String(params[0])) as [number, string, number, string][];
    return {
      kind: 'insert',
      table: 'refs',
      conditional: true,
      rows: list.map(([from_id, to_kind, to_id, rel]) => ({
        from_kind: 'block',
        from_id,
        to_kind,
        to_id,
        rel,
      })),
    };
  }
  m =
    /^INSERT(?: OR IGNORE)? INTO (\w+) \((.+?)\) (?:VALUES \((.+)\)|SELECT (.+?) WHERE NOT EXISTS \(.+\))$/.exec(
      sql,
    );
  if (m) {
    const cols = split(m[2]!);
    const values = split(m[3] ?? m[4]!);
    if (cols.length !== values.length || values.some((v) => !LITERAL.test(v))) return null;
    let i = 0;
    const next = () => params[i++] ?? null;
    const row: Row = {};
    cols.forEach((c, k) => (row[c] = literal(values[k]!, next)));
    return {
      kind: 'insert',
      table: m[1]!,
      rows: [row],
      conditional: sql.startsWith('INSERT OR IGNORE ') || m[4] !== undefined,
    };
  }
  return null;
}

const same = (a: Value | undefined, b: Value | undefined) =>
  a === b ||
  ((a ?? null) === null && (b ?? null) === null) ||
  (a != null && b != null && String(a) === String(b));
const holds = (row: Row, values: Row) => Object.entries(values).every(([c, v]) => same(row[c], v));
const key = (row: Row, cols: readonly string[]) =>
  JSON.stringify(cols.map((c) => (row[c] == null ? null : String(row[c]))));
/** Today's rows are exactly the rows given (over the columns given). */
function exactly(current: readonly Row[], rows: readonly Row[]): boolean {
  if (current.length !== rows.length) return false;
  const cols = Object.keys(rows[0] ?? {});
  const want = rows.map((r) => key(r, cols)).sort();
  const have = current.map((r) => key(r, cols)).sort();
  return want.every((k, i) => k === have[i]);
}
const sameRow = (a: Row, b: Row) => Object.keys(a).every((c) => same(a[c], b[c]));

/** The where clause's conditions on single columns (`col = ?`, `col IS ?`, `col = 'x'`, `col IS NULL`). */
function conditions(where: string, params: readonly Value[]): Row {
  const out: Row = {};
  let i = 0;
  for (const part of where.split(/ AND /i)) {
    const m = /^\(?(\w+)\s*(?:=|\sIS\s)\s*(\?|NULL|'(?:[^']|'')*'|-?\d+)\)?$/i.exec(part.trim());
    if (m) out[m[1]!] = literal(m[2]!, () => params[i] ?? null);
    i += countParams(part);
  }
  return out;
}

export class LegacyJournal {
  /**
   * `reverting` is true when the target revision is itself a revert: the old revert journalled every inverse without
   * looking, so an insert of its that may have done nothing (the row already there) can't be told from one that added it.
   */
  constructor(
    private readonly store: WikiStore,
    private readonly reverting = false,
  ) {}

  private rows(table: string, where: string, params: readonly Value[]): Row[] {
    return this.store.db.prepare<Value[], Row>(`SELECT * FROM ${table} WHERE ${where}`).all(...params);
  }

  /**
   * Whether the record a pair of old statements wrote can be put back: `apply` when it still holds exactly what the
   * statement wrote (and, for a move, nothing now stands where it would go back to), with a check that the reverse
   * really did put it back; `restored` when it already holds what the reverse would write; otherwise an overlap.
   */
  verdict(change: Stmt, inverse: Stmt): LegacyVerdict | null {
    const c = parseLegacy(change);
    const i = parseLegacy(inverse);
    if (!c || !i) return null;
    if (c.kind === 'reason' && i.kind === 'reason') {
      if (!same(c.id, i.id)) return null;
      const now = () =>
        this.store.db
          .prepare<[Value], { v: Value | undefined; t: string | null }>(
            "SELECT json_extract(details, '$.withdrawalReason') AS v, json_type(details, '$.withdrawalReason') AS t FROM questions WHERE id = ?",
          )
          .get(c.id);
      const value = (r: { v: Value | undefined; t: string | null } | undefined) =>
        r?.t == null ? undefined : r.v;
      const current = now();
      if (!current) return { verdict: 'overlap', why: 'the question is no longer there' };
      if (value(current) === undefined ? c.value === undefined : same(value(current), c.value))
        return {
          verdict: 'apply',
          verify: () => (i.value === undefined ? value(now()) === undefined : same(value(now()), i.value)),
        };
      if (value(current) === undefined ? i.value === undefined : same(value(current), i.value))
        return { verdict: 'restored' };
      return { verdict: 'overlap', why: 'a later edit changed it' };
    }
    if (c.kind === 'update' && i.kind === 'update') {
      if (c.table !== i.table) return null;
      const cols = Object.keys(c.set);
      if (cols.length !== Object.keys(i.set).length || cols.some((k) => !(k in i.set))) return null;
      const after = this.rows(i.table, i.where, i.params);
      const at = this.rows(c.table, c.where, c.params);
      if (after.length === 1 && holds(after[0]!, c.set)) {
        if (at.some((r) => !sameRow(r, after[0]!)))
          return { verdict: 'overlap', why: 'another record now stands where it would go back to' };
        return {
          verdict: 'apply',
          verify: () => {
            const back = this.rows(c.table, c.where, c.params);
            return back.length === 1 && holds(back[0]!, i.set);
          },
        };
      }
      if (at.length === 1 && holds(at[0]!, i.set) && after.every((r) => sameRow(r, at[0]!)))
        return { verdict: 'restored' };
      // Neither where it was nor where it went: changed since, or gone.
      const identity = Object.entries(conditions(i.where, i.params)).filter(([k]) => !(k in i.set));
      const there =
        after.length ||
        at.length ||
        (identity.length &&
          this.store.db
            .prepare(`SELECT 1 FROM ${i.table} WHERE ${identity.map(([k]) => `${k} IS ?`).join(' AND ')}`)
            .get(...identity.map(([, v]) => v)));
      return { verdict: 'overlap', why: there ? 'a later edit changed it' : 'it is no longer there' };
    }
    if (c.kind === 'delete' && i.kind === 'insert' && c.table === i.table) {
      // The statement removed the rows: they can go back while nothing matches where they stood.
      const present = this.rows(c.table, c.where, c.params);
      if (!present.length)
        return { verdict: 'apply', verify: () => exactly(this.rows(c.table, c.where, c.params), i.rows) };
      if (exactly(present, i.rows)) return { verdict: 'restored' };
      return { verdict: 'overlap', why: 'a later edit put something else there' };
    }
    if (c.kind === 'insert' && i.kind === 'delete' && c.table === i.table) {
      // The statement added the rows: they can be taken away while they are exactly what it added.
      const present = this.rows(i.table, i.where, i.params);
      // Review of #421: in an old revert, a conditional insert may have found the row already put back by someone
      // else. Its state can't be known, so the owner is asked rather than the row taken away.
      if (exactly(present, c.rows) && c.conditional && this.reverting)
        return {
          verdict: 'overlap',
          why: 'the old journal can’t tell whether that revert added it or found it already there',
        };
      if (exactly(present, c.rows))
        return { verdict: 'apply', verify: () => !this.rows(i.table, i.where, i.params).length };
      if (!present.length) return { verdict: 'restored' };
      return { verdict: 'overlap', why: 'a later edit changed it' };
    }
    return null;
  }

  /**
   * The record a statement concerns, so that every statement of one record in a revision is reversed together or not at
   * all (a point with its scope, a question with its withdrawal and reason, a contest by id or by uid).
   */
  recordKey(change: Stmt, inverse: Stmt): string {
    const c = parseLegacy(change) ?? parseLegacy(inverse);
    if (!c) return 'unread:' + JSON.stringify(change);
    if (c.kind === 'reason') return `question:${String(c.id)}`;
    const values = c.kind === 'insert' ? (c.rows[0] ?? {}) : conditions(c.where, c.params);
    const set = c.kind === 'update' ? c.set : {};
    const table = c.table;
    if (table === 'points' && values.id !== undefined) return `point:${String(values.id)}`;
    if (table === 'point_items' && values.point_id !== undefined) return `point:${String(values.point_id)}`;
    if (table === 'questions' && values.id !== undefined) return `question:${String(values.id)}`;
    if (table === 'question_withdrawals' && values.question_id !== undefined)
      return `question:${String(values.question_id)}`;
    if (table === 'findings' && values.id !== undefined) return `finding:${String(values.id)}`;
    if (table === 'contests') {
      const id =
        values.id ??
        this.store.db
          .prepare<[Value], { id: number }>('SELECT id FROM contests WHERE uid = ?')
          .get(values.uid ?? null)?.id ??
        values.uid;
      return `contest:${String(id)}`;
    }
    if (table === 'refs') {
      const del = [parseLegacy(change), parseLegacy(inverse)].find((s): s is Delete => s?.kind === 'delete');
      return `refs:${JSON.stringify(del?.params ?? [])}`;
    }
    const identity = Object.fromEntries(Object.entries(values).filter(([k]) => !(k in set)));
    return `${table}:${JSON.stringify(identity)}`;
  }

  // ------------------------------------------------------------------------------------------------------ words

  private page(id: Value): { uid: string; name: string } | null {
    if (id === null || id === undefined) return null;
    const e = this.store.db
      .prepare<[Value], { uid: string; display_name: string }>(
        'SELECT uid, display_name FROM entities WHERE id = ?',
      )
      .get(id);
    return e ? { uid: e.uid, name: e.display_name } : null;
  }

  private named(id: Value, pages: string[]): string {
    const p = this.page(id);
    if (!p) return 'a page no longer in the wiki';
    if (!pages.includes(p.uid)) pages.push(p.uid);
    return p.name;
  }

  private document(id: Value, pages: string[]): string {
    const d = this.store.db
      .prepare<[Value], { name: string; entity_id: number }>(
        'SELECT name, entity_id FROM documents WHERE id = ?',
      )
      .get(id);
    return d
      ? `the document “${d.name}” of ${this.named(d.entity_id, pages)}`
      : 'a document no longer in the wiki';
  }

  private point(id: Value, pages: string[]): { what: string; uid: string | null } {
    const p = this.store.db
      .prepare<[Value], { uid: string; text: string; entity_id: number }>(
        'SELECT uid, text, entity_id FROM points WHERE id = ?',
      )
      .get(id);
    return p
      ? { what: `the unresolved point “${p.text}” on ${this.named(p.entity_id, pages)}`, uid: p.uid }
      : { what: 'an unresolved point no longer in the wiki', uid: null };
  }

  private question(id: Value, pages: string[]): { what: string; uid: string | null } {
    const q = this.store.db
      .prepare<[Value], { uid: string; text: string }>('SELECT uid, text FROM questions WHERE id = ?')
      .get(id);
    if (!q) return { what: 'a question no longer in the wiki', uid: null };
    for (const { item_id } of this.store.db
      .prepare<[Value], { item_id: number }>(
        "SELECT item_id FROM question_items WHERE question_id = ? AND item_kind = 'entity' ORDER BY item_id",
      )
      .all(id))
      this.named(item_id, pages);
    return { what: `the question “${q.text}”`, uid: q.uid };
  }

  /** What it was about, how it would have changed, and which pages are concerned: never an internal id. */
  words(change: Stmt, inverse: Stmt, fallback: string): LegacyWords {
    const pages: string[] = [];
    const c = parseLegacy(change);
    const i = parseLegacy(inverse);
    const done = (
      kind: LegacyWords['kind'],
      uid: string | null,
      what: string,
      would: string,
    ): LegacyWords => ({
      kind,
      uid: uid ?? pages[0] ?? fallback,
      what,
      would,
      pages,
    });
    if (!c || !i)
      return done(
        'record',
        null,
        'a change in a form the old journal no longer explains',
        'it would have been undone',
      );
    if (c.kind === 'reason') {
      const q = this.question(c.id, pages);
      return done(
        'question',
        q.uid,
        q.what,
        i.kind === 'reason' && i.value === undefined
          ? 'its reason for being withdrawn would have been taken away'
          : `its reason for being withdrawn would have been “${String(i.kind === 'reason' ? i.value : '')}” again`,
      );
    }
    const table = c.table;
    const removed = c.kind === 'delete';
    const added = c.kind === 'insert';
    // The row as it stands, or as the statements describe it.
    const described: Row =
      i.kind === 'insert'
        ? (i.rows[0] ?? {})
        : c.kind === 'insert'
          ? (c.rows[0] ?? {})
          : c.kind === 'update' || c.kind === 'delete'
            ? {
                ...conditions(c.where, c.params),
                ...(i.kind === 'update' ? conditions(i.where, i.params) : {}),
                ...(c.kind === 'update' ? c.set : {}),
              }
            : {};
    const back = (col: string, what: (v: Value) => string) =>
      i.kind === 'update' && col in i.set ? what(i.set[col]!) : null;
    const putBack = removed ? 'it would have been put back' : added ? 'it would have been taken away' : null;
    switch (table) {
      case 'tags': {
        const on = this.named(described.entity_id ?? null, pages);
        return done(
          'record',
          null,
          `the tag “${String(described.tag)}” on ${on}`,
          putBack ??
            back('entity_id', (v) => `it would have gone back to ${this.named(v, pages)}`) ??
            'it would have been undone',
        );
      }
      case 'links': {
        const row =
          c.kind === 'update'
            ? (this.rows(
                'links',
                i.kind === 'update' ? i.where : c.where,
                i.kind === 'update' ? i.params : c.params,
              )[0] ?? described)
            : described;
        const from = this.named(row.from_entity ?? null, pages);
        const to =
          row.to_entity != null
            ? this.named(row.to_entity, pages)
            : row.to_document != null
              ? this.document(row.to_document, pages)
              : row.to_view === 'chronology'
                ? 'the chronology'
                : 'a page no longer in the wiki';
        const rel = String(row.rel ?? '').replace(/_/g, ' ');
        const moved =
          i.kind === 'update'
            ? `it would have gone back to linking ${this.named(i.set.from_entity ?? row.from_entity ?? null, pages)} to ${this.named(i.set.to_entity ?? row.to_entity ?? null, pages)}`
            : null;
        return done(
          'record',
          null,
          `the “${rel}” link from ${from} to ${to}`,
          putBack ?? moved ?? 'it would have been undone',
        );
      }
      case 'points':
      case 'point_items': {
        const p = this.point(
          table === 'points' ? (described.id ?? null) : (described.point_id ?? null),
          pages,
        );
        const would =
          table === 'point_items'
            ? 'its scope would have gone back to what it was before'
            : (back('text', (v) => `its words would have gone back to “${String(v)}”`) ??
              back('entity_id', (v) => `it would have gone back to ${this.named(v, pages)}`) ??
              back('narrowed_rev', () => 'its scope would have gone back to what it was before') ??
              back('state', (v) =>
                v === 'open' ? 'it would have been open again' : `it would have been ${String(v)} again`,
              ) ??
              'it would have been undone');
        return done('point', p.uid, table === 'point_items' ? `the scope of ${p.what}` : p.what, would);
      }
      case 'questions':
      case 'question_withdrawals': {
        const q = this.question(
          table === 'questions' ? (described.id ?? null) : (described.question_id ?? null),
          pages,
        );
        const would =
          table === 'question_withdrawals'
            ? removed
              ? 'it would have been withdrawn again'
              : 'it would have been asked again'
            : (back('answer', (v) =>
                v === null
                  ? 'it would have been open again, its answer taken back'
                  : `its answer would have been “${String(v)}” again`,
              ) ??
              back('point_id', (v) =>
                v === null
                  ? 'it would no longer have been about an unresolved point'
                  : `it would have been about ${this.point(v, pages).what} again`,
              ) ??
              'it would have been undone');
        return done('question', q.uid, q.what, would);
      }
      case 'question_items': {
        const q = this.question(described.question_id ?? null, pages);
        return done(
          'question',
          q.uid,
          `what ${q.what} is about`,
          putBack ??
            back(
              'item_id',
              (v) =>
                `it would have been about ${described.item_kind === 'entity' ? this.named(v, pages) : 'its earlier fact'} again`,
            ) ??
            'it would have been undone',
        );
      }
      case 'ruling_scope': {
        const r = this.store.db
          .prepare<[Value], { summary: string }>('SELECT summary FROM rulings WHERE id = ?')
          .get(described.ruling_id ?? null);
        return done(
          'record',
          null,
          `what the ruling “${r?.summary ?? 'no longer in the wiki'}” covers`,
          putBack ??
            back(
              'item_id',
              (v) =>
                `it would have covered ${described.item_kind === 'entity' ? this.named(v, pages) : 'its earlier fact'} again`,
            ) ??
            'it would have been undone',
        );
      }
      case 'findings': {
        const f = this.store.db
          .prepare<[Value], { uid: string; text: string; entity_id: number | null }>(
            'SELECT uid, text, entity_id FROM findings WHERE id = ?',
          )
          .get(described.id ?? null);
        const on = f?.entity_id != null ? ` on ${this.named(f.entity_id, pages)}` : '';
        return done(
          'record',
          f?.uid ?? null,
          f ? `the finding “${f.text}”${on}` : 'a finding no longer in the wiki',
          back('state', (v) =>
            v === 'open' ? 'it would have been open again' : 'it would have been closed again',
          ) ?? 'it would have been undone',
        );
      }
      case 'contests': {
        const k = this.store.db
          .prepare<[Value, Value], { uid: string; property: string; subject_id: number }>(
            'SELECT uid, property, subject_id FROM contests WHERE id = ? OR uid = ?',
          )
          .get(described.id ?? null, described.uid ?? null);
        return done(
          'record',
          k?.uid ?? null,
          k
            ? `the contest over the ${k.property.replace(/_/g, ' ')} of ${this.named(k.subject_id, pages)}`
            : 'a contest no longer in the wiki',
          back('state', (v) =>
            v === 'open' ? 'it would have been open again' : 'it would have been settled again',
          ) ??
            back('subject_id', (v) => `it would have gone back to ${this.named(v, pages)}`) ??
            'it would have been undone',
        );
      }
      case 'name_decisions':
        return done(
          'record',
          null,
          `the decision that “${String(described.name ?? described.norm)}” is not an entity`,
          removed ? 'it would have been remembered again' : 'it would have been forgotten',
        );
      case 'refs': {
        const blocks = c.kind === 'delete' ? c.params : i.kind === 'delete' ? i.params : [];
        const ids = JSON.parse(String(blocks[0] ?? '[]')) as number[];
        const doc = this.store.db
          .prepare<[Value], { document_id: number }>('SELECT document_id FROM blocks WHERE id = ?')
          .get(ids[0] ?? null);
        return done(
          'record',
          null,
          `what the passages of ${doc ? this.document(doc.document_id, pages) : 'a retired document'} mention`,
          removed ? 'their mentions would have been put back' : 'their mentions would have been lifted again',
        );
      }
      case 'knowledge': {
        const k = this.store.db
          .prepare<[Value], { holder_id: number }>('SELECT holder_id FROM knowledge WHERE id = ?')
          .get(described.id ?? null);
        return done(
          'record',
          null,
          `what ${this.named(k?.holder_id ?? null, pages)} knows of a fact`,
          back('holder_id', (v) => `it would have gone back to ${this.named(v, pages)}`) ??
            'it would have gone back to its earlier fact',
        );
      }
      case 'image_lk': {
        const now = this.store.db
          .prepare<[Value, Value], { entity_id: number | null }>(
            'SELECT entity_id FROM image_lk WHERE wiki_id = ? AND lk_ref = ?',
          )
          .get(described.wiki_id ?? null, described.lk_ref ?? null);
        return done(
          'record',
          null,
          `the LegendKeeper image of ${this.named(now ? now.entity_id : (described.entity_id ?? null), pages)}`,
          back('entity_id', (v) => `it would have gone back to ${this.named(v, pages)}`) ??
            'it would have been undone',
        );
      }
      default:
        return done(
          'record',
          null,
          `a ${table.replace(/_/g, ' ')} record`,
          putBack ?? 'it would have been undone',
        );
    }
  }
}
