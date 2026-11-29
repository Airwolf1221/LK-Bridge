/**
 * v3 F3.4 (ADR 0055 decision A): Review. At scope `write` an agent's ordinary changes go straight through, so this page
 * lists them afterwards: every job an agent ran directly, newest first, with the agent, the tool, the summary its
 * proposal would have shown and the pages it touched, each expandable to its diff. Mark reviewed (one, or all of the
 * filtered set, confirmed), or Revert (decision B: the shared `RevertButton`, also on the Jobs page). Approved proposals
 * are never listed: the owner saw them before they happened.
 *
 * v3 F12 (ADR 0081, D2): every direct write is here, canon and lifecycle changes and deletes included. The items are
 * grouped by workstream, then by connection (Claude or ChatGPT), each group with its own "Mark reviewed"; Revert shows
 * only on an item something of which can be put back; a page the job made lists each sidebar row on its own line.
 *
 * R4 A1-21: what a revert brings back after its job (a page made again from its copy, a document restored, an asset
 * uploaded again) is on the card: running, then the ids that changed; "reverted, incomplete" with what is not back, and
 * "Bring back the rest" to run those follow-ups again.
 */
import { useState } from 'react';
import { api, qs } from '../api';
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  ResumeCard,
  StatusBadge,
  useAction,
  useConfirm,
  useToast,
} from '../components';
import { fmtAgo, fmtTime, prettyJson } from '../format';
import { useNow } from '../hooks';
import { useProject, useProjectReloadOn, useScopedApi } from '../project';
import { Link } from '../router';
import type {
  ResumeView,
  ReviewChange,
  ReviewDetail,
  ReviewFollowUps,
  ReviewItem,
  ReviewResponse,
  RevertPreview,
  RevertTarget,
} from '../types';
import { MarkdownDiffView } from './proposals';
import { TextChangesList } from '../text-change';

const STATE_TEXT: Record<RevertTarget['state'], string> = {
  ready: 'will be put back',
  changed: 'changed since: not reverted',
  gone: 'gone: not reverted',
  not_revertible: 'not reverted',
  nothing_to_do: 'already as it was',
};

const STATE_TONE: Record<RevertTarget['state'], 'ok' | 'warn' | 'bad' | 'neutral'> = {
  ready: 'ok',
  changed: 'bad',
  gone: 'bad',
  not_revertible: 'warn',
  nothing_to_do: 'neutral',
};

const show = (v: unknown) =>
  v === null || v === undefined ? '(none)' : typeof v === 'string' ? v : prettyJson(v);

/**
 * Revert a finished direct-write job (owner): reads what a revert would do now (each target read live), asks for
 * confirmation (and, when some targets would not be reverted, a deliberate yes to a partial revert), and submits ONE revert
 * job (ADR 0081: no fresh code).
 */
export function RevertButton({
  jobId,
  project,
  onDone,
  className,
}: {
  jobId: string;
  project: string | null;
  onDone?: () => void;
  className?: string;
}) {
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const toast = useToast();
  const { withProject } = useProject();
  const start = async () => {
    const r = await run(() =>
      api.get<{ preview: RevertPreview }>(withProject(`/jobs/${encodeURIComponent(jobId)}/revert`, project)),
    );
    if (!r) return;
    const p = r.preview;
    if (!p.eligible.ok) {
      toast('error', p.eligible.message);
      return;
    }
    // v3 F3e (ADR 0059): a split's phase 1 that stopped before anything left its source: only the pages it made, which
    // are deleted (v3 F12, ADR 0081: at once, part of this confirmed Revert, each only while it is as the split made it).
    const made = p.split?.pagesMade ?? 0;
    if (p.ready === 0 && made > 0 && p.notReverted === 0) {
      const yes = await confirm({
        title: 'Revert this split?',
        message: (
          <p>
            Nothing had left the source, so there is nothing to put back. The {made} page
            {made === 1 ? '' : 's'} it made {made === 1 ? 'is' : 'are'} deleted (each only while it is exactly
            as the split made it; a copy is kept first).
          </p>
        ),
        confirmLabel: 'Delete them',
        danger: true,
      });
      if (!yes) return;
      const out = await run(() =>
        api.post<{ revert: { message: string } }>(
          withProject(`/jobs/${encodeURIComponent(jobId)}/revert`, project),
          { confirm: true, confirmPartial: false },
        ),
      );
      if (out) {
        toast('ok', out.revert.message);
        onDone?.();
      }
      return;
    }
    // CR-2026-11-R3 (R3-09): a split's phase 1 moved material (the source's edit and each destination's write are two
    // halves of one move), so it is reverted whole or not at all: never offered as a partial revert.
    if (p.split && p.notReverted > 0) {
      const why = p.targets.filter((t) => t.state !== 'ready' && t.state !== 'nothing_to_do');
      toast(
        'error',
        `This split is reverted whole or not at all, and ${p.notReverted} of the ${p.targets.length} things it changed cannot be put back: ${why.map((t) => `${t.page?.name ?? t.page?.id ?? 'no page'}: ${t.what} (${t.detail})`).join('; ')}. Nothing was reverted. Put those back as the split left them (a source phase 2 archived is unarchived first), or take what you need from the journal or a snapshot.`,
      );
      return;
    }
    if (p.ready === 0) {
      const why = p.targets.filter((t) => t.state !== 'nothing_to_do');
      toast(
        'error',
        why.length === 0
          ? 'Everything this job changed is already as it was before it.'
          : `Nothing of this job can be reverted: ${why.map((t) => `${t.what} (${t.detail})`).join('; ')}`,
      );
      return;
    }
    const partial = p.notReverted > 0;
    const ok = await confirm({
      title: partial ? 'Revert part of this job?' : 'Revert this job?',
      message: (
        <>
          <p>
            Each target is checked again inside the revert job before anything is written; an outside edit is
            never overwritten. The journal and the snapshots keep everything as it was.
          </p>
          {made > 0 && (
            <p data-testid="revert-split-pages">
              A split: once the revert has run, the {made} page{made === 1 ? '' : 's'} it made{' '}
              {made === 1 ? 'is' : 'are'} deleted (each only while it is exactly as the split made it; a copy
              is kept first).
            </p>
          )}
          <ul className="revert-targets">
            {p.targets.map((t) => (
              <li key={t.key} data-state={t.state}>
                <Badge tone={STATE_TONE[t.state]}>{STATE_TEXT[t.state]}</Badge>{' '}
                <strong>{t.page?.name ?? t.page?.id ?? 'no page'}</strong>: {t.what}
                <span className="muted small-text"> ({t.detail})</span>
                {t.instead && <span className="small-text"> Use {t.instead}.</span>}
                {t.differences && t.differences.length > 0 && (
                  <ul className="small-text">
                    {t.differences.slice(0, 5).map((d, i) => (
                      <li key={i}>
                        <span className="mono">{d.path}</span>: the job left {show(d.expected)}, now{' '}
                        {show(d.actual)}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </>
      ),
      confirmLabel: partial ? 'Revert the rest' : 'Revert',
      danger: true,
      ...(partial
        ? {
            acknowledge: `${p.notReverted} of ${p.targets.length} cannot be reverted. Revert the other ${p.ready} anyway (a partial revert).`,
          }
        : {}),
    });
    if (!ok) return;
    const done = await run(
      () =>
        api.post<{ revert: { revertJobId: string; message: string } }>(
          withProject(`/jobs/${encodeURIComponent(jobId)}/revert`, project),
          // CR-2026-11-R2 (R2-23): a partial revert names the targets the owner confirmed; refused if they changed.
          partial
            ? {
                confirm: true,
                confirmPartial: true,
                confirmed: p.targets.filter((t) => t.state === 'ready').map((t) => t.key),
              }
            : { confirm: true, confirmPartial: false },
        ),
      'Revert submitted.',
    );
    if (done) onDone?.();
  };
  return (
    <Button className={className ?? 'small'} variant="danger" busy={busy} onClick={() => void start()}>
      Revert…
    </Button>
  );
}

function ChangeBody({ c }: { c: ReviewChange }) {
  return (
    <div className="review-change" data-kind={c.kind}>
      <h4>
        {c.what}
        {c.uncertain && (
          <>
            {' '}
            <Badge tone="warn">outcome unknown</Badge>
          </>
        )}
      </h4>
      {c.markdownDiff && (
        <MarkdownDiffView
          diff={c.markdownDiff}
          title={c.document?.name ? `Text of “${c.document.name}”` : 'Text'}
        />
      )}
      {c.facts && c.facts.length > 0 && (
        <table className="facts">
          <thead>
            <tr>
              <th>Fact</th>
              <th>Before</th>
              <th>After</th>
            </tr>
          </thead>
          <tbody>
            {c.facts.map((f, i) => (
              <tr key={i}>
                <td>{f.key}</td>
                <td>{f.before ?? <span className="muted">(none)</span>}</td>
                <td>{f.after ?? <span className="muted">(removed)</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {c.links?.map((l) => (
        <p key={l.title} className="small-text">
          <strong>{l.title}</strong>
          {l.added.length > 0 && <> · added {l.added.map((x) => x.name ?? x.id).join(', ')}</>}
          {l.removed.length > 0 && <> · removed {l.removed.map((x) => x.name ?? x.id).join(', ')}</>}
        </p>
      ))}
      {c.fields && c.fields.length > 0 && (
        <dl className="meta">
          {c.fields.map((f, i) => (
            <div key={i}>
              <dt>{f.field}</dt>
              <dd>
                {show(f.before)} → {show(f.after)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {/* R4 B21: the page the job made, in one line with everything the job wrote to it. */}
      {c.covers && c.covers.writes > 0 && (
        <p className="muted small-text" data-covers>
          With the job’s {c.covers.writes} {c.covers.writes === 1 ? 'write' : 'writes'} to it (
          {c.covers.what.join(', ')}
          ): they go with the page, which Revert deletes again while nobody has touched it.
        </p>
      )}
      {c.coveredBy && <p className="muted small-text">{c.coveredBy}.</p>}
      {c.notRevertible && (
        <p className="note small-text">
          Revert does not put this back: {c.notRevertible.reason}
          {c.notRevertible.journal.length > 0 && <> (journal entries {c.notRevertible.journal.join(', ')})</>}
          .
        </p>
      )}
    </div>
  );
}

function ItemDetail({ jobId }: { jobId: string }) {
  const { selected, withProject } = useProject();
  // v3 F3d (ADR 0058): a stopped package's Resume, beside its Revert.
  const d = useScopedApi<{ item: ReviewDetail; resume?: ResumeView }>(`/review/${encodeURIComponent(jobId)}`);
  if (d.error) return <ErrorNote error={d.error} onRetry={d.reload} />;
  if (!d.data) return <Loading />;
  const item = d.data.item;
  const resume = d.data.resume;
  return (
    <div className="review-detail">
      {resume?.stop && (
        <ResumeCard
          jobId={jobId}
          stop={resume.stop}
          view={resume}
          resumeUrl={withProject(`/jobs/${encodeURIComponent(jobId)}/resume-stopped`, selected)}
          onDone={d.reload}
        />
      )}
      {item.pageChanges.length === 0 && (
        <p className="muted">The journal no longer holds this job’s changes.</p>
      )}
      {item.pageChanges.map((g, i) => (
        <section key={g.page?.id ?? `none-${i}`} className="review-page">
          <h3>{g.page ? (g.page.name ?? g.page.id) : 'Not on a page'}</h3>
          {g.changes.map((c) => (
            <ChangeBody key={c.key} c={c} />
          ))}
        </section>
      ))}
    </div>
  );
}

/**
 * R4 A1-21: what a revert's follow-ups came to (a page made again from its copy, a document restored, an asset uploaded
 * again): still running, or not all back (what, and why, with "Bring back the rest", which runs them again), and the ids
 * that changed (a page made again from its copy), with the pages that linked to the old ones, to relink by hand.
 */
function FollowUpsNote({
  jobId,
  followUps,
  onDone,
}: {
  jobId: string;
  followUps: ReviewFollowUps;
  onDone: () => void;
}) {
  const { run, busy } = useAction();
  const { selected, withProject } = useProject();
  const again = () =>
    void run(
      () =>
        api.post(withProject(`/jobs/${encodeURIComponent(jobId)}/revert/follow-ups`, selected), {
          confirm: true,
        }),
      'Bringing back the rest.',
    ).then(onDone);
  return (
    <div className="review-follow-ups small-text" data-state={followUps.state}>
      {followUps.state === 'running' && (
        <p className="muted">Bringing back what LegendKeeper could not undo itself (from the copies kept)…</p>
      )}
      {followUps.state === 'incomplete' && (
        <>
          <p className="note">
            Not back yet: <strong>{followUps.notBack.join(', ')}</strong>.
          </p>
          {followUps.problems.length > 0 && (
            <ul>
              {followUps.problems.slice(0, 5).map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          )}
          <Button className="small" busy={busy} onClick={again}>
            Bring back the rest
          </Button>
        </>
      )}
      {followUps.idsChanged.length > 0 && (
        <p>
          Made again with a new id:{' '}
          {followUps.idsChanged.map((x) => `${x.name ?? x.oldId} (${x.oldId} → ${x.newId})`).join(', ')}.
        </p>
      )}
      {followUps.linkedFrom.length > 0 && (
        <ul>
          {followUps.linkedFrom.map((l) => (
            <li key={l.oldId}>
              Linked to the old {l.oldId} (relink to {l.newId}):{' '}
              {l.pages.map((p) => p.name ?? p.id).join(', ')}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ItemRow({ item, onChanged }: { item: ReviewItem; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const { run, busy } = useAction();
  const { selected, withProject } = useProject();
  const now = useNow(30_000);
  return (
    <li className="review-item card" data-job={item.jobId}>
      <div className="row row-between">
        <div>
          <p>
            <strong>{item.summary}</strong>
            {item.agentTitle && (
              <span className="muted small-text" title="The title the agent gave this job (its own words)">
                {' '}
                · agent’s title: {item.agentTitle}
              </span>
            )}
          </p>
          <p className="muted small-text">
            {item.agent.name} ({item.agent.profile}) · {item.tool ?? 'a tool'} ·{' '}
            <span title={fmtTime(item.createdAt)}>{fmtAgo(item.createdAt, now)}</span> ·{' '}
            <Link to={`/jobs/${encodeURIComponent(item.jobId)}`}>job {item.jobId}</Link>
          </p>
          {item.pages.length > 0 && (
            <p className="small-text">Pages: {item.pages.map((p) => p.name ?? p.id).join(', ')}</p>
          )}
          {/* Amendment 1 to ADR 0072: the words the job changed, the replaced words highlighted. */}
          {item.textChanges && item.textChanges.length > 0 && (
            <TextChangesList changes={item.textChanges} label="Words this job changed" max={10} />
          )}
          {/* v3 F13 (ADR 0083, C3): what the agent left out of the plan (only or exclude). */}
          {item.leftOut && item.leftOut.count > 0 && (
            <details className="small-text review-left-out">
              <summary>
                Left out by the agent: {item.leftOut.count} item{item.leftOut.count === 1 ? '' : 's'}
              </summary>
              <ul>
                {item.leftOut.items.map((x) => (
                  <li key={x.id}>
                    {x.label}
                    {x.because && <span className="muted"> ({x.because})</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <div className="row">
          {item.status !== 'succeeded' && <StatusBadge status={item.status} />}
          {item.reviewed && (
            <Badge tone="ok">{item.reviewed.via === 'revert' ? 'reverted' : 'reviewed'}</Badge>
          )}
          {item.revert && item.revert.state !== 'succeeded' && (
            <Badge tone={item.revert.state === 'submitted' ? 'warn' : 'bad'}>
              revert {item.revert.state}
            </Badge>
          )}
          {/* R4 A1-21: a revert whose follow-ups have not brought everything back (yet). */}
          {item.revert?.state === 'succeeded' && item.revert.followUps?.state === 'incomplete' && (
            <Badge tone="bad">reverted, incomplete</Badge>
          )}
          {item.revert?.state === 'succeeded' && item.revert.followUps?.state === 'running' && (
            <Badge tone="warn">reverted, bringing back</Badge>
          )}
        </div>
      </div>
      <div className="row">
        <Button className="small" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? 'Hide the changes' : 'Show the changes'}
        </Button>
        {!item.reviewed && (
          <Button
            className="small"
            busy={busy}
            onClick={() =>
              void run(
                () => api.post(withProject('/review/mark', selected), { ids: [item.jobId] }),
                'Marked reviewed.',
              ).then(onChanged)
            }
          >
            Mark reviewed
          </Button>
        )}
        {item.revertible !== false &&
          (!item.revert || item.revert.state === 'failed' || item.revert.state === 'cancelled') && (
            <RevertButton jobId={item.jobId} project={selected} onDone={onChanged} />
          )}
      </div>
      {item.revert?.state === 'succeeded' &&
        item.revert.followUps &&
        (item.revert.followUps.state !== 'done' ||
          item.revert.followUps.idsChanged.length > 0 ||
          item.revert.followUps.linkedFrom.length > 0) && (
          <FollowUpsNote jobId={item.jobId} followUps={item.revert.followUps} onDone={onChanged} />
        )}
      {open && <ItemDetail jobId={item.jobId} />}
    </li>
  );
}

export function ReviewPage() {
  const { selected, withProject } = useProject();
  const [state, setState] = useState<'unreviewed' | 'reviewed' | 'all'>('unreviewed');
  const [profile, setProfile] = useState('');
  const [tool, setTool] = useState('');
  const r = useScopedApi<ReviewResponse>(
    `/review${qs({ state, ...(profile ? { profile } : {}), ...(tool ? { tool } : {}) })}`,
  );
  useProjectReloadOn(['job', 'policy', 'proposal'], r.reload, 800);
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const data = r.data;
  const markAll = async () => {
    if (!data) return;
    const n = state === 'unreviewed' ? data.counts.matching : data.counts.unreviewed;
    // CR-2026-11-R2 (R2-09): the set the owner confirms, exactly (a changed set under the same count is refused).
    const fingerprint = state === 'unreviewed' ? data.markAll?.fingerprint : undefined;
    const ok = await confirm({
      title: `Mark ${n} item${n === 1 ? '' : 's'} reviewed?`,
      message: (
        <p>
          Every unreviewed direct write{profile ? ` by ${profile}` : ''}
          {tool ? ` made with ${tool}` : ''} is marked reviewed. Nothing in LegendKeeper changes.
        </p>
      ),
      confirmLabel: 'Mark all reviewed',
    });
    if (!ok) return;
    await run(
      () =>
        api.post(withProject('/review/mark-all', selected), {
          filter: { ...(profile ? { profile } : {}), ...(tool ? { tool } : {}) },
          expect: n,
          ...(fingerprint ? { fingerprint } : {}),
          confirm: true,
        }),
      'Marked reviewed.',
    );
    r.reload();
  };
  return (
    <>
      <PageHeader title="Review" project={selected}>
        <span className="muted small-text">Agents’ direct writes at scope write, to look at afterwards</span>
      </PageHeader>
      <section className="card">
        <div className="row">
          <label htmlFor="review-state">Show</label>
          <select id="review-state" value={state} onChange={(e) => setState(e.target.value as typeof state)}>
            <option value="unreviewed">Unreviewed</option>
            <option value="reviewed">Reviewed</option>
            <option value="all">All</option>
          </select>
          <label htmlFor="review-agent">Agent</label>
          <select id="review-agent" value={profile} onChange={(e) => setProfile(e.target.value)}>
            <option value="">Every agent</option>
            {data?.facets.profiles.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <label htmlFor="review-tool">Tool</label>
          <select id="review-tool" value={tool} onChange={(e) => setTool(e.target.value)}>
            <option value="">Every tool</option>
            {data?.facets.tools.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          {state === 'unreviewed' && (data?.counts.matching ?? 0) > 0 && (
            <Button busy={busy} onClick={() => void markAll()}>
              Mark all reviewed ({data!.counts.matching})
            </Button>
          )}
        </div>
        <p className="muted small-text">
          Every direct write is here, canon and lifecycle changes and deletes included (a copy is kept before
          every delete, so Revert can bring it back). Proposals you approved are not listed: you saw them
          before they happened.
        </p>
      </section>
      <ErrorNote error={r.error} onRetry={r.reload} />
      {!data ? (
        !r.error && <Loading />
      ) : data.items.length === 0 ? (
        <Empty>
          {state === 'unreviewed'
            ? 'Nothing to review: no unreviewed direct writes.'
            : 'No direct writes here.'}
        </Empty>
      ) : (
        groupsOf(data.items).map((g) => <ReviewGroup key={g.key} group={g} onChanged={r.reload} />)
      )}
    </>
  );
}

/** v3 F12 (ADR 0081, D2): the items by workstream, then by connection (Claude, ChatGPT), in the list's order. */
interface Group {
  readonly key: string;
  readonly workstream: string | null;
  readonly connection: string;
  readonly items: ReviewItem[];
}

function groupsOf(items: readonly ReviewItem[]): Group[] {
  const out = new Map<string, Group>();
  for (const it of items) {
    const ws = it.workstream ?? null;
    const conn = it.connection ?? it.agent.name;
    const key = `${ws ?? ''}\u0000${conn}`;
    const g = out.get(key) ?? { key, workstream: ws, connection: conn, items: [] };
    g.items.push(it);
    out.set(key, g);
  }
  return [...out.values()];
}

function ReviewGroup({ group, onChanged }: { group: Group; onChanged: () => void }) {
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const { selected, withProject } = useProject();
  const open = group.items.filter((i) => !i.reviewed).map((i) => i.jobId);
  const label = `${group.workstream ?? 'No workstream'} · ${group.connection}`;
  const markGroup = async () => {
    const ok = await confirm({
      title: `Mark ${open.length} item${open.length === 1 ? '' : 's'} reviewed?`,
      message: (
        <p>
          Every unreviewed item of{' '}
          {group.workstream ? `the workstream “${group.workstream}”` : 'no workstream'} by {group.connection}{' '}
          is marked reviewed. Nothing in LegendKeeper changes.
        </p>
      ),
      confirmLabel: 'Mark reviewed',
    });
    if (!ok) return;
    await run(() => api.post(withProject('/review/mark', selected), { ids: open }), 'Marked reviewed.');
    onChanged();
  };
  return (
    <section className="review-group" aria-label={label}>
      <div className="row row-between">
        <h2 className="h3">
          {group.workstream ?? <span className="muted">No workstream</span>} <Badge>{group.connection}</Badge>{' '}
          <span className="muted small-text">
            {group.items.length} item{group.items.length === 1 ? '' : 's'}
          </span>
        </h2>
        {open.length > 0 && (
          <Button className="small" busy={busy} onClick={() => void markGroup()}>
            Mark reviewed ({open.length})
          </Button>
        )}
      </div>
      <ul className="review-list" role="list">
        {group.items.map((item) => (
          <ItemRow key={item.jobId} item={item} onChanged={onChanged} />
        ))}
      </ul>
    </section>
  );
}
