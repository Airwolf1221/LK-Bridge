import { Dashes, replaceDashes } from './dashes.js';
import type { WikiStore, ItemState, ItemKind } from './store.js';
import type { Stmt } from './side-effects.js';
import type { FeatureRow } from './maps/model.js';
import type { Upgrade } from './upgrades.js';

export interface DashRepair {
  dashes: Dashes;
  records: { kind: ItemKind; id: number; state: ItemState }[];
  sides: [Stmt, Stmt][];
  features: { row: FeatureRow; name: string }[];
  notes: { uid: string; text: string }[];
}

// Select only likely rows. A range or a code block alone must not create a revision.
function plan(store: WikiStore, wiki: number): DashRepair {
  const dashes = new Dashes();
  const result: DashRepair = { dashes, records: [], sides: [], features: [], notes: [] };
  const { db } = store;
  const ids = (sql: string) => db.prepare<[number], { id: number }>(sql).all(wiki);
  for (const { id } of ids(`SELECT id FROM facts WHERE wiki_id=? AND deleted=0 AND
    (value_text GLOB '*[—–]*' OR note GLOB '*[—–]*' OR side_text GLOB '*[—–]*')`)) {
    const f = store.fact(id);
    const before = store.factState(f);
    const state = dashes.fact(before, store.entity(f.subject_id).type_key === 'image');
    if (JSON.stringify(before) !== JSON.stringify(state)) result.records.push({ kind: 'fact', id, state });
  }
  // display_name is a projection, not a second occurrence. Keep the slug and all addresses.
  for (const { id } of ids(
    "SELECT id FROM entities WHERE wiki_id=? AND deleted=0 AND display_name GLOB '*[—–]*'",
  )) {
    const state = store.entityState(store.entity(id));
    const displayName = replaceDashes(state.displayName).out;
    if (displayName !== state.displayName)
      result.records.push({ kind: 'entity', id, state: { ...state, displayName } });
  }
  for (const { id } of ids(`SELECT id FROM documents WHERE wiki_id=? AND deleted=0 AND
    (name GLOB '*[—–]*' OR scope GLOB '*[—–]*' OR narrative GLOB '*[—–]*' OR (kind='narrative' AND folder GLOB '*[—–]*'))`)) {
    const before = store.documentState(store.document(id));
    const state = dashes.document(before);
    if (JSON.stringify(before) !== JSON.stringify(state))
      result.records.push({ kind: 'document', id, state: before });
  }
  for (const { id } of ids(`SELECT b.id FROM blocks b JOIN documents d ON d.id=b.document_id
    WHERE d.wiki_id=? AND d.deleted=0 AND b.deleted=0 AND b.content GLOB '*[—–]*'`)) {
    const b = store.block(id);
    const state = store.blockState(b);
    const content = dashes.block(state.content, store.document(b.document_id));
    if (JSON.stringify(content) !== JSON.stringify(state.content))
      result.records.push({ kind: 'block', id, state });
  }
  const update = (sql: string, id: number, before: string[], after: string[]) => {
    if (before.some((v, i) => v !== after[i]))
      result.sides.push([
        { sql, params: [...after, id] },
        { sql, params: [...before, id] },
      ]);
  };
  for (const { id } of ids("SELECT id FROM points WHERE wiki_id=? AND text GLOB '*[—–]*'")) {
    const p = store.point(id);
    update('UPDATE points SET text = ? WHERE id = ?', id, [p.text], [dashes.text(p.text, 'points', p.uid)]);
  }
  for (const { id } of ids(
    "SELECT id FROM questions WHERE wiki_id=? AND (text GLOB '*[—–]*' OR details GLOB '*[—–]*')",
  )) {
    const q = store.question(id);
    const details = JSON.parse(q.details) as { context?: string; sides?: string[] };
    const next = dashes.question(details, q.uid);
    update(
      'UPDATE questions SET text = ?, details = ? WHERE id = ?',
      id,
      [q.text, q.details],
      [
        dashes.text(q.text, 'questions', q.uid),
        JSON.stringify(next) === JSON.stringify(details) ? q.details : JSON.stringify(next),
      ],
    );
  }
  for (const r of db
    .prepare<[number], { question_id: number; uid: string; reason: string }>(
      "SELECT a.question_id,q.uid,a.reason FROM answer_outcomes a JOIN questions q ON q.id=a.question_id WHERE a.wiki_id=? AND a.reason GLOB '*[—–]*'",
    )
    .all(wiki)) {
    update(
      'UPDATE answer_outcomes SET reason = ? WHERE question_id = ?',
      r.question_id,
      [r.reason],
      [dashes.text(r.reason, 'questions', r.uid)],
    );
  }
  for (const r of db
    .prepare<[number], { id: number; uid: string; title: string; decisions: string }>(
      "SELECT id,uid,title,decisions FROM workstreams WHERE wiki_id=? AND (title GLOB '*[—–]*' OR decisions GLOB '*[—–]*')",
    )
    .all(wiki)) {
    const entries = JSON.parse(r.decisions) as { text: string }[];
    const next = entries.map((e, i) => ({
      ...e,
      text: dashes.text(e.text, 'workstreams', `${r.uid} decision ${i + 1}`),
    }));
    update(
      'UPDATE workstreams SET title = ?, decisions = ? WHERE id = ?',
      r.id,
      [r.title, r.decisions],
      [
        dashes.text(r.title, 'workstreams', r.uid),
        JSON.stringify(next) === JSON.stringify(entries) ? r.decisions : JSON.stringify(next),
      ],
    );
  }
  for (const row of db
    .prepare<[number], FeatureRow>(
      "SELECT * FROM map_features WHERE wiki_id=? AND deleted=0 AND name GLOB '*[—–]*'",
    )
    .all(wiki)) {
    const name = dashes.text(row.name, 'features', row.uid);
    if (name !== row.name) result.features.push({ row, name });
  }
  for (const row of db
    .prepare<[number], { uid: string; text: string }>(
      "SELECT uid,text FROM image_notes WHERE wiki_id=? AND deleted=0 AND text GLOB '*[—–]*'",
    )
    .all(wiki)) {
    const text = dashes.text(row.text, 'images', row.uid);
    if (text !== row.text) result.notes.push({ uid: row.uid, text });
  }
  return result;
}

export const WIKI_DASHES: Upgrade = {
  name: 'wiki-dashes',
  words: 'Replace separator dashes in wiki names and prose',
  run(svc) {
    const revisions: string[] = [];
    const counts: Record<string, number> = {};
    for (const { id } of svc.db.prepare<[], { id: number }>('SELECT id FROM wikis').all()) {
      const repair = plan(svc.store, id);
      if (!repair.records.length && !repair.sides.length && !repair.notes.length && !repair.features.length)
        continue;
      revisions.push(svc.revisions.repair(id, this.name, this.words, repair));
      for (const [kind, n] of Object.entries(repair.dashes.counts)) counts[kind] = (counts[kind] ?? 0) + n;
    }
    return { ...counts, revisions };
  },
};
