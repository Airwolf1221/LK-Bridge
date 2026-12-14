import { useState, type ReactNode } from 'react';
import { Badge, Button, Empty, ErrorNote, Loading, PageHeader, useAction, useConfirm } from '../components';
import { fmtAgo } from '../format';
import { useNow } from '../hooks';
import { useProject, useProjectApi, useScopedApi } from '../project';

/**
 * W3a (ADR 0113; design 5D): the Wiki review page, for the owner. Every change to the wiki is a revision: each is
 * listed with its author, summary, what it changed in words, its findings and its state, with Revert on every applied
 * one (a revert too). Questions a revert left open show both versions. Housekeeping revisions (formatting, spelling,
 * link targets: decided by the wiki from what changed) are grouped and collapsed. While the live wiki is a shadow of
 * LegendKeeper, agents write to the trial wiki, which is cloned and thrown away here. Nothing here reads LegendKeeper.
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
  revertedBy: string[];
  appliedAt: number | null;
  createdAt: number;
  findings: string[];
  canRevert: boolean;
}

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
        {r.reverts && <> · reverts {r.reverts}</>}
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
      <p className="muted" data-testid="findings">
        {r.findings.length ? `Findings: ${r.findings.join('; ')}` : 'No findings.'}
      </p>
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
