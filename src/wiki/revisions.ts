/**
 * Revisions (W1, ADR 0104 decision 9; design 3C, 3D, 5C). A revision is a list of operations. Adding an operation
 * records the version of every existing block, fact, entity and document it touches (its bases): agents never handle
 * versions. Applying runs every operation in one transaction (all of it or none) and fails only when another change has
 * touched one of those records since, naming it.
 *
 * A revert is itself a revision: a three-way merge of the reverted revision's before, its after and the current state.
 * A record nothing has touched since goes back; a prose block goes back word by word where the later edits touched other
 * words; any overlap becomes a question for the owner and nothing is overwritten; later work that depends on the
 * reverted change is listed.
 */
import * as z from 'zod';
import {
  blockContentSchema,
  fromTokens,
  mapReferences,
  normalContent,
  shapeOf,
  toTokens,
  tokenKey,
  type BlockContent,
} from './content.js';
import { dateSpecSchema, mapAnchors, POS_MAX, type DateSpec } from './dates.js';
import { merge3 } from './merge.js';
import { isHousekeeping } from './wording.js';
import { between, spread } from './order.js';
import {
  addressName,
  canonical,
  kindOfUid,
  newTouched,
  WikiError,
  WIKI_DOCUMENT_KINDS,
  type BlockState,
  type EntityState,
  type FactState,
  type FactValue,
  type ItemKind,
  type ItemState,
  type Touched,
  type WikiStore,
} from './store.js';

// ------------------------------------------------------------------------------------------------- operations

/** An existing record's uid, or `$name`: a record an earlier operation of the same revision created. */
const ref = z.string().min(1);
const optDate = dateSpecSchema.nullable().optional();

export const valueSchema = z.union([
  z.object({ text: z.string().min(1) }).strict(),
  z.object({ entity: ref }).strict(),
  z.object({ date: dateSpecSchema }).strict(),
  z.object({ number: z.number() }).strict(),
  z.object({ enum: z.string().min(1) }).strict(),
]);
export type ValueInput = z.infer<typeof valueSchema>;

const local = z
  .string()
  .regex(/^\$[A-Za-z0-9_.:-]+$/, 'a local reference is $ followed by letters and digits');

/**
 * W2a (ADR 0105): a record's permanent uid chosen by its maker, optional and only for records an operation creates. The
 * structural import derives uids from LegendKeeper's ids (a block's from its stable, unique block id), so the same
 * snapshot gives the same uids and W6's sync can map both ways; anything else lets the store choose.
 */
const uidOf = (kind: string) =>
  z
    .string()
    .regex(
      new RegExp(`^${kind}_[0-9a-hjkmnp-tv-z]{16}$`),
      `a ${kind}_ uid of 16 Crockford base-32 characters`,
    )
    .optional();

export const opSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('create_entity'),
      ref: local.optional(),
      type: z.string().min(1),
      name: z.string().min(1),
      nameStart: optDate,
      /** An incarnation's person (design 1E). */
      person: ref.optional(),
      /** For a type with incarnations: the local reference of the first life, created with the person. */
      firstLife: local.optional(),
      /** W2a: chosen uids for the entity, its name fact, and (a type with incarnations) its first life and its name. */
      uid: uidOf('e'),
      nameUid: uidOf('f'),
      firstLifeUid: uidOf('e'),
      firstLifeNameUid: uidOf('f'),
      /** W2a: a note on the name fact (as on any fact), e.g. that it was imported without dates. */
      nameNote: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({ op: z.literal('rename_entity'), entity: ref, name: z.string().min(1), start: dateSpecSchema })
    .strict(),
  z.object({ op: z.literal('delete_entity'), entity: ref }).strict(),
  z
    .object({
      op: z.literal('set_fact'),
      ref: local.optional(),
      /** An existing fact to change; absent: a new fact (subject, property and value required). */
      fact: ref.optional(),
      subject: ref.optional(),
      property: z.string().min(1).optional(),
      role: z.string().min(1).nullable().optional(),
      value: valueSchema.optional(),
      start: optDate,
      end: optDate,
      status: z.enum(['established', 'deduction', 'unresolved']).optional(),
      question: ref.nullable().optional(),
      contest: ref.nullable().optional(),
      document: ref.nullable().optional(),
      sources: z.array(ref).optional(),
      rulings: z.array(ref).optional(),
      /** W2a: why its dates are as they are ("imported without dates"); null removes it. */
      note: z.string().min(1).nullable().optional(),
      uid: uidOf('f'),
    })
    .strict(),
  z.object({ op: z.literal('retract_fact'), fact: ref }).strict(),
  z
    .object({
      op: z.literal('link'),
      ref: local.optional(),
      from: ref,
      property: z.string().min(1),
      to: ref,
      role: z.string().min(1).optional(),
      start: optDate,
      end: optDate,
    })
    .strict(),
  z
    .object({
      op: z.literal('create_document'),
      ref: local.optional(),
      /** The entity it belongs to; absent for a wiki-level document (W2a governance; W2a.2 guide, narrative). */
      entity: ref.optional(),
      kind: z.enum(WIKI_DOCUMENT_KINDS).optional(),
      name: z.string().min(1),
      scope: z.array(z.string()).optional(),
      /** W2a.2: a wiki-level document's place (the indexes it sat under) and its order. */
      folder: z.string().max(1000).optional(),
      position: z.number().int().optional(),
      uid: uidOf('d'),
    })
    .strict()
    .refine((o) => (o.kind !== undefined) === (o.entity === undefined), {
      message:
        'a document names its entity, unless it is a governance, guide or narrative document (which belongs to the wiki)',
    }),
  /** W2a: a document's name or scope changed, or the document deleted (its blocks stay, with their history). */
  z
    .object({
      op: z.literal('update_document'),
      document: ref,
      name: z.string().min(1).optional(),
      scope: z.array(z.string()).optional(),
      /** W2a.2: a wiki-level document's place and order. */
      folder: z.string().max(1000).optional(),
      position: z.number().int().nullable().optional(),
      deleted: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('insert_block'),
      ref: local.optional(),
      document: ref,
      after: ref.nullable().optional(),
      before: ref.nullable().optional(),
      content: blockContentSchema,
      uid: uidOf('b'),
    })
    .strict(),
  z.object({ op: z.literal('edit_block'), block: ref, content: blockContentSchema }).strict(),
  z.object({ op: z.literal('delete_block'), block: ref }).strict(),
  z
    .object({
      op: z.literal('move_block'),
      block: ref,
      after: ref.nullable().optional(),
      before: ref.nullable().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('open_question'),
      ref: local.optional(),
      text: z.string().min(1),
      items: z.array(ref).optional(),
      /** W2b: a chosen uid (the import's, derived from the page, so a re-run finds it). */
      uid: uidOf('q'),
    })
    .strict(),
  z.object({ op: z.literal('answer_question'), question: ref, answer: z.string().min(1) }).strict(),
  z
    .object({
      op: z.literal('create_ruling'),
      ref: local.optional(),
      summary: z.string().min(1),
      words: z.string().min(1),
      decidedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      scope: z.array(ref).optional(),
      supersedes: ref.optional(),
      uid: uidOf('ru'),
    })
    .strict(),
  z
    .object({
      op: z.literal('open_contest'),
      ref: local.optional(),
      subject: ref,
      property: z.string().min(1),
      description: z.string().optional(),
      /** The competing facts (each an established claim; none taken as the truth). */
      facts: z.array(ref).min(2),
    })
    .strict(),
  z.object({ op: z.literal('settle_contest'), contest: ref }).strict(),
]);
export type Op = z.infer<typeof opSchema>;

const HOUSEKEEPING_OPS = new Set<Op['op']>(['insert_block', 'edit_block', 'delete_block', 'move_block']);

// --------------------------------------------------------------------------------------------- revision rows

export interface RevisionRow {
  readonly id: number;
  readonly uid: string;
  readonly wiki_id: number;
  readonly workstream_id: number | null;
  readonly author: string;
  readonly summary: string;
  readonly state: 'draft' | 'applied' | 'verified' | 'abandoned';
  readonly housekeeping: number;
  readonly reverts: number | null;
  readonly ops: string;
  readonly bases: string;
  readonly result: string | null;
  readonly created_at: number;
  readonly applied_at: number | null;
}

export interface ApplyResult {
  readonly revision: string;
  /** The uids the revision's local `$refs` became. */
  readonly refs: Readonly<Record<string, string>>;
  readonly changes: number;
  /** Facts whose positions followed a moved event. */
  readonly moved: number;
  /** Deductions flagged because a source changed. */
  readonly stale: number;
  readonly revert?: RevertReport;
}

export interface RevertReport {
  readonly reverted: string;
  /** Records put back as they were before the reverted revision. */
  readonly restored: readonly { kind: ItemKind; uid: string; merged?: boolean }[];
  /** Overlaps with later edits: a question each, nothing overwritten. */
  readonly questions: readonly { question: string; kind: ItemKind; uid: string; why: string }[];
  /** Later work depending on the reverted change (impact analysis), for the owner to look at. */
  readonly dependents: readonly { kind: 'fact' | 'block'; uid: string; rel: string; on: string }[];
}

// ---------------------------------------------------------------------------------------------- the engine

export class Revisions {
  constructor(private readonly store: WikiStore) {}

  private get db() {
    return this.store.db;
  }

  revision(uid: string): RevisionRow {
    const r = this.db.prepare<[string], RevisionRow>('SELECT * FROM revisions WHERE uid = ?').get(uid);
    if (!r) throw new WikiError('NOT_FOUND', `No revision ${uid}.`);
    return r;
  }

  open(
    wikiId: number,
    o: { author: string; summary?: string; workstream?: string; housekeeping?: boolean },
  ): string {
    const uid = this.store.uid('r');
    const ws =
      o.workstream !== undefined
        ? this.db
            .prepare<[string], { id: number }>('SELECT id FROM workstreams WHERE uid = ?')
            .get(o.workstream)?.id
        : null;
    if (o.workstream !== undefined && ws === undefined)
      throw new WikiError('NOT_FOUND', `No workstream ${o.workstream}.`);
    this.db
      .prepare(
        'INSERT INTO revisions (uid, wiki_id, workstream_id, author, summary, housekeeping, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(uid, wikiId, ws ?? null, o.author, o.summary ?? '', o.housekeeping ? 1 : 0, this.store.now());
    return uid;
  }

  /**
   * Adds operations to a draft, recording the base version of every existing record they touch (the first time it is
   * touched: the revision is checked against what its author read).
   */
  add(uid: string, ops: readonly unknown[]): { operations: number } {
    const rev = this.revision(uid);
    if (rev.state !== 'draft')
      throw new WikiError('REVISION_STATE', `Revision ${uid} is ${rev.state}, not a draft.`);
    const parsed = ops.map((o, i) => {
      const r = opSchema.safeParse(o);
      if (!r.success)
        throw new WikiError(
          'INVALID',
          `Operation ${i + 1}: ${r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')}`,
        );
      return r.data;
    });
    if (rev.housekeeping === 1) {
      const bad = parsed.find((o) => !HOUSEKEEPING_OPS.has(o.op));
      if (bad)
        throw new WikiError(
          'NOT_HOUSEKEEPING',
          `A housekeeping revision changes prose only; “${bad.op}” changes the record.`,
        );
    }
    const bases = JSON.parse(rev.bases) as Record<string, number>;
    for (const op of parsed)
      for (const [kind, u] of touchedBy(op)) {
        if (u.startsWith('$')) continue;
        const key = `${kind}:${u}`;
        if (key in bases) continue;
        const v = this.store.versionOf(kind, u);
        if (v === null) throw new WikiError('NOT_FOUND', `No ${kind} ${u}.`);
        bases[key] = v;
      }
    const all = [...(JSON.parse(rev.ops) as Op[]), ...parsed];
    this.db
      .prepare('UPDATE revisions SET ops = ?, bases = ? WHERE id = ?')
      .run(JSON.stringify(all), JSON.stringify(bases), rev.id);
    return { operations: all.length };
  }

  /** Applies a draft as one transaction. Throws `CONFLICT` naming each record changed since it was read. */
  apply(uid: string): ApplyResult {
    return this.db.transaction(() => this.applyIn(uid))();
  }

  /** What applying would change, without keeping any of it (the transaction is rolled back). */
  preview(
    uid: string,
    inside?: (changes: { kind: ItemKind; uid: string; before: unknown; after: unknown }[]) => string[],
  ): {
    changes: { kind: ItemKind; uid: string; before: unknown; after: unknown }[];
    result: ApplyResult;
    /** What `inside` said about the changes, while they were still there (names of records just created included). */
    words?: string[];
  } {
    const rollback = new Error('preview');
    let out: ReturnType<Revisions['preview']> | undefined;
    try {
      this.db.transaction(() => {
        const result = this.applyIn(uid);
        const rev = this.revision(uid);
        const rows = this.db
          .prepare<[number], { item_kind: ItemKind; item_id: number; before: string | null; after: string }>(
            'SELECT item_kind, item_id, before, after FROM changes WHERE revision_id = ? ORDER BY id',
          )
          .all(rev.id);
        const changes = rows.map((c) => ({
          kind: c.item_kind,
          uid: this.store.uidOf(c.item_kind, c.item_id),
          before: c.before ? (JSON.parse(c.before) as unknown) : null,
          after: JSON.parse(c.after) as unknown,
        }));
        out = { result, changes, ...(inside ? { words: inside(changes) } : {}) };
        throw rollback;
      })();
    } catch (e) {
      if (e !== rollback) throw e;
    }
    return out!;
  }

  private applyIn(uid: string): ApplyResult {
    const rev = this.revision(uid);
    if (rev.state !== 'draft')
      throw new WikiError('REVISION_STATE', `Revision ${uid} is ${rev.state}, not a draft.`);
    const bases = JSON.parse(rev.bases) as Record<string, number>;
    const conflicts: { kind: string; uid: string; based: number; now: number | null }[] = [];
    for (const [key, v] of Object.entries(bases)) {
      const [kind, u] = key.split(':') as [ItemKind, string];
      const now = this.store.versionOf(kind, u);
      if (now !== v) conflicts.push({ kind, uid: u, based: v, now });
    }
    if (conflicts.length > 0)
      throw new WikiError(
        'CONFLICT',
        `Another change has touched ${conflicts.map((c) => `${c.kind} ${c.uid}`).join(', ')} since this revision read ${conflicts.length === 1 ? 'it' : 'them'}.`,
        { conflicts },
      );
    const run = new Applier(this.store, rev);
    for (const op of JSON.parse(rev.ops) as Op[]) run.op(op);
    const revert = rev.reverts !== null ? run.revert(rev.reverts) : undefined;
    const settled = this.store.settle(rev.wiki_id, rev.id, run.touched);
    const changes =
      this.db
        .prepare<[number], { n: number }>('SELECT COUNT(*) AS n FROM changes WHERE revision_id = ?')
        .get(rev.id)?.n ?? 0;
    // W3a (ADR 0111): the store decides whether this is housekeeping, from what changed; a claim it does not bear out
    // is refused.
    const housekeeping =
      rev.reverts === null &&
      isHousekeeping(
        this.db
          .prepare<[number], { item_kind: ItemKind; before: string | null; after: string }>(
            'SELECT item_kind, before, after FROM changes WHERE revision_id = ? ORDER BY id',
          )
          .all(rev.id)
          .map((c) => ({
            kind: c.item_kind,
            before: c.before ? (JSON.parse(c.before) as ItemState) : null,
            after: JSON.parse(c.after) as ItemState,
          })),
      );
    if (rev.housekeeping === 1 && !housekeeping)
      throw new WikiError(
        'NOT_HOUSEKEEPING',
        'This revision is not housekeeping: housekeeping changes only formatting, whitespace, link targets and spelling, never a mention, fact, number, date or name, and adds, deletes or moves no block.',
      );
    const result: ApplyResult = {
      revision: uid,
      refs: Object.fromEntries([...run.locals].map(([k, v]) => [k, v.uid])),
      changes,
      moved: settled.moved,
      stale: settled.stale,
      ...(revert ? { revert } : {}),
    };
    this.db
      .prepare(
        "UPDATE revisions SET state = 'applied', applied_at = ?, result = ?, housekeeping = ? WHERE id = ?",
      )
      .run(this.store.now(), JSON.stringify(result), housekeeping ? 1 : 0, rev.id);
    return result;
  }

  /** Reverts an applied revision: a new revision, applied at once, that can itself be reverted. */
  revert(
    wikiId: number,
    target: string,
    o: { author: string; summary?: string; workstream?: string },
  ): ApplyResult {
    const t = this.revision(target);
    if (t.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No revision ${target}.`);
    if (t.state !== 'applied' && t.state !== 'verified')
      throw new WikiError(
        'REVISION_STATE',
        `Revision ${target} is ${t.state}: only an applied revision can be reverted.`,
      );
    return this.db.transaction(() => {
      const uid = this.open(wikiId, { ...o, summary: o.summary ?? `Revert ${target}` });
      this.db.prepare('UPDATE revisions SET reverts = ? WHERE uid = ?').run(t.id, uid);
      return this.applyIn(uid);
    })();
  }
}

/** The existing records an operation touches (its bases). */
function touchedBy(op: Op): [ItemKind, string][] {
  switch (op.op) {
    case 'rename_entity':
    case 'delete_entity':
      return [['entity', op.entity]];
    case 'set_fact':
      return op.fact ? [['fact', op.fact]] : [];
    case 'retract_fact':
      return [['fact', op.fact]];
    case 'edit_block':
    case 'delete_block':
    case 'move_block':
      return [['block', op.block]];
    case 'update_document':
      return [['document', op.document]];
    case 'open_contest':
      return op.facts.map((f) => ['fact', f] as [ItemKind, string]);
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------------------------- the applier

interface Local {
  readonly kind: string;
  readonly uid: string;
}

class Applier {
  readonly locals = new Map<string, Local>();
  readonly touched: Touched = newTouched();
  private readonly wiki: number;
  private readonly rev: number;
  /** Appends to a document's end in this revision: keys spread at once, so long runs keep short keys. */
  private readonly appendKeys = new Map<number, string[]>();

  constructor(
    private readonly store: WikiStore,
    private readonly row: RevisionRow,
  ) {
    this.wiki = row.wiki_id;
    this.rev = row.id;
    this.planAppends(JSON.parse(row.ops) as Op[]);
  }

  private get db() {
    return this.store.db;
  }

  /** A uid from a reference (`$local` resolved). */
  private u(r: string): string {
    if (!r.startsWith('$')) return r;
    const l = this.locals.get(r);
    if (!l) throw new WikiError('NOT_FOUND', `No earlier operation of this revision created ${r}.`);
    return l.uid;
  }

  private bind(r: string | undefined, kind: string, uid: string) {
    if (r === undefined) return;
    if (this.locals.has(r)) throw new WikiError('INVALID', `${r} is used twice in this revision.`);
    this.locals.set(r, { kind, uid });
  }

  private date(d: DateSpec | null | undefined): DateSpec | null {
    return d ? mapAnchors(d, (x) => this.u(x)) : null;
  }

  private value(v: ValueInput): FactValue {
    if ('text' in v) return { kind: 'text', text: v.text };
    if ('entity' in v) return { kind: 'entity', entity: this.u(v.entity) };
    if ('date' in v) return { kind: 'date', date: this.date(v.date)! };
    if ('number' in v) return { kind: 'number', number: v.number };
    return { kind: 'enum', value: v.enum };
  }

  private planAppends(ops: Op[]) {
    const counts = new Map<string, number>();
    for (const o of ops)
      if (o.op === 'insert_block' && o.after == null && o.before == null && !o.document.startsWith('$'))
        counts.set(o.document, (counts.get(o.document) ?? 0) + 1);
    // Documents created in this revision are planned when created (their uid is not known yet): see createDocument.
    for (const [doc, n] of counts) {
      const d = this.store.document(doc);
      this.appendKeys.set(d.id, spread(this.lastPosition(d.id), null, n));
    }
    this.pendingNewDocAppends = new Map();
    for (const o of ops)
      if (o.op === 'insert_block' && o.after == null && o.before == null && o.document.startsWith('$'))
        this.pendingNewDocAppends.set(o.document, (this.pendingNewDocAppends.get(o.document) ?? 0) + 1);
  }
  private pendingNewDocAppends = new Map<string, number>();

  private lastPosition(docId: number): string | null {
    return (
      this.db
        .prepare<[number], { position: string }>(
          'SELECT position FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position DESC LIMIT 1',
        )
        .get(docId)?.position ?? null
    );
  }

  private neighbour(docId: number, position: string, dir: 'next' | 'prev'): string | null {
    const sql =
      dir === 'next'
        ? 'SELECT position FROM blocks WHERE document_id = ? AND deleted = 0 AND position > ? ORDER BY position LIMIT 1'
        : 'SELECT position FROM blocks WHERE document_id = ? AND deleted = 0 AND position < ? ORDER BY position DESC LIMIT 1';
    return (
      this.db.prepare<[number, string], { position: string }>(sql).get(docId, position)?.position ?? null
    );
  }

  /** A position for a block in `docId` after `after` or before `before` (neither: at the end). */
  private place(
    docId: number,
    after: string | null | undefined,
    before: string | null | undefined,
    self?: number,
  ): string {
    if (after != null) {
      const a = this.store.block(this.u(after));
      if (a.document_id !== docId || a.deleted)
        throw new WikiError('INVALID', `Block ${a.uid} is not in that document.`);
      return between(a.position, this.neighbourSkipping(docId, a.position, 'next', self));
    }
    if (before != null) {
      const b = this.store.block(this.u(before));
      if (b.document_id !== docId || b.deleted)
        throw new WikiError('INVALID', `Block ${b.uid} is not in that document.`);
      return between(this.neighbourSkipping(docId, b.position, 'prev', self), b.position);
    }
    const planned = this.appendKeys.get(docId);
    if (planned && planned.length > 0) return planned.shift()!;
    return between(this.lastPosition(docId), null);
  }

  private neighbourSkipping(
    docId: number,
    position: string,
    dir: 'next' | 'prev',
    self?: number,
  ): string | null {
    const n = this.neighbour(docId, position, dir);
    if (n === null || self === undefined) return n;
    const selfPos = this.store.block(self).position;
    return n === selfPos ? this.neighbour(docId, n, dir) : n;
  }

  // ------------------------------------------------------------------------------------------------ operations

  op(o: Op): void {
    switch (o.op) {
      case 'create_entity':
        return this.createEntity(o);
      case 'rename_entity':
        return this.renameEntity(o.entity, o.name, o.start);
      case 'delete_entity':
        return this.deleteEntity(o.entity);
      case 'set_fact':
        return this.setFact(o);
      case 'retract_fact': {
        const f = this.store.fact(this.u(o.fact));
        this.store.writeFact(
          this.wiki,
          this.rev,
          f.id,
          { ...this.store.factState(f), deleted: true },
          this.touched,
        );
        return;
      }
      case 'link':
        return this.setFact({
          op: 'set_fact',
          ...(o.ref ? { ref: o.ref } : {}),
          subject: o.from,
          property: o.property,
          value: { entity: o.to },
          ...(o.role ? { role: o.role } : {}),
          ...(o.start !== undefined ? { start: o.start } : {}),
          ...(o.end !== undefined ? { end: o.end } : {}),
        });
      case 'create_document': {
        const e = o.entity !== undefined ? this.store.entity(this.u(o.entity)) : null;
        this.fresh('document', o.uid);
        const d = this.store.writeDocument(
          this.wiki,
          this.rev,
          null,
          {
            entity: e?.uid ?? null,
            ...(o.kind !== undefined ? { kind: o.kind } : {}),
            ...(o.folder ? { folder: o.folder } : {}),
            ...(o.position !== undefined ? { position: o.position } : {}),
            name: o.name,
            scope: o.scope ?? [],
            deleted: false,
          },
          o.uid,
        );
        this.bind(o.ref, 'document', d.uid);
        const n = o.ref ? this.pendingNewDocAppends.get(o.ref) : undefined;
        if (n) this.appendKeys.set(d.id, spread(null, null, n));
        return;
      }
      case 'insert_block': {
        const d = this.store.document(this.u(o.document));
        if (d.wiki_id !== this.wiki || d.deleted)
          throw new WikiError('NOT_FOUND', `No document ${o.document}.`);
        this.fresh('block', o.uid);
        const b = this.store.writeBlock(
          this.wiki,
          this.rev,
          null,
          {
            document: d.uid,
            position: this.place(d.id, o.after, o.before),
            content: this.content(o.content),
            deleted: false,
          },
          o.uid,
        );
        this.bind(o.ref, 'block', b.uid);
        return;
      }
      case 'edit_block': {
        const b = this.store.block(this.u(o.block));
        if (b.deleted) throw new WikiError('NOT_FOUND', `Block ${b.uid} has been deleted.`);
        this.store.writeBlock(this.wiki, this.rev, b.id, {
          ...this.store.blockState(b),
          content: this.content(o.content),
        });
        return;
      }
      case 'delete_block': {
        const b = this.store.block(this.u(o.block));
        this.store.writeBlock(this.wiki, this.rev, b.id, { ...this.store.blockState(b), deleted: true });
        return;
      }
      case 'move_block': {
        const b = this.store.block(this.u(o.block));
        const position = this.place(b.document_id, o.after, o.before, b.id);
        this.store.writeBlock(this.wiki, this.rev, b.id, { ...this.store.blockState(b), position });
        return;
      }
      case 'open_question': {
        const q = this.openQuestion(
          'open',
          o.text,
          {},
          (o.items ?? []).map((i) => this.u(i)),
          o.uid,
        );
        this.bind(o.ref, 'question', q);
        return;
      }
      case 'answer_question': {
        const q = this.store.question(this.u(o.question));
        if (q.state !== 'open') throw new WikiError('INVALID', `Question ${q.uid} is already answered.`);
        this.db
          .prepare("UPDATE questions SET state = 'answered', answer = ?, answered_at = ? WHERE id = ?")
          .run(o.answer, this.store.now(), q.id);
        return;
      }
      case 'update_document': {
        const d = this.store.document(this.u(o.document));
        const { position: _p, ...rest } = this.store.documentState(d);
        const cur = { ...rest, ...(_p !== undefined && o.position !== null ? { position: _p } : {}) };
        this.store.writeDocument(this.wiki, this.rev, d.id, {
          ...cur,
          ...(o.name !== undefined ? { name: o.name } : {}),
          ...(o.scope !== undefined ? { scope: o.scope } : {}),
          ...(o.folder !== undefined ? { folder: o.folder } : {}),
          ...(o.position !== undefined && o.position !== null ? { position: o.position } : {}),
          ...(o.deleted !== undefined ? { deleted: o.deleted } : {}),
        });
        return;
      }
      case 'create_ruling': {
        if (o.uid !== undefined && this.db.prepare('SELECT 1 FROM rulings WHERE uid = ?').get(o.uid))
          throw new WikiError('INVALID', `${o.uid} already exists: a uid is never reused.`);
        const uid = o.uid ?? this.store.uid('ru');
        const sup = o.supersedes ? this.store.rulingId(this.u(o.supersedes)) : null;
        const id = Number(
          this.db
            .prepare(
              'INSERT INTO rulings (uid, wiki_id, decided_on, summary, words, supersedes, created_rev, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            )
            .run(uid, this.wiki, o.decidedOn, o.summary, o.words, sup, this.rev, this.store.now())
            .lastInsertRowid,
        );
        for (const s of o.scope ?? []) {
          const x = this.u(s);
          const kind = kindOfUid(x);
          if (kind !== 'entity' && kind !== 'fact')
            throw new WikiError('INVALID', `A ruling's scope is entities and facts, not ${x}.`);
          const itemId = kind === 'entity' ? this.store.entity(x).id : this.store.fact(x).id;
          this.db
            .prepare('INSERT OR IGNORE INTO ruling_scope (ruling_id, item_kind, item_id) VALUES (?, ?, ?)')
            .run(id, kind, itemId);
        }
        this.bind(o.ref, 'ruling', uid);
        return;
      }
      case 'open_contest': {
        const subject = this.store.entity(this.u(o.subject));
        const uid = this.store.uid('c');
        this.db
          .prepare(
            'INSERT INTO contests (uid, wiki_id, subject_id, property, description, created_rev, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(uid, this.wiki, subject.id, o.property, o.description ?? '', this.rev, this.store.now());
        for (const fr of o.facts) {
          const f = this.store.fact(this.u(fr));
          if (f.subject_id !== subject.id || f.property !== o.property)
            throw new WikiError(
              'INVALID',
              `Fact ${f.uid} is not a ${o.property} of ${subject.display_name}.`,
            );
          this.store.writeFact(
            this.wiki,
            this.rev,
            f.id,
            { ...this.store.factState(f), contest: uid },
            this.touched,
          );
        }
        this.bind(o.ref, 'contest', uid);
        return;
      }
      case 'settle_contest': {
        const id = this.store.contestId(this.u(o.contest));
        this.db.prepare("UPDATE contests SET state = 'settled' WHERE id = ?").run(id);
        return;
      }
    }
  }

  /** A chosen uid must be new: a uid is never reused (W1, ADR 0104). */
  private fresh(kind: ItemKind, uid: string | undefined): void {
    if (uid !== undefined && this.store.versionOf(kind, uid) !== null)
      throw new WikiError('INVALID', `${uid} already exists: a uid is never reused.`);
  }

  /** Mentions and fact references may name records created earlier in this revision. */
  /** A block's content as stored: references bound, and in its normal form (W3a, ADR 0111). */
  private content(c: BlockContent): BlockContent {
    return normalContent(
      mapReferences(
        c,
        (x) => this.u(x),
        (x) => this.u(x),
      ),
    );
  }

  private createEntity(o: Extract<Op, { op: 'create_entity' }>) {
    const def = this.store.typeDef(this.wiki, o.type);
    if (!def) throw new WikiError('INVALID', `This wiki has no type “${o.type}”.`);
    let person: string | null = null;
    let ordinal: number | null = null;
    if (o.person) {
      const p = this.store.entity(this.u(o.person));
      const pdef = this.store.typeDef(this.wiki, p.type_key);
      if (!pdef?.incarnations)
        throw new WikiError('INVALID', `${p.display_name} is not a ${'person with incarnations'}.`);
      person = p.uid;
      ordinal =
        (this.db
          .prepare<[number], { n: number | null }>(
            'SELECT MAX(ordinal) AS n FROM entities WHERE person_id = ? AND deleted = 0',
          )
          .get(p.id)?.n ?? 0) + 1;
    }
    this.fresh('entity', o.uid);
    this.fresh('fact', o.nameUid);
    const e = this.store.writeEntity(
      this.wiki,
      this.rev,
      null,
      {
        type: o.type,
        person,
        ordinal,
        slug: this.store.uniqueSlug(this.wiki, addressName(o.name, ordinal), null, o.type),
        displayName: o.name,
        deleted: false,
      },
      o.uid,
    );
    this.bind(o.ref, 'entity', e.uid);
    this.store.writeFact(
      this.wiki,
      this.rev,
      null,
      {
        ...this.newFact(e.uid, 'name', { kind: 'text', text: o.name }, this.date(o.nameStart)),
        ...(o.nameNote !== undefined ? { note: o.nameNote } : {}),
      },
      this.touched,
      o.nameUid,
    );
    // Design 1E: a person has one or more incarnations from the start.
    if (def.incarnations === true) {
      this.createEntity({
        op: 'create_entity',
        type: 'incarnation',
        name: o.name,
        ...(o.nameStart !== undefined ? { nameStart: o.nameStart } : {}),
        ...(o.nameNote !== undefined ? { nameNote: o.nameNote } : {}),
        person: e.uid,
        ...(o.firstLife ? { ref: o.firstLife } : {}),
        ...(o.firstLifeUid ? { uid: o.firstLifeUid } : {}),
        ...(o.firstLifeNameUid ? { nameUid: o.firstLifeNameUid } : {}),
      });
    }
  }

  private newFact(
    subject: string,
    property: string,
    value: FactValue,
    start: DateSpec | null = null,
  ): FactState {
    return {
      subject,
      property,
      role: null,
      value,
      start,
      end: null,
      status: 'established',
      question: null,
      contest: null,
      document: null,
      sources: [],
      rulings: [],
      deleted: false,
    };
  }

  private renameEntity(entity: string, name: string, start: DateSpec) {
    const e = this.store.entity(this.u(entity));
    const when = this.date(start)!;
    // The name in use ends where the new one begins; nothing earlier is rewritten (design 1C).
    const open = this.db
      .prepare<[number, number], { id: number }>(
        "SELECT id FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 AND end_hi = ?",
      )
      .all(e.id, POS_MAX);
    for (const { id } of open) {
      const f = this.store.fact(id);
      this.store.writeFact(this.wiki, this.rev, id, { ...this.store.factState(f), end: when }, this.touched);
    }
    this.store.writeFact(
      this.wiki,
      this.rev,
      null,
      this.newFact(e.uid, 'name', { kind: 'text', text: name }, when),
      this.touched,
    );
  }

  private deleteEntity(entity: string) {
    const e = this.store.entity(this.u(entity));
    const users = this.db
      .prepare<[number], { n: number }>(
        "SELECT COUNT(*) AS n FROM refs WHERE to_kind = 'entity' AND to_id = ?",
      )
      .get(e.id)!.n;
    const lives = this.db
      .prepare<[number], { n: number }>(
        'SELECT COUNT(*) AS n FROM entities WHERE person_id = ? AND deleted = 0',
      )
      .get(e.id)!.n;
    if (users > 0 || lives > 0)
      throw new WikiError(
        'IN_USE',
        `${e.display_name} is referred to ${users} times${lives ? ` and has ${lives} incarnations` : ''}; see its impact first.`,
      );
    for (const { id } of this.db
      .prepare<[number], { id: number }>('SELECT id FROM facts WHERE subject_id = ? AND deleted = 0')
      .all(e.id)) {
      const f = this.store.fact(id);
      this.store.writeFact(
        this.wiki,
        this.rev,
        id,
        { ...this.store.factState(f), deleted: true },
        this.touched,
      );
    }
    for (const d of this.db
      .prepare<[number], { id: number }>('SELECT id FROM documents WHERE entity_id = ? AND deleted = 0')
      .all(e.id)) {
      for (const b of this.db
        .prepare<[number], { id: number }>('SELECT id FROM blocks WHERE document_id = ? AND deleted = 0')
        .all(d.id))
        this.store.writeBlock(this.wiki, this.rev, b.id, {
          ...this.store.blockState(this.store.block(b.id)),
          deleted: true,
        });
      this.store.writeDocument(this.wiki, this.rev, d.id, {
        ...this.store.documentState(this.store.document(d.id)),
        deleted: true,
      });
    }
    this.store.writeEntity(this.wiki, this.rev, e.id, { ...this.store.entityState(e), deleted: true });
  }

  private setFact(o: Extract<Op, { op: 'set_fact' }>) {
    if (o.fact) {
      const f = this.store.fact(this.u(o.fact));
      if (f.deleted) throw new WikiError('NOT_FOUND', `Fact ${f.uid} has been retracted.`);
      const cur = this.store.factState(f);
      const { note: curNote, ...rest } = cur;
      const note = o.note === undefined ? curNote : (o.note ?? undefined);
      const next: FactState = {
        ...rest,
        ...(note !== undefined ? { note } : {}),
        ...(o.subject !== undefined ? { subject: this.u(o.subject) } : {}),
        ...(o.property !== undefined ? { property: o.property } : {}),
        ...(o.role !== undefined ? { role: o.role } : {}),
        ...(o.value !== undefined ? { value: this.value(o.value) } : {}),
        ...(o.start !== undefined ? { start: this.date(o.start) } : {}),
        ...(o.end !== undefined ? { end: this.date(o.end) } : {}),
        ...(o.status !== undefined ? { status: o.status } : {}),
        ...(o.question !== undefined ? { question: o.question === null ? null : this.u(o.question) } : {}),
        ...(o.contest !== undefined ? { contest: o.contest === null ? null : this.u(o.contest) } : {}),
        ...(o.document !== undefined ? { document: o.document === null ? null : this.u(o.document) } : {}),
        ...(o.sources !== undefined ? { sources: o.sources.map((s) => this.u(s)) } : {}),
        ...(o.rulings !== undefined ? { rulings: o.rulings.map((s) => this.u(s)) } : {}),
      };
      this.checkStatus(next);
      this.store.writeFact(this.wiki, this.rev, f.id, next, this.touched);
      this.bind(o.ref, 'fact', f.uid);
      return;
    }
    if (!o.subject || !o.property || !o.value)
      throw new WikiError('INVALID', 'A new fact needs its subject, property and value.');
    const s: FactState = {
      ...this.newFact(this.u(o.subject), o.property, this.value(o.value), this.date(o.start)),
      role: o.role ?? null,
      end: this.date(o.end),
      status: o.status ?? 'established',
      question: o.question ? this.u(o.question) : null,
      contest: o.contest ? this.u(o.contest) : null,
      document: o.document ? this.u(o.document) : null,
      sources: (o.sources ?? []).map((x) => this.u(x)),
      rulings: (o.rulings ?? []).map((x) => this.u(x)),
      ...(o.note ? { note: o.note } : {}),
    };
    this.checkStatus(s);
    this.fresh('fact', o.uid);
    const f = this.store.writeFact(this.wiki, this.rev, null, s, this.touched, o.uid);
    this.bind(o.ref, 'fact', f.uid);
  }

  /** Design 3A: a deduction cites its sources; an unresolved fact names its open question. */
  private checkStatus(s: FactState) {
    if (s.status === 'deduction' && s.sources.length === 0)
      throw new WikiError('INVALID', 'A necessary deduction cites the facts it follows from (sources).');
    if (s.status === 'unresolved' && s.question === null)
      throw new WikiError('INVALID', 'An explicitly unresolved fact is attached to its open question.');
  }

  openQuestion(
    kind: 'open' | 'revert_overlap' | 'calendar_date',
    text: string,
    details: object,
    items: string[],
    chosen?: string,
  ): string {
    if (chosen && this.db.prepare('SELECT 1 FROM questions WHERE uid = ?').get(chosen))
      throw new WikiError('CONFLICT', `The uid ${chosen} is already used.`);
    const uid = chosen ?? this.store.uid('q');
    const id = Number(
      this.db
        .prepare(
          'INSERT INTO questions (uid, wiki_id, kind, text, details, workstream_id, created_rev, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          uid,
          this.wiki,
          kind,
          text,
          JSON.stringify(details),
          this.row.workstream_id,
          this.rev,
          this.store.now(),
        ).lastInsertRowid,
    );
    for (const i of items) {
      const k = kindOfUid(i);
      if (k !== 'entity' && k !== 'fact' && k !== 'block')
        throw new WikiError('INVALID', `A question is about entities, facts or blocks, not ${i}.`);
      const itemId =
        k === 'entity'
          ? this.store.entity(i).id
          : k === 'fact'
            ? this.store.fact(i).id
            : this.store.block(i).id;
      this.db
        .prepare('INSERT OR IGNORE INTO question_items (question_id, item_kind, item_id) VALUES (?, ?, ?)')
        .run(id, k, itemId);
    }
    return uid;
  }

  // ------------------------------------------------------------------------------------------------ revert

  revert(targetId: number): RevertReport {
    const target = this.db
      .prepare<[number], RevisionRow>('SELECT * FROM revisions WHERE id = ?')
      .get(targetId)!;
    const rows = this.db
      .prepare<
        [number],
        { item_kind: ItemKind; item_id: number; before: string | null; after: string; id: number }
      >('SELECT id, item_kind, item_id, before, after FROM changes WHERE revision_id = ? ORDER BY id')
      .all(targetId);
    // Per record: its state before the revision's first change to it and after its last.
    const items = new Map<
      string,
      { kind: ItemKind; id: number; before: ItemState | null; after: ItemState }
    >();
    for (const r of rows) {
      const key = `${r.item_kind}:${r.item_id}`;
      const cur = items.get(key);
      const after = JSON.parse(r.after) as ItemState;
      if (cur) items.set(key, { ...cur, after });
      else
        items.set(key, {
          kind: r.item_kind,
          id: r.item_id,
          before: r.before ? (JSON.parse(r.before) as ItemState) : null,
          after,
        });
    }
    const restored: { kind: ItemKind; uid: string; merged?: boolean }[] = [];
    const questions: { question: string; kind: ItemKind; uid: string; why: string }[] = [];
    const ownKeys = new Set(items.keys());
    const ask = (kind: ItemKind, id: number, why: string, extra: object) => {
      const uid = this.store.uidOf(kind, id);
      const q = this.openQuestion(
        'revert_overlap',
        `Reverting ${target.uid} would undo a change to ${kind} ${uid} that a later edit has also changed: ${why}. Which should stand?`,
        { reverting: target.uid, kind, uid, ...extra },
        kind === 'document' ? [] : [uid],
      );
      questions.push({ question: q, kind, uid, why });
    };
    // Facts and blocks first, then documents, then entities: an entity is removed only once nothing of it is left.
    const order: Record<ItemKind, number> = { block: 0, fact: 1, document: 2, entity: 3 };
    const list = [...items.values()].sort((a, b) => order[a.kind] - order[b.kind]);
    for (const it of list) {
      const current = this.store.stateOf(it.kind, it.id);
      const goal: ItemState = it.before ?? { ...it.after, deleted: true };
      if (canonical(current) === canonical(goal)) continue; // already as it was
      if (canonical(current) === canonical(it.after)) {
        // Untouched since: it goes back, unless later work now depends on a record the revert would remove.
        if ((goal as { deleted: boolean }).deleted && !(current as { deleted: boolean }).deleted) {
          const users = this.laterUsers(it.kind, it.id, ownKeys);
          if (users > 0) {
            ask(
              it.kind,
              it.id,
              `it was created by the reverted revision and ${users} later records refer to it`,
              {},
            );
            continue;
          }
        }
        this.store.writeState(this.wiki, this.rev, it.kind, it.id, goal, this.touched);
        restored.push({ kind: it.kind, uid: this.store.uidOf(it.kind, it.id) });
        continue;
      }
      // Changed since. A prose block may still go back word by word, where the later edit touched other words.
      if (it.kind === 'block' && it.before !== null) {
        const merged = mergeBlock(it.before as BlockState, it.after as BlockState, current as BlockState);
        if (merged) {
          this.store.writeState(this.wiki, this.rev, 'block', it.id, merged, this.touched);
          restored.push({ kind: 'block', uid: this.store.uidOf('block', it.id), merged: true });
          continue;
        }
        ask('block', it.id, 'a later edit changed the same words', {
          before: it.before,
          after: it.after,
          current,
        });
        continue;
      }
      ask(
        it.kind,
        it.id,
        it.kind === 'fact'
          ? 'a later edit changed the same fact'
          : `a later edit changed the same ${it.kind}`,
        {
          before: it.before,
          after: it.after,
          current,
        },
      );
    }
    return { reverted: target.uid, restored, questions, dependents: this.dependents(target, items) };
  }

  /** Records outside the reverted revision that refer to a record (by reference, or as their subject or document). */
  private laterUsers(kind: ItemKind, id: number, own: Set<string>): number {
    const users: string[] = [];
    if (kind === 'entity' || kind === 'fact') {
      for (const r of this.db
        .prepare<[string, number], { from_kind: string; from_id: number }>(
          'SELECT r.from_kind, r.from_id FROM refs r WHERE r.to_kind = ? AND r.to_id = ?',
        )
        .all(kind, id))
        users.push(`${r.from_kind}:${r.from_id}`);
    }
    if (kind === 'entity') {
      for (const r of this.db
        .prepare<[number], { id: number }>('SELECT id FROM facts WHERE subject_id = ? AND deleted = 0')
        .all(id))
        users.push(`fact:${r.id}`);
      for (const r of this.db
        .prepare<[number], { id: number }>('SELECT id FROM documents WHERE entity_id = ? AND deleted = 0')
        .all(id))
        users.push(`document:${r.id}`);
      for (const r of this.db
        .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
        .all(id))
        users.push(`entity:${r.id}`);
    }
    if (kind === 'document')
      for (const r of this.db
        .prepare<[number], { id: number }>('SELECT id FROM blocks WHERE document_id = ? AND deleted = 0')
        .all(id))
        users.push(`block:${r.id}`);
    return users.filter((u) => !own.has(u)).length;
  }

  /** Later work that depends on what the revision changed: references to its records from records changed after it. */
  private dependents(
    target: RevisionRow,
    items: Map<string, { kind: ItemKind; id: number }>,
  ): RevertReport['dependents'] {
    const out: { kind: 'fact' | 'block'; uid: string; rel: string; on: string }[] = [];
    const seen = new Set<string>();
    for (const it of items.values()) {
      if (it.kind !== 'entity' && it.kind !== 'fact') continue;
      const on = this.store.uidOf(it.kind, it.id);
      for (const r of this.db
        .prepare<[string, number, number], { from_kind: 'fact' | 'block'; from_id: number; rel: string }>(
          `SELECT r.from_kind, r.from_id, r.rel FROM refs r
             LEFT JOIN facts f ON r.from_kind = 'fact' AND f.id = r.from_id
             LEFT JOIN blocks b ON r.from_kind = 'block' AND b.id = r.from_id
           WHERE r.to_kind = ? AND r.to_id = ? AND COALESCE(f.updated_rev, b.updated_rev) > ?`,
        )
        .all(it.kind, it.id, target.id)) {
        const key = `${r.from_kind}:${r.from_id}:${r.rel}:${on}`;
        if (seen.has(key) || items.has(`${r.from_kind}:${r.from_id}`)) continue;
        seen.add(key);
        out.push({ kind: r.from_kind, uid: this.store.uidOf(r.from_kind, r.from_id), rel: r.rel, on });
      }
    }
    return out;
  }
}

/**
 * A block's revert where a later edit also changed it: the words the reverted revision changed go back, the later
 * edit's words stay; null when the two touched the same words (or the block's shape both ways), or the block moved or
 * was deleted since.
 */
export function mergeBlock(before: BlockState, after: BlockState, current: BlockState): BlockState | null {
  if (before.deleted || after.deleted || current.deleted) return null;
  if (current.document !== after.document || current.position !== after.position) {
    // Moved since: only the content can be merged, and only if the revision did not move it too.
    if (before.position !== after.position || before.document !== after.document) return null;
  }
  const sb = shapeOf(before.content);
  const sa = shapeOf(after.content);
  const sc = shapeOf(current.content);
  const shape = sa === sc ? sb : sa === sb ? sc : sb === sc ? sb : null;
  if (shape === null) return null;
  const m = merge3(toTokens(after.content), toTokens(before.content), toTokens(current.content), tokenKey);
  if (!m.ok) return null;
  const content = fromTokens(shape, m.merged);
  if (!content) return null;
  return {
    document: current.document,
    position: before.position !== after.position ? before.position : current.position,
    content,
    deleted: false,
  };
}

export type { EntityState };
