/**
 * W3a (ADR 0111): generated edge cases for the annotated Markdown round trip: every kind of block, nested containers,
 * ragged tables, task lists, code with fences inside, images in both states, marks on spaces and around mentions, and
 * text full of the characters Markdown reads.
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
      })
      .map((m) => ({
        type: 'mention' as const,
        entity: m.entity,
        words: m.words,
        ...(m.follow !== undefined ? { follow: m.follow } : {}),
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
);

export const block: fc.Arbitrary<BlockContent> = fc
  .record({ body, frames: frameArb })
  .map(({ body: b, frames }) => (frames ? { ...b, frames } : b));
