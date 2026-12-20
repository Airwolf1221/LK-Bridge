import { expect, it } from 'vitest';
import { WIKI_GUIDE } from '../../src/mcp/tools/wiki-write.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { calendarToolOf, call, OWNER, toolsOf } from './w5a-tools.js';
import { typeCall } from './w4g2-helpers.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';

it('calendar_date and wiki_set_facts read every time guide form and FB-037’s paired event bounds', async () => {
  const w = importTypedWiki(1, { liveChecks: false });
  const tools = toolsOf(w);
  tools.set('calendar_date', calendarToolOf(w));
  const added = await typeCall(w, {
    change: {
      op: 'add_field',
      type: 'event',
      field: {
        key: 'observed',
        label: 'Observed',
        value: 'recurring',
        about: 'When a festival comes round.',
      },
    },
  });
  expect(added.isError, added.text).toBe(false);
  const first = 'Ayame Abdicates Despite Her Loved Ones’ Protests';
  const last = 'Third Age Collapse';
  const cal = w.calendar(WIKI);
  for (const [name, date] of [
    [first, '3A 91'],
    [last, '3A 130'],
  ] as const) {
    w.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'event', name, ref: '$e' },
      { op: 'set_fact', subject: '$e', property: 'date', value: { date: cleanTextDate(cal, date)! } },
    ]);
  }
  const minute = (year: number) => cal.calendar.parser.parse(`3A ${year}`).start;
  const examples = Array.from(WIKI_GUIDE.time!.matchAll(/“([^”]+)”/g), (m) => m[1]!);
  const pair = `after ${first} - before ${last}`;
  const forms = [
    ...examples.filter((e) => !['then', 'after the battle', 'following'].includes(e)),
    pair,
    'unknown',
    'after 3A 91',
    'before 3A 91',
    'between Zahras 3rd, 4A 431 and Jehet 18th, 4A 433',
  ];
  for (const [i, example] of forms.entries()) {
    const date = example
      .replace('<event>', first)
      .replace('between A and B', 'between 3A 91 and 3A 93')
      .replace('before X', 'before 3A 93')
      .replace(/^14:30:15$/, 'Surion 17th, 3A 91, 14:30:15');
    const result = await call(tools, 'calendar_date', { date, project: WIKI });
    expect(result.isError, date + result.text).toBe(false);
    if (date === pair)
      expect(result.body).toMatchObject({
        form: 'relative',
        start: minute(91),
        end: minute(131) - 1,
        openStart: false,
        openEnd: false,
      });
    if (date === `after ${first}` || date === 'after 3A 91' || date === 'unknown after 3A 91') {
      expect(result.body).toMatchObject({
        openEnd: true,
        openStart: false,
        start: date === `after ${first}` ? minute(91) : minute(92) - (date.startsWith('unknown') ? 1 : 0),
      });
      expect(result.body).not.toHaveProperty('end');
    }
    if (/^(before |by |unknown \(by )/.test(date)) {
      expect(result.body).toMatchObject({
        openStart: true,
        openEnd: false,
        end: minute(date === 'before 3A 93' ? 94 : 92) - 1,
      });
      expect(result.body).not.toHaveProperty('start');
    }
    const entity = w.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'event', name: `Occasion ${i}`, ref: '$e' },
    ]).refs.$e!;
    const fact = /^(unknown after |after 3A |before 3A )/.test(date)
      ? { property: 'observed', value: { recurring: 'every year on Azah 16th' }, start: '3A 80', end: date }
      : date.startsWith('every ')
        ? { property: 'observed', value: { recurring: date } }
        : { property: 'date', value: { date } };
    const written = await call(tools, 'wiki_set_facts', { entity, facts: [fact] });
    expect(written.isError, date + written.text).toBe(false);
  }
});

it('FB-099: after a day is a lower bound for a start and an event, never an invented date', async () => {
  const w = importTypedWiki(1, { liveChecks: false });
  const tools = toolsOf(w);
  tools.set('calendar_date', calendarToolOf(w));
  const date = 'after Camue 19th, 4A 628';
  const c = await call(tools, 'calendar_date', { date });
  expect(c.body).toMatchObject({ text: date, openStart: false, openEnd: true });
  const refs = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$e', type: 'event', name: 'The founding' },
    { op: 'create_entity', ref: '$p', type: 'character', firstLife: '$l', name: 'The founder' },
  ]).refs;
  for (const [entity, fact] of [
    [refs.$e!, { property: 'date', value: { date } }],
    [refs.$l!, { property: 'title', value: 'Regent', start: date }],
  ] as const) {
    const result = await call(tools, 'wiki_set_facts', { entity, facts: [fact] });
    expect(result.isError, result.text).toBe(false);
    const read = (day: string) =>
      w
        .asOf(WIKI, entity, cleanTextDate(w.calendar(WIKI), day)!)
        .facts.find((f) => f.property === fact.property);
    for (const day of ['Camue 18th, 4A 628', 'Camue 19th, 4A 628'])
      expect(read(day)?.truth ?? 'false').toBe('false');
    const after = read('Camue 20th, 4A 628');
    expect(after?.truth).toBe('possibly');
    expect(JSON.stringify(after)).toContain(date);
  }
});
