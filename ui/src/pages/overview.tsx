import { EnrichmentSection } from '../reader/enrichment-overview';
import { useEffect, useRef } from 'react';
import { api, inBackground } from '../api';
import { useStream } from '../stream';
import type { WikiChange } from '../../../src/wiki/events';
import type { Resource } from '../hooks';
import {
  Badge,
  ErrorNote,
  Gauge,
  Loading,
  PageHeader,
  ProjectStatusBadge,
  RefreshError,
} from '../components';
import { fmtAgo, fmtInt, fmtTime } from '../format';
import { useNow } from '../hooks';
import { useLiveBudget, useProject, useProjectApi, useScopedApi } from '../project';
import { Link } from '../router';
import { WaitReasons } from './budgets';
import { frozenSince } from '../frozen';
import type { LastSweep, Overview, ProjectStatusSummary } from '../types';

/** Every project whose status is not `active` (a refused key, a mismatched id, not checked yet, no key), with why. */
function ProjectsAttention({ projects }: { projects: ProjectStatusSummary[] }) {
  // A removed (archived) project needs nothing: its history is kept on purpose.
  const attention = projects.filter((p) => p.status !== 'active' && p.status !== 'archived');
  if (attention.length === 0) return null;
  return (
    <section className="card card-alert" aria-labelledby="attention-h">
      <h2 id="attention-h">
        {attention.length === 1 ? 'A project needs attention' : `${attention.length} projects need attention`}
      </h2>
      <ul className="plain">
        {attention.map((p) => (
          <li key={p.name} data-project={p.name}>
            <strong>{p.name}</strong> <ProjectStatusBadge status={p.status} />
            {p.isDefault && <> (the default project)</>}
            {p.reason && <div>{p.reason}</div>}
          </li>
        ))}
      </ul>
      <p className="small-text">
        A stopped project is not served until its key is fixed; the others carry on. The{' '}
        <Link to="/projects">Projects</Link> page shows each key and can check it again.
      </p>
    </section>
  );
}

/**
 * OPS2: keys can now be changed from the dashboard, so the owner's sign-in guards them. While the authenticator is off,
 * the Overview recommends it strongly; it also shows any problem with the encrypted secret store, and any difference
 * between the env file and the store (the stored value wins).
 */
function SecurityAdvice({ security }: { security: Overview['security'] }) {
  if (!security) return null;
  return (
    <>
      {!security.totpEnabled && (
        <section className="card card-alert" aria-labelledby="totp-advice-h" data-testid="totp-advice">
          <h2 id="totp-advice-h">Turn on the authenticator app</h2>
          <p>
            API keys can be added and replaced from this dashboard now, so your password alone guards every
            project. An authenticator app on your phone stops anyone who learns it. It takes a minute:{' '}
            <Link to="/account">Account</Link>, then “Set up the authenticator”.
          </p>
        </section>
      )}
      {security.storeProblem && (
        <section className="card card-alert" aria-labelledby="store-h">
          <h2 id="store-h">The encrypted secret store needs attention</h2>
          <p>{security.storeProblem}</p>
        </section>
      )}
      {security.warnings.length > 0 && (
        <section className="card" aria-labelledby="sec-warn-h">
          <h2 id="sec-warn-h">The env file and the store differ</h2>
          <ul className="plain">
            {security.warnings.map((w) => (
              <li key={w} className="small-text">
                {w}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/**
 * v2 E1b: a broken backup must not go unnoticed. The off-site copy's card turns red when Google refused the saved sign-in
 * ("Reconnect"), when the last good copy on Drive is older than the setting (2 days), or when the last verify found
 * problems; amber for a failed copy or an unfinished set-up.
 */
function OffsiteAdvice({ offsite }: { offsite: Overview['offsite'] }) {
  if (!offsite || offsite.state === 'ok') return null;
  if (offsite.state === 'not_set_up') {
    return (
      <section className="card" aria-labelledby="offsite-advice-h" data-testid="offsite-advice">
        <h2 id="offsite-advice-h">Off-site copy</h2>
        <p className="small-text">
          {offsite.messages[0]} <Link to="/offsite">Set it up</Link>.
        </p>
      </section>
    );
  }
  return (
    <section className="card card-alert" aria-labelledby="offsite-advice-h" data-testid="offsite-advice">
      <h2 id="offsite-advice-h">
        {offsite.state === 'bad' ? 'The off-site backup needs attention' : 'The off-site backup: a warning'}
      </h2>
      <ul className="plain">
        {offsite.messages.map((m) => (
          <li key={m}>{m}</li>
        ))}
      </ul>
      <p className="small-text">
        <Link to="/offsite">Open the Off-site copy page</Link>
      </p>
    </section>
  );
}

/**
 * BACKUP-1 (issue #321): the disk where the databases live, beside the off-site health: amber below the disk warning
 * setting, red below what a night's backup needs. Nothing while there is room.
 */
function DiskAdvice({ disk }: { disk: Overview['disk'] }) {
  if (!disk || disk.state === 'ok' || disk.messages.length === 0) return null;
  return (
    <section className="card card-alert" aria-labelledby="disk-advice-h" data-testid="disk-advice">
      <h2 id="disk-advice-h">
        {disk.state === 'bad' ? 'The disk is nearly full' : 'The disk is filling up'}
      </h2>
      <ul className="plain">
        {disk.messages.map((m) => (
          <li key={m}>{m}</li>
        ))}
      </ul>
    </section>
  );
}

function SweepReport({ sweep }: { sweep: LastSweep | null }) {
  if (!sweep)
    return (
      <p className="sweep-report">
        <strong>Last sweep</strong> · No run recorded
      </p>
    );
  const { counts, handedOut, finishedAt, labels } = sweep;
  const missing = handedOut - counts.reviewed;
  const status =
    finishedAt === null
      ? 'Last activity ' + fmtTime(sweep.lastActivity)
      : (missing ? `Finished with ${missing} unreviewed` : 'Finished') + ' · ' + fmtTime(finishedAt);
  return (
    <section className="sweep-report" aria-labelledby="last-sweep">
      <div className="row row-between">
        <h3 id="last-sweep">Last sweep</h3>
        <span className="small-text muted">{status}</span>
      </div>
      <div className="sweep-groups">
        {(['reviewed', 'clean', 'fixed', 'asked', 'left'] as const).map((group) => {
          const all = group === 'reviewed';
          const pages = all ? sweep.reviewed : sweep.reviewed.filter((r) => r.outcome === group);
          return (
            <details key={group}>
              <summary>
                <strong>{counts[group]}</strong> {all ? `of ${handedOut} handed out were reviewed` : group}
              </summary>
              {pages.length === 0 ? (
                <p className="muted">No pages in this group.</p>
              ) : (
                <ul className="plain stack">
                  {pages.map((r) => (
                    <li key={r.entity}>
                      <Link to={'/w/' + r.entity}>{r.name}</Link>
                      {all && <> · {r.outcome}</>}
                      {r.unverified && <strong> · Unverified handout</strong>}
                      {r.note && <div>{r.note}</div>}
                      {r.revisions.map((uid) => (
                        <div key={uid}>
                          Fix · <Link to={'/review?revision=' + uid}>{labels[uid] || uid}</Link>
                        </div>
                      ))}
                      {r.questions.map((uid) => (
                        <div key={uid}>
                          Question · <Link to={'/wiki-questions?question=' + uid}>{labels[uid] || uid}</Link>
                        </div>
                      ))}
                      {r.outcome === 'left' && <div>{r.text ?? r.finding ?? 'No finding recorded'}</div>}
                      {r.unread.map((uid) => (
                        <div key={uid}>
                          Changed during review ·{' '}
                          <Link to={'/review?revision=' + uid}>{labels[uid] || uid}</Link>
                        </div>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </details>
          );
        })}
      </div>
    </section>
  );
}

/**
 * W4f (ADR 0135): the Wiki card, first on the Overview: since when the wiki is primary (moved here from the shadow
 * sync's Wiki page, which is gone), the way in to the reader, and what waits for the owner, each a link to its page.
 */
function WikiCard({ wiki }: { wiki: NonNullable<Overview['wiki']> }) {
  const counts: { n: number; one: string; many: string; to: string; id: string }[] = [
    {
      n: wiki.unreviewedRevisions,
      one: 'revision not reviewed',
      many: 'revisions not reviewed',
      to: '/review',
      id: 'wiki-unreviewed',
    },
    {
      n: wiki.questionsWaiting,
      one: 'question waiting',
      many: 'questions waiting',
      to: '/wiki-questions',
      id: 'wiki-questions',
    },
    {
      n: wiki.openFeedback,
      one: 'open feedback entry',
      many: 'open feedback entries',
      to: '/wiki-feedback',
      id: 'wiki-feedback',
    },
    {
      n: wiki.unreviewedImages,
      one: 'unreviewed image',
      many: 'unreviewed images',
      to: '/w/gallery',
      id: 'wiki-images',
    },
  ];
  return (
    <section className="card" aria-labelledby="wiki-card-h" data-testid="wiki-card">
      <div className="row row-between">
        <h2 id="wiki-card-h">Wiki</h2>
        <Link to="/w" className="button-link" data-testid="read-the-wiki">
          Read the wiki
        </Link>
      </div>
      <p data-testid="wiki-primary-since">
        {wiki.mode === 'primary' ? (
          <>
            {wiki.name} is primary since <strong>{frozenSince(wiki.primarySince)}</strong>: it holds the
            canon, and LegendKeeper is frozen.
          </>
        ) : (
          <>{wiki.name} is a shadow of LegendKeeper until the switch-over.</>
        )}
      </p>
      <ul className="plain stack" data-testid="wiki-counts">
        {counts.map((c) => (
          <li key={c.id} data-testid={c.id}>
            <Link to={c.to}>
              <strong>{fmtInt(c.n)}</strong> {c.n === 1 ? c.one : c.many}
            </Link>
          </li>
        ))}
      </ul>
      {wiki.enrichment && <EnrichmentSection types={wiki.enrichment} />}
      {wiki.mode === 'primary' && <SweepReport key={wiki.lastSweep?.run} sweep={wiki.lastSweep} />}
    </section>
  );
}

type WikiCardData = NonNullable<Overview['wiki']>;
type Part = Exclude<keyof WikiCardData, 'name' | 'mode' | 'primarySince'>;

function useOverviewUpdates(resource: Resource<Overview>) {
  const { selected, withProject } = useProject();
  const { subscribe, epoch } = useStream();
  const latest = useRef(resource);
  latest.current = resource;
  const path = withProject('/overview');
  useEffect(() => {
    const parts = new Set<Part>();
    let full = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: AbortController | undefined;
    // A fixed window also flushes during continuous writes. Keep the union
    // of the changes arriving while another request is still in flight.
    const schedule = () => {
      if (timer !== undefined || (!full && !parts.size)) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (pending || latest.current.loading) return schedule();
        if (full || !latest.current.data?.wiki) {
          full = false;
          parts.clear();
          inBackground(latest.current.reload);
          return;
        }
        const controller = new AbortController();
        pending = controller;
        const url = path + (path.includes('?') ? '&' : '?') + 'parts=' + [...parts].join(',');
        parts.clear();
        const base = latest.current.data;
        void api
          .get<{ wiki: Partial<WikiCardData> | null }>(url, { own: true, signal: controller.signal })
          .then(
            (patch) => {
              if (!controller.signal.aborted)
                latest.current.set((old) =>
                  old === base && old.wiki && patch.wiki
                    ? { ...old, wiki: { ...old.wiki, ...patch.wiki } }
                    : old,
                );
            },
            () => {
              if (!controller.signal.aborted) {
                full = true;
                schedule();
              }
            },
          )
          .finally(() => {
            pending = undefined;
          });
      }, 3000);
    };
    const project = subscribe('project', () => {
      full = true;
      schedule();
    });
    const wiki = subscribe<WikiChange>('wiki', ({ wiki, change, scope, sweep }) => {
      if (selected && wiki && wiki !== selected) return;
      const applied = change === 'applied' || change === 'reverted';
      if (applied || scope?.reviews) parts.add('unreviewedRevisions');
      if (change === 'question' || scope?.questions || (applied && !scope)) parts.add('questionsWaiting');
      if (change === 'feedback' || scope?.feedback) parts.add('openFeedback');
      if (scope?.images || (change === 'images' && !scope?.progress) || (applied && !scope))
        parts.add('unreviewedImages');
      if (change === 'enrichment' || scope?.types) parts.add('enrichment');
      if (sweep) parts.add('lastSweep');
      schedule();
    });
    return () => {
      project();
      wiki();
      clearTimeout(timer);
      pending?.abort();
    };
  }, [subscribe, path, selected, epoch]);
}

export function OverviewPage({ primary = false }: { primary?: boolean }) {
  return primary ? <OverviewContent primary live={null} /> : <LiveOverview />;
}
function LiveOverview() {
  const live = useLiveBudget();
  return <OverviewContent primary={false} live={live} />;
}
function OverviewContent({ primary, live }: { primary: boolean; live: ReturnType<typeof useLiveBudget> }) {
  const { selected } = useProject();
  const o = useScopedApi<Overview>('/overview');
  const papi = useProjectApi();
  useOverviewUpdates(o);

  const now = useNow();

  if (o.error && o.data === undefined) return <ErrorNote error={o.error} onRetry={o.reload} />;
  if (!o.data) return <Loading />;
  const d = o.data;
  const budget = d.budget;
  const gauges = budget ? (live ? budget.gauges.map((g) => live.snapshot.tiers[g.tier]) : budget.gauges) : [];
  const queues = live?.snapshot.queues ?? budget?.queues;
  const waits = live?.snapshot.waits ?? budget?.waits;
  const perMinute = live?.writesPerMinute ?? d.writes.perMinute;
  const h = d.health;

  return (
    <>
      <RefreshError of={o} />
      <PageHeader title="Overview" project={selected}>
        <button
          type="button"
          className="small"
          onClick={() => {
            // PERF-4: only Refresh asks LegendKeeper while the wiki is primary; the page then reloads as usual.
            void papi
              .get('/overview?refresh=true')
              .catch(() => undefined)
              .finally(o.reload);
          }}
        >
          Refresh
        </button>
      </PageHeader>

      {d.wiki && <WikiCard wiki={d.wiki} />}
      <SecurityAdvice security={d.security} />
      <OffsiteAdvice offsite={d.offsite} />
      <DiskAdvice disk={d.disk} />
      <ProjectsAttention projects={d.projects ?? []} />

      <div className="grid">
        <section className="card" aria-labelledby="health-h">
          <h2 id="health-h">Health</h2>
          <div className="stack">
            <div className="row">
              <span>LegendKeeper</span>
              {h.reachable === null ? (
                <Badge>not checked</Badge>
              ) : h.reachable ? (
                <Badge tone="ok">reachable</Badge>
              ) : (
                <Badge tone="bad">unreachable</Badge>
              )}
            </div>
            <div className="row">
              <span>Key role</span>
              <Badge tone={h.keyRole === 'ADMIN' ? 'ok' : h.keyRole === 'MEMBER' ? 'warn' : 'neutral'}>
                {h.keyRole}
              </Badge>
            </div>
            <div className="row">
              <span>Plan</span>
              <Badge tone={h.plan === 'ok' ? 'ok' : h.plan === 'unpaid' ? 'bad' : 'neutral'}>
                {h.plan === 'ok' ? 'paid plan' : h.plan === 'unpaid' ? 'paid plan needed' : 'unknown'}
              </Badge>
            </div>
            {h.projectName && <p className="muted small-text">Project: {h.projectName}</p>}
            {h.note && <p className="note note-warn small-text">{h.note}</p>}
            <p className="muted small-text">
              {h.checkedAt === null ? 'Not checked yet.' : `Checked ${fmtAgo(h.checkedAt, now)}.`}
            </p>
          </div>
        </section>

        <section className="card" aria-labelledby="mode-h">
          <h2 id="mode-h">Writing</h2>
          <div className="stack">
            <div className="row">
              <span>Writes in the last minute</span>
              <strong>{fmtInt(perMinute)}</strong>
            </div>
            <p className="small-text">
              {!primary && (
                <>
                  <Link to="/budgets">Request budgets</Link> ·{' '}
                </>
              )}
              <Link to="/settings">Settings</Link>
            </p>
          </div>
        </section>
      </div>

      {!primary && (
        <section className="card mt" aria-labelledby="budget-h">
          <div className="row row-between">
            <h2 id="budget-h">Request budget</h2>
            <Link to="/budgets">All tiers</Link>
          </div>
          {budget && queues ? (
            <>
              <div className="grid">
                {gauges.map((g) => (
                  <Gauge key={g.tier} tier={g} now={now} />
                ))}
              </div>
              <p className="muted small-text">
                Waiting for budget: interactive {queues.P1} · legacy queue {queues.P2} · maintenance{' '}
                {queues.P3} · bulk {queues.P4} · dashboard {queues.P0}
              </p>
              <WaitReasons waits={waits} />
            </>
          ) : (
            <p className="muted">
              No budget to show: this project’s key is not in use now, so nothing is sent to LegendKeeper for
              it.
            </p>
          )}
        </section>
      )}
    </>
  );
}
