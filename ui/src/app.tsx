import { useEffect, useState, type ReactNode } from 'react';
import { ConfirmProvider, Loading, PartBoundary, ToastProvider } from './components';
import { PROJECT_STATUS_LABELS, fmtAgo } from './format';
import { Link, Router, useRoute } from './router';
import { Sidebar, type NavItem } from './sidebar';
import { StreamProvider, useStream, useStreamEvent, type SourceFactory } from './stream';
import { useApi, useNow, useReloadOn } from './hooks';
import { ProjectProvider, useProject } from './project';
import { ReauthProvider } from './reauth';
import type { LkHistory, SessionInfo } from './types';
import { AccountPage } from './pages/account';
import { BudgetsPage } from './pages/budgets';
import { ClientsPage } from './pages/clients';
import { ToolCallsPage } from './pages/toolcalls';
import { MaintenancePage } from './pages/maintenance';
import { OverviewPage } from './pages/overview';
import { ProjectsPage } from './pages/projects';
import { SettingsPage } from './pages/settings';
import { AuditLogPage } from './pages/audit';
import { OffsitePage } from './pages/offsite';
import { EnrichmentPage } from './pages/enrichment';
import { WikiWorkstreamsPage } from './pages/wiki-workstreams';
import { WikiReviewPage, RefreshReviewCount } from './pages/wiki-review';
import { WikiQuestionsPage } from './pages/wiki-questions';
import { WikiFeedbackPage } from './pages/wiki-feedback';
import { LiveReader, useLiveApi } from './reader/live';
import { questionsChanged, feedbackChanged } from './pages/wiki-live';
import { ReaderPage } from './pages/reader';

type Theme = 'system' | 'light' | 'dark';

/**
 * Signs out through the sign-in module's own endpoint. A plain form POST would carry `Origin: null` (the dashboard is
 * served with `Referrer-Policy: no-referrer`), which that endpoint rightly refuses; a fetch() sends the real Origin.
 */
async function signOut(session: SessionInfo): Promise<void> {
  try {
    await fetch(session.logoutPath, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrf_token: session.logoutCsrfToken }).toString(),
    });
  } finally {
    window.location.assign('/ui');
  }
}

/**
 * Always at the top of the sidebar, in this order (W4f, ADR 0135: the wiki is primary, so its pages lead). Review
 * carries the count of the wiki's revisions not reviewed yet; Wiki Questions the questions waiting for the owner (never
 * the unresolved points); Feedback the open entries. Proposals moved to the LegendKeeper group, Jobs to Monitoring.
 */
export const TOP_NAV: NavItem[] = [
  { to: '/', label: 'Overview' },
  // W4a (ADR 0119): the wiki's reading view, a surface of its own (no admin sidebar).
  { to: '/w', label: 'Read the wiki' },
  { to: '/review', label: 'Review' },
  { to: '/workstreams', label: 'Workstreams' },
  { to: '/enrichment', label: 'Enrichment' },
  // W3b (ADR 0114): the wiki's questions for the owner, answered (and made rulings) there.
  { to: '/wiki-questions', label: 'Wiki Questions' },
  // W4d.4 (ADR 0131): the feedback log (agents' reports on the tools; never canon).
  { to: '/wiki-feedback', label: 'Feedback' },
];

/**
 * Every other page, filed under its group. The sidebar sorts groups by name and pages by label, so the order here does
 * not matter: a new page only needs its group named.
 */
export const NAV: NavItem[] = [
  { to: '/account', label: 'Account', group: 'Access & Account' },
  { to: '/clients', label: 'Clients & Access', group: 'Access & Account' },
  { to: '/offsite', label: 'Off-site copy', group: 'Backups & Recovery' },
  { to: '/budgets', label: 'Request Budgets', group: 'Limits' },
  { to: '/audit', label: 'Audit log', group: 'Monitoring' },
  { to: '/tool-calls', label: 'Tool calls', group: 'Monitoring' },
  { to: '/maintenance', label: 'Maintenance Jobs', group: 'Setup' },
  { to: '/projects', label: 'Projects', group: 'Setup' },
  { to: '/settings', label: 'Settings', group: 'Setup' },
];

/**
 * Page modules with no sidebar entry of their own, on purpose: each is reached from its parent page. A test fails when a
 * page module is neither routed from here nor listed below.
 */
export const SUB_PAGES: { module: string; parent: string }[] = [
  // FB-146 (#272): a revision's loose ends, opened from its row on Review.
  { module: 'wiki-loose-ends', parent: '/review' },
];

/** The router's table: a path, whether its sub-paths (`/jobs/abc`) are served too, and the page. */
export const ROUTES: {
  path: string;
  prefix?: boolean;
  /** W4a: served without the dashboard's shell (the reader has a layout of its own). */
  bare?: boolean;
  render: (session: SessionInfo) => ReactNode;
}[] = [
  { path: '/', render: (session) => <OverviewPage primary={session.wikiMode === 'primary'} /> },
  { path: '/audit', render: () => <AuditLogPage /> },
  { path: '/budgets', render: () => <BudgetsPage /> },
  { path: '/review', render: () => <WikiReviewPage /> },
  { path: '/enrichment', render: () => <EnrichmentPage /> },
  { path: '/workstreams', prefix: true, render: () => <WikiWorkstreamsPage /> },
  { path: '/clients', render: (session) => <ClientsPage session={session} /> },
  { path: '/tool-calls', render: () => <ToolCallsPage /> },
  { path: '/projects', render: () => <ProjectsPage /> },
  { path: '/offsite', render: () => <OffsitePage /> },
  { path: '/settings', render: () => <SettingsPage /> },
  { path: '/account', render: () => <AccountPage /> },
  { path: '/maintenance', render: () => <MaintenancePage /> },
  { path: '/wiki-questions', render: () => <WikiQuestionsPage /> },
  { path: '/wiki-feedback', render: () => <WikiFeedbackPage /> },
  { path: '/w', prefix: true, bare: true, render: () => <ReaderPage /> },
];

/**
 * OPS4 (ADR 0137): the Maintenance page in primary say the nightly full snapshot has stopped (naming the last
 * full one, which is kept) and, once the archive is made, where LegendKeeper's history before it went. W5a.3 (ADR
 * 0139): and which LegendKeeper jobs are stopped, and why.
 */
const LK_HISTORY_PAGES = ['/maintenance'];

function LkHistoryNotes({ history }: { history: LkHistory }) {
  return (
    <>
      <p className="note" data-testid="lk-snapshot-stopped">
        {history.snapshotNote}
      </p>
      {history.lkArchive ? (
        <p className="note" data-testid="lk-archived">
          {history.lkArchive.note}
        </p>
      ) : null}
    </>
  );
}

const readTheme = (): Theme => {
  try {
    const t = window.localStorage.getItem('lkb-theme');
    return t === 'light' || t === 'dark' ? t : 'system';
  } catch {
    return 'system';
  }
};

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => {
    const el = document.documentElement;
    if (theme === 'system') el.removeAttribute('data-theme');
    else el.setAttribute('data-theme', theme);
    try {
      if (theme === 'system') window.localStorage.removeItem('lkb-theme');
      else window.localStorage.setItem('lkb-theme', theme);
    } catch {
      // Storage may be blocked: the theme just does not persist.
    }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'system' ? 'light' : t === 'light' ? 'dark' : 'system'))];
}

/** Old addresses and where they went (their query kept). W4c.5 (ADR 0126): W3a's Wiki review is Review now. */
export const MOVED: Readonly<Record<string, string>> = { '/wiki-review': '/review' };

/** An old address: replaced by `to`, its query kept. */
function MovedTo({ to }: { to: string }) {
  const { navigate } = useRoute();
  useEffect(() => {
    navigate(`${to}${window.location.search}`, { replace: true });
  }, [navigate, to]);
  return null;
}

function Routes({ session }: { session: SessionInfo }) {
  const { path } = useRoute();
  const moved = MOVED[path];
  if (moved) return <MovedTo to={moved} />;
  const route = ROUTES.find((r) => path === r.path || (r.prefix === true && path.startsWith(`${r.path}/`)));
  if (route && session.wikiMode === 'primary' && session.lkHistory && LK_HISTORY_PAGES.includes(route.path))
    return (
      <>
        <LkHistoryNotes history={session.lkHistory} />
        {route.render(session)}
      </>
    );
  if (route) return <>{route.render(session)}</>;
  return (
    <>
      <h1>Page not found</h1>
      <p>
        <Link to="/">Back to the overview</Link>
      </p>
    </>
  );
}

/**
 * The project switcher (v2 A1): which project the scoped pages show. Projects without a proven LegendKeeper id have no
 * data yet, so they cannot be chosen.
 */
function ProjectSwitcher() {
  const { projects, selected, current, select, error, ready } = useProject();
  if (!ready) return null;
  if (projects.length === 0) {
    return (
      <div className="project-switch">
        <p className="muted small-text">
          {error ? 'The project list could not be loaded: showing the default project.' : 'No projects.'}
        </p>
      </div>
    );
  }
  return (
    <div className="project-switch">
      <label htmlFor="project-select">Project</label>
      <select id="project-select" value={selected ?? ''} onChange={(e) => select(e.target.value)}>
        {projects.map((p) => (
          <option key={p.name} value={p.name} disabled={p.id === null && p.name !== selected}>
            {`${p.name}${p.isDefault ? ' (default)' : ''}${p.status !== 'active' ? ` · ${PROJECT_STATUS_LABELS[p.status] ?? p.status}` : ''}`}
          </option>
        ))}
      </select>
      {current && current.status !== 'active' && (
        <p className="project-warn small-text">
          This project is {PROJECT_STATUS_LABELS[current.status] ?? current.status}
          {current.reason ? `: ${current.reason}` : '.'}
        </p>
      )}
      {current?.readOnly && <p className="muted small-text">Read-only: writes to it are refused.</p>}
    </div>
  );
}

/**
 * P1 (ADR 0095): the owner's temporary opt-in ("Visible to agents" on a sandbox project) is shown on every page, so it
 * is not forgotten: agents can see and use the test world until it is switched off on the Projects page.
 */
function SandboxVisibleBanner() {
  const { visibleSandboxes } = useProject();
  const now = useNow(30_000);
  if (visibleSandboxes.length === 0) return null;
  return (
    <p className="note note-warn" role="status" data-testid="sandbox-visible-banner">
      {visibleSandboxes.map((p) => p.name).join(', ')} (the test world) is <strong>visible to agents</strong>
      {visibleSandboxes.length === 1 && visibleSandboxes[0]?.agentVisibleSince
        ? ` since ${fmtAgo(visibleSandboxes[0].agentVisibleSince, now)}`
        : ''}
      . Switch it off on the <Link to="/projects">Projects page</Link> when the rehearsal is over.
    </p>
  );
}

function Shell({ session, control }: { session: SessionInfo; control: ReactNode }) {
  const { path } = useRoute();
  const { status } = useStream();
  const [theme, cycleTheme] = useTheme();
  const { ready, selected } = useProject();
  // W4c.5 (ADR 0126): the wiki's revisions not reviewed yet.
  const wikiReview = useLiveApi<{ counts: { unreviewed: number } }>(
    '/wiki/review?limit=1&countOnly=1',
    (s, _d, c) => !!s.reviews || ['review', 'applied', 'reverted'].includes(c.change),
  );
  useReloadOn(['project'], wikiReview.reload, 1000);
  const wikiUnreviewed = wikiReview.data?.counts.unreviewed ?? 0;
  // W4f (ADR 0135): the wiki's questions waiting for the owner (open questions; unresolved points are not counted).
  const questions = useLiveApi<{ total: number }>('/wiki/questions?state=open&limit=1', questionsChanged);
  useReloadOn(['project'], questions.reload, 1000);
  const questionsWaiting = questions.data?.total ?? 0;
  // W4d.4 (ADR 0131): the wiki's feedback entries still open (observed or reproduced).
  const feedback = useLiveApi<{ open: number }>('/wiki/feedback?limit=1', feedbackChanged);
  useReloadOn(['project'], feedback.reload, 1000);
  const feedbackOpen = feedback.data?.open ?? 0;
  // C1.2 (ADR 0100): settings whose built-in defaults changed since the owner last looked; a save or Acknowledge clears it.
  const attention = useApi<{ count: number }>('/settings/attention');
  useReloadOn(['policy'], attention.reload, 800);
  const settingsNews = attention.data?.count ?? 0;
  const [, setTick] = useState(0);
  useStreamEvent('unauthenticated', () => setTick((n) => n + 1));
  const live = {
    live: 'Live',
    connecting: 'Connecting…',
    reconnecting: 'Reconnecting…',
    ended: 'Signed out',
    outdated: 'Reload needed',
  }[status];

  return (
    <div className="shell">
      <a className="skip" href="#content">
        Skip to content
      </a>
      <aside className="sidebar">
        <div className="brand">
          LK-Bridge
          <small>Owner dashboard · v{session.version}</small>
        </div>
        <ProjectSwitcher />
        <Sidebar
          top={TOP_NAV}
          items={session.wikiMode === 'primary' ? NAV.filter((item) => item.to !== '/budgets') : NAV}
          path={path}
          badges={{
            '/review': wikiUnreviewed,
            '/settings': settingsNews,
            '/wiki-questions': questionsWaiting,
            '/wiki-feedback': feedbackOpen,
          }}
          badgeWords={{
            '/review': 'unreviewed',
            '/settings': 'with changed defaults',
            '/wiki-questions': 'waiting',
            '/wiki-feedback': 'open',
          }}
        />
        <div className="sidebar-foot">
          <span className="live" role="status" aria-label={`Live updates: ${live}`}>
            <span className={`dot dot-${status}`} aria-hidden="true" /> {live}
          </span>
          <button
            type="button"
            className="small"
            onClick={cycleTheme}
            aria-label={`Theme: ${theme}. Change theme`}
          >
            Theme: {theme}
          </button>
          <button type="button" className="small" onClick={() => void signOut(session)}>
            Sign out ({session.username})
          </button>
        </div>
      </aside>
      <main id="content">
        <SandboxVisibleBanner />
        {control}
        {/* Scoped pages wait for the project list; a new project remounts the page, so nothing of the last one stays. */}
        <RefreshReviewCount.Provider value={wikiReview.reload}>
          {/* DASH-3: a page that fails says so in its place; the sidebar and the rest of the shell stand. */}
          {ready ? (
            <PartBoundary key={selected ?? ''} resetKey={path}>
              <Routes key={selected ?? ''} session={session} />
            </PartBoundary>
          ) : (
            <Loading />
          )}
        </RefreshReviewCount.Provider>
      </main>
    </div>
  );
}

/** The dashboard's shell, or a page with a layout of its own (the reader) without it. */
function Frame({ session }: { session: SessionInfo }) {
  const { path } = useRoute();
  const bare = ROUTES.find(
    (r) => r.bare && (path === r.path || (r.prefix === true && path.startsWith(`${r.path}/`))),
  );
  const { selected } = useProject();
  const desk =
    path.startsWith('/workstreams') ||
    ['/review', '/wiki-questions', '/wiki-feedback', '/enrichment'].includes(path);
  return bare ? (
    <>{bare.render(session)}</>
  ) : (
    <LiveReader wiki={selected ?? undefined} enabled pauseControl={desk}>
      {(control) => <Shell session={session} control={control} />}
    </LiveReader>
  );
}

export function App({ session, createSource }: { session: SessionInfo; createSource?: SourceFactory }) {
  // DASH-3: the last resort: nothing that fails below ever turns the whole dashboard white.
  return (
    <PartBoundary whole>
      <ToastProvider>
        <ConfirmProvider>
          <Router>
            <StreamProvider {...(createSource ? { createSource } : {})}>
              <ProjectProvider>
                <ReauthProvider totp={session.totpEnabled === true}>
                  <Frame session={session} />
                </ReauthProvider>
              </ProjectProvider>
            </StreamProvider>
          </Router>
        </ConfirmProvider>
      </ToastProvider>
    </PartBoundary>
  );
}
