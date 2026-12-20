import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { touchedEntities } from '../../src/wiki/review.js';
import { WikiService } from '../../src/wiki/service.js';
import { frozenDb } from './frozen/worlds.js';
import { WIKI } from './helpers.js';
import { OWNER } from './w5a-tools.js';

it('E-01 E-06 E-21 rebuilds applied order and historical owners from 0040, flagging missing evidence', () => {
  const db = frozenDb('fixture');
  const dir = mkdtempSync(join(tmpdir(), 'history-'));
  try {
    for (const file of readdirSync(wikiMigrationsDir()).filter((f) => f < '0041'))
      copyFileSync(join(wikiMigrationsDir(), file), join(dir, file));
    runMigrations(db, dir);
    const svc = new WikiService(db, { now: () => 1900000000000 });
    const m = svc.entity(WIKI, 'Mehrana al-Khalid').uid;
    const t = svc.entity(WIKI, 'Tarek Voss').uid;
    const a = svc.openRevision(WIKI, OWNER);
    const b = svc.edit(WIKI, OWNER, [
      { op: 'create_document', ref: '$d', entity: m, name: 'Historical notes' },
    ]);
    const doc = b.refs.$d!;
    const passage = svc.edit(WIKI, OWNER, [
      {
        op: 'insert_block',
        document: doc,
        content: { type: 'paragraph', content: [{ type: 'text', text: 'One' }] },
      },
    ]);
    svc.addOperations(a, [{ op: 'rehome_document', document: doc, to: t }]);
    svc.apply(a);
    const side = svc.edit(WIKI, OWNER, [{ op: 'open_question', ref: '$q', text: 'Is that right?' }]);
    const q = side.refs.$q!;
    const answer = svc.answerQuestion(WIKI, q, { answer: 'yes' });
    db.prepare("UPDATE side_effects SET do_stmt=json_remove(do_stmt,'$.guard') WHERE revision_id=?").run(
      svc.revisionOf(WIKI, answer.revision).id,
    );
    const missing = svc.edit(WIKI, OWNER, [
      { op: 'create_document', entity: t, name: 'No snapshot', ref: '$lost' },
    ]);
    const inferred = svc.edit(WIKI, OWNER, [
      {
        op: 'insert_block',
        document: missing.refs.$lost,
        content: { type: 'paragraph', content: [{ type: 'text', text: 'Two' }] },
      },
    ]);
    db.prepare('DELETE FROM changes WHERE revision_id=?').run(svc.revisionOf(WIKI, missing.revision).id);
    runMigrations(db, wikiMigrationsDir());
    const rev = (uid: string) => svc.revisionOf(WIKI, uid);
    const owners = (uid: string) => touchedEntities(svc, rev(uid).id).entities;
    expect(rev(a).application_seq).toBeGreaterThan(rev(passage.revision).application_seq!);
    expect(rev(side.revision).order_uncertain).toBe(1);
    expect(owners(b.revision).map((e) => e.uid)).toEqual([m]);
    expect(owners(passage.revision).map((e) => e.uid)).toEqual([m]);
    expect(owners(a).map((e) => e.uid)).toEqual([m, t]);
    expect(owners(inferred.revision)).toMatchObject([{ uid: t, inferred: true }]);
    // E-01 the old answer can be attributed exactly, even with a tied time.
    expect(svc.questions(WIKI, { state: 'answered', uid: q }).questions[0]?.answerVersion).toBe(
      answer.revision,
    );
    const undo = svc.revert(WIKI, answer.revision, OWNER);
    expect(svc.store.question(q).answer).toBeNull();
    svc.revert(WIKI, undo.revision, OWNER);
    expect(svc.store.question(q).answer).toBe('yes');
    svc.revert(WIKI, answer.revision, OWNER);
    svc.answerQuestion(WIKI, q, { answer: 'no' });
    expect(svc.revert(WIKI, answer.revision, OWNER).revert?.questions).toHaveLength(1);
    expect(svc.store.question(q).answer).toBe('no');
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(runMigrations(db, wikiMigrationsDir()).applied).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
