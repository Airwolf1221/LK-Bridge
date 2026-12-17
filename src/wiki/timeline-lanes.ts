/**
 * W5b.1 (ADR 0140): a timeline's lanes as data, and as they are written in a page address. Pure: no database, no zod,
 * so the reader shares it with the server.
 *
 * A lane is one of:
 * - `entity`: an entity found by uid or any name (a person shows each of its lives as a band; a single life, a
 *   relationship or a polity is an entity too);
 * - `collection`: a collection, one row per member;
 * - `query`: a saved query (Browse's filters), its members as of the reader's date;
 * - `all`: the whole wiki's dated events, narrowed by participant type, participant or words.
 *
 * `rows` switches rows on or off against the lane's defaults (by row key: `events`, `life`, a field's key, `in:<field>`
 * for the facts that name it, `relationships`).
 *
 * In an address each lane is one `lane` parameter: `e:<uid>`, `c:<uid>`, `q:<filters as a query string>`,
 * `all` or `all:<filters as a query string>`, followed, where rows are switched, by `~` and the switches
 * (`~+allegiance,-events`).
 */

export interface LaneQuery {
  readonly type?: string | undefined;
  readonly species?: string | undefined;
  readonly culture?: string | undefined;
  readonly lifeState?: string | undefined;
  readonly memberOf?: string | undefined;
  readonly hideStubs?: boolean | undefined;
  readonly text?: string | undefined;
}

export type RowSwitches = Readonly<Record<string, boolean>>;

export type LaneSpec =
  | { readonly kind: 'entity'; readonly entity: string; readonly rows?: RowSwitches | undefined }
  | { readonly kind: 'collection'; readonly collection: string; readonly rows?: RowSwitches | undefined }
  | { readonly kind: 'query'; readonly query: LaneQuery; readonly rows?: RowSwitches | undefined }
  | {
      readonly kind: 'all';
      /** Events with a participant of this type. */
      readonly type?: string | undefined;
      /** Events this entity (or one of its lives) took part in. */
      readonly participant?: string | undefined;
      /** Words in the event's name. */
      readonly text?: string | undefined;
    };

const QUERY_KEYS = ['type', 'species', 'culture', 'lifeState', 'memberOf', 'text'] as const;

function switches(rows: RowSwitches | undefined): string {
  if (!rows) return '';
  const parts = Object.entries(rows).map(([k, on]) => `${on ? '+' : '-'}${k}`);
  return parts.length ? `~${parts.join(',')}` : '';
}

function readSwitches(s: string | undefined): RowSwitches | undefined {
  if (!s) return undefined;
  const out: Record<string, boolean> = {};
  for (const p of s.split(',')) {
    const m = /^([+-])([a-z_:]+)$/.exec(p.trim());
    if (m) out[m[2]!] = m[1] === '+';
  }
  return Object.keys(out).length ? out : undefined;
}

/** A lane as an address parameter. */
export function laneParam(l: LaneSpec): string {
  switch (l.kind) {
    case 'entity':
      return `e:${l.entity}${switches(l.rows)}`;
    case 'collection':
      return `c:${l.collection}${switches(l.rows)}`;
    case 'query': {
      const q = new URLSearchParams();
      for (const k of QUERY_KEYS) {
        const v = l.query[k];
        if (v) q.set(k, v);
      }
      if (l.query.hideStubs) q.set('hideStubs', '1');
      return `q:${q.toString()}${switches(l.rows)}`;
    }
    case 'all': {
      const q = new URLSearchParams();
      if (l.type) q.set('type', l.type);
      if (l.participant) q.set('participant', l.participant);
      if (l.text) q.set('text', l.text);
      const s = q.toString();
      return s ? `all:${s}` : 'all';
    }
  }
}

/** A lane from an address parameter, or null when it is not one. */
export function laneFromParam(raw: string): LaneSpec | null {
  const s = raw.trim();
  if (s === 'all') return { kind: 'all' };
  const cut = s.lastIndexOf('~');
  const body = cut > 1 ? s.slice(0, cut) : s;
  const rows = cut > 1 ? readSwitches(s.slice(cut + 1)) : undefined;
  const m = /^(e|c|q|all):(.*)$/s.exec(body);
  if (!m) return null;
  const v = m[2]!;
  switch (m[1]) {
    case 'e':
      return v.trim() ? { kind: 'entity', entity: v.trim(), ...(rows ? { rows } : {}) } : null;
    case 'c':
      return v.trim() ? { kind: 'collection', collection: v.trim(), ...(rows ? { rows } : {}) } : null;
    case 'q': {
      const q = new URLSearchParams(v);
      const query: Record<string, string | boolean> = {};
      for (const k of QUERY_KEYS) {
        const x = q.get(k)?.trim();
        if (x) query[k] = x;
      }
      if (q.get('hideStubs') === '1') query.hideStubs = true;
      return { kind: 'query', query, ...(rows ? { rows } : {}) };
    }
    default: {
      const q = new URLSearchParams(body.slice(4));
      const type = q.get('type')?.trim();
      const participant = q.get('participant')?.trim();
      const text = q.get('text')?.trim();
      return {
        kind: 'all',
        ...(type ? { type } : {}),
        ...(participant ? { participant } : {}),
        ...(text ? { text } : {}),
      };
    }
  }
}

/** What a timeline's page address keeps: its lanes, its range and the reader's date (each as written). */
export interface TimelineAddress {
  readonly lanes: readonly LaneSpec[];
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly asOf?: string | undefined;
}

/**
 * A timeline's address as a query string: `lane=e:e_…&lane=all&from=5A 800&to=5A 931&asOf=Isar 5A 910` (the as-of date is
 * the reader's own `asOf`, carried from page to page).
 */
export function timelineSearch(a: TimelineAddress): string {
  const q = new URLSearchParams();
  for (const l of a.lanes) q.append('lane', laneParam(l));
  if (a.from) q.set('from', a.from);
  if (a.to) q.set('to', a.to);
  if (a.asOf) q.set('asOf', a.asOf);
  return q.toString();
}

/** A timeline's address read back (lanes it cannot read are left out). */
export function readTimelineSearch(search: string | URLSearchParams): TimelineAddress {
  const q = typeof search === 'string' ? new URLSearchParams(search) : search;
  const lanes = q
    .getAll('lane')
    .map(laneFromParam)
    .filter((l): l is LaneSpec => l !== null);
  const from = q.get('from') ?? undefined;
  const to = q.get('to') ?? undefined;
  const asOf = q.get('asOf') ?? undefined;
  return { lanes, ...(from ? { from } : {}), ...(to ? { to } : {}), ...(asOf ? { asOf } : {}) };
}
