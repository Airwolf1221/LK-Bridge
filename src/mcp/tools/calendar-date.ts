/**
 * `calendar_date` on the wiki's calendar (W7a.2, ADR 0145 decision 8). The wiki guide sends agents here to read and
 * order dates ("never assume the months' order"). Until W7a it read LegendKeeper's calendar through the chronology
 * service; it now reads the world's own calendar, the one the wiki holds and versions (`WikiService.calendar`), with the
 * same engine (`src/calendar`) and so the same answers for the same dates. An Age is the calendar's era, named as the
 * calendar names it; the text styles are the calendar's defaults. It reads nothing from LegendKeeper and costs nothing.
 */
import * as z from 'zod';
import {
  CalendarError,
  DEFAULT_DATE_STYLE,
  DEFAULT_KCY_STYLE,
  formatKcy,
  type ParsedDate,
} from '../../calendar/index.js';
import { DateProblem, POS_MIN, POS_MAX, describeDate } from '../../wiki/dates.js';
import { readRecurring, recurringWords } from '../../wiki/recurring.js';
import { dateOf, DateArgError } from './wiki.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError } from '../../wiki/store.js';
import type { McpToolProvider } from '../server.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { errorResult, projectArg, render, withProject, type ToolDeps } from './shape.js';

class CalendarDateError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The answer for one call: the same fields as before W7a, read from the wiki's calendar. */
export function calendarDateAnswer(
  svc: WikiService,
  slug: string,
  args: {
    readonly date?: string | undefined;
    readonly minutes?: number | undefined;
    readonly endMinutes?: number | undefined;
    readonly detail?: 1 | 2 | 3 | undefined;
    readonly kcy?: number | undefined;
  },
): Record<string, unknown> {
  const given = [args.date !== undefined, args.minutes !== undefined, args.kcy !== undefined].filter(
    Boolean,
  ).length;
  if (given !== 1) throw new CalendarDateError('INVALID_PARAMS', 'Give exactly one of date, minutes or kcy.');
  const wiki = svc.wiki(slug);
  const wc = svc.calendar(slug);
  const cal = wc.calendar;
  const style = DEFAULT_DATE_STYLE;
  const kcyStyle = DEFAULT_KCY_STYLE;
  const eraName = (id: string) => cal.engine.eras.find((e) => e.id === id)?.name;
  const ageOf = (id: string) => {
    const name = eraName(id);
    return name ? { age: name } : {};
  };
  const base = {
    calendar: { id: cal.engine.id, name: cal.engine.name, version: wc.version, source: 'wiki' },
  };
  if (args.kcy !== undefined) {
    const years = cal.engine.yearsOfKcy(args.kcy);
    return {
      ...base,
      kcy: args.kcy,
      kcyText: formatKcy({ start: args.kcy, end: null }, kcyStyle),
      years: years.map((y) => ({
        era: y.era.abbr,
        eraName: y.era.name,
        year: y.year,
        ...ageOf(y.era.id),
        tableFormatted: cal.parser.render('year', y.from, null, style),
        text: cal.parser.render('year', y.from, null, style),
        from: {
          minutes: y.from,
          formatted: cal.engine.format(y.from, 3),
          tableFormatted: cal.engine.formatTable(y.from, 3, style),
        },
        to: {
          minutes: y.to,
          formatted: cal.engine.format(y.to, 3),
          tableFormatted: cal.engine.formatTable(y.to, 3, style),
        },
      })),
    };
  }
  let p: ParsedDate;
  let time: { words: string; hour: number; minute: number; second?: number } | undefined;
  let bounded = false;
  if (args.minutes !== undefined) {
    const detail = args.detail ?? 3;
    const form = cal.parser.formFor(args.minutes, args.endMinutes ?? null, detail);
    p = cal.parser.result(form, args.minutes, args.endMinutes ?? null, '', style);
    p = { ...p, input: p.text };
  } else {
    const input = args.date!;
    if (/^\s*(?:every|weekly|monthly|yearly|annually)\b/iu.test(input)) {
      const recurring = readRecurring(wc, input, wiki.name);
      return { ...base, input, form: 'recurring', recurring, text: recurringWords(wc, recurring) };
    }
    const d = dateOf(svc, slug, input);
    const range = svc.asOfRange(slug, d);
    if (d.kind === 'relative' || d.kind === 'event' || d.kind === 'unknown' || d.kind === 'approximate') {
      // The wiki uses half-open positions in seconds. Show the first and last
      // possible minutes, never a sentinel or an invented date for an open side.
      const openStart = range.lo === POS_MIN;
      const openEnd = range.hi === POS_MAX;
      const text = describeDate(wc, d, (uid) => svc.store.entity(uid).display_name);
      return {
        ...base,
        input,
        text,
        form: d.kind,
        spec: d,
        openStart,
        openEnd,
        ...(!openStart ? { start: wc.toEngine(range.lo), formattedStart: wc.format(range.lo, 4) } : {}),
        ...(!openEnd ? { end: wc.toEngine(range.hi - 1), formattedEnd: wc.format(range.hi - 1, 4) } : {}),
      };
    }
    bounded = d.kind === 'bounded';
    const from = 'from' in d ? d.from : d;
    const detail = from.kind === 'year' ? 1 : from.kind === 'month' ? 2 : 3;
    const start = wc.toEngine(range.lo);
    const end = 'to' in d ? wc.toEngine(svc.asOfRange(slug, d.to).lo) : null;
    let dayStart = start;
    if (d.kind === 'exact' && d.hour !== undefined) {
      const hour = d.hour,
        minute = d.minute ?? 0;
      const words = [hour, minute, ...(d.second !== undefined ? [d.second] : [])]
        .map((n) => String(n).padStart(2, '0'))
        .join(':');
      time = { words, hour, minute, ...(d.second !== undefined ? { second: d.second } : {}) };
      dayStart = wc.toEngine(wc.dayRange(d.year, d.month, d.day).lo);
    }
    p = cal.parser.result(cal.parser.formFor(dayStart, end, detail), dayStart, end, input, style);
  }
  return {
    ...base,
    input: args.date ?? null,
    ...(bounded
      ? { bounded: true, boundedWords: 'A moment between these dates, not a span lasting through them.' }
      : {}),
    formatted: p.formatted,
    tableFormatted: p.tableFormatted,
    text: p.text,
    form: p.form,
    shape: p.shape,
    detail: p.detail,
    start: p.start,
    ...(p.end !== null ? { end: p.end } : {}),
    startDate: p.startDate,
    ...(p.endDate ? { endDate: p.endDate } : {}),
    formattedStart: p.formattedStart,
    ...(p.formattedEnd !== null ? { formattedEnd: p.formattedEnd } : {}),
    era: { abbr: p.era.abbr, name: p.era.name },
    ...ageOf(p.era.id),
    kcy: p.kcy,
    kcyText: formatKcy(p.kcy, kcyStyle),
    ...(time
      ? {
          time: time.words,
          hour: time.hour,
          minute: time.minute,
          ...(time.second !== undefined ? { second: time.second } : {}),
          // The minute it falls in (the engine counts minutes; a second is the wiki's alone).
          timeMinutes: p.start + time.hour * cal.engine.minutesInHour + time.minute,
        }
      : {}),
  };
}

export function calendarDateTool(deps: ToolDeps, wiki: () => WikiService | null): McpToolProvider {
  return defineTool({
    name: 'calendar_date',
    title: 'Read or check a date in the world’s calendar',
    access: 'read',
    description:
      'Reads, converts or orders a date with the world’s calendar (the wiki’s): give `date` (any accepted form), `minutes` (positions in the calendar’s minutes; `detail` 1 year, 2 month, 3 day; `endMinutes` for a range) or `kcy`. Answers the Age, minutes, KCY and the text, or exactly why a date is refused. Never work out a date’s order yourself: compare their minutes. Forms: "Kumikas 1st, 1A 159" or "17th of Kumikas, 1A 159", "4A 881", "Zahras 4A 367" or "Zahras, 4A 367", "Kumikas 19th, 4A 100 - Meshaph 10th, 4A 102", "Jehet 11th - 18th, 4A 424", "4A 881 - 4A 900", "between 4A 100 and 5A 931" (bounded), and a time after a day, "Azah 16th, 4A 640, 14:30" or "…, 14:30:15": Arkona’s day has 30 hours (0–29) of 60 minutes, a minute 60 seconds. Also accepts wiki_guide time forms, including “after A - before B”. Open bounds report openStart or openEnd and only the known minutes. Cost: none.',
    inputSchema: z.object({
      date: z.string().min(1).max(300).optional().describe('A date in any accepted form.'),
      minutes: z.number().int().optional().describe('A position in the calendar’s minutes (a start).'),
      endMinutes: z.number().int().optional().describe('With minutes: the end of a range.'),
      detail: z
        .union([z.literal(1), z.literal(2), z.literal(3)])
        .optional()
        .describe('With minutes: 1 year, 2 month, 3 day (default 3).'),
      kcy: z.number().int().optional().describe('A continuous year (KCY): the era years it holds.'),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: (args) =>
      withProject(deps, args.project, 'read', (pd) => {
        const svc = wiki();
        if (!svc)
          return errorResult(
            {
              code: 'WIKI_UNAVAILABLE',
              message: 'The wiki is not open here (WIKI_ENABLED is off, or it failed to open).',
            },
            pd,
          );
        try {
          return render(calendarDateAnswer(svc, pd.project.name, args), pd);
        } catch (e) {
          if (e instanceof DateArgError) return errorResult({ code: 'DATE_INVALID', message: e.message }, pd);
          if (e instanceof DateProblem) return errorResult({ code: e.code, message: e.message }, pd);
          if (e instanceof CalendarDateError) return errorResult({ code: e.code, message: e.message }, pd);
          if (e instanceof CalendarError)
            return errorResult({ code: e.code, message: e.message, ...e.details }, pd);
          if (e instanceof WikiError) return errorResult({ code: e.code, message: e.message }, pd);
          throw e;
        }
      }),
  });
}
