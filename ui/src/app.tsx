import { useEffect, useState, type ReactNode } from 'react';
import { ConfirmProvider, Loading, ToastProvider } from './components';
import { PROJECT_STATUS_LABELS, fmtAgo } from './format';
import { Link, Router, useRoute } from './router';
import { Sidebar, type NavItem } from './sidebar';
import { StreamProvider, useStream, useStreamEvent, type SourceFactory } from './stream';
import { useApi, useNow, useReloadOn } from './hooks';
import { ProjectProvider, useProject, useScopedApi } from './project';
import { ReauthProvider } from './reauth';
import { frozenSince } from './frozen';
import type { LkHistory, ProposalCounts, ReviewCounts, SessionInfo } from './types';
import { AccountPage } from './pages/account';
import { BudgetsPage } from './pages/budgets';
import { ClientsPage } from './pages/clients';
import { ErrorsPage } from './pages/errors';
import { JobsPage } from './pages/jobs';
import { JournalPage } from './pages/journal';
import { ToolCallsPage } from './pages/toolcalls';
import { MaintenancePage } from './pages/maintenance';
import { MappingsPage } from './pages/mappings';
import { OverviewPage } from './pages/overview';
import { ProjectsPage } from './pages/projects';
import { ProposalsPage } from './pages/proposals';
import { ReviewPage } from './pages/review';
import { SettingsPage } from './pages/settings';
import { StagingPage } from './pages/staging';
import { AuditLogPage } from './pages/audit';
import { AuditsPage } from './pages/audits';
import { AppraisalPage } from './pages/appraisal';
import { SnapshotsPage } from './pages/snapshots';
import { OffsitePage } from './pages/offsite';
import { AssetsPage } from './pages/assets';
import { TreePage } from './pages/tree';
import { LifecyclePage } from './pages/lifecycle';
import { ChronologyPage } from './pages/chronology';
import { WritersPage } from './pages/writers';
import { PacksPage } from './pages/packs';
import { TaggingPage } from './pages/tagging';
import { ReferenceTypesPage } from './pages/reference-types';
import { IndexClassificationPage } from './pages/index-classification';
import { NationSubindexesPage } from './pages/nation-subindexes';
import { TemplatedNamesPage } from './pages/templated-names';
import { AutomationPage } from './pages/automation';
import { WorkstreamsPage } from './pages/workstreams';
import { EvaluationPanel } from './pages/evaluation';
import { InconsistenciesPage } from './pages/inconsistencies';
import { WikiReviewPage } from './pages/wiki-review';
import { WikiQuestionsPage } from './pages/wiki-questions';
import { WikiFeedbackPage } from './pages/wiki-feedback';
import { CleanupPage } from './pages/cleanup';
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
  { to: '/assets', label: 'Asset Tree', group: 'Assets' },
  { to: '/staging', label: 'Staging', group: 'Assets' },
  { to: '/offsite', label: 'Off-site copy', group: 'Backups & Recovery' },
  // W4c.5 (ADR 0126): the LegendKeeper-era Review (agents' direct writes), under the frozen LegendKeeper pages; the
  // wiki's Review (W3a's Wiki review rebuilt) has the Review place at the top.
  { to: '/lk-review', label: 'LegendKeeper review', group: 'LegendKeeper' },
  // W4f (ADR 0135): Proposals are LegendKeeper's; Jobs are watched, under Monitoring.
  { to: '/proposals', label: 'Proposals', group: 'LegendKeeper' },
  { to: '/jobs', label: 'Jobs', group: 'Monitoring' },
  { to: '/snapshots', label: 'Snapshots', group: 'Backups & Recovery' },
  { to: '/writers', label: 'Concurrent Writers', group: 'Limits' },
  { to: '/budgets', label: 'Request Budgets', group: 'Limits' },
  { to: '/audit', label: 'Audit log', group: 'Monitoring' },
  { to: '/errors', label: 'Errors', group: 'Monitoring' },
  { to: '/journal', label: 'Journal', group: 'Monitoring' },
  { to: '/tool-calls', label: 'Tool calls', group: 'Monitoring' },
  { to: '/workstreams', label: 'Workstreams', group: 'Monitoring' },
  { to: '/appraisal', label: 'Appraisal', group: 'Quality' },
  { to: '/audits', label: 'Audits', group: 'Quality' },
  { to: '/automation', label: 'Automation', group: 'Quality' },
  { to: '/evaluation', label: 'Evaluation', group: 'Quality' },
  // I1 (ADR 0094): the Inconsistencies page.
  { to: '/inconsistencies', label: 'Inconsistencies', group: 'Quality' },
  // I1.2 (ADR 0097): the current-canon clean-up.
  { to: '/cleanup', label: 'Clean-up', group: 'Quality' },
  { to: '/lifecycle', label: 'Archive and lifecycle', group: 'Repository' },
  { to: '/chronology', label: 'Chronology', group: 'Repository' },
  { to: '/tree', label: 'Repository Tree', group: 'Repository' },
  { to: '/tagging', label: 'Tagging', group: 'Repository' },
  { to: '/maintenance', label: 'Maintenance Jobs', group: 'Setup' },
  { to: '/packs', label: 'Packs', group: 'Setup' },
  { to: '/projects', label: 'Projects', group: 'Setup' },
  { to: '/mappings', label: 'Repository Mappings', group: 'Setup' },
  // v3 F6a (ADR 0076): the Reference Type vocabulary, next to Repository Mappings.
  { to: '/reference-types', label: 'Reference Types', group: 'Setup' },
  { to: '/index-classification', label: 'Index Classification', group: 'Setup' },
  // v3 F6c (ADR 0080): a nation's subindexes, beside Reference Types and Index Classification.
  { to: '/nation-subindexes', label: 'Nation Subindexes', group: 'Setup' },
  { to: '/templated-names', label: 'Templated Names', group: 'Setup' },
  { to: '/settings', label: 'Settings', group: 'Setup' },
];

/**
 * Page modules with no sidebar entry of their own, on purpose: each is reached from its parent page. A test fails when a
 * page module is neither routed from here nor listed below.
 */
export const SUB_PAGES: { module: string; parent: string }[] = [
  { module: 'evaluation-run', parent: '/evaluation' },
  { module: 'evaluation-compare', parent: '/evaluation' },
  { module: 'evaluation-shared', parent: '/evaluation' },
  { module: 'chronology-ties', parent: '/chronology' },
  // v3 F14 (ADR 0084): the Chronology page's migration map and prose cards.
  { module: 'chronology-prose', parent: '/chronology' },
  { module: 'undated-events', parent: '/chronology' },
  // v3 F4b (ADR 0064): "Pick the right value" on a consistency finding of the Audits page.
  { module: 'consistency-pick', parent: '/audits' },
  // C1.1 (ADR 0099): Edit and apply, on the Clean-up and Inconsistencies pages.
  { module: 'edit-apply', parent: '/cleanup' },
  { module: 'registry', parent: '/mappings' },
  // v3 F6c (ADR 0080): the Territories and nations card of Repository Mappings.
  { module: 'territories', parent: '/mappings' },
  // v3 F7 (ADR 0070, G3): the Outfits panel of the Asset Tree page.
  { module: 'outfits', parent: '/assets' },
  // v3 F7c (ADR 0075, Z6): the Image archives card of the Asset Tree page.
  { module: 'archives', parent: '/assets' },
];

/** The router's table: a path, whether its sub-paths (`/jobs/abc`) are served too, and the page. */
export const ROUTES: {
  path: string;
  prefix?: boolean;
  /** W4a: served without the dashboard's shell (the reader has a layout of its own). */
  bare?: boolean;
  /** W4b.2 (ADR 0121): LegendKeeper-era work: in primary the page says LegendKeeper is frozen and offers no actions. */
  lkEra?: boolean;
  render: (session: SessionInfo) => ReactNode;
}[] = [
  { path: '/', render: () => <OverviewPage /> },
  { path: '/jobs', prefix: true, render: () => <JobsPage /> },
  { path: '/audit', render: () => <AuditLogPage /> },
  { path: '/errors', render: () => <ErrorsPage /> },
  { path: '/budgets', render: () => <BudgetsPage /> },
  { path: '/writers', render: () => <WritersPage /> },
  { path: '/proposals', lkEra: true, render: () => <ProposalsPage /> },
  // W4c.5 (ADR 0126): Review is the wiki's; the LegendKeeper-era Review is read at /lk-review.
  { path: '/review', render: () => <WikiReviewPage /> },
  { path: '/lk-review', lkEra: true, render: () => <ReviewPage /> },
  { path: '/clients', render: (session) => <ClientsPage session={session} /> },
  { path: '/journal', render: () => <JournalPage /> },
  { path: '/packs', render: () => <PacksPage /> },
  { path: '/tool-calls', render: () => <ToolCallsPage /> },
  { path: '/evaluation', render: () => <EvaluationPage /> },
  { path: '/projects', render: () => <ProjectsPage /> },
  { path: '/tree', render: () => <TreePage /> },
  { path: '/lifecycle', render: () => <LifecyclePage /> },
  { path: '/chronology', lkEra: true, render: () => <ChronologyPage /> },
  { path: '/assets', render: () => <AssetsPage /> },
  { path: '/staging', lkEra: true, render: () => <StagingPage /> },
  { path: '/snapshots', render: () => <SnapshotsPage /> },
  { path: '/audits', lkEra: true, render: () => <AuditsPage /> },
  { path: '/appraisal', lkEra: true, render: () => <AppraisalPage /> },
  { path: '/tagging', lkEra: true, render: () => <TaggingPage /> },
  { path: '/automation', lkEra: true, render: () => <AutomationPage /> },
  { path: '/workstreams', render: () => <WorkstreamsPage /> },
  { path: '/offsite', render: () => <OffsitePage /> },
  { path: '/settings', render: () => <SettingsPage /> },
  { path: '/account', render: () => <AccountPage /> },
  { path: '/maintenance', render: () => <MaintenancePage /> },
  { path: '/mappings', prefix: true, render: () => <MappingsPage /> },
  { path: '/reference-types', lkEra: true, render: () => <ReferenceTypesPage /> },
  { path: '/index-classification', lkEra: true, render: () => <IndexClassificationPage /> },
  { path: '/nation-subindexes', lkEra: true, render: () => <NationSubindexesPage /> },
  { path: '/templated-names', lkEra: true, render: () => <TemplatedNamesPage /> },
  { path: '/inconsistencies', lkEra: true, render: () => <InconsistenciesPage /> },
  { path: '/wiki-questions', render: () => <WikiQuestionsPage /> },
  { path: '/wiki-feedback', render: () => <WikiFeedbackPage /> },
  { path: '/cleanup', lkEra: true, render: () => <CleanupPage /> },
  { path: '/w', prefix: true, bare: true, render: () => <ReaderPage /> },
];

/**
 * W4b.2 (ADR 0121): a LegendKeeper-era page in primary: the notice, then the page with its controls switched off (it still
 * shows its history; the server refuses its actions too).
 */
function LkFrozen({
  since,
  history,
  children,
}: {
  since: number | null;
  history: LkHistory | null;
  children: ReactNode;
}) {
  return (
    <>
      <p className="note note-warn" data-testid="lk-frozen">
        LegendKeeper is frozen since {frozenSince(since)}: the wiki is primary.
      </p>
      {history?.lkArchive ? (
        <p className="note" data-testid="lk-archived">
          {history.lkArchive.note}
        </p>
      ) : null}
      <fieldset disabled className="plain" data-testid="lk-frozen-page">
        {children}
      </fieldset>
    </>
  );
}

/**
 * OPS4 (ADR 0137): the Jobs and Maintenance pages in primary say the nightly full snapshot has stopped (naming the last
 * full one, which is kept) and, once the archive is made, where LegendKeeper's history before it went. W5a.3 (ADR
 * 0139): and which LegendKeeper jobs are stopped, and why.
 */
const LK_HISTORY_PAGES = ['/jobs', '/maintenance'];

function LkHistoryNotes({ history }: { history: LkHistory }) {
  return (
    <>
      <p className="note" data-testid="lk-snapshot-stopped">
        {history.snapshotNote}
      </p>
      {history.stoppedJobs ? (
        <p className="note" data-testid="lk-jobs-stopped">
          {history.stoppedJobs.note}
        </p>
      ) : null}
      {history.lkArchive ? (
        <p className="note" data-testid="lk-archived">
          {history.lkArchive.note}
        </p>
      ) : null}
    </>
  );
}

/** The Evaluation helper on a page of its own (it is also a panel on Tool calls), open from the start. */
function EvaluationPage() {
  return (
    <>
      <h1>Evaluation</h1>
      <EvaluationPanel defaultOpen />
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
  if (route?.lkEra === true && session.wikiMode === 'primary')
    return (
      <LkFrozen since={session.primarySince ?? null} history={session.lkHistory ?? null}>
        {route.render(session)}
      </LkFrozen>
    );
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
 * data yet, so they cannot be chosen. Other projects' pending proposals are listed under it.
 */
function ProjectSwitcher({ counts }: { counts: ProposalCounts | undefined }) {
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
  const elsewhere = Object.entries(counts?.byProject ?? {}).filter(([name, n]) => name !== selected && n > 0);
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
      {elsewhere.length > 0 && (
        <p className="muted small-text" data-testid="pending-elsewhere">
          Pending proposals elsewhere: {elsewhere.map(([name, n]) => `${name} ${n}`).join(', ')}
        </p>
      )}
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

function Shell({ session }: { session: SessionInfo }) {
  const { path } = useRoute();
  const { status } = useStream();
  const [theme, cycleTheme] = useTheme();
  const { ready, selected } = useProject();
  // The badge counts the selected project's pending proposals; `byProject` holds every project's.
  const counts = useScopedApi<ProposalCounts>('/proposals/counts');
  useReloadOn(['proposal', 'project'], counts.reload, 500);
  const pending = counts.data?.counts.pending ?? 0;
  // v3 F3.4 (ADR 0055): direct writes waiting for the owner's review; a job's end or a review changes it.
  const review = useScopedApi<ReviewCounts>('/review/counts');
  useReloadOn(['job', 'policy', 'project'], review.reload, 800);
  const unreviewed = review.data?.unreviewed ?? 0;
  // W4c.5 (ADR 0126): the wiki's revisions not reviewed yet.
  const wikiReview = useScopedApi<{ counts: { unreviewed: number } }>('/wiki/review?limit=1');
  useReloadOn(['wiki', 'project'], wikiReview.reload, 1000);
  const wikiUnreviewed = wikiReview.data?.counts.unreviewed ?? 0;
  // W4f (ADR 0135): the wiki's questions waiting for the owner (open questions; unresolved points are not counted).
  const questions = useScopedApi<{ total: number }>('/wiki/questions?state=open&limit=1');
  useReloadOn(['wiki', 'project'], questions.reload, 1000);
  const questionsWaiting = questions.data?.total ?? 0;
  // W4d.4 (ADR 0131): the wiki's feedback entries still open (observed or reproduced).
  const feedback = useScopedApi<{ open: number }>('/wiki/feedback?limit=1');
  useReloadOn(['wiki', 'project'], feedback.reload, 1000);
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
        <ProjectSwitcher counts={counts.data} />
        <Sidebar
          top={TOP_NAV}
          items={NAV}
          path={path}
          badges={{
            '/proposals': pending,
            '/review': wikiUnreviewed,
            '/lk-review': unreviewed,
            '/settings': settingsNews,
            '/wiki-questions': questionsWaiting,
            '/wiki-feedback': feedbackOpen,
          }}
          badgeWords={{
            '/review': 'unreviewed',
            '/lk-review': 'unreviewed',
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
        {/* Scoped pages wait for the project list; a new project remounts the page, so nothing of the last one stays. */}
        {ready ? <Routes key={selected ?? ''} session={session} /> : <Loading />}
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
  return bare ? <>{bare.render(session)}</> : <Shell session={session} />;
}

export function App({ session, createSource }: { session: SessionInfo; createSource?: SourceFactory }) {
  return (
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
  );
}
