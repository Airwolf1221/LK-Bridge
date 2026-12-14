import { useEffect } from 'react';
import { background } from '../api';
import { frozenSince } from '../frozen';
import { Badge, Button, ErrorNote, Loading, PageHeader, useAction, useToast } from '../components';
import { fmtAgo, fmtDuration, fmtInt, fmtTime } from '../format';
import { useNow } from '../hooks';
import { useProject, useProjectApi, useScopedApi } from '../project';
import { Link } from '../router';

/**
 * OPS1 (ADR 0111; docs/dashboard.md › Wiki): the wiki's shadow sync in plain words, and "Catch up now", which re-imports
 * the wiki from the snapshots the bridge holds (unchanged pages skipped) and fetches every missing image through the
 * governor (what the runbook's two console lines did before 13 December 2026). While a catch-up runs the page shows its
 * progress, then its result, without reloading. When the wiki or the sync is off, or the wiki has not been imported
 * into the bridge's own file, it says so and what to do.
 */

interface Progress {
  phase: 'reading' | 'planning' | 'entities' | 'images' | 'pages' | 'finishing';
  /** OPS3 (ADR 0115): creating the entities the wiki does not have yet (a first import), with its own count. */
  entities?: { done: number; total: number };
  pages: { done: number; total: number };
  images: { done: number; total: number };
}

interface RunView {
  kind: 'full' | 'change' | 'check';
  label: string;
  startedAt: number;
  finishedAt: number | null;
  snapshot: string | null;
  snapshotTakenAt: number | null;
  revisions: number;
  pages: number;
  result: string;
  ok: boolean;
}

interface CatchUpResult {
  requestedAt: number;
  startedAt: number | null;
  finishedAt: number;
  ok: boolean;
  summary: string;
  fetched: number;
  stillMissing: number;
  revisions: number;
  failures: number;
}

export interface WikiStatus {
  project: string;
  wikiEnabled: boolean;
  syncEnabled: boolean;
  imported: boolean;
  blocked: { code: string; message: string; todo: string } | null;
  summary: string;
  lastRun: RunView | null;
  lastWrite: RunView | null;
  waiting: { changeSnapshots: number; pages: number; since: number | null; missingImages: number | null };
  running: {
    kind: 'catch-up' | 'change' | 'check';
    label: string;
    startedAt: number;
    progress: Progress;
  } | null;
  catchUpRequestedAt: number | null;
  lastCatchUp: CatchUpResult | null;
  /** W4b.2 (ADR 0121): the wiki's mode, and when it became primary (shown instead of the catch-up in primary). */
  mode?: 'shadow' | 'primary';
  primarySince?: number | null;
  /** OPS3 (ADR 0115): another writer holds the wiki's lock: who, running or frozen, and the fix. */
  heldBy: { message: string; frozen: boolean; since: number } | null;
  images: {
    clean: boolean;
    verdict: string;
    assets: { total: number; local: number; missing: number; refused: number };
    blocks: { total: number; local: number; awaiting: number; broken: number };
    files: { total: number; missing: number };
    addresses: number;
    checkedAt: string;
  } | null;
  imagesError: string | null;
  fullReport: string;
}

const PHASE: Record<Progress['phase'], string> = {
  reading: 'Reading the snapshots',
  planning: 'Planning the pages',
  entities: 'Creating the entities the wiki does not have yet',
  images: 'Settling the images (from the snapshots first, then fetched through the governor)',
  pages: 'Writing the pages that changed',
  finishing: 'Finishing (documents, links and tags)',
};

const DOCS = 'https://github.com/Airwolf1221/LK-Bridge/blob/main/docs';

export function WikiPage() {
  const s = useScopedApi<WikiStatus>('/wiki/status');
  const { selected } = useProject();
  const projectApi = useProjectApi();
  const { run, busy } = useAction();
  const toast = useToast();
  const now = useNow(30_000);
  const d = s.data;
  const active = d ? d.running !== null || d.catchUpRequestedAt !== null : false;
  // While a catch-up or any sync run is going, look again every two seconds: the page's own refresh (CR-2026-11-R4).
  useEffect(() => {
    if (!active) return;
    const t = setInterval(background(s.reload), 2000);
    return () => clearInterval(t);
  }, [active, s.reload]);

  if (s.error) return <ErrorNote error={s.error} onRetry={s.reload} />;
  if (!d) return <Loading />;

  const catchUp = () =>
    void run(() => projectApi.post<{ queued: boolean; already: boolean }>('/wiki/images/fetch')).then((r) => {
      if (!r) return;
      toast('ok', r.already ? 'A catch-up is already queued or running.' : 'Catch-up started.');
      s.reload();
    });

  return (
    <>
      <PageHeader title="Wiki" project={selected}>
        <button type="button" className="small" onClick={s.reload}>
          Refresh
        </button>
      </PageHeader>
      <p className="muted">
        The bridge’s own wiki follows LegendKeeper through the shadow sync: each change snapshot’s pages are
        re-imported, and each full snapshot is checked for drift.{' '}
        <a href={`${DOCS}/runbook-deploy.md#wiki-images`} target="_blank" rel="noreferrer">
          Runbook
        </a>
      </p>
      <p className="muted">
        Agents try their changes in the trial wiki, a copy of this one: clone it, throw it away and review
        every change on <Link to="/wiki-review">Wiki review</Link>.
      </p>

      <section
        className={`card ${d.blocked ? 'card-alert' : ''}`}
        aria-labelledby="wiki-state-h"
        data-testid="wiki-state"
      >
        <h2 id="wiki-state-h">Shadow sync</h2>
        <p data-testid="wiki-summary">
          <Badge tone={d.blocked ? 'warn' : d.syncEnabled ? 'ok' : 'neutral'}>
            {d.syncEnabled ? 'On' : 'Off'}
          </Badge>{' '}
          {d.summary}
        </p>
        {d.blocked && (
          <p className="note note-warn" data-testid="wiki-blocked">
            <strong>What to do:</strong> {d.blocked.todo}
          </p>
        )}
        {!d.blocked || d.blocked.code === 'WIKI_SYNC_OFF' ? (
          <dl className="facts">
            <dt>Last run</dt>
            <dd data-testid="wiki-last-run">
              {d.lastRun ? (
                <>
                  {d.lastRun.label}, {fmtTime(d.lastRun.startedAt)} ({fmtAgo(d.lastRun.startedAt, now)})
                  {d.lastRun.finishedAt !== null && (
                    <> · took {fmtDuration(d.lastRun.finishedAt - d.lastRun.startedAt)}</>
                  )}
                  {d.lastRun.snapshot && (
                    <>
                      {' '}
                      · from snapshot <code>{d.lastRun.snapshot}</code>
                      {d.lastRun.snapshotTakenAt !== null && (
                        <> (taken {fmtTime(d.lastRun.snapshotTakenAt)})</>
                      )}
                    </>
                  )}
                  <br />
                  <Badge tone={d.lastRun.ok ? 'ok' : 'warn'}>
                    {d.lastRun.ok ? 'Result' : 'Problem'}
                  </Badge>{' '}
                  {d.lastRun.result}
                </>
              ) : (
                'None yet.'
              )}
            </dd>
            <dt>Waiting</dt>
            <dd data-testid="wiki-waiting">
              {d.waiting.changeSnapshots === 0 && !d.waiting.missingImages ? (
                'Nothing.'
              ) : (
                <ul className="plain">
                  {d.waiting.changeSnapshots > 0 && (
                    <li>
                      {fmtInt(d.waiting.pages)} page{d.waiting.pages === 1 ? '' : 's'} from{' '}
                      {fmtInt(d.waiting.changeSnapshots)} change snapshot
                      {d.waiting.changeSnapshots === 1 ? '' : 's'} not yet caught up
                    </li>
                  )}
                  {d.waiting.missingImages ? (
                    <li>
                      {fmtInt(d.waiting.missingImages)} missing image
                      {d.waiting.missingImages === 1 ? '' : 's'}
                    </li>
                  ) : null}
                </ul>
              )}
            </dd>
            <dt>Last catch-up</dt>
            <dd data-testid="wiki-last-catch-up">
              {d.lastCatchUp ? (
                <>
                  <Badge tone={d.lastCatchUp.ok ? 'ok' : 'bad'}>{d.lastCatchUp.ok ? 'Done' : 'Failed'}</Badge>{' '}
                  {fmtTime(d.lastCatchUp.finishedAt)} ({fmtAgo(d.lastCatchUp.finishedAt, now)}
                  {d.lastCatchUp.startedAt !== null && (
                    <>, took {fmtDuration(d.lastCatchUp.finishedAt - d.lastCatchUp.startedAt)}</>
                  )}
                  ): {d.lastCatchUp.summary}
                </>
              ) : (
                'None since the bridge last started.'
              )}
            </dd>
          </dl>
        ) : null}
      </section>

      {d.mode === 'primary' ? (
        <section className="card" aria-labelledby="wiki-primary-h" data-testid="wiki-primary">
          <h2 id="wiki-primary-h">The wiki is primary</h2>
          <p>
            The wiki has held the canon since{' '}
            <strong data-testid="wiki-primary-since">{frozenSince(d.primarySince ?? null)}</strong>.
            LegendKeeper is frozen: nothing is written to it, and there is nothing to catch up from it. The
            nightly full snapshot goes on as the backup.
          </p>
        </section>
      ) : (
        <section className="card" aria-labelledby="wiki-catch-up-h" data-testid="wiki-catch-up">
          <h2 id="wiki-catch-up-h">Catch up now</h2>
          <p className="small-text">
            Imports the wiki again from the snapshots the bridge already holds (pages that have not changed
            are skipped), then fetches every missing image through the governor, paced and budgeted like any
            other read. Nothing is written to LegendKeeper.
          </p>
          {d.heldBy && (
            <p className={d.heldBy.frozen ? 'note note-bad' : 'note note-warn'} data-testid="wiki-held">
              <Badge tone={d.heldBy.frozen ? 'bad' : 'warn'}>
                {d.heldBy.frozen ? 'Held: frozen' : 'Held'}
              </Badge>{' '}
              {d.heldBy.message.replace(/[;,]? then run this again\.$/, '.')} The sync and catch-ups wait
              until it is free.
            </p>
          )}
          {d.running ? (
            <RunningCard running={d.running} now={now} />
          ) : d.catchUpRequestedAt !== null ? (
            <p className="note" data-testid="wiki-queued">
              A catch-up is queued (asked for at {fmtTime(d.catchUpRequestedAt)}); it starts when the run in
              progress ends.
            </p>
          ) : null}
          <div className="actions">
            <Button
              variant="primary"
              busy={busy}
              disabled={d.blocked !== null || d.catchUpRequestedAt !== null}
              onClick={catchUp}
              data-testid="wiki-catch-up-button"
            >
              Catch up now
            </Button>
          </div>
          {d.blocked && <p className="muted small-text">Not available: {d.blocked.message}</p>}
        </section>
      )}

      {d.imported && (
        <section className="card" aria-labelledby="wiki-images-h" data-testid="wiki-images">
          <h2 id="wiki-images-h">Image completeness</h2>
          {d.images ? (
            <>
              <p>
                <Badge tone={d.images.clean ? 'ok' : 'warn'}>{d.images.clean ? 'Clean' : 'Not clean'}</Badge>{' '}
                {d.images.verdict}
              </p>
              <dl className="facts">
                <dt>LegendKeeper images</dt>
                <dd>
                  {fmtInt(d.images.assets.total)} listed, {fmtInt(d.images.assets.local)} held,{' '}
                  {fmtInt(d.images.assets.missing)} missing, {fmtInt(d.images.assets.refused)} refused
                </dd>
                <dt>Image blocks</dt>
                <dd>
                  {fmtInt(d.images.blocks.total)} in current content, {fmtInt(d.images.blocks.local)} open a
                  local file, {fmtInt(d.images.blocks.awaiting)} awaiting download,{' '}
                  {fmtInt(d.images.blocks.broken)} broken
                </dd>
                <dt>Files</dt>
                <dd>
                  {fmtInt(d.images.files.total)} used, {fmtInt(d.images.files.missing)} missing
                </dd>
                <dt>LegendKeeper addresses left</dt>
                <dd>{fmtInt(d.images.addresses)}</dd>
              </dl>
              <p className="muted small-text">
                The quick check (files present, not re-hashed), {fmtTime(Date.parse(d.images.checkedAt))}.{' '}
                <a href={d.fullReport} target="_blank" rel="noreferrer" data-testid="wiki-full-report">
                  The full report
                </a>{' '}
                re-hashes every file, so it takes longer.
              </p>
            </>
          ) : d.imagesError ? (
            <p className="note note-warn">The completeness report could not be made: {d.imagesError}</p>
          ) : (
            <p className="muted">No completeness report: the wiki’s image directory is not set.</p>
          )}
        </section>
      )}
    </>
  );
}

function RunningCard({ running, now }: { running: NonNullable<WikiStatus['running']>; now: number }) {
  const p = running.progress;
  const elapsed = Math.max(0, Date.now() - running.startedAt);
  return (
    <div className="note" data-testid="wiki-running">
      <p>
        <Badge tone="info">Running</Badge> {running.label}, since {fmtTime(running.startedAt, now)} (
        {fmtDuration(elapsed)}). {PHASE[p.phase]}…
      </p>
      {p.entities && p.entities.total > 0 && (
        <p data-testid="wiki-progress-entities">
          Entities created: {fmtInt(p.entities.done)} of {fmtInt(p.entities.total)}{' '}
          <progress max={p.entities.total} value={p.entities.done} aria-label="Entities created" />
        </p>
      )}
      <p data-testid="wiki-progress-pages">
        Pages: {fmtInt(p.pages.done)} of {p.pages.total ? fmtInt(p.pages.total) : '…'}{' '}
        <progress max={p.pages.total || 1} value={p.pages.done} aria-label="Pages done" />
      </p>
      <p data-testid="wiki-progress-images">
        Images: {fmtInt(p.images.done)} of {p.images.total ? fmtInt(p.images.total) : '…'}{' '}
        <progress max={p.images.total || 1} value={p.images.done} aria-label="Images done" />
      </p>
    </div>
  );
}
