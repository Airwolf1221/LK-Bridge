import { useState, type ReactNode } from 'react';
import { Badge, Button, Empty, ErrorNote, Loading, PageHeader, useAction, useConfirm } from '../components';
import { fmtAgo } from '../format';
import { useNow } from '../hooks';
import { useProject, useProjectApi, useScopedApi } from '../project';

/**
 * W3a (ADR 0113; design 5D), W3b (ADR 0114): the Wiki review page, for the owner. Every change to the wiki is a revision: each is
 * listed with its author, summary, what it changed in words, its findings and its state, with Revert on every applied
 * one (a revert too). Questions a revert left open show both versions. Housekeeping revisions (formatting, spelling,
 * link targets: decided by the wiki from what changed) are grouped and collapsed. While the live wiki is a shadow of
 * LegendKeeper, agents write to the trial wiki, which is cloned and thrown away here. W3b: the live checks' open
 * findings are listed (each revision's under it too), each with Dismiss and an optional reason, remembered so it is not
 * raised again. Nothing here reads LegendKeeper.
 */

export interface ReviewRevision {
  revision: string;
  author: string;
  summary: string;
  state: string;
  housekeeping: boolean;
  changes: string[];
  more?: number;
  reverts: string | null;
  /** W4a (ADR 0119, L3): every revision a revert of several together reverted. */
  revertsTogether?: string[];
  revertedBy: string[];
  appliedAt: number | null;
  createdAt: number;
  findings: FindingView[];
  canRevert: boolean;
}

/** W3b (ADR 0114): what a live check found (or the import, for identity copies). */
export interface FindingView {
  finding: string;
  kind: 'lifespan' | 'prose' | 'deduction' | 'identity_copy' | 'sweep';
  state: 'open' | 'resolved' | 'dismissed';
  text: string;
  entity: string | null;
  entityName: string | null;
  item: { kind: string; uid: string } | null;
  raisedBy: string | null;
  resolvedBy?: string;
  reason?: string;
  createdAt: number;
}

interface FindingsPayload {
  total: number;
  findings: FindingView[];
}

const KIND_WORDS: Record<FindingView['kind'], string> = {
  lifespan: 'life span',
  prose: 'prose against facts',
  deduction: 'deduction',
  identity_copy: 'identity copy',
  // W4b.2 (ADR 0121): left by a nightly sweep.
  sweep: 'nightly sweep',
};

export interface OverlapQuestion {
  question: string;
  text: string;
  reverting: string;
  kind: string;
  uid: string;
  createdAt: number;
  earlier: string | null;
  now: string | null;
  canPutBack: boolean;
}

interface ReviewPayload {
  wiki: 'trial' | 'live';
  slug: string;
  writable: boolean;
  total: number;
  offset: number;
  revisions: ReviewRevision[];
  questions: OverlapQuestion[];
}

interface TrialPayload {
  available: boolean;
  exists: boolean;
  slug: string;
  path: string | null;
  entities?: number;
  documents?: number;
  revisions?: number;
}

const PAGE = 50;

export function WikiReviewPage() {
  const { selected } = useProject();
  const [which, setWhich] = useState<'trial' | 'live'>('trial');
  const [offset, setOffset] = useState(0);
  const trial = useScopedApi<TrialPayload>('/wiki/trial');
  const data = useScopedApi<ReviewPayload>(`/wiki/revisions?wiki=${which}&offset=${offset}&limit=${PAGE}`);
  const open = useScopedApi<FindingsPayload>(`/wiki/findings?wiki=${which}&limit=${PAGE}`);
  const api = useProjectApi();
  const confirm = useConfirm();
  const { run, busy } = useAction();
  const now = useNow(30_000);
  // What the page is doing now, then how the last action ended (an announced status line).
  const [status, setStatus] = useState<{ doing?: string; done?: string; failed?: boolean } | null>(null);

  const act = async <T extends { message: string }>(doing: string, fn: () => Promise<T>) => {
    setStatus({ doing });
    const r = await run(fn);
    setStatus(
      r
        ? { done: r.message }
        : { done: `${doing.replace(/…$/, '')} did not finish: see the message.`, failed: true },
    );
    trial.reload();
    data.reload();
    open.reload();
    return r;
  };

  const clone = async () => {
    if (trial.data?.exists) {
      const yes = await confirm({
        title: 'Clone the trial wiki again?',
        message: (
          <p>
            The trial wiki there now is thrown away, with every change made in it, and the live wiki is copied
            in its place. The live wiki is not changed.
          </p>
        ),
        confirmLabel: 'Throw it away and clone',
        danger: true,
      });
      if (!yes) return;
    }
    await act('Cloning the live wiki into the trial wiki…', () =>
      api.post<{ message: string }>('/wiki/trial/clone'),
    );
  };

  const discard = async () => {
    const yes = await confirm({
      title: 'Throw the trial wiki away?',
      message: <p>Every change made in the trial wiki goes with it. The live wiki is not changed.</p>,
      confirmLabel: 'Throw it away',
      danger: true,
    });
    if (yes)
      await act('Throwing the trial wiki away…', () => api.post<{ message: string }>('/wiki/trial/discard'));
  };

  const revert = async (r: ReviewRevision) => {
    const yes = await confirm({
      title: `Revert ${r.revision}?`,
      message: (
        <p>
          A new revision puts back what “{r.summary || r.revision}” changed. Later edits to other words are
          kept; where a later edit changed the same thing, a question is left below with both versions.
        </p>
      ),
      confirmLabel: 'Revert',
    });
    if (yes)
      await act(`Reverting ${r.revision}…`, () =>
        api.post<{ message: string }>(`/wiki/revisions/${r.revision}/revert?wiki=${which}`),
      );
  };

  const dismiss = (f: FindingView, reason: string) =>
    act(`Dismissing ${f.finding}…`, () =>
      api.post<{ message: string }>(`/wiki/findings/${f.finding}/dismiss?wiki=${which}`, { reason }),
    );

  const settle = (q: OverlapQuestion, choice: 'keep' | 'put_back') =>
    act(choice === 'keep' ? 'Keeping what stands now…' : 'Putting the earlier version back…', () =>
      api.post<{ message: string }>(`/wiki/questions/${q.question}/settle?wiki=${which}`, { choice }),
    );

  return (
    <>
      <PageHeader title="Wiki review" project={selected} />
      <p className="muted">
        Every change to the wiki is a revision: who made it, what it changed in words, and Revert. While the
        live wiki is a shadow of LegendKeeper, agents make their changes in the trial wiki, a copy you can
        clone again or throw away at any time; nothing in it reaches the live wiki or LegendKeeper.
      </p>
      <div role="status" aria-live="polite" className="wiki-status" data-testid="wiki-status">
        {status?.doing && !status.done && <p>{status.doing}</p>}
        {status?.done && <p className={status.failed ? 'bad' : 'ok'}>{status.done}</p>}
      </div>

      <TrialCard
        trial={trial.data}
        error={trial.error}
        busy={busy}
        onClone={() => void clone()}
        onDiscard={() => void discard()}
      />

      <section className="card" aria-labelledby="wf-h">
        <h2 id="wf-h">Open findings</h2>
        <p className="muted">
          What the live checks found and left open: a revision that puts it right resolves it on its own.
          Dismiss one that is as you mean it; it is not raised again.
        </p>
        {open.error ? (
          <ErrorNote error={open.error} onRetry={open.reload} />
        ) : !open.data ? (
          <Loading />
        ) : open.data.total === 0 ? (
          <Empty>No open findings in the {which === 'trial' ? 'trial' : 'live'} wiki.</Empty>
        ) : (
          <>
            <ul className="findings" data-testid="open-findings">
              {open.data.findings.map((f) => (
                <Finding key={f.finding} f={f} busy={busy} onDismiss={(reason) => void dismiss(f, reason)} />
              ))}
            </ul>
            {open.data.total > open.data.findings.length && (
              <p className="muted">
                Showing {open.data.findings.length} of {open.data.total}; agents list them all with
                wiki_findings.
              </p>
            )}
          </>
        )}
      </section>

      <section className="card" aria-labelledby="wr-h">
        <h2 id="wr-h">Revisions</h2>
        <fieldset className="inline" aria-label="Which wiki">
          {(['trial', 'live'] as const).map((w) => (
            <label key={w} className="inline">
              <input
                type="radio"
                name="wiki"
                checked={which === w}
                onChange={() => {
                  setWhich(w);
                  setOffset(0);
                }}
              />{' '}
              {w === 'trial' ? 'Trial wiki' : 'Live wiki'}
            </label>
          ))}
        </fieldset>
        {data.error ? (
          <ErrorNote error={data.error} onRetry={data.reload} />
        ) : !data.data ? (
          <Loading />
        ) : (
          <Revisions
            p={data.data}
            now={now}
            busy={busy}
            onRevert={(r) => void revert(r)}
            onDismiss={(f, reason) => void dismiss(f, reason)}
            onSettle={(q, c) => void settle(q, c)}
            onPage={setOffset}
          />
        )}
      </section>
    </>
  );
}

function TrialCard(props: {
  trial: TrialPayload | undefined;
  error: Error | undefined;
  busy: boolean;
  onClone: () => void;
  onDiscard: () => void;
}) {
  const t = props.trial;
  return (
    <section className="card" aria-labelledby="wt-h">
      <h2 id="wt-h">Trial wiki</h2>
      {props.error ? (
        <ErrorNote error={props.error} />
      ) : !t ? (
        <Loading />
      ) : !t.available ? (
        <p>This bridge has no file for a trial wiki (WIKI_TRIAL_DB_PATH, or the wiki is held in memory).</p>
      ) : (
        <>
          <p data-testid="trial-state">
            {t.exists
              ? `The trial wiki ${t.slug} holds ${t.entities ?? 0} entities, ${t.documents ?? 0} documents and ${t.revisions ?? 0} revisions.`
              : 'There is no trial wiki yet: clone one from the live wiki for agents to write to.'}
          </p>
          <div className="actions">
            <Button variant="primary" busy={props.busy} onClick={props.onClone}>
              {t.exists ? 'Clone the trial wiki again' : 'Clone the trial wiki'}
            </Button>
            {t.exists && (
              <Button variant="danger" busy={props.busy} onClick={props.onDiscard}>
                Throw the trial away
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** Revisions in order, each run of housekeeping revisions grouped and collapsed. */
export function groupHousekeeping(rs: readonly ReviewRevision[]): (ReviewRevision | ReviewRevision[])[] {
  const out: (ReviewRevision | ReviewRevision[])[] = [];
  for (const r of rs) {
    const last = out.at(-1);
    if (r.housekeeping && Array.isArray(last)) last.push(r);
    else out.push(r.housekeeping ? [r] : r);
  }
  return out;
}

function Revisions(props: {
  p: ReviewPayload;
  now: number;
  busy: boolean;
  onRevert: (r: ReviewRevision) => void;
  onDismiss: (f: FindingView, reason: string) => void;
  onSettle: (q: OverlapQuestion, choice: 'keep' | 'put_back') => void;
  onPage: (offset: number) => void;
}) {
  const { p } = props;
  return (
    <>
      {!p.writable && (
        <p className="muted" data-testid="live-note">
          The live wiki is a shadow of LegendKeeper: only the import changes it, so its revisions cannot be
          reverted here. Revert in the trial wiki.
        </p>
      )}
      {p.questions.length > 0 && (
        <section aria-labelledby="wq-h">
          <h3 id="wq-h">Questions a revert left open</h3>
          {p.questions.map((q) => (
            <Question
              key={q.question}
              q={q}
              busy={props.busy}
              writable={p.writable}
              onSettle={props.onSettle}
            />
          ))}
        </section>
      )}
      {p.revisions.length === 0 ? (
        <Empty>No revision in this wiki yet.</Empty>
      ) : (
        groupHousekeeping(p.revisions).map((g) =>
          Array.isArray(g) ? (
            <details key={g[0]!.revision} className="housekeeping" data-testid="housekeeping-group">
              <summary>
                {g.length} housekeeping revision{g.length === 1 ? '' : 's'} (formatting, spelling, link
                targets)
              </summary>
              {g.map((r) => (
                <Revision key={r.revision} r={r} {...props} writable={p.writable} />
              ))}
            </details>
          ) : (
            <Revision key={g.revision} r={g} {...props} writable={p.writable} />
          ),
        )
      )}
      <div className="actions">
        {p.offset > 0 && (
          <Button onClick={() => props.onPage(Math.max(0, p.offset - PAGE))}>Newer revisions</Button>
        )}
        {p.offset + p.revisions.length < p.total && (
          <Button onClick={() => props.onPage(p.offset + PAGE)}>Older revisions</Button>
        )}
      </div>
    </>
  );
}

const STATE_TONE: Record<string, 'ok' | 'info' | 'neutral' | 'warn'> = {
  applied: 'ok',
  verified: 'ok',
  draft: 'info',
  abandoned: 'neutral',
};

function Revision(props: {
  r: ReviewRevision;
  now: number;
  busy: boolean;
  writable: boolean;
  onRevert: (r: ReviewRevision) => void;
  onDismiss: (f: FindingView, reason: string) => void;
}) {
  const { r } = props;
  const when = r.appliedAt ?? r.createdAt;
  return (
    <article className="revision card" data-revision={r.revision} aria-label={`Revision ${r.revision}`}>
      <header className="revision-head">
        <h3>{r.summary || (r.reverts ? `Revert of ${r.reverts}` : r.revision)}</h3>
        <Badge tone={STATE_TONE[r.state] ?? 'neutral'}>{r.state}</Badge>
        {r.housekeeping && <Badge tone="neutral">housekeeping</Badge>}
      </header>
      <p className="muted">
        {r.revision} by <strong>{authorText(r.author)}</strong>, {fmtAgo(when, props.now)}
        {r.reverts && (
          <> · reverts {r.revertsTogether?.length ? `${r.revertsTogether.join(', ')} together` : r.reverts}</>
        )}
        {r.revertedBy.length > 0 && <> · reverted by {r.revertedBy.join(', ')}</>}
      </p>
      {r.changes.length > 0 ? (
        <ul className="changes">
          {r.changes.map((c, i) => (
            <li key={i}>
              <WordDiff text={c} />
            </li>
          ))}
          {r.more ? <li className="muted">…and {r.more} more</li> : null}
        </ul>
      ) : (
        <p className="muted">No change recorded.</p>
      )}
      {r.findings.length ? (
        <ul className="findings" data-testid="findings" aria-label={`Findings of ${r.revision}`}>
          {r.findings.map((f) => (
            <Finding
              key={f.finding}
              f={f}
              busy={props.busy}
              onDismiss={(reason) => props.onDismiss(f, reason)}
            />
          ))}
        </ul>
      ) : (
        <p className="muted" data-testid="findings">
          {r.state === 'verified' ? 'No findings: verified.' : 'No findings.'}
        </p>
      )}
      {r.canRevert && (
        <Button
          busy={props.busy}
          disabled={!props.writable}
          title={
            props.writable
              ? undefined
              : 'The live wiki is a shadow of LegendKeeper: revert in the trial wiki.'
          }
          onClick={() => props.onRevert(r)}
          aria-label={`Revert ${r.revision}`}
        >
          Revert
        </Button>
      )}
    </article>
  );
}

/** A finding: its kind, its words, and, while it is open, Dismiss with a reason. */
function Finding(props: { f: FindingView; busy: boolean; onDismiss: (reason: string) => void }) {
  const { f } = props;
  const [reason, setReason] = useState('');
  const id = `dismiss-${f.finding}`;
  return (
    <li className="finding" data-finding={f.finding}>
      <Badge tone={f.state === 'open' ? 'warn' : 'neutral'}>{KIND_WORDS[f.kind]}</Badge>{' '}
      {f.state !== 'open' && <Badge tone="neutral">{f.state}</Badge>} {f.text}
      {f.entityName && <span className="muted"> · {f.entityName}</span>}
      {f.state === 'resolved' && f.resolvedBy && <span className="muted"> · resolved by {f.resolvedBy}</span>}
      {f.state === 'dismissed' && f.reason && <span className="muted"> · dismissed: “{f.reason}”</span>}
      {f.state === 'open' && (
        <span className="inline">
          {' '}
          <input
            id={id}
            aria-label={`Why dismiss ${f.finding}`}
            type="text"
            placeholder="Why it is as you mean it (optional)"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
          />{' '}
          <Button
            busy={props.busy}
            onClick={() => props.onDismiss(reason)}
            aria-label={`Dismiss ${f.finding}`}
          >
            Dismiss
          </Button>
        </span>
      )}
    </li>
  );
}

function Question(props: {
  q: OverlapQuestion;
  busy: boolean;
  writable: boolean;
  onSettle: (q: OverlapQuestion, choice: 'keep' | 'put_back') => void;
}) {
  const { q } = props;
  return (
    <article className="card overlap" data-question={q.question} aria-label={`Question ${q.question}`}>
      <p>{q.text}</p>
      <div className="versions">
        <div>
          <h4>What the revert would put back</h4>
          <blockquote data-testid="earlier">{q.earlier ?? '(not recorded)'}</blockquote>
        </div>
        <div>
          <h4>What stands now</h4>
          <blockquote data-testid="now">{q.now ?? '(not recorded)'}</blockquote>
        </div>
      </div>
      {props.writable && (
        <div className="actions">
          <Button busy={props.busy} onClick={() => props.onSettle(q, 'keep')}>
            Keep what stands now
          </Button>
          {q.canPutBack && (
            <Button busy={props.busy} onClick={() => props.onSettle(q, 'put_back')}>
              Put the earlier version back
            </Button>
          )}
        </div>
      )}
    </article>
  );
}

/** Who made a revision, as the owner reads it: an agent's connection and profile, the owner, or the import. */
export function authorText(a: string): string {
  if (a === 'owner') return 'you';
  if (a === 'importer') return 'the import';
  const m = /^mcp:(.+)\/([^/]+)$/.exec(a);
  if (m) return `${m[1]} (${m[2]})`;
  return a.replace(/^mcp:/, '');
}

/** A change in words with its deletions `[-…-]` struck through and insertions `{+…+}` marked. */
export function WordDiff({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /\[-([\s\S]*?)-\]|\{\+([\s\S]*?)\+\}/g;
  let at = 0;
  let k = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > at) parts.push(text.slice(at, m.index));
    parts.push(m[1] !== undefined ? <del key={k++}>{m[1]}</del> : <ins key={k++}>{m[2]}</ins>);
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}
