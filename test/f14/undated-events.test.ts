/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- the transport and dashboard return untyped JSON */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EXPLICIT_PHRASES_V1, explicitPhrase, relativeAnchor } from '../../src/chronology/undated-phrases.js';
import { AuditStore } from '../../src/audits/store.js';
import { SidebarModel } from '../resources/world.js';
import {
  f14World,
  type F14World,
  K14,
  PROJECT,
  P,
  para,
  t,
  heading,
  tableBlocks,
  BEFORE,
  ownerClient,
} from './world.js';

const ownerExamples = [
  ['His exact death date and circumstances remain unestablished', 'date'],
  ['exact depicted dates remain unestablished', 'dates'],
  ['exact personal dates and detailed relationships remain unestablished', 'dates'],
  ['precise life dates unestablished', 'dates'],
  ['exact life dates unestablished', 'dates'],
  ['Deceased (historical burial attested; date unestablished)', 'date'],
] as const;
const unrelated = [
  'present population and distribution remain unknown',
  'the exact mechanism remains unknown',
  'later fate unestablished',
  'the source is unknown',
];

it.each(ownerExamples)('recognises the date evidence in “%s”', (sentence, dateWord) => {
  expect(explicitPhrase(sentence)).toMatchObject({ dateWord, statusPhrase: 'unestablished' });
});
it.each(unrelated)('ignores “%s”', (sentence) => {
  expect(explicitPhrase(sentence)).toBeUndefined();
});
it.each([
  ['Exact day remains unknown', 'day', 'unknown'],
  ['precise days are unestablished', 'days', 'unestablished'],
  ['specific year was uncertain', 'year', 'uncertain'],
  ['actual years were unrecorded', 'years', 'unrecorded'],
  ['original month is undetermined', 'month', 'undetermined'],
  ['timing still unspecified', 'timing', 'unspecified'],
  ['chronology of the voyage, according to witnesses, remains not known', 'chronology', 'not known'],
  ['Date has not been established', 'Date', 'has not been established'],
  ['dates have not been recorded', 'dates', 'have not been recorded'],
  ['days have not been known', 'days', 'have not been known'],
  ['uncertain date', 'date', 'uncertain'],
  ['no date was recorded', 'date', 'no date was recorded'],
])('quotes the source wording in “%s”', (quote, dateWord, statusPhrase) => {
  expect(explicitPhrase(quote)).toEqual({ quote, dateWord, statusPhrase });
});
it.each([
  'The chronology of the long voyage, according to witnesses, remains unknown.',
  'The dates were published. The whereabouts remain unknown.',
  'Which years? The source is unknown.',
  'Her birthday is unknown.',
  'The timing was established.',
])('honours word and sentence boundaries in “%s”', (sentence) => {
  expect(explicitPhrase(sentence)).toBeUndefined();
});

it.each(EXPLICIT_PHRASES_V1)('matches the entire explicit phrase %s', (phrase) => {
  expect(explicitPhrase('The record says ' + phrase + '.')?.quote).toBe(phrase);
});
it.each([
  'after the Fall of Ashgate',
  'before First Light',
  'Following Winter',
  'Later that year',
  '12 years later',
  'three years afterwards',
])('quotes the relative anchor %s', (anchor) => {
  expect(relativeAnchor(anchor + ', the gates opened.')).toBe(anchor);
});
it('requires a whole phrase and a capitalised event name', () => {
  for (const s of ['unknown', 'uncertain weather', 'candidate unknown', 'date is unknownish'])
    expect(explicitPhrase(s)).toBeUndefined();
  expect(relativeAnchor('after the harvest')).toBeUndefined();
});

describe('the snapshot queue through the audit, dashboard and MCP', () => {
  vi.setConfig({ hookTimeout: 240000, testTimeout: 120000 });
  let w: F14World;
  const page = K14.prose;
  const story = [
    heading('hist', 'History'),
    para('past', t('In 4A 20 the archive opened.')),
    para('fall', t('After the Fall of Ashgate, the archive closed. The bells  rang.')),
    para('date', t('The charter date is unknown.')),
    para('already', t('Later that year a record says the date is unknown; a copy says 4A 100.')),
    para('mixed', t('Date is uncertain, from 4A 999999999 or 4A 80.')),
    para('bell', t('A bronze bell was cast.')),
    ...tableBlocks([['cellrow', 'The date was uncertain.', '4A 12', '1250319']]),
  ];
  beforeAll(async () => {
    w = await f14World();
    w.setBody(page, story);
    w.sidebars.page(page, [
      SidebarModel.kv('kvdates', 'PROPERTIES', [
        ['Founded', ''],
        ['Born', 'Unknown'],
        ['Died', 'Undated'],
        ['Date', 'unknown'],
        ['Temporal Scope', 'Unknown'],
        ['Colour', 'Unknown'],
      ]),
    ]);
    for (const id of [K14.working, K14.archived, K14.au, K14.legacyPage, P.designPage])
      w.setBody(id, [para('excluded', t('The date is unknown.'))]);
    const hidden = w.repo.outside.addDocument(page, 'Hidden - History');
    w.repo.blocks.set(hidden.id, { version: 1, blocks: [para('secret', t('The date is unknown.'))] });
    w.setBody(P.fourthAge, [
      para('excluded', t('The date is unknown.')),
      ...tableBlocks([
        ...BEFORE,
        ['mystery', 'The Ashgate archive opened', 'Undated', ''],
        ['unknown', 'The tide turned', 'Unknown', ''],
      ]),
    ]);
    await w.snapshot();
  });
  afterAll(async () => {
    await w?.close();
  });
  const queue = () => w.stack.runtime.undatedEvents;
  const call = (tool: string, args: Record<string, unknown>) => w.call(tool, { project: 'test', ...args });
  const key = (block: string) =>
    queue()
      .list(PROJECT, { page, limit: 100 })
      .items.find((i) => i.block === block)!.key;

  it('runs with the full snapshot audit and returns section, nearby dates and ranked rows', async () => {
    const n = w.mockCalls();
    const q = queue().list(PROJECT, { page, limit: 100 });
    expect(q.items).toHaveLength(8);
    expect(q.items.find((i) => i.block === 'fall')).toMatchObject({
      section: 'History',
      anchor: 'After the Fall of Ashgate',
      nearby: expect.arrayContaining([expect.objectContaining({ date: '4A 20' })]),
      chronologyRows: expect.arrayContaining([expect.objectContaining({ rowId: 'mystery' })]),
    });
    expect(q.items.filter((i) => i.kind === 'undated_explicit')).toHaveLength(7);
    expect(queue().list(PROJECT, { page: P.fourthAge }).total).toBe(2);
    for (const id of [K14.working, K14.archived, K14.au, K14.legacyPage, P.designPage])
      expect(queue().list(PROJECT, { page: id }).total).toBe(0);
    const all = queue().counts(PROJECT);
    expect(all.byKind).toEqual({ undated_explicit: 10, undated_relative: 1, undated_agent: 0 });
    expect(all.byDecision.undecided).toBe(11);
    const via = await ownerClient(w).get('/chronology/undated?project=test&kind=undated_relative&limit=1');
    expect(via.json).toMatchObject({ ...all, items: expect.any(Array) });
    expect(w.mockCalls()).toBe(n);
  });
  it('scans the owner examples, retains the matched wording and suppresses a readable date', async () => {
    w.setBody(page, [
      ...story,
      ...ownerExamples.map(([sentence], i) => para('owner' + i, t(sentence))),
      ...unrelated.map((sentence, i) => para('unrelated' + i, t(sentence))),
      para('ownerDated', t('His exact death date and circumstances remain unestablished in 4A 20.')),
    ]);
    await w.snapPages([page]);
    const n = w.mockCalls();
    await queue().scan(PROJECT);
    const { items } = queue().list(PROJECT, { page, limit: 100 });
    for (const [i, [sentence, dateWord]] of ownerExamples.entries())
      expect(items.find((item) => item.block === 'owner' + i)).toMatchObject({
        kind: 'undated_explicit',
        sentence,
        dateWord,
        statusPhrase: 'unestablished',
      });
    expect(items.some((item) => item.block === 'ownerDated' || item.block?.startsWith('unrelated'))).toBe(
      false,
    );
    expect(queue().counts(PROJECT)).toMatchObject({
      byKind: { undated_explicit: 16, undated_relative: 1, undated_agent: 0 },
      byDecision: { undecided: 17 },
    });
    expect(w.mockCalls()).toBe(n);
  });
  it('hides context from a document made hidden since the scan', () => {
    const finding = w.stack.runtime.audits.store.list(PROJECT, { pageId: page, code: ['undated_relative'] })
      .findings[0]!;
    expect(finding.evidence.chronologyRows).not.toEqual([]);
    const visibility = new AuditStore(
      w.stack.db,
      Date.now,
      (_project, _page, document) => document === w.mainOf(P.fourthAge),
    );
    expect(visibility.get(PROJECT, finding.id)?.evidence.chronologyRows).toEqual([]);
  });
  it('refuses absent, whitespace-normalised, dated and hidden quotes and rolls back mixed batches', async () => {
    const n = w.mockCalls();
    for (const [block, quote] of [
      ['bell', 'invented'],
      ['fall', 'bells rang'],
      ['already', 'Later that year'],
      ['secret', 'date is unknown'],
    ]) {
      const r = await call('undated_event_report', {
        reports: [
          { page, block: 'bell', quote: 'bronze bell' },
          { page, block, quote },
        ],
      });
      expect(r.body.error.code).toBe('QUOTE_REFUSED');
    }
    expect(queue().counts(PROJECT).byKind.undated_agent).toBe(0);
    expect(w.mockCalls()).toBe(n);
  });
  it('accepts an exact batch, records its principal and safely retries', async () => {
    const reports = [
      { page, block: 'fall', quote: 'bells  rang', note: 'Check the bell ledger.' },
      { page, block: 'bell', quote: 'bronze bell' },
      { page, field: 'Born', quote: 'Unknown' },
    ];
    const n = w.mockCalls();
    const a = await call('undated_event_report', { reports });
    expect(a.isError, a.text).toBe(false);
    expect((await call('undated_event_report', { reports })).body.keys).toEqual(a.body.keys);
    const hundred = await call('undated_event_report', {
      reports: Array.from({ length: 100 }, () => reports[1]),
    });
    expect(hundred.body.keys).toHaveLength(100);
    const result = await call('undated_events', { kind: 'undated_agent', limit: 1 });
    expect(result.body.total).toBe(3);
    expect(result.body.items[0].submissions[0].actor).toBeTruthy();
    expect(
      (await call('undated_events', { kind: 'undated_agent', offset: result.body.nextOffset })).body.items,
    ).toHaveLength(2);
    expect((await call('undated_event_report', { reports: Array(101).fill(reports[0]) })).isError).toBe(true);
    expect(w.mockCalls()).toBe(n);
  });
  it('accepts a literal quotation across a sentence boundary and anchors it at its first word', async () => {
    const quote = 'archive closed. The bells  rang.';
    const r = await call('undated_event_report', { page, block: 'fall', quote });
    expect(r.isError, r.text).toBe(false);
    const [key] = r.body.keys as string[];
    expect(
      queue()
        .list(PROJECT, { page })
        .items.find((i) => i.key === key),
    ).toMatchObject({
      kind: 'undated_agent',
      sentence: 'After the Fall of Ashgate, the archive closed.',
      submissions: [expect.objectContaining({ quote })],
    });
  });
  it('validates dates, returns suggestions, acknowledges and links all four decisions', async () => {
    const n = w.mockCalls();
    const dated = key('date'),
      unresolved = key('bell'),
      duplicate = key('cellrow');
    const resolve = (args: Record<string, unknown>) => call('undated_event_resolve', args);
    expect((await resolve({ key: dated, decision: 'dated', date: 'impossible' })).isError).toBe(true);
    expect(queue().list(PROJECT, { decided: true }).total).toBe(0);
    expect((await resolve({ key: dated, decision: 'dated', date: '4A 42' })).body).toMatchObject({
      decision: { date: '4A 42' },
      suggestions: {
        scope: 'propose',
        chronologyRow: { tool: 'create_timeline_event' },
        proseInsert: { tool: 'write_page' },
      },
    });
    expect((await resolve({ key: unresolved, decision: 'unresolved' })).body.decision.label).toBe(
      'deliberately unresolved',
    );
    const born = queue()
      .list(PROJECT, { page, kind: 'undated_agent' })
      .items.find((i) => i.block !== 'bell' && i.block !== 'fall')!;
    expect((await resolve({ key: born.key, decision: 'not_event' })).body.decision.decision).toBe(
      'not_event',
    );
    expect(
      (await resolve({ key: duplicate, decision: 'duplicate', duplicateOf: dated })).body.decision
        .duplicateOf,
    ).toBe(dated);
    expect((await resolve({ key: dated, decision: 'duplicate', duplicateOf: duplicate })).isError).toBe(true);
    expect(w.mockCalls()).toBe(n);
  });
  it('keeps decisions after unrelated edits and retires the old sentence when its text changes', async () => {
    const old = key('date'),
      bell = key('bell');
    w.setBody(page, [
      para('added', t('In 4A 21 the bells arrived.')),
      ...story.map((b) => (b.id === 'date' ? para('date', t('The charter date is uncertain.')) : b)),
    ]);
    await w.snapPages([page]);
    const n = w.mockCalls();
    await w.stack.runtime.audits.run(PROJECT, 'manual');
    expect(
      queue()
        .list(PROJECT, { page, decided: true })
        .items.find((i) => i.key === bell)?.decision?.label,
    ).toBe('deliberately unresolved');
    expect(
      w.stack.runtime.audits.store
        .list(PROJECT, { category: ['undated_events'], state: 'gone', acknowledged: 'include' })
        .findings.some((f) => f.fingerprint === old),
    ).toBe(true);
    expect(key('date')).not.toBe(old);
    expect(w.mockCalls()).toBe(n);
  });
});
