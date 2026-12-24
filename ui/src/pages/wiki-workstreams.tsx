import { useState, type ReactNode } from 'react';
import { Badge, Button, Empty, ErrorNote, Loading, PageHeader, useAction, RefreshError } from '../components';
import { fmtAgo, fmtTime } from '../format';
import { useNow } from '../hooks';
import { useProject, useProjectApi } from '../project';
import { includes, useLiveApi } from '../reader/live';
import { Link, useRoute } from '../router';
import { questionsChanged, useActivity, useListFilter } from './wiki-live';
import type { WikiChange } from '../../../src/wiki/events';
import type { WikiScope } from '../../../src/wiki/scope-types';

interface Opening {
  workstream: string;
  openedAt: number;
  connection: string;
}
interface Row extends Opening {
  name: string;
  state: 'open' | 'closed';
  revisions: number;
  questions: number;
  feedback: number;
  lastActivity: number;
}
interface Stamp {
  at: number;
  connection: string;
}
interface RecordLine extends Stamp {
  id: number;
  text: string;
  retired: Stamp | null;
}
interface Detail extends Opening {
  title: string;
  state: 'active' | 'closed';
  writable: boolean;
  history: (RecordLine & { kind: 'rename' | 'close' | 'reopen' })[];
  decisionRecords: RecordLine[];
  retiredDecisions: RecordLine[];
  revisions: (Stamp & { uid: string; summary: string; state: string })[];
  questions: { uid: string; text: string; state: string }[];
  feedback: { entry: string; title: string; status: string }[];
  entities: { uid: string; name: string; inferred?: boolean }[];
}

function related(s: WikiScope, c: WikiChange, uid?: string) {
  return (
    (uid ? includes(s.workstreams, uid) : !!s.workstreams) ||
    questionsChanged(s, null, c) ||
    c.change === 'feedback'
  );
}

const address = (uid: string) => '/workstreams/' + encodeURIComponent(uid);
function OpeningLine({ row }: { row: Opening }) {
  return (
    <div className="muted small-text">
      {row.connection === 'Not recorded'
        ? 'Opener not recorded'
        : row.connection === 'You'
          ? 'Opened by you'
          : 'Opened by ' + row.connection}{' '}
      · {fmtTime(row.openedAt)}
    </div>
  );
}

export function WikiWorkstreamsPage() {
  const { path } = useRoute();
  const uid = path.split('/')[2];
  return uid ? <Workstream key={uid} uid={uid} /> : <Workstreams />;
}

function Workstreams() {
  const { selected } = useProject();
  const { navigate } = useRoute();
  const api = useProjectApi();
  const { busy, run } = useAction();
  const now = useNow(30000);
  const [title, setTitle] = useState('');
  const [state, setState] = useListFilter<string>(selected + '.workstreams', 'open');
  const list = useLiveApi<{ writable: boolean; workstreams: Row[] }>(
    '/wiki/workstreams?state=' + state,
    (s, _d, c) => related(s, c),
  );
  const rows = list.data?.workstreams;
  const { root, notice } = useActivity(
    'workstreams:' + selected + state,
    rows?.map((r) => r.workstream),
  );
  async function open() {
    const result = await run(() => api.post<{ workstream: string }>('/wiki/workstreams', { title }));
    if (result) navigate(address(result.workstream));
  }
  return (
    <div ref={root} className="workstreams">
      {window.scrollY > 0 && notice}
      <PageHeader title="Workstreams" project={selected}>
        {list.data?.writable && (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void open();
            }}
          >
            <input
              aria-label="New workstream title"
              placeholder="New workstream title"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <Button type="submit" variant="primary" disabled={!title.trim()} busy={busy}>
              Open workstream
            </Button>
          </form>
        )}
      </PageHeader>
      <div className="row row-between">
        <div className="row" role="group" aria-label="Filter workstreams">
          {['open', 'closed', 'all'].map((option) => (
            <Button
              key={option}
              aria-pressed={state === option}
              variant={state === option ? 'primary' : 'default'}
              onClick={() => setState(option)}
            >
              {option[0]!.toUpperCase() + option.slice(1)}
            </Button>
          ))}
        </div>
        <span className="muted small-text">Quiet after 7 days without activity</span>
      </div>
      <RefreshError of={list} />
      {list.error && list.data === undefined ? (
        <ErrorNote error={list.error} onRetry={list.reload} />
      ) : !rows ? (
        <Loading />
      ) : !rows.length ? (
        <Empty>No {state === 'all' ? '' : state + ' '}workstreams.</Empty>
      ) : (
        <ul className="card plain workstream-list">
          {rows.map((r) => (
            <li key={r.workstream} data-live-row={r.workstream}>
              <div>
                <div className="row">
                  <Link className="stream-title" to={address(r.workstream)}>
                    {r.name}
                  </Link>
                  <Badge tone={r.state === 'open' ? 'ok' : 'neutral'}>
                    {r.state === 'open' ? 'Open' : 'Closed'}
                  </Badge>
                  {now - r.lastActivity >= 7 * 86400000 && <Badge tone="warn">Quiet</Badge>}
                </div>
                <OpeningLine row={r} />
              </div>
              <div className="stat">
                <span className="stat-label">Last activity</span>
                <time title={fmtTime(r.lastActivity)}>{fmtAgo(r.lastActivity, now)}</time>
              </div>
              <div className="stat">
                <span className="stat-label">Revisions</span>
                {r.revisions}
              </div>
              <div className="stat">
                <span className="stat-label">Open questions</span>
                {r.questions}
              </div>
              <div className="stat">
                <span className="stat-label">Feedback</span>
                {r.feedback}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section className="card">
      <h2>
        {title} <Badge>{count}</Badge>
      </h2>
      {count ? <ul className="plain stream-lines">{children}</ul> : <span className="muted">None yet</span>}
    </section>
  );
}
function stamp(r: Stamp) {
  return (
    <>
      {r.connection} · {fmtTime(r.at)}
    </>
  );
}

function Workstream({ uid }: { uid: string }) {
  const { selected } = useProject();
  const api = useProjectApi();
  const { busy, run } = useAction();
  const [edit, setEdit] = useState<'rename' | 'close' | 'decide' | null>(null);
  const [text, setText] = useState('');
  const path = '/wiki' + address(uid);
  const page = useLiveApi<Detail>(
    path,
    (s, d, c) =>
      related(s, c, uid) || !!d?.entities.some((e) => includes(s.renamed, e.uid) || includes(s.names, e.uid)),
  );
  const d = page.data;
  const decisions = d && [...d.decisionRecords, ...d.retiredDecisions].sort((a, b) => b.id - a.id);
  const { root, notice } = useActivity(
    'workstream:' + selected + uid,
    d && decisions
      ? [
          ...decisions.map((e) => 'decision' + e.id),
          ...d.revisions.map((r) => r.uid),
          ...d.questions.map((q) => q.uid),
          ...d.feedback.map((f) => f.entry),
          ...d.entities.map((e) => e.uid),
          ...d.history.map((e) => 'action' + e.id),
        ]
      : undefined,
  );
  if (!d || !decisions)
    return page.error ? <ErrorNote error={page.error} onRetry={page.reload} /> : <Loading />;
  const closed = d.state === 'closed';
  const lastClose = closed ? d.history.findLast((h) => h.kind === 'close') : undefined;
  const begin = (kind: typeof edit) => {
    setText(kind === 'rename' ? d.title : '');
    setEdit(kind);
  };
  async function save(action: object) {
    if (await run(() => api.post(path, action))) {
      setEdit(null);
      setText('');
      page.reload();
    }
  }
  const label = edit === 'rename' ? 'Title' : edit === 'close' ? 'Hand-off note' : 'Decision';
  return (
    <div className="workstreams" ref={root}>
      {window.scrollY > 0 && notice}
      <p>
        <Link to="/workstreams">← Workstreams</Link>
      </p>
      <PageHeader title={d.title}>
        {d.writable && !edit && (
          <>
            <Button onClick={() => begin('rename')}>Rename</Button>
            {closed ? (
              <Button busy={busy} onClick={() => void save({ action: 'reopen' })}>
                Reopen
              </Button>
            ) : (
              <Button onClick={() => begin('close')}>Close workstream</Button>
            )}
            <Button variant="primary" onClick={() => begin('decide')}>
              Record a decision
            </Button>
          </>
        )}
      </PageHeader>
      <div className="row stream-meta">
        <Badge tone={closed ? 'neutral' : 'ok'}>{closed ? 'Closed' : 'Open'}</Badge>
        <OpeningLine row={d} />
        <code>{uid}</code>
      </div>
      {page.error && <ErrorNote error={page.error} onRetry={page.reload} />}
      {edit && (
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            void save(
              edit === 'rename'
                ? { action: edit, title: text }
                : edit === 'close'
                  ? { action: edit, summary: text }
                  : { action: edit, decision: text },
            );
          }}
        >
          <label>
            {label}
            {edit === 'rename' ? (
              <input autoFocus value={text} maxLength={200} onChange={(e) => setText(e.target.value)} />
            ) : (
              <textarea
                autoFocus
                rows={3}
                maxLength={1000}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </label>
          <div className="row">
            <Button type="submit" variant="primary" busy={busy} disabled={!text.trim()}>
              {edit === 'rename' ? 'Save title' : edit === 'close' ? 'Close with note' : 'Save decision'}
            </Button>
            <Button disabled={busy} onClick={() => begin(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {lastClose && (
        <section className="card stream-handoff">
          <h2>Hand-off</h2>
          <p>{lastClose.text || 'No note was left.'}</p>
          <small className="muted">{stamp(lastClose)}</small>
        </section>
      )}
      <div className="stream-columns">
        <div>
          <Section title="Decisions" count={decisions.length}>
            {decisions.map((e) => (
              <li key={e.id} data-live-row={'decision' + e.id}>
                <div className="row row-between">
                  {e.retired ? <s className="muted">{e.text}</s> : <strong>{e.text}</strong>}
                  {d.writable && !e.retired && (
                    <Button
                      className="small"
                      busy={busy}
                      disabled={!!edit}
                      onClick={() => void save({ action: 'retire', decisionId: e.id })}
                    >
                      Retire
                    </Button>
                  )}
                </div>
                <small className="muted">
                  {stamp(e)}
                  {e.retired && <> · Retired by {stamp(e.retired)}</>}
                </small>
              </li>
            ))}
          </Section>
          <Section title="Revisions" count={d.revisions.length}>
            {d.revisions.map((r) => (
              <li key={r.uid} data-live-row={r.uid}>
                <Link to={'/review?revision=' + r.uid}>{r.summary || r.uid}</Link> <Badge>{r.state}</Badge>
                <div className="muted small-text">{stamp(r)}</div>
              </li>
            ))}
          </Section>
        </div>
        <div>
          <Section title="Questions" count={d.questions.length}>
            {d.questions.map((q) => (
              <li key={q.uid} data-live-row={q.uid}>
                <Link to={'/wiki-questions?question=' + q.uid}>{q.text}</Link> <Badge>{q.state}</Badge>
              </li>
            ))}
          </Section>
          <Section title="Feedback" count={d.feedback.length}>
            {d.feedback.map((f) => (
              <li key={f.entry} data-live-row={f.entry}>
                <Link to={'/wiki-feedback?entry=' + f.entry}>
                  {f.entry} · {f.title}
                </Link>{' '}
                <Badge>{f.status}</Badge>
              </li>
            ))}
          </Section>
          <Section title="Entities touched" count={d.entities.length}>
            {d.entities.map((e) => (
              <li key={e.uid} data-live-row={e.uid}>
                <Link to={'/w/' + e.uid}>{e.name}</Link>
                {e.inferred && ' (inferred from current ownership)'}
              </li>
            ))}
          </Section>
          {!!d.history.length && (
            <Section title="History" count={d.history.length}>
              {d.history
                .slice()
                .reverse()
                .map((e) => (
                  <li key={e.id} data-live-row={'action' + e.id}>
                    {e.kind === 'rename'
                      ? 'Renamed to ' + e.text
                      : e.kind === 'close'
                        ? 'Closed'
                        : 'Reopened'}
                    {e.kind !== 'rename' && e.text && e !== lastClose && ' · ' + e.text}
                    <div className="muted small-text">{stamp(e)}</div>
                  </li>
                ))}
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}
