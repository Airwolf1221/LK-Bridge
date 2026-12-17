/**
 * W3a (ADR 0113): generated edge cases for the annotated Markdown round trip: every kind of block, nested containers,
 * ragged tables, task lists, code with fences inside, images in both states, timelines (W5b.2), marks on spaces and
 * around mentions, and text full of the characters Markdown reads.
 */
import fc from 'fast-check';
import {
  MARKS,
  normalRun,
  type BlockContent,
  type Frame,
  type Inline,
  type ListContent,
} from '../../src/wiki/content.js';
import type { MarkdownContext } from '../../src/wiki/markdown.js';
import type { LaneSpec } from '../../src/wiki/timeline-lanes.js';

export const ENTITIES: Record<string, string> = {
  e_0000000000000001: 'Mehrana al-Azraq',
  e_0000000000000002: 'Shenxia',
  e_0000000000000003: 'Shenxia', // shares a name: written by uid
  e_0000000000000004: 'A [strange] | name {x}',
  e_0000000000000005: 'Kulu Menkhet',
};
export const FACTS: Record<string, string> = {
  f_0000000000000001: '5A 931',
  f_0000000000000002: 'Khayali }} or so',
};

/** A context like the tools': a name shared by two entities is written as a uid. */
export const CTX: MarkdownContext = {
  entityName: (u) => ENTITIES[u] ?? u,
  factText: (u) => FACTS[u] ?? '?',
  mentionTarget: (u) => {
    const n = ENTITIES[u] ?? u;
    return Object.values(ENTITIES).filter((x) => x === n).length === 1 ? n : u;
  },
  // W5b.2: a timeline block's range in words (a stand-in calendar: years only).
  dateText: (d) => (d.kind === 'year' ? `KCY ${d.year}` : JSON.stringify(d)),
  readDate: (t) => {
    const m = /^KCY (\d+)$/.exec(t);
    if (!m) throw new Error(`Not a date: ${t}`);
    return { kind: 'year', year: Number(m[1]) };
  },
};

const CHARS = [
  ...'abcdefghij ABC xyz 0123456789',
  ...'*_`~[]<>|{}#+-=!\\&;:.,()"\'',
  ' ',
  ' ',
  '\t',
  '\n',
  'é',
  '—',
  ' ',
  '&#32;',
  '&amp;',
  '1.',
  '- ',
  '**',
  '[[',
  '{{',
  '<br>',
  '```',
];
const text = fc.array(fc.constantFrom(...CHARS), { minLength: 1, maxLength: 12 }).map((xs) => xs.join(''));
const marks = fc.subarray([...MARKS], { maxLength: 3 });
const href = fc.option(
  fc.constantFrom('https://example.org/a_b', 'wiki:document/d_0000000000000001', 'x y (z)', 'a\\b'),
  {
    nil: undefined,
  },
);

const inline: fc.Arbitrary<Inline> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({ text, marks, href }).map(({ text: t, marks: m, href: h }) => ({
      type: 'text' as const,
      text: t,
      ...(m.length ? { marks: m } : {}),
      ...(h ? { href: h } : {}),
    })),
  },
  {
    weight: 2,
    arbitrary: fc
      .record({
        entity: fc.constantFrom(...Object.keys(ENTITIES)),
        words: fc.oneof(text, fc.constant('Shenxia'), fc.constant('Mehrana al-Azraq')),
        follow: fc.option(fc.boolean(), { nil: undefined }),
        // W4h (ADR 0147, FB-064): a mention carries the marks its words were written in.
        marks: fc.subarray(
          MARKS.filter((x) => x !== 'code'),
          { maxLength: 3 },
        ),
      })
      .map((m) => ({
        type: 'mention' as const,
        entity: m.entity,
        words: m.words,
        ...(m.follow !== undefined ? { follow: m.follow } : {}),
        ...(m.marks.length ? { marks: m.marks } : {}),
      })),
  },
  {
    weight: 1,
    arbitrary: fc.constantFrom(...Object.keys(FACTS)).map((f) => ({ type: 'fact' as const, fact: f })),
  },
  { weight: 1, arbitrary: fc.constant({ type: 'break' as const }) },
);
export const run = fc.array(inline, { maxLength: 6 }).map((r) => normalRun(r));

const listArb: fc.Memo<ListContent> = fc.memo((depth) =>
  fc
    .record({
      ordered: fc.boolean(),
      start: fc.option(fc.integer({ min: 0, max: 12 }), { nil: undefined }),
      task: fc.option(fc.boolean(), { nil: undefined }),
      items: fc.array(
        fc.record({
          content: run,
          checked: fc.option(fc.boolean(), { nil: undefined }),
          children:
            depth > 1
              ? fc.option(fc.array(listArb(depth - 1), { minLength: 1, maxLength: 2 }), { nil: undefined })
              : fc.constant(undefined),
        }),
        { minLength: 1, maxLength: 3 },
      ),
    })
    .map((l) => ({
      ordered: l.ordered,
      ...(l.start !== undefined && l.ordered ? { start: l.start } : {}),
      ...(l.task !== undefined ? { task: l.task } : {}),
      items: l.items.map((it) => ({
        content: it.content,
        ...(it.checked !== undefined ? { checked: it.checked } : {}),
        ...(it.children ? { children: it.children } : {}),
      })),
    })),
);

const frameArb: fc.Arbitrary<Frame[] | undefined> = fc.option(
  fc.array(
    fc.oneof(
      fc.record({
        kind: fc.constant('callout' as const),
        key: fc.constantFrom('k1', 'k2'),
        tone: fc.constantFrom('info', 'warning', 'custom'),
      }),
      fc.record({
        kind: fc.constant('expand' as const),
        key: fc.constantFrom('k3'),
        title: fc.oneof(text, fc.constant('')),
      }),
      fc.record({ kind: fc.constant('secret' as const), key: fc.constant('k4') }),
      fc.record({ kind: fc.constant('quote' as const), key: fc.constant('k5') }),
      fc.record({
        kind: fc.constant('column' as const),
        key: fc.constant('k6'),
        column: fc.integer({ min: 0, max: 2 }),
        layout: fc.constant('L1'),
      }),
    ),
    { minLength: 1, maxLength: 3 },
  ),
  { nil: undefined },
);

const SHA = 'ab'.repeat(32);
const body: fc.Arbitrary<BlockContent> = fc.oneof(
  run.map((content) => ({ type: 'paragraph' as const, content })),
  fc
    .record({ level: fc.integer({ min: 1, max: 6 }), content: run })
    .map((h) => ({ type: 'heading' as const, ...h })),
  run.map((content) => ({ type: 'quote' as const, content })),
  listArb(3).map((l) => ({ type: 'list' as const, ...l })),
  fc
    .record({
      rows: fc.array(fc.array(run, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 4 }),
      headerRow: fc.option(fc.boolean(), { nil: undefined }),
    })
    .map((t) => ({
      type: 'table' as const,
      rows: t.rows,
      ...(t.headerRow !== undefined ? { headerRow: t.headerRow } : {}),
    })),
  fc
    .record({
      language: fc.option(fc.constantFrom('ts', 'c++', 'a`b', ' x '), { nil: undefined }),
      text: fc
        .array(fc.constantFrom('a', '```', '~~~~', '', '  indented', '<!-- b_0000000000000001 -->', '> q'), {
          maxLength: 4,
        })
        .map((l) => l.join('\n')),
    })
    .map((c) => ({
      type: 'code' as const,
      text: c.text,
      ...(c.language !== undefined ? { language: c.language } : {}),
    })),
  fc.constant({ type: 'rule' as const }),
  fc
    .record({
      local: fc.boolean(),
      alt: fc.option(text, { nil: undefined }),
      title: fc.option(text, { nil: undefined }),
      width: fc.option(fc.integer({ min: 1, max: 900 }), { nil: undefined }),
    })
    .map((i) => ({
      type: 'image' as const,
      ...(i.local
        ? { state: 'local' as const, file: SHA, image: 'e_000000000000000z' }
        : { state: 'awaiting_download' as const, source: 'https://assets.example/x y.png', asset: 'a1' }),
      ...(i.alt !== undefined ? { alt: i.alt } : {}),
      ...(i.title !== undefined ? { title: i.title } : {}),
      ...(i.width !== undefined ? { width: i.width } : {}),
    })),
  // W5b.2: a timeline block, a saved one or its own lanes and range.
  fc
    .record({
      saved: fc.boolean(),
      lanes: fc.array(
        fc.constantFrom<LaneSpec>(
          { kind: 'entity', entity: 'e_0000000000000001' },
          { kind: 'entity', entity: 'e_0000000000000003', rows: { events: false, life: true } },
          { kind: 'entity', entity: 'e_0000000000000004' },
          { kind: 'collection', collection: 'co_0000000000000001' },
          { kind: 'query', query: { type: 'person', text: 'a b&c' }, rows: { allegiance: true } },
          { kind: 'all' },
          { kind: 'all', type: 'person', participant: 'e_0000000000000005' },
        ),
        { minLength: 1, maxLength: 4 },
      ),
      from: fc.option(fc.integer({ min: 1, max: 40000 }), { nil: undefined }),
      to: fc.option(fc.integer({ min: 1, max: 40000 }), { nil: undefined }),
      caption: fc.option(text, { nil: undefined }),
    })
    .map((t) => ({
      type: 'timeline' as const,
      ...(t.saved
        ? { timeline: 'tl_0000000000000001' }
        : {
            lanes: t.lanes,
            ...(t.from !== undefined ? { from: { kind: 'year' as const, year: t.from } } : {}),
            ...(t.to !== undefined ? { to: { kind: 'year' as const, year: t.to } } : {}),
          }),
      ...(t.caption !== undefined ? { caption: t.caption } : {}),
    })),
);

export const block: fc.Arbitrary<BlockContent> = fc
  .record({ body, frames: frameArb })
  .map(({ body: b, frames }) => (frames ? { ...b, frames } : b));
