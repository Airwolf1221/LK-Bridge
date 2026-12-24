/**
 * R1.2 (ADR 0151; the owner's decisions of 18 December 2026): the vertical timeline, the default wherever a timeline is
 * shown (an entity's Timeline tab, Chronology, a saved timeline, a timeline block). The chart stays a click away.
 *
 * - **The line**: one card per item down a vertical line, a marker on the line for each. In the margin, the date at the
 *   precision it is known to and the time since the item before it (“2 weeks later (16 days)”, “14 years later”), worked
 *   out by the calendar engine (src/wiki/timeline-gaps.ts); no gap where either date is too uncertain.
 * - **The card**: its track's chip (an event's category in its colour, a dated fact's kind, both with their names), the
 *   title (a link), the date as written with its precision, and ⋮: the item's panel (where it is told, and for the
 *   owner its date to edit) and “Add to timeline”.
 * - **Honest uncertainty**: approximate is “c.” and faded; bounded is “between A and B” with a bracket marker; a span
 *   says from and to and how long it lasted; “possibly” is labelled; the undated come last, under “Undated”.
 * - **Filters**: a chip per event category with its count, and a chip per lane where there are several (lanes interleave by date,
 *   each card saying its lane). The filters are in the address and remembered per timeline in this browser.
 * - **Dividers**: each Age, and each of a person's lives (“Life: Mehrana al-Azraq”), marked for the contents column.
 * - **Long timelines** (1,000 entries or more) draw only what is near the screen.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useProjectApi } from '../project';
import { ApiError } from '../api';
import { Empty, ErrorNote, Loading } from '../components';
import { useRoute } from '../router';
import type { WikiCalendar } from '../../../src/wiki/dates';
import { checkColour, UNCATEGORISED, type Category } from '../../../src/wiki/categories';
import {
  daysWords,
  gapOf,
  lastedWords,
  marginDate,
  placeOf,
  sameDay,
  type Placed,
} from '../../../src/wiki/timeline-gaps';
import { laneParam, type LaneSpec } from '../../../src/wiki/timeline-lanes';
import type { AgeBand } from '../../../src/wiki/timescale';
import { useListPlace } from './list-place';
import { remembered, Truth, useReaderParams, useReaderInfo, WLink } from './common';
import { AddFact, EditableFact, EditContext, useEdit, type Saved } from './editable';
import {
  AmbiguousLane,
  lessWords,
  MarkPanel,
  NarrowAll,
  useScale,
  useTimeline,
  useSetAddress,
  type Undated,
  type ViewData,
} from './timeline-common';
import type { Mark } from './timeline-draw';
import { MeasureButton } from './measure';

// ------------------------------------------------------------------------------------------------- shapes

interface ListData extends ViewData {
  categories: Category[];
}

/** A track: an event category, or a kind of dated fact. */
export interface Track {
  key: string;
  label: string;
  /** An event category's colour (a fact's kind has none: its chip is outlined). */
  colour: string | null;
  count: number;
}

interface Item {
  kind: 'item';
  key: string;
  mark: Mark;
  /** The lanes it is in (indices). */
  lanes: number[];
  track: string;
  place: Placed | null;
  sort: number;
  /** UI-2: where the item before it stands, its gap worked out only as the row is drawn. */
  since: Placed | null;
  /** Two events on the same day: whether their order is known (“then”) or not. */
  order: 'then' | 'the same day, order not known' | null;
  /**
   * DASH-9: each lane's own role and side in it (an event two lanes share can have the two opponents' different ones).
   * After {@link arrange}, only the lanes shown.
   */
  as: As[];
}

/** One lane's role and side in an event. */
export interface As {
  lane: number;
  name: string;
  role?: string;
  side?: string;
}

interface Divider {
  kind: 'age' | 'life';
  key: string;
  label: string;
  sort: number;
  lane: number;
}

type Entry = Item | Divider;

interface UndatedItem {
  key: string;
  u: Undated;
  row: string;
  rowKey: string;
  lane: number;
  track: string;
}

const NEUTRAL_TRACK = `c.`;
const trackOfEvent = (category: string | undefined) => `c.${category ?? ''}`;
const trackOfRow = (key: string) => `r.${key}`;

/** Past this many entries only those near the screen are drawn. */
export const VIRTUAL_FROM = 1000;
const ITEM_H = 88;
const DIVIDER_H = 48;
const OVERSCAN = 800;

// ------------------------------------------------------------------------------------------------- building

/** The list's tracks, items, dividers and undated, from the server's view (pure: the tests call it). */
export function buildList(data: ListData, cal: WikiCalendar) {
  const colours = new Map(data.categories.map((c) => [c.name, c.colour]));
  const tracks = new Map<string, Track & { rank: number }>();
  const trackFor = (key: string, label: string, colour: string | null, rank: number) => {
    if (!tracks.has(key)) tracks.set(key, { key, label, colour, count: 0, rank });
  };
  data.categories.forEach((c, i) => trackFor(trackOfEvent(c.name), c.name, c.colour, i));
  const eventTrack = (category: string | undefined) => {
    const key = category ? trackOfEvent(category) : NEUTRAL_TRACK;
    if (category) trackFor(key, category, colours.get(category) ?? UNCATEGORISED.colour, 500);
    else trackFor(key, UNCATEGORISED.name, UNCATEGORISED.colour, 600);
    return key;
  };
  let rowRank = 1000;
  const rowTrack = (key: string, label: string) => {
    const k = trackOfRow(key);
    const named = label.split(':')[0] ?? label;
    trackFor(k, key === 'life' ? 'Lives' : named, null, key === 'life' ? 5000 : rowRank++);
    return k;
  };

  const byId = new Map<string, Item>();
  const dividers: Divider[] = [];
  const undated: UndatedItem[] = [];
  data.lanes.forEach((lane, li) => {
    const lives = lane.kind === 'entity' && lane.bands.length > 0;
    for (const b of lane.bands)
      dividers.push({
        kind: 'life',
        key: `life:${li}:${b.uid}`,
        label: `Life: ${b.name}`,
        sort: b.from?.lo ?? b.to?.lo ?? -Infinity,
        lane: li,
      });
    for (const row of lane.rows) {
      for (const m of row.marks) {
        if (m.kind === 'life' && lives) continue; // a life is its divider
        const track =
          m.kind === 'event'
            ? eventTrack(m.category)
            : rowTrack(m.kind === 'life' ? 'life' : row.key, row.label);
        const as: As | null =
          m.role || m.side
            ? {
                lane: li,
                name: lane.name,
                ...(m.role ? { role: m.role } : {}),
                ...(m.side ? { side: m.side } : {}),
              }
            : null;
        const had = byId.get(m.id);
        if (had) {
          if (!had.lanes.includes(li)) had.lanes.push(li);
          if (as && !had.as.some((x) => x.lane === li)) had.as.push(as);
          continue;
        }
        byId.set(m.id, {
          kind: 'item',
          key: m.id,
          mark: m,
          lanes: [li],
          track,
          place: placeOf(cal, m.shape),
          sort: m.sequencePos ?? m.sort,
          since: null,
          order: null,
          as: as ? [as] : [],
        });
      }
      row.undated.forEach((u, i) =>
        undated.push({
          key: `${li}:${row.id}:${u.entity ?? u.fact ?? i}:${u.fact ?? ''}:${u.via ?? ''}`,
          u,
          row: row.label,
          rowKey: row.key,
          lane: li,
          track:
            row.key === 'events' || lane.kind === 'all' || row.key === 'member'
              ? eventTrack(u.category)
              : rowTrack(row.key, row.label),
        }),
      );
    }
  });
  const items = [...byId.values()].sort(
    (a, b) => a.sort - b.sort || (a.mark.sequence ?? 0) - (b.mark.sequence ?? 0),
  );
  return {
    items,
    dividers: dividers.sort((a, b) => a.sort - b.sort),
    undated,
    tracks: [...tracks.values()].sort((a, b) => a.rank - b.rank),
    lanes: data.lanes.map((l) => ({ param: l.param, name: l.name })),
  };
}

/** What is shown: the filtered items with their gaps, between the Age and life dividers. */
export function arrange(
  built: ReturnType<typeof buildList>,
  cal: WikiCalendar,
  ages: readonly AgeBand[],
  hide: ReadonlySet<string>,
  hideLanes: ReadonlySet<string>,
): { entries: Entry[]; tracks: Track[]; undated: UndatedItem[] } {
  const laneOn = (i: number) => !hideLanes.has(built.lanes[i]!.param);
  const inLanes = built.items.filter((i) => i.lanes.some(laneOn));
  const undatedInLanes = built.undated.filter((u) => laneOn(u.lane));
  const counts = new Map<string, number>();
  for (const x of [...inLanes, ...undatedInLanes]) counts.set(x.track, (counts.get(x.track) ?? 0) + 1);
  const tracks = built.tracks
    .map((t) => ({ key: t.key, label: t.label, colour: t.colour, count: counts.get(t.key) ?? 0 }))
    .filter((t) => t.count > 0);
  const shown = inLanes.filter((i) => !hide.has(i.track));
  const entries: Entry[] = [];
  const lives = built.dividers.filter((d) => laneOn(d.lane));
  // One stream by date: an Age's divider before the first life or item in it.
  let age = -1;
  const enter = (sort: number) => {
    const a = ages.findIndex((x) => sort >= x.lo && sort < x.hi);
    if (a >= 0 && a !== age) {
      age = a;
      entries.push({
        kind: 'age',
        key: `age:${ages[a]!.id}`,
        label: ages[a]!.name,
        sort: ages[a]!.lo,
        lane: -1,
      });
    }
  };
  let li = 0;
  let before: Item | null = null;
  for (const item of shown) {
    while (li < lives.length && lives[li]!.sort <= item.sort) {
      enter(lives[li]!.sort);
      entries.push(lives[li++]!);
    }
    enter(item.sort);
    // UI-2: the gap's words are worked out as a row is drawn (`EntryView`), not here for every row of a long timeline.
    let order: Item['order'] = null;
    if (
      before?.mark.kind === 'event' &&
      item.mark.kind === 'event' &&
      sameDay(cal, before.place, item.place)
    ) {
      const a = before.mark,
        b = item.mark;
      const timed = a.shape.kind === 'point' && b.shape.kind === 'point' && a.shape.hi <= b.shape.lo;
      order =
        timed || (a.byHand && b.byHand) || (a.entity && b.knownAfter?.includes(a.entity))
          ? 'then'
          : 'the same day, order not known';
    }
    entries.push({
      ...item,
      since: before?.place ?? null,
      order,
      as: item.as.filter((x) => laneOn(x.lane)),
    });
    before = item;
  }
  while (li < lives.length) {
    enter(lives[li]!.sort);
    entries.push(lives[li++]!);
  }
  return { entries, tracks, undated: undatedInLanes.filter((u) => !hide.has(u.track)) };
}

// ------------------------------------------------------------------------------------------------- filters

interface Filters {
  hide: string[];
  hideLanes: string[];
}

/** The filters: the address's (`hide=`, `hidelane=`), else this timeline's last; in a document, its own. */
function useFilters(storeKey: string, embedded: boolean): [Filters, (f: Filters) => void] {
  const { query } = useRoute();
  const setAddress = useSetAddress();
  const key = `timeline.filters.${storeKey}`;
  const [local, setLocal] = useState<Filters>(() =>
    remembered.get<Filters>(key, { hide: [], hideLanes: [] }),
  );
  const fromAddress = useMemo<Filters>(
    () => ({ hide: query.getAll('hide'), hideLanes: query.getAll('hidelane') }),
    [query.getAll('hide').join('\n'), query.getAll('hidelane').join('\n')],
  );
  const write = useCallback(
    (f: Filters, replace = false) => {
      remembered.set(key, f);
      if (embedded) {
        setLocal(f);
        return;
      }
      setAddress((q) => {
        q.delete('hide');
        q.delete('hidelane');
        for (const h of f.hide) q.append('hide', h);
        for (const h of f.hideLanes) q.append('hidelane', h);
      }, replace);
    },
    [key, embedded, setAddress],
  );
  // The last choice for this timeline, into the address when it names none.
  useEffect(() => {
    if (embedded || fromAddress.hide.length || fromAddress.hideLanes.length) return;
    const last = remembered.get<Filters>(key, { hide: [], hideLanes: [] });
    if (last.hide?.length || last.hideLanes?.length) write(last, true);
  }, [key]);
  return [embedded ? local : fromAddress, write];
}

// ------------------------------------------------------------------------------------------------- the list

export interface ListProps {
  saved?: string | undefined;
  lanes: readonly LaneSpec[];
  /** What it shows, for a screen reader. */
  label: string;
  /** The timeline's own range, as written (a saved timeline's): the list holds what falls in it. */
  from?: string | null;
  to?: string | null;
  /** In a document (a timeline block): read-only, its filters its own, no dividers in the page's contents. */
  embedded?: boolean;
  /** The lanes changed (one removed, the whole wiki's narrowed): the Timelines page. */
  onLanes?: (lanes: LaneSpec[]) => void;
  /** Lanes may be removed (the Timelines page). */
  removable?: boolean;
  /** DASH-9: clears the range (“Show everything”); without it the range is only said (a timeline block's own). */
  onShowAll?: () => void;
}

/** DASH-9: the range a list is narrowed to, as written (“Showing 5A 820 to 5A 830”); null when there is none. */
export function rangeShown(from: string | null | undefined, to: string | null | undefined): string | null {
  if (!from && !to) return null;
  return `Showing ${from || 'the beginning'} to ${to || 'the end'}`;
}

/** DASH-9: how many are undated in the lanes shown: every row's total, not only the page of them loaded. */
export function undatedCount(
  data: { lanes: readonly { param: string; rows: readonly { undatedTotal: number }[] }[] },
  hideLanes: ReadonlySet<string>,
): number {
  let n = 0;
  for (const lane of data.lanes)
    if (!hideLanes.has(lane.param)) for (const row of lane.rows) n += row.undatedTotal;
  return n;
}

/** The vertical timeline. */
export function TimelineList(props: ListProps) {
  const { built, error, reload } = useScale();
  if (error) return <ErrorNote error={new ApiError(500, 'TIMELINE', error)} onRetry={reload} />;
  if (!built) return <Loading />;
  return <List {...props} cal={built.cal} ages={built.scale.bands} />;
}

function List({
  saved,
  lanes,
  label,
  from,
  to,
  embedded = false,
  onLanes,
  removable = false,
  onShowAll,
  cal,
  ages,
}: ListProps & { cal: WikiCalendar; ages: readonly AgeBand[] }) {
  const info = useReaderInfo();
  const outer = useEdit();
  const params = lanes.map(laneParam);
  const laneQ = params.map((p) => `lane=${encodeURIComponent(p)}`).join('&');
  const range = `${from ? `&from=${encodeURIComponent(from)}` : ''}${to ? `&to=${encodeURIComponent(to)}` : ''}`;
  const path = `timeline-view?${laneQ}&list=1${range}${saved ? '&saved=' + encodeURIComponent(saved) : ''}`;
  const r = useTimeline<ListData>(lanes.length ? path : null, lanes);
  const api = useProjectApi();
  const { asOf } = useReaderParams();
  const [extended, setExtended] = useState<{ base: ListData; data: ListData } | null>(null);
  const data = extended && extended.base === r.data ? extended.data : r.data;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function append(li: number, id: string, next: string) {
    if (!data || !r.data) return;
    setBusy(true);
    setProblem('');
    try {
      const result = await api.get<ListData>(
        '/wiki/read/' +
          path +
          '&' +
          new URLSearchParams({ undatedAfter: next, ...(asOf ? { asOf } : {}) }).toString(),
      );
      const page = result.lanes[li]?.rows.find((row) => row.id === id);
      if (!page) throw new Error('The timeline changed. Refresh it to continue.');
      setExtended({
        base: r.data,
        data: {
          ...data,
          lanes: data.lanes.map((lane, i) =>
            i !== li
              ? lane
              : {
                  ...lane,
                  rows: lane.rows.map((row) =>
                    row.id !== id ? row : { ...page, undated: [...row.undated, ...page.undated] },
                  ),
                },
          ),
        },
      });
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const [filters, setFilters] = useFilters(params.join('|'), embedded);
  const hide = useMemo(() => new Set(filters.hide), [filters.hide.join('\n')]);
  const hideLanes = useMemo(() => new Set(filters.hideLanes), [filters.hideLanes.join('\n')]);
  const built = useMemo(() => (data ? buildList(data, cal) : null), [data, cal]);
  const shown = useMemo(
    () => (built ? arrange(built, cal, ages, hide, hideLanes) : null),
    [built, cal, ages, hide, hideLanes],
  );
  const edit = useMemo(
    () => ({
      writable: info?.writable === true && !embedded,
      saved: (s: Saved | null) => {
        if (s) r.reload();
        outer.saved(s);
      },
    }),
    [info?.writable, embedded, outer, r],
  );
  const [open, setOpen] = useState<string | null>(null);

  const root = useRef<HTMLDivElement>(null);
  const virtualTop = useRef<((id: string) => number | undefined) | null>(null);
  useListPlace(embedded ? '' : 'timeline:' + laneQ, root, shown, (id) => virtualTop.current?.(id));
  if (!lanes.length) return <Empty>No lanes yet: add one above.</Empty>;
  if (r.error && !r.data) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!built || !shown) return <Loading />;
  const several = built.lanes.length > 1;
  const toggle = (list: 'hide' | 'hideLanes', key: string) => {
    const now = new Set(filters[list]);
    if (now.has(key)) now.delete(key);
    else now.add(key);
    setFilters({ ...filters, [list]: [...now] });
  };
  const anyHidden = filters.hide.length > 0 || filters.hideLanes.length > 0;
  const virtual = shown.entries.length >= VIRTUAL_FROM;
  const items = shown.entries.filter((e) => e.kind === 'item').length;
  // DASH-9: every undated in the lanes shown, not the first page of them; with tracks hidden, those loaded and shown.
  const undated = filters.hide.length
    ? shown.undated.length
    : Math.max(shown.undated.length, data ? undatedCount(data, hideLanes) : 0);
  const ranged = rangeShown(from, to);
  const laneNotes = (data?.lanes ?? []).flatMap((lane, li) => {
    if (hideLanes.has(lane.param)) return [];
    const named = (words: string) => (several ? `${lane.name}: ${words}` : words);
    if (lane.ambiguous)
      return [
        <AmbiguousLane
          key={lane.param}
          lane={lane}
          {...(onLanes
            ? { onChange: (l: LaneSpec) => onLanes(lanes.map((x, i) => (i === li ? l : x))) }
            : {})}
        />,
      ];
    if (lane.gone)
      return [
        <p key={lane.param} className="muted small-text">
          {named(lane.gone)}
        </p>,
      ];
    const less = lessWords(lane);
    return less
      ? [
          <p key={lane.param} className="muted small-text" data-testid="timeline-vertical-less">
            {named(less)}
          </p>,
        ]
      : [];
  });
  return (
    <EditContext.Provider value={edit}>
      <div ref={root} className="tl-list-wrap" data-testid="timeline-vertical">
        {onLanes && (
          <LaneControls
            lanes={lanes}
            names={r.data?.lanes.map((l) => l.name) ?? []}
            onLanes={onLanes}
            removable={removable}
          />
        )}
        <div className="tl-filters" role="group" aria-label="Show or hide by track">
          {shown.tracks
            .filter((t) => t.colour !== null)
            .map((t) => (
              <TrackChip key={t.key} track={t} on={!hide.has(t.key)} onToggle={() => toggle('hide', t.key)} />
            ))}
          {anyHidden && (
            <button
              type="button"
              className="small link-button"
              onClick={() => setFilters({ hide: [], hideLanes: [] })}
            >
              Show all
            </button>
          )}
        </div>
        {several && (
          <div className="tl-filters" role="group" aria-label="Show or hide by lane">
            {built.lanes.map((l, i) => (
              <button
                key={l.param}
                type="button"
                className="tl-filter tl-filter-lane"
                aria-pressed={!hideLanes.has(l.param)}
                onClick={() => toggle('hideLanes', l.param)}
              >
                <span className="tl-lane-tag" aria-hidden="true">
                  {i + 1}
                </span>{' '}
                {l.name}
              </button>
            ))}
          </div>
        )}
        {ranged && (
          <p className="tl-range-shown small-text" data-testid="timeline-vertical-range">
            {ranged}
            {onShowAll && (
              <>
                {' '}
                <button type="button" className="small link-button" onClick={onShowAll}>
                  Show everything
                </button>
              </>
            )}
          </p>
        )}
        {laneNotes}
        <p className="muted small-text" aria-live="polite" data-testid="timeline-vertical-count">
          {items === 1 ? '1 item' : `${items.toLocaleString('en-GB')} items`}
          {undated ? `, and ${undated.toLocaleString('en-GB')} undated` : ''}
          {anyHidden ? ' shown' : ''}
        </p>
        {virtual ? (
          <VirtualLine
            virtualTop={virtualTop}
            entries={shown.entries}
            render={(e) => (
              <EntryView
                e={e}
                cal={cal}
                tracks={built.tracks}
                lanes={several ? built.lanes : null}
                embedded={embedded}
                open={open === e.key}
                onOpen={(o) => setOpen(o ? e.key : null)}
              />
            )}
            label={label}
          />
        ) : (
          <ol className="tl-line" aria-label={label}>
            {shown.entries.map((e) => (
              <EntryView
                key={e.key}
                e={e}
                cal={cal}
                tracks={built.tracks}
                lanes={several ? built.lanes : null}
                embedded={embedded}
                open={open === e.key}
                onOpen={(o) => setOpen(o ? e.key : null)}
              />
            ))}
          </ol>
        )}
        {shown.undated.length > 0 && (
          <UndatedSection undated={shown.undated} tracks={built.tracks} embedded={embedded} />
        )}
        {data?.lanes.map(
          (lane, li) =>
            !hideLanes.has(lane.param) &&
            lane.rows.map(
              (row) =>
                row.undatedNext && (
                  <div className="tl-undated-more" key={lane.param + row.id}>
                    <span aria-live="polite">
                      {lane.name} · {row.label} · {row.undated.length} of {row.undatedTotal} undated
                      loaded{' '}
                    </span>
                    <button
                      type="button"
                      className="small"
                      disabled={busy}
                      onClick={() => void append(li, row.id, row.undatedNext!)}
                    >
                      Show more undated
                    </button>
                  </div>
                ),
            ),
        )}
        {problem && <p role="alert">{problem}</p>}
        {!items && !shown.undated.length && (
          <Empty>
            Nothing to show{anyHidden ? ' with these filters' : ''}
            {ranged ? `${anyHidden ? ' and' : ''} in this range` : ''}.
          </Empty>
        )}
      </div>
    </EditContext.Provider>
  );
}

/** The Timelines page's lanes: each removed, the whole wiki's narrowed (the chart's lane headers, for the list). */
function LaneControls({
  lanes,
  names,
  onLanes,
  removable,
}: {
  lanes: readonly LaneSpec[];
  names: readonly string[];
  onLanes: (lanes: LaneSpec[]) => void;
  removable: boolean;
}) {
  const change = (i: number, l: LaneSpec | null) => {
    const next = [...lanes];
    if (l) next[i] = l;
    else next.splice(i, 1);
    onLanes(next);
  };
  if (!removable && !lanes.some((l) => l.kind === 'all')) return null;
  return (
    <ul className="plain-list tl-lane-controls" aria-label="The lanes">
      {lanes.map((l, i) => (
        <li key={`${i}:${laneParam(l)}`} className="tl-lane-head">
          <span className="small-heading">
            {lanes.length > 1 && (
              <span className="tl-lane-tag" aria-hidden="true">
                {i + 1}
              </span>
            )}{' '}
            {names[i] ?? laneParam(l)}
          </span>
          {l.kind === 'all' && <NarrowAll spec={l} onChange={(x) => change(i, x)} />}
          {removable && (
            <button
              type="button"
              className="small link-button"
              onClick={() => change(i, null)}
              aria-label={`Remove the lane ${names[i] ?? laneParam(l)}`}
            >
              Remove
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A filter chip: its track's name, colour and count. */
function TrackChip({ track, on, onToggle }: { track: Track; on: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="tl-filter" aria-pressed={on} onClick={onToggle}>
      <Chip track={track} /> <span className="tl-filter-count">{track.count.toLocaleString('en-GB')}</span>
    </button>
  );
}

/** A track's chip: a category in its colour (its text black or white, whichever reads), a fact's kind outlined. */
function Chip({ track }: { track: Pick<Track, 'label' | 'colour'> }) {
  if (!track.colour) return <span className="tl-chip tl-chip-kind">{track.label}</span>;
  const { text } = checkColour(track.colour);
  return (
    <span className="tl-chip" style={{ background: track.colour, color: text, borderColor: track.colour }}>
      {track.label}
    </span>
  );
}

function trackOf(tracks: readonly Track[], key: string): Pick<Track, 'label' | 'colour'> {
  return tracks.find((t) => t.key === key) ?? { label: key.slice(2) || UNCATEGORISED.name, colour: null };
}

// ------------------------------------------------------------------------------------------------- an entry

const dividerId = (key: string) => `tl-${key.replace(/[^A-Za-z0-9_-]+/g, '-')}`;

function EntryView({
  e,
  cal,
  tracks,
  lanes,
  embedded,
  open,
  onOpen,
}: {
  e: Entry;
  cal: WikiCalendar;
  tracks: readonly Track[];
  lanes: { param: string; name: string }[] | null;
  embedded: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  if (e.kind !== 'item') {
    // Marked for the contents column (never in a document's own: a block's dividers are not the page's sections).
    const marked = embedded
      ? {}
      : { id: dividerId(e.key), 'data-toc-level': e.kind === 'age' ? '1' : '2', 'data-toc-label': e.label };
    return (
      <li className={`tl-divider tl-divider-${e.kind}`}>
        <h3 className="tl-divider-label" {...marked}>
          {lanes && e.lane >= 0 && (
            <span className="tl-lane-tag" title={lanes[e.lane]!.name}>
              <span aria-hidden="true">{e.lane + 1}</span>
              <span className="offscreen">{lanes[e.lane]!.name}: </span>
            </span>
          )}{' '}
          {e.label}
        </h3>
      </li>
    );
  }
  const m = e.mark;
  const s = m.shape;
  const faded = s.kind === 'approximate' || m.truth === 'possibly';
  const margin = marginOf(cal, e);
  const lasted = lastedWords(cal, s);
  const gap = e.order ? { words: e.order, days: null } : gapOf(cal, e.since, e.place);
  return (
    <li
      className={['tl-item', `tl-at-${s.kind}`, faded ? 'tl-faded' : ''].filter(Boolean).join(' ')}
      data-live-row={e.key}
      data-track={e.track}
    >
      <div className="tl-when">
        {margin && <span className="tl-when-date">{margin}</span>}
        {gap && <span className="tl-gap">{gap.words}</span>}
        {gap?.days != null && <span className="tl-gap-days">{daysWords(gap.days)}</span>}
      </div>
      <span className={`tl-marker tl-marker-${s.kind}`} aria-hidden="true" />
      <div className="tl-card">
        <div className="tl-card-head">
          <Chip track={trackOf(tracks, e.track)} />
          {lanes && (
            <span className="tl-lane-of small-text">
              {e.lanes.map((i) => (
                <span key={i} className="tl-lane-tag" title={lanes[i]!.name}>
                  <span aria-hidden="true">{i + 1}</span>
                  <span className="offscreen">in the lane {lanes[i]!.name}</span>
                </span>
              ))}
            </span>
          )}
          <div className="tl-card-title">{m.href ? <WLink href={m.href}>{m.label}</WLink> : m.label}</div>
          <button
            type="button"
            className="tl-more"
            aria-expanded={open}
            aria-label={`More about ${m.label}`}
            onClick={() => onOpen(!open)}
          >
            ⋮
          </button>
        </div>
        <div className="tl-card-date small-text">
          {m.date} <span className="muted">({m.precision})</span>
          {lasted && <span className="muted"> · {lasted}</span>}
          <Truth truth={m.truth} {...(m.reason ? { reason: m.reason } : {})} />
          {m.canon === 'deduction' && <span className="muted"> · a deduction</span>}
          {asWords(e.as).map((w) => (
            <span key={w} className="muted">
              {' '}
              · {w}
            </span>
          ))}
        </div>
        {open && <ItemPanel mark={m} onClose={() => onOpen(false)} embedded={embedded} />}
      </div>
    </li>
  );
}

/**
 * DASH-9: the role and side a card gives: those of the lane shown, or, with several, each shown lane's with its name
 * (“Kael Dorn as defender, on the side of the Ward”).
 */
export function asWords(as: readonly As[]): string[] {
  const one = (x: As) =>
    [x.role ? `as ${x.role}` : '', x.side ? `on the side of ${x.side}` : ''].filter(Boolean);
  if (as.length === 1) return one(as[0]!);
  return as.map((x) => `${x.name} ${one(x).join(', ')}`);
}

/** The margin's date: at the precision it is known to; an approximate one “c.”; a bounded one its years. */
function marginOf(cal: WikiCalendar, e: Item): string {
  if (e.place) return marginDate(cal, e.place);
  const s = e.mark.shape;
  const year = (p: number) => {
    try {
      return cal.format(p, 1);
    } catch {
      return '';
    }
  };
  if (s.kind === 'approximate') return `c. ${year(s.centre.lo)}`;
  if (s.kind === 'span' && s.lead && s.from) return `by ${year(s.from.lo)}`;
  if (s.kind === 'bounded') {
    const a = year(s.lo);
    const b = year(s.hi - 1);
    return a === b ? a : `${a} – ${b}`;
  }
  return '';
}

/** ⋮: the item's panel (the owner edits its date there) and “Add to timeline”. */
function ItemPanel({ mark, onClose, embedded }: { mark: Mark; onClose: () => void; embedded: boolean }) {
  return (
    <div className="tl-item-panel">
      <MarkPanel mark={mark} onClose={onClose} />
      {!embedded && mark.moves && mark.entity && <DayMoves mark={mark} onClose={onClose} />}
      {/* UI-3: measuring the time between this event and any other. */}
      {mark.kind === 'event' && mark.entity && mark.href && (
        <div className="form-actions">
          <MeasureButton event={{ uid: mark.entity, name: mark.label, href: mark.href }} />
        </div>
      )}
      {!embedded && mark.kind === 'event' && mark.entity && (
        <AddToTimelineLazy entity={mark.entity} name={mark.label} />
      )}
    </div>
  );
}

/** “Add to timeline”, from the chart's chunk (the list is in it too). */
function AddToTimelineLazy({ entity, name }: { entity: string; name: string }) {
  const [C, setC] = useState<null | ((p: { entity: string; name: string }) => ReactNode)>(null);
  useEffect(() => {
    let live = true;
    void import('./timeline').then((m) => live && setC(() => m.AddToTimeline));
    return () => {
      live = false;
    };
  }, []);
  return C ? <C entity={entity} name={name} /> : null;
}

function DayMoves({ mark, onClose }: { mark: Mark; onClose: () => void }) {
  const api = useProjectApi();
  const { writable, saved } = useEdit();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!writable) return null;
  const move = async (direction: 'earlier' | 'later') => {
    setBusy(true);
    try {
      const result = await api.post<Saved>('/wiki/edit/timeline/move', {
        event: mark.entity,
        direction,
        neighbour: mark.moves?.[direction],
      });
      saved(result);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="form-actions">
      {(['earlier', 'later'] as const).map((direction) => (
        <button
          type="button"
          className="small"
          key={direction}
          disabled={busy || !mark.moves?.[direction]}
          onClick={() => void move(direction)}
        >
          Move {direction} in the day
        </button>
      ))}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- long lists

/**
 * Only the entries near the screen, each at its place in the line's full height (so the page scrolls as if all were
 * there); the dividers are always drawn, so the contents column lists them and takes the reader to them.
 */
function VirtualLine({
  virtualTop,
  entries,
  render,
  label,
}: {
  virtualTop: { current: ((id: string) => number | undefined) | null };
  entries: Entry[];
  render: (e: Entry) => ReactNode;
  label: string;
}) {
  const box = useRef<HTMLOListElement>(null);
  const [heights] = useState(() => new Map<string, number>());
  const [version, setVersion] = useState(0);
  const adjustment = useRef(0);
  const tops = useMemo(() => {
    const out: number[] = [];
    let y = 0;
    for (const e of entries) {
      out.push(y);
      y += heights.get(e.key) ?? (e.kind === 'item' ? ITEM_H : DIVIDER_H);
    }
    out.push(y);
    return out;
  }, [entries, heights, version]);
  // An off-screen item has no DOM node yet. Place the window using the
  // measured prefix heights, then let the usual row measurement refine it.
  useLayoutEffect(() => {
    virtualTop.current = (id) => {
      const el = box.current;
      const index = entries.findIndex((e) => e.key === id);
      if (!el || index < 0) return;
      return el.getBoundingClientRect().top + tops[index]! * zoom(el);
    };
    return () => {
      virtualTop.current = null;
    };
  }, [entries, tops, virtualTop]);
  const [win, setWin] = useState<[number, number]>([0, 0]);
  // Measure natural (including wrapped and expanded) rows before paint and again
  // after fonts, zoom or width change. Compensate only for changes above the
  // first visible row, after the new total height has reached the DOM.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (adjustment.current) {
      window.scrollBy(0, adjustment.current);
      adjustment.current = 0;
    }
    const rows = Array.from(el.querySelectorAll<HTMLElement>(':scope > .tl-placed'));
    const measureRows = () => {
      const z = zoom(el);
      const anchor = upper(tops, -el.getBoundingClientRect().top / z) - 1;
      let changed = false;
      for (const row of rows) {
        const i = Number(row.dataset.row);
        const e = entries[i]!;
        const h = row.getBoundingClientRect().height / z;
        if (!h) continue;
        const delta = h - (heights.get(e.key) ?? (e.kind === 'item' ? ITEM_H : DIVIDER_H));
        if (Math.abs(delta) < 0.01) continue;
        heights.set(e.key, h);
        if (i < anchor) adjustment.current += delta * z;
        changed = true;
      }
      if (changed) setVersion((v) => v + 1);
    };
    measureRows();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(measureRows);
    rows.forEach((row) => observer.observe(row, { box: 'border-box' }));
    return () => observer.disconnect();
  }, [entries, heights, tops, win]);
  useLayoutEffect(() => {
    const measure = () => {
      const el = box.current;
      if (!el) return;
      const top = -el.getBoundingClientRect().top / zoom(el) - OVERSCAN;
      const bottom = top + (window.innerHeight || 800) / zoom(el) + 2 * OVERSCAN;
      const first = Math.max(0, upper(tops, top) - 1);
      const last = Math.min(entries.length, upper(tops, bottom));
      setWin((w) => (w[0] === first && w[1] === last ? w : [first, last]));
    };
    measure();
    window.addEventListener('scroll', measure, { capture: true, passive: true });
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', measure, { capture: true });
      window.removeEventListener('resize', measure);
    };
  }, [tops, entries.length]);
  return (
    <ol
      ref={box}
      className="tl-line tl-line-virtual"
      aria-label={`${label} (${entries.length.toLocaleString('en-GB')} entries; those near the screen are drawn)`}
      style={{ height: tops[entries.length] }}
      data-testid="timeline-vertical-virtual"
    >
      {entries.map((e, i) =>
        (i >= win[0] && i < win[1]) || e.kind !== 'item' ? (
          <div className="tl-placed" data-row={i} key={e.key} style={{ top: tops[i]! }}>
            {render(e)}
          </div>
        ) : null,
      )}
    </ol>
  );
}

/** The first index whose top is past `y`. */
function upper(tops: readonly number[], y: number): number {
  let lo = 0;
  let hi = tops.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tops[mid]! <= y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function zoom(el: HTMLElement) {
  return (el as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1;
}

// ------------------------------------------------------------------------------------------------- undated

function UndatedSection({
  undated,
  tracks,
  embedded,
}: {
  undated: UndatedItem[];
  tracks: readonly Track[];
  embedded: boolean;
}) {
  return (
    <section className="tl-undated-list" data-testid="timeline-vertical-undated">
      <h3 className="tl-divider-label" {...(embedded ? {} : { id: 'tl-undated', 'data-toc-level': '1' })}>
        Undated
      </h3>
      <ul className="plain-list small-text">
        {undated.map(({ key, u, row, rowKey, track }) => (
          <li key={key} data-live-row={key}>
            <Chip track={trackOf(tracks, track)} />{' '}
            {u.dates?.length ? (
              <>
                {u.href ? <WLink href={u.href}>{u.label}</WLink> : u.label}
                {u.dates.map((d) => (
                  <EditableFact key={d.fact} fact={d.fact} label={d.date}>
                    <span> · {d.date}</span>
                  </EditableFact>
                ))}
              </>
            ) : u.fact ? (
              <EditableFact fact={u.fact} label={u.label}>
                {u.href ? <WLink href={u.href}>{u.label}</WLink> : u.label}
              </EditableFact>
            ) : u.href ? (
              <WLink href={u.href}>{u.label}</WLink>
            ) : (
              u.label
            )}
            <span className="muted">
              {' '}
              · {rowKey === 'events' ? '' : `${row}: `}
              {u.dates?.length ? 'cannot be placed' : u.reason}
            </span>
            {rowKey === 'events' && u.entity && !u.fact && !u.dates?.length && (
              <AddFact
                target={{ entity: u.entity, property: 'date', fixed: true, title: `The date of ${u.label}` }}
                className="inline-add"
              >
                Add its date
              </AddFact>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
