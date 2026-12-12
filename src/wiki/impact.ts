/**
 * Impact analysis (W1, ADR 0104; design: "impact analysis follows links stored both ways as things are written; it
 * does not scan the wiki"). From a changed entity, fact or block, everything that depends on it is found by walking the
 * reference index backwards: blocks that mention an entity or cite a fact, facts whose value is the entity, deductions
 * that cite a fact as a source, and facts anchored to an event (an event's date fact moving moves them, and through any
 * event among them, further), bounded by depth and count.
 */
import type { WikiStore } from './store.js';

export interface ImpactEntry {
  readonly kind: 'fact' | 'block' | 'entity';
  readonly uid: string;
  /** How it depends: `mention`, `factref`, `value`, `source`, `anchor`, `incarnation`, `subject`. */
  readonly rel: string;
  /** What it depends on (a uid). */
  readonly on: string;
  readonly depth: number;
  /** The entity it belongs to (a fact's subject, a block's document's entity) and its current name. */
  readonly entity: string;
  readonly entityName: string;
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
  const blockOwner = db.prepare<[number], { uid: string; entity_id: number }>(
    'SELECT b.uid, d.entity_id FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.id = ? AND b.deleted = 0',
  );
  const factOwner = db.prepare<
    [number],
    { uid: string; subject_id: number; property: string; deleted: number }
  >('SELECT uid, subject_id, property, deleted FROM facts WHERE id = ?');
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

  const push = (e: Omit<ImpactEntry, 'entityName'> & { entityId: number }, next?: Node) => {
    if (entries.length >= limit) {
      truncated = true;
      return;
    }
    const { entityId, ...rest } = e;
    entries.push({ ...rest, entityName: store.entity(entityId).display_name });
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
            entity: store.uidOf('entity', b.entity_id),
            entityId: b.entity_id,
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
            },
            { kind: 'fact', id: r.from_id, uid: f.uid, depth: d },
          );
        }
        if (truncated) break;
      }
  }
  return { item: uid, entries, truncated };
}
