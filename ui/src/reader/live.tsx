/** ADR 0154. One queue per open reader. Only visible resources register.
 * A burst dirties each view once. Keep its latest invalidation while it is asleep. */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { WikiChange } from '../../../src/wiki/events';
import type { WikiScope } from '../../../src/wiki/scope-types';
import { useStream, useStreamEvent } from '../stream';
import { useRemembered, type EntityPageData } from './common';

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
  private recount() {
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
      if (change?.scope && !slot.view.match(change.scope, change)) continue;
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
        const latest = events.findLast((c) => c?.scope?.gone || c?.scope?.restored) ?? events.at(-1);
        s.pending.clear();
        s.last = now;
        s.view.refresh(latest);
      }
      this.recount();
      if (next < Infinity) this.schedule(next);
    }, delay);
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
  children,
}: {
  wiki?: string | undefined;
  enabled: boolean;
  children: (control: ReactNode) => ReactNode;
}) {
  const { epoch, status } = useStream();
  const [paused, pause] = useRemembered('live.paused', false);
  const [waiting, count] = useState(0);
  const [queue] = useState(() => new LiveQueue(count));
  const last = useRef(epoch);
  useStreamEvent<WikiChange>('wiki', (change) => {
    if (!enabled || (change?.wiki && wiki && wiki !== change.wiki)) return;
    if (change?.scope || !change || change.change === 'applied' || change.change === 'reverted')
      queue.add(change ?? undefined);
  });
  useEffect(() => {
    if (epoch !== last.current) {
      if (last.current !== 0) queue.add();
      last.current = epoch;
    }
  }, [queue, epoch]);
  useLayoutEffect(() => {
    queue.paused = paused;
    const resume = () => {
      if (!document.hidden) queue.schedule();
    };
    resume();
    document.addEventListener('visibilitychange', resume);
    return () => {
      queue.dispose();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [queue, paused]);
  const control = enabled && (
    <div className="reader-live">
      <span role="status" data-connected={status === 'live'}>
        {status === 'live' ? 'Live' : 'Reconnecting…'}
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
