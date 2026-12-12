/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- parsed JSON */
/**
 * I1 (ADR 0094): inconsistencies against the REAL stack on the mock LegendKeeper (test/consistency/world.ts; never
 * the live bridge, never LegendKeeper). The owner's live example, shaped as the brief quotes it: Mehrana al-Khalid's
 * blonde, blue-violet design is retired; her Reincarnational Continuity, Visual References and Personality pages say
 * so; "Nomad Frontier - Region", section "White Mane and the Ulkun", still says "Mehrana is blonde". As in the
 * repository, Mehrana I and II share the given name "Mehrana" and the alias "Mehrana al-Khalid": the declaration
 * claims those names for Mehrana I (ADR 0094 decision 3).
 *
 * - Part 1: the Nomad Frontier sentence is found; the authority pages' "retired" statements are not; "not blonde" is
 *   marked negated; a pronoun's and another name's sentences are not; archived, Legacy Canon Archive, Design
 *   References and pre-rewrite text are left out.
 * - Part 2: the queue and its cursor, re-queued after a page changes, the context, a report's validation and dedupe,
 *   the per-run cap, scopes (read cannot report; no tool fixes).
 * - Part 3: the pane's one list; Fix as one confirmed job with If-Match; Intentional and Dismiss suppress re-reports;
 *   every decision audited; agents read the owner's decisions.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Inconsistencies } from '../../src/inconsistencies/service.js';
import { IDENTITY_KEYS, LIFECYCLE } from '../packs/world.js';
import { SidebarModel } from '../resources/world.js';
import { C, f4bWorld, ownerClient, P, PROJECT, type F4bWorld } from '../consistency/world.js';

vi.setConfig({ testTimeout: 120_000 });

/** The fixture pages' ids. */
const M = {
  continuity: 'mehrrcon',
  visual: 'mehrrvis',
  personality: 'mehrrper',
  nomad: 'nomadfr1',
  archived: 'mehrarc1',
  annals: 'qishann1',
} as const;
const MEHRANA = `page:${C.mehrana1}`;

const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });
const heading = (id: string, text: string) => ({ id, kind: 'heading', level: 2, content: [{ text }] });
const canon = {
  Status: 'Authoritative',
  'Continuity Type': 'CANON',
  Continuity: 'Main',
  Inheritance: 'None',
};

const NOMAD_BODY = [
  heading('nf1', 'White Mane and the Ulkun'),
  para('nf2', 'The Ulkun keep the white mane in their songs. Mehrana is blonde, the herders say.'),
  para(
    'nf3',
    'She is blonde in every telling. Rashad al-Khalid is blonde too. Mehrana met a blonde rider at the ford.',
  ),
  para('nf4', 'Mehrana’s eyes are grey, and the Ulkun trust them.'),
  heading('nf5', 'Pre-Rewrite Notes'),
  para('nf6', 'Mehrana is blonde in the first draft.'),
];

let w: F4bWorld;
beforeAll(async () => {
  w = await f4bWorld({
    toolModes: 'seed',
    // I1.2 (ADR 0097): with I1.1's precompute test and I1.2's moved-passage step, this one world takes more full
    // snapshots than a bulk pass's share of the default hour: the hour is raised, as the minute is.
    limits: { 'key-hour': 30_000, 'project-hour': 30_000 },
    seed: (world) => {
      const r = world.repo;
      const source = (id: string, name: string, parentId: string, tags = ['CANON', 'Character']) =>
        r.seed({ id, name, parentId, referenceType: 'General Source', tags });
      source(M.continuity, '[BSRC] Mehrana I al-Khalid - Reincarnational Continuity', C.mehrana1Index);
      source(M.visual, '[BSRC] Mehrana I al-Khalid - Visual References', C.mehrana1Index);
      source(M.personality, '[BSRC] Mehrana I al-Khalid - Personality', C.mehrana1Index);
      source(M.nomad, '[BSRC] Nomad Frontier - Region', C.qishen, ['CANON']);
      source(M.annals, '[BSRC] Qishen Court Annals', C.qishen, ['CANON']);
      r.seed({
        id: M.archived,
        name: '[BARC] Mehrana Old Sketch Notes',
        parentId: LIFECYCLE.archived,
        tags: ['Archived'],
      });
    },
  });
  const props = (id: string, v: Record<string, string>) =>
    w.sidebars.page(id, [
      SidebarModel.kv(
        `kv${id}`.slice(0, 8),
        'PROPERTIES',
        IDENTITY_KEYS.map((k) => [k, v[k] ?? ''] as [string, string]),
      ),
      SidebarModel.links(`dp${id}`.slice(0, 8), 'Dependencies', []),
      SidebarModel.links(`rl${id}`.slice(0, 8), 'Related Sources', []),
      { id: `tg${id}`.slice(0, 8), kind: 'unsupported' as const, title: 'TAGS' },
    ]);
  for (const id of [M.continuity, M.visual, M.personality])
    props(id, { ...canon, Subject: 'Mehrana I al-Khalid', 'Reference Type': 'General Source' });
  props(M.nomad, { ...canon, Subject: 'Nomad Frontier', 'Reference Type': 'General Source' });
  props(M.annals, { ...canon, Subject: 'Qishen Court', 'Reference Type': 'General Source' });
  w.setBody(M.continuity, [
    heading('rc1', 'Reincarnational Continuity'),
    para('rc2', 'Mehrana’s original blonde, blue-violet-eyed design is retired. Her eyes are amber.'),
  ]);
  w.setBody(M.visual, [
    para('vr1', 'The blonde hair and blue-violet eyes of the first sketches were replaced.'),
  ]);
  w.setBody(M.personality, [
    para('pe1', 'Mehrana is no longer blonde in any current reference; she is copper-auburn.'),
  ]);
  w.setBody(M.nomad, NOMAD_BODY);
  w.setBody(M.annals, [para('an1', 'Mehrana’s hair is copper-auburn, not blonde.')]);
  w.setBody(M.archived, [para('ar1', 'Mehrana is blonde in these sketches.')]);
  w.setBody(P.legacyPage, [para('lg1', 'Mehrana is blonde, the old charter says.')]);
  w.setBody(P.designPage, [para('dg1', 'Mehrana is blonde in the concept notes.')]);
  w.rebuildTree();
  // The owner's declaration (the dashboard's form; its route is exercised below).
  w.stack.runtime.inconsistencies.store.addDeclaration(
    PROJECT,
    {
      subject: 'Mehrana I al-Khalid',
      identityPageId: C.mehrana1,
      authorityPageIds: [M.continuity, M.visual, M.personality],
      terms: ['blonde', 'blue-violet'],
      replacementTerm: 'copper-auburn',
      aliases: ['Mehrana', 'Mehrana al-Khalid'],
    },
    'owner',
  );
  await w.snapshot();
}, 180_000);
afterAll(async () => {
  await w?.close();
});

const audits = () => w.stack.runtime.audits;
/** An edit in the app: the document's version moves on. */
const edit = (id: string, blocks: unknown[]) => {
  const d = w.repo.blocks.get(w.mainOf(id)) as { version: number };
  w.repo.blocks.set(w.mainOf(id), { version: d.version + 1, blocks });
};
const retired = (state: 'open' | 'any' = 'open') =>
  audits()
    .list(PROJECT, { category: ['retired_descriptions'], acknowledged: 'include', limit: 500 })
    .findings.filter((f) => state === 'any' || f.state === 'open');

describe('Part 1: retired descriptions (the nightly audit)', () => {
  it('finds the Nomad Frontier sentence, with page, section, excerpt and authority', () => {
    const nomad = retired().filter((f) => f.pageId === M.nomad);
    expect(nomad.map((f) => f.evidence.excerpt)).toEqual(['Mehrana is blonde, the herders say.']);
    const f = nomad[0]!;
    expect(f).toMatchObject({ code: 'retired_description', severity: 'warning', blockId: 'nf2' });
    expect(f.evidence).toMatchObject({
      subject: 'Mehrana I al-Khalid',
      subjectKey: MEHRANA,
      term: 'blonde',
      kind: 'plain',
      section: 'White Mane and the Ulkun',
      pageName: '[BSRC] Nomad Frontier - Region',
      replacementTerm: 'copper-auburn',
    });
    expect((f.evidence.authorityPages as { id: string }[]).map((a) => a.id)).toEqual([
      M.continuity,
      M.visual,
      M.personality,
    ]);
  });

  it('skips the authority pages’ own statements that the term is retired', () => {
    const on = retired('any').filter((f) =>
      [M.continuity, M.visual, M.personality].includes(f.pageId as never),
    );
    expect(on).toEqual([]);
  });

  it('marks a negated mention elsewhere (still reported)', () => {
    const annals = retired().filter((f) => f.pageId === M.annals);
    expect(annals).toHaveLength(1);
    expect(annals[0]).toMatchObject({ code: 'retired_description_negated', severity: 'info' });
    expect(annals[0]!.evidence.kind).toBe('negated');
  });

  it('never a pronoun’s, another name’s or an ungoverned mention', () => {
    const texts = retired().map((f) => f.evidence.excerpt);
    expect(texts).not.toContain('She is blonde in every telling.');
    expect(texts).not.toContain('Rashad al-Khalid is blonde too.');
    expect(texts).not.toContain('Mehrana met a blonde rider at the ford.');
  });

  it('leaves out archived pages, the Legacy Canon Archive, the Design References and pre-rewrite sections', () => {
    const pages = new Set(retired('any').map((f) => f.pageId));
    for (const id of [M.archived, P.legacyPage, P.designPage]) expect(pages.has(id)).toBe(false);
    expect(retired('any').map((f) => f.evidence.excerpt)).not.toContain(
      'Mehrana is blonde in the first draft.',
    );
  });

  it('costs no LegendKeeper request beyond the snapshot', async () => {
    const before = w.stack.mock.calls.length;
    await w.stack.runtime.inconsistencies.retiredItems(PROJECT);
    expect(w.stack.mock.calls.length).toBe(before);
  });
});

// ------------------------------------------------------------------------------------------------------------ Part 2

type Call = (name: string, args: Record<string, unknown>) => ReturnType<F4bWorld['call']>;
const asWriter: Call = (n, a) => w.call(n, a);
const asReader: Call = (n, a) => w.callRead(n, a);

async function allDue(call: Call = asWriter): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 50; i++) {
    const r = await call('inconsistency_sweep_queue', {
      project: PROJECT,
      limit: 50,
      ...(cursor ? { cursor } : {}),
    });
    expect(r.isError, r.text).toBe(false);
    out.push(...r.body.subjects);
    cursor = r.body.nextCursor ?? undefined;
    if (!cursor) return out;
  }
  throw new Error('the queue did not end');
}

describe('Part 2: the sweep queue and the context', () => {
  it('pages through every subject with a cursor (read scope)', async () => {
    const first = await w.callRead('inconsistency_sweep_queue', { project: PROJECT, limit: 2 });
    expect(first.isError, first.text).toBe(false);
    expect(first.body.subjects).toHaveLength(2);
    expect(typeof first.body.nextCursor).toBe('string');
    const second = await w.callRead('inconsistency_sweep_queue', {
      project: PROJECT,
      limit: 2,
      cursor: first.body.nextCursor,
    });
    const keys = [...first.body.subjects, ...second.body.subjects].map((s: any) => s.key);
    expect(new Set(keys).size).toBe(4);
    const due = await allDue(asReader);
    expect(due.map((s) => s.key)).toContain(MEHRANA);
    const bad = await w.callRead('inconsistency_sweep_queue', { project: PROJECT, cursor: 'nonsense' });
    expect(bad.body.error.code).toBe('INVALID_CURSOR');
  });

  it('gives the context: authority pages and every passage naming the subject, with page, lifecycle, section', async () => {
    const r = await w.callRead('inconsistency_subject_context', {
      project: PROJECT,
      subject: MEHRANA,
      limit: 500,
    });
    expect(r.isError, r.text).toBe(false);
    const ids = (r.body.authorityPages as any[]).map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining([C.mehrana1, M.continuity, M.visual, M.personality]));
    const nomad = (r.body.passages as any[]).filter((p) => p.page.id === M.nomad);
    expect(nomad.map((p) => p.excerpt)).toEqual([
      'Mehrana is blonde, the herders say.',
      'Mehrana met a blonde rider at the ford.',
      'Mehrana’s eyes are grey, and the Ulkun trust them.',
    ]);
    expect(nomad[0]).toMatchObject({ section: 'White Mane and the Ulkun', lifecycle: expect.anything() });
    expect(r.body.excluded).toMatchObject({ archived: 1, legacy: 1, design: 1, 'pre-rewrite': 1 });
    expect((r.body.retiredDescriptions as any[])[0]).toMatchObject({ terms: ['blonde', 'blue-violet'] });
  });

  it('re-queues a subject after a page that mentions it changes (and only then)', async () => {
    const ctx = await w.callRead('inconsistency_subject_context', { project: PROJECT, subject: MEHRANA });
    const marked = await w.callRead('inconsistency_mark_checked', {
      project: PROJECT,
      subjects: [{ subject: MEHRANA, digest: ctx.body.digest }],
      run: 'sweep-1',
    });
    expect(marked.isError, marked.text).toBe(false);
    expect((await allDue()).map((s) => s.key)).not.toContain(MEHRANA);
    // A page that does not mention her changes: she stays checked.
    edit(P.designPage, [para('dg1', 'Mehrana is blonde in the concept notes.'), para('dg2', 'Tide gates.')]);
    await w.snapshot();
    expect((await allDue()).map((s) => s.key)).not.toContain(MEHRANA);
    // The Nomad Frontier changes: due again.
    edit(M.nomad, [
      ...NOMAD_BODY.slice(0, 4),
      para('nf7', 'Mehrana rode north in the spring.'),
      ...NOMAD_BODY.slice(4),
    ]);
    await w.snapshot();
    const again = (await allDue()).find((s) => s.key === MEHRANA);
    expect(again).toBeDefined();
    expect(again.why).toMatch(/changed/i);
  });

  it('I1.1: the index’s update asks for the background precompute; its stored digests answer the queue alike', async () => {
    const inc = w.stack.runtime.inconsistencies;
    const asked = vi.spyOn(inc, 'schedulePrecompute');
    try {
      edit(M.annals, [
        para('an1', 'Mehrana’s hair is copper-auburn, not blonde.'),
        para('an2', 'Court rolls.'),
      ]);
      await w.snapshot();
      const before = await allDue();
      expect(asked).toHaveBeenCalledWith(PROJECT);
      const pre = await inc.precompute(PROJECT);
      expect(pre).toMatchObject({ subjects: expect.any(Number) });
      const stored = inc.store.digests(PROJECT);
      expect(stored.get(MEHRANA)?.digest).toBe(before.find((s) => s.key === MEHRANA).digest);
      expect(await allDue()).toEqual(before);
      // A second precompute with nothing changed works nothing out again.
      expect(await inc.precompute(PROJECT)).toMatchObject({ computed: 0 });
    } finally {
      asked.mockRestore();
    }
  });
});

describe('Part 2: reports', () => {
  const passages = async () =>
    (await w.callRead('inconsistency_subject_context', { project: PROJECT, subject: MEHRANA, limit: 500 }))
      .body.passages as any[];
  const byText = (ps: any[], text: string) => {
    const p = ps.find((x) => x.excerpt === text);
    if (!p) throw new Error(`no passage “${text}” in ${JSON.stringify(ps.map((x) => x.excerpt))}`);
    return p.passageId as string;
  };
  let amber = '';
  let grey = '';
  beforeAll(async () => {
    const ps = await passages();
    amber = byText(ps, 'Her eyes are amber.');
    grey = byText(ps, 'Mehrana’s eyes are grey, and the Ulkun trust them.');
  });
  const report = (o: Record<string, unknown> = {}, call: Call = asWriter) =>
    call('inconsistency_report', {
      project: PROJECT,
      subject: MEHRANA,
      aspect: 'eye colour',
      conflict: 'The Nomad Frontier gives her grey eyes; her continuity page says amber.',
      reasoning: 'The Reincarnational Continuity page is Authoritative and says “Her eyes are amber.”',
      authorityPageId: M.continuity,
      passages: [
        { passageId: amber, role: 'authority' },
        { passageId: grey, role: 'stale', correction: 'Mehrana’s eyes are amber, and the Ulkun trust them.' },
      ],
      run: 'sweep-1',
      ...o,
    });

  it('a read-scope connection cannot report', async () => {
    const r = await report({}, asReader);
    expect(r.isError).toBe(true);
  });

  it('no tool edits, decides or fixes', async () => {
    const tools = (await (await w.stack.connect()).listTools()).tools;
    const names = tools.map((t) => t.name).filter((n) => n.startsWith('inconsistency_'));
    // I1.2 (ADR 0097): declare_retired writes the bridge's own declaration (never a page); prioritise reorders the
    // queue; retired_candidates reads the snapshots.
    expect(names.sort()).toEqual([
      'inconsistency_decisions',
      'inconsistency_declare_retired',
      'inconsistency_mark_checked',
      'inconsistency_prioritise',
      'inconsistency_report',
      'inconsistency_retired_candidates',
      'inconsistency_subject_context',
      'inconsistency_sweep_queue',
    ]);
  });

  it('validates: passages must exist, an authority on the authority page, a stale one with a correction', async () => {
    expect(
      (
        await report({
          passages: [
            { passageId: 'ps_nope', role: 'authority' },
            { passageId: grey, role: 'stale', correction: 'x' },
          ],
        })
      ).body.error.code,
    ).toBe('PASSAGE_NOT_FOUND');
    expect((await report({ authorityPageId: M.nomad })).body.error.code).toMatch(/AUTHORITY/);
    expect(
      (
        await report({
          passages: [
            { passageId: amber, role: 'authority' },
            { passageId: grey, role: 'stale' },
          ],
        })
      ).body.error.code,
    ).toBe('NO_CORRECTION');
    expect(
      (
        await report({
          passages: [
            { passageId: amber, role: 'authority' },
            { passageId: amber, role: 'authority' },
          ],
        })
      ).isError,
    ).toBe(true);
  });

  it('records one report from evidence, then refuses its duplicate', async () => {
    const r = await report();
    expect(r.isError, r.text).toBe(false);
    expect(r.body.recorded).toMatchObject({ aspect: 'eye colour', run: 'sweep-1', state: 'open' });
    const dup = await report({ aspect: 'Eye colour', conflict: 'Grey against amber, worded otherwise.' });
    expect(dup.body.error.code).toBe('DUPLICATE_REPORT');
  });

  it('refuses a report of what the nightly rule already reports', async () => {
    const ps = await passages();
    const stale = byText(ps, 'Mehrana is blonde, the herders say.');
    const r = await report({
      aspect: 'hair colour',
      passages: [
        {
          passageId: byText(ps, 'Mehrana’s original blonde, blue-violet-eyed design is retired.'),
          role: 'authority',
        },
        { passageId: stale, role: 'stale', correction: 'Mehrana is copper-auburn, the herders say.' },
      ],
    });
    expect(r.body.error.code).toBe('DUPLICATE_OF_RULE');
  });

  it('caps reports per run (INCONSISTENCY_REPORTS_PER_RUN_MAX)', async () => {
    const real = w.stack.runtime.inconsistencies;
    const capped = new Inconsistencies({ ...real.d, reportsPerRunMax: () => 1 });
    const who = { principalId: 'sweeper', label: 'Sweeper' };
    const ps = await passages();
    const input = {
      subject: MEHRANA,
      aspect: 'riding',
      conflict: 'x',
      reasoning: 'y',
      authorityPageId: M.continuity,
      passages: [
        { passageId: amber, role: 'authority' as const },
        {
          passageId: byText(ps, 'Mehrana rode north in the spring.'),
          role: 'stale' as const,
          correction: 'z',
        },
      ],
      run: 'capped-run',
    };
    await capped.report(PROJECT, who, input);
    await expect(capped.report(PROJECT, who, { ...input, aspect: 'season' })).rejects.toMatchObject({
      code: 'REPORT_CAP_REACHED',
    });
    // Another run starts afresh.
    await expect(
      capped.report(PROJECT, who, { ...input, aspect: 'season', run: 'next-run' }),
    ).resolves.toMatchObject({
      state: 'open',
    });
  });
});

// ------------------------------------------------------------------------------------------------------------ Part 3

describe('Part 3: the Inconsistencies pane', () => {
  let owner: ReturnType<typeof ownerClient>;
  beforeAll(() => {
    owner = ownerClient(w);
  });
  const list = async (q = '') => (await owner.get(`/inconsistencies?project=${PROJECT}${q}`)).json;
  const audited = (action: string) =>
    w.stack.db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?').get(action) as { n: number };

  it('lists the rule’s findings and the agents’ reports in one list, filterable by subject, source and state', async () => {
    const all = await list('&limit=500');
    const kinds = new Set((all.items as any[]).map((i) => i.kind));
    expect(kinds).toEqual(new Set(['consistency', 'retired', 'report']));
    const mine = await list(`&subject=${encodeURIComponent(MEHRANA)}&limit=500`);
    expect((mine.items as any[]).every((i) => i.subjectKey === MEHRANA)).toBe(true);
    const agents = await list('&source=agent&limit=500');
    expect((agents.items as any[]).every((i) => i.source === 'agent')).toBe(true);
    expect((agents.items as any[]).length).toBeGreaterThan(0);
    const nomad = (mine.items as any[]).find(
      (i) =>
        i.kind === 'retired' &&
        i.passages.some(
          (p: any) => p.page.id === M.nomad && p.excerpt === 'Mehrana is blonde, the herders say.',
        ),
    );
    expect(nomad.fix).toBe('fix');
    // Side by side with the authority, the correction pre-filled.
    expect(nomad.passages.filter((p: any) => p.role === 'authority').map((p: any) => p.page.id)).toEqual([
      M.continuity,
      M.visual,
      M.personality,
    ]);
    expect(nomad.passages.find((p: any) => p.role === 'stale').correction).toBe(
      'Mehrana is copper-auburn, the herders say.',
    );
    const consistency = (all.items as any[]).find((i) => i.kind === 'consistency');
    expect(consistency.fix).toBe('pick');
  });

  it('Fix: one owner-confirmed job, written with If-Match, audited; the finding clears', async () => {
    const item = ((await list(`&subject=${encodeURIComponent(MEHRANA)}&limit=500`)).items as any[]).find(
      (i) =>
        i.kind === 'retired' &&
        i.passages.some((p: any) => p.excerpt === 'Mehrana is blonde, the herders say.'),
    );
    const unconfirmed = await owner.post(`/inconsistencies/fix?project=${PROJECT}`, {
      key: item.key,
      text: 'Mehrana is copper-auburn, the herders say.',
    });
    expect(unconfirmed.status).toBe(400);
    const before = w.stack.mock.calls.length;
    const r = await owner.post(`/inconsistencies/fix?project=${PROJECT}`, {
      key: item.key,
      text: 'Mehrana is copper-auburn, the herders say.',
      confirm: true,
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(typeof r.json.jobId).toBe('string');
    expect(r.json.proposalId).toBeUndefined();
    for (let i = 0; i < 500; i++) {
      const job = w.stack.runtime.engine.queries.getJob(PROJECT, r.json.jobId);
      if (job && ['succeeded', 'failed', 'cancelled'].includes(job.status)) {
        expect(job.status).toBe('succeeded');
        expect(job.origin).toMatchObject({ ownerConfirmed: true, tool: 'inconsistency_fix' });
        break;
      }
      await new Promise((res) => setTimeout(res, 20));
    }
    const writes = w.stack.mock.calls.slice(before).filter((c) => c.method !== 'GET');
    expect(writes.length).toBeGreaterThan(0);
    for (const c of writes) expect(c.ifMatch, JSON.stringify(c)).toBeTruthy();
    const body = JSON.stringify(w.repo.blocks.get(w.mainOf(M.nomad))!.blocks);
    expect(body).toContain('Mehrana is copper-auburn, the herders say.');
    expect(body).toContain('She is blonde in every telling.'); // only the one passage changed
    expect(audited('inconsistency.fix').n).toBe(1);
    // A fixed item is not open; the next audit no longer finds it.
    const fixed = await list('&state=fixed&limit=500');
    expect((fixed.items as any[]).map((i) => i.key)).toContain(item.key);
    await w.snapshot();
    expect(retired().some((f) => f.evidence.excerpt === 'Mehrana is blonde, the herders say.')).toBe(false);
  });

  it('Not a conflict (with a note) and a legacy Dismiss (read as Not a conflict): never reported again, audited, and readable by agents', async () => {
    const open = (await list(`&subject=${encodeURIComponent(MEHRANA)}&limit=500`)).items as any[];
    const negated = open.find((i) => i.kind === 'retired' && i.negated);
    const agentItem = open.find((i) => i.kind === 'report' && /eye colour/.test(i.summary));
    const a = await owner.post(`/inconsistencies/decide?project=${PROJECT}`, {
      key: negated.key,
      decision: 'intentional',
      note: 'The annals contrast her with the old design on purpose.',
    });
    expect(a.status, JSON.stringify(a.json)).toBe(200);
    const b = await owner.post(`/inconsistencies/decide?project=${PROJECT}`, {
      key: agentItem.key,
      decision: 'dismissed',
    });
    expect(b.status).toBe(200);
    // I1.3 (ADR 0102, part 4): "Dismiss" read as "this is fine": it is recorded as Not a conflict.
    expect(b.json.decision.decision).toBe('intentional');
    expect(audited('inconsistency.intentional').n).toBe(2);
    // The rule's finding is gone from the next run, the item kept (intentional, with its note).
    await w.snapshot();
    expect(retired().some((f) => f.pageId === M.annals)).toBe(false);
    const intentional = (await list('&state=intentional&limit=500')).items as any[];
    expect(intentional.map((i) => i.key)).toContain(negated.key);
    // I1.2 (ADR 0097, 0b): the passage moves to a new block (a new passage id), its words the same: still decided.
    edit(M.annals, [
      para('an0', 'A note first.'),
      para('an9', 'Mehrana’s hair is copper-auburn, not  blonde.'),
    ]);
    await w.snapshot();
    expect(retired().some((f) => f.pageId === M.annals)).toBe(false);
    // The agent cannot report the dismissed one again.
    const ps = (
      await w.callRead('inconsistency_subject_context', { project: PROJECT, subject: MEHRANA, limit: 500 })
    ).body.passages as any[];
    const again = await w.call('inconsistency_report', {
      project: PROJECT,
      subject: MEHRANA,
      aspect: 'eye colour',
      conflict: 'again',
      reasoning: 'again',
      authorityPageId: M.continuity,
      passages: [
        { passageId: ps.find((p) => p.excerpt === 'Her eyes are amber.').passageId, role: 'authority' },
        {
          passageId: ps.find((p) => p.excerpt === 'Mehrana’s eyes are grey, and the Ulkun trust them.')
            .passageId,
          role: 'stale',
          correction: 'Mehrana’s eyes are amber.',
        },
      ],
      run: 'sweep-2',
    });
    expect(again.body.error.code).toBe('DUPLICATE_REPORT');
    // Agents read the owner's decisions.
    const d = await w.callRead('inconsistency_decisions', { project: PROJECT, subject: MEHRANA });
    expect(d.isError, d.text).toBe(false);
    const decisions = JSON.stringify(d.body);
    expect(decisions).toContain('intentional');
    expect(decisions).toContain('The annals contrast her with the old design on purpose.');
    expect(decisions).toContain('Not a conflict: both stand');
    expect(decisions).not.toContain('dismissed');
    expect(decisions).toContain('fixed');
  });

  it('reopens an intentional item, audited', async () => {
    const intentional = ((await list('&state=intentional&limit=500')).items as any[])[0];
    const r = await owner.post(`/inconsistencies/reopen?project=${PROJECT}`, { key: intentional.key });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(audited('inconsistency.reopen').n).toBe(1);
  });

  it('the owner adds, edits and deletes retired descriptions on the dashboard, audited', async () => {
    const add = await owner.post(`/inconsistencies/declarations?project=${PROJECT}`, {
      subject: 'Mehrana II al-Khalid',
      authorityPageIds: [C.mehrana2],
      terms: ['silver-haired', ' '],
    });
    expect(add.status, JSON.stringify(add.json)).toBe(200);
    expect(add.json.declaration).toMatchObject({ identityPageId: C.mehrana2, terms: ['silver-haired'] });
    const id = add.json.declaration.id as string;
    const none = await owner.post(`/inconsistencies/declarations?project=${PROJECT}`, {
      subject: 'Nobody',
      authorityPageIds: [C.mehrana2],
      terms: ['  '],
    });
    expect(none.json.error?.code ?? none.json.code).toBe('NO_TERMS');
    const upd = await owner.post(`/inconsistencies/declarations/${id}?project=${PROJECT}`, {
      subject: 'Mehrana II al-Khalid',
      authorityPageIds: [C.mehrana2],
      terms: ['silver-haired'],
      active: false,
    });
    expect(upd.json.declaration.active).toBe(false);
    const del = await owner.post(`/inconsistencies/declarations/${id}/delete?project=${PROJECT}`, {});
    expect(del.status).toBe(200);
    const listDecl = await owner.get(`/inconsistencies/declarations?project=${PROJECT}`);
    expect((listDecl.json.declarations as any[]).map((d) => d.id)).not.toContain(id);
    for (const a of ['declaration.add', 'declaration.update', 'declaration.delete'])
      expect(audited(`inconsistency.${a}`).n).toBe(1);
  });
});
