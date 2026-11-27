/**
 * R4 A1-05 (ADR 0076 D4: Undo is refused only once applied, or when the published vocabulary holds the decision), against
 * the mock LegendKeeper (the retag world, never fetched):
 *
 * - publishing marks published only what the section states: a new canonical value and a specialist type; a plain
 *   mapping onto an existing type (an Accept, say) is not in the section and is not marked;
 * - so a plain mapping stays undoable after publishing (and can be decided again), until a fix has applied it; a new
 *   canonical value and a specialist type, once published, are refused (`DECISION_PUBLISHED`);
 * - migration 5005 clears the mark an earlier publication left on a plain mapping (before R4), and only there.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { approve } from './world.js';
import { PROJECT, retagWorld, type RetagWorld } from './retag-world.js';
import { PINNED } from './owners-world.js';
import { ROOT } from '../discover/world.js';
import { ReferenceTypeError } from '../../src/packs/reftypes/service.js';
import { loadMigrations, runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';

vi.setConfig({ testTimeout: 180_000 });

const DESK = 'a105desk';
const D = {
  polity: 'a105pol1', // Historical Polity Reference → Polity Reference (a plain mapping, accepted)
  culture: 'a105cul1', // Historical Cultural Reference → Culture Reference (a plain mapping, applied later)
  naming: 'a105nam1', // Culture & Naming Reference → a new canonical value, Naming Custom Reference
  calendar: 'a105cal1', // Arkonan Calendar Reference → a specialist type of Event
} as const;
const CANON_ROWS: [string, string][] = [
  ['Status', 'Authoritative'],
  ['Continuity Type', 'CANON'],
  ['Continuity', 'Main'],
  ['Inheritance', 'None'],
];

let w: RetagWorld;
const rt = () => w.stack.runtime;
const svc = () => rt().referenceTypes;
const decision = (value: string, category: string) => svc().store.decisionFor(PROJECT, value, category)!;
const refusal = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof ReferenceTypeError) return e.code;
    throw e;
  }
  return 'not refused';
};

beforeAll(async () => {
  w = await retagWorld({
    seed: (world) => {
      const r = world.repo;
      r.seed({ id: DESK, name: '[INDEX] A1-05 Desk', parentId: ROOT });
      const page = (id: string, name: string, tags: string[], referenceType: string) => {
        r.seed({ id, name, parentId: DESK, tags, referenceType });
        for (const [k, v] of CANON_ROWS) r.outside.setRow(id, k, v);
      };
      page(D.polity, '[BSRC] Tarim Crown - Reference', ['CANON', 'Polity'], 'Historical Polity Reference');
      page(
        D.culture,
        '[BSRC] Menkheti - Culture Reference',
        ['CANON', 'Culture'],
        'Historical Cultural Reference',
      );
      page(
        D.naming,
        '[BSRC] Fujimatsu Names - Reference',
        ['CANON', 'Culture'],
        'Culture & Naming Reference',
      );
      page(D.calendar, '[BSRC] Arkonan Calendar', ['CANON', 'Event'], 'Arkonan Calendar Reference');
    },
  });
  // Source Formatting gains "Sidebar Metadata"; the vocabulary's section is pinned as the f6a seed pins it.
  const packs = rt().packs;
  const pack = packs.get('arkona')!;
  const src = pack.governance.find((g) => g.key === 'source-formatting')!;
  const doc = w.repo.blocks.get(src.documentId)!;
  doc.blocks.push(
    { id: 'a105sbm1', kind: 'heading', level: 2, content: [{ text: 'Sidebar Metadata' }] },
    { id: 'a105sbm2', kind: 'paragraph', content: [{ text: 'Every page carries PROPERTIES.' }] },
  );
  doc.version++;
  packs.store.setGovernance(
    'arkona',
    pack.governance.map((g) =>
      g.key === 'source-formatting'
        ? { ...g, sections: [...PINNED.formatting, 'Reference Type Vocabulary'] }
        : g,
    ),
  );
  await packs.commands.approve('owner', 'arkona');
  await w.snapshot();
});
afterAll(async () => w?.close());

describe('publishing marks only what the section states', () => {
  it('a new canonical value and a specialist type are marked; a plain mapping is not', async () => {
    await svc().prepare(PROJECT);
    const plain = svc().decide('owner', PROJECT, {
      value: 'Historical Polity Reference',
      category: 'Polity',
      action: 'accept',
    });
    expect(plain).toMatchObject({ action: 'map', target: 'Polity Reference', targetNew: false });
    svc().decide('owner', PROJECT, {
      value: 'Historical Cultural Reference',
      category: 'Culture',
      action: 'accept',
    });
    const fresh = svc().decide('owner', PROJECT, {
      value: 'Culture & Naming Reference',
      category: 'Culture',
      action: 'edit',
      target: 'Naming Custom Reference',
      role: 'Naming Custom',
    });
    const specialist = svc().decide('owner', PROJECT, {
      value: 'Arkonan Calendar Reference',
      category: 'Event',
      action: 'specialist',
      scope: 'category',
    });
    const r = await svc().publish('owner', PROJECT);
    const job = await rt().engine.wait(PROJECT, r.jobId!, 20_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    expect(decision('Culture & Naming Reference', 'Culture').publishedAt).not.toBeNull();
    expect(decision('Arkonan Calendar Reference', 'Event').publishedAt).not.toBeNull();
    expect(decision('Historical Polity Reference', 'Polity').publishedAt).toBeNull();
    expect(decision('Historical Cultural Reference', 'Culture').publishedAt).toBeNull();
    // The publication carries the decisions the section states, and only those.
    expect(r.decisions).toBe(2);
    expect([...svc().store.publications(PROJECT)[0]!.decisions].sort()).toEqual(
      [fresh.id, specialist.id].sort(),
    );
  });

  it('a plain mapping can be undone after publishing, and decided again; what the section states cannot', () => {
    const plain = decision('Historical Polity Reference', 'Polity');
    expect(svc().undo('owner', PROJECT, plain.id).id).toBe(plain.id);
    expect(svc().store.decisionFor(PROJECT, 'Historical Polity Reference', 'Polity')).toBeNull();
    expect(
      svc().decide('owner', PROJECT, {
        value: 'Historical Polity Reference',
        category: 'Polity',
        action: 'edit',
        target: 'Polity Constitution Reference',
      }),
    ).toMatchObject({ action: 'map', target: 'Polity Constitution Reference', targetNew: false });
    expect(
      refusal(() => svc().undo('owner', PROJECT, decision('Culture & Naming Reference', 'Culture').id)),
    ).toBe('DECISION_PUBLISHED');
    expect(
      refusal(() => svc().undo('owner', PROJECT, decision('Arkonan Calendar Reference', 'Event').id)),
    ).toBe('DECISION_PUBLISHED');
  });

  it('…until a fix has applied it: then DECISION_APPLIED', async () => {
    // The owner approves the pack again (the governance page changed), as the publish's confirmation says.
    await rt().packs.governance('arkona');
    await rt()
      .packs.commands.approve('owner', 'arkona')
      .catch(async () => rt().packs.commands.approve('owner', 'arkona'));
    expect(rt().packs.approvedRules('arkona')!.referenceTypes!.status).toBe('published');
    await w.snapshot();
    const f = rt()
      .audits.store.list(PROJECT, { code: ['reference_type_noncanonical'], state: 'open', limit: 500 })
      .findings.find((x) => x.pageId === D.culture)!;
    expect(f.fix?.kind).toBe('reference_type');
    const p = await rt().audits.proposeFix('owner', PROJECT, f.id, {});
    expect(p.status).toBe('proposal_captured');
    if (p.status !== 'proposal_captured') return;
    const done = await approve(w, p.proposalId);
    expect(done.job?.status, JSON.stringify(done.job?.lastError)).toBe('succeeded');
    expect(
      refusal(() => svc().undo('owner', PROJECT, decision('Historical Cultural Reference', 'Culture').id)),
    ).toBe('DECISION_APPLIED');
  });
});

describe('migration 5005: the mark an earlier publication left on a plain mapping', () => {
  it('is cleared from plain mappings only; a new canonical value and a specialist type keep theirs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'm5005-'));
    for (const m of loadMigrations().filter((x) => x.version < '5005'))
      writeFileSync(join(dir, m.file), m.sql);
    const db = openDatabase(':memory:');
    runMigrations(db, dir, { context: {} });
    const insert = db.prepare(
      `INSERT INTO reference_type_decisions
         (id, project_id, value, value_key, category, action, target, target_new, role, pages, via, by, at, published_at)
       VALUES (?, 'p1', ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'owner', 1, ?)`,
    );
    insert.run(
      'plain',
      'Old Polity Reference',
      'Old Polity Reference',
      'Polity',
      'map',
      'Polity Reference',
      0,
      null,
      'accept',
      99,
    );
    insert.run(
      'fresh',
      'Old Naming Reference',
      'Old Naming Reference',
      'Culture',
      'map',
      'Naming Reference',
      1,
      'Naming',
      'edit',
      99,
    );
    insert.run(
      'spec',
      'Old Calendar Reference',
      'Old Calendar Reference',
      'Event',
      'specialist',
      null,
      0,
      null,
      'specialist',
      99,
    );
    insert.run(
      'rej',
      'Old Rejected Reference',
      'Old Rejected Reference',
      'Polity',
      'reject',
      null,
      0,
      null,
      'reject',
      null,
    );
    runMigrations(db, undefined, { context: {} });
    const at = (id: string) =>
      (
        db.prepare('SELECT published_at AS p FROM reference_type_decisions WHERE id = ?').get(id) as {
          p: number | null;
        }
      ).p;
    expect(at('plain')).toBeNull();
    expect(at('fresh')).toBe(99);
    expect(at('spec')).toBe(99);
    expect(at('rej')).toBeNull();
  });
});
