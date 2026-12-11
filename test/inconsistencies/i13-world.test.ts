/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- parsed JSON */
/**
 * I1.3 (ADR 0102) against the REAL stack on the mock LegendKeeper (test/consistency/world.ts; never the live bridge,
 * never LegendKeeper):
 *
 * - The owner's MSO case end to end: an agent asks a question citing the page that withdraws the episode (a passage
 *   that does not name the subject, found anywhere in current canon) against four passages on four pages that still
 *   tell it; the owner answers "the withdrawal stands"; each losing passage is its own row awaiting its correction; the
 *   next sweep reads the answer and files corrections (`answering`, basis owner); the owner corrects one by Edit and
 *   apply (pre-filled with the agent's correction), two by Fix, and edits the fourth in the app; the item closes.
 * - Citing anything: a passage off current canon is refused; a side never stands without a passage.
 * - "Not now" and "Not a conflict": Not now is raised again once the passage changes; Not a conflict never is.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { passageId } from '../../src/inconsistencies/service.js';
import { IDENTITY_KEYS } from '../packs/world.js';
import { SidebarModel } from '../resources/world.js';
import { C, f4bWorld, K, ownerClient, P, PROJECT, type F4bWorld } from '../consistency/world.js';

vi.setConfig({ testTimeout: 180_000 });

const X = {
  rulings: 'rulings1',
  court: 'courtmso',
  nahla: 'nahlamso',
  annals: 'annalmso',
  letters: 'lettmso1',
  plain: 'plainms1',
} as const;
const HARUN = `page:${K.harun}`;
const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });
const canon = {
  Status: 'Authoritative',
  'Continuity Type': 'CANON',
  Continuity: 'Main',
  Inheritance: 'None',
};
const RULING = 'The Grey Council ruled the Sand Court episode withdrawn from the record.';
const LOSING = {
  court: 'Harun al-Saffar weathered the Sand Court crisis at the palace.',
  nahla: 'Harun al-Saffar owed his survival of the Sand Court crisis to his sister.',
  annals: 'The annals tell how Harun al-Saffar ended the Sand Court crisis.',
  letters: 'In his letters Harun al-Saffar recalls the Sand Court crisis.',
};

let w: F4bWorld;
let owner: ReturnType<typeof ownerClient>;
const svc = () => w.stack.runtime.inconsistencies;
const who = { principalId: 'prn_sweeper', label: 'nightly-sweeper' };

beforeAll(async () => {
  w = await f4bWorld({
    toolModes: 'seed',
    seed: (world) => {
      const r = world.repo;
      const source = (id: string, name: string) =>
        r.seed({ id, name, parentId: C.humans, referenceType: 'General Source', tags: ['CANON'] });
      source(X.rulings, '[BSRC] Grey Council Rulings');
      source(X.court, '[BSRC] The Sand Court');
      source(X.nahla, '[BSRC] Nahla of the Wells');
      source(X.annals, '[BSRC] Annals of the Sands');
      source(X.letters, '[BSRC] Letters of the Caliph');
      source(X.plain, '[BSRC] Qadir Gate');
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
  props(X.rulings, 'Grey Council Rulings');
  props(X.court, 'The Sand Court');
  props(X.nahla, 'Nahla of the Wells');
  props(X.annals, 'Annals of the Sands');
  props(X.letters, 'Letters of the Caliph');
  props(X.plain, 'Qadir Gate');
  w.setBody(X.rulings, [para('gr1', RULING), para('gr2', 'The council meets at the new moon.')]);
  w.setBody(X.court, [para('sc1', LOSING.court)]);
  w.setBody(X.nahla, [para('nw1', LOSING.nahla)]);
  w.setBody(X.annals, [para('as1', LOSING.annals)]);
  w.setBody(X.letters, [para('lc1', LOSING.letters)]);
  w.setBody(X.plain, [
    para('qg1', 'Harun al-Saffar rode through the Qadir Gate at dawn.'),
    para('qg2', 'Harun al-Saffar kept a hawk named Sabr.'),
  ]);
  w.setBody(P.legacyPage, [para('lg1', 'The Grey Council never met in the old draft.')]);
  w.rebuildTree();
  await w.snapshot();
  owner = ownerClient(w);
}, 240_000);
afterAll(async () => {
  await w?.close();
});

const passageOf = async (excerpt: string): Promise<any> => {
  const ctx: any = await svc().context(PROJECT, HARUN, { limit: 500, offset: 0 });
  const p = ctx.passages.find((x: any) => x.excerpt === excerpt);
  expect(p, `${excerpt} in ${ctx.passages.map((x: any) => x.excerpt).join(' | ')}`).toBeTruthy();
  return p;
};
const rulingId = () => passageId(PROJECT, X.rulings, w.mainOf(X.rulings), 'gr1', null, RULING);
const waitJob = async (jobId: string) => {
  await w.stack.runtime.engine.wait(PROJECT, jobId, 60_000);
  const j = w.stack.runtime.engine.queries.getJob(PROJECT, jobId)!;
  expect(j.status, JSON.stringify(j.lastError)).toBe('succeeded');
  expect(j.origin).toMatchObject({ ownerConfirmed: true });
};
const item = async (key: string) =>
  (await owner.get(`/inconsistencies/item?project=${PROJECT}&key=${key}`)).json.item;
const audited = (action: string) =>
  (w.stack.db.prepare('SELECT count(*) AS n FROM audit_log WHERE action = ?').get(action) as { n: number }).n;

describe('I1.3: a question the owner can answer and action (the MSO case)', () => {
  let key = '';
  let losing: Record<keyof typeof LOSING, any>;

  it('an agent asks, citing the page that withdraws the episode wherever it is (it does not name the subject)', async () => {
    losing = {
      court: await passageOf(LOSING.court),
      nahla: await passageOf(LOSING.nahla),
      annals: await passageOf(LOSING.annals),
      letters: await passageOf(LOSING.letters),
    };
    // The ruling is not one of Harun's passages: it is found by its id anywhere in current canon.
    const ctx: any = await svc().context(PROJECT, HARUN, { limit: 500, offset: 0 });
    expect(ctx.passages.some((p: any) => p.excerpt === RULING)).toBe(false);
    // Off current canon (the Legacy Canon Archive): refused, nothing recorded.
    const legacy = passageId(
      PROJECT,
      P.legacyPage,
      w.mainOf(P.legacyPage),
      'lg1',
      null,
      'The Grey Council never met in the old draft.',
    );
    const refused = await w.call('inconsistency_report', {
      project: PROJECT,
      subject: HARUN,
      aspect: 'Sand Court crisis',
      conflict: 'withdrawn or not',
      reasoning: 'The archive says otherwise.',
      kind: 'question',
      question: 'Does the Sand Court crisis stand?',
      passages: [
        { passageId: legacy, role: 'side', side: 'archive' },
        { passageId: losing.court.passageId, role: 'side', side: 'tells it' },
      ],
      run: 'mso-1',
    });
    expect(refused.body.error.code, refused.text).toMatch(/PASSAGE_NOT_(CANON|FOUND)/u);
    const asked = await w.call('inconsistency_report', {
      project: PROJECT,
      subject: HARUN,
      aspect: 'Sand Court crisis',
      conflict: 'The Grey Council withdrew the episode; four pages still tell it.',
      reasoning: 'The ruling withdraws it, but four Authoritative pages tell it as history.',
      kind: 'question',
      question: 'Does the withdrawal of the Sand Court episode stand?',
      passages: [
        { passageId: rulingId(), role: 'side', side: 'withdrawn' },
        { passageId: losing.court.passageId, role: 'side', side: 'it happened' },
        {
          passageId: losing.nahla.passageId,
          role: 'side',
          side: 'it happened',
          correction: 'Harun al-Saffar owed much to his sister.',
        },
        { passageId: losing.annals.passageId, role: 'side', side: 'it happened' },
        { passageId: losing.letters.passageId, role: 'side', side: 'it happened' },
      ],
      run: 'mso-1',
    });
    expect(asked.isError, asked.text).toBe(false);
    key = `ir:${asked.body.recorded.id}`;
    const i = await item(key);
    expect(i.state).toBe('open');
    expect(i.fix).toBeNull();
    // Never a side without a passage: the ruling stands on its page, with its words.
    const ruling = i.passages.find((p: any) => p.passageId === rulingId());
    expect(ruling).toMatchObject({
      role: 'side',
      side: 'withdrawn',
      excerpt: RULING,
      page: { id: X.rulings },
    });
    expect(i.passages.filter((p: any) => p.side === 'it happened')).toHaveLength(4);
  });

  it('the owner answers “the withdrawal stands”: four losing passages, each awaiting its own correction', async () => {
    const r = await owner.post(`/inconsistencies/answer?project=${PROJECT}`, {
      key,
      kind: 'side',
      decided: [rulingId()],
      note: 'The withdrawal stands; correct all four.',
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const i = r.json.item;
    expect(i.state).toBe('answered');
    expect(i.fix).toBe('fix');
    expect(i.answer).toMatchObject({ kind: 'side', note: 'The withdrawal stands; correct all four.' });
    expect(i.corrections).toHaveLength(4);
    expect(i.corrections.map((c: any) => c.page.id).sort()).toEqual(
      [X.annals, X.court, X.letters, X.nahla].sort(),
    );
    expect(i.corrections.every((c: any) => c.state === 'pending')).toBe(true);
    // The agent's correction for the side that lost comes pre-filled.
    expect(i.corrections.find((c: any) => c.page.id === X.nahla).correction).toBe(
      'Harun al-Saffar owed much to his sister.',
    );
    // It is listed with what needs the owner, and its subject is at the front of the sweep queue.
    const open = (await owner.get(`/inconsistencies?project=${PROJECT}&state=open&limit=500`)).json;
    expect(open.items.map((x: any) => x.key)).toContain(key);
    expect(open.counts.answered).toBe(1);
    expect(svc().store.priorities(PROJECT).has(HARUN)).toBe(true);
    // An owner decision the sweep reads, with the owner's words.
    const d = await w.callRead('inconsistency_decisions', { project: PROJECT, subject: HARUN });
    const mine = d.body.decisions.find((x: any) => x.item === key);
    expect(mine).toMatchObject({ decision: 'answered', answer: { kind: 'side' } });
    expect(mine.note).toContain('The withdrawal stands; correct all four.');
    expect(mine.awaitingCorrection).toHaveLength(4);
    expect(audited('inconsistency.answer')).toBeGreaterThan(0);
  });

  it('the next sweep reads the answer and files the corrections (answering, basis owner); duplicates are refused', async () => {
    const ctx: any = await svc().context(PROJECT, HARUN, { limit: 500, offset: 0 });
    expect(ctx.rules).toMatch(/owner’s answers .* beat every other rule/u);
    const a = ctx.ownerAnswers.find((x: any) => x.item === key);
    expect(a.awaitingCorrection.map((x: any) => x.passageId).sort()).toEqual(
      Object.values(losing)
        .map((p) => p.passageId)
        .sort(),
    );
    // A plain report on the same passages is refused, pointing at answering.
    const plain = await w.call('inconsistency_report', {
      project: PROJECT,
      subject: HARUN,
      aspect: 'Sand Court crisis',
      conflict: 'again',
      reasoning: 'again',
      authorityPageId: X.rulings,
      passages: [
        { passageId: rulingId(), role: 'decided', pageId: X.rulings },
        { passageId: losing.court.passageId, role: 'losing', correction: 'Harun al-Saffar held court.' },
      ],
      run: 'mso-2',
    });
    expect(plain.body.error.code).toBe('DUPLICATE_REPORT');
    expect(plain.body.error.message).toMatch(/answering/u);
    const filed = await w.call('inconsistency_report', {
      project: PROJECT,
      subject: HARUN,
      aspect: 'Sand Court crisis',
      conflict: 'The episode is withdrawn; these passages still tell it.',
      reasoning: 'The owner answered: the withdrawal stands.',
      authorityPageId: X.rulings,
      answering: key,
      passages: [
        { passageId: rulingId(), role: 'decided', pageId: X.rulings },
        {
          passageId: losing.court.passageId,
          role: 'losing',
          correction: 'Harun al-Saffar held court at the palace.',
        },
        {
          passageId: losing.annals.passageId,
          role: 'losing',
          correction: 'The annals tell how Harun al-Saffar ruled the Sands.',
        },
      ],
      run: 'mso-2',
    });
    expect(filed.isError, filed.text).toBe(false);
    expect(filed.body.recorded).toMatchObject({ basis: 'owner', answering: key });
    // Shown in the question's own item: each row carries its correction and who filed it.
    const i = await item(key);
    const row = (page: string) => i.corrections.find((c: any) => c.page.id === page);
    expect(row(X.court)).toMatchObject({
      correction: 'Harun al-Saffar held court at the palace.',
      correctionBy: 'tools-test (PAT)', // the agent's connection
    });
    expect(row(X.annals).correction).toBe('The annals tell how Harun al-Saffar ruled the Sands.');
    expect(i.followUps).toEqual([`ir:${filed.body.recorded.id}`]);
    const list = (await owner.get(`/inconsistencies?project=${PROJECT}&state=all&limit=500`)).json.items;
    expect(list.map((x: any) => x.key)).not.toContain(`ir:${filed.body.recorded.id}`);
    // A passage the answer does not await is refused.
    const off = await w.call('inconsistency_report', {
      project: PROJECT,
      subject: HARUN,
      aspect: 'hawk',
      conflict: 'x',
      reasoning: 'x',
      authorityPageId: X.rulings,
      answering: key,
      passages: [
        { passageId: rulingId(), role: 'decided', pageId: X.rulings },
        {
          passageId: (await passageOf('Harun al-Saffar kept a hawk named Sabr.')).passageId,
          role: 'losing',
          correction: 'Harun al-Saffar kept no hawk.',
        },
      ],
      run: 'mso-2',
    });
    expect(off.body.error.code).toBe('NOT_AWAITING');
  });

  it('each losing passage is corrected on its own: Edit and apply (pre-filled), Fix, and an edit in the app', async () => {
    // 1. Nahla: Edit and apply, the draft pre-filled with the agent's correction.
    const draft = await owner.post(`/inconsistencies/draft?project=${PROJECT}`, {
      key,
      passageId: losing.nahla.passageId,
    });
    expect(draft.status, JSON.stringify(draft.json)).toBe(200);
    const b = draft.json.draft.blocks[0];
    expect(b.suggested).toContain('Harun al-Saffar owed much to his sister.');
    const applied = await owner.post(`/inconsistencies/edit-apply?project=${PROJECT}`, {
      key,
      passageId: losing.nahla.passageId,
      documentId: draft.json.draft.documentId,
      blocks: [{ blockId: b.blockId, base: b.markdown, markdown: b.suggested }],
      confirm: true,
    });
    expect(applied.status, JSON.stringify(applied.json)).toBe(200);
    expect(applied.json.state).toBe('answered'); // three still await theirs
    await waitJob(applied.json.jobId);
    // 2 and 3. The court and the annals: Fix, with the corrections the sweep filed.
    for (const [p, text] of [
      [losing.court, 'Harun al-Saffar held court at the palace.'],
      [losing.annals, 'The annals tell how Harun al-Saffar ruled the Sands.'],
    ] as const) {
      const before = w.stack.mock.calls.length;
      const f = await owner.post(`/inconsistencies/fix?project=${PROJECT}`, {
        key,
        passageId: p.passageId,
        text,
        confirm: true,
      });
      expect(f.status, JSON.stringify(f.json)).toBe(200);
      await waitJob(f.json.jobId);
      const writes = w.stack.mock.calls.slice(before).filter((c) => c.method !== 'GET');
      expect(writes.length).toBeGreaterThan(0);
      for (const c of writes) expect(c.ifMatch, JSON.stringify(c)).toBeTruthy();
    }
    let i = await item(key);
    expect(i.state).toBe('answered');
    const states = Object.fromEntries(i.corrections.map((c: any) => [c.page.id, c.state]));
    expect(states).toEqual({
      [X.nahla]: 'corrected',
      [X.court]: 'corrected',
      [X.annals]: 'corrected',
      [X.letters]: 'pending',
    });
    // Each page got its own text; nothing else changed.
    const body = (id: string) => JSON.stringify(w.repo.blocks.get(w.mainOf(id))!.blocks);
    expect(body(X.nahla)).toContain('Harun al-Saffar owed much to his sister.');
    expect(body(X.court)).toContain('Harun al-Saffar held court at the palace.');
    expect(body(X.letters)).toContain(LOSING.letters);
    // 4. The letters: the owner rewrites the page in the app; the next index sees the passage changed.
    const d = w.repo.blocks.get(w.mainOf(X.letters)) as { version: number };
    w.repo.blocks.set(w.mainOf(X.letters), {
      version: d.version + 1,
      blocks: [para('lc1', 'In his letters Harun al-Saffar recalls the council’s quiet years.')],
    });
    await w.snapshot();
    i = await item(key);
    expect(i.corrections.find((c: any) => c.page.id === X.letters).state).toBe('changed');
    // Every losing passage corrected or changed: the item closes, with the report filed for it.
    expect(i.state).toBe('fixed');
    expect(i.decision.decision).toBe('fixed');
    expect(audited('inconsistency.fixed')).toBeGreaterThan(0);
    const filed = svc().store.linkedReports(PROJECT, key);
    expect(filed.every((r) => r.state === 'fixed')).toBe(true);
  });
});

describe('I1.3: Not now and Not a conflict', () => {
  it('Not now closes it until its passage changes; Not a conflict never raises it again', async () => {
    const gate = await passageOf('Harun al-Saffar rode through the Qadir Gate at dawn.');
    const hawk = await passageOf('Harun al-Saffar kept a hawk named Sabr.');
    const report = (aspect: string, p: any, correction: string, run: string) =>
      svc().report(PROJECT, who, {
        subject: HARUN,
        aspect,
        conflict: `${aspect} conflicts`,
        reasoning: 'The ruling page decides it.',
        authorityPageId: X.rulings,
        passages: [
          { passageId: rulingId(), role: 'decided', pageId: X.rulings },
          { passageId: p.passageId, role: 'losing', correction },
        ],
        run,
      });
    const a = await report('arrival', gate, 'Harun al-Saffar rode through the Qadir Gate at dusk.', 'nn-1');
    const b = await report('hawk', hawk, 'Harun al-Saffar kept no hawk.', 'nn-1');
    const notNow = await owner.post(`/inconsistencies/decide?project=${PROJECT}`, {
      key: `ir:${a.id}`,
      decision: 'not_now',
    });
    expect(notNow.status, JSON.stringify(notNow.json)).toBe(200);
    const nac = await owner.post(`/inconsistencies/decide?project=${PROJECT}`, {
      key: `ir:${b.id}`,
      decision: 'intentional',
      note: 'Both stand.',
    });
    expect(nac.status).toBe(200);
    expect((await item(`ir:${a.id}`)).state).toBe('not_now');
    expect((await item(`ir:${b.id}`)).state).toBe('intentional');
    const listed = (await owner.get(`/inconsistencies?project=${PROJECT}&state=not_now`)).json;
    expect(listed.items.map((x: any) => x.key)).toEqual([`ir:${a.id}`]);
    // Unchanged: neither is raised again.
    await expect(
      report('arrival', gate, 'Harun al-Saffar rode through the Qadir Gate at dusk.', 'nn-2'),
    ).rejects.toMatchObject({ code: 'DUPLICATE_REPORT' });
    await expect(report('hawk', hawk, 'Harun al-Saffar kept no hawk.', 'nn-2')).rejects.toMatchObject({
      code: 'DUPLICATE_REPORT',
    });
    // The arrival passage changes on its page: Not now lets it be raised again.
    const d = w.repo.blocks.get(w.mainOf(X.plain)) as { version: number; blocks: unknown[] };
    w.repo.blocks.set(w.mainOf(X.plain), {
      version: d.version + 1,
      blocks: [
        para('qg1', 'Harun al-Saffar rode through the Qadir Gate at first light.'),
        para('qg2', 'Harun al-Saffar kept a hawk named Sabr.'),
      ],
    });
    await w.snapshot();
    const changed = await passageOf('Harun al-Saffar rode through the Qadir Gate at first light.');
    const again = await report(
      'arrival',
      changed,
      'Harun al-Saffar rode through the Qadir Gate at dusk.',
      'nn-3',
    );
    expect(again.state).toBe('open');
    // The hawk is unchanged and Not a conflict: never again.
    await expect(
      report('hawk', await passageOf('Harun al-Saffar kept a hawk named Sabr.'), 'No hawk.', 'nn-3'),
    ).rejects.toMatchObject({ code: 'DUPLICATE_REPORT' });
    // Agents read both, with what each means.
    const ds = await w.callRead('inconsistency_decisions', { project: PROJECT, subject: HARUN });
    const text = JSON.stringify(ds.body);
    expect(text).toContain('Closed for now: report it again only once its passages change.');
    expect(text).toContain('Not a conflict: both stand.');
    expect(audited('inconsistency.not_now')).toBe(1);
  });
});
