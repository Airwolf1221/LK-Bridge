/**
 * WRITE-3 (brief #301, part 1; ADR 0157 amendment): a revision journalled before PR #216 (20 December 2026) keeps only
 * each statement and its inverse. Its revert now puts back every record whose recorded values establish what the
 * reverse would change, never overwrites later work, and names what it cannot put back in words.
 *
 * The fixtures are journals written in exactly the forms the old code wrote (taken from src/wiki/revisions.ts and
 * src/wiki/upgrades.ts at 15357ca and earlier, before #216): each statement is run as the old code ran it, and the
 * journal row stores the statement and its inverse with no guard.
 */
import { describe, expect, it } from 'vitest';
import { revertPreview } from '../../src/wiki/review.js';
import { checkedWiki, WIKI } from './helpers.js';

const owner = { author: 'owner' };
const paragraph = (text: string) => ({
  type: 'paragraph' as const,
  content: [{ type: 'text' as const, text }],
});
type Value = string | number | null;
interface Stmt {
  sql: string;
  params: Value[];
  [k: string]: unknown;
}
type Pair = [Stmt, Stmt];

const SET_WITHDRAWAL_REASON =
  "UPDATE questions SET details = json_set(details, '$.withdrawalReason', ?) WHERE id = ?";
const LINK_WHERE =
  'wiki_id = ? AND from_entity = ? AND rel = ? AND to_entity IS ? AND to_document IS ? AND to_view IS ?';
const linkRemove = (k: Value[]): Stmt => ({ sql: `DELETE FROM links WHERE ${LINK_WHERE}`, params: k });
const linkAdd = (k: Value[]): Stmt => ({
  sql: `INSERT INTO links (wiki_id, from_entity, rel, to_entity, to_document, to_view)
              SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM links WHERE ${LINK_WHERE})`,
  params: [...k, ...k],
});

function world() {
  const svc = checkedWiki();
  const { refs } = svc.edit(WIKI, owner, [
    { op: 'create_entity', ref: '$a', type: 'character', name: 'Magda' },
    { op: 'create_entity', ref: '$b', type: 'character', name: 'Bran' },
    { op: 'create_entity', ref: '$c', type: 'character', name: 'Corin' },
    { op: 'create_document', ref: '$d', entity: '$a', name: 'Chronicle' },
    { op: 'insert_block', ref: '$blk', document: '$d', content: paragraph('She rode out at dawn.') },
    { op: 'record_point', ref: '$p', entity: '$a', text: 'base' },
    { op: 'open_question', ref: '$q', items: ['$a'], text: 'Was she red-haired?' },
    { op: 'add_tag', entity: '$a', tag: 'Rider' },
  ]);
  const id = (sql: string, uid: string) => svc.db.prepare<[string], { id: number }>(sql).get(uid)!.id;
  const ctx = {
    svc,
    wiki: svc.wiki(WIKI).id,
    uids: refs as Record<string, string>,
    a: id('SELECT id FROM entities WHERE uid = ?', refs.$a!),
    b: id('SELECT id FROM entities WHERE uid = ?', refs.$b!),
    c: id('SELECT id FROM entities WHERE uid = ?', refs.$c!),
    doc: id('SELECT id FROM documents WHERE uid = ?', refs.$d!),
    block: id('SELECT id FROM blocks WHERE uid = ?', refs.$blk!),
    point: id('SELECT id FROM points WHERE uid = ?', refs.$p!),
    question: id('SELECT id FROM questions WHERE uid = ?', refs.$q!),
  };
  return ctx;
}
type World = ReturnType<typeof world>;

/** A revision written by the old code: each statement run as it ran it, and journalled without a guard. */
function oldRevision(w: World, pairs: (rev: number) => Pair[]): string {
  const { svc } = w;
  const made = svc.edit(WIKI, owner, [{ op: 'create_entity', type: 'character', name: 'Scribe' }]).revision;
  const rev = svc.revisionOf(WIKI, made).id;
  svc.db.transaction(() => {
    svc.db.prepare('DELETE FROM side_effects WHERE revision_id = ?').run(rev);
    pairs(rev).forEach(([change, inverse], i) => {
      svc.db.prepare(change.sql).run(...change.params);
      svc.db
        .prepare('INSERT INTO side_effects (revision_id, seq, do_stmt, undo_stmt) VALUES (?, ?, ?, ?)')
        .run(rev, i + 1, JSON.stringify(change), JSON.stringify(inverse));
    });
  })();
  return made;
}

const one = <T>(w: World, sql: string, ...p: Value[]) => w.svc.db.prepare<Value[], T>(sql).get(...p);
const all = <T>(w: World, sql: string, ...p: Value[]) => w.svc.db.prepare<Value[], T>(sql).all(...p);

interface Case {
  /** The world as it stood before the old revision. */
  setup?: (w: World) => void;
  /** The old statements, as the old code wrote them. */
  pairs: (w: World, rev: number) => Pair[];
  /** The records' state, compared before, after and once reverted. */
  state: (w: World) => unknown;
  /** A later edit to the same record (none where no later edit can differ from the revert's own outcome). */
  later?: (w: World) => void;
  /** What the later edit must leave as it was (default: the whole state). */
  kept?: (w: World) => unknown;
  /** False where the record concerns no page (a name decision). */
  pages?: false;
  /** Words the question about it must hold. */
  words: (w: World) => string[];
}

const CASES: Record<string, Case> = {
  'a point’s words': {
    pairs: (w) => [
      [
        { sql: 'UPDATE points SET text = ? WHERE id = ?', params: ['changed', w.point] },
        { sql: 'UPDATE points SET text = ? WHERE id = ?', params: ['base', w.point] },
      ],
    ],
    state: (w) => one(w, 'SELECT text FROM points WHERE id = ?', w.point),
    later: (w) => w.svc.edit(WIKI, owner, [{ op: 'edit_point', point: w.uids.$p!, text: 'later' }]),
    words: () => ['the unresolved point “later” on Magda', 'its words would have gone back to “base”'],
  },
  'a point narrowed (its mark and its scope together)': {
    pairs: (w, rev) => {
      const fact = one<{ id: number }>(w, 'SELECT id FROM facts ORDER BY id LIMIT 1')!.id;
      const mark = 'UPDATE points SET narrowed_rev = ? WHERE id = ?';
      const del = 'DELETE FROM point_items WHERE point_id = ? AND item_kind = ? AND item_id = ?';
      const ins = 'INSERT OR IGNORE INTO point_items (point_id, item_kind, item_id) VALUES (?, ?, ?)';
      return [
        [
          { sql: mark, params: [rev, w.point] },
          { sql: mark, params: [null, w.point] },
        ],
        [
          { sql: ins, params: [w.point, 'block', w.block] },
          { sql: del, params: [w.point, 'block', w.block] },
        ],
        [
          { sql: ins, params: [w.point, 'fact', fact] },
          { sql: del, params: [w.point, 'fact', fact] },
        ],
      ];
    },
    state: (w) => [
      one(w, 'SELECT narrowed_rev FROM points WHERE id = ?', w.point),
      all(w, 'SELECT item_kind, item_id FROM point_items WHERE point_id = ? ORDER BY 1, 2', w.point),
    ],
    later: (w) =>
      w.svc.db.prepare("DELETE FROM point_items WHERE point_id = ? AND item_kind = 'fact'").run(w.point),
    words: () => ['the scope of the unresolved point “base” on Magda', 'its scope would have gone back'],
  },
  'a point withdrawn with its entity': {
    pairs: (w) => [
      [
        {
          sql: "UPDATE points SET state = 'withdrawn' WHERE id = ?",
          params: [w.point],
          withdrawnPoint: { uid: w.uids.$p, text: 'base' },
        },
        { sql: 'UPDATE points SET state = ? WHERE id = ?', params: ['open', w.point] },
      ],
    ],
    state: (w) => one(w, 'SELECT state FROM points WHERE id = ?', w.point),
    later: (w) => w.svc.db.prepare("UPDATE points SET state = 'settled' WHERE id = ?").run(w.point),
    words: () => ['the unresolved point “base” on Magda', 'it would have been open again'],
  },
  'a point settled': {
    pairs: (w, rev) => [
      [
        {
          sql: "UPDATE points SET state = 'settled', settlement = ?, ruling_id = ?, settled_rev = ?, settled_at = ? WHERE id = ?",
          params: ['Yes, red.', null, rev, 77, w.point],
        },
        {
          sql: "UPDATE points SET state = 'open', settlement = NULL, ruling_id = NULL, settled_rev = NULL, settled_at = NULL WHERE id = ?",
          params: [w.point],
        },
      ],
    ],
    state: (w) => one(w, 'SELECT state, settlement FROM points WHERE id = ?', w.point),
    later: (w) => w.svc.db.prepare("UPDATE points SET settlement = 'No, dark.' WHERE id = ?").run(w.point),
    words: () => ['the unresolved point “base” on Magda', 'it would have been open again'],
  },
  'a question tied to a point': {
    pairs: (w) => [
      [
        { sql: 'UPDATE questions SET point_id = ? WHERE id = ?', params: [w.point, w.question] },
        { sql: 'UPDATE questions SET point_id = NULL WHERE id = ?', params: [w.question] },
      ],
    ],
    state: (w) => one(w, 'SELECT point_id FROM questions WHERE id = ?', w.question),
    later: (w) => {
      const p = w.svc.edit(WIKI, owner, [
        { op: 'record_point', ref: '$x', entity: w.uids.$b!, text: 'other' },
      ]).refs.$x!;
      w.svc.db
        .prepare('UPDATE questions SET point_id = (SELECT id FROM points WHERE uid = ?) WHERE id = ?')
        .run(p, w.question);
    },
    words: () => [
      'the question “Was she red-haired?”',
      'it would no longer have been about an unresolved point',
    ],
  },
  'a question withdrawn, with its reason': {
    pairs: (w, rev) => [
      [
        {
          sql: 'INSERT INTO question_withdrawals (question_id, revision_id, withdrawn_at) VALUES (?, ?, ?)',
          params: [w.question, rev, 55],
        },
        { sql: 'DELETE FROM question_withdrawals WHERE question_id = ?', params: [w.question] },
      ],
      [
        { sql: SET_WITHDRAWAL_REASON, params: ['the entity was deleted', w.question] },
        {
          sql: "UPDATE questions SET details = json_remove(details, '$.withdrawalReason') WHERE id = ?",
          params: [w.question],
        },
      ],
    ],
    state: (w) => [
      one(w, 'SELECT revision_id FROM question_withdrawals WHERE question_id = ?', w.question) ?? null,
      one(
        w,
        "SELECT json_extract(details, '$.withdrawalReason') AS r FROM questions WHERE id = ?",
        w.question,
      ),
    ],
    later: (w) => w.svc.db.prepare(SET_WITHDRAWAL_REASON).run('withdrawn again by hand', w.question),
    words: () => [
      'the question “Was she red-haired?”',
      'its reason for being withdrawn would have been taken away',
    ],
  },
  'a name marked not an entity': {
    pairs: (w, rev) => [
      [
        {
          sql: 'INSERT OR IGNORE INTO name_decisions (wiki_id, norm, name, reason, revision_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          params: [w.wiki, 'oren vast', 'Oren Vast', 'a wind', rev, 9],
        },
        {
          sql: 'DELETE FROM name_decisions WHERE wiki_id = ? AND norm = ? AND revision_id = ?',
          params: [w.wiki, 'oren vast', rev],
        },
      ],
    ],
    state: (w) => all(w, 'SELECT name, reason FROM name_decisions'),
    later: (w) => w.svc.db.prepare("UPDATE name_decisions SET reason = 'a river'").run(),
    pages: false,
    words: () => ['the decision that “Oren Vast” is not an entity', 'it would have been forgotten'],
  },
  'a link set (natural key)': {
    pairs: (w) => {
      const key = [w.wiki, w.a, 'related', w.b, null, null];
      return [[linkAdd(key), linkRemove(key)]];
    },
    state: (w) => all(w, 'SELECT from_entity, rel, to_entity FROM links'),
    words: () => ['the “related” link from Magda to Bran', 'it would have been taken away'],
  },
  'a link removed (natural key)': {
    setup: (w) =>
      w.svc.db
        .prepare("INSERT INTO links (wiki_id, from_entity, rel, to_entity) VALUES (?, ?, 'related', ?)")
        .run(w.wiki, w.a, w.c),
    pairs: (w) => {
      const key = [w.wiki, w.a, 'related', w.c, null, null];
      return [[linkRemove(key), linkAdd(key)]];
    },
    state: (w) => all(w, 'SELECT from_entity, rel, to_entity FROM links'),
    words: () => ['the “related” link from Magda to Corin', 'it would have been put back'],
  },
  'links re-pointed by id (W4c.1 and earlier)': {
    setup: (w) => {
      const ins = w.svc.db.prepare(
        "INSERT INTO links (wiki_id, from_entity, rel, to_entity) VALUES (?, ?, 'related', ?)",
      );
      ins.run(w.wiki, w.b, w.c);
      ins.run(w.wiki, w.c, w.b);
    },
    pairs: (w) => {
      const link = (from: number) =>
        one<{ id: number }>(w, 'SELECT id FROM links WHERE from_entity = ?', from)!.id;
      const moved = link(w.b);
      const clash = link(w.c);
      return [
        [
          { sql: 'UPDATE links SET from_entity = ?, to_entity = ? WHERE id = ?', params: [w.a, w.c, moved] },
          { sql: 'UPDATE links SET from_entity = ?, to_entity = ? WHERE id = ?', params: [w.b, w.c, moved] },
        ],
        [
          { sql: 'DELETE FROM links WHERE id = ?', params: [clash] },
          {
            sql: 'INSERT OR IGNORE INTO links (id, wiki_id, from_entity, rel, to_entity, to_document, to_view) VALUES (?, ?, ?, ?, ?, ?, ?)',
            params: [clash, w.wiki, w.c, 'related', w.b, null, null],
          },
        ],
      ];
    },
    state: (w) => all(w, 'SELECT from_entity, rel, to_entity FROM links ORDER BY 1, 3'),
    later: (w) => w.svc.db.prepare('UPDATE links SET to_entity = ? WHERE from_entity = ?').run(w.b, w.a),
    kept: (w) => all(w, 'SELECT from_entity, to_entity FROM links WHERE from_entity <> ?', w.c),
    words: () => [
      'the “related” link from Magda to Bran',
      'it would have gone back to linking Bran to Corin',
    ],
  },
  'a retired document’s mentions lifted': {
    setup: (w) =>
      w.svc.db
        .prepare(
          "INSERT OR IGNORE INTO refs (from_kind, from_id, to_kind, to_id, rel) VALUES ('block', ?, 'entity', ?, 'mention')",
        )
        .run(w.block, w.b),
    pairs: (w) => {
      const refs = all<{ from_id: number; to_kind: string; to_id: number; rel: string }>(
        w,
        "SELECT from_id, to_kind, to_id, rel FROM refs WHERE from_kind = 'block' AND from_id = ?",
        w.block,
      );
      return [
        [
          {
            sql: "DELETE FROM refs WHERE from_kind = 'block' AND from_id IN (SELECT value FROM json_each(?))",
            params: [JSON.stringify([w.block])],
          },
          {
            sql: `INSERT OR IGNORE INTO refs (from_kind, from_id, to_kind, to_id, rel)
                  SELECT 'block', json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
                         json_extract(value, '$[3]') FROM json_each(?)`,
            params: [JSON.stringify(refs.map((r) => [r.from_id, r.to_kind, r.to_id, r.rel]))],
          },
        ],
      ];
    },
    state: (w) =>
      all(w, "SELECT to_kind, to_id, rel FROM refs WHERE from_kind = 'block' AND from_id = ?", w.block),
    later: (w) =>
      w.svc.db
        .prepare(
          "INSERT INTO refs (from_kind, from_id, to_kind, to_id, rel) VALUES ('block', ?, 'entity', ?, 'mention')",
        )
        .run(w.block, w.c),
    words: () => [
      'what the passages of the document “Chronicle” of Magda mention',
      'their mentions would have been put back',
    ],
  },
  'a contest opened': {
    pairs: (w, rev) => [
      [
        {
          sql: "INSERT INTO contests (uid, wiki_id, subject_id, property, description, created_rev, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (uid) DO UPDATE SET state = 'open'",
          params: ['c-old', w.wiki, w.a, 'birth_date', 'Conflicting birth date: two annals.', rev, 3],
        },
        { sql: "UPDATE contests SET state = 'settled' WHERE uid = ?", params: ['c-old'] },
      ],
    ],
    // The old inverse settles the contest rather than deleting it.
    state: (w) =>
      one<{ state: string }>(w, "SELECT state FROM contests WHERE uid = 'c-old'")?.state ?? 'settled',
    words: () => ['the contest over the birth date of Magda'],
  },
  'a contest settled by recalculation': {
    setup: (w) =>
      w.svc.db
        .prepare(
          "INSERT INTO contests (uid, wiki_id, subject_id, property, state, created_at) VALUES ('c-new', ?, ?, 'birth_date', 'open', 1)",
        )
        .run(w.wiki, w.a),
    pairs: (w) => {
      const id = one<{ id: number }>(w, "SELECT id FROM contests WHERE uid = 'c-new'")!.id;
      return [
        [
          { sql: "UPDATE contests SET state = 'settled' WHERE id = ?", params: [id] },
          { sql: "UPDATE contests SET state = 'open' WHERE id = ?", params: [id] },
        ],
      ];
    },
    state: (w) => all(w, 'SELECT uid, state FROM contests'),
    words: () => ['the contest over the birth date of Magda'],
  },
  'a tag re-pointed in a merge': {
    pairs: (w) => [
      [
        {
          sql: 'UPDATE tags SET entity_id = ? WHERE wiki_id = ? AND entity_id = ? AND tag = ?',
          params: [w.b, w.wiki, w.a, 'Rider'],
        },
        {
          sql: 'UPDATE tags SET entity_id = ? WHERE wiki_id = ? AND entity_id = ? AND tag = ?',
          params: [w.a, w.wiki, w.b, 'Rider'],
        },
      ],
    ],
    state: (w) => all(w, 'SELECT entity_id, tag FROM tags ORDER BY 1, 2'),
    // A later tag with the same words on the old page: nothing may be moved onto it.
    later: (w) =>
      w.svc.db.prepare("INSERT INTO tags (wiki_id, entity_id, tag) VALUES (?, ?, 'Rider')").run(w.wiki, w.a),
    words: () => ['the tag “Rider” on Bran', 'it would have gone back to Magda'],
  },
  'a tag dropped in a merge (the target already had it)': {
    setup: (w) =>
      w.svc.db.prepare("INSERT INTO tags (wiki_id, entity_id, tag) VALUES (?, ?, 'Rider')").run(w.wiki, w.b),
    pairs: (w) => {
      return [
        [
          {
            sql: 'DELETE FROM tags WHERE wiki_id = ? AND entity_id = ? AND tag = ?',
            params: [w.wiki, w.a, 'Rider'],
          },
          {
            sql: 'INSERT OR IGNORE INTO tags (wiki_id, entity_id, tag) VALUES (?, ?, ?)',
            params: [w.wiki, w.a, 'Rider'],
          },
        ],
      ];
    },
    state: (w) => all(w, 'SELECT entity_id, tag FROM tags ORDER BY 1, 2'),
    words: () => ['the tag “Rider” on Magda', 'it would have been put back'],
  },
  'an entity’s tags and links dropped when it was deleted': {
    setup: (w) => {
      w.svc.db
        .prepare("INSERT INTO links (wiki_id, from_entity, rel, to_document) VALUES (?, ?, 'depends_on', ?)")
        .run(w.wiki, w.c, w.doc);
      w.svc.db.prepare("INSERT INTO tags (wiki_id, entity_id, tag) VALUES (?, ?, 'Smith')").run(w.wiki, w.c);
    },
    pairs: (w) => {
      const drop = (table: 'tags' | 'links', col: string, id: number): Pair[] =>
        all<Record<string, Value>>(w, `SELECT * FROM ${table} WHERE ${col} = ?`, id).map((r) => {
          const cols = Object.keys(r);
          return [
            {
              sql: `DELETE FROM ${table} WHERE ${cols.map((c) => (r[c] === null ? `${c} IS NULL` : `${c} = ?`)).join(' AND ')}`,
              params: cols.filter((c) => r[c] !== null).map((c) => r[c]!),
            },
            {
              sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
              params: cols.map((c) => r[c]!),
            },
          ];
        });
      return [...drop('links', 'from_entity', w.c), ...drop('tags', 'entity_id', w.c)];
    },
    state: (w) => [
      all(w, 'SELECT tag FROM tags WHERE entity_id = ?', w.c),
      all(w, 'SELECT rel, to_document FROM links WHERE from_entity = ?', w.c),
    ],
    later: (w) =>
      w.svc.db
        .prepare("INSERT INTO links (wiki_id, from_entity, rel, to_document) VALUES (?, ?, 'related', ?)")
        .run(w.wiki, w.c, w.doc),
    // The link's id was taken by the later one: it cannot go back (its tag can, being a record of its own).
    kept: (w) => all(w, 'SELECT rel, to_document FROM links WHERE from_entity = ?', w.c),
    words: () => ['link from Corin to the document “Chronicle” of Magda'],
  },
  'a question’s subject re-pointed in a merge': {
    pairs: (w) => [
      [
        {
          sql: 'UPDATE question_items SET item_id = ? WHERE question_id = ? AND item_kind = ? AND item_id = ?',
          params: [w.b, w.question, 'entity', w.a],
        },
        {
          sql: 'UPDATE question_items SET item_id = ? WHERE question_id = ? AND item_kind = ? AND item_id = ?',
          params: [w.a, w.question, 'entity', w.b],
        },
      ],
    ],
    state: (w) => all(w, 'SELECT item_kind, item_id FROM question_items WHERE question_id = ?', w.question),
    later: (w) =>
      w.svc.db.prepare('UPDATE question_items SET item_id = ? WHERE question_id = ?').run(w.c, w.question),
    words: () => ['what the question “Was she red-haired?” is about', 'it would have been about Magda again'],
  },
  'a point re-pointed in a merge': {
    pairs: (w) => [
      [
        { sql: 'UPDATE points SET entity_id = ? WHERE id = ?', params: [w.b, w.point] },
        { sql: 'UPDATE points SET entity_id = ? WHERE id = ?', params: [w.a, w.point] },
      ],
    ],
    state: (w) => one(w, 'SELECT entity_id FROM points WHERE id = ?', w.point),
    later: (w) => w.svc.db.prepare('UPDATE points SET entity_id = ? WHERE id = ?').run(w.c, w.point),
    words: () => ['the unresolved point “base” on Corin', 'it would have gone back to Magda'],
  },
  'an image record re-pointed in a merge': {
    setup: (w) =>
      w.svc.db
        .prepare(
          "INSERT INTO image_lk (wiki_id, lk_ref, state, entity_id, updated_at) VALUES (?, 'asset:one', 'missing', ?, 1)",
        )
        .run(w.wiki, w.a),
    pairs: (w) => {
      return [
        [
          {
            sql: 'UPDATE image_lk SET entity_id = ? WHERE wiki_id = ? AND lk_ref = ?',
            params: [w.b, w.wiki, 'asset:one'],
          },
          {
            sql: 'UPDATE image_lk SET entity_id = ? WHERE wiki_id = ? AND lk_ref = ?',
            params: [w.a, w.wiki, 'asset:one'],
          },
        ],
      ];
    },
    state: (w) => all(w, 'SELECT entity_id FROM image_lk'),
    later: (w) => w.svc.db.prepare('UPDATE image_lk SET entity_id = ?').run(w.c),
    words: () => ['the LegendKeeper image of Corin', 'it would have gone back to Magda'],
  },
  'a finding closed by a repair pass': {
    setup: (w) =>
      w.svc.db
        .prepare(
          "INSERT INTO findings (uid, wiki_id, kind, key, entity_id, text, state, created_at) VALUES ('f-stale', ?, 'prose', 'stale', ?, 'A stale date', 'open', 1)",
        )
        .run(w.wiki, w.a),
    pairs: (w, rev) => {
      const stale = one<{ id: number }>(w, "SELECT id FROM findings WHERE uid = 'f-stale'")!.id;
      return [
        [
          {
            finding: { id: stale, reopening: false },
            sql: "UPDATE findings SET state='resolved',closed_rev=?,closed_at=?,reason=? WHERE id=? AND state='open'",
            params: [rev, 8, 'repair', stale],
          },
          {
            finding: { id: stale, reopening: true },
            sql: "UPDATE OR IGNORE findings SET state='open',closed_rev=NULL,closed_at=NULL,reason=NULL WHERE id=? AND state='resolved' AND closed_rev=?",
            params: [stale, rev],
          },
        ],
      ];
    },
    state: (w) => one(w, "SELECT state FROM findings WHERE uid = 'f-stale'"),
    later: (w) =>
      w.svc.db
        .prepare("UPDATE findings SET state = 'dismissed', reason = 'owner' WHERE uid = 'f-stale'")
        .run(),
    words: () => ['the finding “A stale date” on Magda', 'it would have been open again'],
  },
  'findings raised by the first name check': {
    pairs: (w) => {
      // Raised by the revision itself (not journalled), then journalled to be withdrawn by its revert.
      const named = Number(
        w.svc.db
          .prepare(
            "INSERT INTO findings (uid, wiki_id, kind, key, entity_id, text, state, created_at) VALUES ('f-name', ?, 'prose', 'name', ?, 'An unlinked name', 'open', 1)",
          )
          .run(w.wiki, w.a).lastInsertRowid,
      );
      const reason = 'Reverted the initial name check';
      return [
        [
          {
            sql: "UPDATE OR IGNORE findings SET state='open',closed_at=NULL,reason=NULL WHERE id=? AND state='resolved' AND reason=?",
            params: [named, reason],
          },
          {
            sql: "UPDATE findings SET state='resolved',closed_at=?,reason=? WHERE id=? AND state='open'",
            params: [9, reason, named],
          },
        ],
      ];
    },
    state: (w) =>
      one<{ state: string }>(w, "SELECT state FROM findings WHERE uid = 'f-name'")?.state ?? 'resolved',
    later: (w) =>
      w.svc.db
        .prepare("UPDATE findings SET state = 'dismissed', reason = 'owner' WHERE uid = 'f-name'")
        .run(),
    words: () => ['the finding “An unlinked name” on Magda', 'it would have been closed again'],
  },
};

const revert = (w: World, revision: string) => w.svc.revert(WIKI, revision, owner);

describe('WRITE-3 a revision from before #216 reverts fully', () => {
  for (const [name, c] of Object.entries(CASES))
    it(`WRITE-3 a revision from before #216 reverts fully: ${name}`, () => {
      const w = world();
      c.setup?.(w);
      const before = JSON.stringify(c.state(w));
      const old = oldRevision(w, (rev) => c.pairs(w, rev));
      const after = JSON.stringify(c.state(w));
      expect(after).not.toBe(before);
      const undone = revert(w, old);
      expect(undone.revert?.questions).toEqual([]);
      expect(JSON.stringify(c.state(w))).toBe(before);
      // The revert's own journal is the new kind: reverting it does the old edit again.
      expect(revert(w, undone.revision).revert?.questions).toEqual([]);
      expect(JSON.stringify(c.state(w))).toBe(after);
    });

  it('WRITE-3 a revision from before #216 reverts fully: a merge with tags, links, points and questions', () => {
    const w = world();
    w.svc.db
      .prepare("INSERT INTO links (wiki_id, from_entity, rel, to_entity) VALUES (?, ?, 'related', ?)")
      .run(w.wiki, w.a, w.c);
    // As the old merge ran it: the link is added under its new key, then removed from the old one.
    const state = () =>
      JSON.stringify([
        all(w, 'SELECT entity_id, tag FROM tags ORDER BY 1, 2'),
        all(w, 'SELECT from_entity, to_entity FROM links ORDER BY 1, 2'),
        one(w, 'SELECT entity_id FROM points WHERE id = ?', w.point),
        all(w, 'SELECT item_id FROM question_items WHERE question_id = ?', w.question),
      ]);
    const before = state();
    const old = oldRevision(w, () => [
      ...CASES['a tag re-pointed in a merge']!.pairs(w, 0),
      [
        linkAdd([w.wiki, w.b, 'related', w.c, null, null]),
        linkRemove([w.wiki, w.b, 'related', w.c, null, null]),
      ],
      [
        linkRemove([w.wiki, w.a, 'related', w.c, null, null]),
        linkAdd([w.wiki, w.a, 'related', w.c, null, null]),
      ],
      ...CASES['a point re-pointed in a merge']!.pairs(w, 0),
      ...CASES['a question’s subject re-pointed in a merge']!.pairs(w, 0),
    ]);
    const after = state();
    expect(after).not.toBe(before);
    expect(revert(w, old).revert?.questions).toEqual([]);
    expect(state()).toBe(before);
  });
});

describe('WRITE-3 later work is never overwritten', () => {
  for (const [name, c] of Object.entries(CASES).filter(([, c]) => c.later))
    it(`WRITE-3 later work is never overwritten: ${name}`, () => {
      const w = world();
      c.setup?.(w);
      const old = oldRevision(w, (rev) => c.pairs(w, rev));
      c.later!(w);
      const kept = c.kept ?? c.state;
      const later = JSON.stringify(kept(w));
      const questions = revert(w, old).revert?.questions ?? [];
      expect(questions).toHaveLength(1);
      expect(JSON.stringify(kept(w))).toBe(later);
    });

  it('WRITE-3 later work is never overwritten: a later value matching one between two old statements', () => {
    const w = world();
    const text = (from: string, to: string): Pair => [
      { sql: 'UPDATE points SET text = ? WHERE id = ?', params: [to, w.point] },
      { sql: 'UPDATE points SET text = ? WHERE id = ?', params: [from, w.point] },
    ];
    const old = oldRevision(w, () => [text('base', 'first'), text('first', 'second')]);
    w.svc.edit(WIKI, owner, [{ op: 'edit_point', point: w.uids.$p!, text: 'first' }]);
    expect(revert(w, old).revert?.questions).toHaveLength(1);
    expect(one(w, 'SELECT text FROM points WHERE id = ?', w.point)).toEqual({ text: 'first' });
  });

  it('WRITE-3 later work is never overwritten: a narrowed point is put back whole or not at all', () => {
    const w = world();
    CASES['a point narrowed (its mark and its scope together)']!.setup?.(w);
    const c = CASES['a point narrowed (its mark and its scope together)']!;
    const old = oldRevision(w, (rev) => c.pairs(w, rev));
    // Narrowed again since: its mark moved on, though one of the old items is still in place.
    w.svc.db.prepare('UPDATE points SET narrowed_rev = NULL WHERE id = ?').run(w.point);
    w.svc.db.prepare('UPDATE points SET narrowed_rev = ? WHERE id = ?').run(1, w.point);
    const later = JSON.stringify(c.state(w));
    expect(revert(w, old).revert?.questions).toHaveLength(1);
    expect(JSON.stringify(c.state(w))).toBe(later);
  });

  it('WRITE-3 later work is never overwritten: a link put back before an old revert re-added it', () => {
    const w = world();
    const key = [w.wiki, w.a, 'related', w.b, null, null];
    // Somebody put the link back by hand; the old revert's own add then found it there and did nothing, but its journal
    // (written without looking) records the add all the same.
    w.svc.db
      .prepare("INSERT INTO links (wiki_id, from_entity, rel, to_entity) VALUES (?, ?, 'related', ?)")
      .run(w.wiki, w.a, w.b);
    const forward = w.svc.edit(WIKI, owner, [
      { op: 'create_entity', type: 'character', name: 'Herald' },
    ]).revision;
    const old = oldRevision(w, () => [[linkAdd(key), linkRemove(key)]]);
    w.svc.db
      .prepare('UPDATE revisions SET reverts = ? WHERE uid = ?')
      .run(w.svc.revisionOf(WIKI, forward).id, old);
    const [q, ...rest] = revert(w, old).revert!.questions;
    expect(rest).toEqual([]);
    expect(all(w, 'SELECT from_entity, to_entity FROM links')).toEqual([
      { from_entity: w.a, to_entity: w.b },
    ]);
    const text = one<{ text: string }>(w, 'SELECT text FROM questions WHERE uid = ?', q!.question)!.text;
    expect(text).toContain('the “related” link from Magda to Bran');
    expect(text).toContain('can’t tell whether that revert added it or found it already there');
  });

  it('WRITE-3 a record already put back is left alone, with no question', () => {
    const w = world();
    const c = CASES['a point’s words']!;
    const old = oldRevision(w, (rev) => c.pairs(w, rev));
    w.svc.edit(WIKI, owner, [{ op: 'edit_point', point: w.uids.$p!, text: 'base' }]);
    expect(revert(w, old).revert?.questions).toEqual([]);
    expect(one(w, 'SELECT text FROM points WHERE id = ?', w.point)).toEqual({ text: 'base' });
  });
});

describe('WRITE-3 what can’t be put back is named in words', () => {
  for (const [name, c] of Object.entries(CASES).filter(([, c]) => c.later))
    it(`WRITE-3 what can’t be put back is named in words: ${name}`, () => {
      const w = world();
      c.setup?.(w);
      const old = oldRevision(w, (rev) => c.pairs(w, rev));
      c.later!(w);
      // The Review page's preview names it the same way.
      expect(revertPreview(w.svc, WIKI, [old]).overlaps[0]?.what).toContain(c.words(w)[0]);
      const [q] = revert(w, old).revert!.questions;
      const row = one<{ text: string; details: string }>(
        w,
        'SELECT text, details FROM questions WHERE uid = ?',
        q!.question,
      )!;
      for (const words of c.words(w)) expect(row.text).toContain(words);
      // No internal ids: the old question read “left record 4123 unchanged”.
      expect(row.text).not.toMatch(/\brecord \d+\b/);
      expect(row.text).not.toMatch(/(?<![\w-])\d+(?![\w-])/);
      expect(q!.uid).not.toMatch(/^\d+$/);
      // The pages concerned are on the question.
      const pages = all<{ uid: string }>(
        w,
        "SELECT e.uid FROM question_items i JOIN entities e ON e.id = i.item_id WHERE i.item_kind = 'entity' AND i.question_id = (SELECT id FROM questions WHERE uid = ?)",
        q!.question,
      ).map((r) => r.uid);
      if (c.pages !== false) expect(pages.length).toBeGreaterThan(0);
    });

  it('WRITE-3 what can’t be put back is named in words: a statement in no form the old journal explains', () => {
    const w = world();
    const old = oldRevision(w, () => [
      [
        { sql: 'UPDATE points SET text = upper(text) WHERE id = ?', params: [w.point] },
        { sql: 'UPDATE points SET text = lower(text) WHERE id = ?', params: [w.point] },
      ],
    ]);
    const [q] = revert(w, old).revert!.questions;
    const text = one<{ text: string }>(w, 'SELECT text FROM questions WHERE uid = ?', q!.question)!.text;
    expect(text).not.toMatch(/\brecord \d+\b/);
    expect(one(w, 'SELECT text FROM points WHERE id = ?', w.point)).toEqual({ text: 'BASE' });
  });
});
