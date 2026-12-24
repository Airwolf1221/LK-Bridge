/**
 * W4a (ADR 0119): the reading view's shared parts: the shapes of `/api/admin/wiki/read/…`, the reader's own address
 * parameters (`wiki` and `asOf`, carried from page to page so a shared link keeps them), links that keep them, and how a
 * fact's truth is said.
 */
import type { NameKind } from '../../../src/wiki/name-kind';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent, ReactNode } from 'react';
import { createContext, useCallback, useContext, useEffect, useId, useState } from 'react';
import { BASE, useRoute } from '../router';
import { useScopedApi } from '../project';
import type { Resource } from '../hooks';

export interface ReaderDate {
  text: string;
  present: boolean;
  presentText: string | null;
}

export interface ReaderFact {
  fact: string;
  property: string;
  label: string;
  value: string;
  entity?: { uid: string; href: string; type: string };
  truth: string;
  reason?: string;
  status?: string;
  /** Only the dates it has (the server leaves out "unknown"). */
  start: string | null;
  end: string | null;
  note?: string;
  /** Imported without dates: the list says so once. */
  importedUndated?: true;
}

export interface EntityPageData {
  slug: string;
  date: ReaderDate;
  arrival: {
    uid: string;
    /** R1.1 (ADR 0151): the address named this life of the person's page (the reader rewrites it to `?life=`). */
    life?: string;
    via?: {
      kind: 'former' | 'address' | 'folded' | 'merged' | 'deleted';
      words: string;
      formerly?: string;
      from?: string;
    };
  };
  uid: string;
  address: string;
  href: string;
  type: string;
  typeLabel: string;
  /** W4f (ADR 0135): the pronouns the page speaks of it with (a person's recorded ones, else they/their; else it/its). */
  pronouns?: {
    value: string | null;
    subject: string;
    object: string;
    possessive: string;
    has: 'has' | 'have';
  };
  name: { name: string; truth: string; reason?: string };
  /** W4d.1: its present name, when the page's date finds it under another. */
  nameSource?: { fact: string; record: string; start: string | null; end: string | null };
  presentName?: string | null;
  otherNames: { name: string; truth: string; reason?: string }[];
  /** W4c.2: each with its name fact, to edit. */
  names: {
    name: string;
    start: string | null;
    end: string | null;
    current: boolean;
    truth?: string;
    reason?: string;
    mismatch?: string;
    fact?: string;
    nameKind?: NameKind;
    retrospective?: boolean;
    /** W4f (ADR 0135, FB-028): in an order of names, the name it came after. */
    after?: string;
    /** W4f: among names in an order, one with neither a date nor a place in it. */
    alsoKnownAs?: boolean;
  }[];
  person: { uid: string; name: string; href: string } | null;
  identity: ReaderFact[];
  lives: {
    uid: string;
    ordinal: number;
    name: string;
    href: string;
    /** R1.1: its own address, for `?life=`. */
    address: string;
    /** R1.1: its dates in words ("5A 880 – 5A 905"), or null. */
    dates: string | null;
    current: boolean;
    history?: EntityPageData['names'];
    names: { name: string; truth: string; reason?: string }[];
    facts: ReaderFact[];
  }[];
  /** R1.1 (ADR 0151): the open life of a person with lives, and its names. */
  openLife: {
    uid: string;
    address: string;
    name: string;
    chosen: boolean;
    names: EntityPageData['names'];
  } | null;
  missingMap?: true;
  portrait: { uid: string; name: string; src: string; large: string; href: string; chosen?: true } | null;
  stub: boolean;
  /** A LegendKeeper [INDEX] page's document is last, named "LegendKeeper index", `routing`. */
  /** R1.1: `life` marks the open life's own documents; `chars`, its text's length (prefetch stays under a limit). */
  documents: {
    uid: string;
    name: string;
    slug: string;
    scope: string[];
    routing: boolean;
    life?: true;
    chars: number;
    /** R2.1 (ADR 0152): its version, its entity (whose order it follows), and the addresses of its earlier names. */
    version: number;
    entity: string;
    formerSlugs: string[];
  }[];
  /** R2.1: each document-holding entity's order on this page. */
  documentOrder: Record<string, 'automatic' | 'manual'>;
  /**
   * R2.2 (ADR 0152, part 6): the descriptions at the top: the page entity's, then the open life's; each there even
   * without words (`document` null before one is made), so the owner can add one.
   */
  descriptions?: {
    entity: string;
    name: string;
    life?: true;
    document: string | null;
    version: number;
    text: string;
  }[];
  generated: {
    key:
      | 'life'
      | 'relationships'
      | 'timeline'
      | 'questions'
      | 'mentions'
      | 'holders'
      | 'gallery'
      | 'dress'
      | 'image';
    label: string;
  }[];
  sidebar: {
    belongs: ReaderFact[];
    /** W4c.2: the first step carries its own containment fact, to edit. */
    containedIn: { uid: string; name: string; href: string; truth: string; status?: string; fact?: string }[];
    links: {
      rel: string;
      direction: 'outgoing' | 'incoming';
      name: string;
      href: string;
      type?: string;
      document?: string;
      /** W4c.2: an outgoing link's own key, to remove it. */
      link?: { rel: 'depends_on' | 'related'; to?: string; document?: string };
    }[];
    tags: string[];
    workstreams: { uid: string; title: string }[];
    /** W4g.2 (ADR 0138): an event's or relationship's participants, grouped by side (no side last). */
    participants?: {
      side: { name: string; href?: string } | null;
      participants: {
        fact: string;
        uid: string;
        name: string;
        href: string;
        role: string | null;
        truth: string;
        reason?: string;
      }[];
    }[];
    facts: ReaderFact[];
  };
}

export interface Ambiguity {
  date: ReaderDate;
  ambiguous: {
    ref: string;
    choices: { uid: string; name: string; type: string; address: string; how: string }[];
  };
}

export interface InfoData {
  slug: string;
  /** The wiki's own name (the browser tab names pages with it, W4f). */
  name: string;
  date: ReaderDate;
  documents: number;
  /** W4c.1: whether the owner may edit the wiki here (once it is primary). */
  writable?: boolean;
  /** W4c.1: the entity types, for a stub made from the editor. */
  types?: { key: string; label: string }[];
}

/** W4c.1: the reader's info (the wiki's name, whether it is writable), for the parts deep in a page. */
export const ReaderInfo = createContext<InfoData | undefined>(undefined);
export const useReaderInfo = (): InfoData | undefined => useContext(ReaderInfo);

/**
 * W4f (ADR 0135): names the browser tab after the page: "<what> · <the wiki's own name>", or the wiki's name alone (the
 * reader's home). `undefined` while the page is loading leaves the tab as it is.
 */
export function useTabTitle(what: string | null | undefined): void {
  const wiki = useReaderInfo()?.name;
  useEffect(() => {
    if (!wiki || what === undefined) return;
    document.title = what ? `${what} · ${wiki}` : wiki;
  }, [what, wiki]);
}

// --------------------------------------------------------------------------------------------- the address

/** The reader's own parameters, from the address: as of when. (W4f: there is one wiki; the trial is gone.) */
export function useReaderParams(): { asOf: string | null } {
  const { query } = useRoute();
  return { asOf: query.get('asOf') };
}

/** `?asOf=…` (only what differs from the default), to append to a reader address. */
export function paramsOf(p: { asOf: string | null }, extra: Record<string, string> = {}) {
  const q = new URLSearchParams();
  if (p.asOf) q.set('asOf', p.asOf);
  for (const [k, v] of Object.entries(extra)) if (v !== '') q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** An API path of the reader's, with the date of the address. */
export function useReadApi<T>(
  path: string | null,
  extra: Record<string, string> = {},
  reconnect = true,
): Resource<T> {
  const p = useReaderParams();
  const q = new URLSearchParams(extra);
  if (p.asOf) q.set('asOf', p.asOf);
  const s = q.toString();
  return useScopedApi<T>(
    path === null ? null : `/wiki/read/${path}${s ? `${path.includes('?') ? '&' : '?'}${s}` : ''}`,
    undefined,
    reconnect,
  );
}

/** Splits a server address (`/ui/w/x/y#b_…`) into the router's path and hash. */
export function innerOf(href: string): { path: string; hash: string } {
  const [p, h = ''] = href.split('#');
  const path = (p ?? '').startsWith(BASE) ? (p ?? '').slice(BASE.length) : (p ?? '');
  return { path: path.replace(/\?.*$/, ''), hash: h };
}

/**
 * R1.1 (ADR 0151): how a move within the reader scrolls. `top` (the default, a new page): to the page's top. `keep`: not
 * at all (a tab or life switched in place, whose own rule puts the tab bar in view). `replace` also replaces the
 * address rather than adding to the history (a life's own address rewritten to its person's).
 */
export interface GoOptions {
  readonly scroll?: 'top' | 'keep';
  readonly replace?: boolean;
}

/** Goes to a reader address, keeping the wiki and the date. */
export function useGo(): (href: string, extra?: Record<string, string>, opts?: GoOptions) => void {
  const { navigate } = useRoute();
  const p = useReaderParams();
  return useCallback(
    (href: string, extra: Record<string, string> = {}, opts: GoOptions = {}) => {
      const { path, hash } = innerOf(href);
      navigate(`${path}${paramsOf(p, extra)}${hash ? `#${hash}` : ''}`, { replace: opts.replace === true });
      // The router does not report a new hash: a document showing the block hears it from this event.
      window.dispatchEvent(new window.Event('wiki-hash'));
      if (!hash && opts.scroll !== 'keep') window.scrollTo?.(0, 0);
    },
    [navigate, p],
  );
}

// --------------------------------------------------------------------------------------------- remembered choices

/**
 * R1.1 (ADR 0151): the browser's storage, only for remembering per-browser choices (collapsed sections, the contents
 * column, timeline filters). Every read and write is wrapped: storage that is full, refused or missing changes nothing.
 */
export const remembered = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = window.localStorage?.getItem(`lkb.reader.${key}`);
      return raw === null || raw === undefined ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown): void {
    try {
      window.localStorage?.setItem(`lkb.reader.${key}`, JSON.stringify(value));
    } catch {
      // Remembering is a courtesy: nothing depends on it.
    }
  },
};

/** A remembered boolean (a section open or closed), with its setter. */
export function useRemembered(key: string, fallback: boolean): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(() => {
    const got = remembered.get<unknown>(key, fallback);
    return typeof got === 'boolean' ? got : fallback;
  });
  const set = useCallback(
    (next: boolean) => {
      setV(next);
      remembered.set(key, next);
    },
    [key],
  );
  return [v, set];
}

/** A link to a reader address (server `/ui/w/…` or inner `/w/…`) that keeps the wiki and the date. */
export function WLink({
  href,
  children,
  className,
  extra,
  title,
}: {
  href: string;
  children: ReactNode;
  className?: string;
  extra?: Record<string, string>;
  title?: string;
}) {
  const p = useReaderParams();
  const go = useGo();
  const { path, hash } = innerOf(href);
  const full = `${BASE}${path}${paramsOf(p, extra)}${hash ? `#${hash}` : ''}`;
  return (
    <a
      dir="auto"
      href={full}
      className={className}
      title={title}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        go(href, extra);
      }}
    >
      {children}
    </a>
  );
}

// --------------------------------------------------------------------------------------------- truth in words

/** How sure a fact is, as a label (nothing for plain established truth: nothing is rounded into certainty). */
export function Truth({
  truth,
  reason,
  status,
  quiet = false,
}: {
  truth: string;
  reason?: string;
  status?: string;
  /** R1.1 (ADR 0151): the label alone ("possibly"); its reason goes behind the fact's note marker. */
  quiet?: boolean;
}) {
  const parts: ReactNode[] = [];
  if (truth === 'possibly')
    parts.push(
      <span key="t" className="truth truth-possibly" title={reason}>
        possibly{reason && !quiet ? `: ${reason}` : ''}
      </span>,
    );
  else if (truth === 'unresolved' || truth === 'contested')
    parts.push(
      <span key="t" className={`truth truth-${truth}`} title={reason}>
        {truth}
      </span>,
    );
  if (
    status &&
    !(truth === 'contested' && status === 'contested') &&
    !(truth === 'unresolved' && status === 'unresolved')
  )
    parts.push(
      <span key="s" className={`truth truth-${status.split(' ')[0] ?? 'status'}`}>
        {status}
      </span>,
    );
  return parts.length ? <> {parts}</> : null;
}

/**
 * A date phrase: "from 5A 910 until 5A 931", only the ends it has, or nothing. The calendar's own words carry the
 * precision ("Isar 5A 910", "c. 5A 910 (± 2 years)"), so the phrase is never wrapped in brackets of its own.
 */
export function dateWords(start: string | null | undefined, end: string | null | undefined): string {
  if (end?.startsWith('unknown after '))
    return [start ? `from ${start}` : '', end].filter(Boolean).join(', ');
  return [start ? `from ${start}` : '', end ? `until ${end}` : ''].filter(Boolean).join(' ');
}

/** Said once, quietly, under a list whose facts were imported without dates. */
export function UndatedNote({ show }: { show: boolean }) {
  return show ? (
    <p className="muted small-text undated-note" data-testid="undated-note">
      Imported without dates.
    </p>
  ) : null;
}

/**
 * R1.1 (ADR 0151): a note kept behind a small marker (ⓘ). A click or tap shows it (and hides it again); on a desktop,
 * hovering previews it. Escape hides it. The note is the marker's description for a screen reader either way.
 */
export function NoteMarker({ note, label = 'Note' }: { note: string; label?: string }) {
  const [pinned, setPinned] = useState(false);
  const [hover, setHover] = useState(false);
  const id = useId();
  const open = pinned || hover;
  const hoverable = () => window.matchMedia?.('(hover: hover)').matches === true;
  return (
    <span className="note-marker-wrap">
      <button
        type="button"
        className="note-marker"
        aria-label={label}
        aria-expanded={pinned}
        aria-describedby={id}
        data-testid="note-marker"
        onClick={(e) => {
          e.stopPropagation();
          setPinned(!pinned);
        }}
        onKeyDown={(e: ReactKeyboardEvent) => {
          if (e.key === 'Escape' && open) {
            e.stopPropagation();
            setPinned(false);
            setHover(false);
          }
        }}
        onMouseEnter={() => hoverable() && setHover(true)}
        onMouseLeave={() => setHover(false)}
      >
        ⓘ
      </button>
      <span
        id={id}
        role="note"
        className={`note-pop${open ? ' note-pop-open' : ''}`}
        data-testid="fact-note"
        hidden={!open}
        onClick={(e) => e.stopPropagation()}
      >
        {note}
      </span>
    </span>
  );
}

/**
 * A fact's value (linked when it is an entity), its dates (only when it has some) and its truth. R1.1 (ADR 0151): its
 * note (and a "possibly"'s reason) sits behind a marker, so a row reads "Member of: Zhen Lineage · from Surion 33rd, 4A
 * 317"; a standing label ("possibly", "unresolved", "contested") stays. `notes` shows the note in full, as before.
 */
export function FactValue({
  f,
  dates = true,
  notes = false,
}: {
  f: ReaderFact;
  dates?: boolean;
  notes?: boolean;
}) {
  const when = dates ? dateWords(f.start, f.end) : '';
  const hidden = [f.truth === 'possibly' && f.reason ? `Possibly: ${f.reason}` : '', f.note ?? '']
    .filter(Boolean)
    .join(' — ');
  return (
    <>
      {f.entity ? <WLink href={f.entity.href}>{f.value}</WLink> : <span>{f.value}</span>}
      {when && <span className="muted small-text fact-dates"> · {when}</span>}
      <Truth
        truth={f.truth}
        {...(f.reason ? { reason: f.reason } : {})}
        {...(f.status ? { status: f.status } : {})}
        quiet={!notes}
      />
      {notes
        ? f.note && <span className="muted small-text fact-note"> · {f.note}</span>
        : hidden && (
            <>
              {' '}
              <NoteMarker note={hidden} label={`Note on ${f.label.toLowerCase()}: ${f.value}`} />
            </>
          )}
    </>
  );
}

export const TYPE_NAMES: Record<string, string> = {
  character: 'Characters',
  place: 'Places',
  polity: 'Polities',
  institution: 'Institutions',
  event: 'Events',
  relationship: 'Relationships',
  office: 'Offices',
  artefact: 'Artefacts',
  image: 'Images',
};

/** R2.2 (ADR 0152, part 6): an entity's description in a list or search result: one muted line, cut at a sentence. */
export function DescriptionLine({ text }: { text: string }) {
  return (
    <span className="description-line muted small-text" data-testid="description-line">
      {text}
    </span>
  );
}
