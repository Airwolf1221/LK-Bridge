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
import { mayLeave } from './unsaved';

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
 * W4c.1 (ADR 0122), DASH-2: what stops leaving a page (any form with unsaved work) is in `unsaved.ts`; leaving within
 * the dashboard asks once for them all.
 */
export { mayLeave, useLeaveGuard, useUnsaved } from './unsaved';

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
