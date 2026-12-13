/**
 * W2b.2 (ADR 0110): the chronology tables' rows paired with their timeline events by the chronology check's own code
 * (`readAgeParts` and `matchRowsAndEvents`, src/chronology), over the snapshot instead of LegendKeeper, so the import
 * and the check can never disagree about which rows have an event. Before W2b.2 the import paired a row only through
 * `chronology_links` or an identical name, and warned that rows the check pairs (by date with the name cut short, by
 * date alone, a plain row over qualified anchors, through its mismatch pairings) matched nothing.
 *
 * Nothing here reads LegendKeeper: the reader answers the check's two operations from the snapshot's pieces.
 */
import { createCalendar, type Calendar } from '../../calendar/index.js';
import { eventOf, matchRowsAndEvents, type CheckReader, type TimelineEvent } from '../../chronology/check.js';
import { readAgeParts, tableDocumentIds } from '../../chronology/parts.js';
import {
  chronologyConfigFrom,
  normaliseAge,
  type AgeConfig,
  type ChronologyConfig,
} from '../../chronology/settings.js';
import { currentTableOnly, type ChronologyLink, type TableOnlyMark } from '../../chronology/store.js';
import { findTable, type AgeRow } from '../../chronology/table.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/** One tab of the generated chronology page, as the snapshot holds it. */
export interface ChronologyDoc {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  /** The tab's piece (blocks for a page tab, events for a timeline). */
  readonly piece: unknown;
}

/** A table row with no timeline event (by the check's pairing): imported as an event of its own. */
export interface UnpairedRow {
  readonly doc: string;
  readonly id: string;
  readonly name: string;
  readonly dateText: string;
  readonly page: string | null;
}

export interface RowPairing {
  /** Rows with a Historical Event cell (rows whose event cell is empty are not counted). */
  readonly tableRows: number;
  /** Timeline events the ages' lanes hold (placeholders not counted). */
  readonly events: number;
  /** Rows the check pairs with an event (as a pair, or as the same event with another date). */
  readonly paired: number;
  readonly unpaired: UnpairedRow[];
  /** How each pair was made (the check's words: link, date+name, date, plain, mismatch:…). */
  readonly pairedBy: Record<string, number>;
  /** Tables read with no age of the confirmed chronology: paired with the page's timeline of the same name. */
  readonly derivedAges: string[];
}

/** The calendar the check reads dates by (LegendKeeper's, as the bridge stores it), or null. */
export function checkCalendar(definition: unknown): Calendar | null {
  if (!definition) return null;
  try {
    return createCalendar(definition);
  } catch {
    return null;
  }
}

/**
 * Pairs every chronology table on the page with its timeline, as the chronology check does: the confirmed ages (their
 * table parts, timeline and lane) where the page is the confirmed chronology, and for any other table tab an age of its
 * own (`<Age> - Table` with `<Age> - Timeline`, else the page's only timeline).
 */
export async function pairChronologyRows(o: {
  readonly pageId: string;
  readonly docs: readonly ChronologyDoc[];
  readonly settings: unknown;
  readonly calendar: Calendar | null;
  readonly links: ReadonlyMap<string, { tableDocument: string; rowId: string; age: string }>;
  readonly tableOnly: readonly TableOnlyMark[];
}): Promise<RowPairing> {
  const raw = isObj(o.settings) ? o.settings : {};
  const config: ChronologyConfig = chronologyConfigFrom(o.settings);
  const rawCols = isObj(raw.columns) ? raw.columns : {};
  const columns = {
    event: typeof rawCols.event === 'string' ? rawCols.event : config.columns.event,
    date: typeof rawCols.date === 'string' ? rawCols.date : config.columns.date,
    kcy: typeof rawCols.kcy === 'string' ? rawCols.kcy : config.columns.kcy,
  };
  const byId = new Map(o.docs.map((d) => [d.id, d]));
  const read: CheckReader = (op, params) => {
    const d = byId.get(params.path?.documentId ?? '');
    if (!d) return Promise.resolve(null);
    if (op === 'getDocumentBlocks')
      return Promise.resolve(
        isObj(d.piece) && Array.isArray(d.piece.blocks) ? { blocks: d.piece.blocks } : null,
      );
    return Promise.resolve(null);
  };
  const eventsOf = (age: AgeConfig): TimelineEvent[] => {
    const d = byId.get(age.timelineDocumentId);
    const list = d && isObj(d.piece) && Array.isArray(d.piece.events) ? (d.piece.events as unknown[]) : [];
    return list
      .filter((e): e is Obj => isObj(e) && typeof e.id === 'string')
      .map(eventOf)
      .filter((e) => age.laneId === '' || e.laneId === age.laneId);
  };
  // The ages: the confirmed ones on this page, then an age of its own for each other tab holding a chronology table.
  const ages: AgeConfig[] =
    config.resourceId === o.pageId ? config.ages.filter((a) => byId.has(a.tableDocumentId)) : [];
  const covered = new Set(ages.flatMap((a) => tableDocumentIds(a)));
  const derivedAges: string[] = [];
  const timelines = o.docs.filter((d) => d.type === 'time');
  for (const d of o.docs) {
    if (d.type !== 'page' || covered.has(d.id)) continue;
    const blocks = isObj(d.piece) && Array.isArray(d.piece.blocks) ? (d.piece.blocks as unknown[]) : [];
    if (!findTable(blocks, columns)) continue;
    const suffix = config.names.tableSuffix;
    const name = d.name.endsWith(suffix) ? d.name.slice(0, -suffix.length).trim() : d.name;
    const time =
      timelines.find((t) => norm(t.name) === norm(`${name}${config.names.timelineSuffix}`)) ??
      (timelines.length === 1 ? timelines[0] : undefined);
    if (!time) continue;
    // The lane the check reads (Historical Events) when the timeline has it; else every event of the timeline.
    const lanes = isObj(time.piece) && Array.isArray(time.piece.lanes) ? (time.piece.lanes as unknown[]) : [];
    const lane = lanes.find(
      (l): l is Obj => isObj(l) && typeof l.name === 'string' && norm(l.name) === norm(config.names.laneName),
    );
    ages.push(
      normaliseAge({
        name,
        eraId: '',
        tableDocumentId: d.id,
        timelineDocumentId: time.id,
        laneId: lane && typeof lane.id === 'string' ? lane.id : '',
        laneName: lane ? config.names.laneName : '',
        mainRowId: '',
      }),
    );
    derivedAges.push(name);
  }
  const links: ChronologyLink[] = [...o.links.entries()].map(([k, l]) => {
    const i = k.indexOf(':');
    return {
      tableDocumentId: l.tableDocument,
      rowId: l.rowId,
      timelineDocumentId: k.slice(0, i),
      eventId: k.slice(i + 1),
      age: l.age,
    };
  });
  // Without a calendar the check reads no date: a row is a row by its cells, and only links pair it.
  const parser =
    o.calendar?.parser ??
    ({
      parse: () => {
        throw new Error('no calendar');
      },
    } as unknown as Calendar['parser']);
  let tableRows = 0;
  let events = 0;
  let paired = 0;
  const unpaired: UnpairedRow[] = [];
  const pairedBy: Record<string, number> = {};
  for (const age of ages) {
    let ap;
    try {
      ap = await readAgeParts({ read, resourceId: o.pageId, age, parser, style: config.style.date, columns });
    } catch {
      continue;
    }
    if (!ap.rows.length) continue;
    const evs = eventsOf(age);
    events += evs.filter((e) => e.type !== 'placeholder' && e.type !== 'invisible-placeholder').length;
    const docs = new Set(tableDocumentIds(age));
    const marks = currentTableOnly(
      ap.rows,
      o.tableOnly.filter((m) => docs.has(m.tableDocumentId)),
    );
    const p = matchRowsAndEvents(ap.rows, evs, links, age, {
      tableOnly: marks.current,
      ...(o.calendar ? { kcyOf: (m: number) => o.calendar!.engine.kcyOf(m) } : {}),
    });
    const pairedRows = new Set<AgeRow>([...p.pairs.map((x) => x.row), ...p.mismatches.map((x) => x.row)]);
    for (const x of p.pairs) pairedBy[x.how] = (pairedBy[x.how] ?? 0) + 1;
    for (const x of p.mismatches) pairedBy[`mismatch:${x.by}`] = (pairedBy[`mismatch:${x.by}`] ?? 0) + 1;
    // Without a calendar: the same name as an event left over (what the import did before; the check cannot run).
    if (!o.calendar) {
      const left = new Map<string, TimelineEvent[]>();
      for (const e of p.events) left.set(norm(e.name), [...(left.get(norm(e.name)) ?? []), e]);
      for (const r of p.rows) {
        const hit = left.get(norm(r.description));
        if (hit?.length === 1) {
          pairedRows.add(r);
          pairedBy.name = (pairedBy.name ?? 0) + 1;
          left.delete(norm(r.description));
        }
      }
    }
    for (const r of ap.rows) {
      if (r.description.trim() === '') continue;
      tableRows++;
      if (pairedRows.has(r)) {
        paired++;
        continue;
      }
      const mention = r.descriptionRuns
        .map((x) =>
          isObj(x.mention) && typeof x.mention.resourceId === 'string' ? x.mention.resourceId : null,
        )
        .find((x): x is string => x !== null);
      unpaired.push({
        doc: r.documentId ?? age.tableDocumentId,
        id: r.id ?? `#${r.index}`,
        name: r.description,
        dateText: r.dateText,
        page: mention ?? null,
      });
    }
  }
  return { tableRows, events, paired, unpaired, pairedBy, derivedAges };
}
