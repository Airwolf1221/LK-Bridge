/**
 * W3b (ADR 0114; W3 part 7): the live checks' findings, kept in `findings` (migration 0008).
 *
 * A check examines a set of records (its scope) and returns what it found in them, each with a `key` that is the same
 * every time the same thing is found. `reconcile` then raises what is new (never what the owner dismissed, never twice),
 * links every finding found to the revision whose checks found it, and resolves the open findings in the scope that
 * were not found again: that is how "a later revision resolves it". A revision whose checks found something stays
 * `applied`; it becomes `verified` once none of its findings is still open.
 */
import type { WikiStore } from '../store.js';
import { WikiError } from '../store.js';

/**
 * W4b.2 (ADR 0121): `sweep`, what a nightly sweep could not fix after one retry. W4c.1 (ADR 0122): `unlinked_name`, a
 * proper name the owner wrote and left unlinked (suggested, never blocked), listed for enrichment.
 */
export const FINDING_KINDS = [
  'lifespan',
  'prose',
  'deduction',
  'identity_copy',
  'sweep',
  'unlinked_name',
  // W4g (ADR 0136, migration 0022): escaped mention syntax stored in a block (FB-047); a one-at-a-time field holding
  // two values, or one value twice, over the same time (FB-048).
  'mention',
  'overlap',
  // W5b.2 (ADR 0141, migration 0026): two events that are likely one, never merged automatically.
  'same_event',
  // W5c.2 (ADR 0143, migration 0031): a map feature that disagrees with the facts (src/wiki/maps/findings.ts).
  'map',
  'sequence',
  'name',
  // FB-146 (issue #271, migration 0054): a passage or fact that still says what a correction replaced.
  'loose_end',
] as const;
/** W4e (ADR 0132): the reason an open finding on a retired document's block is resolved with. */
export const RETIRED_FINDING_REASON = 'document retired';

export type FindingKind = (typeof FINDING_KINDS)[number];
/** What a finding can be on (migration 0031's CHECK must admit each); W5c.2: `feature`, a map feature (`map_features`). */
export const FINDING_ITEM_KINDS = ['entity', 'fact', 'block', 'feature'] as const;
export type FindingItemKind = (typeof FINDING_ITEM_KINDS)[number];

/** What a check found, before it is stored. */
export interface Found {
  readonly kind: FindingKind;
  readonly key: string;
  /** The entity it is on (where it shows: the entity's findings, the agent's list). */
  readonly entity: number | null;
  readonly item: { readonly kind: FindingItemKind; readonly id: number } | null;
  /** One or two sentences, quoting what it found. */
  readonly text: string;
  readonly details?: Record<string, unknown>;
}

/** The records a check examined: open findings of these kinds about them, not found again, are resolved. */
export interface Scope {
  readonly kinds: readonly FindingKind[];
  /** `${item_kind}:${item_id}` of each record examined; for findings on an entity alone, `entity:${id}`. */
  readonly items: ReadonlySet<string>;
}

export interface FindingRow {
  readonly id: number;
  readonly uid: string;
  readonly wiki_id: number;
  readonly kind: FindingKind;
  readonly key: string;
  readonly entity_id: number | null;
  readonly item_kind: FindingItemKind | null;
  readonly item_id: number | null;
  readonly text: string;
  readonly details: string;
  readonly state: 'open' | 'resolved' | 'dismissed';
  readonly revision_id: number | null;
  readonly closed_rev: number | null;
  readonly reason: string | null;
  readonly created_at: number;
  readonly closed_at: number | null;
}

export interface Reconciled {
  /** Findings raised now. */
  readonly raised: FindingRow[];
  /** Findings already open that the checks found again. */
  readonly again: FindingRow[];
  /** Open findings in the scope the checks no longer find, now resolved. */
  readonly resolved: FindingRow[];
}

export class Findings {
  constructor(private readonly store: WikiStore) {}

  private get db() {
    return this.store.db;
  }

  finding(uid: string): FindingRow {
    const f = this.db.prepare<[string], FindingRow>('SELECT * FROM findings WHERE uid = ?').get(uid);
    if (!f) throw new WikiError('NOT_FOUND', `No finding ${uid}.`);
    return f;
  }

  /** Stores what checks over `scope` found, for revision `rev` (null: the import). */
  reconcile(wikiId: number, rev: number | null, scope: Scope, found: readonly Found[]): Reconciled {
    const raised: FindingRow[] = [];
    const again: FindingRow[] = [];
    const resolved: FindingRow[] = [];
    const now = this.store.now();
    const openByKey = this.db.prepare<[number, string], FindingRow>(
      "SELECT * FROM findings WHERE wiki_id = ? AND key = ? AND state = 'open'",
    );
    const dismissed = this.db.prepare<[number, string], { key: string }>(
      'SELECT key FROM finding_dismissals WHERE wiki_id = ? AND key = ?',
    );
    // W5b.2 (ADR 0141): a pair an agent found to be different events is never raised again, until the owner reopens it.
    let distinct: { get(w: number, k: string): unknown } | null = null;
    const isDistinct = (k: string) =>
      (distinct ??= this.db.prepare<[number, string], { key: string }>(
        'SELECT key FROM same_event_distinct WHERE wiki_id = ? AND key = ?',
      )).get(wikiId, k) !== undefined;
    const link = this.db.prepare(
      'INSERT OR IGNORE INTO finding_revisions (finding_id, revision_id) VALUES (?, ?)',
    );
    // W3b.1 (ADR 0116): a finding found again takes its new wording (a grouped finding's pages can change).
    const refresh = this.db.prepare<[string, string, number]>(
      'UPDATE findings SET text = ?, details = ? WHERE id = ?',
    );
    // W5b.3 (ADR 0144): an occasion found again stands on its first event now (the one it stood on may be merged away).
    const move = this.db.prepare<[number, number]>('UPDATE findings SET entity_id = ? WHERE id = ?');
    const seen = new Set<string>();
    for (const f of found) {
      if (seen.has(f.key)) continue;
      seen.add(f.key);
      const open = openByKey.get(wikiId, f.key);
      if (open) {
        const details = JSON.stringify(f.details ?? {});
        // An indirect recheck can revisit many unchanged documents. Keep their
        // keys seen for reconciliation, without crediting this revision (FB-084).
        if (
          f.kind === 'prose' &&
          open.text === f.text &&
          open.details === details &&
          open.entity_id === f.entity
        )
          continue;
        if (rev !== null) link.run(open.id, rev);
        if (open.text !== f.text || open.details !== details) refresh.run(f.text, details, open.id);
        // TOOL-8 (brief #341): a finding about a document or a passage moves with it (a document rehomed, or its page
        // merged), so the page that now holds it examines it, and resolves it once it is put right.
        const moves =
          f.entity !== null &&
          open.entity_id !== f.entity &&
          (f.kind === 'same_event' || f.details?.document !== undefined || open.item_kind === 'block');
        if (moves) move.run(f.entity, open.id);
        // The reply must use the refreshed wording and surviving occasion (FB-074).
        again.push({
          ...open,
          text: f.text,
          details,
          entity_id: moves ? f.entity : open.entity_id,
        });
        continue;
      }
      // TOOL-8 (brief #341): a check that leaves out what a dismissal covered raises what is left (`beyondDismissal`).
      if (dismissed.get(wikiId, f.key) && f.details?.beyondDismissal !== true) continue;
      if (f.kind === 'same_event' && isDistinct(f.key)) continue;
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO findings (uid, wiki_id, kind, key, entity_id, item_kind, item_id, text, details, revision_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            this.store.uid('fi'),
            wikiId,
            f.kind,
            f.key,
            f.entity,
            f.item?.kind ?? null,
            f.item?.id ?? null,
            f.text,
            JSON.stringify(f.details ?? {}),
            rev,
            now,
          ).lastInsertRowid,
      );
      if (rev !== null) link.run(id, rev);
      raised.push(this.db.prepare<[number], FindingRow>('SELECT * FROM findings WHERE id = ?').get(id)!);
    }
    // Open findings about the records examined that were not found again are resolved by this revision.
    if (scope.items.size && scope.kinds.length) {
      const byItem = this.db.prepare<[string, number], FindingRow>(
        `SELECT * FROM findings WHERE item_kind = ? AND item_id = ? AND state = 'open'`,
      );
      const byEntity = this.db.prepare<[number], FindingRow>(
        `SELECT * FROM findings WHERE entity_id = ? AND item_kind IS NULL AND state = 'open'`,
      );
      for (const it of scope.items) {
        const [kind, id] = it.split(':') as [string, string];
        const rows = kind === 'entity' ? byEntity.all(Number(id)) : byItem.all(kind, Number(id));
        for (const r of rows) {
          if (r.wiki_id !== wikiId || !scope.kinds.includes(r.kind) || seen.has(r.key)) continue;
          this.close(r, 'resolved', rev, null);
          resolved.push(r);
        }
      }
    }
    return { raised, again, resolved };
  }

  /**
   * ADR 0114, amended in W4c: resolves the open findings a re-check under a changed rule no longer finds (closed by no
   * revision, with `reason` saying why). Never dismissed: the same words found again later raise it again.
   */
  resolveNotFound(rows: readonly FindingRow[], found: ReadonlySet<string>, reason: string): FindingRow[] {
    const out: FindingRow[] = [];
    for (const r of rows) {
      if (r.state !== 'open' || found.has(r.key)) continue;
      this.close(r, 'resolved', null, reason);
      out.push(r);
    }
    return out;
  }

  /**
   * W4e (ADR 0132): resolves open findings by revision `rev` with `reason` (a retired document's blocks: "document
   * retired"). Never dismissed: a revert that restores the blocks checks them again and raises what still holds.
   */
  resolveFor(ids: readonly number[], rev: number, reason: string): void {
    const get = this.db.prepare<[number], FindingRow>(
      "SELECT * FROM findings WHERE id = ? AND state = 'open'",
    );
    for (const id of ids) {
      const r = get.get(id);
      if (r) this.close(r, 'resolved', rev, reason);
    }
  }

  /**
   * W4d.1 (ADR 0128, item 3; BR-020): the open findings of the revision checks' kinds that cite a fact (its uid in their
   * details), so a revision that retracts or changes the fact examines them again and resolves those that no longer hold.
   */
  openCiting(wikiId: number, factUids: readonly string[]): FindingRow[] {
    if (!factUids.length) return [];
    const q = this.db.prepare<[number, string], FindingRow>(
      `SELECT * FROM findings WHERE wiki_id = ? AND state = 'open' AND kind IN ('lifespan', 'prose', 'deduction')
          AND instr(details, ?) > 0`,
    );
    const out = new Map<number, FindingRow>();
    for (const u of factUids) for (const r of q.all(wikiId, `"${u}"`)) out.set(r.id, r);
    return [...out.values()];
  }

  /** Closes a finding, and verifies each revision none of whose findings is still open. */
  private close(
    f: FindingRow,
    state: 'resolved' | 'dismissed',
    rev: number | null,
    reason: string | null,
  ): void {
    this.db
      .prepare('UPDATE findings SET state = ?, closed_rev = ?, reason = ?, closed_at = ? WHERE id = ?')
      .run(state, rev, reason, this.store.now(), f.id);
    this.refreshRevisions(f.id, false);
  }

  refreshRevisions(id: number, reopening: boolean): void {
    for (const { revision_id } of this.db
      .prepare<[number], { revision_id: number }>(
        'SELECT revision_id FROM finding_revisions WHERE finding_id = ?',
      )
      .all(id))
      if (reopening)
        this.db
          .prepare("UPDATE revisions SET state='applied' WHERE id=? AND state='verified'")
          .run(revision_id);
      else this.verifyIfClear(revision_id);
  }

  /** A checked revision with no open finding is verified. */
  verifyIfClear(revisionId: number): boolean {
    const open = this.db
      .prepare<[number], { n: number }>(
        `SELECT COUNT(*) AS n FROM finding_revisions fr JOIN findings f ON f.id = fr.finding_id
          WHERE fr.revision_id = ? AND f.state = 'open'`,
      )
      .get(revisionId)!.n;
    if (open > 0) return false;
    return (
      this.db
        .prepare("UPDATE revisions SET state = 'verified' WHERE id = ? AND state = 'applied'")
        .run(revisionId).changes > 0
    );
  }

  /**
   * W4g.2 (ADR 0138, FB-053): an agent resolves a sweep finding, its own (what a nightly sweep could not fix), with a
   * reason and the revisions that put it right. Closed as resolved by the last of them; never dismissed (dismissing is
   * the owner's, and remembers the finding so it is never raised again). Any other kind resolves on its own when a
   * revision puts it right.
   */
  resolveSweep(wikiId: number, uid: string, reason: string, revisions: readonly number[]): FindingRow {
    const f = this.finding(uid);
    if (f.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No finding ${uid} in this wiki.`);
    if (f.kind !== 'sweep')
      throw new WikiError(
        'INVALID',
        `Finding ${uid} is a ${f.kind} finding: it resolves on its own when a revision puts it right, and only the owner dismisses one. An agent resolves only a sweep finding (its own).`,
      );
    if (f.state !== 'open') throw new WikiError('INVALID', `Finding ${uid} is already ${f.state}.`);
    if (!reason.trim()) throw new WikiError('INVALID', 'Say why the finding is resolved (reason).');
    this.close(f, 'resolved', revisions.at(-1) ?? null, reason.trim());
    return this.finding(uid);
  }

  /**
   * FB-146 (issue #271): an agent resolves a loose end that is right as it is, with the reason (“this is the date of the
   * rehearsal”). Its key (the passage or fact, the old value and its words) is remembered, so the same words are never
   * raised again for that value; once its words change, a later correction may raise it again.
   */
  resolveLooseEnd(wikiId: number, uid: string, reason: string): FindingRow {
    const f = this.finding(uid);
    if (f.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No finding ${uid} in this wiki.`);
    if (f.kind !== 'loose_end')
      throw new WikiError('INVALID', `Finding ${uid} is a ${f.kind} finding, not a loose_end one.`);
    if (f.state !== 'open') throw new WikiError('INVALID', `Finding ${uid} is already ${f.state}.`);
    if (!reason.trim()) throw new WikiError('INVALID', 'Say why its words are right as they are (reason).');
    this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT OR REPLACE INTO finding_dismissals (wiki_id, key, reason, dismissed_at) VALUES (?, ?, ?, ?)',
        )
        .run(wikiId, f.key, reason.trim(), this.store.now());
      this.close(f, 'resolved', null, reason.trim());
    })();
    return this.finding(uid);
  }

  /**
   * W5b.2 (ADR 0141): an agent resolves a `same_event` finding whose two events it found to be different, with the
   * reason (“different events: …”). The pair is remembered, so it is never raised again until the owner reopens it.
   * W5b.3 (ADR 0144): an occasion resolved so remembers every pair still to decide within it (its `pairs`), each under
   * the occasion: a later event on that day raises only its own new pairs.
   */
  resolveDifferent(wikiId: number, uid: string, reason: string, author: string): FindingRow {
    const f = this.finding(uid);
    if (f.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No finding ${uid} in this wiki.`);
    if (f.kind !== 'same_event')
      throw new WikiError('INVALID', `Finding ${uid} is a ${f.kind} finding, not a same_event one.`);
    if (f.state !== 'open') throw new WikiError('INVALID', `Finding ${uid} is already ${f.state}.`);
    const pairs = occasionPairs(f);
    this.db.transaction(() => {
      const now = this.store.now();
      if (pairs) {
        const put = this.db.prepare(
          `INSERT OR IGNORE INTO same_event_distinct (wiki_id, key, finding_id, reason, author, decided_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const [a, b] of pairs) put.run(wikiId, `same_event:${a}:${b}`, f.id, reason.trim(), author, now);
      } else
        this.db
          .prepare(
            `INSERT OR REPLACE INTO same_event_distinct (wiki_id, key, finding_id, reason, author, decided_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(wikiId, f.key, f.id, reason.trim(), author, now);
      this.close(f, 'resolved', null, reason.trim());
    })();
    return this.finding(uid);
  }

  /**
   * W5b.2 (ADR 0141): the owner reopens a pair an agent resolved as different events. The pair is forgotten and the
   * finding is open again; the caller checks the two events again, which resolves it if they are no longer alike.
   * W5b.3 (ADR 0144): an occasion's every pair it remembered is forgotten.
   */
  reopenDifferent(wikiId: number, uid: string): FindingRow {
    const f = this.finding(uid);
    if (f.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No finding ${uid} in this wiki.`);
    const d = this.db
      .prepare<[number, number], { key: string }>(
        'SELECT key FROM same_event_distinct WHERE wiki_id = ? AND finding_id = ? LIMIT 1',
      )
      .get(wikiId, f.id);
    if (f.kind !== 'same_event' || f.state !== 'resolved' || !d)
      throw new WikiError(
        'INVALID',
        `Finding ${uid} is not a pair or occasion resolved as different events: only such a pair can be reopened.`,
      );
    this.db.transaction(() => {
      this.db
        .prepare('DELETE FROM same_event_distinct WHERE wiki_id = ? AND finding_id = ?')
        .run(wikiId, f.id);
      this.db
        .prepare(
          "UPDATE findings SET state = 'open', closed_rev = NULL, reason = NULL, closed_at = NULL WHERE id = ?",
        )
        .run(f.id);
    })();
    return this.finding(uid);
  }

  /** W5b.2 (ADR 0141): who resolved a `same_event` finding as different events, and when (null: not such a pair). */
  different(f: FindingRow): { author: string; at: number } | null {
    if (f.kind !== 'same_event') return null;
    const d = this.db
      .prepare<[number, number], { author: string; decided_at: number }>(
        'SELECT author, decided_at FROM same_event_distinct WHERE wiki_id = ? AND finding_id = ? LIMIT 1',
      )
      .get(f.wiki_id, f.id);
    return d ? { author: d.author, at: d.decided_at } : null;
  }

  /** The owner dismisses a finding: closed, and its key remembered so it is never raised again in this wiki. */
  dismiss(wikiId: number, uid: string, reason = ''): FindingRow {
    const f = this.finding(uid);
    if (f.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No finding ${uid} in this wiki.`);
    if (f.state !== 'open') throw new WikiError('INVALID', `Finding ${uid} is already ${f.state}.`);
    this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT OR REPLACE INTO finding_dismissals (wiki_id, key, reason, dismissed_at) VALUES (?, ?, ?, ?)',
        )
        .run(wikiId, f.key, reason, this.store.now());
      this.close(f, 'dismissed', null, reason || null);
    })();
    return this.finding(uid);
  }

  /** Findings, newest first, by entity, kind, revision (the one whose checks found it) and state. */
  list(
    wikiId: number,
    o: {
      entity?: number;
      kind?: FindingKind;
      /** FB-146 (issue #272): every kind but this one (loose ends are not counted as needing the owner). */
      notKind?: FindingKind;
      revision?: number;
      state?: 'open' | 'resolved' | 'dismissed' | 'all';
      /** W5b.2 (ADR 0141): only the pairs resolved as different events (and still remembered). */
      different?: boolean;
      /** W5b.3 (ADR 0144): only `same_event` pairs, or only occasions. */
      group?: 'pairs' | 'occasions';
      offset?: number;
      limit?: number;
    } = {},
  ): { total: number; findings: FindingRow[] } {
    const where = ['f.wiki_id = ?'];
    const params: (string | number)[] = [wikiId];
    const state = o.state ?? 'open';
    if (state !== 'all') {
      where.push('f.state = ?');
      params.push(state);
    }
    if (o.entity !== undefined) {
      // TOOL-8 (brief #341): a person's findings include those on their lives.
      where.push('(f.entity_id = ? OR f.entity_id IN (SELECT id FROM entities WHERE person_id = ?))');
      params.push(o.entity, o.entity);
    }
    if (o.kind !== undefined) {
      where.push('f.kind = ?');
      params.push(o.kind);
    }
    if (o.notKind !== undefined) {
      where.push('f.kind <> ?');
      params.push(o.notKind);
    }
    if (o.different) {
      where.push('f.id IN (SELECT finding_id FROM same_event_distinct WHERE wiki_id = ?)');
      params.push(wikiId);
    }
    if (o.group) {
      where.push(
        `f.kind = 'same_event' AND json_extract(f.details, '$.occasion') ${o.group === 'occasions' ? '= 1' : 'IS NULL'}`,
      );
    }
    let from = 'findings f';
    if (o.revision !== undefined) {
      from = 'findings f JOIN finding_revisions fr ON fr.finding_id = f.id';
      where.push('fr.revision_id = ?');
      params.push(o.revision);
    }
    const sql = `FROM ${from} WHERE ${where.join(' AND ')}`;
    const total = this.db
      .prepare<(string | number)[], { n: number }>(`SELECT COUNT(*) AS n ${sql}`)
      .get(...params)!.n;
    const findings = this.db
      .prepare<(string | number)[], FindingRow>(`SELECT f.* ${sql} ORDER BY f.id DESC LIMIT ? OFFSET ?`)
      .all(...params, Math.min(Math.max(1, o.limit ?? 50), 500), Math.max(0, o.offset ?? 0));
    return { total, findings };
  }

  /** The findings a revision's checks found (open first). */
  ofRevision(revisionId: number): FindingRow[] {
    return this.db
      .prepare<[number], FindingRow>(
        `SELECT f.* FROM findings f JOIN finding_revisions fr ON fr.finding_id = f.id WHERE fr.revision_id = ?
          ORDER BY f.state = 'open' DESC, f.id`,
      )
      .all(revisionId);
  }
}

/** W5b.3 (ADR 0144): an occasion's pairs still to decide (each in uid order); null for a finding not an occasion. */
export function occasionPairs(f: FindingRow): (readonly [string, string])[] | null {
  if (f.kind !== 'same_event') return null;
  const d = JSON.parse(f.details) as { occasion?: boolean; pairs?: [string, string][] };
  return d.occasion ? (d.pairs ?? []) : null;
}
