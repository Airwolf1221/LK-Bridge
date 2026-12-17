/**
 * W4a (ADR 0119): the reading view's shared parts: the shapes of `/api/admin/wiki/read/…`, the reader's own address
 * parameters (`wiki` and `asOf`, carried from page to page so a shared link keeps them), links that keep them, and how a
 * fact's truth is said.
 */
import type { MouseEvent, ReactNode } from 'react';
import { createContext, useCallback, useContext, useEffect } from 'react';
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
    via?: {
      kind: 'former' | 'folded' | 'merged' | 'deleted';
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
  presentName?: string | null;
  otherNames: { name: string; truth: string; reason?: string }[];
  /** W4c.2: each with its name fact, to edit. */
  names: {
    name: string;
    start: string | null;
    end: string | null;
    current: boolean;
    fact?: string;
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
    current: boolean;
    names: { name: string; truth: string; reason?: string }[];
    facts: ReaderFact[];
  }[];
  portrait: { uid: string; name: string; src: string; chosen?: true } | null;
  stub: boolean;
  /** A LegendKeeper [INDEX] page's document is last, named "LegendKeeper index", `routing`. */
  documents: { uid: string; name: string; slug: string; scope: string[]; routing: boolean }[];
  generated: {
    key: 'relationships' | 'timeline' | 'questions' | 'mentions' | 'gallery' | 'image';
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
export function useReadApi<T>(path: string | null, extra: Record<string, string> = {}): Resource<T> {
  const p = useReaderParams();
  const q = new URLSearchParams(extra);
  if (p.asOf) q.set('asOf', p.asOf);
  const s = q.toString();
  return useScopedApi<T>(
    path === null ? null : `/wiki/read/${path}${s ? `${path.includes('?') ? '&' : '?'}${s}` : ''}`,
  );
}

/** Splits a server address (`/ui/w/x/y#b_…`) into the router's path and hash. */
export function innerOf(href: string): { path: string; hash: string } {
  const [p, h = ''] = href.split('#');
  const path = (p ?? '').startsWith(BASE) ? (p ?? '').slice(BASE.length) : (p ?? '');
  return { path: path.replace(/\?.*$/, ''), hash: h };
}

/** Goes to a reader address, keeping the wiki and the date. */
export function useGo(): (href: string, extra?: Record<string, string>) => void {
  const { navigate } = useRoute();
  const p = useReaderParams();
  return useCallback(
    (href: string, extra: Record<string, string> = {}) => {
      const { path, hash } = innerOf(href);
      navigate(`${path}${paramsOf(p, extra)}${hash ? `#${hash}` : ''}`);
      // The router does not report a new hash: a document showing the block hears it from this event.
      window.dispatchEvent(new Event('wiki-hash'));
      if (!hash) window.scrollTo?.(0, 0);
    },
    [navigate, p],
  );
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
export function Truth({ truth, reason, status }: { truth: string; reason?: string; status?: string }) {
  const parts: ReactNode[] = [];
  if (truth === 'possibly')
    parts.push(
      <span key="t" className="truth truth-possibly" title={reason}>
        possibly{reason ? `: ${reason}` : ''}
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

/** A fact's value (linked when it is an entity), its dates (only when it has some) and its truth. */
export function FactValue({ f, dates = true }: { f: ReaderFact; dates?: boolean }) {
  const when = dates ? dateWords(f.start, f.end) : '';
  return (
    <>
      {f.entity ? <WLink href={f.entity.href}>{f.value}</WLink> : <span>{f.value}</span>}
      {when && <span className="muted small-text fact-dates"> · {when}</span>}
      <Truth
        truth={f.truth}
        {...(f.reason ? { reason: f.reason } : {})}
        {...(f.status ? { status: f.status } : {})}
      />
      {f.note && <span className="muted small-text fact-note"> · {f.note}</span>}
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
