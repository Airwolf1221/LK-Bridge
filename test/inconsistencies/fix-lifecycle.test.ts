/**
 * I1.2 (ADR 0097, Part 0): a Fix is `fixing` while its job runs, `fixed` only once the job finished (and verified),
 * and open again with the error when it failed; the owner's decisions hold by the passage's normalised words.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';
import { Inconsistencies } from '../../src/inconsistencies/service.js';
import { normHash, reportMatchKey } from '../../src/inconsistencies/text.js';

const P = 'proj_fix';

describe('I1.2 Part 0: the Fix lifecycle and text-keyed decisions', () => {
  let dir: string;
  let db: Db;
  let outcome: { state: 'running' | 'succeeded' | 'failed'; error?: string | null };
  let svc: Inconsistencies;
  const audits: string[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lkb-i12-'));
    db = openDatabase(join(dir, 'bridge.db'));
    runMigrations(db);
    db.prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, 0, 0)').run(P, 'p');
    outcome = { state: 'running' };
    audits.length = 0;
    svc = new Inconsistencies({
      db,
      consistency: {
        world: () => Promise.reject(new Error('no world in this test')),
        d: { appraisal: { index: { pages: () => new Map() } } },
      },
      reportsPerRunMax: () => 20,
      now: () => 1_700_000_000_000,
      fixOutcome: () => outcome,
      audit: (_a, action) => audits.push(action),
    });
    svc.setFixer(() => Promise.resolve({ jobId: 'job_1', summary: null }));
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const report = () =>
    svc.store.addReport(P, {
      subject: 'Mehrana',
      subjectKey: 'page:m',
      aspect: 'eye colour',
      conflict: 'grey against amber',
      reasoning: 'The continuity page says amber.',
      authorityPageId: 'pa',
      passages: [
        {
          passageId: 'ps_a',
          role: 'authority',
          pageId: 'pa',
          pageName: 'Continuity',
          lifecycle: 'Authoritative',
          documentId: 'd1',
          blockId: 'b1',
          field: null,
          section: null,
          text: 'Her eyes are amber.',
        },
        {
          passageId: 'ps_s',
          role: 'stale',
          pageId: 'pb',
          pageName: 'Nomads',
          lifecycle: 'Authoritative',
          documentId: 'd2',
          blockId: 'b2',
          field: null,
          section: null,
          text: 'Mehrana’s eyes are grey.',
          correction: 'Mehrana’s eyes are amber.',
        },
      ],
      dedupeKey: 'k1',
      principalId: 'agent',
      principalLabel: 'Agent',
      run: 'r1',
    });
  const state = (key: string) =>
    svc.items(P, { state: 'all', limit: 100, offset: 0 }).items.find((i) => i.key === key)!;

  it('shows fixing while the job runs, fixed once it succeeded', async () => {
    const r = report();
    const key = `ir:${r.id}`;
    const res = await svc.fix(P, key, { text: 'Mehrana’s eyes are amber.' }, 'owner');
    expect(res.state).toBe('fixing');
    expect(state(key).state).toBe('fixing');
    expect(svc.store.report(P, r.id)!.state).toBe('open'); // still standing (a duplicate is refused) until it ends
    await expect(svc.fix(P, key, { text: 'Mehrana’s eyes are amber.' }, 'owner')).rejects.toMatchObject({
      code: 'NOT_OPEN',
    });
    outcome = { state: 'succeeded' };
    expect(state(key).state).toBe('fixed');
    expect(svc.store.report(P, r.id)!.state).toBe('fixed');
    expect(audits).toContain('inconsistency.fixed');
  });

  it('returns to open with the error when the job failed', async () => {
    const r = report();
    const key = `ir:${r.id}`;
    await svc.fix(P, key, { text: 'Mehrana’s eyes are amber.' }, 'owner');
    outcome = { state: 'failed', error: 'The page changed since it was read (412).' };
    const i = state(key);
    expect(i.state).toBe('open');
    expect(i.fixError).toBe('The page changed since it was read (412).');
    expect(audits).toContain('inconsistency.fix_failed');
    // It can be fixed again.
    outcome = { state: 'succeeded' };
    const again = await svc.fix(P, key, { text: 'Mehrana’s eyes are amber.' }, 'owner');
    expect(again.state).toBe('fixed');
  });

  it('records the decision by the passage’s normalised words, so it survives a new passage id', () => {
    const r = report();
    const d = svc.decide(P, `ir:${r.id}`, 'dismissed', '', 'owner');
    expect(d.matchKeys).toEqual([reportMatchKey('page:m', 'eye colour', 'Mehrana’s eyes are grey.')]);
    // Punctuation, case and spacing fold away; the words do not.
    expect(normHash('Mehrana’s  eyes are GREY')).toBe(normHash('Mehrana’s eyes are grey.'));
    expect(normHash('Mehrana’s eyes are amber.')).not.toBe(normHash('Mehrana’s eyes are grey.'));
    expect(svc.store.suppressedMatches(P).has(d.matchKeys[0]!)).toBe(true);
  });
});
