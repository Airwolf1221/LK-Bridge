import * as provider from '../../src/progression/adapter/provider.js';
import { loadGraph } from '../../src/progression/skills/definitions.js';
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- MCP wire responses */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eventBlock, ledgerEventOf, ledgerEventSchema } from '../../src/progression/native/ledger.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { factsWorld, SidebarModel, type FactsWorld } from '../facts/world.js';
import { PROJECT } from '../tools/helpers.js';
import { DEFAULT_PROGRESSION_SETTINGS, DEFAULT_SNAPSHOT_SETTINGS } from '../../src/config/tools.js';
import {
  collectionNames,
  infoboxRows,
  linkKinds,
  marker,
  pools,
} from '../../src/progression/adapter/projection.js';
import { digest } from '../../src/progression/core/values.js';
import { skillsV2 } from '../../src/progression/core/skill-rules.js';
import type { SkillEvent } from '../../src/progression/core/skill-events.js';
import type { SeenCall } from './mock-lk.js';

const page = 'skills001',
  working = 'working1';
// System Build (n6do37lp) does not have a sidebar Regime row. The Skills infobox still does.
const sidebarKeys = [
  'STR',
  'AGI',
  'END',
  'INT',
  'MND',
  'Level',
  'Progress',
  'Cap',
  'Ordinary',
  'Racial',
  'Ascendant',
  'Divine',
];
const items = pools.map((name, i) => ({
  id: 'pool000' + i,
  name,
  current: 1,
  max: 1,
  icon: 'star',
  color: '#334455',
}));
const preserved = [
  { id: 'prose001', kind: 'paragraph', content: [{ text: 'Author prose', bold: true }] },
  { id: 'keep0001', kind: 'paragraph', content: [{ text: '<!-- keep -->' }] },
  { id: 'unknown1', kind: 'unsupported', originalKind: 'widget' },
  { id: 'keep0002', kind: 'paragraph', content: [{ text: '<!-- /keep -->' }] },
];
const initialBox = () => ({
  id: 'skillbox',
  kind: 'infobox',
  rows: [
    {
      id: 'boxgroup',
      kind: 'keyValue',
      title: 'Skills',
      rows: infoboxRows.map((key, i) => ({
        id: 'boxrow0' + i,
        key,
        rank: String(i),
        content: [{ text: 'pending' }],
      })),
    },
    { id: 'boxother', kind: 'unsupported', originalKind: 'widget' },
  ],
});
let w: FactsWorld, client: Client, main: string, ledger: string, hidden: string;
let projectName: string, dir: string;
const deferredReplies: (() => void)[] = [];
const limits = {
  'key-min': 100000,
  'key-hour': 1000000,
  'key-day': 10000000,
  'project-hour': 1000000,
  'write-min': 100000,
  'write-hour': 1000000,
};
const call = (name: string, args: Record<string, unknown> = {}) =>
  w.stack.call(client, name, { page, project: PROJECT, ...args });
const source = (seq: number, scenario = 'S1') => ({ kind: 'fixture', scenario, seq: String(seq) });
const plan = async (seq: number, scenario = 'S1') => {
  const result = await call('progression_plan', { source: source(seq, scenario) });
  expect(result.body.planToken, result.text).toEqual(expect.any(String));
  return result.body.planToken as string;
};
const commit = async (seq: number, scenario = 'S1') =>
  call('progression_commit', { source: source(seq, scenario), planToken: await plan(seq, scenario) });
const restart = async () => {
  const old = w.stack.runtime,
    file = w.stack.dbPath;
  await w.stack.restart();
  expect(w.stack.runtime).not.toBe(old);
  expect(w.stack.dbPath).toBe(file);
  client = await w.stack.connect();
};
const properties = () => w.sidebars.pages.get(page)!.props;
const statsRows = () => properties().find((p) => p.title === 'System Statistics')!.rows!;
const fact = (key: string) => statsRows().find((r) => r.key === key)!;
const boxFact = (key: string) =>
  (w.repo.blocks.get(main)!.blocks[0] as ReturnType<typeof initialBox>).rows[0]!.rows!.find(
    (r) => r.key === key,
  )!;
const events = () => w.repo.blocks.get(ledger)!.blocks;
const noWrites = () => w.stack.mock.calls.filter((r) => r.method !== 'GET').length;
const statsPatch = (c: SeenCall) => c.method === 'PATCH' && /\/properties\/sysstats\/?$/.test(c.path);
const poolPatch = (c: SeenCall) => c.method === 'PATCH' && /\/properties\/sysmeter\/?$/.test(c.path);
const boxPatch = (c: SeenCall) => c.method === 'PATCH' && /\/boxgroup\/rows\//.test(c.path);
const ledgerPost = (c: SeenCall) =>
  c.method === 'POST' && c.path.replace(/\/$/, '').endsWith(`/${ledger}/blocks`);

function deferReply(match: (call: SeenCall) => boolean, error?: { status: number; code: string }) {
  let release!: () => void;
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  deferredReplies.push(release);
  w.stack.mock.inject(match, error ? { kind: 'status', ...error, until } : { kind: 'defer-response', until });
  return release;
}

/** Let each selected native tool's first poll return before its job settles. The adapter uses the real wait after that. */
function queueNativeSteps(
  ...steps: { tool: string; status?: 'waiting_budget'; onAdapterWait?: () => void }[]
) {
  const engine = w.stack.runtime.engine;
  const wait = engine.wait.bind(engine);
  const submitted = new Map<string, (typeof steps)[number]>();
  vi.spyOn(engine, 'wait').mockImplementation(async (project, jobId, ms) => {
    const queued = submitted.get(jobId);
    if (queued) {
      queued.onAdapterWait?.();
      return wait(project, jobId, ms);
    }
    const job = engine.queries.getJob(project, jobId);
    const next = steps[0];
    if (!next || job?.origin.tool !== next.tool || job.origin.skillsFence?.page !== page)
      return wait(project, jobId, ms);
    const running = await wait(project, jobId, 0);
    expect(['queued', 'running', 'waiting_lock', 'waiting_budget']).toContain(running.status);
    submitted.set(jobId, steps.shift()!);
    return next.status ? { ...running, status: next.status } : running;
  });
  return submitted;
}

const waitLimit = (seconds: number) =>
  w.stack.runtime.configSettings.live.set(
    'PROGRESSION_NATIVE_JOB_WAIT_SECONDS',
    seconds,
    'owner',
    Date.now(),
  );

beforeEach(async () => {
  projectName = 'Arkona';
  dir = mkdtempSync(join(tmpdir(), 'k4-test-'));
  w = await factsWorld({
    limits,
    env: { LK_PROJECT_NAME: 'arkona', LK_TIER_LIMITS: JSON.stringify(limits) },
    tools: {
      snapshots: { ...DEFAULT_SNAPSHOT_SETTINGS, dataDir: dir, minFreeBytes: 0 },
      resultMaxChars: 1000000,
      progression: { ...DEFAULT_PROGRESSION_SETTINGS, groupWrite: true },
    },
    seed(world) {
      world.assets.assets.clear();
      world.repo.seed({ id: working, name: '[NAV] Working', parentId: 'airepo01' });
      for (let i = 0; i < 5; i++)
        world.repo.seed({ id: 'link000' + i, name: '[BWRK] Synthetic link ' + i, parentId: working });
      main = world.repo.seed({
        id: page,
        name: '[BWRK] Skills Fixture',
        parentId: working,
        tags: ['Working'],
      }).docs[0]!;
      ledger = world.repo.outside.addDocument(page, 'System Ledger').id;
      hidden = world.repo.outside.addDocument(page, 'Hidden').id;
      world.repo.blocks.set(ledger, { version: 1, blocks: [] });
      world.repo.blocks.set(main, { version: 1, blocks: [initialBox(), ...structuredClone(preserved)] });
    },
  });
  w.stack.db
    .prepare("UPDATE projects SET settings=json_set(settings,'$.lifecycle.workingIndexId',?) WHERE id=?")
    .run(working, PROJECT);
  w.overrides.set(/\/projects\/proj_mock$/, () => ({
    status: 200,
    body: { id: PROJECT, name: projectName },
  }));
  w.overrides.set(/\/blocks\/skillbox\/properties\/boxgroup\/rows(?:\/boxrow0[0-9])?$/, (req) => {
    const d = w.repo.blocks.get(main)!;
    const rows = (d.blocks[0] as ReturnType<typeof initialBox>).rows[0]!.rows!;
    if (req.method === 'GET') return { status: 200, body: { version: 'v' + d.version, data: rows } };
    if (req.headers['if-match'] !== 'v' + d.version)
      return { status: 412, body: { code: 'VERSION_MISMATCH' } };
    const row = rows.find((r) => req.path.includes(r.id))!;
    row.content = (req.body as { content: typeof row.content }).content;
    return { status: 200, body: { ...row, version: 'v' + ++d.version } };
  });
  w.sidebars.page(page, [
    SidebarModel.kv('identity', 'PROPERTIES', [
      ['Status', 'Working'],
      ['Subject', [{ text: 'Fixture', bold: true }]],
    ]),
    SidebarModel.kv(
      'sysstats',
      'System Statistics',
      [...sidebarKeys, marker].map((k) => [k, 'pending']),
    ),
    {
      id: 'sysmeter',
      title: 'System Pools',
      kind: 'meter',
      meter: { mode: 'bar', showIcon: true, showMax: true, items: structuredClone(items) },
    },
    ...linkKinds.map((k, i) => SidebarModel.links('collect' + i, collectionNames[k], [])),
    { id: 'widget01', title: 'Custom', kind: 'unsupported' },
  ]);
  client = await w.stack.connect();
});
afterEach(async () => {
  for (const release of deferredReplies.splice(0)) release();
  vi.restoreAllMocks();
  await w?.close();
  rmSync(dir, { recursive: true, force: true });
});

it('commits and reads a redesigned sidebar, and keeps both XP displays in sync across awards and at cap', async () => {
  const empty = await call('progression_read', { view: 'author' });
  expect(empty.body, empty.text).toMatchObject({ seq: '0', differences: [] });
  expect((await commit(1)).body.status).toBe('verified');

  const expectProgress = (level: string, text: string) => {
    expect(fact('Level').content).toEqual([{ text: level }]);
    expect(fact('Progress').content).toEqual([{ text }]);
    expect(boxFact('Progress').content).toEqual([{ text }]);
    expect(boxFact('Regime').content).toEqual([{ text: 'mortal' }]);
    expect(statsRows().find((r) => r.key === 'Regime')).toBeUndefined();
  };
  expectProgress('1', '0 / 121 XP');
  const award = async (B: string) => {
    const eventId = `award-${B}`;
    const command = {
      eventId,
      source: 'projection-test',
      at: '0',
      ruleVersion: 'skills-v1',
      body: { type: 'xp.award', B, C: '1', N: '0' },
    };
    const doc = w.repo.blocks.get(hidden) ?? { version: 0, blocks: [] };
    doc.blocks.push({
      id: `xpinput${doc.blocks.length + 1}`,
      kind: 'code',
      language: 'json',
      text: JSON.stringify(command),
    });
    doc.version++;
    w.repo.blocks.set(hidden, doc);
    const ref = { kind: 'hidden', digest: digest(command) };
    const proposed = await call('progression_plan', { source: ref });
    expect(proposed.body.planToken, proposed.text).toEqual(expect.any(String));
    const result = await call('progression_commit', { source: ref, planToken: proposed.body.planToken });
    expect(result.body, result.text).toMatchObject({ status: 'verified' });
    return { ref, token: proposed.body.planToken as string, head: result.body.head as string };
  };
  await award('37');
  expectProgress('1', '37 / 121 XP');
  await award('300');
  expectProgress('3', '72 / 169 XP');
  const last = await award('999999');
  expectProgress('100', 'At cap');

  const read = await call('progression_read', { view: 'author' });
  expect(read.body, read.text).toMatchObject({ head: last.head, differences: [] });
  expect(read.body.native.observed).not.toHaveProperty('Regime');
  expect(read.body.native.desired).not.toHaveProperty('Regime');
  expect(read.body.native.observed['box/Regime']).toBe('mortal');
  const before = noWrites();
  const replay = await call('progression_commit', { source: last.ref, planToken: last.token });
  expect(replay.body, replay.text).toMatchObject({ status: 'verified', head: last.head });
  expect((await call('progression_reconcile')).body.status).toBe('verified');
  expect(noWrites()).toBe(before);
  expect(events()).toHaveLength(4);
});

it('pins unversioned native commands to v2, projects whole points and replays without writes', async () => {
  const starting = await call('progression_read', { view: 'author' });
  expect(starting.body.rule).toEqual({ version: skillsV2.version, digest: skillsV2.digest });
  const submit = async (body: SkillEvent['body'], at = '0') => {
    const doc = w.repo.blocks.get(hidden) ?? { version: 0, blocks: [] };
    const n = doc.blocks.length + 1;
    const command: SkillEvent = { eventId: `test-v2-${n}`, source: 'synthetic-owner', at, body };
    doc.blocks.push({ id: `command${n}`, kind: 'code', language: 'json', text: JSON.stringify(command) });
    doc.version++;
    w.repo.blocks.set(hidden, doc);
    const ref = { kind: 'hidden', digest: digest(command) };
    const proposed = await call('progression_plan', { source: ref });
    expect(proposed.body.event.inputs).toMatchObject({
      ruleVersion: skillsV2.version,
      ruleDigest: skillsV2.digest,
    });
    const result = await call('progression_commit', { source: ref, planToken: proposed.body.planToken });
    expect(result.body, result.text).toMatchObject({ status: 'verified' });
    return { ref, token: proposed.body.planToken as string, head: result.body.head as string };
  };
  await submit({ type: 'character.create', race: 'human', soul: true });
  await submit({ type: 'xp.award', B: '25', C: '0.75', N: '0.1' });
  expect(fact('Progress').content).toEqual([{ text: '20 / 121 XP' }]);
  expect(boxFact('Progress').content).toEqual([{ text: '20 / 121 XP' }]);
  await submit({ type: 'environment.set', environment: { synthetic: true } });
  await submit({ type: 'resource.spend', pool: 'ap', amount: '150' });
  await submit({ type: 'time.elapse' }, '9900');
  const ap = () => {
    const observed = properties().find((p) => p.id === 'sysmeter')!.meter!.items as typeof items;
    return observed.find((i) => i.name === 'AP');
  };
  expect(ap()).toMatchObject({ current: 0, max: 150 });
  expect(boxFact('AP').content).toEqual([{ text: '0/150' }]);
  const last = await submit({ type: 'time.elapse' }, '10000');
  expect(ap()).toMatchObject({ current: 1, max: 150 });
  expect(boxFact('AP').content).toEqual([{ text: '1/150' }]);

  const original = structuredClone(events());
  await restart();
  const before = noWrites();
  const read = await call('progression_read', { view: 'author' });
  expect(read.body, read.text).toMatchObject({
    head: last.head,
    differences: [],
    rule: { version: 'skills-v2' },
  });
  const replay = await call('progression_commit', { source: last.ref, planToken: last.token });
  expect(replay.body, replay.text).toMatchObject({ status: 'verified', head: last.head });
  expect((await call('progression_reconcile')).body.status).toBe('verified');
  expect(noWrites()).toBe(before);
  expect(events()).toEqual(original);
});

it('ignores a leftover sidebar Regime row and only reconciles the legacy Progress rows with the owner token', async () => {
  const legacy = SidebarModel.kv('unused01', 'Legacy', [
    ['Regime', [{ text: 'Owner value only', bold: true }]],
  ]).rows![0]!;
  legacy.rank = 'zzzz';
  const savedRow = structuredClone(legacy);
  statsRows().push(legacy);

  const result = await commit(1);
  expect(result.body, result.text).toMatchObject({ status: 'verified' });
  expect(fact('Regime')).toStrictEqual(savedRow);
  expect(boxFact('Regime').content).toEqual([{ text: 'mortal' }]);
  const originalLedger = structuredClone(events());
  fact('Progress').content = [{ text: '0/1' }];
  boxFact('Progress').content = [{ text: '0/1' }];

  const before = noWrites();
  const differences = ['Progress', 'box/Progress'].map((key) => ({
    key,
    before: '0/1',
    after: '0 / 121 XP',
    drift: true,
  }));
  const read = await call('progression_read', { view: 'author' });
  expect(read.body, read.text).toMatchObject({ differences });
  expect(read.body.native.observed).not.toHaveProperty('Regime');
  const drift = await call('progression_reconcile');
  expect(drift.body, drift.text).toMatchObject({ status: 'drift', differences });
  expect(noWrites()).toBe(before);
  const reconciled = await call('progression_reconcile', { restoreProjection: drift.body.decisionToken });
  expect(reconciled.body, reconciled.text).toMatchObject({ status: 'verified', head: result.body.head });
  expect(fact('Regime')).toStrictEqual(savedRow);
  expect(fact('Progress').content).toEqual([{ text: '0 / 121 XP' }]);
  expect(boxFact('Progress').content).toEqual([{ text: '0 / 121 XP' }]);
  expect(events()).toStrictEqual(originalLedger);
  expect(w.stack.mock.calls.some(statsPatch)).toBe(false);
  expect(w.sidebars.requests.some((r) => r.method !== 'GET' && r.path.includes(legacy.id))).toBe(false);
});

it('projects the exact fractional XP carried through the pinned S1 ascension', async () => {
  for (let seq = 1; seq <= 5; seq++) {
    const result = await commit(seq);
    expect(result.body, result.text).toMatchObject({ status: 'verified', seq: String(seq) });
  }
  const progress = [{ text: '34,844 2⁄5 / 58,074 XP' }];
  expect(fact('Progress').content).toEqual(progress);
  expect(boxFact('Progress').content).toEqual(progress);
  expect(boxFact('Regime').content).toEqual([{ text: 'divine' }]);
});

it('verifies two consecutive queued native jobs before writing the infobox and Projection marker', async () => {
  const stats = deferReply(statsPatch);
  const hp = deferReply(poolPatch);
  const submitted = queueNativeSteps(
    { tool: 'set_facts', onAdapterWait: stats },
    { tool: 'set_meter', status: 'waiting_budget', onAdapterWait: hp },
  );
  const result = await commit(1);
  expect(result.body, result.text).toMatchObject({ status: 'verified', seq: '1' });
  expect([...submitted.values()].map((step) => step.tool)).toEqual(['set_facts', 'set_meter']);
  for (const jobId of submitted.keys())
    expect(w.stack.runtime.engine.queries.getJob(PROJECT, jobId)).toMatchObject({
      status: 'succeeded',
      result: { verified: true },
    });
  const calls = w.stack.mock.calls;
  const firstStats = calls.findIndex(statsPatch);
  const firstPool = calls.findIndex(poolPatch);
  const lastBox = calls.findLastIndex(boxPatch);
  expect(firstStats).toBeGreaterThan(-1);
  expect(firstPool).toBeGreaterThan(firstStats);
  expect(lastBox).toBeGreaterThan(firstPool);
  expect(calls.findLastIndex(statsPatch)).toBeGreaterThan(lastBox);
  expect(fact(marker).content).toEqual([{ text: 'in sync at 1' }]);
  expect(events()).toHaveLength(1);
});

it('returns projection_pending at the limit, then reconcile waits for that same job and finishes once', async () => {
  waitLimit(1);
  const release = deferReply(statsPatch);
  let waits = 0;
  const submitted = queueNativeSteps({
    tool: 'set_facts',
    onAdapterWait: () => {
      waits++;
    },
  });
  const result = await commit(1);
  const jobId = [...submitted.keys()][0]!;
  expect(result.isError, result.text).toBe(false);
  expect(result.body).toMatchObject({
    status: 'projection_pending',
    head: expect.stringMatching(/^[a-f0-9]{64}$/),
    seq: '1',
    pendingJobs: [jobId],
  });
  expect(events()).toHaveLength(1);
  // The LK write is visible already, but it has no acknowledgement or verification yet.
  expect(fact('STR').content).toEqual([{ text: '25' }]);
  expect(fact(marker).content).toEqual([{ text: 'pending' }]);
  expect(w.stack.mock.calls.some(poolPatch)).toBe(false);

  waitLimit(120);
  const before = waits;
  const reconciling = call('progression_reconcile');
  await vi.waitFor(() => expect(waits).toBeGreaterThan(before));
  expect(w.stack.mock.calls.some(poolPatch)).toBe(false);
  release();
  const reconciled = await reconciling;
  expect(reconciled.body, reconciled.text).toMatchObject({ status: 'verified', head: result.body.head });
  expect(w.stack.mock.calls.filter(ledgerPost)).toHaveLength(1);
  expect(w.stack.mock.calls.filter(statsPatch)).toHaveLength(2); // The original group write and the marker.
  expect(w.stack.mock.calls.filter(poolPatch)).toHaveLength(3);
  const writes = noWrites();
  expect((await call('progression_reconcile')).body.status).toBe('verified');
  expect(noWrites()).toBe(writes);
});

it('reports the queued job error and stops before pools, infobox and the marker', async () => {
  const release = deferReply(statsPatch, { status: 400, code: 'VALIDATION_ERROR' });
  const submitted = queueNativeSteps({ tool: 'set_facts', onAdapterWait: release });
  const result = await commit(1);
  const jobId = [...submitted.keys()][0]!;
  const job = w.stack.runtime.engine.queries.getJob(PROJECT, jobId);
  expect(job?.status).toBe('failed');
  expect(result.isError, result.text).toBe(true);
  expect(result.body.error).toMatchObject({
    jobId,
    code: job!.lastError!.code,
    message: job!.lastError!.message,
  });
  expect(events()).toHaveLength(1);
  expect(w.stack.mock.calls.filter(statsPatch)).toHaveLength(1);
  expect(w.stack.mock.calls.some(poolPatch)).toBe(false);
  expect(w.stack.mock.calls.some(boxPatch)).toBe(false);
  expect(fact(marker).content).toEqual([{ text: 'pending' }]);
});

it('defers projection for an unverified queued append and retains its job across a bridge restart', async () => {
  waitLimit(1);
  const release = deferReply(ledgerPost);
  const submitted = queueNativeSteps({ tool: 'append_system_ledger' });
  const result = await commit(1);
  const jobId = [...submitted.keys()][0]!;
  expect(result.isError, result.text).toBe(false);
  expect(result.body).toMatchObject({ status: 'append_pending', head: null, pendingJobs: [jobId] });
  expect(w.stack.mock.calls.some(statsPatch)).toBe(false);
  release();
  expect(await w.stack.runtime.engine.wait(PROJECT, jobId, 10_000)).toMatchObject({
    status: 'succeeded',
    result: { verified: true },
  });
  await restart();
  const reconciled = await call('progression_reconcile');
  expect(reconciled.body, reconciled.text).toMatchObject({ status: 'verified', seq: '1' });
  expect(w.stack.mock.calls.filter(ledgerPost)).toHaveLength(1);
  expect(events()).toHaveLength(1);
});

it('admits progression_commit after set_facts repairs a bare Working page', async () => {
  const token = await plan(1);
  properties().shift();
  const before = noWrites();
  const refused = await call('progression_commit', { source: source(1), planToken: token });
  expect(refused.isError, refused.text).toBe(true);
  expect(refused.text).toContain('OUTSIDE_WORKING');
  expect(noWrites()).toBe(before);

  const repair = await call('set_facts', { facts: { Status: 'Working' } });
  expect(repair.body, repair.text).toMatchObject({ status: 'written', verified: true });
  expect(properties().find((p) => p.title === 'PROPERTIES')?.rows).toEqual([
    expect.objectContaining({ key: 'Status', content: [{ text: 'Working' }] }),
  ]);
  expect(
    w.stack.runtime.engine.queries.journalLookup(PROJECT, { jobId: String(repair.body.jobId) })[0]?.operation,
  ).toMatchObject({ lifecycle: 'status repair' });

  const applied = await commit(1);
  expect(applied.body, applied.text).toMatchObject({ status: 'verified', seq: '1' });
  expect(events()).toHaveLength(1);
});

it.each(['bar', 'gauge-270'])(
  'restores the S1 AP item and preserves native content in %s mode',
  async (mode) => {
    properties()[2]!.meter!.mode = mode;
    const outside = () =>
      JSON.stringify([
        properties()[0],
        properties().at(-1),
        w.repo.blocks.get(main)!.blocks.slice(1),
        (w.repo.blocks.get(main)!.blocks[0] as ReturnType<typeof initialBox>).rows[1],
      ]);
    const original = outside();
    for (const seq of [1, 2, 3]) {
      const result = await commit(seq);
      expect(result.body, result.text).toMatchObject({ status: 'verified', seq: String(seq) });
      const meter = properties()[2]!.meter!;
      const observedItems = meter.items as typeof items;
      expect(meter).toMatchObject({ mode, showIcon: true, showMax: true });
      expect(observedItems.map((item) => item.name)).toEqual(seq < 3 ? ['HP', 'STA'] : ['HP', 'AP', 'STA']);
      if (seq === 3) expect(observedItems[1]).toStrictEqual({ ...items[1], current: 150, max: 150 });
      if (seq === 2) await restart();
    }
    expect(outside()).toBe(original);
    expect(fact(marker).content).toEqual([{ text: 'in sync at 3' }]);
    expect(events()).toHaveLength(3);
    const before = noWrites();
    expect((await call('progression_reconcile')).body.status).toBe('verified');
    expect(noWrites()).toBe(before);
  },
  120000,
);

function crashAt(key: string, outcome: string) {
  // Connection-local trigger disappears when the bridge process closes its SQLite handle.
  w.stack.db.exec(`CREATE TEMP TRIGGER simulate_crash BEFORE UPDATE OF steps ON skills_operations
    WHEN json_extract(NEW.steps,'$."${key}"')='${outcome}' BEGIN SELECT RAISE(ABORT,'simulated crash'); END;`);
}
it.each([
  ['after the append', 'append', 'verified'],
  ['midway through projection', 'HP', 'writing'],
  ['after projection readback', marker, 'writing'],
  ['after a lost append acknowledgement', 'append', 'verified'],
])(
  'opens a fresh runtime on the same file %s',
  async (label, key, outcome) => {
    const outage = new RegExp('/docs/' + ledger + '/blocks$');
    if (label.includes('acknowledgement')) {
      // Withhold verification as well as the POST response until the next bridge boots.
      w.overrides.set(outage, (req) =>
        req.method === 'GET' && events().length
          ? { status: 403, body: { code: 'FORBIDDEN', message: 'Ledger readback temporarily unavailable.' } }
          : undefined,
      );
      w.stack.mock.inject(
        (c) => c.method === 'POST' && c.path.replace(/\/$/, '').endsWith('/' + ledger + '/blocks'),
        {
          kind: 'drop-after-commit',
        },
      );
    } else crashAt(key, outcome);
    const priorToken = await plan(1);
    const stopped = await call('progression_commit', { source: source(1), planToken: priorToken });
    expect(stopped.isError, stopped.text).toBe(true);
    expect(events()).toHaveLength(1);
    expect(fact(marker).content).toEqual([{ text: 'pending' }]);
    expect(fact('STR').content[0]!.text).toBe(key === 'append' ? 'pending' : '25');
    if (key === marker) expect(fact('Divine').content[0]!.text).toContain('0 unspent');
    if (label.includes('acknowledgement'))
      expect(
        w.stack.mock.calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.outcome]),
      ).toContainEqual([expect.any(String), 'dropped-after-commit']);
    await restart();
    w.overrides.delete(outage);
    const fixed = await call('progression_reconcile');
    expect(fixed.body, fixed.text).toMatchObject({ status: 'verified', seq: '1' });
    const count = noWrites();
    const retry = await call('progression_commit', { source: source(1), planToken: priorToken });
    expect(retry.body, retry.text).toMatchObject({ status: 'verified', seq: '1' });
    expect(noWrites()).toBe(count);
    expect(events()).toHaveLength(1);
    expect(fact('Ordinary').content[0]!.text).toBe('3 earned / 0 spent / 0 refunded / 3 unspent');
  },
  120000,
);

it('accepts only the winning conditional append and reconciles the external head after restart', async () => {
  const other = await call('progression_plan', { source: source(1, 'S2') });
  const winner = eventBlock('code', ledgerEventOf(ledgerEventSchema.parse(other.body.event)));
  const hook = new RegExp('/docs/' + ledger + '/blocks$');
  w.overrides.set(hook, (req) => {
    if (req.method !== 'POST') return;
    const d = w.repo.blocks.get(ledger)!;
    expect(req.headers['if-match']).toBe('v' + d.version);
    d.blocks.push({ ...winner, id: 'winner01' });
    d.version++;
    w.overrides.delete(hook);
    return { status: 412, body: { code: 'VERSION_MISMATCH', message: 'Competing append won.' } };
  });
  expect((await commit(1)).isError).toBe(true);
  await restart();
  const fixed = await call('progression_reconcile');
  expect(fixed.body, fixed.text).toMatchObject({ status: 'verified', seq: '1' });
  expect(events()).toEqual([{ ...winner, id: 'winner01' }]);
  expect(fact('Ordinary').content[0]!.text).toContain('3 earned');
}, 120000);

it('reports an app edit after restart and binds the owner decision to the observed edit', async () => {
  expect((await commit(1)).body.status).toBe('verified');
  fact('Level').content = [{ text: 'owner value' }];
  await restart();
  const count = noWrites();
  const report = await call('progression_reconcile');
  expect(report.body).toMatchObject({
    status: 'drift',
    differences: [{ key: 'Level', before: 'owner value', after: '1' }],
  });
  expect(noWrites()).toBe(count);
  fact('Level').content = [{ text: 'revised' }];
  expect(
    (await call('progression_reconcile', { restoreProjection: report.body.decisionToken })).isError,
  ).toBe(true);
  expect(fact('Level').content[0]!.text).toBe('revised');
  const reviewed = await call('progression_reconcile');
  expect(
    (
      await call('progression_reconcile', {
        restoreProjection: reviewed.body.decisionToken,
      })
    ).body.status,
  ).toBe('verified');
  expect(events()).toHaveLength(1);
}, 120000);

it('recovers the scoped S3 refund once', async () => {
  for (let i = 1; i < 9; i++) expect((await commit(i, 'S3')).body.status).toBe('verified');
  crashAt('append', 'verified');
  expect((await commit(9, 'S3')).isError).toBe(true);
  await restart();
  for (let i = 0; i < 2; i++) expect((await call('progression_reconcile')).body.status).toBe('verified');
  expect(events()).toHaveLength(9);
  const read = await call('progression_read', { view: 'author' });
  expect(read.body.projection.balances.racial.refunded).toBe('1');
  expect(fact('Racial').content[0]!.text).toContain('1 refunded');
}, 120000);

it.each(['project', 'parent', 'prefix', 'status', 'tag'])(
  'refuses both writers for an out-of-scope %s',
  async (which) => {
    const token = await plan(1);
    const r = w.repo.live(page)!;
    if (which === 'project') projectName = 'Other';
    if (which === 'parent') r.parentId = 'airepo01';
    if (which === 'prefix') r.name = '[BSRC] Character';
    if (which === 'tag') r.tags = [];
    if (which === 'status') properties()[0]!.rows![0]!.content = [{ text: 'Authoritative' }];
    const before = noWrites();
    for (const tool of ['progression_commit', 'progression_reconcile']) {
      const result = await call(
        tool,
        tool === 'progression_commit' ? { source: source(1), planToken: token } : {},
      );
      expect(result.isError, result.text).toBe(true);
      expect(result.text).toContain(which === 'project' ? 'WRONG_PROJECT' : 'OUTSIDE_WORKING');
    }
    expect(noWrites()).toBe(before);
  },
);

it('keeps attested private criteria out of the public ledger, holder output and SQLite search index', async () => {
  expect((await commit(1)).body.status).toBe('verified');
  const secret = 'undisclosedcriterion';
  const command = {
    eventId: 'qualified-1',
    source: 'private-proof',
    at: '0',
    ruleVersion: 'skills-v1',
    body: { type: 'qualification.set', status: 'present', fact: { kind: 'pillar', id: secret } },
  };
  w.repo.blocks.set(hidden, {
    version: 1,
    blocks: [{ id: 'private1', kind: 'code', language: 'json', text: JSON.stringify(command) }],
  });
  const ref = { kind: 'hidden', digest: digest(command) };
  const proposed = await call('progression_plan', { source: ref });
  expect(proposed.text).toContain(secret);
  const applied = await call('progression_commit', { source: ref, planToken: proposed.body.planToken });
  expect(applied.body, applied.text).toMatchObject({ status: 'verified' });
  const reader = await call('progression_read', { view: 'holder' });
  expect(reader.isError, reader.text).toBe(false);
  for (const word of [
    secret,
    'private-proof',
    'purchasePredicates',
    'eligibilityReasons',
    'criterion-p',
    'grid-p',
  ]) {
    expect(reader.text).not.toContain(word);
    expect(JSON.stringify(events())).not.toContain(word);
  }
  // Index only the new fixture and its navigation. The mock library is empty.
  w.overrides.set(/\/assets$/, () => ({ status: 200, body: { data: [], hasMore: false, nextCursor: null } }));
  w.stack.db
    .prepare('DELETE FROM tree_nodes WHERE project_id=? AND id NOT IN (?,?,?)')
    .run(PROJECT, 'airepo01', working, page);
  await w.stack.runtime.snapshots.full(PROJECT, 'manual');
  await w.stack.runtime.appraisal.index.settled();
  const index = w.stack.runtime.appraisal.fullText;
  expect(
    index.search(PROJECT, [{ value: 'Author prose', phrase: true }]).some((h) => h.pageId === page),
  ).toBe(true);
  expect(index.search(PROJECT, [{ value: secret, phrase: true }])).toEqual([]);
}, 120000);

it('projects only held, page-referenced abilities, improvements, signatures and system nodes', async () => {
  const corpus = provider.syntheticCorpus();
  const categories = ['ability', 'improvement', 'signature', 'system', 'minor', 'ability'] as const;
  const graph = loadGraph({
    graphId: 'linked',
    version: 'mock-v1',
    kind: 'combat',
    currency: 'ordinary',
    roots: [{ rootId: 'root', qualification: { type: 'class', classId: 'track-a' }, mode: 'continuing' }],
    nodes: categories.map((category, i) => ({
      nodeId: 'n' + i,
      category,
      ...(i < 5 ? { lkRef: 'link000' + i } : {}),
      price: '1',
      transit: category !== 'system',
      effects: [],
      purchasePredicates: [],
      continuingPredicates: [],
    })),
    edges: categories.flatMap((category, i) => (category === 'system' ? [] : [['root', 'n' + i]])),
  });
  vi.spyOn(provider, 'syntheticCorpus').mockReturnValue({
    ...corpus,
    graphs: [...corpus.graphs, graph],
    version: digest(graph.digest),
  });
  expect((await commit(1)).body.status).toBe('verified');
  expect((await commit(2)).body.status).toBe('verified');
  const ref = { graphId: graph.graphId, version: graph.version, digest: graph.digest };
  for (const [i, category] of categories.entries()) {
    const command = {
      eventId: 'link-' + i,
      ruleVersion: 'skills-v1',
      source: 'fixture-link',
      at: '0',
      body:
        category === 'system'
          ? { type: 'system.grant', graph: ref, nodeId: 'n' + i, basis: 'independent' }
          : { type: 'node.purchase', graph: ref, nodeId: 'n' + i, currency: 'ordinary', price: '1' },
    };
    const doc = w.repo.blocks.get(hidden) ?? { version: 0, blocks: [] };
    doc.blocks.push({ id: 'proof00' + i, kind: 'code', language: 'json', text: JSON.stringify(command) });
    doc.version++;
    w.repo.blocks.set(hidden, doc);
    const evidence = { kind: 'hidden', digest: digest(command) };
    const proposed = await call('progression_plan', { source: evidence });
    const result = await call('progression_commit', { source: evidence, planToken: proposed.body.planToken });
    expect(result.body, result.text + ' ' + proposed.text.slice(0, 180)).toMatchObject({
      status: 'verified',
    });
  }
  for (const [i, category] of linkKinds.entries()) {
    const collection = properties().find((p) => p.title === collectionNames[category])!;
    expect(collection.items?.map((item) => item.resourceId)).toEqual(['link000' + i]);
  }
}, 120000);
