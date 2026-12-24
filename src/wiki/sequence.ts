/** ADR 0153. One graph for the reader, agents, hand moves and live checks. Edges point forwards in
 * time here. Only the later event's "after" fact is stored. Never write a derived date. */
import { spanBounds, isSpan, POS_MAX, POS_MIN, type DateSpec } from './dates.js';
import { WikiError, type WikiStore, type EntityState } from './store.js';
import type { Found } from './checks/findings.js';

export interface EventLink {
  uid: string;
  name: string;
  fact: string;
}

export interface EventLinks {
  after?: EventLink[];
  followedBy?: EventLink[];
}

interface Link {
  earlier: string;
  later: string;
  fact: string;
}

function links(store: WikiStore, single = false) {
  return store.db.prepare<number[], Link & { a: string; b: string }>(
    `SELECT a.uid earlier, b.uid later, f.uid fact, a.display_name a, b.display_name b
     FROM facts f JOIN entities a ON a.id=f.value_entity JOIN entities b ON b.id=f.subject_id
     WHERE f.wiki_id=? AND f.property='after' AND f.deleted=0 AND a.type_key='event' AND b.type_key='event'
       AND a.deleted=0 AND b.deleted=0 ${single ? 'AND (a.id=? OR b.id=?)' : ''} ORDER BY f.id`,
  );
}

export function linksOf(store: WikiStore, wiki: number, uid: string): EventLinks {
  const after: EventLink[] = [],
    followedBy: EventLink[] = [];
  const id = store.entity(uid).id;
  for (const l of links(store, true).all(wiki, id, id)) {
    if (l.earlier === uid) followedBy.push({ uid: l.later, name: l.b, fact: l.fact });
    if (l.later === uid) after.push({ uid: l.earlier, name: l.a, fact: l.fact });
  }
  return { ...(after.length ? { after } : {}), ...(followedBy.length ? { followedBy } : {}) };
}

interface Event extends EventLinks {
  id: number;
  uid: string;
  name: string;
  day: string | null;
  hand: EntityState['dayOrder'];
  // Earliest start, exclusive upper bound on the start, earliest end.
  lo: number;
  hi: number;
  end: number;
  earliest: number;
  latest: number;
  position: number;
  index: number;
  next: Event[];
  previous: Event[];
}

function walk(root: Event, direction: 'next' | 'previous') {
  const seen = new Set<Event>();
  const stack = [...root[direction]];
  while (stack.length) {
    const e = stack.pop()!;
    if (seen.has(e)) continue;
    seen.add(e);
    stack.push(...e[direction]);
  }
  return seen;
}

/** Iterative depth-first finishing order. Reversing the edges then gives the strongly connected
 * components, including self-links. A bad cycle need not suppress good links into or out of it. */
function finishing(events: Iterable<Event>) {
  const seen = new Set<Event>(),
    out: Event[] = [];
  for (const e of events) {
    if (seen.has(e)) continue;
    const stack = [{ e, i: 0 }];
    seen.add(e);
    while (stack.length) {
      const top = stack.at(-1)!;
      const child = top.e.next[top.i++];
      if (!child) {
        out.push(top.e);
        stack.pop();
      } else if (!seen.has(child)) {
        seen.add(child);
        stack.push({ e: child, i: 0 });
      }
    }
  }
  return out.reverse();
}

// Reuse the index across lanes, chart pans and pages. Never cache a revision preview:
// rolled-back changes count towards SQLite's total_changes too.
const cached = new WeakMap<
  WikiStore,
  { wiki: number; changes: number; value: ReturnType<typeof buildSequence> }
>();
export function eventSequence(store: WikiStore, wiki: number) {
  if (store.db.inTransaction) return buildSequence(store, wiki);
  const { changes } = store.db.prepare<[], { changes: number }>('SELECT total_changes() AS changes').get()!;
  const old = cached.get(store);
  if (old?.wiki === wiki && old.changes === changes) return old.value;
  const value = buildSequence(store, wiki);
  cached.set(store, { wiki, changes, value });
  return value;
}

function buildSequence(store: WikiStore, wiki: number) {
  const events = new Map<string, Event>();
  const days = new Map<string, Event[]>();
  const found: Found[] = [];
  const cal = store.calendar(wiki);
  const rows = store.db
    .prepare<
      [number],
      {
        id: number;
        uid: string;
        name: string;
        handDay: string | null;
        rank: number | null;
        spec: string | null;
        lo: number | null;
        hi: number | null;
      }
    >(
      `SELECT e.id,e.uid,e.display_name name,h.day handDay,h.rank,d.value_date spec,d.value_lo lo,d.value_hi hi
    FROM entities e LEFT JOIN event_day_order h ON h.event_id=e.id LEFT JOIN facts d ON d.subject_id=e.id AND d.property='date' AND d.deleted=0 AND d.date_problem IS NULL
    WHERE e.wiki_id=? AND e.type_key='event' AND e.deleted=0 ORDER BY e.id,d.id`,
    )
    .all(wiki);
  const disputed = new Set<string>();
  for (const r of rows) {
    if (events.has(r.uid)) {
      disputed.add(r.uid);
      continue;
    }
    const spec = r.spec ? (JSON.parse(r.spec) as DateSpec) : null;
    const start = isSpan(spec) ? spec.from : spec;
    const day =
      start?.kind === 'exact' && r.lo !== null ? JSON.stringify([start.year, start.month, start.day]) : null;
    const lo = r.lo ?? POS_MIN;
    const bounds = isSpan(spec) ? spanBounds(cal, spec) : null;
    const hi = bounds?.start.hi ?? r.hi ?? POS_MAX;
    const end = bounds?.through.lo ?? lo;
    events.set(r.uid, {
      id: r.id,
      uid: r.uid,
      name: r.name,
      day,
      lo,
      hi,
      end,
      earliest: lo,
      latest: hi,
      position: lo,
      index: r.id,
      hand: r.handDay && r.rank ? { day: r.handDay, rank: r.rank } : undefined,
      next: [],
      previous: [],
    });
  }
  // Keep separate, competing claims at their own dates. Never choose one for a hand move.
  for (const uid of disputed) {
    const e = events.get(uid)!;
    e.day = null;
    e.position = e.lo = e.end = POS_MIN;
    e.hi = POS_MAX;
  }
  for (const e of events.values())
    if (e.day) {
      if (!days.has(e.day)) days.set(e.day, []);
      days.get(e.day)!.push(e);
    }
  const edges = links(store).all(wiki);
  function connect(a: Event, b: Event) {
    a.next.push(b);
    b.previous.push(a);
  }
  for (const l of edges) {
    const a = events.get(l.earlier)!,
      b = events.get(l.later)!;
    (a.followedBy ??= []).push({ uid: b.uid, name: b.name, fact: l.fact });
    (b.after ??= []).push({ uid: a.uid, name: a.name, fact: l.fact });
    connect(a, b);
  }
  function report(e: Event, key: string, text: string, ls: Link[]) {
    found.push({
      kind: 'sequence',
      key: 'sequence:' + key,
      entity: e.id,
      item: null,
      text,
      details: {
        events: [...new Set([e.uid, ...ls.flatMap((l) => [l.earlier, l.later])])],
        links: ls.map((l) => l.fact),
      },
    });
  }
  const component = new Map<Event, Event>();
  for (const root of finishing(events.values())) {
    if (component.has(root)) continue;
    const stack = [root];
    while (stack.length) {
      const e = stack.pop()!;
      if (component.has(e)) continue;
      component.set(e, root);
      stack.push(...e.previous);
    }
  }
  const cycles = new Map<Event, Link[]>();
  const words = (l: Link) =>
    `“${events.get(l.later)!.name}” after “${events.get(l.earlier)!.name}” (${l.fact})`;
  for (const e of events.values()) {
    e.next = [];
    e.previous = [];
  }
  for (const l of edges) {
    const a = events.get(l.earlier)!,
      b = events.get(l.later)!;
    const root = component.get(a)!;
    const cycle = root === component.get(b);
    if (cycle) {
      if (!cycles.has(root)) cycles.set(root, []);
      cycles.get(root)!.push(l);
    }
    if (a.end >= b.hi)
      report(b, l.fact, `The dates disagree with ${words(l)}. The earlier event ends too late.`, [l]);
    else if (!cycle) connect(a, b);
  }
  for (const [e, ls] of cycles)
    report(
      e,
      'cycle:' +
        ls
          .map((l) => l.fact)
          .sort()
          .join(','),
      `Cycle of links: ${ls.map(words).join(', ')}.`,
      ls,
    );

  // Propagate only a lower bound for sorting. It must stay inside the later event's start
  // interval. This also catches a contradiction through a chain of overlapping ranges.
  const topo = finishing(events.values());
  for (const e of topo) {
    for (const a of [...e.previous]) {
      const bound = Math.max(a.position, a.end);
      if (bound >= e.hi) {
        e.previous = e.previous.filter((p) => p !== a);
        a.next = a.next.filter((p) => p !== e);
        const chain = walk(a, 'previous');
        chain.add(a);
        const ls = edges.filter(
          (l) => chain.has(events.get(l.earlier)!) && (l.later === e.uid || chain.has(events.get(l.later)!)),
        );
        report(
          e,
          'chain:' + a.uid + ':' + e.uid,
          `The dates disagree with the chain ${ls.map(words).join(', ')}.`,
          ls,
        );
      } else e.position = Math.max(e.position, bound);
    }
  }

  // A day-only event can follow a timed one on the same day. Keep the bounds
  // without hand ranks for validating a replacement order, including constraints
  // from successors outside the day. A new link takes priority over an old rank.
  for (const e of [...topo].reverse()) {
    e.earliest = e.position;
    e.latest = e.hi;
    for (const b of e.next) e.latest = Math.min(e.latest, b.latest);
  }
  for (const group of days.values()) {
    const ranked = group.filter((e) => e.hand?.day === e.day).sort((a, b) => a.hand!.rank - b.hand!.rank);
    let floor = POS_MIN;
    for (const e of ranked) {
      floor = Math.max(floor, e.earliest);
      if (floor < e.latest) e.position = floor;
    }
  }
  for (const e of topo) for (const b of e.next) b.position = Math.max(b.position, e.position);

  // Within a tied position only a predecessor-free event may go next. Prefer the
  // owner's rank, then the permanent recording order. No pairwise date graph.
  const rank = (e: Event) => (e.hand?.day === e.day ? e.hand.rank : Infinity);
  const compare = (a: Event, b: Event) => a.position - b.position || rank(a) - rank(b) || a.id - b.id;
  const ordered = [...events.values()].sort(compare);
  const waiting = new Map<Event, number>();
  for (const e of ordered) waiting.set(e, e.previous.filter((a) => a.position === e.position).length);
  let index = 0;
  for (let i = 0; i < ordered.length;) {
    let j = i + 1;
    while (j < ordered.length && ordered[j]!.position === ordered[i]!.position) j++;
    const ready = ordered
      .slice(i, j)
      .filter((e) => !waiting.get(e))
      .reverse();
    while (ready.length) {
      const e = ready.pop()!;
      e.index = ++index;
      for (const b of e.next)
        if (b.position === e.position) {
          waiting.set(b, waiting.get(b)! - 1);
          if (!waiting.get(b)) {
            ready.push(b);
            ready.sort((x, y) => compare(y, x));
          }
        }
    }
    i = j;
  }
  for (const group of days.values()) group.sort((a, b) => a.index - b.index);
  // FB-129: a span that starts no later than another event and ends no earlier holds it. Neither
  // comes before the other, so no link could agree with the dates. `end` is the span's through
  // bound, never `hi`, which bounds only its start. A single-day event holds nothing.
  const holds = (x: Event, y: Event) => x.end > x.lo && x.lo <= y.lo && x.end >= y.end;
  const clear: Event[] = [];
  for (const e of events.values())
    if (e.hand) {
      const group = e.day ? days.get(e.day)! : [];
      const before = walk(e, 'previous'),
        after = walk(e, 'next');
      const placed = (x: Event) => x === e || before.has(x) || after.has(x) || x.hi <= e.lo || e.hi <= x.lo;
      if (e.hand.day !== e.day || group.every(placed)) clear.push(e);
      // Held or holding needs no link, but only the owner's rank places the two, so keep it.
      else if (!group.every((x) => placed(x) || holds(x, e) || holds(e, x)))
        report(e, 'hand:' + e.uid, `“${e.name}” ordered by hand: record before-and-after links.`, []);
    }

  const neighbours = new Map<string, { earlier?: string; later?: string }>();
  for (const group of days.values()) {
    if (group.length < 2) continue;
    for (const [i, e] of group.entries()) {
      const a = group[i - 1],
        b = group[i + 1];
      neighbours.set(e.uid, {
        ...(a && a.latest > e.earliest && !walk(e, 'previous').has(a) ? { earlier: a.uid } : {}),
        ...(b && e.latest > b.earliest && !walk(b, 'previous').has(e) ? { later: b.uid } : {}),
      });
    }
  }
  function info(uid: string): EventLinks & {
    sequence: number;
    sequencePos?: number;
    moves?: { earlier?: string; later?: string };
    knownAfter?: string[];
    byHand?: boolean;
  } {
    const e = events.get(uid)!;
    const group = e.day ? days.get(e.day)! : [];
    const known =
      group.length > 1 && e.previous.length
        ? [...walk(e, 'previous')].filter((p) => p.day === e.day).map((p) => p.uid)
        : [];
    return {
      ...(e.after ? { after: e.after } : {}),
      ...(e.followedBy ? { followedBy: e.followedBy } : {}),
      ...(!disputed.has(uid) && e.lo !== POS_MIN
        ? { sequencePos: e.position, sequence: e.index }
        : { sequence: e.id }),
      ...(group.length > 1 ? { moves: neighbours.get(uid)! } : {}),
      ...(rank(e) !== Infinity ? { byHand: true } : {}),
      ...(known.length ? { knownAfter: known } : {}),
    };
  }
  return { events, days, found, clear, info };
}

export function orderDay(store: WikiStore, wiki: number, rev: number, uids: string[]) {
  const { events, days } = eventSequence(store, wiki);
  const day = events.get(uids[0]!)?.day;
  if (
    !day ||
    days.get(day)?.length !== uids.length ||
    new Set(uids).size !== uids.length ||
    uids.some((u) => events.get(u)?.day !== day)
  )
    throw new WikiError('INVALID', 'Name every event on one exact day once, earliest first.');
  const seen = new Set<Event>();
  let floor = POS_MIN;
  for (const uid of uids) {
    const e = events.get(uid)!;
    floor = Math.max(floor, e.earliest);
    if (floor >= e.latest || [...walk(e, 'next')].some((x) => seen.has(x)))
      throw new WikiError('INVALID', 'That order disagrees with the dates or before-and-after links.');
    seen.add(e);
  }
  for (const [i, uid] of uids.entries()) {
    const e = store.entity(uid);
    const state = store.entityState(e);
    if (state.dayOrder?.day !== day || state.dayOrder.rank !== i + 1)
      store.writeEntity(wiki, rev, e.id, { ...state, dayOrder: { day, rank: i + 1 } });
  }
}
