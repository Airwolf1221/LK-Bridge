/**
 * A1 (ADR 0101): "Re-check" reads every page a finding involves, not just one; the button only where it works.
 *
 * Against the REAL stack on the mock LegendKeeper (the audits world): a two-page finding (a link to a tab of another
 * page) re-checked still present, then gone once the OTHER page has the tab; the ordering finding reads its page, the
 * page it belongs after and its parent's listing, and its order is unchanged; a finding over AUDIT_RECHECK_MAX_PAGES is
 * refused with the reason and offered the check, which runs; chronology findings run the chronology check; a finding
 * that cannot be re-checked carries a reason and no button; and the findings API's `recheck` for every category.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { RECHECK, recheckViewOf, type TreeLookup } from '../../src/audits/recheck.js';
import { CATEGORIES, CODES, type Finding, type FindingCode } from '../../src/audits/types.js';
import { CHECKS } from '../../src/audits/service.js';
import { A, auditsWorld, type AuditsWorld } from '../audits/world.js';
import { PROJECT, PUBLIC_URL } from '../tools/helpers.js';
import { ownerConfirmedOrigin } from '../../src/admin/routes/util.js';
import { ADMIN_CSRF_PURPOSE } from '../../src/admin/guard.js';

let w: AuditsWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const audits = () => w!.stack.runtime.audits;
const open = (code: string, pageId: string, pred: (f: Finding) => boolean = () => true): Finding => {
  const f = audits()
    .list(PROJECT, { code: [code], acknowledged: 'include', limit: 500 })
    .findings.find((x) => x.pageId === pageId && x.state === 'open' && pred(x));
  if (!f) throw new Error(`no open ${code} on ${pageId}`);
  return f;
};
const gets = (from: number) =>
  w!.stack.mock.calls
    .slice(from)
    .map((c) => `${c.method} ${c.path.replace(/^\/api\/v3\/projects\/[^/]+/, '').replace(/\/(?=\?|$)/, '')}`);

describe('A1: a re-check reads every page the finding involves', () => {
  it('a two-page finding (a link to a tab of another page): still present, then gone once the other page has the tab', async () => {
    w = await auditsWorld();
    await w.snapshotAndAudit();
    const f = open('missing_target', A.linker, (x) => x.evidence.target === A.apple);
    expect(audits().recheckOf(PROJECT, f)).toEqual({ mode: 'pages', pages: 2 });
    const before = w.stack.mock.calls.length;
    const same = await audits().recheck('owner', PROJECT, f.id);
    expect(same).toMatchObject({ status: 'still_present', mode: 'pages', pages: 2 });
    expect(same.message).toMatch(/^Re-checked live \(2 pages, \d+ reads\): it is still there\.$/);
    // Both pages read live, and nothing but reads.
    const calls = gets(before);
    expect(calls).toEqual(
      expect.arrayContaining([`GET /resources/${A.linker}`, `GET /resources/${A.apple}`]),
    );
    expect(calls.every((c) => c.startsWith('GET '))).toBe(true);
    expect(same.reads).toBe(calls.length);
    expect(same.finding!.source).toMatchObject({ kind: 'live', ageMs: 0 });
    // The OTHER page gets the tab in the app: only a re-check that reads it can tell.
    const apple = w.repo.live(A.apple)!;
    const repo = w.repo as unknown as { docs: Map<string, unknown> };
    repo.docs.set('nodoc001', {
      id: 'nodoc001',
      resourceId: A.apple,
      name: 'Notes',
      type: 'page',
      rank: 'r0000000zzz',
      isHidden: false,
      deletedAt: null,
    });
    apple.docs.push('nodoc001');
    const gone = await audits().recheck('owner', PROJECT, f.id);
    expect(gone).toMatchObject({ status: 'gone', mode: 'pages', pages: 2 });
    expect(gone.finding).toMatchObject({ state: 'gone' });
    const log = w.stack.db
      .prepare("SELECT after FROM audit_log WHERE action = 'audits.recheck' ORDER BY id")
      .all() as { after: string }[];
    expect(log.map((l) => JSON.parse(l.after) as Record<string, unknown>)).toEqual([
      expect.objectContaining({ mode: 'pages', pages: 2, result: 'still present' }),
      expect.objectContaining({ mode: 'pages', pages: 2, result: 'gone' }),
    ]);
  }, 120_000);

  it('a link to a page that no longer exists stays a finding when the target is read live and is still gone', async () => {
    w = await auditsWorld();
    await w.snapshotAndAudit();
    const f = open('missing_target', A.linker, (x) => x.evidence.target === 'ghost001');
    expect(audits().recheckOf(PROJECT, f)).toEqual({ mode: 'pages', pages: 2 });
    const r = await audits().recheck('owner', PROJECT, f.id);
    expect(r).toMatchObject({ status: 'still_present', mode: 'pages' });
  }, 120_000);

  it('ordering: the page, the page it belongs after and the parent, with the parent’s children listed; the order is unchanged', async () => {
    w = await auditsWorld();
    await w.snapshotAndAudit();
    const f = open('out_of_order', A.cherry);
    expect(audits().recheckOf(PROJECT, f)).toEqual({ mode: 'pages', pages: 3 });
    const ranks = () => w!.repo.children(A.zoo).map((r) => `${r.id}:${r.rank}`);
    const order = ranks();
    const before = w.stack.mock.calls.length;
    const r = await audits().recheck('owner', PROJECT, f.id);
    expect(r).toMatchObject({ status: 'still_present', mode: 'pages', pages: 3 });
    const calls = gets(before);
    expect(calls).toEqual(
      expect.arrayContaining([
        `GET /resources/${A.cherry}`,
        `GET /resources/${A.banana}`,
        `GET /resources/${A.zoo}`,
        'GET /resources',
      ]),
    );
    expect(calls.every((c) => c.startsWith('GET '))).toBe(true);
    expect(ranks()).toEqual(order); // a re-check never moves anything
    expect(r.finding!.evidence).toMatchObject({ belongsAfter: { id: A.banana } });
    // Renamed in the app so that it sorts first: the listing tells, and the finding is gone.
    w.repo.live(A.cherry)!.name = '[BSRC] Aardvark';
    expect(await audits().recheck('owner', PROJECT, f.id)).toMatchObject({ status: 'gone', mode: 'pages' });
    expect(ranks()).toEqual(order);
  }, 120_000);

  it('over AUDIT_RECHECK_MAX_PAGES: refused with the reason, offered the check, which runs over the snapshot', async () => {
    w = await auditsWorld({ tools: { auditRecheckMaxPages: 2 } });
    await w.snapshotAndAudit();
    const f = open('out_of_order', A.cherry);
    const view = audits().recheckOf(PROJECT, f);
    expect(view.mode).toBe('check');
    expect(view.reason).toMatch(
      /involves 3 pages, more than the 2 a re-check reads live \(AUDIT_RECHECK_MAX_PAGES/,
    );
    const before = w.stack.mock.calls.length;
    await expect(audits().recheck('owner', PROJECT, f.id)).rejects.toMatchObject({
      code: 'RECHECK_TOO_MANY_PAGES',
      details: { pages: 3, cap: 2, offer: 'check' },
    });
    expect(w.stack.mock.calls.length).toBe(before); // nothing read
    const r = await audits().recheck('owner', PROJECT, f.id, { mode: 'check' });
    expect(r).toMatchObject({ status: 'still_present', mode: 'check', check: 'the ordering check' });
    expect(r.message).toMatch(/^Ran the ordering check over the current snapshot/);
    // A two-page finding is still a page re-check under a cap of 2.
    const two = open('missing_target', A.linker, (x) => x.evidence.target === A.apple);
    expect(audits().recheckOf(PROJECT, two)).toEqual({ mode: 'pages', pages: 2 });
  }, 120_000);

  it('“Run this check now” reads live the pages the bridge wrote since the snapshot', async () => {
    w = await auditsWorld();
    await w.snapshotAndAudit();
    const f = open('line_break_paragraph', A.breaks, (x) => x.blockId === 'bp1');
    const fixed = await audits().proposeFix('owner', PROJECT, f.id, {
      origin: ownerConfirmedOrigin('audits.apply_fix'),
    });
    expect(fixed.status).toBe('job_submitted');
    await w.stack.runtime.engine.wait(PROJECT, (fixed as { jobId: string }).jobId, 30_000);
    // The write's own change snapshot would show the fix; without it (taken later, or not at all) the snapshot still
    // has the old paragraph, and only the live read of the page the bridge wrote can tell.
    w.stack.db.prepare("DELETE FROM snapshots WHERE project_id = ? AND kind = 'change'").run(PROJECT);
    const r = await audits().recheck('owner', PROJECT, f.id, { mode: 'check' });
    expect(r).toMatchObject({ status: 'gone', mode: 'check', pages: 1 });
    expect(r.message).toMatch(
      /with 1 page that may have changed since read live \(your edits in the app included\): this finding is gone\.$/,
    );
  }, 120_000);

  it('I1.3 (ADR 0102, part 7): “Run this check now” counts the owner’s own edit in the app (no bridge write)', async () => {
    w = await auditsWorld();
    await w.snapshotAndAudit();
    const f = open('line_break_paragraph', A.breaks, (x) => x.blockId === 'bp1');
    // The owner joins the lines in the app: LegendKeeper has it, the snapshot and the bridge's journal do not.
    const bp1 = w.blocksOf(A.breaks).find((b) => b.id === 'bp1')!;
    (bp1 as { content: unknown }).content = [{ text: 'first line, second line' }];
    const before = w.stack.mock.calls.length;
    const r = await audits().recheck('owner', PROJECT, f.id, { mode: 'check' });
    expect(r).toMatchObject({ status: 'gone', mode: 'check' });
    expect(r.message).toMatch(/read live \(your edits in the app included\): this finding is gone\.$/);
    // Only reads: the finding's page, and LegendKeeper's listing of what it reports updated.
    const calls = gets(before);
    expect(calls).toEqual(expect.arrayContaining([`GET /resources/${A.breaks}`, 'GET /resources']));
    expect(calls.every((c) => c.startsWith('GET '))).toBe(true);
  }, 120_000);

  it('I1.3 (ADR 0102, part 7): more pages than the cap take a change snapshot first, then the check runs', async () => {
    w = await auditsWorld({ tools: { auditRecheckMaxPages: 2 } });
    await w.snapshotAndAudit();
    const f = open('out_of_order', A.cherry);
    const snaps = () =>
      (
        w!.stack.db
          .prepare("SELECT count(*) AS n FROM snapshots WHERE project_id = ? AND kind = 'change'")
          .get(PROJECT) as { n: number }
      ).n;
    const had = snaps();
    // Renamed in the app so that it sorts first: only a fresh read of the page can tell.
    w.repo.live(A.cherry)!.name = '[BSRC] Aardvark';
    const r = await audits().recheck('owner', PROJECT, f.id, { mode: 'check' });
    expect(r.message).toMatch(/after a change snapshot of 3 pages that may have changed since/);
    expect(snaps()).toBeGreaterThan(had);
    expect(r).toMatchObject({ status: 'gone', mode: 'check' });
  }, 120_000);
});

describe('A1: what the button offers', () => {
  it('chronology findings run the chronology check (the Chronology page’s own); unavailable says why', async () => {
    w = await auditsWorld();
    await w.snapshotAndAudit();
    const store = audits().store;
    // A chronology finding as an audit folds it in (the chronology is not confirmed in this world).
    const run = store.startRun(PROJECT, 'manual');
    const rows = [
      ...store.commitRows(PROJECT, run.id, [
        {
          fingerprint: 'fp-chrono',
          code: 'chronology_not_checked',
          category: 'audit',
          severity: 'info',
          pageId: null,
          pageName: null,
          pagePath: null,
          documentId: null,
          blockId: null,
          message: 'The chronology is confirmed but its check has not run yet.',
          evidence: {},
          source: { kind: 'bridge', takenAt: 0, ageMs: 0 },
          fix: null,
        },
      ]),
    ];
    void rows;
    const f = audits()
      .list(PROJECT, { code: ['chronology_not_checked'], limit: 5 })
      .findings.find((x) => x.state === 'open');
    if (f) {
      expect(audits().recheckOf(PROJECT, f)).toMatchObject({ mode: 'check' });
      await expect(audits().recheck('owner', PROJECT, f.id)).rejects.toMatchObject({
        code: 'RECHECK_UNSUPPORTED',
      });
    }
    // The spec routes every chronology code to the chronology check.
    for (const code of Object.keys(CODES) as FindingCode[])
      if (CODES[code].category === 'chronology')
        expect(RECHECK[code]).toMatchObject({ mode: 'check', check: 'chronology' });
  }, 120_000);

  it('a finding that cannot be re-checked carries a reason and no re-check', () => {
    const none = recheckViewOf(
      { code: 'stale_snapshot', pageId: null, evidence: {}, state: 'open' },
      { parentOf: () => null, childrenOf: () => [] },
      25,
    );
    expect(none.mode).toBe('none');
    expect(none.reason).toMatch(/age of the snapshot/);
    const gone = recheckViewOf(
      { code: 'out_of_order', pageId: 'p', evidence: {}, state: 'gone' },
      { parentOf: () => null, childrenOf: () => [] },
      25,
    );
    expect(gone).toEqual({ mode: 'none', reason: 'This finding is no longer present.' });
  });
});

/** A fixture finding of each code, with the evidence its check gives (only the fields the re-check reads matter). */
const EVIDENCE: Partial<Record<FindingCode, Record<string, unknown>>> = {
  missing_target: { target: 'tgt00001' },
  inaccessible_target: { target: 'tgt00001' },
  deleted_target: { target: 'tgt00001' },
  canon_refers_to_archived: { target: { id: 'tgt00001' } },
  out_of_order: { parent: { id: 'par00001' }, belongsAfter: { id: 'sib00001' } },
  character_core_missing: { index: { id: 'par00001' } },
  core_compact_wording: { art: { id: 'art00001' } },
  owner_identity_copy_drift: { identity: { id: 'idn00001' } },
  nation_subindex_nonstandard: { nation: { id: 'nat00001' } },
  territory_category_missing: { in: { id: 'par00001' } },
  category_home_mismatch: { home: { id: 'par00001' } },
  map_political_region_unlinked: { link: { id: 'tgt00001' } },
  narrative_au_index_missing: { definition: { id: 'def00001' } },
  narrative_number_duplicate: { pages: [{ id: 'page0001' }, { id: 'dup00001' }], story: 'par00001' },
  narrative_date_backwards: { story: 'par00001' },
  narrative_link_broken: { target: { id: 'tgt00001' } },
  narrative_gate_open: { chapter: { id: 'chp00001' } },
};

/** A small tree: par00001 → page0001, sib00001, sib00002; page0001 → kid00001 → kid00002. */
const TREE: TreeLookup = {
  parentOf: (id) =>
    ({
      page0001: 'par00001',
      sib00001: 'par00001',
      sib00002: 'par00001',
      kid00001: 'page0001',
      kid00002: 'kid00001',
    })[id] ?? null,
  childrenOf: (id) =>
    ({ par00001: ['page0001', 'sib00001', 'sib00002'], page0001: ['kid00001'], kid00001: ['kid00002'] })[
      id
    ] ?? [],
};

describe('A1: the findings API’s recheck for every category (a fixture per code)', () => {
  it('every code has a re-check whose check exists, and every category is covered', () => {
    const ids = new Set(CHECKS.map((c) => c.id));
    for (const [code, spec] of Object.entries(RECHECK)) {
      expect(Object.hasOwn(CODES, code), code).toBe(true);
      if (spec.mode !== 'none')
        expect(ids.has(spec.check) || spec.check === 'undated', `${code}: ${spec.check}`).toBe(true);
    }
    expect(Object.keys(RECHECK).sort()).toEqual(Object.keys(CODES).sort());
    const covered = new Set(Object.keys(RECHECK).map((c) => CODES[c as FindingCode].category));
    expect([...covered].sort()).toEqual([...CATEGORIES].sort());
  });

  it('the view per code: pages with a count, check or none with a reason, never a promise of a later snapshot where an action exists', () => {
    const table: Record<string, string> = {};
    for (const code of Object.keys(CODES) as FindingCode[]) {
      const f = { code, pageId: 'page0001', evidence: EVIDENCE[code] ?? {}, state: 'open' as const };
      const v = recheckViewOf(f, TREE, 25);
      table[code] = v.mode === 'pages' ? `pages ${v.pages}` : v.mode;
      if (v.mode !== 'pages') expect(v.reason, code).toMatch(/\S/);
      if (v.mode !== 'none')
        expect(v.reason ?? '', code).not.toMatch(/wait|after the next (full )?snapshot/i);
    }
    expect(table).toMatchObject({
      line_break_paragraph: 'pages 1',
      missing_target: 'pages 2',
      canon_refers_to_archived: 'pages 2',
      out_of_order: 'pages 3',
      character_core_missing: 'pages 2',
      core_compact_wording: 'pages 2',
      owner_identity_copy_drift: 'pages 2',
      territory_category_missing: 'pages 2',
      map_page_name_nonstandard: 'pages 2',
      narrative_number_gap: 'pages 3', // the page and its whole subtree
      narrative_number_duplicate: 'pages 7', // the pages named and the story's whole subtree
      narrative_date_backwards: 'pages 6', // the story's whole subtree (the page in it)
      governance_unknown_tool: 'pages 1',
      chronology_date_mismatch: 'check',
      duplicate_asset_folders: 'check',
      consistency_birth: 'check',
      chronology_prose_kcy: 'check',
      retired_description: 'check',
      undated_explicit: 'check',
      write_outcome_unknown: 'check',
      lifecycle_record_incomplete: 'check',
      stale_snapshot: 'none',
    });
    // A page finding that names no page is a check (its check over the snapshot).
    expect(
      recheckViewOf({ code: 'taxonomy_source_missing', pageId: null, evidence: {}, state: 'open' }, TREE, 25),
    ).toMatchObject({ mode: 'check' });
  });

  it('the dashboard API returns it on every finding, and the agents’ tool the same', async () => {
    w = await auditsWorld();
    await w.snapshotAndAudit();
    const s = w.stack.services;
    const session = s.owner.createSession('127.0.0.1', 'vitest');
    const headers = { cookie: `${s.owner.sessionCookie}=${session}`, origin: PUBLIC_URL };
    const res = await fetch(`${w.stack.base}/api/admin/audits/findings?project=test&limit=500`, { headers });
    const list = ((await res.json()) as { findings: (Finding & { recheck: unknown })[] }).findings;
    expect(list.length).toBeGreaterThan(10);
    for (const f of list) expect(f.recheck).toEqual(audits().recheckOf(PROJECT, f));
    const two = list.find((f) => f.code === 'missing_target' && f.evidence.target === A.apple)!;
    expect(two.recheck).toEqual({ mode: 'pages', pages: 2 });
    const narrative = list.find((f) => f.code === 'narrative_root_missing');
    if (narrative) expect(narrative.recheck).toMatchObject({ mode: 'check' });
    // The re-check route: Run this check now, and the over-cap offer's status.
    const csrf = s.owner.csrfToken(session, ADMIN_CSRF_PURPOSE);
    const post = async (id: number, body: unknown) => {
      const r = await fetch(`${w!.stack.base}/api/admin/audits/findings/${id}/recheck?project=test`, {
        method: 'POST',
        headers: { ...headers, 'x-csrf-token': csrf, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: r.status, json: (await r.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    const r = await post(two.id, { confirm: true, mode: 'check' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      status: 'still_present',
      mode: 'check',
      finding: { recheck: { mode: 'pages' } },
    });
    // The agents' tool reports the same mode.
    const client = await w.stack.connect();
    const tool = await w.stack.call(client, 'audit_findings', { code: 'missing_target', limit: 10 });
    const found = (tool.body as { findings: { id: number; recheck: unknown }[] }).findings;
    expect(found.length).toBeGreaterThan(0);
    for (const t of found)
      expect(t.recheck).toEqual(audits().recheckOf(PROJECT, audits().store.get(PROJECT, t.id)!));
  }, 120_000);
});
