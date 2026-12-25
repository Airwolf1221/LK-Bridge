import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { WikiChange } from '../../../src/wiki/events';
import type { WikiScope } from '../../../src/wiki/scope-types';
import { apiConfig, ApiError, maybeSaved } from '../api';
import { Badge, Button, Empty, ErrorNote, IdDetails, Loading, PageHeader, useAction } from '../components';
import { EntityPicker } from '../reader/facts';
import { fmtAgo, fmtTime } from '../format';
import { useNow } from '../hooks';
import { dropKept, keep, readKept, useUnsaved } from '../unsaved';
import { useActivity, questionsChanged, useListFilter } from './wiki-live';
import { useLiveApi } from '../reader/live';
import { useProject, useProjectApi } from '../project';
import { Link, useRoute } from '../router';
import { authorText } from './wiki-review';

/**
 * W3b (ADR 0114; W3 part 9): the wiki's questions for the owner, answered here. Every kind comes here: an agent's
 * `wiki_ask` (with the sides it chooses between and the context), a revert's overlap, and a date a calendar change could
 * not keep. As on the Inconsistencies page (I1.3), the owner picks a side or answers in their own words; when they say
 * the answer settles canon it becomes a ruling as well, in their words. Agents read the answers with
 * `wiki_open_questions`. Nothing here reads or writes LegendKeeper.
 */

export interface QuestionView {
  question: string;
  kind: string;
  text: string;
  sides?: string[];
  context?: string;
  items: string[];
  deletedItems?: string[];
  state: 'open' | 'answered';
  askedBy: string | null;
  connection?: string;
  workstream?: { uid: string; title: string };
  passages?: { uid: string; text: string }[];
  missingDocuments?: number;
  records?: {
    type?: string;
    owner?: string;
    document?: number;
    uid: string;
    name: string;
    deleted: number;
  }[];
  history?: { at: number; reason: string; previous: NonNullable<QuestionView['carryOut']> }[];
  createdAt: number;
  answer?: string;
  answeredAt?: number;
  ruling?: string;
  /** WRITE-4 (ADR 0169): the revert that withdrew its ruling. */
  rulingWithdrawnBy?: string;
  /** W4c.6 (ADR 0127): the unresolved point it asks about. */
  point?: { uid: string; text: string; state: 'open' | 'settled' | 'withdrawn' };
  /** W5b.3 (ADR 0144): whether the answer has been carried out into the wiki. */
  carryOut?: {
    state: 'to_carry_out' | 'carried_out' | 'nothing_to_change';
    revisions?: string[];
    decisionVersion?: string;
    warning?: string;
    reverted?: { revision: string; reverts: { revision: string; questions: string[] }[] }[];
    reason?: string;
    /** TOOL-6: carried out by an edit that touches nothing the question lists, with the agent's reason. */
    elsewhere?: true;
    by?: string;
    at?: number;
  };
}

const CARRY_WORDS: Record<NonNullable<QuestionView['carryOut']>['state'], string> = {
  to_carry_out: 'to carry out',
  carried_out: 'carried out',
  nothing_to_change: 'nothing to change',
};

interface QuestionsPayload {
  slug: string;
  writable: boolean;
  total: number;
  questions: QuestionView[];
  facets?: { connections: string[]; workstreams: { uid: string; title: string }[] };
}

// Only the two loaded lists need the evidence, not the sidebar count.
// A block can be cited on its own, without its document in items.
function evidenceIds(s: WikiScope) {
  const touched = new Set<string>();
  for (const ids of [
    s.tabs,
    s.documents,
    s.wikiDocuments,
    s.entities,
    s.pages,
    s.names,
    s.renamed,
    s.retyped,
  ]) {
    if (ids === 'many') return 'many';
    for (const id of ids ?? []) touched.add(id);
  }
  for (const pairs of [s.owned, s.changed, s.deleted, s.moved, s.inserted]) {
    if (pairs === 'many') return 'many';
    for (const [parent, id] of pairs ?? []) {
      touched.add(parent);
      touched.add(id);
    }
  }
  return touched;
}

function evidenceChanged(touched: Set<string> | 'many', page: QuestionsPayload | undefined) {
  return (
    touched === 'many' ||
    (touched.size > 0 &&
      (!page ||
        page.questions.some(
          (q) =>
            q.items.some((id) => touched.has(id)) ||
            q.records?.some((r) => touched.has(r.uid) || (r.owner && touched.has(r.owner))),
        )))
  );
}

function useQuestions(path: string | null, extra?: (scope: WikiScope, change: WikiChange) => boolean) {
  const { selected } = useProject();
  const duringRead = useRef(new Set<string>());
  // A replacement GET of the same URL has a fresh snapshot and owns its own evidence.
  const onRequestStart = useCallback(() => duringRead.current.clear(), []);
  useLayoutEffect(() => onRequestStart, [selected, path, onRequestStart]);
  return useLiveApi<QuestionsPayload>(
    path,
    (scope, data, change, loading) => {
      if (questionsChanged(scope, data, change) || extra?.(scope, change)) return true;
      const touched = evidenceIds(scope);
      if (evidenceChanged(touched, data)) return true;
      // A response can introduce a record that was absent when the event arrived.
      // Keep exact ids only for this read. Explicit broad scopes match above.
      if (loading && touched !== 'many') for (const id of touched) duringRead.current.add(id);
      return false;
    },
    undefined,
    {
      onRequestStart,
      recheck(data) {
        const changed = evidenceChanged(duringRead.current, data);
        duringRead.current.clear();
        return changed;
      },
    },
  );
}

const KIND_WORDS: Record<string, string> = {
  open: 'asked',
  revert_overlap: 'revert overlap',
  calendar_date: 'calendar date',
  date_conflict: 'date conflict',
};

export function WikiQuestionsPage() {
  const { selected } = useProject();
  const linked = useRoute()
    .query.get('question')
    ?.match(/^q_\w+$/)?.[0];
  const key = selected + '.questions.' + (linked ?? '');
  const [openOffset, setOpenOffset] = useListFilter<number>(key + '.open', 0);
  const [offset, setOffset] = useListFilter<number>(key + '.answered', 0);
  const [carry, setCarry] = useListFilter<string>(key + '.carry', '');
  const [connection, setConnection] = useListFilter<string>(key + '.connection', '');
  const [workstream, setWorkstream] = useListFilter<string>(key + '.stream', '');
  const [entity, setEntity] = useListFilter<string>(key + '.entity', '');
  const [name, setName] = useListFilter<string>(key + '.name', '');
  const [from, setFrom] = useListFilter<string>(key + '.from', '');
  const [until, setUntil] = useListFilter<string>(key + '.until', '');
  const [text, setText] = useListFilter<string>(key + '.text', '');
  const [order, setOrder] = useListFilter<string>(key + '.order', 'answered-desc');
  const [heldAnswers, holdAnswers] = useState<QuestionsPayload>();
  const [sort, direction] = order.split('-');
  const change = (set: (value: string) => void, value: string) => {
    if (heldAnswers) return;
    setOffset(0);
    set(value);
  };
  const params = new URLSearchParams();
  if (linked) params.set('uid', linked);
  else {
    for (const [k, v] of Object.entries({
      carryOut: carry,
      connection,
      workstream,
      entity,
      text: text.trim(),
      sort,
      direction,
    }))
      if (v) params.set(k, v);
    if (from) params.set('answeredFrom', new Date(from + 'T00:00:00').toISOString());
    if (until) {
      const end = new Date(until + 'T00:00:00');
      end.setDate(end.getDate() + 1);
      params.set('answeredBefore', end.toISOString());
    }
  }
  const open = useQuestions(
    `/wiki/questions?state=open&limit=${PAGE}&offset=${openOffset}` + (linked ? '&uid=' + linked : ''),
  );
  // FB-127: keep the exact rows on screen at the warning. Even a refresh already
  // in flight could remove the row or change the key of its unfinished reset form.
  const liveAnswers = useQuestions(
    heldAnswers ? null : `/wiki/questions?state=answered&limit=${PAGE}&offset=${offset}&${params}`,
    (s, c) => c.change === 'reverted' || !!s.workstreams,
  );
  useLayoutEffect(() => {
    const hold = () => holdAnswers(liveAnswers.data);
    window.addEventListener('dashboard-outdated', hold);
    return () => window.removeEventListener('dashboard-outdated', hold);
  }, [liveAnswers.data]);
  const answered = {
    ...liveAnswers,
    data: heldAnswers ?? liveAnswers.data,
    reload: () => {
      if (!apiConfig.outdated) liveAnswers.reload();
    },
  };
  const facets = answered.data?.facets;
  const api = useProjectApi();
  const { run, busy } = useAction();
  const now = useNow(30_000);
  const [drafts, setDrafts] = useState<Map<string, QuestionView>>(() => new Map());
  const questions = [...(open.data?.questions ?? [])];
  // The open page may roll over, or another browser may answer the
  // very question being drafted. Keep its keyed editor until dismissed.
  for (const q of drafts.values()) if (!questions.some((x) => x.question === q.question)) questions.push(q);
  // useLiveApi keeps the previous page during a request. Change the activity
  // key with the results so changing a filter never announces new arrivals.
  const openPage = useMemo(() => openOffset, [open.data]);
  const answerPage = useMemo(() => [offset, params.toString()], [answered.data]);
  const { root, notice } = useActivity(
    JSON.stringify([key, openPage, answerPage]),
    open.data && answered.data
      ? [...open.data.questions, ...answered.data.questions].map((q) => q.question)
      : undefined,
    useMemo(() => [open.data, answered.data], [open.data, answered.data]),
  );
  const [status, setStatus] = useState<{ doing?: string; done?: string; failed?: boolean } | null>(null);

  const answer = async (q: QuestionView, words: string, ruling: string | null, settles: boolean) => {
    const doing = `Answering ${q.question}…`;
    setStatus({ doing });
    // DASH-1: a lost reply may have followed a saved answer: the question is read again before anything is said.
    let unknown = false;
    const r = await run(async () => {
      try {
        return await api.post<{ message: string }>(`/wiki/questions/${q.question}/answer`, {
          answer: words,
          ...(ruling !== null ? { ruling: { summary: ruling } } : {}),
          ...(settles ? { settles: true } : {}),
        });
      } catch (e) {
        if (!maybeSaved(e)) throw e;
        const now = await api
          .get<QuestionsPayload>(`/wiki/questions?state=all&uid=${encodeURIComponent(q.question)}`)
          .then((p) => p.questions.find((x) => x.question === q.question) ?? null)
          .catch(() => undefined);
        if (now?.state === 'answered' && now.answer?.trim() === words.trim())
          return { message: `Answered ${q.question}: the connection dropped, but your answer was saved.` };
        if (now === undefined) unknown = true;
        else
          throw new ApiError(
            0,
            'NOT_SAVED',
            'The connection dropped before the answer was saved. Try again.',
          );
        throw e;
      }
    });
    setStatus(
      r
        ? { done: r.message }
        : unknown
          ? {
              done: 'The connection dropped. Your answer may have been saved: check the question before answering again.',
              failed: true,
            }
          : { done: 'The answer was not saved: see the message.', failed: true },
    );
    open.reload();
    answered.reload();
    return Boolean(r);
  };

  // W5b.3 (ADR 0144): an answer recorded as carried out (or as needing no change) set back, for agents to carry out.
  const setBack = async (q: QuestionView, reason: string) => {
    setStatus({ doing: `Setting ${q.question} back to carry out…` });
    const decisionVersion = q.carryOut?.decisionVersion;
    if (!decisionVersion) {
      setStatus({
        done: 'The decision version is missing. Check the refreshed answer and try again.',
        failed: true,
      });
      answered.reload();
      return false;
    }
    const r = await run(async () => {
      try {
        return await api.post<{ message: string }>(`/wiki/questions/${q.question}/to-carry-out`, {
          reason,
          decisionVersion,
        });
      } catch (e) {
        if (e instanceof ApiError && e.code === 'CONFLICT') return { message: e.message, conflict: true };
        throw e;
      }
    });
    const saved = !!r && !('conflict' in r);
    setStatus({ done: r?.message ?? 'It was not set back: see the message.', failed: !saved });
    answered.reload();
    return saved;
  };

  return (
    <div ref={root}>
      {notice}
      <PageHeader title="Wiki Questions" project={selected}>
        {linked && <Link to="/wiki-questions">All questions</Link>}
      </PageHeader>
      <p className="muted">
        What agents, reverts and the calendar could not decide for themselves. Pick a side or answer in your
        own words; when the answer settles canon, make it a ruling and your words are kept as one. Agents see
        your answers.
      </p>
      <div role="status" aria-live="polite" className="wiki-status" data-testid="questions-status">
        {status?.doing && !status.done && <p>{status.doing}</p>}
        {status?.done && <p className={status.failed ? 'bad' : 'ok'}>{status.done}</p>}
      </div>

      <section className="card" aria-labelledby="wqo-h">
        <h2 id="wqo-h">Open questions</h2>
        {open.error && <ErrorNote error={open.error} onRetry={open.reload} />}
        {!open.data ? (
          !open.error && <Loading />
        ) : (
          <>
            <Pager label="open questions" total={open.data.total} offset={openOffset} move={setOpenOffset} />
            {!open.data.writable && (
              <p className="muted" data-testid="questions-live-note">
                The wiki is a shadow of LegendKeeper: its questions are shown here, and answered once the wiki
                is primary.
              </p>
            )}
            {questions.length === 0 ? (
              <Empty>No open questions.</Empty>
            ) : (
              questions.map((q) => (
                <Question
                  key={q.question}
                  q={q}
                  displaced={!open.data!.questions.some((x) => x.question === q.question)}
                  onDraft={(keep) =>
                    setDrafts((prev) => {
                      if (prev.has(q.question) === keep) return prev;
                      const next = new Map(prev);
                      if (keep) next.set(q.question, q);
                      else next.delete(q.question);
                      return next;
                    })
                  }
                  now={now}
                  busy={busy}
                  writable={open.data!.writable}
                  onAnswer={(words, ruling, settles) => answer(q, words, ruling, settles)}
                />
              ))
            )}
          </>
        )}
      </section>

      <section className="card" aria-labelledby="wqa-h">
        <h2 id="wqa-h">Answered</h2>
        {!linked && (
          <div className="question-filters" inert={!!heldAnswers}>
            <label>
              Carry-out state
              <select value={carry} onChange={(e) => change(setCarry, e.target.value)}>
                <option value="">All</option>
                {Object.entries(CARRY_WORDS).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Asked by
              <select value={connection} onChange={(e) => change(setConnection, e.target.value)}>
                <option value="">All connections</option>
                {facets?.connections.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              Workstream
              <select value={workstream} onChange={(e) => change(setWorkstream, e.target.value)}>
                <option value="">All workstreams</option>
                {facets?.workstreams.map((w) => (
                  <option key={w.uid} value={w.uid}>
                    {w.title}
                  </option>
                ))}
              </select>
            </label>
            <div>
              Record
              <EntityPicker
                label="Record"
                value={entity ? { uid: entity, name } : null}
                onChange={(v) => {
                  if (heldAnswers) return;
                  change(setEntity, v?.uid ?? '');
                  setName(v?.name ?? '');
                }}
              />
            </div>
            <label>
              Answered from
              <input type="date" max={until} value={from} onChange={(e) => change(setFrom, e.target.value)} />
            </label>
            <label>
              Answered to
              <input
                type="date"
                min={from}
                value={until}
                onChange={(e) => change(setUntil, e.target.value)}
              />
            </label>
            <label>
              Question or answer
              <input
                type="search"
                maxLength={500}
                value={text}
                onChange={(e) => change(setText, e.target.value)}
              />
            </label>
            <label>
              Sort by
              <select value={order} onChange={(e) => change(setOrder, e.target.value)}>
                <option value="answered-desc">Answered, newest first</option>
                <option value="answered-asc">Answered, oldest first</option>
                <option value="asked-desc">Asked, newest first</option>
                <option value="asked-asc">Asked, oldest first</option>
              </select>
            </label>
          </div>
        )}
        {answered.error && <ErrorNote error={answered.error} onRetry={answered.reload} />}
        {!answered.data ? (
          !answered.error && <Loading />
        ) : (
          <>
            <Pager
              label="answered questions"
              total={answered.data.total}
              offset={offset}
              move={setOffset}
              disabled={!!heldAnswers}
            />
            {!answered.data.questions.length ? (
              <Empty>No matching answers.</Empty>
            ) : (
              <div className="table-wrap">
                <table className="question-table" data-testid="answered">
                  <thead>
                    <tr>
                      {[
                        'Question',
                        'Your answer',
                        'Asked',
                        'Answered',
                        'Asked by',
                        'Records',
                        'Carry-out state',
                      ].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {answered.data.questions.map((q) => (
                      <AnswerRow key={q.question} q={q} busy={busy} reset={(reason) => setBack(q, reason)} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

const PAGE = 50;
function Pager({
  label,
  total,
  offset,
  move,
  disabled = false,
}: {
  label: string;
  total: number;
  offset: number;
  move: (n: number) => void;
  disabled?: boolean;
}) {
  return (
    <nav className="question-pages" aria-label={label}>
      <strong>
        {total} {label}
      </strong>
      {(offset > 0 || total > PAGE) && (
        <>
          <Button disabled={disabled || !offset} onClick={() => move(offset - PAGE)}>
            Previous
          </Button>
          <span>
            Page {offset / PAGE + 1}
            {offset < total && ' of ' + Math.ceil(total / PAGE)}
          </span>
          <Button disabled={disabled || offset + PAGE >= total} onClick={() => move(offset + PAGE)}>
            Next
          </Button>
        </>
      )}
    </nav>
  );
}

function Outcome({ value }: { value: NonNullable<QuestionView['carryOut']> }) {
  return (
    <div className="carry-out" data-testid="carry-out" data-state={value.state}>
      <Badge tone={value.state === 'to_carry_out' ? 'warn' : 'ok'}>{CARRY_WORDS[value.state]}</Badge>
      {value.warning && (
        <details>
          <summary className="evidence-warning">{value.warning}</summary>
          <p>Check the current wording before setting this answer back.</p>
          {value.reverted?.map((e) => (
            <div key={e.revision}>
              Change <Link to={'/review?revision=' + e.revision}>{e.revision}</Link>
              {e.reverts.map((r) => (
                <div key={r.revision}>
                  Revert <Link to={'/review?revision=' + r.revision}>{r.revision}</Link>
                  {r.questions.map((q) => (
                    <div key={q}>
                      Overlap <Link to={'/wiki-questions?question=' + q}>{q}</Link>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </details>
      )}
      {value.revisions
        ?.filter((r) => !value.reverted?.some((e) => e.revision === r))
        .map((r) => (
          <div key={r}>
            <Link to={'/review?revision=' + r}>{r}</Link>
          </div>
        ))}
      {value.elsewhere && (
        <div className="evidence-warning" data-testid="carry-out-elsewhere">
          Cites an edit elsewhere: none of these revisions changed what the question is about. The agent’s
          reason:
        </div>
      )}
      {value.reason && <div>“{value.reason}”</div>}
      {value.by && (
        <div className="muted">
          {authorText(value.by)} {fmtTime(value.at)}
        </div>
      )}
    </div>
  );
}

// A new decision clears only its reset form. Keep the reader’s question expanded.
function ResetDecision({
  question,
  busy,
  reset,
}: {
  question: string;
  busy: boolean;
  reset: (reason: string) => Promise<boolean>;
}) {
  const [reason, setReason] = useState('');
  return (
    <details>
      <summary>Set back</summary>
      <label>
        Reason
        <textarea maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <Button
        busy={busy}
        disabled={!reason.trim()}
        aria-label={`Set ${question} back to carry out`}
        onClick={() =>
          void reset(reason.trim()).then((saved) => {
            if (saved) setReason('');
          })
        }
      >
        To carry out
      </Button>
    </details>
  );
}

/** The ids a question cites that have no record to name them (an unavailable document, an item not found). */
function unnamedIds(q: QuestionView): string[] {
  const records = q.records ?? [];
  return q.items.filter((id) => !records.some((r) => r.uid === id) && !q.passages?.some((p) => p.uid === id));
}

/** DASH-11: a question's ids, behind “Details”: its own, its passages', the point's and those no record names. */
function questionIds(q: QuestionView): string[] {
  return [q.question, ...(q.passages ?? []).map((p) => p.uid), ...unnamedIds(q), q.point?.uid ?? ''];
}

function Records({ q }: { q: QuestionView }) {
  const records = q.records ?? [];
  const ids = unnamedIds(q);
  return (
    <>
      {records.map((r) => (
        <span key={r.uid}>
          {' '}
          ·{' '}
          {r.deleted ? (
            (r.name || r.uid) + ' (deleted)'
          ) : (
            <Link
              to={
                r.owner
                  ? '/w/' + r.owner + (r.type === 'description' ? '' : '/' + r.uid)
                  : (r.document ? '/w/doc/' : '/w/') + r.uid
              }
            >
              {r.name}
            </Link>
          )}
          {r.type && (
            <span className="muted"> ({r.document && r.type === 'entity' ? 'document' : r.type})</span>
          )}
        </span>
      ))}
      {ids.map((id) => (
        <span key={id}> · {id.startsWith('d_') ? 'Document unavailable' : 'An item not found'}</span>
      ))}
      {!!q.missingDocuments && <span> · Document unavailable ({q.missingDocuments})</span>}
      {q.passages?.map((p) => (
        <span key={p.uid}>
          {' '}
          <br />
          Current passage <span dir="auto">“{p.text}”</span>
        </span>
      ))}
      {!records.length && !ids.length && !q.missingDocuments && '–'}
    </>
  );
}

function AnswerRow({
  q,
  busy,
  reset,
}: {
  q: QuestionView;
  busy: boolean;
  reset: (reason: string) => Promise<boolean>;
}) {
  return (
    <tr data-question={q.question} data-live-row={q.question}>
      <td>
        <details>
          <summary>{q.text.length > 95 ? q.text.slice(0, 94) + '…' : q.text}</summary>
          {q.text.length > 95 && <p>{q.text}</p>}
          {q.context && <p>{q.context}</p>}
          {q.sides?.join(' / ')}
          <IdDetails ids={questionIds(q)} />
        </details>
      </td>
      <td>
        <span>“{q.answer}”</span>
        {q.ruling && <Badge tone="info">ruling {q.ruling}</Badge>}
        {q.ruling && q.rulingWithdrawnBy && <Badge tone="warn">withdrawn by {q.rulingWithdrawnBy}</Badge>}
      </td>
      <td>{fmtTime(q.createdAt)}</td>
      <td>{fmtTime(q.answeredAt)}</td>
      <td>
        {q.connection ?? (q.askedBy ? authorText(q.askedBy) : 'Unknown')}
        {q.workstream && (
          <div>
            <Link to={'/workstreams/' + q.workstream.uid}>{q.workstream.title}</Link>
          </div>
        )}
      </td>
      <td>
        <Records q={q} />
      </td>
      <td>
        {q.carryOut ? (
          <>
            <Outcome value={q.carryOut} />
            {q.carryOut.state !== 'to_carry_out' && (
              <ResetDecision
                key={q.carryOut.decisionVersion}
                question={q.question}
                busy={busy}
                reset={reset}
              />
            )}
            {q.history?.length ? (
              <details>
                <summary>History ({q.history.length})</summary>
                {q.history.map((h, i) => (
                  <div key={i}>
                    <Outcome value={h.previous} />
                    <p>
                      You set this back to carry out on {fmtTime(h.at)}. {h.reason}
                    </p>
                  </div>
                ))}
              </details>
            ) : null}
          </>
        ) : (
          'Not applicable'
        )}
      </td>
    </tr>
  );
}

/** DASH-2: an answer not yet sent, as kept in the browser. */
interface AnswerDraft {
  words: string;
  makeRuling: boolean;
  summary: string;
  settles: boolean;
}

/** One open question: its sides as one-click answers, or the owner's own words; and, optionally, a ruling. */
function Question(props: {
  q: QuestionView;
  displaced: boolean;
  onDraft: (keep: boolean) => void;
  now: number;
  busy: boolean;
  writable: boolean;
  onAnswer: (words: string, ruling: string | null, settles: boolean) => Promise<boolean>;
}) {
  const { q } = props;
  // DASH-2: an unsent answer is kept in the browser, and offered back when the question is opened again.
  const draftKey = `answer:${q.question}`;
  const [kept] = useState(() => readKept<AnswerDraft>(draftKey));
  const [words, setWords] = useState(kept?.value.words ?? '');
  const [makeRuling, setMakeRuling] = useState(kept?.value.makeRuling ?? false);
  const [summary, setSummary] = useState(kept?.value.summary ?? '');
  // W4c.6 (ADR 0127): a question about an open point: the answer can settle it. W5a (ADR 0133, FB-020): only when the
  // owner ticks it, never by default: a narrow answer (what type a thing is) must not settle a broad point it is part of.
  const canSettle = q.point?.state === 'open';
  const [settles, setSettles] = useState(kept?.value.settles ?? false);
  const [keptNote, setKeptNote] = useState(kept !== null);
  const dirty = !!(words || makeRuling || summary || settles);
  useLayoutEffect(() => props.onDraft(dirty), [dirty]);
  useEffect(() => {
    if (dirty) keep<AnswerDraft>(draftKey, { words, makeRuling, summary, settles });
    else dropKept(draftKey);
  }, [draftKey, dirty, words, makeRuling, summary, settles]);
  useUnsaved(
    dirty
      ? `Your answer to “${shortQuestion(q.text)}” is not sent. Leave anyway? (It is kept as a draft.)`
      : null,
  );
  const send = async (text: string) => {
    if (await props.onAnswer(text, makeRuling ? summary : null, canSettle && settles)) {
      setWords('');
      setMakeRuling(false);
      setSummary('');
      setSettles(false);
      setKeptNote(false);
      dropKept(draftKey);
    }
  };
  // DASH-2: an offered answer never discards typed words silently.
  const sendSide = (side: string) => {
    if (
      words.trim() &&
      !window.confirm(`Send “${side}” and discard what you wrote?\n\nYou wrote: “${words.trim()}”`)
    )
      return;
    void send(side);
  };
  const off = !props.writable || props.displaced;
  return (
    <article
      className="question card"
      aria-label={`Question ${q.question}`}
      data-question={q.question}
      data-live-row={q.question}
    >
      {keptNote && kept && dirty && (
        <p role="status" className="note note-info">
          Your unsent answer from {fmtTime(kept.at)} is back.{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setWords('');
              setMakeRuling(false);
              setSummary('');
              setSettles(false);
              setKeptNote(false);
              dropKept(draftKey);
            }}
          >
            Discard it
          </button>
        </p>
      )}
      {props.displaced && (
        <p role="status">
          This question has left the open list. Your draft is kept here.{' '}
          <button onClick={() => props.onDraft(false)}>Discard draft</button>
        </p>
      )}
      <header className="revision-head">
        <h3 dir="auto">{q.text}</h3>
        <Badge tone="warn">{KIND_WORDS[q.kind] ?? q.kind}</Badge>
      </header>
      <p className="muted">
        {q.askedBy && <>asked by {authorText(q.askedBy)} · </>}
        {fmtAgo(q.createdAt, props.now)}
        {(q.items.length > 0 || !!q.records?.length || !!q.missingDocuments) && (
          <>
            <br />
            About
            <Records q={q} />
          </>
        )}
      </p>
      {q.point && (
        <p className="small-text" data-testid="about-point">
          About what is not established: <span dir="auto">“{q.point.text}”</span>
          {q.point.state === 'settled' ? ' (already settled)' : ''}
        </p>
      )}
      <IdDetails ids={questionIds(q)} />
      {q.context && (
        <p data-testid="context" dir="auto">
          {q.context}
        </p>
      )}
      {q.sides && q.sides.length > 0 && (
        <div className="actions" aria-label="Sides">
          {q.sides.map((s) => (
            <Button
              key={s}
              busy={props.busy}
              disabled={off}
              onClick={() => sendSide(s)}
              aria-label={`This side is right: ${s}`}
            >
              {s}
            </Button>
          ))}
        </div>
      )}
      <label htmlFor={`answer-${q.question}`}>
        {q.sides?.length ? 'Or in your own words' : 'Your answer'}
      </label>
      <textarea
        id={`answer-${q.question}`}
        rows={3}
        maxLength={2000}
        value={words}
        readOnly={props.displaced}
        disabled={!props.writable}
        onChange={(e) => setWords(e.target.value)}
      />
      <label className="inline">
        <input
          type="checkbox"
          checked={makeRuling}
          disabled={off}
          onChange={(e) => setMakeRuling(e.target.checked)}
        />{' '}
        This settles canon: keep my words as a ruling
      </label>
      {canSettle && (
        <label className="inline">
          <input
            type="checkbox"
            checked={settles}
            disabled={off}
            onChange={(e) => setSettles(e.target.checked)}
          />{' '}
          My answer settles all of this point
          {q.point && (
            <span className="muted"> (“{q.point.text}”); leave it unticked if it settles only part</span>
          )}
        </label>
      )}
      {makeRuling && (
        <>
          <label htmlFor={`summary-${q.question}`}>What the ruling decides (a line)</label>
          <input
            id={`summary-${q.question}`}
            type="text"
            maxLength={300}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </>
      )}
      <div className="actions">
        <Button
          busy={props.busy}
          disabled={off || !words.trim()}
          onClick={() => void send(words)}
          aria-label={`Answer ${q.question}`}
        >
          Answer
        </Button>
      </div>
    </article>
  );
}

/** DASH-2: a question named in a leave question, by its words, cut short. */
function shortQuestion(text: string): string {
  return text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text;
}
