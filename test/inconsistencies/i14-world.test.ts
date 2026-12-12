/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- parsed JSON */
/**
 * I1.4 (ADR 0103) against the REAL stack on the mock LegendKeeper (test/consistency/world.ts; never the live bridge,
 * never LegendKeeper), on the live cases of the owner's review (11 Dec):
 *
 * - part 5: an owner page (the polity Velara) is a subject: prioritised, in the queue, read, reported.
 * - part 2: a report with three losing passages stays open after one is fixed, showing "1 of 3".
 * - part 1: a Fix substitutes only the drop-in term; with none, the item offers no Fix; a term that is the name of a
 *   current page is refused (TERM_IS_A_NAME) unless the owner keeps it; the explanation is never pasted.
 * - part 9: the tool's and the dashboard's limits agree; Disable and Remove work whatever the record holds.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IDENTITY_KEYS } from '../packs/world.js';
import { SidebarModel } from '../resources/world.js';
import { C, f4bWorld, K, ownerClient, PROJECT, P, type F4bWorld } from '../consistency/world.js';

vi.setConfig({ testTimeout: 180_000 });

const X = {
  annals: 'velann01',
  chronicle: 'velchr01',
  gazetteer: 'velgaz01',
  court: 'velcrt01',
  azar: 'azarshr1',
  dar: 'darkhld1',
} as const;
const VELARA = `owner:${K.nation}`;
const HARUN = `page:${K.harun}`;
const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });
const heading = (id: string, text: string) => ({ id, kind: 'heading', level: 2, content: [{ text }] });
const canon = {
  Status: 'Authoritative',
  'Continuity Type': 'CANON',
  Continuity: 'Main',
  Inheritance: 'None',
};
const DECIDED = 'Velara was founded in 4A 40 by the Katzen house.';
const LOSING = {
  annals: 'Velara was founded in 4A 12 by river traders.',
  chronicle: 'The chronicle says Velara was founded in 4A 12 on the delta.',
  gazetteer: 'Velara was founded in 4A 12, the gazetteer records.',
};
// The live case: Dar al-Khuld cites Azar-Shahr by the title it had before.
const OLD_TITLE = 'Azar-Shahr - Founding Polity & Succession Reform';
const DAR_STALE = `Dar al-Khuld was founded under the charter in ${OLD_TITLE}.`;
const ASHEN = 'Harun al-Saffar was called the Ashen Prince in Velara.';
const HAWK = 'Harun al-Saffar was known as the Sand Hawk of Velara.';

let w: F4bWorld;
let owner: ReturnType<typeof ownerClient>;
const svc = () => w.stack.runtime.inconsistencies;

beforeAll(async () => {
  w = await f4bWorld({
    toolModes: 'seed',
    seed: (world) => {
      const r = world.repo;
      const source = (id: string, name: string) =>
        r.seed({ id, name, parentId: C.humans, referenceType: 'General Source', tags: ['CANON'] });
      source(X.annals, '[BSRC] Velara Annals');
      source(X.chronicle, '[BSRC] Delta Chronicle');
      source(X.gazetteer, '[BSRC] River Gazetteer');
      source(X.court, '[BSRC] Court Notes of the Sands');
      source(X.azar, '[BSRC] Azar-Shahr - Polity Reference');
      source(X.dar, '[BSRC] Dar al-Khuld');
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
  props(X.annals, 'Velara Annals');
  props(X.chronicle, 'Delta Chronicle');
  props(X.gazetteer, 'River Gazetteer');
  props(X.court, 'Court Notes of the Sands');
  props(X.azar, 'Azar-Shahr');
  props(X.dar, 'Dar al-Khuld');
  w.setBody(K.nation, [
    heading('nv1', 'Purpose'),
    para('nv2', 'Azah 19th, 4A 51 (1,250,358 KCY) - Cornelia von Katzen is born in the palace.'),
    para('nv4', DECIDED),
  ]);
  w.setBody(X.annals, [para('va1', LOSING.annals)]);
  w.setBody(X.chronicle, [para('vc1', LOSING.chronicle)]);
  w.setBody(X.gazetteer, [para('vg1', LOSING.gazetteer)]);
  w.setBody(X.court, [para('ct1', ASHEN), para('ct2', HAWK)]);
  w.setBody(X.azar, [para('az1', 'Azar-Shahr rules the eastern delta.')]);
  w.setBody(X.dar, [
    para('dk1', DAR_STALE),
    para(
      'dk2',
      'Its charter (formerly Azar-Shahr - Founding Polity & Succession Reform) is kept in the vault.',
    ),
  ]);
  w.rebuildTree();
  await w.snapshot();
  owner = ownerClient(w);
}, 240_000);
afterAll(async () => {
  await w?.close();
});

const waitJob = async (jobId: string) => {
  await w.stack.runtime.engine.wait(PROJECT, jobId, 60_000);
  const j = w.stack.runtime.engine.queries.getJob(PROJECT, jobId)!;
  expect(j.status, JSON.stringify(j.lastError)).toBe('succeeded');
};
const item = async (key: string) =>
  (await owner.get(`/inconsistencies/item?project=${PROJECT}&key=${key}`)).json.item;

describe('I1.4 part 5: an owner page is a subject', () => {
  it('Velara (a polity) is prioritised by its name and joins the queue at the front', async () => {
    // Before I1.4 this was SUBJECT_NOT_FOUND: only characters and retired-description subjects were subjects.
    const all = async () => {
      const keys: string[] = [];
      let cursor: string | undefined;
      do {
        const r: any = await svc().queue(PROJECT, { limit: 50, ...(cursor ? { cursor } : {}) });
        keys.push(...r.subjects.map((s: any) => s.key));
        cursor = r.nextCursor ?? undefined;
      } while (cursor);
      return keys;
    };
    expect(await all()).not.toContain(VELARA);
    const r = await w.callRead('inconsistency_prioritise', {
      project: PROJECT,
      subjects: ['Velara'],
      reason: 'The owner asked about its founding.',
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.prioritised ?? r.body.subjects ?? r.body).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: VELARA, subject: 'Velara' })]),
    );
    const q = await w.callRead('inconsistency_sweep_queue', { project: PROJECT, limit: 5 });
    expect(q.body.subjects[0]).toMatchObject({ key: VELARA, subject: 'Velara' });
    expect(q.body.subjects[0].why).toMatch(/put at the front/u);
  });

  it('its context holds its own page and every sentence elsewhere that names it', async () => {
    const ctx: any = await svc().context(PROJECT, VELARA, { limit: 500, offset: 0 });
    expect(ctx.subject).toMatchObject({ key: VELARA, name: 'Velara' });
    const texts = ctx.passages.map((p: any) => p.excerpt);
    expect(texts).toEqual(expect.arrayContaining([DECIDED, ...Object.values(LOSING), ASHEN]));
    expect(ctx.passages.find((p: any) => p.excerpt === DECIDED).page.id).toBe(K.nation);
    // By its page id and by owner:<id> too.
    expect(((await svc().context(PROJECT, K.nation, { limit: 1, offset: 0 })) as any).subject.key).toBe(
      VELARA,
    );
  });

  it('a page that is not current canon is no subject', async () => {
    const r = await w.callRead('inconsistency_prioritise', {
      project: PROJECT,
      subjects: [P.legacyPage],
      reason: 'x',
    });
    expect(r.body.error.code).toBe('SUBJECT_NOT_FOUND');
  });
});

describe('I1.4 part 2: fixed means every losing passage corrected', () => {
  let key = '';
  it('a report on Velara with three losing passages shows 0 of 3', async () => {
    const ctx: any = await svc().context(PROJECT, VELARA, { limit: 500, offset: 0 });
    const id = (t: string) => ctx.passages.find((p: any) => p.excerpt === t).passageId;
    const r = await w.call('inconsistency_report', {
      project: PROJECT,
      subject: VELARA,
      aspect: 'founding',
      conflict: 'Founded in 4A 40 by the Katzen house, or in 4A 12 by river traders.',
      reasoning: 'Velara’s own page says 4A 40; three sources still say 4A 12.',
      authorityPageId: K.nation,
      passages: [
        { passageId: id(DECIDED), role: 'decided', pageId: K.nation },
        {
          passageId: id(LOSING.annals),
          role: 'losing',
          correction: 'Velara was founded in 4A 40 by the Katzen house.',
        },
        {
          passageId: id(LOSING.chronicle),
          role: 'losing',
          correction: 'The chronicle says Velara was founded in 4A 40 on the delta.',
        },
        {
          passageId: id(LOSING.gazetteer),
          role: 'losing',
          correction: 'Velara was founded in 4A 40, the gazetteer records.',
        },
      ],
      run: 'i14-1',
    });
    expect(r.isError, r.text).toBe(false);
    key = `ir:${r.body.recorded.id}`;
    const i = await item(key);
    expect(i.state).toBe('open');
    expect(i.progress).toEqual({ done: 0, total: 3 });
    // A reported owner page stays a subject of the queue while its report is open.
    expect(svc().store.ownerSubjectPages(PROJECT)).toContain(K.nation);
  });

  it('after one passage is fixed it stays open, showing 1 of 3 (ir_46d971d5 closed here before)', async () => {
    const ctx: any = await svc().context(PROJECT, VELARA, { limit: 500, offset: 0 });
    const p = ctx.passages.find((x: any) => x.excerpt === LOSING.annals);
    const f = await owner.post(`/inconsistencies/fix?project=${PROJECT}`, {
      key,
      passageId: p.passageId,
      text: 'Velara was founded in 4A 40 by the Katzen house.',
      confirm: true,
    });
    expect(f.status, JSON.stringify(f.json)).toBe(200);
    await waitJob(f.json.jobId);
    await w.snapshot();
    const i = await item(key);
    expect(i.state).toBe('open');
    expect(i.progress).toEqual({ done: 1, total: 3 });
    expect(i.decision?.decision).not.toBe('fixed');
  });
});

describe('I1.4 parts 1 and 9: retired descriptions', () => {
  it('a term that names a current page is refused (TERM_IS_A_NAME); the owner can keep it knowingly', async () => {
    const r = await w.call('inconsistency_declare_retired', {
      project: PROJECT,
      subject: HARUN,
      terms: ['Yasmin al-Naim'],
      replacementTerm: 'Qishen',
      basis: { pages: [K.harun], change: 'test' },
    });
    expect(r.body.error.code).toBe('TERM_IS_A_NAME');
    expect(r.body.error.message).toMatch(/Yasmin al-Naim/u);
    const body = {
      project: PROJECT,
      subject: 'Harun al-Saffar',
      identityPageId: K.harun,
      authorityPageIds: [K.harun],
      terms: ['Yasmin al-Naim'],
      replacementTerm: '',
      explanation: 'Kept knowingly.',
    };
    const refused = await owner.post('/inconsistencies/declarations', body);
    expect(refused.status).toBe(409);
    expect(refused.json.error.code).toBe('TERM_IS_A_NAME');
    const kept = await owner.post('/inconsistencies/declarations', { ...body, allowNameTerms: true });
    expect(kept.status, JSON.stringify(kept.json)).toBe(200);
    await owner.post(`/inconsistencies/declarations/${kept.json.declaration.id}/delete`, {
      project: PROJECT,
    });
  });

  it('a replacement term that is no drop-in is refused, pointing at the explanation', async () => {
    const r = await w.call('inconsistency_declare_retired', {
      project: PROJECT,
      subject: HARUN,
      terms: ['Ashen Prince'],
      replacementTerm: 'Mehrana’s Second-life birth as … younger sister of Leyla–527 life',
      basis: { pages: [K.harun], change: 'test' },
    });
    expect(r.body.error.code).toBe('NOT_A_DROP_IN');
    expect(r.body.error.message).toMatch(/explanation/u);
  });

  it('a Fix substitutes only the drop-in term; with none the item offers no Fix and nothing is pasted', async () => {
    const explanation =
      'He was never called ashen: the early drafts confused him with his uncle, the Ashen Prince of the river court.';
    const a = await w.call('inconsistency_declare_retired', {
      project: PROJECT,
      subject: HARUN,
      terms: ['Ashen Prince'],
      replacementTerm: 'Grey Prince',
      explanation,
      basis: { pages: [K.harun], change: 'The epithet was retired.' },
    });
    expect(a.isError, a.text).toBe(false);
    expect(a.body.declared).toMatchObject({ replacementTerm: 'Grey Prince', explanation });
    // The legacy field: a long text is an explanation, never a drop-in.
    const b = await w.call('inconsistency_declare_retired', {
      project: PROJECT,
      subject: HARUN,
      terms: ['Sand Hawk'],
      replacement: 'He is now the Blue Heron, after the reform of the guard described on his page in full.',
      basis: { pages: [K.harun], change: 'The epithet was retired.' },
    });
    expect(b.isError, b.text).toBe(false);
    expect(b.body.declared).toMatchObject({ replacementTerm: '' });
    // The nightly audit finds the retired terms (it runs with the snapshot).
    await w.snapshot();
    const list = (await owner.get(`/inconsistencies?project=${PROJECT}&state=open&limit=500`)).json.items;
    const retired = list.filter((x: any) => x.kind === 'retired');
    const ashen = retired.find((x: any) => x.passages.some((p: any) => p.excerpt === ASHEN));
    const hawk = retired.find((x: any) => x.passages.some((p: any) => p.excerpt === HAWK));
    expect(ashen, JSON.stringify(retired.map((x: any) => x.summary))).toBeTruthy();
    const ap = ashen.passages.find((p: any) => p.excerpt === ASHEN);
    expect(ap.correction).toBe('Harun al-Saffar was called the Grey Prince in Velara.');
    expect(ap.correction).not.toContain('uncle');
    expect(hawk, JSON.stringify(retired.map((x: any) => x.summary))).toBeTruthy();
    const hp = hawk.passages.find((p: any) => p.excerpt === HAWK);
    expect(hp.noDropIn).toBe(true);
    expect(hp.correction ?? null).toBeNull();
  });

  it('Disable and Remove work whatever the record holds (an over-long record from before the limits agreed)', async () => {
    const d = svc()
      .store.declarations(PROJECT)
      .find((x) => x.terms.includes('Sand Hawk'))!;
    // A record the old tool stored past the dashboard's limits.
    w.stack.db
      .prepare('UPDATE retired_descriptions SET terms = ?, explanation = ? WHERE id = ?')
      .run(JSON.stringify(['Sand Hawk', 'x'.repeat(400)]), 'y'.repeat(2000), d.id);
    const off = await owner.post(`/inconsistencies/declarations/${d.id}/active`, {
      project: PROJECT,
      active: false,
    });
    expect(off.status, JSON.stringify(off.json)).toBe(200);
    expect(off.json.declaration.active).toBe(false);
    const on = await owner.post(`/inconsistencies/declarations/${d.id}/active`, {
      project: PROJECT,
      active: true,
    });
    expect(on.json.declaration.active).toBe(true);
    const del = await owner.post(`/inconsistencies/declarations/${d.id}/delete`, { project: PROJECT });
    expect(del.status).toBe(200);
    expect(
      svc()
        .store.declarations(PROJECT)
        .some((x) => x.id === d.id),
    ).toBe(false);
  });
});

describe('I1.4 part 6: a page cited by a title it no longer has', () => {
  const findings = () =>
    w.stack.runtime.audits
      .list(PROJECT, { code: ['stale_page_name'], acknowledged: 'include', limit: 500 })
      .findings.filter((f) => f.state === 'open');

  it('the rename history (as the tree records it) makes the old title a stale citation, the current one its Fix', async () => {
    // The tree's sweep records a rename as a name update (old and new raw names).
    w.stack.db
      .prepare(
        `INSERT INTO tree_log (project_id, at, source, node_id, node_name, change, field, old_value, new_value)
         VALUES (?, ?, 'sweep', ?, ?, 'updated', 'name', ?, ?)`,
      )
      .run(
        PROJECT,
        Date.now(),
        X.azar,
        'Azar-Shahr - Polity Reference',
        JSON.stringify(`[BSRC] ${OLD_TITLE}`),
        JSON.stringify('[BSRC] Azar-Shahr - Polity Reference'),
      );
    expect(svc().formerTitles(PROJECT)).toContainEqual({
      pageId: X.azar,
      old: OLD_TITLE,
      current: 'Azar-Shahr - Polity Reference',
    });
    await w.snapshot();
    const f = findings();
    // One finding: the citation; never the sentence that says it is the former title.
    expect(f, JSON.stringify(f.map((x) => x.message))).toHaveLength(1);
    expect(f[0]).toMatchObject({
      pageId: X.dar,
      blockId: 'dk1',
      category: 'references',
      severity: 'warning',
    });
    expect(f[0]!.message).toContain('Azar-Shahr - Polity Reference');
    expect(f[0]!.fix).toMatchObject({
      kind: 'page_name',
      args: { from: OLD_TITLE, to: 'Azar-Shahr - Polity Reference', blockId: 'dk1' },
    });
  });

  it('Apply fix replaces the old title with the current one (one job, If-Match), and the finding goes', async () => {
    const [f] = findings();
    const before = w.stack.mock.calls.length;
    const r = await owner.post(`/audits/findings/${f!.id}/propose-fix`, { project: PROJECT, confirm: true });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    if (r.json.jobId) await waitJob(r.json.jobId);
    const writes = w.stack.mock.calls.slice(before).filter((c) => c.method !== 'GET');
    expect(writes.length).toBeGreaterThan(0);
    for (const c of writes) expect(c.ifMatch, JSON.stringify(c)).toBeTruthy();
    const body = JSON.stringify(w.repo.blocks.get(w.mainOf(X.dar))!.blocks);
    expect(body).toContain('Dar al-Khuld was founded under the charter in Azar-Shahr - Polity Reference.');
    // The sentence that names the former title as such is left as it was.
    expect(body).toContain(`(formerly ${OLD_TITLE})`);
    await w.snapshot();
    expect(findings()).toHaveLength(0);
  });

  it('a title another page has now is no stale citation', () => {
    w.stack.db
      .prepare(
        `INSERT INTO tree_log (project_id, at, source, node_id, node_name, change, field, old_value, new_value)
         VALUES (?, ?, 'sweep', ?, ?, 'updated', 'name', ?, ?)`,
      )
      .run(PROJECT, Date.now(), X.court, 'x', JSON.stringify('[BSRC] Delta Chronicle'), JSON.stringify('x'));
    expect(
      svc()
        .formerTitles(PROJECT)
        .map((t) => t.old),
    ).not.toContain('Delta Chronicle');
  });
});
