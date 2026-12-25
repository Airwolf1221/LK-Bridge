/**
 * W3b (ADR 0114; W3 part 7): the live checks, run once per revision after its operations, inside the same transaction
 * (so a preview, which rolls back, shows what they would find).
 *
 * - a. Integrity refuses the revision: every reference from what it changed points to an entity, fact or document that
 *   exists and is not deleted, and nothing it deleted is still referred to. (Facts fitting their type's fields and value
 *   kinds, and dates existing in the current calendar, the store refuses as each record is written.)
 * - b. Life spans: a fact or event dated outside its subject's existence (before a birth, after a death; for a type with
 *   a lifecycle, before its founding or establishing event, after its dissolution), judged as the as-of rule does:
 *   certainly, possibly (with the reason), or unresolved (the bound is an open unresolved point). Never invented certainty.
 * - c. Prose against facts, clear claims only (W4d.2, ADR 0129: the owner's rule of 15 December 2026): a recognised
 *   value of a closed vocabulary (naming culture, race or species, life state) predicated of the clause's subject (a
 *   mention, or a name only it bears; never a possessive or a preposition's object), not negated, that its facts do not
 *   bear out at the clause's date (or, said of the beginning of a life, at its birth; a word putting it at another time
 *   the clause does not date: never compared; a fact only possibly holding then never contradicts); and a name the
 *   entity did not hold at the date its clause gives. Free text is never compared.
 * - d. Deductions: a necessary deduction one of whose sources changed (`stale`), and each passage showing it.
 *
 * The import's identity copies (e) were compared by the import and recorded through the same findings; the importer went
 * in W7a.3 (ADR 0145), and the findings it raised stay as they are.
 */
import { hasPreFoundingStages, PRE_FOUNDING_ROLES } from '../types.js';
import { describer, judge, judgeInterval, undatedContext } from '../asof.js';
import { describeDate, POS_MAX, POS_MIN, type DateSpec, type Range } from '../dates.js';
import { cleanTextDate } from '../written-dates.js';
import {
  mapRuns,
  MARKS,
  referencesOf,
  runsOf,
  type BlockContent,
  type Inline,
  type MentionMark,
} from '../content.js';
import {
  hasWikiTable,
  WikiError,
  type BlockState,
  type FactRow,
  type ItemKind,
  type WikiStore,
} from '../store.js';
import { RETIRED_FINDING_REASON, type Found, type FindingKind } from './findings.js';
import { nameOrder } from '../name-order.js';
import { insertedBy, listEntriesAddedBy, pageHoldings, strandedOn } from '../holdings.js';
import { OPEN_QUESTION } from '../question-state.js';
import { declarationsOf, retiredIn, type Declaration } from './retired.js';
import {
  bareName,
  foldTypography,
  isTitle,
  NameDictionary,
  nameContext,
  namesIn,
  normName,
  stripPossessive,
  TYPOGRAPHIC_CLASS,
  type NameContext,
  type NameHit,
  type NamedEntity,
} from './names.js';

// --------------------------------------------------------------------------------------------- what a revision changed

/** The person a life belongs to, or the entity itself (the identity a claim is about). */
function personOf(store: WikiStore, id: number): number {
  return store.entity(id).person_id ?? id;
}

/** The name a finding uses for an entity: a life goes by its person’s name (a life keeps the name it was made with). */
function whoIs(store: WikiStore, id: number): string {
  const e = store.entity(id);
  return e.person_id !== null ? store.entity(e.person_id).display_name : e.display_name;
}

export interface Changed {
  readonly kind: ItemKind;
  readonly id: number;
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown>;
}

/** The records a revision changed, once each (first before, last after). */
export function changedBy(store: WikiStore, revisionId: number): Changed[] {
  const out = new Map<string, Changed>();
  for (const c of store.db
    .prepare<[number], { item_kind: ItemKind; item_id: number; before: string | null; after: string }>(
      'SELECT item_kind, item_id, before, after FROM changes WHERE revision_id = ? ORDER BY id',
    )
    .all(revisionId)) {
    const k = `${c.item_kind}:${c.item_id}`;
    const prev = out.get(k);
    out.set(k, {
      kind: c.item_kind,
      id: c.item_id,
      before: prev ? prev.before : c.before ? (JSON.parse(c.before) as Record<string, unknown>) : null,
      after: JSON.parse(c.after) as Record<string, unknown>,
    });
  }
  return [...out.values()];
}

const isDeleted = (s: Record<string, unknown> | null) => s !== null && s.deleted === true;
const contentOf = (s: Record<string, unknown> | null) => (s ? JSON.stringify(s.content) : null);

/**
 * Blocks whose words changed (inserted, or edited), still there. W4e (ADR 0132): a block brought back (a revert of a
 * retirement or a deletion) counts too, so its findings are raised again where they still hold.
 */
export function proseChanged(changed: readonly Changed[]): Changed[] {
  return changed.filter(
    (c) =>
      c.kind === 'block' &&
      !isDeleted(c.after) &&
      (isDeleted(c.before) || contentOf(c.before) !== contentOf(c.after)),
  );
}

/** A block's content with each mention's target left out: what was written, whoever it now points at. */
const wordsOnly = (s: Record<string, unknown> | null) =>
  s
    ? JSON.stringify(s.content, (_k, v: unknown) => {
        if (v && typeof v === 'object' && (v as { type?: unknown }).type === 'mention') {
          const { entity: _e, ...rest } = v as Record<string, unknown>;
          return rest;
        }
        return v;
      })
    : null;

/**
 * W3b.2: blocks whose written words changed (inserted, or edited), still there. A block whose only change is where its
 * mentions point (re-pointed by a fold-in, a merge, a delete with a redirect or a rehome) is not changed prose.
 */
export function wordsChanged(changed: readonly Changed[]): Changed[] {
  return proseChanged(changed).filter((c) => wordsOnly(c.before) !== wordsOnly(c.after));
}

// ----------------------------------------------------------------------------------------------------- a. integrity

/**
 * Refuses the revision (INTEGRITY) when what it changed refers to something deleted, or what it deleted is still used.
 * WRITE-2: nothing live sits on a page that is deleted or merged away: a page this revision deleted holds no document,
 * open question, open unresolved point, tag, typed link or (unless merged, when they are read through the merge) list
 * entry; a document it wrote or a question it asked is on no deleted page; a document it brought back refers to nothing
 * deleted.
 */
export function checkIntegrity(store: WikiStore, changed: readonly Changed[], revisionId?: number): void {
  const db = store.db;
  const problems: string[] = [];
  const refsFrom = db.prepare<[string, number], { to_kind: string; to_id: number; rel: string }>(
    'SELECT to_kind, to_id, rel FROM refs WHERE from_kind = ? AND from_id = ?',
  );
  const refsTo = db.prepare<[string, number], { from_kind: string; from_id: number; rel: string }>(
    "SELECT from_kind, from_id, rel FROM refs WHERE to_kind = ? AND to_id = ? AND rel != 'source'",
  );
  const entity = db.prepare<
    [number],
    { uid: string; display_name: string; deleted: number; redirect_id: number | null }
  >('SELECT uid, display_name, deleted, redirect_id FROM entities WHERE id = ?');
  const fact = db.prepare<[number], { uid: string; deleted: number }>(
    'SELECT uid, deleted FROM facts WHERE id = ?',
  );
  const docOf = db.prepare<[number], { uid: string; name: string; deleted: number }>(
    'SELECT uid, name, deleted FROM documents WHERE id = ?',
  );
  const label = (kind: string, id: number) => `${kind} ${store.uidOf(kind as ItemKind, id)}`;
  // WRITE-4 (ADR 0169): on a revert, a problem the state being restored already had doesn't stop it (a folded page
  // keeps its own name; a deduction cites a source retracted before). Its record was gone then too.
  const goneThen = goneBeforeRevert(store, revisionId);
  const citedBefore = (before: Record<string, unknown>, factId: number) => {
    const uid = fact.get(factId)?.uid;
    return uid !== undefined && JSON.stringify(before).includes(`"${uid}"`);
  };
  const target = (kind: string, id: number): string | null => {
    if (kind === 'entity') {
      const e = entity.get(id);
      if (!e) return `an entity that does not exist`;
      if (!e.deleted) return null;
      if (e.redirect_id !== null) {
        const into = entity.get(e.redirect_id);
        return `${e.display_name} (${e.uid}), which was merged into ${into?.display_name ?? '?'} (${into?.uid ?? '?'}): refer to that instead`;
      }
      return `${e.display_name} (${e.uid}), which has been deleted`;
    }
    if (kind === 'fact') {
      const f = fact.get(id);
      if (!f) return 'a fact that does not exist';
      return f.deleted ? `fact ${f.uid}, which has been retracted` : null;
    }
    return null;
  };
  for (const c of changed) {
    if (c.kind !== 'block' && c.kind !== 'fact' && c.kind !== 'entity' && c.kind !== 'document') continue;
    if (c.kind === 'document' && !isDeleted(c.after)) {
      // WRITE-2: a document on a page that is gone; one brought back refers to nothing deleted.
      const d = store.document(c.id);
      const e = d.entity_id !== null ? entity.get(d.entity_id) : undefined;
      if (e?.deleted && !goneThen('entity', d.entity_id!))
        problems.push(`${label('document', c.id)} (“${d.name}”) is on ${target('entity', d.entity_id!)}.`);
      if (isDeleted(c.before))
        for (const b of db
          .prepare<[number], { id: number }>(
            'SELECT id FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY id',
          )
          .all(c.id))
          for (const r of refsFrom.all('block', b.id)) {
            const bad = target(r.to_kind, r.to_id);
            if (bad && !goneThen(r.to_kind, r.to_id))
              problems.push(`${label('block', b.id)} of the document brought back refers to ${bad}.`);
          }
      continue;
    }
    if (!isDeleted(c.after)) {
      if (c.kind === 'block' || c.kind === 'fact')
        for (const r of refsFrom.all(c.kind, c.id)) {
          const bad = target(r.to_kind, r.to_id);
          if (!bad) continue;
          // WRITE-5: only a new reference to a retracted fact is refused; one it already had (its source retracted
          // since) never holds up an edit. A finding names it instead (see checkDeductions).
          if (r.to_kind === 'fact' && c.before && !isDeleted(c.before) && citedBefore(c.before, r.to_id))
            continue;
          if (goneThen(r.to_kind, r.to_id)) continue;
          problems.push(`${label(c.kind, c.id)} refers to ${bad}.`);
        }
      if (c.kind === 'fact') {
        const f = store.fact(c.id);
        const s = entity.get(f.subject_id);
        if (s?.deleted && !goneThen('entity', f.subject_id))
          problems.push(`${label('fact', c.id)} is about ${target('entity', f.subject_id)}.`);
        if (
          f.document_id !== null &&
          docOf.get(f.document_id)?.deleted &&
          !goneThen('document', f.document_id)
        )
          problems.push(
            `${label('fact', c.id)} is owned by document ${docOf.get(f.document_id)!.uid}, which has been deleted.`,
          );
      }
      continue;
    }
    if (isDeleted(c.before)) continue;
    // Deleted by this revision: nothing still standing may refer to it.
    if (c.kind === 'entity' || c.kind === 'fact') {
      const users = refsTo.all(c.kind, c.id).slice(0, 5);
      if (c.kind === 'entity') {
        const e = entity.get(c.id);
        // WRITE-2: nothing live stays on it, merged or deleted.
        const left = strandedOn(
          pageHoldings(db, c.id),
          e?.redirect_id !== null && e?.redirect_id !== undefined,
        );
        if (left.length)
          problems.push(
            `${label('entity', c.id)} is deleted by this revision, but ${left.join(', ')} still sit on it.`,
          );
        if (e?.redirect_id !== null) continue;
      }
      for (const u of users)
        problems.push(
          `${label(c.kind, c.id)} is deleted by this revision, but ${label(u.from_kind, u.from_id)} still refers to it (${u.rel}).`,
        );
    } else if (c.kind === 'document') {
      const owned = db
        .prepare<[number], { uid: string }>(
          'SELECT uid FROM facts WHERE document_id = ? AND deleted = 0 LIMIT 5',
        )
        .all(c.id);
      for (const f of owned)
        problems.push(
          `${label('document', c.id)} is deleted by this revision, but it still owns fact ${f.uid}: retract the fact or rehome it.`,
        );
    }
  }
  // WRITE-2: a question, point, tag, typed link or list entry this revision made or put back, on a page that is gone.
  if (revisionId !== undefined) problems.push(...putOnGonePages(store, revisionId, target));
  if (problems.length)
    throw new WikiError(
      'INTEGRITY',
      `The live integrity check refused this revision; nothing was applied. ${problems.slice(0, 12).join(' ')}${problems.length > 12 ? ` (and ${problems.length - 12} more)` : ''}`,
      { problems },
    );
}

/**
 * WRITE-4 (ADR 0169): for a revert, whether a record was already deleted (or merged away, or retracted) in the state the
 * revert restores: as the last revision applied before the earliest one it reverts left it. Always false for any
 * other revision, and for a record that did not exist then.
 */
function goneBeforeRevert(
  store: WikiStore,
  revisionId: number | undefined,
): (kind: string, id: number) => boolean {
  if (revisionId === undefined) return () => false;
  const db = store.db;
  const rev = db
    .prepare<[number], { id: number; reverts: number | null }>(
      'SELECT id, reverts FROM revisions WHERE id = ?',
    )
    .get(revisionId);
  if (!rev || rev.reverts === null) return () => false;
  const seq = db
    .prepare<[number, number, number], { s: number | null }>(
      `SELECT MIN(application_seq) AS s FROM revisions
        WHERE id IN (SELECT target_id FROM revert_targets WHERE revision_id = ?) OR (id = ? AND NOT EXISTS
              (SELECT 1 FROM revert_targets WHERE revision_id = ?))`,
    )
    .get(rev.id, rev.reverts, rev.id)?.s;
  if (seq === null || seq === undefined) return () => false;
  const last = db.prepare<[string, number, number], { after: string }>(
    `SELECT c.after FROM changes c JOIN revisions r ON r.id = c.revision_id
      WHERE c.item_kind = ? AND c.item_id = ? AND r.application_seq < ?
      ORDER BY r.application_seq DESC, c.id DESC LIMIT 1`,
  );
  const seen = new Map<string, boolean>();
  return (kind, id) => {
    if (kind !== 'entity' && kind !== 'fact' && kind !== 'document' && kind !== 'block') return false;
    const key = `${kind}:${id}`;
    let gone = seen.get(key);
    if (gone === undefined) {
      const row = last.get(kind, id, seq);
      gone = row !== undefined && (JSON.parse(row.after) as { deleted?: boolean }).deleted === true;
      seen.set(key, gone);
    }
    return gone;
  };
}

/**
 * WRITE-2: what the revision made or put back (its recorded side effects and collection changes) that sits on a page
 * deleted or merged away: an open question or unresolved point, a tag, a typed link, a list entry (a merged page's are
 * read through the merge).
 */
function putOnGonePages(
  store: WikiStore,
  revisionId: number,
  target: (kind: string, id: number) => string | null,
): string[] {
  const db = store.db;
  const out: string[] = [];
  const gone = db.prepare<[number], { deleted: number; redirect_id: number | null }>(
    'SELECT deleted, redirect_id FROM entities WHERE id = ?',
  );
  const isGone = (id: unknown) => typeof id === 'number' && gone.get(id)?.deleted === 1;
  // Older schemas (the migration tests' databases) may lack some of these tables.
  const points = hasWikiTable(db, 'points');
  const questions = hasWikiTable(db, 'question_withdrawals');
  const effects = hasWikiTable(db, 'side_effects')
    ? db
        .prepare<[number], { do_stmt: string }>(
          'SELECT do_stmt FROM side_effects WHERE revision_id = ? ORDER BY seq',
        )
        .all(revisionId)
        .map((r) => JSON.parse(r.do_stmt) as { sql: string; params: (string | number | null)[] })
    : [];
  const made = (table: 'points' | 'questions') =>
    db
      .prepare<[number], { id: number }>(`SELECT id FROM ${table} WHERE created_rev = ?`)
      .all(revisionId)
      .map((r) => r.id);
  const pointIds = new Set<number>(points ? made('points') : []);
  const questionIds = new Set<number>(questions ? made('questions') : []);
  for (const e of effects) {
    if (points && e.sql.startsWith('UPDATE points ') && typeof e.params.at(-1) === 'number')
      pointIds.add(e.params.at(-1) as number);
    if (questions && e.sql.startsWith('DELETE FROM question_withdrawals') && typeof e.params[0] === 'number')
      questionIds.add(e.params[0]);
  }
  for (const id of pointIds) {
    const p = db
      .prepare<[number], { uid: string; entity_id: number; state: string }>(
        'SELECT uid, entity_id, state FROM points WHERE id = ?',
      )
      .get(id);
    if (p?.state === 'open' && isGone(p.entity_id))
      out.push(`Unresolved point ${p.uid} is on ${target('entity', p.entity_id)}.`);
  }
  for (const id of questionIds)
    for (const q of db
      .prepare<[number], { uid: string; item_id: number }>(
        `SELECT q.uid, i.item_id FROM questions q JOIN question_items i ON i.question_id = q.id AND i.item_kind = 'entity'
          WHERE q.id = ? AND ${OPEN_QUESTION}`,
      )
      .all(id))
      if (isGone(q.item_id)) out.push(`Question ${q.uid} is about ${target('entity', q.item_id)}.`);
  for (const t of insertedBy(db, revisionId, 'tags'))
    if (
      isGone(t.entity_id) &&
      db.prepare('SELECT 1 FROM tags WHERE entity_id = ? AND tag = ?').get(t.entity_id, t.tag)
    )
      out.push(`The tag ‘${String(t.tag)}’ is on ${target('entity', t.entity_id as number)}.`);
  for (const l of insertedBy(db, revisionId, 'links'))
    for (const end of [l.from_entity, l.to_entity])
      if (
        isGone(end) &&
        db
          .prepare(
            'SELECT 1 FROM links WHERE from_entity = ? AND rel = ? AND to_entity IS ? AND to_document IS ?',
          )
          .get(l.from_entity, l.rel, l.to_entity, l.to_document)
      )
        out.push(`A typed link (${String(l.rel)}) is on ${target('entity', end as number)}.`);
  for (const [collection, added] of listEntriesAddedBy(db, revisionId))
    for (const uid of added) {
      const e = db
        .prepare<[string], { id: number; deleted: number; redirect_id: number | null }>(
          'SELECT id, deleted, redirect_id FROM entities WHERE uid = ?',
        )
        .get(uid);
      const c = db
        .prepare<[number], { uid: string; title: string; deleted: number; items: string }>(
          'SELECT uid, title, deleted, items FROM collections WHERE id = ?',
        )
        .get(collection);
      if (e?.deleted && e.redirect_id === null && c && !c.deleted && c.items.includes(uid))
        out.push(`The list “${c.title}” (${c.uid}) has an entry for ${target('entity', e.id)}.`);
    }
  return [...new Set(out)];
}

// ------------------------------------------------------------------------------------------------- b. life spans

interface Bound {
  readonly range: Range;
  readonly fact: string;
  readonly date: string;
  /** The bound is unresolved: the open point its fact cites (W4c.6, ADR 0127). */
  readonly unresolved: string | null;
}

interface Existence {
  readonly begin: Bound | null;
  /** W4d.3 (ADR 0130): the last death without an end (a death with one is an episode, not the end of the life). */
  readonly end: Bound | null;
  /** W4d.3: deaths with an end (the resuscitation): dead from the one to the other. */
  readonly episodes?: readonly { readonly death: Bound; readonly back: Range; readonly backDate: string }[];
  /** An explicit conception or planning event may precede this founding. */
  readonly allowsPreFounding?: boolean;
  /** What begins and ends it, in words (“birth”, “death”; “founding”, “dissolution”). */
  readonly words: { begin: string; end: string };
}

const BEGIN_ROLES = new Set(['founded', 'established']);
const END_ROLES = new Set(['dissolved']);
const known = (r: Range) => r.lo !== POS_MIN && r.hi !== POS_MAX && r.lo !== POS_MAX && r.hi !== POS_MIN;

export class LifeSpans {
  private readonly cache = new Map<number, Existence | null>();
  constructor(
    private readonly store: WikiStore,
    private readonly wikiId: number,
  ) {}

  private say(d: string | null): string {
    if (!d) return 'an unknown date';
    const store = this.store;
    return describeDate(store.calendar(this.wikiId), JSON.parse(d) as DateSpec, (u) => {
      try {
        return store.entity(u).display_name;
      } catch {
        return u;
      }
    });
  }

  private bound(f: FactRow | undefined, range: Range | null): Bound | null {
    if (!f || !range || !known(range)) return null;
    let unresolved: string | null = null;
    // W4c.6 (ADR 0127): an unresolved fact cites its point.
    if (f.status === 'unresolved' && f.point_id !== null) {
      const p = this.store.point(f.point_id);
      if (p.state === 'open') unresolved = p.uid;
    }
    return { range, fact: f.uid, date: this.say(f.value_date ?? f.start_date), unresolved };
  }

  /** When an entity exists: a life's birth and death; a lifecycle type's founding (or establishing) and dissolution. */
  existence(entityId: number): Existence | null {
    if (this.cache.has(entityId)) return this.cache.get(entityId)!;
    const db = this.store.db;
    const e = this.store.entity(entityId);
    let out: Existence | null = null;
    const born = db
      .prepare<[number], FactRow>(
        "SELECT * FROM facts WHERE subject_id = ? AND property = 'born' AND deleted = 0 AND value_kind = 'date' ORDER BY value_lo LIMIT 1",
      )
      .get(entityId);
    const deaths = db
      .prepare<[number], FactRow>(
        "SELECT * FROM facts WHERE subject_id = ? AND property = 'died' AND deleted = 0 AND value_kind = 'date' ORDER BY value_hi DESC",
      )
      .all(entityId);
    // W4d.3 (ADR 0130): a death with an end (a resuscitation) is an episode; the life ends at the last death without one.
    const died = deaths.find((d) => d.end_date === null);
    const episodes = deaths
      .filter((d) => d.end_date !== null)
      .flatMap((d) => {
        const death = this.bound(d, { lo: d.value_lo!, hi: d.value_hi! });
        const back = { lo: d.end_lo, hi: d.end_hi };
        return death && known(back) ? [{ death, back, backDate: this.say(d.end_date) }] : [];
      });
    if (born || deaths.length) {
      out = {
        begin: this.bound(born, born ? { lo: born.value_lo!, hi: born.value_hi! } : null),
        end: this.bound(died, died ? { lo: died.value_lo!, hi: died.value_hi! } : null),
        ...(episodes.length ? { episodes } : {}),
        words: { begin: 'birth', end: 'death' },
      };
    } else {
      const def = this.store.typeDef(this.wikiId, e.type_key);
      if (def?.lifecycle?.length) {
        // The events in which it takes a lifecycle role, with their dates.
        const stages = db
          .prepare<[number], { role: string | null; date: FactRow | undefined; dateId: number | null }>(
            `SELECT p.role AS role, d.id AS dateId FROM facts p
               LEFT JOIN facts d ON d.subject_id = p.subject_id AND d.property = 'date' AND d.deleted = 0
              WHERE p.property = 'participant' AND p.value_entity = ? AND p.deleted = 0 AND p.role IS NOT NULL`,
          )
          .all(entityId);
        let begin: Bound | null = null;
        let end: Bound | null = null;
        for (const s of stages) {
          if (s.dateId === null || !s.role) continue;
          const d = this.store.fact(s.dateId);
          if (d.value_lo === null || d.value_hi === null) continue;
          const r = { lo: d.value_lo, hi: d.value_hi };
          if (BEGIN_ROLES.has(s.role) && (!begin || r.lo < begin.range.lo)) begin = this.bound(d, r);
          if (END_ROLES.has(s.role) && (!end || r.hi > end.range.hi)) end = this.bound(d, r);
        }
        if (begin || end)
          out = {
            begin,
            end,
            allowsPreFounding: hasPreFoundingStages(e.type_key),
            words: { begin: 'founding', end: 'dissolution' },
          };
      }
    }
    this.cache.set(entityId, out);
    return out;
  }

  /** Whether a moment `x` (when something begins) lies outside an existence. */
  static judge(
    x: Range,
    ex: Existence,
  ): {
    side: 'before' | 'after' | 'during';
    truth: 'false' | 'possibly' | 'unresolved';
    bound: Bound;
    back?: string;
  } | null {
    if (!known(x)) return null;
    const res = (side: 'before' | 'after' | 'during', certain: boolean, bound: Bound) => ({
      side,
      truth: bound.unresolved
        ? ('unresolved' as const)
        : certain
          ? ('false' as const)
          : ('possibly' as const),
      bound,
    });
    if (ex.end) {
      if (x.lo >= ex.end.range.hi) return res('after', true, ex.end);
      if (x.hi > ex.end.range.hi) return res('after', false, ex.end);
    }
    if (ex.begin) {
      if (x.hi <= ex.begin.range.lo) return res('before', true, ex.begin);
      if (x.lo < ex.begin.range.lo) return res('before', false, ex.begin);
    }
    // W4d.3: within a death that ended (between the death and the resuscitation), only when certainly so.
    for (const ep of ex.episodes ?? [])
      if (x.lo >= ep.death.range.hi && x.hi <= ep.back.lo)
        return { ...res('during', true, ep.death), back: ep.backDate };
    return null;
  }
}

const SKIP_LIFESPAN = new Set(['born', 'died', 'date']);

/** W4d.3 (ADR 0130): the role of a name given retrospectively (dated from when it came into use; never lived under). */
export const RETROSPECTIVE = 'retrospective';

/** b. Facts and events dated outside their subject's existence, among the facts in scope. */
export function checkLifeSpans(
  store: WikiStore,
  wikiId: number,
  changed: readonly Changed[],
  /** W4d.1 (ADR 0128, item 3): facts to examine again besides those changed (the items of findings citing them). */
  extra: readonly number[] = [],
): { found: Found[]; examined: Set<string> } {
  const db = store.db;
  const spans = new LifeSpans(store, wikiId);
  const examined = new Set<string>();
  const facts = new Set<number>(extra);
  const subjects = new Set<number>();
  const events = new Set<number>();
  for (const c of changed) {
    if (c.kind !== 'fact') continue;
    examined.add(`fact:${c.id}`);
    const f = store.fact(c.id);
    // W4d.1 (ADR 0128, item 3; BR-020): a birth or death retracted (or an event's date) moves the bound as much as one
    // set: its subject's facts are examined again, so the findings it raised resolve.
    if (f.property === 'born' || f.property === 'died') subjects.add(f.subject_id);
    if (f.property === 'date') events.add(f.subject_id);
    const was = c.before as { property?: string; subject?: string } | null;
    if (was && (was.property === 'born' || was.property === 'died') && was.subject)
      try {
        subjects.add(store.entity(was.subject).id);
      } catch {
        // its subject is gone: nothing of it to examine
      }
    // TOOL-8 (brief #341): a founding or dissolution moves its subject's bound, retracted as much as set: the early
    // `continue` for a deleted fact must not skip the subject it bounded.
    if (
      f.property === 'participant' &&
      f.role &&
      (BEGIN_ROLES.has(f.role) || END_ROLES.has(f.role)) &&
      f.value_entity
    )
      subjects.add(f.value_entity);
    if (f.deleted) continue;
    facts.add(f.id);
  }
  // A bound moved: every dated fact of that subject, and every event it takes part in, is examined again.
  for (const s of subjects) {
    for (const { id } of db
      .prepare<[number], { id: number }>('SELECT id FROM facts WHERE subject_id = ? AND deleted = 0')
      .all(s))
      facts.add(id);
    for (const { id } of db
      .prepare<[number], { id: number }>(
        "SELECT id FROM facts WHERE property = 'participant' AND value_entity = ? AND deleted = 0",
      )
      .all(s))
      facts.add(id);
  }
  for (const ev of events)
    for (const { id } of db
      .prepare<[number], { id: number }>(
        "SELECT id FROM facts WHERE subject_id = ? AND property = 'participant' AND deleted = 0",
      )
      .all(ev))
      facts.add(id);
  const found: Found[] = [];
  const name = (id: number) => whoIs(store, id);
  // W7a.4 (ADR 0145, gap 2): the lives whose births and deaths are compared with each other and with the events of them.
  const lives = new Set<number>(subjects);
  for (const id of facts) {
    const f = store.fact(id);
    if (f.deleted) continue;
    if (f.property === 'born' || f.property === 'died') lives.add(f.subject_id);
    if (f.property === 'participant' && (f.role === 'born' || f.role === 'died') && f.value_entity !== null)
      lives.add(f.value_entity);
  }
  const bd = checkBirthsAndDeaths(store, wikiId, lives);
  found.push(...bd.found);
  for (const k of bd.examined) examined.add(k);
  for (const id of facts) {
    examined.add(`fact:${id}`);
    const f = store.fact(id);
    if (f.deleted || SKIP_LIFESPAN.has(f.property)) continue;
    // An event's participant: the event's date against the participant's existence.
    if (f.property === 'participant' && f.value_entity !== null) {
      if (
        f.role &&
        (BEGIN_ROLES.has(f.role) || END_ROLES.has(f.role) || f.role === 'born' || f.role === 'died')
      )
        continue;
      const date = db
        .prepare<[number], FactRow>(
          "SELECT * FROM facts WHERE subject_id = ? AND property = 'date' AND deleted = 0 AND value_lo IS NOT NULL LIMIT 1",
        )
        .get(f.subject_id);
      const ex = spans.existence(f.value_entity);
      if (!date || !ex) continue;
      // W4h (ADR 0147, FB-061): a participation with its own start or end is judged by those (“kingdom from 4A 30”,
      // the day it was founded), not by the event's whole span; without them, by the event's span.
      const own = participation(f, { lo: date.value_lo!, hi: date.value_hi! });
      const j = LifeSpans.judge(own.range, ex);
      if (!j) continue;
      if (
        j.side === 'before' &&
        ex.allowsPreFounding &&
        f.role !== null &&
        PRE_FOUNDING_ROLES.includes(f.role)
      )
        continue;
      // TOOL-7 (rule 7): a funeral, burial, memorial, trial of the dead or resurrection may include the dead.
      if (j.side !== 'before' && forTheDead(store, f)) continue;
      const word = j.side === 'before' ? ex.words.begin : ex.words.end;
      const when =
        j.side === 'during'
          ? `while ${name(f.value_entity)} was dead (died ${j.bound.date}, resuscitated ${j.back})`
          : `${j.side} ${name(f.value_entity)}’s ${word} (${j.bound.date})`;
      found.push({
        kind: 'lifespan',
        key: `lifespan:${f.uid}:${j.side}`,
        entity: f.value_entity,
        item: { kind: 'fact', id: f.id },
        text: `${name(f.value_entity)} takes part in ${name(f.subject_id)} (${own.own ? participationSays(store, wikiId, f) : spansSay(store, wikiId, date.value_date)}), ${truthWords(j.truth)} ${when}.${j.bound.unresolved ? ` That date is unresolved (${j.bound.unresolved}).` : ''}`,
        details: {
          truth: j.truth,
          side: j.side,
          fact: f.uid,
          bound: j.bound.fact,
          event: store.uidOf('entity', f.subject_id),
        },
      });
      continue;
    }
    if (f.start_lo === POS_MIN || f.start_date === null) continue;
    // W4d.3 (ADR 0130, BR-022): a retrospective name is given later, by others: never a name begun after a death.
    if (f.property === 'name' && f.role === RETROSPECTIVE) continue;
    const ex = spans.existence(f.subject_id);
    if (!ex) continue;
    const j = LifeSpans.judge({ lo: f.start_lo, hi: f.start_hi }, ex);
    if (!j) continue;
    const word = j.side === 'before' ? ex.words.begin : ex.words.end;
    const when =
      j.side === 'during'
        ? `while dead (died ${j.bound.date}, resuscitated ${j.back})`
        : `${j.side} ${word} (${j.bound.date})`;
    found.push({
      kind: 'lifespan',
      key: `lifespan:${f.uid}:${j.side}`,
      entity: f.subject_id,
      item: { kind: 'fact', id: f.id },
      text: `${name(f.subject_id)}’s ${f.property} (from ${spansSay(store, wikiId, f.start_date)}) begins ${truthWords(j.truth)} ${when}.${j.bound.unresolved ? ` That date is unresolved (${j.bound.unresolved}).` : ''}`,
      details: { truth: j.truth, side: j.side, fact: f.uid, bound: j.bound.fact },
    });
  }
  return { found, examined };
}

/**
 * TOOL-7 (rule 7): the words of an event held for the dead: a funeral, a burial, a memorial, a trial of the dead, a
 * resurrection. Read in the event's category, its name and the participant's role.
 */
const FOR_THE_DEAD =
  /\b(?:funeral|funerals|funerary|burial|burials|buried|interment|entombment|entombed|obsequies|exequies|requiem|mourning|memorial|memorials|commemoration|commemorated|remembrance|cremation|cremated|pyre|lying in state|deceased|resurrection|resurrected|resurrecting|raising of the dead|revived|reanimation|reanimated|necromancy|posthumous|posthumously)\b/u;
const TRIAL_OF_THE_DEAD =
  /\b(?:trial|tribunal|judgement|judgment)\b.*\b(?:dead|corpse|cadaver|posthumous)\b/u;
function forTheDead(store: WikiStore, f: FactRow): boolean {
  const category =
    store.db
      .prepare<[number], { v: string | null }>(
        "SELECT value_text AS v FROM facts WHERE subject_id = ? AND property = 'category' AND deleted = 0 ORDER BY id DESC LIMIT 1",
      )
      .get(f.subject_id)?.v ?? '';
  return [category, store.entity(f.subject_id).display_name, f.role ?? ''].some((words) => {
    const w = words.toLowerCase().replace(/[_-]+/gu, ' ');
    return FOR_THE_DEAD.test(w) || TRIAL_OF_THE_DEAD.test(w);
  });
}

const overlap = (a: Range, b: Range) => a.lo < b.hi && b.lo < a.hi;
const rangeOf = (f: FactRow): Range | null =>
  f.value_lo === null || f.value_hi === null || !known({ lo: f.value_lo, hi: f.value_hi })
    ? null
    : { lo: f.value_lo, hi: f.value_hi };

/**
 * W7a.4 (ADR 0145, decision 5, gap 2; ported from the old consistency engine): a life's births and deaths, which the
 * life-span check takes as its bounds and so never judges. Raised (kind `lifespan`, on the fact):
 *
 * - a birth certainly after one of its deaths;
 * - a second birth, or a second death that ends the life (one with no resuscitation), that cannot be the same date as
 *   the first (two facts in one contest are the contest's, already before the owner);
 * - an event in which the life takes part as `born` (or `died`) dated where none of its births (deaths) can be.
 */
export function checkBirthsAndDeaths(
  store: WikiStore,
  wikiId: number,
  lives: ReadonlySet<number>,
): { found: Found[]; examined: Set<string> } {
  const db = store.db;
  const found: Found[] = [];
  const examined = new Set<string>();
  const name = (id: number) => whoIs(store, id);
  const say = (f: FactRow) => `${spansSay(store, wikiId, f.value_date)} (${f.uid})`;
  const ofLife = db.prepare<[number], FactRow>(
    "SELECT * FROM facts WHERE subject_id = ? AND property IN ('born', 'died') AND deleted = 0 ORDER BY value_lo, id",
  );
  const roles = db.prepare<[number], FactRow>(
    "SELECT * FROM facts WHERE property = 'participant' AND value_entity = ? AND role IN ('born', 'died') AND deleted = 0",
  );
  const dateOf = db.prepare<[number], FactRow>(
    "SELECT * FROM facts WHERE subject_id = ? AND property = 'date' AND deleted = 0 AND value_lo IS NOT NULL LIMIT 1",
  );
  for (const life of lives) {
    const all = ofLife.all(life);
    for (const f of all) examined.add(`fact:${f.id}`);
    const births = all.filter((f) => f.property === 'born' && rangeOf(f));
    const deaths = all.filter((f) => f.property === 'died' && rangeOf(f));
    for (const b of births) {
      const d = deaths.find((x) => rangeOf(b)!.lo >= rangeOf(x)!.hi);
      if (!d) continue;
      found.push({
        kind: 'lifespan',
        key: `lifespan:${b.uid}:after-death`,
        entity: life,
        item: { kind: 'fact', id: b.id },
        text: `${name(life)} is born ${say(b)}, certainly after ${name(life)}’s death ${say(d)}.`,
        details: { truth: 'false', side: 'after', fact: b.uid, bound: d.uid },
      });
    }
    const second = (list: readonly FactRow[], what: 'birth' | 'death') => {
      const first = list[0];
      if (!first) return;
      for (const f of list.slice(1)) {
        if (overlap(rangeOf(first)!, rangeOf(f)!)) continue;
        if (f.contest_id !== null && f.contest_id === first.contest_id) continue;
        found.push({
          kind: 'lifespan',
          key: `lifespan:${f.uid}:second-${what}`,
          entity: life,
          item: { kind: 'fact', id: f.id },
          text: `${name(life)} has two ${what}s that cannot be one date: ${say(first)} and ${say(f)}. One life is born once and dies once (a death with a resuscitation aside): retract one, or contest them.`,
          details: { truth: 'false', side: what, fact: f.uid, bound: first.uid },
        });
      }
    };
    second(births, 'birth');
    second(
      deaths.filter((d) => d.end_date === null),
      'death',
    );
    for (const p of roles.all(life)) {
      examined.add(`fact:${p.id}`);
      const date = dateOf.get(p.subject_id);
      const own = p.role === 'born' ? births : deaths;
      if (!date || !own.length) continue;
      const r = participation(p, { lo: date.value_lo!, hi: date.value_hi! }).range;
      if (!known(r) || own.some((f) => overlap(rangeOf(f)!, r))) continue;
      const what = p.role === 'born' ? 'birth' : 'death';
      found.push({
        kind: 'lifespan',
        key: `lifespan:${p.uid}:${what}-event`,
        entity: life,
        item: { kind: 'fact', id: p.id },
        text: `${name(p.subject_id)} is ${name(life)}’s ${what} (${spansSay(store, wikiId, date.value_date)}), but ${name(life)}’s ${what} is ${own.map(say).join(' or ')}.`,
        details: {
          truth: 'false',
          side: what,
          fact: p.uid,
          bound: own[0]!.uid,
          event: store.uidOf('entity', p.subject_id),
        },
      });
    }
  }
  return { found, examined };
}

/**
 * W4h (ADR 0147, FB-061): when a participant takes part: the participant fact's own start and end where it gives them
 * (a known date, not an open end), the event's span for the rest.
 */
export function participation(f: FactRow, event: Range): { range: Range; own: boolean } {
  const start = f.start_date !== null && f.start_lo !== POS_MIN && f.start_lo !== POS_MAX;
  const end = f.end_date !== null && f.end_hi !== POS_MAX && f.end_hi !== POS_MIN;
  if (!start && !end) return { range: event, own: false };
  const lo = start ? f.start_lo : event.lo;
  const hi = end ? f.end_hi : event.hi;
  return { range: { lo, hi: Math.max(lo, hi) }, own: true };
}

function participationSays(store: WikiStore, wikiId: number, f: FactRow): string {
  const from = f.start_date !== null && f.start_lo !== POS_MIN ? spansSay(store, wikiId, f.start_date) : null;
  const to = f.end_date !== null && f.end_hi !== POS_MAX ? spansSay(store, wikiId, f.end_date) : null;
  return from && to ? `from ${from} to ${to}` : from ? `from ${from}` : `until ${to}`;
}

const truthWords = (t: 'false' | 'possibly' | 'unresolved') =>
  t === 'false' ? 'certainly' : t === 'possibly' ? 'possibly' : 'perhaps (unresolved)';
function spansSay(store: WikiStore, wikiId: number, d: string | null): string {
  if (!d) return 'an unknown date';
  return describeDate(store.calendar(wikiId), JSON.parse(d) as DateSpec, (u) => {
    try {
      return store.entity(u).display_name;
    } catch {
      return u;
    }
  });
}

// --------------------------------------------------------------------------------------------- c. prose against facts

/** The identity properties whose values make the closed vocabularies (naming culture, race or species, life state). */
export const IDENTITY_PROPERTIES = ['culture', 'species', 'life_state'] as const;
const PROPERTY_WORDS: Record<string, string> = {
  culture: 'naming culture',
  species: 'race',
  life_state: 'life state',
};
/** FB-097: only these precise race facts license a broader word in prose. Keep punctuation in the lookup. */
const BROADER_RACE_NAMES = new Map([['dragon', 'True Dragon (Lung)']]);
const APPROVED_PRECISE_RACES = new Set(BROADER_RACE_NAMES.values());
/** Built-in aliases of life states (the vocabulary's own values come from the facts). */
const LIFE_ALIASES: Record<string, string[]> = {
  deceased: ['dead', 'deceased'],
  dead: ['dead', 'deceased'],
};
/**
 * W4d.2 (ADR 0129, item 8; BR-026): ordinary words that are never a life-state assertion (“living aboard”, “remained
 * alive”), whatever the facts' values say.
 */
const ORDINARY = new Set(['alive', 'living', 'live', 'lived', 'lives', 'life', 'awake', 'well']);

/**
 * W4d.2 (ADR 0129, item 8): free text is never compared mechanically. A value is a recognised vocabulary value when an
 * entity stands for it (a culture's or a species' entity, by name or alias), or when it is a short proper term: one to
 * three capitalised words, letters only (“Foxian”, “Moon Elf”, “Menkheti”). “Alive at 5A 931; nine-tailed Kitsune; …”
 * is not one, and nothing in the prose is compared with it.
 */
export function recognisedValue(value: string): boolean {
  const v = value.trim();
  if (!/^\p{Lu}[\p{L}\p{M}'’‐-]*(?:\s+\p{Lu}[\p{L}\p{M}'’‐-]*){0,2}$/u.test(v)) return false;
  return !v.split(/\s+/u).some((w) => ORDINARY.has(normName(w)));
}
/** Words beside a value that make it about something other than the entity's identity (“Khayali heritage”). */
const HEDGES = new Set(
  (
    'heritage descent ancestry ancestral origin origins blood lineage roots style styled fashion custom customs ' +
    'tradition traditions dress cuisine language tongue script dialect half part quarter mixed influence influenced ' +
    'manner manners rite rites law laws name names named naming fashioned inspired born-of'
  ).split(' '),
);

export interface Vocabulary {
  /** normalised phrase → the properties and values it stands for. */
  readonly phrases: Map<string, { property: string; value: string }[]>;
  readonly longest: number;
  /** Race words supplied only by a broader-name approval, with no matching ordinary race value. */
  readonly impliedRaceWords: ReadonlySet<string>;
  /**
   * W3b.2: entity id → the values it stands for: an entity whose name or alias is a value, in the singular or the plural
   * (“Humans” for Human). A mention of it is that value, not a reference to a subject.
   */
  readonly entities: Map<number, { property: string; value: string }[]>;
}

/**
 * FB-138: a written race whose last whole word or words are the recorded race, singular and plural equal, names that
 * race or a kind of it (“a Wishmaker Genie” for a recorded Genie: the race fact names the parent race). Never the
 * reverse: a recorded subrace is not borne out by its parent race in prose.
 */
export function endsWithRace(written: string, recorded: string): boolean {
  const words = normName(written).split(' ');
  const race = normName(recorded);
  const n = race.split(' ').length;
  if (!race || words.length < n) return false;
  const tail = words.slice(-n).join(' ');
  return (
    numberForms(tail).some((f) => normName(f) === race) ||
    numberForms(recorded).some((f) => normName(f) === tail)
  );
}

/** Types whose entities never stand for a vocabulary value (a person, a life, a picture, a pairing, an event). */
const NOT_VOCABULARY = new Set(['character', 'incarnation', 'image', 'relationship', 'event']);

/** A value's singular and plural forms (its last word changed): “Human” ↔ “Humans”, “Moon Elf” ↔ “Moon Elves”. */
export function numberForms(value: string): string[] {
  const m = /^(.*?)(\p{L}+)$/u.exec(value.trim());
  if (!m) return [value];
  const [, head, w] = m as unknown as [string, string, string];
  const lw = w.toLowerCase();
  const out = new Set<string>([w]);
  // Plurals.
  if (/[^aeiou]y$/u.test(lw)) out.add(`${w.slice(0, -1)}ies`);
  if (/(?:s|x|z|ch|sh)$/u.test(lw)) out.add(`${w}es`);
  if (/man$/u.test(lw)) out.add(`${w.slice(0, -3)}men`);
  if (/(?:[^f]f|fe)$/u.test(lw)) out.add(`${w.replace(/fe?$/iu, '')}ves`);
  out.add(`${w}s`);
  // Singulars.
  if (/ies$/u.test(lw)) out.add(`${w.slice(0, -3)}y`);
  if (/men$/u.test(lw)) out.add(`${w.slice(0, -3)}man`);
  if (/ves$/u.test(lw)) {
    out.add(`${w.slice(0, -3)}f`);
    out.add(`${w.slice(0, -3)}fe`);
  }
  if (/(?:s|x|z|ch|sh)es$/u.test(lw)) out.add(w.slice(0, -2));
  if (/[^s]s$/u.test(lw)) out.add(w.slice(0, -1));
  return [...out].map((x) => `${head}${x}`);
}

/**
 * The closed vocabularies, cached per store and wiki behind the version migration 0048 maintains
 * (performance review, finding 1; ADR 0096's stamp pattern). The version moves only when one of
 * the vocabulary's true inputs moves - a fact of one of the properties it or the name dictionary
 * reads, or one of the entity columns those reads use - so a prose-only revision reuses the cached
 * vocabulary instead of rebuilding the whole identity vocabulary inside its apply transaction.
 * The dictionary argument only ever reads the same state the version stamps, so a vocabulary built
 * with one dictionary instance serves any other.
 */
interface VocabularyEntry {
  version: number;
  vocab: Vocabulary;
  ticket: number | null;
}
const vocabularyCache = new WeakMap<WikiStore, Map<number, VocabularyEntry>>();
let nextTicket = 0;

/** The closed vocabularies: every value in use for the identity properties, and their aliases. */
export function vocabulary(
  store: WikiStore,
  wikiId: number,
  dict: NameDictionary = new NameDictionary(store.db, wikiId),
): Vocabulary {
  // A database built by hand at an older migration has no version table (and no triggers moving
  // it): build afresh each time, as before the caching.
  if (!hasWikiTable(store.db, 'vocabulary_versions')) return buildVocabulary(store, wikiId, dict);
  const version =
    store.db
      .prepare<[number], { version: number }>('SELECT version FROM vocabulary_versions WHERE wiki_id = ?')
      .get(wikiId)?.version ?? 0;
  let byWiki = vocabularyCache.get(store);
  const hit = byWiki?.get(wikiId);
  if (hit?.version === version && hit.ticket === null) return hit.vocab;

  // A preview or failed apply can roll its version back, then a different edit can reuse it.
  // Keep a connection-local ticket in SQLite's transaction (including nested savepoints).
  // The JS counter never rolls back. Recreate the table if its creation rolled back too.
  const db = store.db;
  if (db.inTransaction && db.readonly) return buildVocabulary(store, wikiId, dict);
  if (db.inTransaction || hit?.ticket != null) {
    db.prepare(
      'CREATE TEMP TABLE IF NOT EXISTS vocabulary_tickets (wiki_id INTEGER PRIMARY KEY, ticket INTEGER NOT NULL) WITHOUT ROWID',
    ).run();
    if (
      hit?.version === version &&
      db
        .prepare('SELECT 1 FROM temp.vocabulary_tickets WHERE wiki_id = ? AND ticket = ?')
        .get(wikiId, hit.ticket)
    ) {
      if (!db.inTransaction) hit.ticket = null;
      return hit.vocab;
    }
  }
  const vocab = buildVocabulary(store, wikiId, dict);
  const ticket = db.inTransaction ? ++nextTicket : null;
  if (ticket !== null)
    db.prepare('INSERT OR REPLACE INTO temp.vocabulary_tickets VALUES (?, ?)').run(wikiId, ticket);
  if (!byWiki) vocabularyCache.set(store, (byWiki = new Map<number, VocabularyEntry>()));
  byWiki.set(wikiId, { version, vocab, ticket });
  return vocab;
}

/**
 * The aliases of the entities named by each of these values (a name fact whose text is the value exactly, as stored),
 * read in one query (PERF-1): value → aliases, in the order a query for that value alone returns them. Deleted facts and
 * entities are left out. A value naming nothing has no entry.
 */
export type AliasReader = (
  store: WikiStore,
  wikiId: number,
  values: readonly string[],
) => ReadonlyMap<string, readonly string[]>;

export const aliasesByValue: AliasReader = (store, wikiId, values) => {
  const out = new Map<string, string[]>();
  if (!values.length) return out;
  // From the alias facts (far fewer than the name facts) to their entities' names by subject, so that no name fact is
  // scanned (CROSS JOIN keeps that order). The ORDER BY is the order the per-value query returned: its name facts by
  // `facts_when` (start_lo, end_hi, then id), each name's aliases by id.
  for (const { name, alias } of store.db
    .prepare<[number, number, string], { name: string; alias: string }>(
      `SELECT n.value_text AS name, a.value_text AS alias
         FROM facts a CROSS JOIN facts n ON n.subject_id = a.subject_id AND n.property = 'name' AND n.deleted = 0
         JOIN entities e ON e.id = n.subject_id AND e.deleted = 0
        WHERE a.wiki_id = ? AND a.property = 'alias' AND a.deleted = 0 AND a.value_text IS NOT NULL
          AND n.wiki_id = ? AND n.value_text IN (SELECT value FROM json_each(?))
        ORDER BY n.start_lo, n.end_hi, n.id, a.id`,
    )
    .all(wikiId, wikiId, JSON.stringify([...new Set(values)]))) {
    const list = out.get(name);
    if (list) list.push(alias);
    else out.set(name, [alias]);
  }
  return out;
};

/**
 * The closed vocabularies, built afresh. PERF-1: every field's values are gathered first and their aliases read in one
 * query (`aliases`), instead of one scan of every name fact per value; the phrases are then added in the same order as
 * before. `aliases` is replaceable only so that a test can compare the result with the per-value reads.
 */
export function buildVocabulary(
  store: WikiStore,
  wikiId: number,
  dict: NameDictionary,
  aliases: AliasReader = aliasesByValue,
): Vocabulary {
  const db = store.db;
  const phrases = new Map<string, { property: string; value: string }[]>();
  const add = (phrase: string, property: string, value: string) => {
    const n = normName(phrase);
    if (n.length < 3 || n.split(' ').some((w) => ORDINARY.has(w))) return;
    const list = phrases.get(n) ?? [];
    if (!list.some((x) => x.property === property && normName(x.value) === normName(value)))
      list.push({ property, value });
    phrases.set(n, list);
  };
  const approvedRaceWords = new Set<string>();
  // The values in use, in the order they were always added; their aliases are read once, below.
  const values: { property: string; v: string; entity: number | null }[] = [];
  for (const field of [...IDENTITY_PROPERTIES, 'naming_culture'])
    for (const { value_text, entity } of db
      .prepare<[number, string], { value_text: string; entity: number | null }>(
        `SELECT DISTINCT COALESCE(f.value_text, v.display_name) AS value_text, f.value_entity AS entity
           FROM facts f LEFT JOIN entities v ON v.id = f.value_entity
           JOIN entities s ON s.id = f.subject_id AND s.deleted = 0
          WHERE f.wiki_id = ? AND f.property = ? AND f.deleted = 0 AND COALESCE(f.value_text, v.display_name) IS NOT NULL`,
      )
      .all(wikiId, field)) {
      const property = field === 'naming_culture' ? 'culture' : field;
      const v = value_text.trim();
      if (!v || v.length > 60) continue;
      if (property === 'species') {
        for (const [word, race] of BROADER_RACE_NAMES) {
          if (v === race) approvedRaceWords.add(word);
        }
      }
      const byEntity = entity !== null || dict.lookup(v).some((e) => !NOT_VOCABULARY.has(e.type));
      if (!byEntity && !recognisedValue(v)) continue;
      values.push({ property, v, entity });
    }
  const aliasesOf = aliases(
    store,
    wikiId,
    values.map((x) => x.v),
  );
  for (const { property, v, entity } of values) {
    add(v, property, v);
    // W4g.2 (ADR 0138, 2g): a field that holds entities is compared by the entity's names, singular or plural
    // (“a Faerie” is the Faeries entity).
    if (entity !== null) for (const form of numberForms(v)) add(form, property, v);
    for (const a of aliasesOf.get(v) ?? []) add(a, property, v);
    if (property === 'life_state') for (const a of LIFE_ALIASES[normName(v)] ?? []) add(a, property, v);
  }
  const impliedRaceWords = new Set<string>();
  for (const word of approvedRaceWords) {
    if (phrases.get(word)?.some((entry) => entry.property === 'species' && normName(entry.value) === word))
      continue;
    impliedRaceWords.add(word);
    add(word, 'species', word);
  }
  let longest = 1;
  for (const k of phrases.keys()) longest = Math.max(longest, k.split(' ').length);
  // W3b.2: the entities that stand for a value, by name or alias, singular or plural.
  const entities = new Map<number, { property: string; value: string }[]>();
  for (const [, list] of phrases)
    for (const { property, value } of list)
      for (const form of numberForms(value))
        for (const e of dict.lookup(form)) {
          if (NOT_VOCABULARY.has(e.type)) continue;
          const had = entities.get(e.id) ?? [];
          if (!had.some((x) => x.property === property && normName(x.value) === normName(value)))
            had.push({ property, value });
          entities.set(e.id, had);
        }
  return { phrases, longest, entities, impliedRaceWords };
}

type Tok =
  | { readonly t: 'word'; readonly text: string; readonly norm: string; readonly poss?: boolean }
  /** W3b.2: a mention of an entity that stands for a vocabulary value (“[[Humans|Human]]”): that value. */
  | { readonly t: 'vocab'; readonly list: { property: string; value: string }[]; readonly phrase: string }
  | {
      readonly t: 'ref';
      readonly entity: number;
      readonly words: string;
      readonly via: 'mention' | 'name';
      /** W4d.2: written as a possessive (“Alvina’s”): never the subject of a claim. */
      readonly poss?: boolean;
    }
  /** W4d.2 (ADR 0129, item 8): a date written in the sentence, in full or a day of a month (its year from before). */
  | { readonly t: 'date'; readonly text: string }
  /** Punctuation that breaks a run of words (`p`: the mark), or a mention of nothing. */
  | { readonly t: 'gap'; readonly p: string };

const TOKEN = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’‐-]*|[,;:()[\]{}"“”«»—–/|]/gu;
const POSSESSIVE = /\p{L}['’]s?$/u;

/**
 * A run's sentences as tokens: words, references (mentions), dates (W4d.2) and gaps (punctuation). `dates` finds the
 * dates the calendar writes (null: none recognised).
 */
function proseSentences(
  store: WikiStore,
  run: readonly Inline[],
  dates: RegExp | null,
): { toks: Tok[]; text: string }[] {
  const out: { toks: Tok[]; text: string }[] = [];
  let toks: Tok[] = [];
  let text = '';
  const end = () => {
    if (toks.length) out.push({ toks, text: text.trim() });
    toks = [];
    text = '';
  };
  const plain = (s: string) => {
    for (const m of s.matchAll(TOKEN)) {
      if (/^[\p{L}\p{N}]/u.test(m[0])) {
        const w = stripPossessive(m[0]);
        toks.push({
          t: 'word',
          text: w,
          norm: normName(w),
          ...(POSSESSIVE.test(m[0]) ? { poss: true } : {}),
        });
      } else toks.push({ t: 'gap', p: m[0] });
    }
  };
  const words = (s: string) => {
    if (!dates) return plain(s);
    dates.lastIndex = 0;
    let at = 0;
    for (const m of s.matchAll(dates)) {
      plain(s.slice(at, m.index));
      toks.push({ t: 'date', text: m[0].trim() });
      at = m.index + m[0].length;
    }
    plain(s.slice(at));
  };
  for (const i of run) {
    if (i.type === 'mention') {
      let id: number | null;
      try {
        id = store.entity(i.entity).id;
      } catch {
        id = null;
      }
      text += i.words;
      if (id !== null)
        toks.push({
          t: 'ref',
          entity: id,
          words: withoutPossessive(i.words),
          via: 'mention',
          ...(POSSESSIVE.test(i.words) ? { poss: true } : {}),
        });
      else toks.push({ t: 'gap', p: '' });
      continue;
    }
    if (i.type !== 'text') {
      if (i.type === 'fact') text += '…';
      toks.push({ t: 'gap', p: '' });
      continue;
    }
    let last = 0;
    for (const m of i.text.matchAll(/[.!?…]+["'”’)\]]*(?=\s|$)|\n/gu)) {
      const piece = i.text.slice(last, m.index + m[0].length);
      text += piece;
      words(piece);
      end();
      last = m.index + m[0].length;
    }
    text += i.text.slice(last);
    words(i.text.slice(last));
  }
  end();
  return out;
}

/** A person's lives, or the entity alone: the entities whose facts are its identity. */
function selves(store: WikiStore, id: number): number[] {
  const e = store.entity(id);
  const person = e.person_id ?? id;
  const lives = store.db
    .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
    .all(person)
    .map((r) => r.id);
  return [person, ...lives];
}

interface IdentityFacts {
  readonly isIncarnation: boolean;
  readonly values: Map<string, { value: string; fact: string; row: FactRow }[]>;
  readonly names: { norm: string; text: string; fact: FactRow }[];
  /**
   * ADR 0114, amended in W4c (the held names): every name, alias, given name and surname, for what words can be held
   * as at a date (a name's whole-word parts count too).
   */
  readonly held: { norm: string; fact: FactRow; property: string }[];
  /** W4d.2: when its life (or its first life) began, for “originally”, “at birth”. */
  readonly birth: Range | null;
}

/** The properties whose values are names the entity is called by. */
const HELD_NAME_PROPERTIES: ReadonlySet<string> = new Set(['name', 'alias', 'given_name', 'surname']);

/** Words without a possessive ending: “Bailu’s” → “Bailu”, “Idris’” → “Idris”. */
export function withoutPossessive(words: string): string {
  return words.replace(/['’](?:s)?$/u, '');
}

/**
 * ADR 0114, amended in W4c: written words (normalised, possessive aside) are held at a date when, at that date, they
 * equal a name, alias, given name or surname the entity holds, or are a whole-word part of a name it holds (“Bailu” or
 * “Yue” within “Yue Bailu”; “Mehrana” within “Mehrana al-Khalid”). A fact that is possibly held at the date counts.
 */
export function heldAt(
  held: IdentityFacts['held'],
  written: string,
  at: (f: FactRow) => 'true' | 'false' | 'possibly',
): boolean {
  if (!written) return false;
  return held.some(
    (n) =>
      at(n.fact) !== 'false' &&
      (n.norm === written || (n.property === 'name' && ` ${n.norm} `.includes(` ${written} `))),
  );
}

// ------------------------------------------------------------------------- W4d.2: the owner's rule, in words

/** Words that end one clause and begin another (a comma does not: “In 4A 600, Bailu was …” is one clause). */
const CLAUSE_WORDS = new Set(
  'and but or nor while whereas although though because when whenever unless which who whom whose where that if yet so'.split(
    ' ',
  ),
);
/** W4h (ADR 0147): the clause words that open a subordinate clause, whose date dates its own event only. */
const SUBORDINATE = new Set(
  'while whereas although though because when whenever unless which who whom whose where if'.split(' '),
);
/** Punctuation that ends a clause. */
const CLAUSE_MARKS = new Set([
  ';',
  ':',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '—',
  '–',
  '/',
  '|',
  '"',
  '“',
  '”',
  '«',
  '»',
  '',
]);
/** The verbs that predicate a value of the subject (“Bailu was a Vitra”, “she became Menkheti”). */
const COPULA = new Set(
  'is was were are am be been being became become becomes becoming remained remains stayed stays seemed seems appeared appears turned'.split(
    ' ',
  ),
);
/** Words that deny what follows: a negated clause never contradicts (BR-025). */
const NEGATION = new Set(
  'not never no nor neither none nothing without isnt wasnt werent arent aint hasnt hadnt havent didnt doesnt dont cannot cant couldnt wouldnt shouldnt wont'.split(
    ' ',
  ),
);
/** Words that put the claim at the beginning of a life (“originally”, “at birth”): compared with the facts then. */
const EARLY = new Set(
  'original originally birth born early earliest first initially childhood youth infancy'.split(' '),
);
/**
 * TOOL-7 (rule 8, the owner's decision of 24 December 2026; amends ADR 0129): “formerly”, “once”, “previously” can mean
 * any earlier time, not only birth: such a claim is compared with every value recorded, never with the birth alone.
 */
const FORMERLY = new Set('once formerly former previously earlier'.split(' '));
/** Words that put the claim at another time the clause does not date: never compared (BR-027). */
const OTHER_TIME = new Set(
  'later eventually afterwards afterward subsequently finally future eventual ultimately until till before after since then would'.split(
    ' ',
  ),
);
/**
 * W4g (ADR 0136, the owner's decision 1): the words that say what someone was called. A name is checked against its
 * clause's date only as the complement of one of these: “was named X”, “called X”, “known as X”, “took (adopted,
 * received, was given) the name X”, “renamed X”, “born X”, “née X”, “as X then was”.
 */
const NAMING_VERBS = new Set('named called renamed dubbed styled nee née'.split(' '));
/** The verbs that take “the name X”: “took the name Yamato”, “adopted the name”, “received her name”, “earned the name”. */
const TAKING_VERBS = new Set(
  (
    'took take takes taking adopted adopt adopts adopting received receive receives receiving given gave give gives ' +
    'assumed assume assumes assuming bore bear bears chose choose chooses chosen earned earn earns earning ' +
    'granted grant grants bestowed bestow bestows'
  ).split(' '),
);
/** Words that may stand between naming words and the name: “named her Koharu”, “took the name of”, “renamed it”. */
const NAMING_FILLERS = new Set('the a an her his their its it him them name of simply to as'.split(' '));
/** Words after a name that make “called X” or “named X” something else (“called Koharu to her side”, “named X as heir”). */
const NOT_NAMING_AFTER = new Set('to into for from upon on as in at with by'.split(' '));
/** W4g: words that put a naming at another time than its clause's date (“originally named”, “formerly called”). */
const EARLY_NAMING = new Set(
  'original originally formerly former previously initially once earlier first'.split(' '),
);
/** TOOL-7 (rule 2): words besides the prepositions that say where or when someone was born (“born aboard Victory”). */
const BORN_PLACES = new Set('aboard during amid amidst beneath unto'.split(' '));
/**
 * TOOL-7 (rule 3): the words after a name that may follow a naming without being its object complement (“named Koharu
 * then”, “named Koharu herself”). Any other plain word there is the office or role the person was named to.
 */
const AFTER_A_NAME = new Set(
  (
    'then too also again once still now later soon instead anew afresh first thereafter thereby there here ' +
    'herself himself themselves itself myself yourself ourselves' +
    ' after and but or nor yet so while because when though although which who whom whose where that if'
  ).split(' '),
);
/** The determiners that open an office (“named Koharu the regent”, “named her his heir”). */
const OFFICE_OPENERS = new Set('the a an her his their its our my'.split(' '));
/**
 * TOOL-7 (rule 3): whether the words after a name make the naming an appointment (“named Koharu regent”): an office or a
 * role, written as a plain lower-case noun, a determiner and a noun, or a title (“High Priestess”, “Regent”).
 */
function appointedTo(next: Tok | undefined, then: Tok | undefined): boolean {
  if (next?.t !== 'word') return false;
  const w = next.norm;
  if (isTitle(w)) return true;
  if (!/^\p{Ll}/u.test(next.text)) return false;
  if (OFFICE_OPENERS.has(w)) return then?.t === 'word' || then?.t === 'ref';
  if (AFTER_A_NAME.has(w) || PREPOSITIONS.has(w) || NOT_NAMING_AFTER.has(w) || COPULA.has(w)) return false;
  // An adverb (“named Koharu officially”) or a verb (“named Koharu, raised her”) is not an office.
  if (/(?:ly|ed|ing)$/u.test(w)) return false;
  return true;
}
/** Quotation marks a name may be written in (“named ‘Koharu’”): passed over between the naming words and the name. */
const QUOTES = new Set(['"', '“', '”', '«', '»']);

/** A naming complement: the name at `at`, the kind of words that named it, and the clause of those words. */
interface Naming {
  readonly at: number;
  readonly cue: 'name' | 'born' | 'as-then';
  readonly clause: [number, number];
}

/**
 * W4g (ADR 0136): the names a sentence says someone was called, each with its naming words' clause. A name that is not
 * such a complement (a subject, an object, a name looked back on) is never returned.
 */
function namingComplements(toks: readonly Tok[], clauses: readonly [number, number][]): Naming[] {
  const out: Naming[] = [];
  const clauseOf = (k: number): [number, number] => clauses.find(([f, t]) => k >= f && k < t) ?? [k, k + 1];
  const norm = (k: number) => {
    const t = toks[k];
    return t?.t === 'word' ? t.norm : null;
  };
  /** The first reference after `from`, past fillers and quotation marks; -1 when none. */
  const complement = (from: number): number => {
    for (let j = from, skipped = 0; j < toks.length && skipped <= 4; j++, skipped++) {
      const t = toks[j]!;
      if (t.t === 'ref') return t.poss ? -1 : j;
      if (t.t === 'gap' && QUOTES.has(t.p)) continue;
      if (t.t === 'word' && NAMING_FILLERS.has(t.norm)) continue;
      return -1;
    }
    return -1;
  };
  /** The token after a name, past a closing quotation mark. */
  const after = (k: number) => {
    let j = k + 1;
    while (toks[j]?.t === 'gap' && QUOTES.has((toks[j] as { p: string }).p)) j++;
    return toks[j];
  };
  const seen = new Set<number>();
  const add = (at: number, cue: Naming['cue'], cueAt: number) => {
    if (at < 0 || seen.has(at)) return;
    seen.add(at);
    out.push({ at, cue, clause: clauseOf(cueAt) });
  };
  for (let i = 0; i < toks.length; i++) {
    const w = norm(i);
    if (w === null) {
      // “as X then was”, “as X was then”: the name X at the clause's date.
      const t = toks[i]!;
      if (t.t === 'ref' && !t.poss && norm(i - 1) === 'as') {
        const a = norm(i + 1);
        const b = norm(i + 2);
        if ((a === 'then' && (b === 'was' || b === 'were' || b === 'is')) || (a === 'was' && b === 'then'))
          add(i, 'as-then', i);
      }
      continue;
    }
    if (NAMING_VERBS.has(w)) {
      let at = complement(i + 1);
      if (at < 0) continue;
      // “renamed the Kingdom of Cantha the Jade Empire”: the name it was given is the second.
      if (w === 'renamed') {
        const next = complement(at + 1);
        if (next >= 0) at = next;
      }
      // “called Koharu to her side”, “named Koharu as heir”: not a naming, unless said of the subject (“was called”).
      const prev = norm(i - 1);
      const passive = prev !== null && (COPULA.has(prev) || prev === 'been' || prev === 'being');
      const next = after(at);
      if (!passive && w !== 'renamed' && next?.t === 'word' && NOT_NAMING_AFTER.has(next.norm)) continue;
      // TOOL-7 (rule 3): “named Koharu regent”, “named her the heir”, “named Koharu High Priestess”: a name followed by an
      // office or a role is an appointment, not a naming.
      if (w !== 'renamed' && appointedTo(next, after(at + 1))) continue;
      add(at, 'name', i);
      continue;
    }
    if (w === 'known' && norm(i + 1) === 'as') {
      add(complement(i + 2), 'name', i);
      continue;
    }
    if (w === 'born') {
      // TOOL-7 (rule 2): “born to Koharu”, “born of”, “born in Shenjing”: a preposition after “born” names a parent, a
      // place or a time, never the name at birth. “born as X” is still a naming.
      const next = norm(i + 1);
      if (next !== null && next !== 'as' && (PREPOSITIONS.has(next) || BORN_PLACES.has(next))) continue;
      add(complement(i + 1), 'born', i);
      continue;
    }
    if (w === 'name' || w === 'names') {
      // “took the name X”, “adopted the name of X”, “received her name, X”: a taking verb within three words before.
      let taken = false;
      for (let j = i - 1; j >= Math.max(0, i - 3); j--) if (TAKING_VERBS.has(norm(j) ?? '')) taken = true;
      if (taken) add(complement(i + 1), 'name', i);
    }
  }
  return out;
}
/**
 * W4g (ADR 0136): the entities a sentence renames, by its shape: references to one entity under two of its names, one of
 * them a name whose start falls within a date the sentence gives (the old name, the new one, and when it began).
 */
function renamedIn(
  toks: readonly Tok[],
  dated: ReadonlyMap<number, { range: Range }>,
  namesOf: (entity: number) => IdentityFacts['names'],
): Set<number> {
  const out = new Set<number>();
  if (!dated.size) return out;
  const written = new Map<number, Set<string>>();
  for (const t of toks)
    if (t.t === 'ref') {
      const set = written.get(t.entity) ?? new Set<string>();
      set.add(normName(withoutPossessive(t.words)));
      written.set(t.entity, set);
    }
  for (const [entity, norms] of written) {
    if (norms.size < 2) continue;
    const names = namesOf(entity).filter((n) => norms.has(n.norm));
    if (new Set(names.map((n) => n.norm)).size < 2) continue;
    const starts = names.some(
      (n) =>
        n.fact.start_date !== null &&
        (JSON.parse(n.fact.start_date) as { kind: string }).kind !== 'unknown' &&
        [...dated.values()].some((d) => n.fact.start_lo < d.range.hi && n.fact.start_hi > d.range.lo),
    );
    if (starts) out.add(entity);
  }
  return out;
}

/**
 * W5a (FB-005): qualifiers of a culture or race that name an earlier or other form of it (“Ancient Menkheti”, “ancient
 * Draconic”). A value written with one is not compared with the present one; a stored value with one agrees with the
 * plain value.
 */
const FORM_QUALIFIERS = new Set('ancient old classical archaic elder early late high low proto'.split(' '));

/** Words before a reference that make it an object, not the subject (“the child of Bailu”). */
const PREPOSITIONS = new Set(
  'of to from with by for among in on at about like than beside besides under over between against toward towards into onto upon through after before since until within without near behind'.split(
    ' ',
  ),
);
/** Words that may stand between a reference and the preposition before it (“of the young Bailu”). */
const DETERMINERS = new Set('the a an his her their its our my your young old elder younger'.split(' '));

/** A sentence's clauses: index ranges [from, to) of its tokens. */
function clausesOf(toks: readonly Tok[]): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    const ends = (t.t === 'gap' && CLAUSE_MARKS.has(t.p)) || (t.t === 'word' && CLAUSE_WORDS.has(t.norm));
    if (!ends) continue;
    if (i > from) out.push([from, i]);
    from = i + 1;
  }
  if (from < toks.length) out.push([from, toks.length]);
  return out;
}

/**
 * The clause's subject: its first reference, written before any value or verb, and neither a possessive (“Alvina’s
 * earlier identity”) nor the object of a preposition (“the daughter of Bailu”). Null when the clause has none.
 */
function subjectOf(toks: readonly Tok[], [from, to]: [number, number]): number | null {
  for (let k = from; k < to; k++) {
    const t = toks[k]!;
    if (t.t === 'vocab') {
      const prev = toks[k - 1];
      if (k > from && prev?.t === 'word' && prev.norm === 'the' && toks[k + 1]?.t === 'ref') continue;
      return null;
    }
    if (t.t === 'word' && COPULA.has(t.norm)) return null;
    if (t.t !== 'ref') continue;
    if (t.poss) return null;
    let j = k - 1;
    while (j >= from && toks[j]!.t === 'word' && DETERMINERS.has((toks[j] as { norm: string }).norm)) j--;
    const before = j >= from ? toks[j]! : null;
    if (before?.t === 'word' && PREPOSITIONS.has(before.norm)) return null;
    return k;
  }
  return null;
}

/**
 * Whether the words from the subject to the value predicate it of the subject: the value right beside it (“Soraya
 * Menkheti”), or after a verb of being with nothing between but a few plain words (“was a”, “is one of the” is not:
 * “of” makes it another's).
 */
function predicated(toks: readonly Tok[], subject: number, at: number): boolean {
  if (at === subject + 1) return true;
  const between = toks.slice(subject + 1, at);
  if (between.some((x) => x.t === 'ref' || x.t === 'vocab')) return false;
  const v = between.findIndex((x) => x.t === 'word' && COPULA.has(x.norm));
  if (v < 0 || v > 4) return false;
  const after = between.slice(v + 1);
  return (
    after.length <= 4 &&
    after.every(
      (x) =>
        x.t === 'word' &&
        (DETERMINERS.has(x.norm) ||
          EARLY.has(x.norm) ||
          FORMERLY.has(x.norm) ||
          COPULA.has(x.norm) ||
          /^(?:still|now|also|already|really|truly|actually|always|fully|entirely|once|just)$/u.test(x.norm)),
    ) &&
    between.slice(0, v).every((x) => x.t !== 'gap' || x.p === ',')
  );
}

/**
 * TOOL-7 (rule 4): whether the word after a value is a noun it describes (“Vampire hunter”): a plain lower-case word that
 * is no function word, adverb, participle or verb of being. A title counts (“a Menkheti queen” is a queen, described).
 */
function describesNoun(next: Tok | undefined): boolean {
  if (next?.t !== 'word' || !/^\p{Ll}/u.test(next.text)) return false;
  const w = next.norm;
  if (
    PREPOSITIONS.has(w) ||
    CLAUSE_WORDS.has(w) ||
    COPULA.has(w) ||
    NEGATION.has(w) ||
    AFTER_A_NAME.has(w) ||
    OTHER_TIME.has(w) ||
    HEDGES.has(w) ||
    /^(?:has|had|have|did|does|do|can|could|will|would|shall|should|may|might|must|by|born|bred|now|again|ever)$/u.test(
      w,
    )
  )
    return false;
  // An adverb (“Khayali entirely”), a participle (“a Vampire turned in 4A 600”, “a Vampire living in Isar”).
  if (/ly$/u.test(w) || /ed$/u.test(w) || (w.length > 5 && /ing$/u.test(w))) return false;
  // A noun that only says what kind of person the subject is (“her Elven daughter”, “a Khayali woman”) leaves the value
  // said of the subject (FB-067).
  if (PERSON_NOUNS.has(w)) return false;
  return true;
}

/** TOOL-7 (rule 4): nouns for a person as such, by sex, age or kin: a value before one is said of the person. */
const PERSON_NOUNS = new Set(
  (
    'person persons people folk man men woman women girl girls boy boys child children baby infant youth maiden lad ' +
    'lass daughter daughters son sons wife wives husband husbands mother mothers father fathers sister sisters ' +
    'brother brothers sibling siblings twin twins grandmother grandfather granddaughter grandson aunt uncle niece ' +
    'nephew cousin cousins kin kinsman kinswoman parent parents offspring descendant descendants ancestor ' +
    'ancestors native natives orphan widow widower bride groom heir heiress'
  ).split(' '),
);

/**
 * TOOL-7 (rule 5): words that report what someone claims, believes or rumours (“Rumour had it that …”, “was said to be”,
 * “supposedly”). A claim in such a clause, or in a clause that such a clause introduces (“that …”, “: …”), is theirs.
 */
const REPORTING = new Set(
  (
    'rumour rumours rumoured rumor rumors rumored claim claims claimed claiming believe believes believed believing ' +
    'belief beliefs thought think thinks supposed supposedly suppose allege alleges alleged allegedly reputed ' +
    'reputedly purported purportedly say says said saying tell tells told whisper whispers whispered gossip gossiped ' +
    'legend legends fear feared suspect suspected suspicion assumed pretend pretended pretending insist insisted ' +
    'maintained asserted accused imagined mistaken mistook mistakenly reported reportedly according hearsay lied ' +
    'boasted boast swore'
  ).split(' '),
);
function reported(
  toks: readonly Tok[],
  c: readonly [number, number],
  clauses: readonly [number, number][],
): boolean {
  const reports = ([from, to]: readonly [number, number]) => {
    for (let k = from; k < to; k++) {
      const t = toks[k]!;
      if (t.t === 'word' && REPORTING.has(t.norm)) return true;
    }
    return false;
  };
  if (reports(c)) return true;
  const opener = toks[c[0] - 1];
  const introduced =
    (opener?.t === 'word' && opener.norm === 'that') || (opener?.t === 'gap' && opener.p === ':');
  if (!introduced) return false;
  const before = clauses.filter(([, to]) => to <= c[0] - 1).at(-1);
  return before !== undefined && reports(before);
}

/** TOOL-7 (rule 6): the verbs of a present-tense statement, and those that put a clause in the past. */
const PRESENT_VERBS = new Set(
  'is are am remains remain stays stay seems seem appears appear becomes become'.split(' '),
);
const PAST_VERBS = new Set('was were became remained stayed seemed appeared been turned had did'.split(' '));
/** Whether a clause's verbs are in the present tense only (“Soraya is Khayali”), with none in the past. */
function presentTense(toks: readonly Tok[], [from, to]: readonly [number, number]): boolean {
  let present = false;
  for (let k = from; k < to; k++) {
    const t = toks[k]!;
    if (t.t !== 'word') continue;
    if (PAST_VERBS.has(t.norm)) return false;
    if (PRESENT_VERBS.has(t.norm)) present = true;
  }
  return present;
}

/** A conjunction can start another predicate (“and lives nearby”) or join modifiers (“Dragon and Roc rider”). */
function continuesWithPredicate(toks: readonly Tok[], at: number): boolean {
  const conjunction = toks[at];
  if (conjunction?.t !== 'word' || !['and', 'but', 'or', 'yet'].includes(conjunction.norm)) return false;
  // Use the written words: resolving “Roc” to a page does not turn “Roc rider” into a predicate.
  const written = (token: Tok | undefined) =>
    token?.t === 'word'
      ? token.text
      : token?.t === 'ref'
        ? token.words
        : token?.t === 'vocab'
          ? token.phrase
          : '';
  const start = written(toks[at + 1]);
  const follows = written(toks[at + 2]);
  if (!start) return false;
  if (COPULA.has(start.toLowerCase()) || COPULA.has(follows.toLowerCase())) return true;
  if (/^(?:he|she|they|it|we|I|has|had|can|could|will|would|did|does)$/iu.test(start)) return true;
  // An inflected verb with an object or adverb (“rides horses”, “lives nearby”).
  return (
    /^[a-z].*(?:s|ed)$/u.test(start) &&
    (!follows ||
      PREPOSITIONS.has(follows) ||
      DETERMINERS.has(follows) ||
      /^(?:[a-z]+(?:s|ly)|here|there|nearby|away|abroad|home)$/u.test(follows))
  );
}

/** b. Sentences in changed prose whose vocabulary values contradict the facts of the entity they are said of. */
export function checkProse(
  store: WikiStore,
  wikiId: number,
  blocks: readonly number[],
  o: { dictionary?: NameDictionary; vocabulary?: Vocabulary; declarations?: readonly Declaration[] } = {},
): { found: Found[]; examined: Set<string> } {
  const examined = new Set<string>(blocks.map((b) => `block:${b}`));
  const found: Found[] = [];
  if (!blocks.length) return { found, examined };
  const dict = o.dictionary ?? new NameDictionary(store.db, wikiId);
  const vocab = o.vocabulary ?? vocabulary(store, wikiId, dict);
  const cal = store.calendar(wikiId);
  const lifeSpans = new LifeSpans(store, wikiId);
  let raceContext: ReturnType<typeof undatedContext> | undefined;
  let raceDescriber: ReturnType<typeof describer> | undefined;
  let presentDate: { text: string; range: Range } | null | undefined;
  const presentForClaim = () => {
    if (presentDate !== undefined) return presentDate;
    const ctx = (raceContext ??= undatedContext(store, wikiId, lifeSpans));
    const stored = ctx.present && store.wikiById(wikiId).present;
    presentDate =
      stored && ctx.present
        ? {
            range: ctx.present,
            text: (raceDescriber ??= describer(store, wikiId)).date(JSON.parse(stored) as DateSpec),
          }
        : null;
    return presentDate;
  };
  const raceTruthAt = (row: FactRow, when: Range) => {
    const { truth } = judge(
      store,
      row,
      when,
      (raceDescriber ??= describer(store, wikiId)),
      (raceContext ??= undatedContext(store, wikiId, lifeSpans)),
    );
    if (truth === 'false') return truth;
    // Even an explicitly started race with no written end belongs to the life that held it.
    const life = lifeSpans.existence(row.subject_id);
    return (life && LifeSpans.judge(when, life)?.truth) ?? truth;
  };
  const identity = new Map<number, IdentityFacts>();
  const identityOf = (id: number): IdentityFacts => {
    const hit = identity.get(id);
    if (hit) return hit;
    const values = new Map<string, { value: string; fact: string; row: FactRow }[]>();
    const names: IdentityFacts['names'] = [];
    const held: IdentityFacts['held'] = [];
    let birth: Range | null = null;
    const subjects = selves(store, id);
    for (const s of subjects)
      for (let f of store.db
        .prepare<[number], FactRow>(
          "SELECT * FROM facts WHERE subject_id = ? AND deleted = 0 AND property IN ('culture','naming_culture', 'species', 'life_state', 'name', 'alias', 'given_name', 'surname', 'born')",
        )
        .all(s)) {
        if (f.property === 'born') {
          if (f.value_lo !== null && f.value_hi !== null && (!birth || f.value_lo < birth.lo))
            birth = { lo: f.value_lo, hi: f.value_hi };
          continue;
        }
        // W4g.2 (2g): a culture or species that is an entity reads as the entity's name.
        if (f.value_text === null && f.value_entity !== null && !HELD_NAME_PROPERTIES.has(f.property))
          f = { ...f, value_text: store.entity(f.value_entity).display_name };
        if (f.value_text === null) continue;
        if (HELD_NAME_PROPERTIES.has(f.property)) {
          // W4d.3 (ADR 0130): a retrospective name was never lived under; it is held at any date for the names check.
          const norm = normName(f.value_text);
          held.push({ norm, fact: f, property: f.property });
          if (f.property === 'name' && f.role !== RETROSPECTIVE)
            names.push({ norm, text: f.value_text, fact: f });
          continue;
        }
        // Free text is never compared mechanically: only a recognised vocabulary value.
        if (
          !vocab.phrases.has(normName(f.value_text)) &&
          !(f.property === 'species' && APPROVED_PRECISE_RACES.has(f.value_text.trim()))
        )
          continue;
        const list = values.get(f.property) ?? [];
        list.push({ value: f.value_text, fact: f.uid, row: f });
        values.set(f.property, list);
      }
    const out = { values, names, held, birth, isIncarnation: subjects[0] !== id };
    identity.set(id, out);
    return out;
  };
  const datesRe = proseDateRegex(store, wikiId);
  const eraYear = eraYearRegex(store, wikiId);
  const claims = new Set<string>();
  const declarations = o.declarations ?? declarationsOf(store, wikiId, dict);
  const ownerOf = new Map<number, ReadonlySet<number>>();
  /** The entities whose page a document is (a person and its lives): a retirement statement there is the owner's own. */
  const ownerSelves = (documentId: number): ReadonlySet<number> => {
    let hit = ownerOf.get(documentId);
    if (hit) return hit;
    const e = store.document(documentId).entity_id;
    hit = new Set(e === null ? [] : selves(store, e));
    ownerOf.set(documentId, hit);
    return hit;
  };
  const owners = new Map<number, OwnNames | null>();
  for (const blockId of blocks) {
    const b = store.block(blockId);
    if (b.deleted) continue;
    const content = JSON.parse(b.content) as BlockContent;
    if (
      content.type === 'code' ||
      content.type === 'image' ||
      content.type === 'rule' ||
      content.type === 'map'
    )
      continue;
    const own = owners.get(b.document_id) ?? ownNamesOf(store, b.document_id);
    owners.set(b.document_id, own);
    for (const run of runsOf(content))
      for (const s of proseSentences(store, run, datesRe)) {
        // W3b.2: a reference to an entity that stands for a value is that value, not a subject: a mention always; a name
        // in plain words only when the words are themselves one of the vocabulary's phrases (else they are just words).
        const named = withNameRefs(s.toks, dict, own);
        // W7a.4 (ADR 0145, gap 1): the owner's retired descriptions said of their subjects.
        for (const m of retiredIn(named, s.text, declarations, ownerSelves(b.document_id))) {
          const d = m.declaration;
          const name = whoIs(store, d.subject);
          const now = d.replacement
            ? ` (now: ${d.replacement})`
            : d.explanation
              ? ` (${clip(d.explanation)})`
              : '';
          const how =
            m.kind === 'negated'
              ? ' It is negated: check that the sentence still reads right.'
              : m.kind === 'retirement'
                ? ' The sentence says the description is retired: check whether this page should.'
                : '';
          found.push({
            kind: 'prose',
            key: `prose:${b.uid}:${store.uidOf('entity', d.subject)}:retired:${normName(m.term)}`,
            entity: d.subject,
            item: { kind: 'block', id: b.id },
            text: advised(
              `“${clip(s.text)}” describes ${name} as “${m.written}”, a retired description${now}.${how}`,
            ),
            details: {
              sentence: s.text,
              block: b.uid,
              retired: m.term,
              written: m.written,
              how: m.kind,
              declaration: d.id,
              ...(d.replacement ? { replacement: d.replacement } : {}),
            },
          });
        }
        const toks = named.map((x): Tok => {
          if (x.t !== 'ref') return x;
          const list = vocab.entities.get(x.entity);
          if (!list) return x;
          if (x.via === 'mention' || vocab.phrases.has(normName(x.words)))
            return { t: 'vocab', list, phrase: x.words };
          return { t: 'word', text: x.words, norm: normName(x.words) };
        });
        if (!toks.some((x) => x.t === 'ref')) continue;
        // W4d.2: each date in the sentence, read (a day of a month alone takes its year from the date before it).
        const dated = new Map<number, { text: string; range: Range }>();
        let year: string | null = null;
        toks.forEach((x, k) => {
          if (x.t !== 'date') return;
          const own = eraYear?.exec(x.text)?.[0] ?? null;
          if (own) year = own;
          const text = own || !year ? x.text : `${x.text}, ${year}`;
          const r = readDate(store, wikiId, cal, text);
          if (r) dated.set(k, r);
        });
        const clauses = clausesOf(toks);
        const clauseAt = (k: number) =>
          clauses.find(([f, t]) => k >= f && k < t) ?? ([k, k + 1] as [number, number]);
        /**
         * W4h (ADR 0147, FB-059): the sentence's one date, lent to a clause with none of its own, unless it stands in a
         * subordinate clause (“when appointing her Flame Prophet in 4A 47”): that date is its own clause's event's.
         */
        const lone = (() => {
          if (dated.size !== 1) return null;
          const [k, d] = [...dated.entries()][0]!;
          const [from] = clauseAt(k);
          const opener = toks[from - 1];
          return opener?.t === 'word' && SUBORDINATE.has(opener.norm) ? null : d;
        })();
        /** A date within the clause itself, the first; never lent. */
        const dateInClause = ([from, to]: [number, number]) => {
          for (let j = from; j < to; j++) if (dated.has(j)) return dated.get(j)!;
          return null;
        };
        /**
         * The date a claim at `k` is about. W4g (ADR 0136, FB-049): the date of its own clause, the nearest before it in
         * the clause, else one later in it. With no local date the caller first checks for a present-day claim, then uses the
         * sentence's date only when the
         * sentence has just one (“The Kingdom … emerged in 2A 60,000; Tianlong founded the Jade Empire … on Camue 33rd,
         * 2A 63,361” judges each name against its own clause's date, never the other's).
         */
        const localDateFor = (k: number) => {
          const [from, to] = clauseAt(k);
          for (let j = k - 1; j >= from; j--) if (dated.has(j)) return dated.get(j)!;
          for (let j = k + 1; j < to; j++) if (dated.has(j)) return dated.get(j)!;
          return null;
        };
        /** W4g: a naming clause's date, the one nearest the naming words in their clause (“named Koharu in 4A 175”). */
        const nearestDate = (k: number) => {
          const [from, to] = clauseAt(k);
          let best: { text: string; range: Range } | null = null;
          let gap = Infinity;
          for (let j = from; j < to; j++) {
            const d = dated.get(j);
            if (d && Math.abs(j - k) < gap) {
              best = d;
              gap = Math.abs(j - k);
            }
          }
          // TOOL-7 (rule 6): a present-tense naming (“is called X”) is not judged at another verb's date.
          return best ?? (presentTense(toks, clauseAt(k)) ? null : lone);
        };
        const wordsIn = ([f, t]: [number, number]) =>
          toks.slice(f, t).filter((x): x is Extract<Tok, { t: 'word' }> => x.t === 'word');

        // a. A value predicated of the clause's subject that its facts (then) do not bear out.
        for (const c of clauses) {
          const subject = subjectOf(toks, c);
          if (subject === null) continue;
          const ref = toks[subject] as Extract<Tok, { t: 'ref' }>;
          const words = wordsIn(c);
          if (words.some((w) => NEGATION.has(w.norm))) continue;
          if (words.some((w) => OTHER_TIME.has(w.norm))) continue;
          const early = words.some((w) => EARLY.has(w.norm));
          // TOOL-7 (rule 8): “formerly Menkheti” at any earlier time: an undated claim, borne out by any value recorded.
          const formerly = !early && words.some((w) => FORMERLY.has(w.norm));
          for (let i = c[0]; i < c[1]; i++) {
            const t = toks[i]!;
            if (t.t !== 'word' && t.t !== 'vocab') continue;
            let hit: { n: number; list: { property: string; value: string }[]; phrase: string } | null =
              t.t === 'vocab' ? { n: 1, list: t.list, phrase: t.phrase } : null;
            for (let n = Math.min(vocab.longest, c[1] - i); n >= 1 && !hit; n--) {
              const span = toks.slice(i, i + n);
              if (!span.every((x) => x.t === 'word')) continue;
              const phrase = span.map((x) => (x as { norm: string }).norm).join(' ');
              const list = vocab.phrases.get(phrase);
              if (list) hit = { n, list, phrase: span.map((x) => (x as { text: string }).text).join(' ') };
            }
            if (!hit) continue;
            const at = i;
            i += hit.n - 1;
            if (at < subject) {
              const article = toks[at - 1];
              if (at === c[0] || article?.t !== 'word' || article.norm !== 'the' || at + hit.n !== subject)
                continue;
            } else if (!predicated(toks, subject, at)) continue;
            // TOOL-7 (rule 4): “a Vampire hunter”, “a Menkheti tailor”: the value describes the noun after it, and is not
            // said of the subject.
            else if (at > subject + 1 && describesNoun(toks[at + hit.n])) continue;
            // TOOL-7 (rule 5): what someone claims, believes or rumours is not what the page claims.
            if (reported(toks, c, clauses)) continue;
            // Hedged: “Khayali heritage”, “half-Menkheti”.
            const near = [toks[at - 1], toks[at + hit.n]].filter(
              (x): x is Extract<Tok, { t: 'word' }> => x?.t === 'word',
            );
            if (near.some((x) => HEDGES.has(x.norm)) || /^(?:half|part)[-‐]/iu.test(hit.phrase)) continue;
            // W5a (FB-005): “ancient Draconic” names another form of the culture, not the present one.
            const prev = toks[at - 1];
            if (prev?.t === 'word' && FORM_QUALIFIERS.has(prev.norm)) continue;
            if (FORM_QUALIFIERS.has(normName(hit.phrase.split(/\s+/u)[0] ?? ''))) continue;
            // The time the clause is about: its date; else, said of the beginning of a life, its birth; else none (any
            // value it has held agrees).
            const writtenRace = hit.phrase.toLowerCase();
            // FB-138: the broader word stands for itself written plainly, or as a mention of the race's page
            // (“[[True Dragons|Dragon]]”), whose value is the page's race rather than the word.
            const isBroaderWord = (value: string) =>
              value.toLowerCase() === writtenRace ||
              (t.t === 'vocab' && BROADER_RACE_NAMES.has(writtenRace) && endsWithRace(value, writtenRace));
            const next = toks[at + hit.n];
            const standalone =
              BROADER_RACE_NAMES.has(writtenRace) &&
              at > subject &&
              !(t.t === 'word' && t.poss) &&
              (!next ||
                (next.t === 'gap' && (next.p === ',' || next.p === ';')) ||
                next.t === 'date' ||
                continuesWithPredicate(toks, at + hit.n) ||
                (next.t === 'word' &&
                  (PREPOSITIONS.has(next.norm) || SUBORDINATE.has(next.norm) || next.norm === 'now')));
            let date = localDateFor(at);
            if (
              !date &&
              !early &&
              standalone &&
              hit.list.some((v) => v.property === 'species' && isBroaderWord(v.value))
            ) {
              const wordRun = (start: number, end: number) =>
                toks
                  .slice(start, end)
                  .map((x) => (x.t === 'word' ? x.norm : x.t === 'gap' ? x.p : '#'))
                  .join(' ')
                  .trim();
              const presentCue = /^(?:now|at (?:the )?present(?: day)?)(?: ,)?$/u;
              if (
                presentCue.test(wordRun(c[0], subject)) ||
                presentCue.test(wordRun(at + hit.n, c[1])) ||
                toks.slice(subject + 1, at).some((x) => x.t === 'word' && x.norm === 'now')
              ) {
                date = presentForClaim();
                if (!date) continue;
              }
            }
            // TOOL-7 (rule 6; amends ADR 0136): a present-tense statement (“Soraya is Khayali and was born in Isar 5A
            // 800”) is not judged at the date of another verb in the sentence.
            if (!presentTense(toks, c) && !formerly) date ??= lone;
            const birth = identityOf(ref.entity).birth;
            const when = date ? date.range : early ? birth : null;
            if (early && !when) continue;
            const whenWords = date ? ` in ${date.text}` : early ? ' at the beginning of that life' : '';
            // W4h (ADR 0147, FB-067): the word is compared with every identity field whose vocabulary holds it (a
            // culture's or a species' name or alias, entity or text). It agrees when it matches any of the subject's
            // values for any of those fields at that date (“her Therian daughter”: Therian is her race, whatever else
            // the word also names), and a field the subject has no value for cannot show it wrong. Only a word that
            // agrees with none, where every field it names has a value, raises.
            // Dragon must assert identity even if another entity has Dragon as its literal race. A displayed
            // alias cannot acquire an inferred race meaning from the page it links to.
            const candidates = hit.list.filter(
              ({ property, value }) =>
                property !== 'species' ||
                (BROADER_RACE_NAMES.has(writtenRace) ? standalone : !vocab.impliedRaceWords.has(value)),
            );
            const judged = candidates.map(({ property, value }) => {
              const values = identityOf(ref.entity).values;
              let all = values.get(property) ?? [];
              // An order-only former race is possible in the past but cannot excuse a mismatch at the present.
              const hasApprovedRace =
                property === 'species' && all.some((v) => APPROVED_PRECISE_RACES.has(v.value.trim()));
              if (hasApprovedRace && identityOf(ref.entity).isIncarnation) {
                all = all.filter((v) => v.row.subject_id === ref.entity);
              }
              const preciseRace =
                property === 'species' && isBroaderWord(value)
                  ? BROADER_RACE_NAMES.get(writtenRace)
                  : undefined;
              const truth = (r: FactRow) => {
                const j = hasApprovedRace ? raceTruthAt(r, when!) : judgeInterval(r, when!);
                return j === 'true' && r.status !== 'established' ? 'possibly' : j;
              };
              if (property === 'culture') {
                // Only replace belonging for the life and period with naming evidence.
                const naming = (values.get('naming_culture') ?? []).filter(
                  (v) => !when || truth(v.row) !== 'false',
                );
                if (naming.length)
                  all = [
                    ...naming,
                    ...all.filter((v) => !naming.some((n) => n.row.subject_id === v.row.subject_id)),
                  ];
              }
              const same = (v: { value: string }) =>
                v.value.trim() === preciseRace ||
                sameValue(v.value, value, vocab, property) ||
                (property === 'species' && endsWithRace(hit.phrase, v.value));
              // A fact possibly holding then (or not established) never contradicts; one that may hold then and
              // agrees settles it.
              const agrees = when ? all.some((v) => truth(v.row) !== 'false' && same(v)) : all.some(same);
              const theirs = when
                ? all.filter((v) => truth(v.row) === 'true')
                : all.filter((v) => v.row.status === 'established');
              return { property, value, all, agrees, theirs };
            });
            if (judged.some((j) => j.agrees || !j.all.length)) continue;
            for (const { property, value, theirs } of judged) {
              if (!theirs.length) continue;
              const name = whoIs(store, ref.entity);
              // W4d.1 (ADR 0128, item 3; BR-026): one finding for one claim, however many values its words stand for.
              const claim = `${b.id}|${personOf(store, ref.entity)}|${property}|${normName(hit.phrase)}|${normName(s.text)}`;
              if (claims.has(claim)) continue;
              claims.add(claim);
              found.push({
                kind: 'prose',
                key: `prose:${b.uid}:${store.uidOf('entity', ref.entity)}:${property}:${normName(value)}${date ? `:${date.text}` : early ? ':birth' : ''}`,
                entity: ref.entity,
                item: { kind: 'block', id: b.id },
                text: advised(
                  `“${clip(s.text)}” calls ${name} ${hit.phrase}${whenWords}, but ${name}’s ${PROPERTY_WORDS[property]}${when ? ' then' : ''} is ${theirs.map((v) => v.value).join(' or ')} (${theirs.map((v) => v.fact).join(', ')}).`,
                ),
                details: {
                  sentence: s.text,
                  block: b.uid,
                  property,
                  written: hit.phrase,
                  ...(date ? { date: date.text } : {}),
                  facts: theirs.map((v) => ({ value: v.value, fact: v.fact })),
                },
              });
            }
          }
        }

        // b. A name the entity did not hold at the date its clause gives. W4g (ADR 0136, the owner's decision 1 of 16
        // December 2026): a later name may refer back (“Koharu's birth in 4A 175” is no claim she was called Koharu
        // then), so only a sentence that says what someone was called is checked, and only the name it says they were
        // called: “named X”, “called X”, “known as X”, “took (adopted, received) the name X”, “renamed X”, “born X”,
        // “as X then was”. The name a change leaves behind, a subject named before it, an earlier identity named
        // later: none of them is that name, so none is compared.
        // W4g (ADR 0136): a name change is known by its shape, not by its verb: the old name, a new name of the same
        // entity, and the date that new name starts (“Reuna al-Awal earned the Canthan name Fangyi on Surion 15th,
        // 4A 141”; was granted, was given, bestowed, assumed, was styled). Such a sentence is never a finding for it.
        const renamed = renamedIn(toks, dated, (e) => identityOf(e).names);
        for (const { at: k, cue, clause } of namingComplements(toks, clausesOf(toks))) {
          const ref = toks[k] as Extract<Tok, { t: 'ref' }>;
          if (renamed.has(ref.entity)) continue;
          const words = wordsIn(clause);
          if (
            words.some(
              (w) =>
                NEGATION.has(w.norm) || (OTHER_TIME.has(w.norm) && !(cue === 'as-then' && w.norm === 'then')),
            )
          )
            continue;
          if (cue !== 'born' && words.some((w) => EARLY_NAMING.has(w.norm))) continue;
          // TOOL-7 (rule 5): a name someone claims or rumours is theirs, not the page's.
          if (reported(toks, clause, clauses)) continue;
          const { names: mine, held } = identityOf(ref.entity);
          // ADR 0114, amended in W4c: only words equal to a name held at another time, and matching nothing held at
          // the date (a name, alias, given name or surname, or a whole-word part of a name; possessives aside).
          const written = normName(withoutPossessive(ref.words));
          const used = mine.filter((n) => n.norm === written);
          if (!used.length) continue;
          // W4h (ADR 0147, FB-059): “born X” says X was the name at birth, so it is judged at birth, never by another
          // clause's date (“Soraya, born Takamori Ayame, … when appointing her Flame Prophet in 4A 47”). A name the
          // order puts first is a birth name. A birth dated in this clause may belong to a later life.
          // Without either date, raise only when the order puts another name first.
          let birth: Range | null = null;
          let own: { text: string; range: Range } | null;
          if (cue === 'born') {
            const order = nameOrder(store.db, personOf(store, ref.entity));
            const first = order.ordered ? order.sequence[0] : undefined;
            const placedFirst = first && order.standing.get(first.id) !== 'aka' ? first : null;
            // A dated birth may be a later incarnation. A different clause's
            // date still cannot date the birth (FB-059, FB-080).
            own = dateInClause(clause);
            if (!own && placedFirst && normName(placedFirst.value_text ?? '') === written) continue;
            birth = identityOf(ref.entity).birth;
            if (!birth && !own) {
              if (!placedFirst || !placedFirst.value_text) continue;
              const name = whoIs(store, ref.entity);
              found.push({
                kind: 'prose',
                key: `prose:${b.uid}:${store.uidOf('entity', ref.entity)}:name:${normName(ref.words)}:birth`,
                entity: ref.entity,
                item: { kind: 'block', id: b.id },
                text: advised(
                  `“${clip(s.text)}” says ${name} was born “${ref.words}”, but ${name}’s names in order begin with “${placedFirst.value_text}” (${placedFirst.uid}).`,
                ),
                details: {
                  sentence: s.text,
                  block: b.uid,
                  written: ref.words,
                  date: 'birth',
                  then: [placedFirst.value_text],
                },
              });
              continue;
            }
          } else own = nearestDate(cue === 'as-then' ? k : clause[0]);
          const date = own ?? (birth ? { text: 'birth', range: birth } : null);
          if (!date) continue;
          const at = (f: FactRow) => {
            if (f.role === RETROSPECTIVE) return 'true';
            // A previous life's name can have no written end. Its life
            // still cannot supply the name for a later, dated birth.
            if (cue === 'born' && own && store.entity(f.subject_id).person_id !== null) {
              const life = lifeSpans.existence(f.subject_id);
              if (life?.end && !life.end.unresolved && life.end.range.hi <= date.range.lo) return 'false';
              if (life?.begin && !life.begin.unresolved && life.begin.range.lo >= date.range.hi)
                return 'false';
            }
            return judgeInterval(f, date.range);
          };
          if (heldAt(held, written, at)) continue;
          const then = mine.filter((n) => at(n.fact) === 'true');
          if (!then.length) continue;
          const name = whoIs(store, ref.entity);
          const when = own ? `in ${date.text}` : 'at birth';
          found.push({
            kind: 'prose',
            key: `prose:${b.uid}:${store.uidOf('entity', ref.entity)}:name:${normName(ref.words)}:${date.text}`,
            entity: ref.entity,
            item: { kind: 'block', id: b.id },
            text: advised(
              `“${clip(s.text)}” says ${name} was called “${ref.words}” ${when}, a name not held then (${used.map((n) => n.fact.uid).join(', ')}); then the name was ${[...new Set(then.map((n) => `“${n.text}”`))].join(' or ')}.`,
            ),
            details: {
              sentence: s.text,
              block: b.uid,
              written: ref.words,
              date: date.text,
              then: then.map((n) => n.text),
            },
          });
        }
      }
  }
  return { found, examined };
}

const clip = (s: string) => (s.length > 220 ? `${s.slice(0, 217)}…` : s);

/**
 * TOOL-7 (issue #340, rule 1): how every finding the prose check raises ends. A correct sentence may still be read as a
 * claim it does not make; an agent cannot put a prose finding aside (only the owner dismisses one), so it says so to the
 * owner rather than change correct canon to quiet the finding.
 */
export const PROSE_LEAVE_IT =
  'If the sentence is right, leave it and say so: tell the owner it stands (only the owner dismisses this finding).';
const advised = (text: string) => `${text} ${PROSE_LEAVE_IT}`;

function sameValue(theirs: string, written: string, vocab: Vocabulary, property: string): boolean {
  const a = normName(theirs);
  const b = normName(written);
  if (a === b) return true;
  // W5a (FB-005): “Ancient Menkheti” stored is the Menkheti culture written plainly.
  const plain = (n: string) => {
    const w = n.split(' ');
    return w.length > 1 && FORM_QUALIFIERS.has(w[0]!) ? w.slice(1).join(' ') : n;
  };
  if (plain(a) === plain(b)) return true;
  // Aliases: both stand for the same vocabulary value.
  const forms = (n: string) =>
    (vocab.phrases.get(n) ?? []).filter((x) => x.property === property).map((x) => normName(x.value));
  return forms(a).includes(b) || forms(b).includes(a) || forms(a).some((x) => forms(b).includes(x));
}

/**
 * References by name: a capitalised run that only one entity bears becomes a reference token. A possessive ends a name
 * (“Alvina Su’s” is Alvina, then Su’s: never one name across it).
 *
 * W4h (ADR 0147, FB-071): the longest name written is the one read. A run may hold lower-case particles and end on a
 * word like “al-Rimali” (“Salma al-Rimali”, “Soraya bint al-Noor”); a shorter name inside a longer written one is never
 * read alone (“Salma” within “Salma al-Rimali”, though no entity is called that). On an entity's own document a name it
 * holds is that entity first; words that still name several entities, with nothing to prefer one, are no reference.
 */
function withNameRefs(toks: Tok[], dict: NameDictionary, own: OwnNames | null = null): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const cap = (t: Tok | undefined): t is Extract<Tok, { t: 'word' }> =>
    t?.t === 'word' && /^\p{Lu}/u.test(t.text);
  /** A word that may end a name: capitalised, or holding a capital after a particle (“al-Rimali”). */
  const ends = (t: Tok | undefined): t is Extract<Tok, { t: 'word' }> =>
    t?.t === 'word' && (/^\p{Lu}/u.test(t.text) || NAME_TAIL.test(t.text));
  /** The words at `k` carry a written name on: a prefixed name word, or a particle before one. */
  const continues = (k: number): boolean => {
    const t = toks[k];
    if (t?.t !== 'word') return false;
    if (NAME_TAIL.test(t.text)) return true;
    return NAME_PARTICLES.has(t.norm) && ends(toks[k + 1]);
  };
  while (i < toks.length) {
    const t = toks[i]!;
    if (!cap(t)) {
      out.push(t);
      i++;
      continue;
    }
    let matched = 0;
    let who: NamedEntity[] = [];
    for (let n = Math.min(6, toks.length - i); n >= 1; n--) {
      const span = toks.slice(i, i + n);
      if (!span.every((x) => x.t === 'word') || !ends(span[span.length - 1])) continue;
      if (span.slice(0, -1).some((x) => (x as { poss?: boolean }).poss)) continue;
      const raw = span.map((x) => (x as { text: string }).text).join(' ');
      let named = dict.lookup(raw);
      if (own && own.holds(normName(raw))) named = [{ id: own.id, uid: own.uid, type: own.type, name: raw }];
      if (named.length) {
        matched = n;
        who = named;
        break;
      }
    }
    // A shorter name inside a longer written one that names nothing (or not one entity): never read alone.
    const longer =
      matched > 0 && !(toks[i + matched - 1] as { poss?: boolean }).poss && continues(i + matched);
    if (matched && who.length > 1 && own && who.some((e) => e.id === own.id))
      who = who.filter((e) => e.id === own.id);
    if (matched && who.length === 1 && !longer) {
      const span = toks.slice(i, i + matched) as Extract<Tok, { t: 'word' }>[];
      const raw = span.map((x) => x.text).join(' ');
      out.push({
        t: 'ref',
        entity: who[0]!.id,
        words: raw,
        via: 'name',
        ...(span[span.length - 1]!.poss ? { poss: true } : {}),
      });
      i += matched;
    } else if (matched) {
      // A name several entities share, or part of a longer name: no reference (never guessed), and not vocabulary.
      out.push({ t: 'gap', p: ',' });
      i += matched;
      while (continues(i)) i++;
    } else {
      out.push(t);
      i++;
    }
  }
  return out;
}

/** A name word written with its particle (“al-Rimali”, “ibn-Rashid”): it carries the name before it on. */
const NAME_TAIL = /^\p{Ll}+[-‐']\p{Lu}/u;
/** Lower-case particles inside a written name (“bint”, “von”); “of” is left out, as English uses it plainly. */
const NAME_PARTICLES = new Set(
  'al el ul bint ibn bin binti abu umm von van der den de del della di da du'.split(' '),
);

/** W4h (ADR 0147, FB-071): the entity whose own document a block is on, and the names it holds. */
interface OwnNames {
  readonly id: number;
  readonly uid: string;
  readonly type: string;
  holds(norm: string): boolean;
}

/** The entity a document is about (its person, for a life), with every name, alias, given name and surname it holds. */
function ownNamesOf(store: WikiStore, documentId: number): OwnNames | null {
  const d = store.db
    .prepare<[number], { entity_id: number | null }>('SELECT entity_id FROM documents WHERE id = ?')
    .get(documentId);
  if (!d || d.entity_id === null) return null;
  const e = store.entity(d.entity_id);
  const person = e.person_id !== null ? store.entity(e.person_id) : e;
  const norms = new Set<string>();
  for (const s of selves(store, person.id))
    for (const { value_text, property } of store.db
      .prepare<[number], { value_text: string | null; property: string }>(
        "SELECT value_text, property FROM facts WHERE subject_id = ? AND deleted = 0 AND property IN ('name', 'alias', 'given_name', 'surname')",
      )
      .all(s)) {
      if (!value_text) continue;
      const n = normName(value_text);
      norms.add(n);
      // A person's name's capitalised words are names it holds (“Salma” of Salma al-Rimali).
      if (property === 'name' && PEOPLE_TYPES.has(person.type_key))
        for (const w of value_text.split(/\s+/u)) if (/^\p{Lu}/u.test(w)) norms.add(normName(w));
    }
  return { id: person.id, uid: person.uid, type: person.type_key, holds: (n) => norms.has(n) };
}
const PEOPLE_TYPES = new Set(['character', 'incarnation']);

/** The dates a sentence may write: a day of a month (with or without its year), a month and year, or a year. */
function proseDateRegex(store: WikiStore, wikiId: number): RegExp | null {
  const cal = store.calendar(wikiId);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const eras = cal.calendar.engine.eras.map((e) => esc(e.abbr)).filter(Boolean);
  if (!eras.length) return null;
  const era = `(?:${eras.join('|')})\\s+\\d[\\d,]*\\b`;
  const months = cal.definition.months.map((m) => esc(m.name));
  if (!months.length) return new RegExp(`\\b${era}`, 'gu');
  const month = `(?:${months.join('|')})`;
  const day = `\\d{1,2}(?:st|nd|rd|th)?\\b`;
  return new RegExp(`\\b(?:${month}\\s+${day}(?:,?\\s*${era})?|${month},?\\s+${era}|${era})`, 'gu');
}

/** An era and year at the end of a written date (“3A 67”). */
function eraYearRegex(store: WikiStore, wikiId: number): RegExp | null {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const eras = store
    .calendar(wikiId)
    .calendar.engine.eras.map((e) => esc(e.abbr))
    .filter(Boolean);
  return eras.length ? new RegExp(`(?:${eras.join('|')})\\s+\\d[\\d,]*\\b`, 'u') : null;
}

function readDate(
  store: WikiStore,
  wikiId: number,
  cal: ReturnType<WikiStore['calendar']>,
  text: string,
): { text: string; range: Range } | null {
  const spec = cleanTextDate(cal, text.trim());
  if (!spec) return null;
  try {
    const r = store.positionsOf(wikiId, { start: null, end: null, value: spec }).value;
    return r ? { text: text.trim(), range: r } : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------- d. deductions

/** d. Necessary deductions whose sources changed (stale), and the passages that show them. */
export function checkDeductions(
  store: WikiStore,
  wikiId: number,
  changed: readonly Changed[],
  /** W4d.1 (ADR 0128, item 3): facts to examine again besides those changed. */
  extra: readonly number[] = [],
): { found: Found[]; examined: Set<string> } {
  const db = store.db;
  const examined = new Set<string>();
  const facts = new Set<number>(extra);
  for (const c of changed) {
    if (c.kind !== 'fact') continue;
    facts.add(c.id);
    for (const { from_id } of db
      .prepare<[number], { from_id: number }>(
        "SELECT from_id FROM refs WHERE to_kind = 'fact' AND to_id = ? AND rel = 'source' AND from_kind = 'fact'",
      )
      .all(c.id))
      facts.add(from_id);
  }
  const found: Found[] = [];
  const passages = db.prepare<[number], { from_id: number }>(
    "SELECT from_id FROM refs WHERE to_kind = 'fact' AND to_id = ? AND rel = 'factref' AND from_kind = 'block'",
  );
  const retracted = db.prepare<[string], { deleted: number }>('SELECT deleted FROM facts WHERE uid = ?');
  for (const id of facts) {
    examined.add(`fact:${id}`);
    const blocks = passages.all(id).map((r) => r.from_id);
    for (const b of blocks) examined.add(`block:${b}`);
    const f = store.fact(id);
    if (f.deleted) continue;
    if (f.status === 'established') {
      // WRITE-5: an established fact citing a retracted fact gets the finding a deduction gets when its source changes.
      const gone = (JSON.parse(f.sources) as string[]).filter((u) => retracted.get(u)?.deleted === 1);
      if (gone.length)
        found.push({
          kind: 'deduction',
          key: `deduction:${f.uid}`,
          entity: f.subject_id,
          item: { kind: 'fact', id: f.id },
          text: `${whoIs(store, f.subject_id)}’s ${f.property}${f.value_text ? ` (${f.value_text})` : ''} (${f.uid}) cites ${gone.join(', ')}, which has been retracted since: check that it still stands, then cite something else or nothing.`,
          details: { fact: f.uid, sources: gone },
        });
      continue;
    }
    if (f.status !== 'deduction' || f.stale !== 1) continue;
    const name = whoIs(store, f.subject_id);
    const sources = JSON.parse(f.sources) as string[];
    const what = `${name}’s ${f.property}${f.value_text ? ` (${f.value_text})` : ''}`;
    found.push({
      kind: 'deduction',
      key: `deduction:${f.uid}`,
      entity: f.subject_id,
      item: { kind: 'fact', id: f.id },
      text: `${what} is a necessary deduction (${f.uid}) from ${sources.join(', ')}, and one of those has changed since: check that it still follows, then set it again.`,
      details: { fact: f.uid, sources },
    });
    for (const blockId of blocks) {
      const b = store.block(blockId);
      if (b.deleted) continue;
      found.push({
        kind: 'deduction',
        key: `deduction:${f.uid}:${b.uid}`,
        entity: f.subject_id,
        item: { kind: 'block', id: b.id },
        text: `Block ${b.uid} shows ${what}, a necessary deduction whose sources have changed since (${f.uid}).`,
        details: { fact: f.uid, block: b.uid },
      });
    }
  }
  return { found, examined };
}

// ----------------------------------------------------------------------------------------------------- the names

/** A name to resolve before the revision applies, with the entities it might be. */
export interface UnresolvedName {
  readonly name: string;
  readonly blocks: string[];
  readonly sentence: string;
  /**
   * Entities it might be (link one with resolve_name), best first (W4d.2, ADR 0129): the document's own subject, then
   * entities its blocks mention (a shortened form of either: “Viceroy” after HMS Viceroy), then the rest bearing this
   * very name, images last. Each says its type and why it is offered; the choice is always the author's.
   */
  readonly candidates: Candidate[];
}

/** A name's possible entity, with why it is offered. */
export interface Candidate {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
  readonly why?:
    | 'the document’s subject'
    | 'a party to the document’s subject'
    | 'a participant in the document’s subject'
    | 'mentioned in this document'
    | 'same name'
    | 'an image of that name';
}

/** Where a name was written: its document's subject and the entities the document mentions (ids, persons for lives). */
interface Place {
  readonly subject: number | null;
  readonly mentioned: number[];
}

/**
 * W4d.2 (ADR 0129; BR-001, BR-009): the entities a name might be, best first. The document's subject and the entities
 * its blocks mention come first when their names hold the name's words (a shortened form), then the entities that bear
 * exactly this name, those of the subject's type before others and images last. Never a choice: a list to choose from.
 *
 * FB-139 (the owner's rule 5): only a person (a life counts as its person) is offered for a part of its name, as the
 * document's subject; any other subject only for its whole name. A relationship or an event, wherever it stands, is
 * offered for its whole name only, and on its own page its parties or participants whose name fits come first.
 */
export function candidatesFor(
  store: WikiStore,
  dict: NameDictionary,
  name: string,
  place: Place | null,
): Candidate[] {
  const exact = dict.lookup(name);
  const exactIds = new Set(exact.map((e) => e.id));
  const near = new Set(dict.partOf(name).map((e) => e.id));
  const out = new Map<number, Candidate>();
  const add = (id: number, why: NonNullable<Candidate['why']>) => {
    if (out.has(id)) return;
    const e = store.entity(id);
    if (e.deleted) return;
    out.set(id, { uid: e.uid, name: e.display_name, type: e.type_key, why });
  };
  const typeOf = (id: number) => store.entity(id).type_key;
  if (place) {
    if (place.subject !== null) {
      const type = typeOf(place.subject);
      if (WHOLE_NAME_ONLY.has(type))
        for (const id of partiesOf(store, place.subject))
          if (near.has(id) || exactIds.has(id))
            add(
              id,
              type === 'event'
                ? 'a participant in the document’s subject'
                : 'a party to the document’s subject',
            );
      if (exactIds.has(place.subject) || (near.has(place.subject) && PEOPLE_TYPES.has(type)))
        add(place.subject, 'the document’s subject');
    }
    for (const id of place.mentioned)
      if (exactIds.has(id) || (near.has(id) && !WHOLE_NAME_ONLY.has(typeOf(id))))
        add(id, 'mentioned in this document');
  }
  const subjectType = place?.subject != null ? store.entity(place.subject).type_key : null;
  const rank = (e: NamedEntity) => (e.type === 'image' ? 2 : e.type === subjectType ? 0 : 1);
  for (const e of [...exact].sort((a, b) => rank(a) - rank(b)))
    add(e.id, e.type === 'image' ? 'an image of that name' : 'same name');
  return [...out.values()];
}

/** FB-139: the types offered for their whole name only (never for a part of it), whose parties come first on their page. */
const WHOLE_NAME_ONLY: ReadonlySet<string> = new Set(['relationship', 'event']);

/** FB-139: a relationship's parties or an event's participants (persons for lives), in the order recorded. */
export function partiesOf(store: WikiStore, entityId: number): number[] {
  const out: number[] = [];
  for (const r of store.db
    .prepare<[number], { id: number; person_id: number | null }>(
      `SELECT v.id, v.person_id FROM facts f JOIN entities v ON v.id = f.value_entity
        WHERE f.subject_id = ? AND f.property = 'participant' AND f.deleted = 0 AND v.deleted = 0 ORDER BY f.id`,
    )
    .all(entityId)) {
    const id = r.person_id ?? r.id;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** A document's place for names (cached per pass): its subject and the entities its blocks mention, in order. */
function placesOf(store: WikiStore): (documentId: number, also?: readonly BlockContent[]) => Place {
  const cache = new Map<number, Place>();
  const doc = store.db.prepare<[number], { entity_id: number }>(
    'SELECT entity_id FROM documents WHERE id = ?',
  );
  const blocks = store.db.prepare<[number], { content: string }>(
    'SELECT content FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position, id',
  );
  const person = (id: number) => {
    const e = store.entity(id);
    return e.person_id ?? e.id;
  };
  return (documentId, also = []) => {
    const hit = cache.get(documentId);
    if (hit && !also.length) return hit;
    const subject = doc.get(documentId)?.entity_id;
    const mentioned: number[] = [];
    const seen = new Set<number>();
    const note = (uid: string) => {
      try {
        const id = person(store.entity(uid).id);
        if (!seen.has(id)) {
          seen.add(id);
          mentioned.push(id);
        }
      } catch {
        // A mention of an entity that is gone: not a candidate.
      }
    };
    const contents = [...blocks.all(documentId).map((r) => JSON.parse(r.content) as BlockContent), ...also];
    for (const c of contents) for (const uid of referencesOf(c).entities) note(uid);
    const out = { subject: subject === undefined ? null : person(subject), mentioned };
    if (!also.length) cache.set(documentId, out);
    return out;
  };
}

/**
 * W4d.2 (ADR 0129): the recogniser's view of a wiki for one pass. `chosen` adds names the revision itself settles
 * (a resolve_name or a stub's name), so that a name written whole with a possessive (“Tarihm's Honour”) stays whole.
 */
export function contextOf(
  store: WikiStore,
  wikiId: number,
  dict: NameDictionary,
  chosen: (norm: string) => boolean = () => false,
): NameContext {
  return nameContext(
    store.db,
    wikiId,
    dict,
    calendarWordsOf(store, wikiId),
    (norm, raw) => chosen(norm) || chosen(bareName(raw)) || dict.has(norm, raw),
  );
}

/** A `resolve_name` operation's choice, by normalised name. */
export interface NameChoice {
  readonly name: string;
  readonly entity?: string;
  readonly notEntity?: string;
  /** W4g.2 (FB-052): the blocks (uids) this choice links the name in; absent, every block the revision changed. */
  readonly blocks?: readonly string[];
}

/** W3b.2: an edited block's names that were there before and are still not linked: information, never refused. */
export interface AlsoUnlinked {
  readonly block: string;
  readonly names: string[];
  /**
   * W4a (ADR 0119, L4): the entities those names already find (“Salahad Desert” → e_…, place), so that linking one is a
   * single step (names: {name, entity}). A name that finds none is not listed here.
   */
  readonly entities?: { name: string; uid: string; type: string }[];
}

/** A block's plain words (mentions left out), possessives set aside, normalised: what was written before. */
function plainWords(content: BlockContent): string[] {
  const out: string[] = [];
  for (const run of runsOf(content)) {
    let text = '';
    for (const i of run) text += i.type === 'text' ? i.text : ' | ';
    out.push(normName(text.replace(/(\p{L})['’]s(?![\p{L}\p{N}])/gu, '$1')));
  }
  return out;
}

/**
 * FB-137, FB-139: what every pass over names shares (the names phase, the editor's offer, the unlinked-name findings and
 * their recheck), so that they never disagree.
 *
 * - Rule 2: a name remembered as “not an entity” stays silenced only while no entity holds it (as a name, an alias or a
 *   given name, or as one word of a person's name that is not only their surname). Tested as it is read, so a decision
 *   made before its entity existed stops once the entity is created, and those already stored need no migration.
 * - Rule 4: a name already linked in the block is not asked about again: when exactly one entity the block links holds
 *   it (any of its names, or one word of a person's name), the bridge links it there.
 * - Rule 5: the candidates ({@link candidatesFor}).
 * - Rule 6: a short name is never linked inside a longer name the dictionary holds for another entity
 *   ({@link NameRules.inLonger}); the recogniser reads such a name whole (src/wiki/checks/names.ts).
 */
export class NameRules {
  private readonly decidedRow;
  private readonly heldBy = new Map<number, ReadonlySet<string>>();
  private readonly nameFacts;

  constructor(
    readonly store: WikiStore,
    readonly wikiId: number,
    readonly dict: NameDictionary = new NameDictionary(store.db, wikiId),
  ) {
    this.decidedRow = store.db.prepare<[number, string], { norm: string }>(
      'SELECT norm FROM name_decisions WHERE wiki_id = ? AND norm = ?',
    );
    this.nameFacts = store.db.prepare<[number], { value_text: string | null; property: string }>(
      "SELECT value_text, property FROM facts WHERE subject_id = ? AND deleted = 0 AND property IN ('name', 'alias', 'given_name', 'surname')",
    );
  }

  /** Whether a “not an entity” decision is stored for the name (written with or without its possessive). */
  decided(name: string): boolean {
    return (
      !!this.decidedRow.get(this.wikiId, normName(name)) || !!this.decidedRow.get(this.wikiId, bareName(name))
    );
  }

  /** Rule 2: the name is remembered as not an entity, and no entity holds it. */
  remembered(h: NameHit): boolean {
    return this.decided(h.name) && this.dict.holders(h.name).length === 0;
  }

  /** The entity (a person for a life) that holds a name, for saying why a decision is not remembered; null if none. */
  holder(name: string): NamedEntity | null {
    return this.dict.holders(name)[0] ?? null;
  }

  /** Rule 4: the entities a block links (persons for lives), with `also` (uids the revision is linking in it). */
  linkedIn(content: BlockContent, also: readonly string[] = []): number[] {
    const out: number[] = [];
    for (const uid of [...referencesOf(content).entities, ...also])
      try {
        const e = this.store.follow(this.store.entity(uid));
        const id = e.person_id ?? e.id;
        if (!e.deleted && !out.includes(id)) out.push(id);
      } catch {
        // A mention of an entity that is gone: links nothing.
      }
    return out;
  }

  /** Every name, alias, given name and surname an entity holds (normalised), and each word of a person's names. */
  namesOf(id: number): ReadonlySet<string> {
    const hit = this.heldBy.get(id);
    if (hit) return hit;
    const norms = new Set<string>();
    const person = PEOPLE_TYPES.has(this.store.entity(id).type_key);
    for (const s of selves(this.store, id))
      for (const { value_text, property } of this.nameFacts.all(s)) {
        if (!value_text) continue;
        norms.add(normName(value_text));
        norms.add(bareName(value_text));
        if (person && property !== 'alias')
          for (const w of bareName(value_text).split(' ')) if (w) norms.add(w);
      }
    this.heldBy.set(id, norms);
    return norms;
  }

  /** Rule 4: those of the linked entities that hold the name. */
  fit(h: NameHit, linked: readonly number[]): number[] {
    const norm = bareName(h.name);
    return linked.filter((id) => {
      const held = this.namesOf(id);
      return held.has(h.norm) || held.has(norm);
    });
  }

  /** Rule 5. */
  candidates(name: string, place: Place | null): Candidate[] {
    return candidatesFor(this.store, this.dict, name, place);
  }

  /**
   * Rule 6: written words, a longer name around a short one, that the dictionary holds for an entity other than the one
   * the short name is being linked to (persons for lives). The longer name of the same entity does not stop it.
   */
  inLonger = (text: string, entity: string): boolean => {
    let target: number | null = null;
    try {
      const e = this.store.follow(this.store.entity(entity));
      target = e.person_id ?? e.id;
    } catch {
      target = null;
    }
    return this.dict.lookup(text).some((e) => e.id !== target);
  };
}

/** FB-137, FB-139: a link the bridge made itself (rule 4), or one asked for that was not made (never reported as made). */
export interface NameLink {
  readonly name: string;
  readonly entity: string;
  readonly block?: string;
}

/**
 * The names phase: every proper name the revision ADDED or CHANGED in prose (W3b.2: the block's words diffed against
 * what they were before the revision, in any block it changed) that is not a mention must be linked (resolve_name with
 * an entity, which turns its plain words into a mention), made a stub in this revision (a create_entity with that
 * name, linked the same way), or marked "not an entity" (remembered per wiki). A block whose only change is where its
 * mentions point is not changed prose. A name that was already in the words before and is still not linked is listed
 * as information ("also unlinked in this block"), never refused; a resolve_name for it still links it. Returns those
 * still unresolved; the blocks are rewritten with the links.
 *
 * FB-137 (the owner's rules 1 to 4): an entity or a stub chosen in the revision links the name whatever was remembered;
 * a remembered decision applies only while no entity holds the name; a name the block already links to exactly one
 * entity is linked to it by the bridge (`linked`); a choice that linked nothing is said (`notLinked`), never reported as
 * made. FB-139 (rule 6): a short name is never linked inside a longer name another entity holds.
 */
export function namesPhase(
  store: WikiStore,
  wikiId: number,
  changed: readonly Changed[],
  choices: ReadonlyMap<string, readonly NameChoice[]>,
  stubs: ReadonlyMap<string, string>,
  rewrite: (blockId: number, content: BlockContent) => void,
  dict = new NameDictionary(store.db, wikiId),
): { open: UnresolvedName[]; alsoUnlinked: AlsoUnlinked[]; linked: NameLink[]; notLinked: NameLink[] } {
  const rules = new NameRules(store, wikiId, dict);
  const bareChoices = new Map([...choices].map(([k, v]) => [bareName(v[0]?.name || k), v] as const));
  const bareStubs = new Map([...stubs].map(([k, v]) => [bareName(k), v] as const));
  // W4g.2 (FB-052): a choice given with blocks links the name in those blocks only (one name may mean two entities:
  // Shenxia the place in one block, the polity in another); a choice without blocks, in every changed block.
  const choiceOf = (h: NameHit, block: string) => {
    const list = choices.get(h.norm) ?? bareChoices.get(bareName(h.name)) ?? [];
    return list.find((c) => c.blocks?.includes(block)) ?? list.find((c) => !c.blocks);
  };
  const stubOf = (h: NameHit) => stubs.get(h.norm) ?? bareStubs.get(bareName(h.name));
  const ctx = contextOf(
    store,
    wikiId,
    dict,
    (n) => choices.has(n) || stubs.has(n) || bareChoices.has(n) || bareStubs.has(n),
  );
  const placeOf = placesOf(store);
  const open = new Map<string, UnresolvedName & { blocks: string[] }>();
  const alsoUnlinked: AlsoUnlinked[] = [];
  const linked: NameLink[] = [];
  /** The choices (without blocks) that linked the name somewhere. */
  const made = new Set<NameChoice>();
  // What the revision's blocks said before it, all together: a name moved between them was not written anew.
  const before: string[] = [];
  for (const c of changed)
    if (c.kind === 'block' && c.before && !isDeleted(c.before))
      before.push(...plainWords(c.before.content as BlockContent));
  const wasThere = (h: NameHit) => {
    const norm = bareName(h.name);
    return before.some((t) => ` ${t} `.includes(` ${norm} `));
  };
  for (const c of wordsChanged(changed)) {
    const b = store.block(c.id);
    let content = JSON.parse(b.content) as BlockContent;
    if (content.type === 'code') continue;
    const hits = namesIn(content, ctx);
    const links = new Map<string, { entity: string; hit: NameHit; choice?: NameChoice }>();
    const also: string[] = [];
    const rest: NameHit[] = [];
    for (const h of hits) {
      const choice = choiceOf(h, b.uid);
      // Rule 3: “not an entity” settles the name in this revision's blocks (stored only when no entity holds it).
      if (choice?.notEntity !== undefined) continue;
      // Rule 1: an entity or a stub given in the revision links the name, whatever was remembered.
      const target = choice?.entity ?? stubOf(h);
      if (target) {
        links.set(h.name, { entity: target, hit: h, ...(choice ? { choice } : {}) });
        continue;
      }
      if (!rules.remembered(h)) rest.push(h);
    }
    const linkedHere = rest.length
      ? rules.linkedIn(
          content,
          [...links.values()].map((l) => l.entity),
        )
      : [];
    for (const h of rest) {
      if (wasThere(h)) {
        if (!also.some((x) => normName(x) === h.norm)) also.push(h.name);
        continue;
      }
      // Rule 4: words this revision wrote naming the one entity the block links.
      const fit = rules.fit(h, linkedHere);
      if (fit.length === 1) {
        const uid = store.entity(fit[0]!).uid;
        if (!links.has(h.name)) {
          links.set(h.name, { entity: uid, hit: h });
          linked.push({ name: h.name, entity: uid, block: b.uid });
        }
        continue;
      }
      const prev = open.get(h.norm);
      if (prev) {
        if (!prev.blocks.includes(b.uid)) prev.blocks.push(b.uid);
        continue;
      }
      open.set(h.norm, {
        name: h.name,
        blocks: [b.uid],
        sentence: clip(h.sentence),
        candidates: rules.candidates(h.name, placeOf(b.document_id)),
      });
    }
    if (also.length) {
      const entities = also.flatMap((name) =>
        dict.lookup(name).map((e) => ({ name, uid: e.uid, type: e.type })),
      );
      alsoUnlinked.push({ block: b.uid, names: also, ...(entities.length ? { entities } : {}) });
    }
    if (links.size) {
      const was = content;
      content = linkNames(content, links, { inLonger: rules.inLonger });
      // A choice counts as made only where its words became a mention.
      for (const l of links.values())
        if (l.choice && mentionsOf(content, l.entity) > mentionsOf(was, l.entity)) made.add(l.choice);
      rewrite(b.id, content);
    }
  }
  const notLinked: NameLink[] = [];
  for (const list of choices.values())
    for (const c of list)
      if (c.entity !== undefined && !c.blocks && !made.has(c))
        notLinked.push({ name: c.name, entity: c.entity });
  return { open: [...open.values()], alsoUnlinked, linked, notLinked };
}

/** How many mentions of an entity (by uid) a block holds. */
function mentionsOf(content: BlockContent, entity: string): number {
  let n = 0;
  for (const run of runsOf(content))
    for (const i of run) if (i.type === 'mention' && i.entity === entity) n++;
  return n;
}

/**
 * W4c.1 (ADR 0122): the names the owner's unsaved words bring in, for the editor to offer (link, make a stub, or mark
 * not an entity), with the same recogniser and the same rules as the names phase: only words added or changed (a name
 * already in the blocks' words before is not offered), names decided not entities left out (FB-137: while no entity
 * holds them), names the block already links to one entity left out (the bridge links them on saving), mentions never.
 * Nothing is written. `items` are the blocks as the editor has them, each with what it said when the editor opened it
 * (null for a new block).
 */
export function offerNames(
  store: WikiStore,
  wikiId: number,
  items: readonly { uid: string | null; before: BlockContent | null; content: BlockContent }[],
  dict = new NameDictionary(store.db, wikiId),
  document: number | null = null,
): UnresolvedName[] {
  const rules = new NameRules(store, wikiId, dict);
  const ctx = contextOf(store, wikiId, dict);
  const place =
    document === null
      ? null
      : placesOf(store)(
          document,
          items.map((it) => it.content),
        );
  const before: string[] = [];
  for (const it of items) if (it.before) before.push(...plainWords(it.before));
  const wasThere = (norm: string) => before.some((t) => ` ${t} `.includes(` ${norm} `));
  const open = new Map<string, UnresolvedName & { blocks: string[] }>();
  for (const it of items) {
    if (it.content.type === 'code') continue;
    const hits = namesIn(it.content, ctx);
    const linkedHere = hits.length ? rules.linkedIn(it.content) : [];
    for (const h of hits) {
      if (rules.remembered(h) || wasThere(bareName(h.name))) continue;
      if (rules.fit(h, linkedHere).length === 1) continue;
      const prev = open.get(h.norm);
      if (prev) {
        if (it.uid && !prev.blocks.includes(it.uid)) prev.blocks.push(it.uid);
        continue;
      }
      open.set(h.norm, {
        name: h.name,
        blocks: it.uid ? [it.uid] : [],
        sentence: clip(h.sentence),
        candidates: rules.candidates(h.name, place),
      });
    }
  }
  return [...open.values()];
}

/**
 * W4g (ADR 0136, FB-047): a block whose stored text holds mention syntax as plain text (`[[`, stored from an escaped
 * `\[\[`): what an edit that wrote a mention inside another mention's words left before such an edit was refused. A
 * finding of kind `mention` on the block, found again while the block still holds it; an edit that repairs the block
 * (the mention rewritten, the inner name as words) resolves it.
 */
export function mentionSyntaxFound(
  store: WikiStore,
  blockIds: Iterable<number>,
): { found: Found[]; examined: Set<string> } {
  const found: Found[] = [];
  const examined = new Set<string>();
  const get = store.db.prepare<
    [number],
    { uid: string; text: string; deleted: number; entity_id: number | null }
  >(
    'SELECT b.uid, b.text, b.deleted, d.entity_id FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.id = ?',
  );
  for (const id of blockIds) {
    examined.add(`block:${id}`);
    const b = get.get(id);
    if (!b || b.deleted) continue;
    const at = b.text.indexOf('[[');
    if (at < 0) continue;
    const where = clip(b.text.slice(Math.max(0, at - 40), at + 80));
    found.push({
      kind: 'mention',
      key: `mention:${b.uid}`,
      entity: b.entity_id,
      item: { kind: 'block', id },
      text:
        `Block ${b.uid} holds mention syntax as plain text (“${where}”), left by an edit that wrote a mention inside ` +
        `another mention’s words. Repair it: one mention for the words that name the entity, any name inside them as ` +
        `plain words, and no \\[\\[ left.`,
      details: { block: b.uid, at: where },
    });
  }
  return { found, examined };
}

/**
 * W4c.1 (ADR 0122): the owner's names are suggested, never blocked. A name the owner's revision added and left
 * unlinked is a finding of kind `unlinked_name` on its block, listed for enrichment (wiki_findings). And an open one is
 * found again while its block still has the name in plain words (not linked, not decided): a later edit that links it,
 * or a decision that it is not an entity, resolves it.
 */
export function unlinkedNames(
  store: WikiStore,
  wikiId: number,
  changed: readonly Changed[],
  owners: readonly UnresolvedName[],
  dict: NameDictionary,
): { found: Found[]; examined: Set<string> } {
  const found: Found[] = [];
  const examined = new Set<string>();
  const entityOfBlock = store.db.prepare<[number], { entity_id: number | null }>(
    'SELECT d.entity_id FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.id = ?',
  );
  const make = (
    blockUid: string,
    n: { name: string; sentence: string; candidates: UnresolvedName['candidates'] },
  ) => {
    const b = store.block(blockUid);
    const norm = normName(n.name);
    found.push({
      kind: 'unlinked_name',
      key: `unlinked_name:${b.uid}:${norm}`,
      entity: entityOfBlock.get(b.id)?.entity_id ?? null,
      item: { kind: 'block', id: b.id },
      text: `“${n.name}” is not linked to an entity (“${n.sentence}”). Link it, make a stub, or mark it not an entity.`,
      details: { name: n.name, norm, block: b.uid, candidates: n.candidates },
    });
  };
  for (const n of owners) for (const blockUid of n.blocks) make(blockUid, n);
  const open = store.db.prepare<[number], { details: string }>(
    "SELECT details FROM findings WHERE kind = 'unlinked_name' AND item_kind = 'block' AND item_id = ? AND state = 'open'",
  );
  const rules = new NameRules(store, wikiId, dict);
  // W4e (ADR 0132): a block brought back from a retired document looks again at what its retirement resolved.
  const retired = store.db.prepare<[number, string], { details: string }>(
    "SELECT details FROM findings WHERE kind = 'unlinked_name' AND item_kind = 'block' AND item_id = ? AND state = 'resolved' AND reason = ?",
  );
  const ctx = contextOf(store, wikiId, dict);
  for (const c of changed) {
    if (c.kind !== 'block') continue;
    examined.add(`block:${c.id}`);
    const rows =
      isDeleted(c.before) && !isDeleted(c.after)
        ? [...open.all(c.id), ...retired.all(c.id, RETIRED_FINDING_REASON)]
        : open.all(c.id);
    if (!rows.length) continue;
    const b = store.block(c.id);
    if (b.deleted) continue;
    const content = JSON.parse(b.content) as BlockContent;
    const hits = namesIn(content, ctx);
    const linkedHere = rules.linkedIn(content);
    for (const r of rows) {
      const d = JSON.parse(r.details) as {
        name: string;
        norm: string;
        candidates?: UnresolvedName['candidates'];
      };
      // FB-137: still a plain name, not remembered as no entity (while none holds it), and not one the block already
      // links to one entity.
      const hit = hits.find((h) => h.norm === d.norm || bareName(h.name) === d.norm);
      if (!hit || rules.remembered(hit) || rules.fit(hit, linkedHere).length === 1) continue;
      if (found.some((f) => f.key === `unlinked_name:${b.uid}:${d.norm}`)) continue;
      make(b.uid, { name: d.name, sentence: clip(hit.sentence), candidates: d.candidates ?? [] });
    }
  }
  return { found, examined };
}

/**
 * W4d.2 (ADR 0129): the keys of the `unlinked_name` findings still found in these blocks under the recogniser as it is
 * now (a name still in plain words, not decided not an entity), for the start-up recheck: those not among them resolve.
 * FB-137: under the shared rules ({@link NameRules}): a decision applies only while no entity holds the name, and a name
 * the block already links to one entity is not asked about.
 */
export function unlinkedNameKeys(store: WikiStore, wikiId: number, blockIds: readonly number[]): Set<string> {
  const dict = new NameDictionary(store.db, wikiId);
  const ctx = contextOf(store, wikiId, dict);
  const rules = new NameRules(store, wikiId, dict);
  const out = new Set<string>();
  for (const id of blockIds) {
    const b = store.block(id);
    if (b.deleted) continue;
    const content = JSON.parse(b.content) as BlockContent;
    const hits = namesIn(content, ctx);
    const linkedHere = hits.length ? rules.linkedIn(content) : [];
    for (const h of hits) {
      if (rules.remembered(h) || rules.fit(h, linkedHere).length === 1) continue;
      out.add(`unlinked_name:${b.uid}:${h.norm}`);
      out.add(`unlinked_name:${b.uid}:${bareName(h.name)}`);
    }
  }
  return out;
}

/** The calendar's month, weekday and era names (lower case): never proper names of entities. */
export function calendarWordsOf(store: WikiStore, wikiId: number): Set<string> {
  const cal = store.calendar(wikiId);
  const out = new Set<string>();
  for (const m of cal.definition.months) for (const w of m.name.split(/\s+/u)) out.add(w.toLowerCase());
  for (const w of (cal.definition as { weekdays?: { name: string }[] }).weekdays ?? [])
    for (const x of w.name.split(/\s+/u)) out.add(x.toLowerCase());
  for (const e of cal.calendar.engine.eras) for (const x of e.name.split(/\s+/u)) out.add(x.toLowerCase());
  return out;
}

/** FB-139: how {@link linkNames} keeps a short name out of a longer one (rule 6). */
export interface LinkGuard {
  /** Whether these written words are a longer name the dictionary holds for an entity other than `entity` (a uid). */
  readonly inLonger?: (text: string, entity: string) => boolean;
  /** Told of each occurrence left unlinked for that reason: the name, and the longer name it was written inside. */
  readonly skipped?: (name: string, longer: string) => void;
}

/** The words of written text, as the recogniser reads them (a hyphen or an apostrophe inside a word keeps it whole). */
const WORDS = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’‐-]*/gu;
/** How many words a longer name may reach past a short one on either side. */
const LONGER_REACH = 3;

/**
 * Turns each name's plain words into a mention of the entity it was linked to (the words kept as written).
 *
 * FB-139 (rule 6): with a guard, an occurrence written inside a longer name the dictionary holds for another entity
 * (“Tamae” in “Tamae no-Hoshi”) is left as it is. When both are chosen, the longer goes first, as before.
 */
export function linkNames(
  content: BlockContent,
  links: ReadonlyMap<string, { entity: string }>,
  guard: LinkGuard = {},
): BlockContent {
  const names = [...links.keys()].sort((a, b) => b.length - a.length);
  if (!names.length) return content;
  // W4d.2 (BR-017): a name matches written with a possessive inside it or without, either apostrophe. W4h (ADR 0147,
  // FB-058): any apostrophe, dash or space of the typographic fold matches any other; the prose keeps its own.
  const APOS = TYPOGRAPHIC_CLASS["'"]!;
  const esc = (s: string) =>
    foldTypography(s)
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/'/g, APOS)
      .replace(/-/g, TYPOGRAPHIC_CLASS['-']!)
      .replace(/ /g, `(?:${APOS}s)?\\s+`);
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.map(esc).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
  type Text = Extract<Inline, { type: 'text' }>;
  /** A stretch of plain text inlines (no link): a name may cross their marks (“Mehrana **al-Khalid**”). */
  const stretch = (parts: Text[]): Inline[] => {
    const whole = parts.map((p) => p.text).join('');
    const starts: number[] = [];
    let at = 0;
    for (const p of parts) {
      starts.push(at);
      at += p.text.length;
    }
    /** The parts' text between two offsets, each piece keeping its own marks. */
    const slice = (from: number, to: number): Inline[] => {
      const out: Inline[] = [];
      parts.forEach((p, k) => {
        const lo = Math.max(from, starts[k]!);
        const hi = Math.min(to, starts[k]! + p.text.length);
        if (hi > lo) out.push({ ...p, text: p.text.slice(lo - starts[k]!, hi - starts[k]!) });
      });
      return out;
    };
    const words = guard.inLonger
      ? [...whole.matchAll(WORDS)].map((w) => ({ from: w.index, to: w.index + w[0].length }))
      : [];
    /** The longer name the dictionary holds for another entity, written around these offsets; null if none. */
    const longerAround = (from: number, to: number, entity: string): string | null => {
      const first = words.findIndex((w) => w.from >= from);
      let lastWord = -1;
      words.forEach((w, k) => {
        if (w.to <= to) lastWord = k;
      });
      if (first < 0 || lastWord < first) return null;
      const joined = (x: number) => /^\s+$/u.test(whole.slice(words[x]!.to, words[x + 1]!.from));
      for (let a = first; a >= Math.max(0, first - LONGER_REACH); a--) {
        if (a < first && !joined(a)) break;
        for (let b = lastWord; b <= Math.min(words.length - 1, lastWord + LONGER_REACH); b++) {
          if (b > lastWord && !joined(b - 1)) break;
          if (a === first && b === lastWord) continue;
          const text = whole.slice(words[a]!.from, words[b]!.to);
          if (guard.inLonger!(text, entity)) return text;
        }
      }
      return null;
    };
    const out: Inline[] = [];
    let last = 0;
    for (const m of whole.matchAll(re)) {
      const key =
        names.find((n) => normName(n) === normName(m[0])) ??
        names.find((n) => bareName(n) === bareName(m[0]));
      const to = key ? links.get(key) : undefined;
      if (!to) continue;
      if (guard.inLonger) {
        const longer = longerAround(m.index, m.index + m[0].length, to.entity);
        if (longer !== null) {
          guard.skipped?.(key!, longer);
          continue;
        }
      }
      out.push(...slice(last, m.index));
      // W4h (ADR 0147, FB-064): the mention carries the marks every one of its words had (“**Mehrana al-Azraq**”,
      // the start of a bold run, a whole one); the run's other words keep theirs.
      const pieces = slice(m.index, m.index + m[0].length) as Text[];
      const marks = MARKS.filter(
        (k): k is MentionMark => k !== 'code' && pieces.every((x) => (x.marks ?? []).includes(k)),
      );
      out.push({ type: 'mention', entity: to.entity, words: m[0], ...(marks.length ? { marks } : {}) });
      last = m.index + m[0].length;
    }
    if (last === 0) return parts;
    out.push(...slice(last, whole.length));
    return out;
  };
  return mapRuns(content, (run) => {
    const out: Inline[] = [];
    let buf: Text[] = [];
    const flush = () => {
      if (buf.length) out.push(...stretch(buf));
      buf = [];
    };
    for (const i of run) {
      // A name written as a link's text keeps its link: it is resolved, but not turned into a mention (the address
      // would be lost).
      if (i.type === 'text' && !i.href) buf.push(i);
      else {
        flush();
        out.push(i);
      }
    }
    flush();
    return out;
  });
}

/** The kinds of finding the revision checks raise and resolve (identity copies are the import's). */
export const REVISION_KINDS: readonly FindingKind[] = ['lifespan', 'prose', 'deduction'];

/**
 * W4c.2 (ADR 0123): the most passages a changed identity value sends back to the prose check (those mentioning the
 * entity, newest first). Older passages past it are checked when they are next edited: the bound keeps a save of a much
 * mentioned entity's race quick (300 passages re-read and flagged took about 20 ms on the fixture world).
 */
export const PROSE_RECHECK_MENTIONS = 1_000;

/**
 * Blocks to examine again for the prose check: those with open prose findings on entities whose identity facts this
 * revision changed (so they resolve), and (W4c.2, ADR 0123) the passages that mention an entity whose race, naming
 * culture or life state changed, so prose that now disagrees with the fact is flagged (names are not: a rename never
 * makes the words written before it wrong).
 */
export function proseRecheck(store: WikiStore, changed: readonly Changed[]): number[] {
  const subjects = new Set<number>();
  const valued = new Set<number>();
  for (const c of changed) {
    if (c.kind !== 'fact') continue;
    const f = store.fact(c.id);
    if (['culture', 'naming_culture', 'species', 'life_state', 'name', 'alias'].includes(f.property)) {
      const e = store.entity(f.subject_id);
      const ids = [e.id, ...(e.person_id !== null ? [e.person_id] : [])];
      for (const id of ids) subjects.add(id);
      if (f.property === 'naming_culture' || (IDENTITY_PROPERTIES as readonly string[]).includes(f.property))
        for (const id of ids) valued.add(id);
    }
  }
  const out = new Set<number>();
  for (const s of subjects)
    for (const { item_id } of store.db
      .prepare<[number], { item_id: number }>(
        "SELECT item_id FROM findings WHERE entity_id = ? AND kind = 'prose' AND state = 'open' AND item_kind = 'block'",
      )
      .all(s))
      out.add(item_id);
  if (valued.size) {
    // The entity, its person and every life of it: a passage may mention any of them.
    const all = new Set(valued);
    for (const id of valued)
      for (const { id: life } of store.db
        .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
        .all(id))
        all.add(life);
    const ids = [...all];
    for (const { from_id } of store.db
      .prepare<number[], { from_id: number }>(
        `SELECT DISTINCT r.from_id FROM refs r JOIN blocks b ON b.id = r.from_id AND b.deleted = 0
          WHERE r.from_kind = 'block' AND r.rel = 'mention' AND r.to_kind = 'entity' AND r.to_id IN (${ids.map(() => '?').join(', ')})
          ORDER BY r.from_id DESC LIMIT ${PROSE_RECHECK_MENTIONS}`,
      )
      .all(...ids))
      out.add(from_id);
  }
  return [...out];
}

export type { BlockState };
