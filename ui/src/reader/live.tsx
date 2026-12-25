/** ADR 0154. One queue per open reader. Only visible resources register.
 * A burst dirties each view once. Keep its latest invalidation while it is asleep. */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { inBackground } from '../api';
import { useScopedApi } from '../project';
import type { Resource } from '../hooks';
import { usePanelShown } from './panel';
import { useReaderParams } from './common';
import type { WikiChange } from '../../../src/wiki/events';
import type { WikiScope } from '../../../src/wiki/scope-types';
import { useStream, useStreamEvent } from '../stream';
import { useRemembered, type EntityPageData } from './common';

/**
 * #385: an owner dialog is open over an entity page (its own view already waits for it: `EntityAtAddress`). What the
 * dialog did may have taken away what the page shows (an image deleted for good from its own page), so the page's
 * other reads wait too, and the page is left (or read again) once the dialog closes.
 */
export function underOwnerDialog(): boolean {
  return document.querySelector('.entity-layout .owner-dialog') !== null;
}

export function includes(ids: string[] | 'many' | undefined, uid: string) {
  return ids === 'many' || ids?.includes(uid) === true;
}
export function affectsPage(page: EntityPageData, s: WikiScope) {
  if (
    includes(s.types, page.type) ||
    s.gone === 'many' ||
    s.gone?.some(([id]) => id === page.uid) ||
    includes(s.restored, page.uid)
  )
    return true;
  if ([page.uid, ...page.lives.map((l) => l.uid)].some((id) => includes(s.pages, id))) return true;
  const targets = [...page.identity, ...page.sidebar.facts, ...page.sidebar.belongs].map(
    (f) => f.entity?.uid,
  );
  targets.push(
    ...page.sidebar.links.map((l) => l.link?.to),
    ...page.sidebar.containedIn.map((e) => e.uid),
    ...(page.sidebar.participants?.flatMap((g) => g.participants.map((p) => p.uid)) ?? []),
  );
  if (s.gone?.some(([id]) => targets.includes(id))) return true;
  return targets.some(
    (id) => id && (includes(s.names, id) || includes(s.renamed, id) || includes(s.retyped, id)),
  );
}

export function affectsDocument(uid: string, html: string, s: WikiScope) {
  if (includes(s.documents, uid)) return true;
  if (s.facts === 'many' || s.gone === 'many') return true;
  if (s.facts?.some(([, id]) => html.includes('data-fact="' + id + '"'))) return true;
  if (s.gone?.some(([id]) => html.includes(id))) return true;
  return [s.renamed, s.names, s.retyped, s.images, s.restored].some(
    (ids) => ids === 'many' || ids?.some((id) => html.includes(id)),
  );
}

interface View {
  match: (scope: WikiScope, change: WikiChange) => boolean;
  refresh: (change?: WikiChange) => void;
  blocked?: () => boolean;
}
type Slot = { view: View; last: number; pending: Map<string, WikiChange | undefined> };
export class LiveQueue {
  readonly slots = new Set<Slot>();
  private own = new Set<string>();
  private timer?: number;
  private due = Infinity;
  private sequence = 0;
  paused = false;
  constructor(private count: (n: number) => void) {}
  recount() {
    const keys = new Set<string>();
    for (const s of this.slots) for (const k of s.pending.keys()) keys.add(k);
    this.count(keys.size);
  }
  saved(revision: string) {
    this.own.add(revision);
    if (this.own.size > 128) this.own.delete(this.own.values().next().value!);
    for (const slot of this.slots) slot.pending.delete(revision);
    this.recount();
  }
  add(change?: WikiChange) {
    if (change?.revision && this.own.has(change.revision)) return;
    const id = change?.revision ?? '#' + ++this.sequence;
    let dirty = false;
    for (const slot of this.slots) {
      // An old unscoped revision may touch anything. Other legacy notifications
      // still identify their family, so they need not wake the entire reader.
      if (
        change &&
        (change.scope || (change.change !== 'applied' && change.change !== 'reverted')) &&
        !slot.view.match(change.scope ?? {}, change)
      )
        continue;
      // Keep only the lifecycle information used on refresh. A paused tab need not retain
      // hundreds of revisions' block and fact lists.
      slot.pending.set(
        id,
        change?.scope
          ? {
              ...change,
              scope: {
                ...(change.scope.gone ? { gone: change.scope.gone } : {}),
                ...(change.scope.restored ? { restored: change.scope.restored } : {}),
              },
            }
          : change,
      );
      dirty = true;
    }
    if (dirty) {
      this.recount();
      this.schedule(65);
    }
  }
  schedule(delay = 0) {
    if (document.hidden || this.paused) return;
    const due = Date.now() + delay;
    if (this.timer !== undefined && due >= this.due) return;
    clearTimeout(this.timer);
    this.due = due;
    this.timer = window.setTimeout(() => {
      delete this.timer;
      if (document.hidden || this.paused) return;
      const now = Date.now();
      let next = Infinity;
      for (const s of this.slots) {
        if (!s.pending.size) continue;
        const wait = s.last + 1000 - now;
        if (wait > 0 || s.view.blocked?.()) {
          next = Math.min(next, wait > 0 ? wait : 150);
          continue;
        }
        // A later sidebar change must not hide a merge or deletion held during a pause.
        const events = [...s.pending.values()];
        const latest =
          events.findLast((c) => c?.scope?.gone || c?.scope?.restored) ??
          (events.includes(undefined) ? undefined : events.at(-1));
        s.pending.clear();
        s.last = now;
        inBackground(() => s.view.refresh(latest));
      }
      this.recount();
      if (next < Infinity) this.schedule(next);
    }, delay);
  }
  // An explicit reload (for example after Save) includes all the changes
  // already queued for this one read. Leave other readers' work untouched.
  reloading(reload: () => void) {
    for (const slot of this.slots) if (slot.view.refresh === reload) slot.pending.clear();
    this.recount();
  }
  invalidate(reload: () => void) {
    for (const slot of this.slots) {
      if (slot.view.refresh !== reload || slot.pending.size) continue;
      slot.pending.set('#' + ++this.sequence, undefined);
      this.recount();
      this.schedule(65);
    }
  }
  remove(slot: Slot) {
    this.slots.delete(slot);
    this.recount();
  }
  dispose() {
    clearTimeout(this.timer);
    delete this.timer;
  }
}
const Context = createContext<LiveQueue | null>(null);
export function useLiveView(key: string, view: View, active = true) {
  const queue = useContext(Context);
  const slot = useRef<Slot>({ view, pending: new Map(), last: -Infinity });
  slot.current.view = view;
  useLayoutEffect(() => {
    if (!queue || !active) return;
    const s = slot.current;
    s.pending.clear();
    s.last = -Infinity;
    queue.slots.add(s);
    return () => queue.remove(s);
  }, [queue, key, active]);
  return queue;
}

export function LiveReader({
  wiki,
  enabled,
  pauseControl = true,
  children,
}: {
  wiki?: string | undefined;
  enabled: boolean;
  pauseControl?: boolean;
  children: (control: ReactNode) => ReactNode;
}) {
  const { epoch, status } = useStream();
  const [paused, pause] = useRemembered('live.paused', false);
  const [waiting, count] = useState(0);
  // A burst needn't re-render every consumer for every event. Only
  // the paused control displays the number of changes waiting.
  const counting = useRef(paused);
  counting.current = paused && pauseControl;
  const [queue] = useState(
    () =>
      new LiveQueue((n) => {
        if (counting.current || n === 0) count(n);
      }),
  );
  const last = useRef(epoch);
  useStreamEvent<WikiChange>('wiki', (change) => {
    if (!enabled || (change?.wiki && wiki && wiki !== change.wiki)) return;
    queue.add(change ?? undefined);
  });
  useEffect(() => {
    if (epoch !== last.current) {
      if (last.current !== 0) queue.add();
      last.current = epoch;
    }
  }, [queue, epoch]);
  useLayoutEffect(() => {
    queue.paused = paused && pauseControl;
    if (queue.paused) queue.recount();
    const resume = () => {
      if (!document.hidden) queue.schedule();
    };
    resume();
    document.addEventListener('visibilitychange', resume);
    return () => {
      queue.dispose();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [queue, paused, pauseControl]);
  const control = enabled && pauseControl && (
    <div className="reader-live">
      <span role="status" data-connected={status === 'live'}>
        {status === 'live' ? 'Live' : status === 'outdated' ? 'Reload needed' : 'Reconnecting…'}
      </span>
      <button type="button" className="link-button" aria-pressed={paused} onClick={() => pause(!paused)}>
        {paused
          ? waiting
            ? `${waiting} ${waiting === 1 ? 'change' : 'changes'} waiting · show`
            : 'Resume'
          : 'Pause'}
      </button>
    </div>
  );
  return <Context.Provider value={enabled ? queue : null}>{children(control)}</Context.Provider>;
}

type Match<T> = (scope: WikiScope, data: T | undefined, change: WikiChange, loading: boolean) => boolean;

/** Live resources delegate reconnects to the queue too. Never drop a trailing
 * invalidation while a slow request is still on its way. */
export function useLiveApi<T>(
  path: string | null,
  match: Match<T>,
  blocked?: () => boolean,
  afterRead?: {
    onRequestStart: () => void;
    recheck: (data: T | undefined) => boolean;
  },
): Resource<T> {
  const queue = useContext(Context);
  const shown = usePanelShown();
  const r = useScopedApi<T>(path, undefined, !queue, afterRead?.onRequestStart);
  useLiveView(
    path ?? '',
    {
      match: (s, change) => match(s, r.data, change, r.loading),
      blocked: () => r.loading || !!blocked?.(),
      refresh: r.reload,
    },
    shown && path !== null,
  );
  useLayoutEffect(() => {
    if (shown && path !== null && !r.loading && afterRead?.recheck(r.data)) queue?.invalidate(r.reload);
  }, [queue, shown, path, r.loading, r.data, r.reload, afterRead]);
  const reload = useCallback(() => {
    queue?.reloading(r.reload);
    r.reload();
  }, [r.reload, queue]);
  return { ...r, reload };
}

export function useLiveRead<T>(path: string | null, match: Match<T>, blocked?: () => boolean): Resource<T> {
  const { asOf } = useReaderParams();
  const date = asOf ? (path?.includes('?') ? '&' : '?') + new URLSearchParams({ asOf }).toString() : '';
  return useLiveApi<T>(path === null ? null : '/wiki/read/' + path + date, match, blocked);
}

/** Check the small event against the visible ids, even for a long list. */
export function touches(ids: ReadonlySet<string>, ...lists: (string[] | 'many' | undefined)[]) {
  return lists.some((list) => list === 'many' || list?.some((id) => ids.has(id)));
}

export function entityChanged(ids: ReadonlySet<string>, s: WikiScope) {
  return (
    touches(ids, s.pages, s.names, s.descriptions, s.renamed, s.retyped, s.restored) ||
    s.gone === 'many' ||
    !!s.gone?.some(([id]) => ids.has(id))
  );
}
