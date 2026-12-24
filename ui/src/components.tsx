import {
  Component,
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { api, ApiError, apiConfig } from './api';
import {
  PROJECT_STATUS_LABELS,
  STATUS_LABELS,
  TIER_LABELS,
  fmtDuration,
  fmtInt,
  pct,
  prettyJson,
} from './format';
import type { TierSnapshot } from './types';

// ------------------------------------------------------------------------------------------------ toasts

interface Toast {
  id: number;
  kind: 'ok' | 'error';
  text: string;
}
const ToastContext = createContext<(kind: Toast['kind'], text: string) => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  // CR-2026-11-R3: the timers that hide toasts are cleared when the provider goes away, so none fires afterwards (a
  // state update on an unmounted tree; in the UI tests, after the page's environment is gone).
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const live = timers.current;
    return () => {
      for (const t of live) clearTimeout(t);
      live.clear();
    };
  }, []);
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = next.current++;
    setToasts((t) => [...t.slice(-3), { id, kind, text }]);
    const timer = setTimeout(
      () => {
        timers.current.delete(timer);
        setToasts((t) => t.filter((x) => x.id !== id));
      },
      kind === 'error' ? 9000 : 4000,
    );
    timers.current.add(timer);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// --------------------------------------------------------------------------------------------- confirmation

export interface ConfirmOptions {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  /** Styles the confirm button as risky. */
  danger?: boolean;
  /** A tick box the owner must tick before the confirm button enables (for decisions that need a deliberate yes). */
  acknowledge?: string;
}
type Confirm = (o: ConfirmOptions) => Promise<boolean>;
const ConfirmContext = createContext<Confirm>(() => Promise.resolve(false));
export const useConfirm = () => useContext(ConfirmContext);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const confirm = useCallback<Confirm>(
    (o) =>
      new Promise((resolve) => {
        setAcknowledged(false);
        setState({ ...o, resolve });
      }),
    [],
  );
  const done = (ok: boolean) => {
    state?.resolve(ok);
    setState(null);
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {state && (
        <div className="overlay" onKeyDown={(e) => e.key === 'Escape' && done(false)}>
          <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
            <h2 id="confirm-title">{state.title}</h2>
            <div className="dialog-body">{state.message}</div>
            {state.acknowledge && (
              <label className="inline" htmlFor="confirm-acknowledge">
                <input
                  id="confirm-acknowledge"
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(e) => setAcknowledged(e.target.checked)}
                />{' '}
                {state.acknowledge}
              </label>
            )}
            <div className="actions">
              <button type="button" onClick={() => done(false)}>
                Cancel
              </button>
              <button
                type="button"
                className={state.danger ? 'danger' : 'primary'}
                autoFocus={!state.acknowledge}
                disabled={Boolean(state.acknowledge) && !acknowledged}
                onClick={() => done(true)}
              >
                {state.confirmLabel ?? 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

/** Runs an action with a busy flag; errors become toasts (and are returned as `undefined`). */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, okText?: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        const r = await fn();
        if (okText) toast('ok', okText);
        return r;
      } catch (e) {
        // A signed-out 401 sends the page to sign-in; a cancelled re-authentication (OPS2) is the owner's own choice.
        // CR-2026-11-R4 (SE-44): any other refusal is shown, a 401 the signed-in owner's own check failed with (a wrong
        // current password, `WRONG_PASSWORD`; a wrong code, `REAUTH_FAILED`) included (ADR 0062 decision 7).
        const quiet =
          e instanceof ApiError &&
          ((e.status === 401 && e.code === 'UNAUTHENTICATED') || e.code === 'REAUTH_CANCELLED');
        if (!quiet) toast('error', e instanceof Error ? e.message : String(e));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { run, busy };
}

// ---------------------------------------------------------------------------------------------- small parts

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'ok' | 'warn' | 'bad' | 'info';
  children: ReactNode;
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

const STATUS_TONE: Record<string, 'neutral' | 'ok' | 'warn' | 'bad' | 'info'> = {
  succeeded: 'ok',
  executed: 'ok',
  approved: 'ok',
  running: 'info',
  executing: 'info',
  queued: 'neutral',
  pending: 'neutral',
  paused: 'warn',
  waiting_budget: 'warn',
  waiting_lock: 'warn',
  conflicted: 'bad',
  failed: 'bad',
  uncertain: 'bad',
  rejected: 'neutral',
  cancelled: 'neutral',
  expired: 'neutral',
};
export const StatusBadge = ({ status }: { status: string }) => (
  <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{STATUS_LABELS[status] ?? status}</Badge>
);

const PROJECT_STATUS_TONE: Record<string, 'neutral' | 'ok' | 'warn' | 'bad' | 'info'> = {
  active: 'ok',
  verifying: 'info',
  unverified: 'warn',
  stopped: 'bad',
  not_configured: 'warn',
  archived: 'neutral',
};
/** A project's status (v2 A1): active, checking its key, not verified, stopped, no key configured. */
export const ProjectStatusBadge = ({ status }: { status: string }) => (
  <Badge tone={PROJECT_STATUS_TONE[status] ?? 'neutral'}>{PROJECT_STATUS_LABELS[status] ?? status}</Badge>
);

export function Button({
  variant = 'default',
  busy,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'danger'; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      className={`${variant === 'default' ? '' : variant} ${rest.className ?? ''}`.trim()}
      disabled={rest.disabled || busy}
    >
      {children}
    </button>
  );
}

/** Copies text to the clipboard, falling back to a hidden textarea where the clipboard API is unavailable. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.className = 'offscreen';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function CopyButton({ text, label = 'Copy', what }: { text: string; label?: string; what?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <button
      type="button"
      className="small"
      aria-label={what ? `${label} ${what}` : label}
      onClick={() => {
        void copyText(text).then((ok) => setState(ok ? 'copied' : 'failed'));
      }}
    >
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label}
    </button>
  );
}

export function ErrorNote({ error, onRetry }: { error: Error | undefined; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div className="note note-bad" role="alert">
      {error.message}
      {onRetry && (
        <>
          {' '}
          <button type="button" className="small" onClick={onRetry}>
            Try again
          </button>
        </>
      )}
    </div>
  );
}

/**
 * DASH-3: a refresh that failed while the page already holds its data. The error stands above what is held, with Try
 * again, and the page (and any form being filled in on it) stays. With nothing held yet, the page is the error itself:
 * `if (r.error && r.data === undefined) return <ErrorNote …/>`, never the error alone while data is held.
 */
export function RefreshError({
  of: r,
}: {
  of: { readonly data: unknown; readonly error: Error | undefined; readonly reload: () => void };
}) {
  if (!r.error || r.data === undefined) return null;
  return <ErrorNote error={r.error} onRetry={r.reload} />;
}

export const Loading = ({ what = 'Loading…' }: { what?: string }) => (
  <p className="muted" aria-busy="true">
    {what}
  </p>
);

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

/** A page's title. `project` names the project a scoped page shows, so the owner always knows which one it is. */
export function PageHeader({
  title,
  project,
  children,
}: {
  title: string;
  project?: string | null;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-title">
        <h1>{title}</h1>
        {project && (
          <span className="project-label" data-testid="page-project">
            Project: <strong>{project}</strong>
          </span>
        )}
      </div>
      <div className="page-actions">{children}</div>
    </header>
  );
}

export function Json({ value, max = 400 }: { value: unknown; max?: number }) {
  const text = useMemo(() => prettyJson(value), [value]);
  return (
    <pre className="json" tabIndex={0} aria-label="JSON" data-max={max}>
      {text}
    </pre>
  );
}

// ------------------------------------------------------------------------------------------------- gauges

export function tone(p: number): 'ok' | 'warn' | 'bad' {
  return p >= 90 ? 'bad' : p >= 70 ? 'warn' : 'ok';
}

/** One budget tier: used/limit, a bar, and the reset countdown. */
export function Gauge({
  tier,
  now,
  compact = false,
}: {
  tier: TierSnapshot;
  now: number;
  compact?: boolean;
}) {
  const label = TIER_LABELS[tier.tier] ?? tier.tier;
  if (tier.reactiveOnly) {
    return (
      <div className="gauge" data-tier={tier.tier}>
        <div className="gauge-head">
          <span className="gauge-label">{label}</span>
          <Badge>reactive only</Badge>
        </div>
        <p className="muted small-text">
          LegendKeeper publishes no numbers for this tier, so the bridge only reacts when it is refused
          {tier.blockedUntilMs ? ` (blocked for another ${fmtDuration(tier.blockedUntilMs - now)})` : ''}.
        </p>
      </div>
    );
  }
  const p = pct(tier.used, tier.limit);
  const reset = tier.resetAtMs && tier.resetAtMs > now ? fmtDuration(tier.resetAtMs - now) : null;
  return (
    <div className={`gauge gauge-${tone(p)}`} data-tier={tier.tier}>
      <div className="gauge-head">
        <span className="gauge-label">{label}</span>
        <span className="gauge-figure" aria-label={`${tier.used} of ${tier.limit} used`}>
          {fmtInt(tier.used)} / {fmtInt(tier.limit)}
        </span>
      </div>
      <svg
        className="gauge-bar"
        viewBox="0 0 100 4"
        preserveAspectRatio="none"
        role="img"
        aria-label={`${p} per cent used`}
      >
        <rect className="gauge-track" x="0" y="0" width="100" height="4" rx="2" />
        <rect className="gauge-fill" x="0" y="0" width={p} height="4" rx="2" />
      </svg>
      {!compact && (
        <div className="gauge-foot muted small-text">
          <span>{p}% used</span>
          <span>{reset ? `resets in ${reset}` : 'nothing counted'}</span>
          {tier.blockedUntilMs && tier.blockedUntilMs > now && (
            <Badge tone="bad">refused for {fmtDuration(tier.blockedUntilMs - now)}</Badge>
          )}
        </div>
      )}
    </div>
  );
}

/** A tiny line chart of `values` (0..max). */
export function Sparkline({
  values,
  max,
  label,
  width = 220,
  height = 40,
}: {
  values: number[];
  max: number;
  label: string;
  width?: number;
  height?: number;
}) {
  if (values.length < 2) {
    return (
      <svg
        className="spark"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${label}: not enough history yet`}
      >
        <line className="spark-base" x1="0" y1={height - 1} x2={width} y2={height - 1} />
      </svg>
    );
  }
  const top = Math.max(max, 1);
  const step = width / (values.length - 1);
  const pts = values.map(
    (v, i) => `${(i * step).toFixed(1)},${(height - 2 - (Math.min(v, top) / top) * (height - 4)).toFixed(1)}`,
  );
  return (
    <svg className="spark" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <line className="spark-base" x1="0" y1={height - 1} x2={width} y2={height - 1} />
      <polyline className="spark-line" points={pts.join(' ')} fill="none" />
    </svg>
  );
}

// ------------------------------------------------------------------------------------- parts that fail (DASH-3)

/** DASH-3: what a part that failed says. */
export const PART_FAILED = "This part didn't load.";
export const DASHBOARD_UPDATED =
  'The dashboard has been updated since this page was opened, so this part is no longer there.';

interface BoundaryState {
  failed: boolean;
  updated: boolean;
}

/**
 * DASH-3: an error boundary. A part that fails to load (a dropped connection; a deploy, after which a tab left open asks
 * for files that have gone) or to draw says so in its place, and the rest of the page stands. It never reloads by
 * itself: the owner may have unsaved work elsewhere on the page, so Reload waits for the owner.
 */
export class PartBoundary extends Component<{ children: ReactNode; whole?: boolean }, BoundaryState> {
  override state: BoundaryState = { failed: false, updated: false };

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('A part of the dashboard failed:', error, info.componentStack);
    // Is the bridge running a newer build? `/session` checks (`checkBuild`), and marks the dashboard out of date.
    if (apiConfig.outdated) this.setState({ updated: true });
    else
      void api
        .get('/session', { own: true })
        .catch(() => undefined)
        .then(() => {
          if (apiConfig.outdated) this.setState({ updated: true });
        });
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="note note-bad part-failed" role="alert" data-testid="part-failed">
        {this.state.updated ? `${DASHBOARD_UPDATED} ` : ''}
        {PART_FAILED}{' '}
        <button type="button" className="small" onClick={() => window.location.reload()}>
          Reload
        </button>
        {this.props.whole && (
          <p className="muted small-text">
            Copy anything unsaved on the page first: reloading starts it afresh.
          </p>
        )}
      </div>
    );
  }
}

/**
 * DASH-3: a part loaded when first used (`lazy(…)`), behind its own error boundary. Every lazy part is drawn inside one
 * (a test refuses a bare `<Suspense>` in ui/src), so a part that fails never blanks the page.
 */
export function Part({ fallback, children }: { fallback: ReactNode; children: ReactNode }) {
  return (
    <PartBoundary>
      <Suspense fallback={fallback}>{children}</Suspense>
    </PartBoundary>
  );
}
