import { useState, useLayoutEffect } from 'react';
import { Badge, Button, Empty, ErrorNote, Loading, PageHeader, useAction } from '../components';
import { fmtAgo } from '../format';
import { useNow } from '../hooks';
import { useActivity, questionsChanged } from './wiki-live';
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
  createdAt: number;
  answer?: string;
  answeredAt?: number;
  ruling?: string;
  /** W4c.6 (ADR 0127): the unresolved point it asks about. */
  point?: { uid: string; text: string; state: 'open' | 'settled' | 'withdrawn' };
  /** W5b.3 (ADR 0144): whether the answer has been carried out into the wiki. */
  carryOut?: {
    state: 'to_carry_out' | 'carried_out' | 'nothing_to_change';
    revisions?: string[];
    reason?: string;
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
  const filter = linked ? '&uid=' + linked : '';
  const open = useLiveApi<QuestionsPayload>(
    '/wiki/questions?state=open&limit=100' + filter,
    questionsChanged,
  );
  const answered = useLiveApi<QuestionsPayload>(
    '/wiki/questions?state=answered&limit=20' + filter,
    questionsChanged,
  );
  const api = useProjectApi();
  const { run, busy } = useAction();
  const now = useNow(30_000);
  const [drafts, setDrafts] = useState<Map<string, QuestionView>>(() => new Map());
  const questions = [...(open.data?.questions ?? [])];
  // The open page may roll over, or another browser may answer the
  // very question being drafted. Keep its keyed editor until dismissed.
  for (const q of drafts.values()) if (!questions.some((x) => x.question === q.question)) questions.push(q);
  const { root, notice } = useActivity(
    'questions:' + selected,
    open.data && answered.data
      ? [...open.data.questions, ...answered.data.questions].map((q) => q.question)
      : undefined,
  );
  const [status, setStatus] = useState<{ doing?: string; done?: string; failed?: boolean } | null>(null);

  const answer = async (q: QuestionView, words: string, ruling: string | null, settles: boolean) => {
    const doing = `Answering ${q.question}…`;
    setStatus({ doing });
    const r = await run(() =>
      api.post<{ message: string }>(`/wiki/questions/${q.question}/answer`, {
        answer: words,
        ...(ruling !== null ? { ruling: { summary: ruling } } : {}),
        ...(settles ? { settles: true } : {}),
      }),
    );
    setStatus(r ? { done: r.message } : { done: 'The answer was not saved: see the message.', failed: true });
    open.reload();
    answered.reload();
    return Boolean(r);
  };

  // W5b.3 (ADR 0144): an answer recorded as carried out (or as needing no change) set back, for agents to carry out.
  const setBack = async (q: QuestionView) => {
    setStatus({ doing: `Setting ${q.question} back to carry out…` });
    const r = await run(() => api.post<{ message: string }>(`/wiki/questions/${q.question}/to-carry-out`));
    setStatus(r ? { done: r.message } : { done: 'It was not set back: see the message.', failed: true });
    answered.reload();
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
        {open.error ? (
          <ErrorNote error={open.error} onRetry={open.reload} />
        ) : !open.data ? (
          <Loading />
        ) : (
          <>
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
        {answered.error ? (
          <ErrorNote error={answered.error} onRetry={answered.reload} />
        ) : !answered.data ? (
          <Loading />
        ) : answered.data.questions.length === 0 ? (
          <Empty>Nothing answered yet.</Empty>
        ) : (
          <ul className="answered" data-testid="answered">
            {answered.data.questions.map((q) => (
              <li key={q.question} data-question={q.question} data-live-row={q.question}>
                <strong>{q.text}</strong>
                {q.items.length > 0 && (
                  <span className="muted">
                    {' '}
                    · about{' '}
                    {q.items.map((id) => (q.deletedItems?.includes(id) ? '(deleted)' : id)).join(', ')}
                  </span>
                )}
                <br />
                <span>“{q.answer}”</span>
                {q.ruling && (
                  <>
                    {' '}
                    <Badge tone="info">ruling {q.ruling}</Badge>
                  </>
                )}
                {q.answeredAt && <span className="muted"> · {fmtAgo(q.answeredAt, now)}</span>}
                {q.carryOut && (
                  <div className="carry-out" data-testid="carry-out" data-state={q.carryOut.state}>
                    <Badge tone={q.carryOut.state === 'to_carry_out' ? 'warn' : 'ok'}>
                      {CARRY_WORDS[q.carryOut.state]}
                    </Badge>
                    {q.carryOut.revisions && q.carryOut.revisions.length > 0 && (
                      <>
                        {' by '}
                        {q.carryOut.revisions.map((r, i) => (
                          <span key={r}>
                            {i > 0 && ', '}
                            <Link to={`/review?revision=${r}`}>{r}</Link>
                          </span>
                        ))}
                      </>
                    )}
                    {q.carryOut.reason && <span> · “{q.carryOut.reason}”</span>}
                    {q.carryOut.by && (
                      <span className="muted">
                        {' '}
                        · {authorText(q.carryOut.by)}
                        {q.carryOut.at ? `, ${fmtAgo(q.carryOut.at, now)}` : ''}
                      </span>
                    )}
                    {q.carryOut.state !== 'to_carry_out' && (
                      <>
                        {' '}
                        <Button
                          busy={busy}
                          className="small"
                          onClick={() => void setBack(q)}
                          aria-label={`Set ${q.question} back to carry out`}
                        >
                          To carry out
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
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
  const [words, setWords] = useState('');
  const [makeRuling, setMakeRuling] = useState(false);
  const [summary, setSummary] = useState('');
  // W4c.6 (ADR 0127): a question about an open point: the answer can settle it. W5a (ADR 0133, FB-020): only when the
  // owner ticks it, never by default: a narrow answer (what type a thing is) must not settle a broad point it is part of.
  const canSettle = q.point?.state === 'open';
  const [settles, setSettles] = useState(false);
  const dirty = !!(words || makeRuling || summary || settles);
  useLayoutEffect(() => props.onDraft(dirty), [dirty]);
  const send = async (text: string) => {
    if (await props.onAnswer(text, makeRuling ? summary : null, canSettle && settles)) {
      setWords('');
      setMakeRuling(false);
      setSummary('');
      setSettles(false);
    }
  };
  const off = !props.writable || props.displaced;
  return (
    <article
      className="question card"
      aria-label={`Question ${q.question}`}
      data-question={q.question}
      data-live-row={q.question}
    >
      {props.displaced && (
        <p role="status">
          This question has left the open list. Your draft is kept here.{' '}
          <button onClick={() => props.onDraft(false)}>Discard draft</button>
        </p>
      )}
      <header className="revision-head">
        <h3>{q.text}</h3>
        <Badge tone="warn">{KIND_WORDS[q.kind] ?? q.kind}</Badge>
      </header>
      <p className="muted">
        {q.question}
        {q.askedBy && <> · asked by {authorText(q.askedBy)}</>} · {fmtAgo(q.createdAt, props.now)}
        {q.items.length > 0 && <> · about {q.items.join(', ')}</>}
      </p>
      {q.point && (
        <p className="small-text" data-testid="about-point">
          About what is not established: “{q.point.text}” ({q.point.uid}
          {q.point.state === 'settled' ? ', already settled' : ''})
        </p>
      )}
      {q.context && <p data-testid="context">{q.context}</p>}
      {q.sides && q.sides.length > 0 && (
        <div className="actions" aria-label="Sides">
          {q.sides.map((s) => (
            <Button
              key={s}
              busy={props.busy}
              disabled={off}
              onClick={() => void send(s)}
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
