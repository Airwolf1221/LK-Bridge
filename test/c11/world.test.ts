/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- parsed JSON */
/**
 * C1.1 (ADR 0099) against the REAL stack on the mock LegendKeeper (test/consistency/world.ts; never the live bridge,
 * never LegendKeeper): every wired path writes on formatted text, and every dashboard item has an action.
 *
 * - The owner's first example (a sentence split by bold dates and a mention): cleanup_apply's dry run, then the cut;
 *   a proposal's Accept; a proposal's Edit and apply. Marks around it kept; the mention listed as removed.
 * - A retired description in bold: Fix keeps the bold on the replacement.
 * - The owner's second example (a bold date and a mention in a reported sentence): the report's Fix narrows to the
 *   date, the bold and the mention kept.
 * - Negated retired mentions: Remove (a preview, then Edit and apply), and the same item as a clean-up finding: Not
 *   design history settles both; resolving in one pane resolves the other.
 * - A legacy date in bold: Accept writes the converted date, bold.
 * - A block holding an inline icon: Edit and apply shows it, read-only, with the reason.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IDENTITY_KEYS } from '../packs/world.js';
import { SidebarModel } from '../resources/world.js';
import { C, f4bWorld, K, ownerClient, PROJECT, type F4bWorld } from '../consistency/world.js';

vi.setConfig({ testTimeout: 120_000 });

const X = {
  apply: 'clnapp01',
  ledger: 'clnled01',
  rolls: 'clnrol01',
  continuity: 'mehcon01',
  nomad: 'nomadb01',
  annals: 'annneg01',
  court: 'crtneg01',
  icons: 'icnpag01',
  report: 'harrep01',
  legacy: 'legdat01',
} as const;
const HARUN = `page:${K.harun}`;

const t = (text: string) => ({ text });
const b = (text: string) => ({ text, bold: true });
const i = (text: string) => ({ text, italic: true });
const m = (label: string, resourceId: string) => ({ mention: { resourceId, text: label } });
const icon = { icon: { glyph: 'torii' } };
const para = (id: string, ...content: unknown[]) => ({ id, kind: 'paragraph', content });

/** The owner's first example, with its formatting, between two sentences that stay. */
const EXAMPLE_1 = (id: string) =>
  para(
    id,
    t('The coronation rolls are kept at Qadir. The former '),
    b('4A 554'),
    t(' anonymous-commander reports, '),
    b('Zarzakh 7th, 4A 585'),
    t(' '),
    m('Harun al-Saffar', K.harun),
    t(' dossier and '),
    b('4A 600'),
    t(' public coronation have been withdrawn. '),
    i('The rolls stay sealed.'),
  );

const canon = {
  Status: 'Authoritative',
  'Continuity Type': 'CANON',
  Continuity: 'Main',
  Inheritance: 'None',
};

let w: F4bWorld;
let owner: ReturnType<typeof ownerClient>;
const content = (id: string): any[] =>
  (w.repo.blocks.get(w.mainOf(id))!.blocks as any[]).flatMap((x) => (x.content as any[]) ?? []);
const textOf = (runs: any[]) => runs.map((r) => r.text ?? r.mention?.text ?? '').join('');

async function settled(jobId: string): Promise<any> {
  for (let n = 0; n < 1000; n++) {
    const job = w.stack.runtime.engine.queries.getJob(PROJECT, jobId);
    if (job && ['succeeded', 'failed', 'cancelled'].includes(job.status)) {
      expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
      return job;
    }
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error(`job ${jobId} did not settle`);
}
const writesSince = (n: number) => w.stack.mock.calls.slice(n).filter((c) => c.method !== 'GET');

beforeAll(async () => {
  w = await f4bWorld({
    toolModes: 'seed',
    limits: { 'key-hour': 30_000, 'project-hour': 30_000 },
    seed: (world) => {
      const r = world.repo;
      const source = (id: string, name: string, parentId: string = C.humans) =>
        r.seed({ id, name, parentId, referenceType: 'General Source', tags: ['CANON'] });
      source(X.apply, '[BSRC] Coronation Records');
      source(X.ledger, '[BSRC] Coronation Ledger');
      source(X.rolls, '[BSRC] Coronation Rolls');
      source(X.continuity, '[BSRC] Mehrana I al-Khalid - Reincarnational Continuity', C.mehrana1Index);
      source(X.nomad, '[BSRC] Nomad Steppe - Region', C.qishen);
      source(X.annals, '[BSRC] Qishen Court Annals', C.qishen);
      source(X.court, '[BSRC] Qishen Court Ceremonies', C.qishen);
      source(X.icons, '[BSRC] Qishen Shrines', C.qishen);
      source(X.report, '[BSRC] Harun al-Saffar - Recollection', C.humans);
      source(X.legacy, '[BSRC] Qadir Foundation', C.humans);
    },
  });
  const props = (id: string, subject: string) =>
    w.sidebars.page(id, [
      SidebarModel.kv(
        `kv${id}`.slice(0, 8),
        'PROPERTIES',
        IDENTITY_KEYS.map(
          (k) =>
            [k, ({ ...canon, Subject: subject, 'Reference Type': 'General Source' } as any)[k] ?? ''] as [
              string,
              string,
            ],
        ),
      ),
      SidebarModel.links(`dp${id}`.slice(0, 8), 'Dependencies', []),
      SidebarModel.links(`rl${id}`.slice(0, 8), 'Related Sources', []),
      { id: `tg${id}`.slice(0, 8), kind: 'unsupported' as const, title: 'TAGS' },
    ]);
  props(X.apply, 'Coronation Records');
  props(X.ledger, 'Coronation Ledger');
  props(X.rolls, 'Coronation Rolls');
  props(X.continuity, 'Mehrana I al-Khalid');
  props(X.nomad, 'Nomad Steppe');
  props(X.annals, 'Qishen Court');
  props(X.court, 'Qishen Court Ceremonies');
  props(X.icons, 'Qishen Shrines');
  props(X.report, 'Harun al-Saffar');
  props(X.legacy, 'Qadir Foundation');
  w.setBody(X.apply, [EXAMPLE_1('ap1')]);
  w.setBody(X.ledger, [EXAMPLE_1('le1')]);
  w.setBody(X.rolls, [EXAMPLE_1('ro1')]);
  w.setBody(X.continuity, [
    para('mc1', t('Mehrana’s original blonde design is replaced. Her hair is copper-auburn.')),
  ]);
  w.setBody(X.nomad, [para('nb1', t('Mehrana is '), b('blonde'), t(', the herders say.'))]);
  w.setBody(X.annals, [para('na1', t('Mehrana’s hair is '), i('copper-auburn'), t(', not blonde.'))]);
  w.setBody(X.court, [para('cn1', t('At court Mehrana’s hair is '), i('copper-auburn'), t(', not blonde.'))]);
  w.setBody(X.icons, [para('ic1', t('Mehrana is blonde '), icon, t(' in the shrine songs.'))]);
  w.setBody(K.harun, [
    para('hk1', t('Harun al-Saffar first met the court at Mulk al-Mithra on Isar 30th, 4A 528.')),
  ]);
  w.setBody(X.report, [
    para(
      'hr1',
      t(
        'Harun al-Saffar deliberately suppressed the reconciliation, which otherwise would have begun as early as the ',
      ),
      b('Isar 30th, 4A 527'),
      t(' royal encounter at '),
      m('Mulk al-Mithra', 'mulkmit1'),
      t(', and so on.'),
    ),
  ]);
  w.setBody(X.legacy, [para('lq1', t('Qadir was founded in '), b('1E 160'), t(' by the river clans.'))]);
  w.rebuildTree();
  w.stack.runtime.inconsistencies.store.addDeclaration(
    PROJECT,
    {
      subject: 'Mehrana I al-Khalid',
      identityPageId: C.mehrana1,
      authorityPageIds: [X.continuity],
      terms: ['blonde'],
      replacementTerm: 'copper-auburn',
      aliases: ['Mehrana', 'Mehrana al-Khalid'],
    },
    'owner',
  );
  await w.snapshot();
  owner = ownerClient(w);
}, 240_000);
afterAll(async () => {
  await w?.close();
});

const cleanupFinding = async (pageId: string, re: RegExp): Promise<any> => {
  const ctx = await w.callRead('cleanup_context', { project: PROJECT, page: pageId });
  expect(ctx.isError, ctx.text).toBe(false);
  const f = (ctx.body.findings as any[]).find((x) => re.test(x.text));
  expect(f, JSON.stringify(ctx.body.findings)).toBeTruthy();
  return f;
};
const accounting = (f: any) =>
  ((f.items ?? []) as any[]).map((x) => ({ item: x.text, as: 'superseded', note: 'withdrawn records' }));

describe('the owner’s first example: a sentence split by bold dates and a mention', () => {
  beforeAll(async () => {
    await w.stack.runtime.cleanup.scan(PROJECT);
  });

  it('cleanup_apply: the dry run shows each block whole, then the cut keeps the marks around it', async () => {
    const f = await cleanupFinding(X.apply, /withdrawn/u);
    const before = w.stack.mock.calls.length;
    const dry = await w.call('cleanup_apply', {
      project: PROJECT,
      page: X.apply,
      findings: [f.key],
      accounting: accounting(f),
      dryRun: true,
    });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.body).toMatchObject({ dryRun: true });
    const blocks = dry.body.blocks as any[];
    expect(blocks).toHaveLength(1);
    expect(blocks[0].beforeMarkdown).toContain('**4A 554**');
    expect(blocks[0].after).toBe('The coronation rolls are kept at Qadir. The rolls stay sealed.');
    expect(blocks[0].afterMarkdown).toContain('*The rolls stay sealed.*');
    expect(dry.body.alsoRemoves).toEqual(['the mention of Harun al-Saffar']);
    expect(writesSince(before)).toEqual([]);

    const r = await w.call('cleanup_apply', {
      project: PROJECT,
      page: X.apply,
      findings: [f.key],
      accounting: accounting(f),
      run: 'c11-1',
    });
    expect(r.isError, r.text).toBe(false);
    await settled(r.body.jobId as string);
    for (const c of writesSince(before)) expect(c.ifMatch, JSON.stringify(c)).toBeTruthy();
    expect(content(X.apply)).toEqual([
      t('The coronation rolls are kept at Qadir. '),
      i('The rolls stay sealed.'),
    ]);
  });

  it('a proposal: Accept writes it as one owner-confirmed job, marks kept', async () => {
    const f = await cleanupFinding(X.rolls, /withdrawn/u);
    const p = await w.call('cleanup_propose', {
      project: PROJECT,
      page: X.rolls,
      findings: [f.key],
      accounting: accounting(f),
      reason: 'Withdrawn records.',
      run: 'c11-1',
    });
    expect(p.isError, p.text).toBe(false);
    const listed = await owner.get(`/cleanup/proposals?project=${PROJECT}`);
    const prop = (listed.json.proposals as any[]).find((x) => x.page.id === X.rolls);
    expect(prop, JSON.stringify(listed.json)).toBeTruthy();
    const a = await owner.post(`/cleanup/proposals/${prop.id}/accept?project=${PROJECT}`, { confirm: true });
    expect(a.status, JSON.stringify(a.json)).toBe(200);
    await settled(a.json.jobId as string);
    expect(content(X.rolls)).toEqual([
      t('The coronation rolls are kept at Qadir. '),
      i('The rolls stay sealed.'),
    ]);
  });

  it('a proposal: Edit and apply starts from the suggestion as Markdown and writes the owner’s text', async () => {
    const f = await cleanupFinding(X.ledger, /withdrawn/u);
    const p = await w.call('cleanup_propose', {
      project: PROJECT,
      page: X.ledger,
      findings: [f.key],
      accounting: accounting(f),
      reason: 'Withdrawn records.',
      run: 'c11-1',
    });
    expect(p.isError, p.text).toBe(false);
    const listed = await owner.get(`/cleanup/proposals?project=${PROJECT}`);
    const prop = (listed.json.proposals as any[]).find((x) => x.page.id === X.ledger && x.state === 'open');
    const d = await owner.post(`/cleanup/proposals/${prop.id}/draft?project=${PROJECT}`, {});
    expect(d.status, JSON.stringify(d.json)).toBe(200);
    const draft = d.json.draft;
    expect(draft.blocks).toHaveLength(1);
    const blk = draft.blocks[0];
    expect(blk.markdown).toContain('[[Harun al-Saffar]]');
    expect(blk.suggested).toBe('The coronation rolls are kept at Qadir. *The rolls stay sealed.*');
    expect(blk.unwritable).toBeUndefined();
    const before = w.stack.mock.calls.length;
    const e = await owner.post(`/cleanup/proposals/${prop.id}/edit-apply?project=${PROJECT}`, {
      documentId: draft.documentId,
      blocks: [
        {
          blockId: blk.blockId,
          base: blk.markdown,
          markdown: 'The coronation rolls are kept at **Qadir**. *The rolls stay sealed.*',
        },
      ],
      confirm: true,
    });
    expect(e.status, JSON.stringify(e.json)).toBe(200);
    await settled(e.json.jobId as string);
    for (const c of writesSince(before)) expect(c.ifMatch, JSON.stringify(c)).toBeTruthy();
    expect(content(X.ledger)).toEqual([
      t('The coronation rolls are kept at '),
      b('Qadir'),
      t('. '),
      i('The rolls stay sealed.'),
    ]);
  });
});

describe('Inconsistencies on formatted text', () => {
  const list = async (q = '') =>
    (await owner.get(`/inconsistencies?project=${PROJECT}&limit=500${q}`)).json.items as any[];
  const itemOn = async (pageId: string, pred: (i: any) => boolean = () => true) => {
    const items = await list();
    const it = items.find(
      (x) => x.passages.some((p: any) => p.page.id === pageId && p.role !== 'authority') && pred(x),
    );
    expect(it, JSON.stringify(items.map((x) => [x.kind, x.summary]))).toBeTruthy();
    return it;
  };

  it('a retired description in bold: Fix keeps the bold on the replacement', async () => {
    const item = await itemOn(X.nomad, (x) => x.kind === 'retired');
    const before = w.stack.mock.calls.length;
    const r = await owner.post(`/inconsistencies/fix?project=${PROJECT}`, {
      key: item.key,
      text: 'Mehrana is copper-auburn, the herders say.',
      confirm: true,
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    await settled(r.json.jobId as string);
    for (const c of writesSince(before)) expect(c.ifMatch, JSON.stringify(c)).toBeTruthy();
    expect(content(X.nomad)).toEqual([t('Mehrana is '), b('copper-auburn'), t(', the herders say.')]);
  });

  it('a block with an inline icon: Edit and apply shows it read-only, with the reason', async () => {
    const item = await itemOn(X.icons, (x) => x.kind === 'retired');
    const d = await owner.post(`/inconsistencies/draft?project=${PROJECT}`, {
      key: item.key,
      text: 'Mehrana is copper-auburn in the shrine songs.',
    });
    expect(d.status, JSON.stringify(d.json)).toBe(200);
    expect(d.json.draft.blocks[0].unwritable).toMatch(/inline icon/u);
    expect(d.json.draft.blocks[0].markdown).toContain('⟦keep 1⟧');
  });

  it('the owner’s second example: a report’s Fix narrows to the date, the bold and the mention kept', async () => {
    const ctx = await w.callRead('inconsistency_subject_context', {
      project: PROJECT,
      subject: HARUN,
      limit: 500,
    });
    expect(ctx.isError, ctx.text).toBe(false);
    const ps = ctx.body.passages as any[];
    const authority = ps.find((p) => /first met the court/u.test(p.excerpt));
    const stale = ps.find((p) => /deliberately suppressed/u.test(p.excerpt));
    expect(authority && stale, JSON.stringify(ps.map((p) => p.excerpt))).toBeTruthy();
    const correction = (stale.excerpt as string).replace('4A 527', '4A 528');
    const rep = await w.call('inconsistency_report', {
      project: PROJECT,
      subject: HARUN,
      aspect: 'first meeting at Mulk al-Mithra',
      conflict: 'The recollection dates the royal encounter 4A 527; the character core says 4A 528.',
      reasoning: 'The character core is Authoritative and gives Isar 30th, 4A 528.',
      authorityPageId: K.harun,
      passages: [
        { passageId: authority.passageId, role: 'authority' },
        { passageId: stale.passageId, role: 'stale', correction },
      ],
      run: 'c11-sweep',
    });
    expect(rep.isError, rep.text).toBe(false);
    const item = await itemOn(X.report, (x) => x.kind === 'report');
    const before = w.stack.mock.calls.length;
    const r = await owner.post(`/inconsistencies/fix?project=${PROJECT}`, {
      key: item.key,
      text: correction,
      confirm: true,
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    await settled(r.json.jobId as string);
    for (const c of writesSince(before)) expect(c.ifMatch, JSON.stringify(c)).toBeTruthy();
    const runs = content(X.report);
    expect(runs).toEqual([
      t(
        'Harun al-Saffar deliberately suppressed the reconciliation, which otherwise would have begun as early as the ',
      ),
      b('Isar 30th, 4A 528'),
      t(' royal encounter at '),
      m('Mulk al-Mithra', 'mulkmit1'),
      t(', and so on.'),
    ]);
  });

  it('a negated mention: Remove previews the clause gone, and Edit and apply writes it, the italic kept', async () => {
    const item = await itemOn(X.court, (x) => x.kind === 'retired' && x.negated);
    const d = await owner.post(`/inconsistencies/draft?project=${PROJECT}`, { key: item.key, remove: true });
    expect(d.status, JSON.stringify(d.json)).toBe(200);
    const blk = d.json.draft.blocks[0];
    expect(blk.suggested).toBe('At court Mehrana’s hair is *copper-auburn*.');
    // A non-negated item cannot be removed so.
    const plain = await itemOn(X.icons, (x) => x.kind === 'retired');
    const refused = await owner.post(`/inconsistencies/draft?project=${PROJECT}`, {
      key: plain.key,
      remove: true,
    });
    expect(refused.json.error?.code ?? refused.json.code, JSON.stringify(refused.json)).toBe('NOT_NEGATED');
    // The same item is a clean-up finding too.
    await w.stack.runtime.cleanup.scan(PROJECT);
    const findings = w.stack.runtime.cleanup.findings(PROJECT, X.court);
    expect(findings.map((f) => f.itemKey)).toContain(item.key);
    const e = await owner.post(`/inconsistencies/edit-apply?project=${PROJECT}`, {
      key: item.key,
      documentId: d.json.draft.documentId,
      blocks: [{ blockId: blk.blockId, base: blk.markdown, markdown: blk.suggested }],
      confirm: true,
    });
    expect(e.status, JSON.stringify(e.json)).toBe(200);
    await settled(e.json.jobId as string);
    expect(content(X.court)).toEqual([t('At court Mehrana’s hair is '), i('copper-auburn'), t('.')]);
    // Resolved in this pane: gone from the clean-up's.
    expect(w.stack.runtime.cleanup.findings(PROJECT, X.court).some((f) => f.itemKey === item.key)).toBe(
      false,
    );
  });

  it('a negated mention in the clean-up feed: Not design history settles the inconsistency as intentional', async () => {
    const item = await itemOn(X.annals, (x) => x.kind === 'retired' && x.negated);
    await w.stack.runtime.cleanup.scan(PROJECT);
    const f = w.stack.runtime.cleanup.findings(PROJECT, X.annals).find((x) => x.itemKey === item.key);
    expect(f, JSON.stringify(w.stack.runtime.cleanup.findings(PROJECT, X.annals))).toBeTruthy();
    const r = await owner.post(`/cleanup/findings/${f!.key}/not-design-history?project=${PROJECT}`, {
      scope: 'page',
      note: 'The annals contrast her with the old design on purpose.',
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const intentional = (await list('&state=intentional')).map((x) => x.key);
    expect(intentional).toContain(item.key);
    expect(w.stack.runtime.cleanup.findings(PROJECT, X.annals).some((x) => x.itemKey === item.key)).toBe(
      false,
    );
    // Nothing on the page changed.
    expect(content(X.annals)).toEqual([t('Mehrana’s hair is '), i('copper-auburn'), t(', not blonde.')]);
    // The exclusion is listed, and the next scan keeps it out.
    const ex = await owner.get(`/cleanup/exclusions?project=${PROJECT}`);
    expect((ex.json.exclusions as any[]).length).toBeGreaterThan(0);
    await w.stack.runtime.cleanup.scan(PROJECT);
    expect(w.stack.runtime.cleanup.findings(PROJECT, X.annals).some((x) => x.itemKey === item.key)).toBe(
      false,
    );
  });
});

describe('a legacy date in bold', () => {
  it('Accept writes the converted date, still bold', async () => {
    await w.stack.runtime.legacyDates.scan(PROJECT);
    const l = await owner.get(`/legacy-dates?project=${PROJECT}&state=open`);
    const row = (l.json.dates as any[]).find((d) => d.page.id === X.legacy && d.expression === '1E 160');
    expect(row, JSON.stringify(l.json.dates)).toBeTruthy();
    const before = w.stack.mock.calls.length;
    const r = await owner.post(`/legacy-dates/accept?project=${PROJECT}`, { key: row.key, confirm: true });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    await settled(r.json.jobId as string);
    for (const c of writesSince(before)) expect(c.ifMatch, JSON.stringify(c)).toBeTruthy();
    const runs = content(X.legacy);
    expect(runs).toHaveLength(3);
    expect(runs[0]).toEqual(t('Qadir was founded in '));
    expect(runs[1]).toMatchObject({ bold: true });
    expect(runs[1].text).toBe(row.conversion.converted);
    expect(runs[2]).toEqual(t(' by the river clans.'));
    expect(textOf(runs)).not.toContain('1E 160');
  });
});
