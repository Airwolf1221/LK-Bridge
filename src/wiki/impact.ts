/**
 * Impact analysis (W1, ADR 0104; design: "impact analysis follows links stored both ways as things are written; it
 * does not scan the wiki"). From a changed entity, fact or block, everything that depends on it is found by walking the
 * reference index backwards: blocks that mention an entity or cite a fact, facts whose value is the entity, deductions
 * that cite a fact as a source, and facts anchored to an event (an event's date fact moving moves them, and through any
 * event among them, further), bounded by depth and count.
 */
import type { WikiStore } from './store.js';
import { normName } from './checks/names.js';
import { runsOf, type BlockContent } from './content.js';
import type { SideLine } from './fact-details.js';

/** TOOL-4 (brief #337): a fact row's role and side, as agents read them; nothing when neither is set. */
function factRoleSide(
  store: WikiStore,
  f: { role: string | null; side_text: string | null; side_entity: number | null },
): { role?: string; side?: SideLine } {
  const side: SideLine | null =
    f.side_entity !== null
      ? { entity: store.uidOf('entity', f.side_entity), name: store.entity(f.side_entity).display_name }
      : f.side_text;
  return { ...(f.role ? { role: f.role } : {}), ...(side ? { side } : {}) };
}

export interface ImpactEntry {
  readonly kind: 'fact' | 'block' | 'entity';
  readonly uid: string;
  /** How it depends: `mention`, `factref`, `value`, `source`, `anchor`, `incarnation`, `subject`. */
  readonly rel: string;
  /** What it depends on (a uid). */
  readonly on: string;
  readonly depth: number;
  /**
   * The entity it belongs to (a fact's subject, a block's document's entity) and its current name. W5a (ADR 0133,
   * FB-004): null for a block of a wiki-level document (`document` names it, and `entityName` says so).
   */
  readonly entity: string | null;
  readonly entityName: string;
  /** A block's document (uid). */
  readonly document?: string;
  /** TOOL-4 (brief #337): a fact's role and whose side it was on, when it has them (a battle's participant). */
  readonly role?: string;
  readonly side?: SideLine;
}

export interface Impact {
  readonly item: string;
  readonly entries: readonly ImpactEntry[];
  /** True when the walk stopped at its limit. */
  readonly truncated: boolean;
}

export function impactOf(store: WikiStore, uid: string, o: { depth?: number; limit?: number } = {}): Impact {
  const depthMax = o.depth ?? 3;
  const limit = o.limit ?? 500;
  const db = store.db;
  const refsTo = db.prepare<[string, number], { from_kind: 'fact' | 'block'; from_id: number; rel: string }>(
    'SELECT from_kind, from_id, rel FROM refs WHERE to_kind = ? AND to_id = ?',
  );
  const blockOwner = db.prepare<
    [number],
    { uid: string; entity_id: number | null; doc_uid: string; doc_name: string }
  >(
    'SELECT b.uid, d.entity_id, d.uid AS doc_uid, d.name AS doc_name FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.id = ? AND b.deleted = 0 AND d.deleted = 0',
  );
  const factOwner = db.prepare<
    [number],
    {
      uid: string;
      subject_id: number;
      property: string;
      deleted: number;
      role: string | null;
      side_text: string | null;
      side_entity: number | null;
    }
  >('SELECT uid, subject_id, property, deleted, role, side_text, side_entity FROM facts WHERE id = ?');
  const lives = db.prepare<[number], { id: number; uid: string }>(
    'SELECT id, uid FROM entities WHERE person_id = ? AND deleted = 0',
  );

  const entries: ImpactEntry[] = [];
  const seen = new Set<string>();
  let truncated = false;
  type Node = { kind: 'entity' | 'fact'; id: number; uid: string; depth: number };
  const queue: Node[] = [];
  const start = uid.startsWith('e_')
    ? { kind: 'entity' as const, row: store.entity(uid) }
    : uid.startsWith('f_')
      ? { kind: 'fact' as const, row: store.fact(uid) }
      : uid.startsWith('b_')
        ? { kind: 'block' as const, row: store.block(uid) }
        : null;
  if (!start) return { item: uid, entries: [], truncated: false };
  if (start.kind === 'block') return { item: uid, entries: [], truncated: false }; // nothing refers to a block
  queue.push({ kind: start.kind, id: start.row.id, uid, depth: 0 });
  seen.add(`${start.kind}:${start.row.id}`);

  const push = (
    e: Omit<ImpactEntry, 'entityName'> & { entityId: number | null; documentName?: string },
    next?: Node,
  ) => {
    if (entries.length >= limit) {
      truncated = true;
      return;
    }
    const { entityId, documentName, ...rest } = e;
    // W5a (ADR 0133, FB-004): a block of a wiki-level document (a guide, a narrative) belongs to no entity.
    entries.push({
      ...rest,
      entityName:
        entityId !== null ? store.entity(entityId).display_name : `wiki document “${documentName ?? ''}”`,
    });
    if (next && next.depth < depthMax) queue.push(next);
  };

  while (queue.length > 0 && !truncated) {
    const n = queue.shift()!;
    const d = n.depth + 1;
    // An event's date fact moving moves what is anchored to the event: walk from the event too.
    const targets: { kind: 'entity' | 'fact'; id: number; on: string }[] = [
      { kind: n.kind, id: n.id, on: n.uid },
    ];
    if (n.kind === 'fact') {
      const f = factOwner.get(n.id)!;
      if (f.property === 'date') targets.push({ kind: 'entity', id: f.subject_id, on: n.uid });
    }
    if (n.kind === 'entity')
      for (const l of lives.all(n.id)) {
        const key = `entity:${l.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        push(
          {
            kind: 'entity',
            uid: l.uid,
            rel: 'incarnation',
            on: n.uid,
            depth: d,
            entity: l.uid,
            entityId: l.id,
          },
          { kind: 'entity', id: l.id, uid: l.uid, depth: d },
        );
      }
    for (const t of targets)
      for (const r of refsTo.all(t.kind, t.id)) {
        const key = `${r.from_kind}:${r.from_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (r.from_kind === 'block') {
          const b = blockOwner.get(r.from_id);
          if (!b) continue;
          push({
            kind: 'block',
            uid: b.uid,
            rel: r.rel,
            on: t.on,
            depth: d,
            entity: b.entity_id !== null ? store.uidOf('entity', b.entity_id) : null,
            entityId: b.entity_id,
            document: b.doc_uid,
            documentName: b.doc_name,
          });
        } else {
          const f = factOwner.get(r.from_id)!;
          if (f.deleted) continue;
          push(
            {
              kind: 'fact',
              uid: f.uid,
              rel: r.rel,
              on: t.on,
              depth: d,
              entity: store.uidOf('entity', f.subject_id),
              entityId: f.subject_id,
              ...factRoleSide(store, f),
            },
            { kind: 'fact', id: r.from_id, uid: f.uid, depth: d },
          );
        }
        if (truncated) break;
      }
  }
  return { item: uid, entries, truncated };
}

// ------------------------------------------------------------------------------------------------ W2b (amendment C)

export interface EntityImpact extends Impact {
  readonly openQuestions: string[];
  readonly externalPoints?: string[];
  /**
   * What the answer covered, so that an empty result never reads as "nothing depends on this": the kinds of reference
   * searched, the incarnations and documents included, the depth, and whether the walk stopped at its limit.
   */
  readonly covered: {
    readonly statement: string;
    readonly kinds: readonly string[];
    readonly incarnations: readonly { uid: string; name: string }[];
    readonly documents: number;
    readonly depth: number;
  };
  /** Typed links (Dependencies, Related Sources) to the entity, its incarnations or its documents. */
  readonly links: readonly {
    from: string;
    fromName: string;
    rel: string;
    target: 'entity' | 'incarnation' | 'document';
    to: string;
    toName: string;
  }[];
  /** Events the entity (or one of its incarnations) took part in. */
  readonly events: readonly {
    event: string;
    name: string;
    role: string | null;
    /** TOOL-4 (brief #337): whose side it took part on, when recorded. */
    side?: SideLine;
    via: string;
  }[];
  /**
   * Unlinked text: blocks whose words contain one of the entity's names without mentioning it (full-text search).
   * Labelled apart: a name in text is not a reference, and may be another entity's.
   */
  readonly unlinkedText: {
    readonly label: 'unlinked text';
    readonly names: readonly string[];
    readonly blocks: readonly {
      block: string;
      document: string;
      entity: string | null;
      entityName: string | null;
      snippet: string;
    }[];
    readonly truncated: boolean;
    /**
     * W4g (ADR 0136, FB-029): blocks where a name stands only inside a mention of another entity (“Ulema” in
     * [[Jabalian Ulema|Ulema]]). Words inside a mention are never unlinked text: these are listed apart, for reading.
     */
    readonly insideMentions: readonly InsideMention[];
  };
}

/** W4g (FB-029): a name inside the words of a mention of another entity. */
export interface InsideMention {
  readonly block: string;
  readonly document: string;
  readonly entityName: string | null;
  /** The words of the mention, and the entity it is a mention of. */
  readonly words: string;
  readonly of: string;
  readonly ofName: string;
  readonly label: string;
}

const ftsPhrase = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * Blocks whose words contain one of `names` (full-text search), leaving out the blocks in `linked` (they mention it
 * already) and those of the entities in `except` (their own words are about it). W3b.2: shared by wiki_impact and the
 * follow-up of a split.
 */
export function unlinkedText(
  store: WikiStore,
  wikiId: number,
  names: readonly string[],
  o: { except?: readonly number[]; linked?: ReadonlySet<number>; limit?: number } = {},
): {
  blocks: EntityImpact['unlinkedText']['blocks'][number][];
  truncated: boolean;
  insideMentions: InsideMention[];
} {
  const limit = o.limit ?? 50;
  const blocks: EntityImpact['unlinkedText']['blocks'][number][] = [];
  const insideMentions: InsideMention[] = [];
  let truncated = false;
  const usable = names.filter((n) => n.trim().length >= 3);
  if (!usable.length) return { blocks, truncated, insideMentions };
  const norms = usable.map(normName).filter((n) => n.length > 0);
  const holds = (text: string) => {
    const t = ` ${normName(text.replace(/(\p{L})['’]s(?![\p{L}\p{N}])/gu, '$1'))} `;
    return norms.some((n) => t.includes(` ${n} `));
  };
  const self = new Set((o.except ?? []).map((id) => store.uidOf('entity', id)));
  const seen = new Set<number>();
  const rows = store.db
    .prepare<
      [string, number, number],
      { id: number; uid: string; doc: string; entity_id: number | null; snip: string; content: string }
    >(
      `SELECT b.id, b.uid, d.uid AS doc, d.entity_id, b.content, snippet(blocks_fts, 0, '[', ']', '…', 12) AS snip
         FROM blocks_fts JOIN blocks b ON b.id = blocks_fts.rowid JOIN documents d ON d.id = b.document_id
        WHERE blocks_fts MATCH ? AND d.wiki_id = ? AND b.deleted = 0 AND d.deleted = 0 ORDER BY rank LIMIT ?`,
    )
    .all(usable.map(ftsPhrase).join(' OR '), wikiId, limit * 4);
  for (const r of rows) {
    if (o.linked?.has(r.id) || seen.has(r.id)) continue;
    if (r.entity_id !== null && o.except?.includes(r.entity_id)) continue;
    seen.add(r.id);
    // W4g (FB-029): the name in the block's own words (outside every mention), or only inside a mention's words.
    const content = JSON.parse(r.content) as BlockContent;
    const runs = runsOf(content);
    const outside = runs.some((run) => holds(run.map((i) => (i.type === 'text' ? i.text : ' | ')).join('')));
    if (!outside) {
      for (const run of runs)
        for (const i of run) {
          if (i.type !== 'mention' || self.has(i.entity) || !holds(i.words)) continue;
          if (insideMentions.length >= limit) continue;
          let ofName = i.entity;
          try {
            ofName = store.entity(i.entity).display_name;
          } catch {
            // a mention whose entity is gone: named by its uid
          }
          insideMentions.push({
            block: r.uid,
            document: r.doc,
            entityName: r.entity_id !== null ? store.entity(r.entity_id).display_name : null,
            words: i.words,
            of: i.entity,
            ofName,
            label: `inside a mention of ${ofName}`,
          });
        }
      continue;
    }
    if (blocks.length >= limit) {
      truncated = true;
      break;
    }
    blocks.push({
      block: r.uid,
      document: r.doc,
      entity: r.entity_id !== null ? store.uidOf('entity', r.entity_id) : null,
      entityName: r.entity_id !== null ? store.entity(r.entity_id).display_name : null,
      snippet: r.snip,
    });
  }
  return { blocks, truncated, insideMentions };
}

/**
 * W2b (ADR 0108, amendment C): everything that points at an entity, its documents and its incarnations: mentions,
 * typed links, facts with it as their value, and event participation (and, to the depth asked, what depends on those);
 * then, apart, the unlinked occurrences of its names that full-text search finds. Every answer says what it covered.
 */
export function entityImpact(
  store: WikiStore,
  uid: string,
  o: { depth?: number; limit?: number; textLimit?: number } = {},
): EntityImpact {
  const db = store.db;
  const e = store.entity(uid);
  const base = impactOf(store, uid, o);
  const lives = db
    .prepare<[number], { id: number; uid: string; display_name: string }>(
      'SELECT id, uid, display_name FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
    )
    .all(e.id);
  const ids = [e.id, ...lives.map((l) => l.id)];
  const externalPoints = store.externalPoints(ids);
  const marks = ids.map(() => '?').join(', ');
  const docs = db
    .prepare<number[], { id: number; uid: string; name: string; entity_id: number }>(
      `SELECT id, uid, name, entity_id FROM documents WHERE entity_id IN (${marks}) AND deleted = 0`,
    )
    .all(...ids);
  const name = (id: number) => store.entity(id).display_name;
  const links: EntityImpact['links'][number][] = [];
  for (const l of db
    .prepare<
      number[],
      { from_entity: number; rel: string; to_entity: number | null; to_document: number | null }
    >(
      `SELECT from_entity, rel, to_entity, to_document FROM links
        WHERE to_entity IN (${marks}) ${docs.length ? `OR to_document IN (${docs.map(() => '?').join(', ')})` : ''}
        ORDER BY id`,
    )
    .all(...ids, ...docs.map((d) => d.id))) {
    const from = store.entity(l.from_entity);
    if (from.deleted) continue;
    const doc = l.to_document !== null ? docs.find((d) => d.id === l.to_document) : undefined;
    links.push({
      from: from.uid,
      fromName: from.display_name,
      rel: l.rel,
      target: doc ? 'document' : l.to_entity === e.id ? 'entity' : 'incarnation',
      to: doc ? doc.uid : store.uidOf('entity', l.to_entity!),
      toName: doc ? doc.name : name(l.to_entity!),
    });
  }
  const events = db
    .prepare<
      number[],
      {
        uid: string;
        display_name: string;
        role: string | null;
        side_text: string | null;
        side_entity: number | null;
        value_entity: number;
      }
    >(
      `SELECT ev.uid, ev.display_name, f.role, f.side_text, f.side_entity, f.value_entity FROM facts f JOIN entities ev ON ev.id = f.subject_id
        WHERE f.property = 'participant' AND f.deleted = 0 AND f.value_entity IN (${marks})
          AND ev.type_key = 'event' AND ev.deleted = 0 ORDER BY ev.display_name`,
    )
    .all(...ids)
    .map((r) => {
      const { side } = factRoleSide(store, r);
      return {
        event: r.uid,
        name: r.display_name,
        role: r.role,
        ...(side !== undefined ? { side } : {}),
        via: store.uidOf('entity', r.value_entity),
      };
    });
  // Unlinked text: each name the entity or a life has had, and its aliases, as a phrase.
  const names = [
    ...new Set(
      db
        .prepare<number[], { value_text: string }>(
          `SELECT DISTINCT value_text FROM facts WHERE subject_id IN (${marks}) AND property IN ('name', 'alias')
             AND deleted = 0 AND value_text IS NOT NULL`,
        )
        .all(...ids)
        .map((r) => r.value_text.trim())
        .filter((n) => n.length >= 3),
    ),
  ].sort();
  // FB-029: a life's names linked to its person (or to another of its lives) are linked: the text names who it is.
  const kin =
    e.person_id !== null
      ? db
          .prepare<[number, number], { id: number }>(
            'SELECT id FROM entities WHERE (id = ? OR person_id = ?) AND deleted = 0',
          )
          .all(e.person_id, e.person_id)
          .map((r) => r.id)
          .filter((id) => !ids.includes(id))
      : [];
  const linkedTo = [...ids, ...kin];
  const linked = new Set(
    db
      .prepare<number[], { from_id: number }>(
        `SELECT from_id FROM refs WHERE from_kind = 'block' AND to_kind = 'entity' AND rel = 'mention' AND to_id IN (${linkedTo.map(() => '?').join(', ')})`,
      )
      .all(...linkedTo)
      .map((r) => r.from_id),
  );
  const text = unlinkedText(store, e.wiki_id, names, { except: ids, linked, limit: o.textLimit ?? 50 });
  const blocks = text.blocks;
  const textTruncated = text.truncated;
  const kinds = ['mentions', 'typed links', 'facts with it as their value', 'event participation'];
  const depth = o.depth ?? 3;
  const counts = {
    mentions: base.entries.filter((x) => x.rel === 'mention').length,
    values: base.entries.filter((x) => x.rel === 'value').length,
  };
  const statement =
    `Searched ${kinds.join(', ')} pointing at ${e.display_name}` +
    (lives.length > 1
      ? `, its ${lives.length} incarnation${lives.length === 1 ? '' : 's'} (${lives.map((l) => l.display_name).join(', ')})`
      : '') +
    `${docs.length ? ` and its ${docs.length} document${docs.length === 1 ? '' : 's'}` : ''}, to depth ${depth}: ` +
    `${counts.mentions} mention${counts.mentions === 1 ? '' : 's'}, ${links.length} typed link${links.length === 1 ? '' : 's'}, ` +
    `${counts.values} fact${counts.values === 1 ? '' : 's'} with it as their value, ${events.length} event${events.length === 1 ? '' : 's'}` +
    `${base.truncated ? ' (stopped at the limit: there may be more)' : ''}. ` +
    `Unlinked text (full-text search for ${names.length ? names.map((n) => `“${n}”`).join(', ') : 'no name'}), listed apart: ${blocks.length} block${blocks.length === 1 ? '' : 's'}${textTruncated ? ' (more not shown)' : ''}` +
    `${text.insideMentions.length ? `; and ${text.insideMentions.length} where the name is only inside a mention of another entity (never unlinked text)` : ''}. ` +
    'Not covered: prose that refers to it by a pronoun or a description rather than a name.';
  return {
    ...base,
    openQuestions: store.openQuestionsNaming(ids).map((q) => q.uid),
    ...(externalPoints.length ? { externalPoints } : {}),
    covered: {
      statement,
      kinds,
      incarnations: lives.map((l) => ({ uid: l.uid, name: l.display_name })),
      documents: docs.length,
      depth,
    },
    links,
    events,
    unlinkedText: {
      label: 'unlinked text',
      names,
      blocks,
      truncated: textTruncated,
      insideMentions: text.insideMentions,
    },
  };
}
