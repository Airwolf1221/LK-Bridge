import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ReactNode,
} from 'react';

/** A very small history-API router for the dashboard, mounted under `/ui`. */

export const BASE = '/ui';

interface RouteState {
  /** The path inside the dashboard, e.g. `/jobs/abc`. Always starts with `/`. */
  path: string;
  query: URLSearchParams;
  navigate: (to: string, opts?: { replace?: boolean }) => void;
}

const RouterContext = createContext<RouteState | null>(null);

/**
 * W4c.1 (ADR 0122): what stops leaving a page (an editor with unsaved changes): each returns the question to ask, or
 * null. Leaving within the dashboard asks it; the browser's own leaving is `beforeunload`, which the editor sets.
 */
const leaveGuards = new Set<() => string | null>();

/** Whether the owner may leave the page now (asked once for each guard that objects). */
export function mayLeave(): boolean {
  for (const g of leaveGuards) {
    const question = g();
    if (question && !window.confirm(question)) return false;
  }
  return true;
}

/** While `question` is set, leaving the page within the dashboard asks it first. */
export function useLeaveGuard(question: string | null): void {
  useEffect(() => {
    if (!question) return;
    const g = () => question;
    leaveGuards.add(g);
    return () => {
      leaveGuards.delete(g);
    };
  }, [question]);
}

const read = () => {
  const { pathname, search } = window.location;
  const inner = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname;
  return { path: inner.replace(/\/+$/, '') || '/', search };
};

export function Router({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState(read);
  const at = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const here = useRef(at());
  useEffect(() => {
    here.current = at();
  }, [loc]);
  useEffect(() => {
    const on = () => {
      const next = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      // Back or forward with unsaved changes: asked first; staying puts the address back.
      if (next.split('#')[0] !== here.current.split('#')[0] && !mayLeave()) {
        window.history.pushState({}, '', here.current);
        return;
      }
      here.current = next;
      setLoc(read());
    };
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  const navigate = useCallback((to: string, opts: { replace?: boolean } = {}) => {
    if (!mayLeave()) return;
    const url = to.startsWith('/') ? `${BASE}${to === '/' ? '' : to}` : to;
    window.dispatchEvent(new window.Event('wiki-leave'));
    if (opts.replace) window.history.replaceState(window.history.state, '', url);
    else window.history.pushState({}, '', url);
    setLoc(read());
  }, []);
  const value = useMemo(
    () => ({ path: loc.path, query: new URLSearchParams(loc.search), navigate }),
    [loc.path, loc.search, navigate],
  );
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRoute(): RouteState {
  const r = useContext(RouterContext);
  if (!r) throw new Error('useRoute needs a <Router>');
  return r;
}

export function Link({
  to,
  children,
  ...rest
}: { to: string; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  const { navigate } = useRoute();
  return (
    <a
      dir="auto"
      {...rest}
      href={`${BASE}${to === '/' ? '' : to}`}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
        rest.onClick?.(e);
      }}
    >
      {children}
    </a>
  );
}
