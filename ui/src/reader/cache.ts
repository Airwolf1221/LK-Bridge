/**
 * R1.1 (ADR 0151): the reader's cache of what it has read, so documents switch in place.
 *
 * - Held per request (the reader's API path: the entity or document, its life and the as-of date, the project): a
 *   document already fetched shows at once, with no request.
 * - ADR 0154: scoped events invalidate matching documents and pages. Owner saves, stream gaps and legacy
 *   unscoped revisions invalidate everything. Only mounted views request a live refresh.
 * - Prefetch: once the open document has drawn, the page's other documents (and lives) are fetched quietly in the
 *   background, two at a time, as the dashboard's own requests; documents over `PREFETCH_MAX_CHARS` characters of text
 *   are left out (they load when opened). A view opened while its prefetch is on its way waits for that request.
 * - At most `MAX_ENTRIES` answers, the least recently used dropped first.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ABORTED, api, ApiError } from '../api';
import type { Resource } from '../hooks';
import { useProject } from '../project';
import { useStream, useStreamEvent } from '../stream';
import type { WikiChange } from '../../../src/wiki/events';
import { affectsDocument, affectsPage, includes } from './live';
import { type EntityPageData, useReaderParams } from './common';

/**
 * Documents longer than this (characters of text) are not prefetched. Arkona's largest is about 150,000; the limit
 * leaves room for it to grow, and keeps out only the generated giants (a whole chronology).
 */
export const PREFETCH_MAX_CHARS = 200_000;
/** How many prefetches run at once. */
export const PREFETCH_AT_ONCE = 2;
const MAX_ENTRIES = 80;

const entries = new Map<string, unknown>();
let generation = 0;

/** What the cache holds for a path (moved to the most recently used). */
export function cached<T>(path: string): T | undefined {
  if (!entries.has(path)) return undefined;
  const v = entries.get(path);
  entries.delete(path);
  entries.set(path, v);
  return v as T;
}

function keep(path: string, data: unknown): void {
  entries.delete(path);
  entries.set(path, data);
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** Keeps an answer the reader already has under another path (a life's address rewritten to its person's). */
export function seedReaderCache(path: string, data: unknown): void {
  keep(path, data);
}

/** Drops everything the cache holds (an edit, a revision the reader was told about). */
export function dropReaderCache(): void {
  entries.clear();
  forgetPending();
}

function forgetPending() {
  generation++;
  queue.length = 0;
  queued.clear();
  inflight.clear();
}

/** For tests: how many answers are held. */
export const cacheSize = (): number => entries.size;

// --------------------------------------------------------------------------------------------- prefetch

const queue: string[] = [];
const queued = new Set<string>();
/** Prefetches on their way: a view that opens one meanwhile waits for it rather than asking again. */
const inflight = new Map<string, Promise<unknown>>();
let running = 0;

function pump(): void {
  while (running < PREFETCH_AT_ONCE && queue.length) {
    const path = queue.shift()!;
    queued.delete(path);
    if (entries.has(path) || inflight.has(path)) continue;
    running++;
    const gen = generation;
    const request = api.get<unknown>(path, { own: true, generation: gen });
    inflight.set(path, request);
    request
      .then(
        (d) => {
          // Something changed while it was on its way: it may be stale, so it is not kept.
          if (gen === generation) keep(path, d);
        },
        () => undefined,
      )
      .finally(() => {
        if (inflight.get(path) === request) inflight.delete(path);
        running--;
        pump();
      });
  }
}

/** Fetches these paths quietly, a couple at a time, unless already held or queued. */
export function prefetch(paths: readonly string[]): void {
  for (const p of paths)
    if (!entries.has(p) && !queued.has(p) && !inflight.has(p)) {
      queue.push(p);
      queued.add(p);
    }
  pump();
}

// --------------------------------------------------------------------------------------------- the hook

/** The reader's API path (`/wiki/read/…`, the address's date added) as the cache and the API know it. */
export function useReadPath(): (path: string, extra?: Record<string, string>) => string | null {
  const { ready, withProject } = useProject();
  const { asOf } = useReaderParams();
  return useCallback(
    (path: string, extra: Record<string, string> = {}) => {
      if (!ready) return null;
      const q = new URLSearchParams(extra);
      if (asOf) q.set('asOf', asOf);
      const s = q.toString();
      return withProject(`/wiki/read/${path}${s ? `${path.includes('?') ? '&' : '?'}${s}` : ''}`);
    },
    [ready, withProject, asOf],
  );
}

/** A stale prefetch must never put an invalidated record back in the cache. */
export function useReaderCacheEvents(): void {
  useStreamEvent<WikiChange | null>('wiki', (c) => {
    const s = c?.scope;
    if (!s) {
      if (!c || c.change === 'applied' || c.change === 'reverted') dropReaderCache();
      return;
    }
    for (const [path, data] of entries) {
      if (path.startsWith('/wiki/read/document?')) {
        const d = data as { uid: string; html: string };
        if (!includes(s.tabs, d.uid) && !affectsDocument(d.uid, d.html, s)) continue;
      } else if (path.startsWith('/wiki/read/entity?')) {
        const page = data as EntityPageData;
        if (page.uid && !affectsPage(page, s)) continue;
      }
      entries.delete(path);
    }
    forgetPending();
  });
  const { epoch } = useStream();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    dropReaderCache();
  }, [epoch]);
}

export interface CachedResource<T> extends Resource<T> {
  /** True while what is shown is the previous path's answer (the new one is on its way). */
  stale: boolean;
  backgroundReload: () => void;
}

/**
 * Like `useReadApi`, through the cache: a held answer shows at once and makes no request; otherwise the previous answer
 * stays (`stale`) until the new one arrives. `reload` reads afresh (and replaces what the cache holds).
 */
export function useCachedRead<T>(path: string | null, extra: Record<string, string> = {}): CachedResource<T> {
  const pathOf = useReadPath();
  const full = path === null ? null : pathOf(path, extra);
  const [state, setState] = useState<{ path: string | null; data: T | undefined; error?: ApiError }>(() => ({
    path: full,
    data: full ? cached<T>(full) : undefined,
  }));
  const [tick, setTick] = useState(0);
  const forced = useRef(false);
  const background = useRef(false);
  // What to show now, without waiting for an effect: a held answer for this path at once.
  const hit = full !== null && state.path !== full ? cached<T>(full) : undefined;
  if (hit !== undefined && state.path !== full) setState({ path: full, data: hit });

  useEffect(() => {
    if (full === null) return;
    const force = forced.current;
    const own = background.current;
    background.current = false;
    forced.current = false;
    if (!force && entries.has(full)) {
      const data = cached<T>(full);
      setState((s) => (s.path === full && s.data === data ? s : { path: full, data }));
      return;
    }
    const controller = new AbortController();
    const gen = generation;
    let gone = false;
    // A prefetch of this path already on its way is waited for, not asked again.
    const pending = force ? undefined : (inflight.get(full) as Promise<T> | undefined);
    (pending ?? api.get<T>(full, { own, generation: gen, signal: controller.signal })).then(
      (d) => {
        if (gone) return;
        if (gen !== generation) {
          // A still-mounted consumer joins the current generation, even if
          // the earlier prefetch finishes after its replacement.
          setTick((n) => n + 1);
          return;
        }
        keep(full, d);
        setState({ path: full, data: d });
      },
      (e: unknown) => {
        if (gone || (e instanceof ApiError && e.code === ABORTED)) return;
        setState((s) => ({
          path: full,
          data: s.path === full ? s.data : undefined,
          error: e instanceof ApiError ? e : new ApiError(0, 'ERROR', String(e)),
        }));
      },
    );
    return () => {
      gone = true;
      controller.abort();
    };
  }, [full, tick]);

  const reload = useCallback(() => {
    forced.current = true;
    setTick((n) => n + 1);
  }, []);
  const set = useCallback(
    (update: (prev: T | undefined) => T | undefined) => setState((s) => ({ ...s, data: update(s.data) })),
    [],
  );
  const current = state.path === full;
  return {
    data: state.data,
    error: current ? state.error : undefined,
    loading: !current || (state.data === undefined && !state.error),
    stale: !current && state.data !== undefined,
    reload,
    backgroundReload: () => {
      background.current = true;
      reload();
    },
    set,
  };
}
