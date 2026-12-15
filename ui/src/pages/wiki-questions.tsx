import { useState } from 'react';
import { Badge, Button, Empty, ErrorNote, Loading, PageHeader, useAction } from '../components';
import { fmtAgo } from '../format';
import { useNow, useReloadOn } from '../hooks';
import { useProject, useProjectApi, useScopedApi } from '../project';
import { useRoute } from '../router';
import { authorText, reviewWiki } from './wiki-review';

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
  state: 'open' | 'answered';
  askedBy: string | null;
  createdAt: number;
  answer?: string;
  answeredAt?: number;
  ruling?: string;
  /** W4c.6 (ADR 0127): the unresolved point it asks about. */
  point?: { uid: string; text: string; state: 'open' | 'settled' | 'withdrawn' };
}

interface QuestionsPayload {
  wiki: 'trial' | 'live';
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

export function WikiQuestionsPage({ mode }: { mode?: 'shadow' | 'primary' | undefined }) {
  const { selected } = useProject();
  // W4c.5 (ADR 0126): the wiki is in the address, as on Review (live in primary, trial in shadow by default).
  const { query, navigate } = useRoute();
  const which = reviewWiki(query, mode);
  const setWhich = (w: 'trial' | 'live') => navigate(`/wiki-questions?wiki=${w}`, { replace: true });
  const open = useScopedApi<QuestionsPayload>(`/wiki/questions?wiki=${which}&state=open&limit=100`);
  const answered = useScopedApi<QuestionsPayload>(`/wiki/questions?wiki=${which}&state=answered&limit=20`);
  const api = useProjectApi();
  const { run, busy } = useAction();
  const now = useNow(30_000);
  // W4c.5 (ADR 0126): a question opened or answered, here or by an agent.
  useReloadOn(
    ['wiki'],
    () => {
      open.reload();
      answered.reload();
    },
    500,
  );
  const [status, setStatus] = useState<{ doing?: string; done?: string; failed?: boolean } | null>(null);

  const answer = async (q: QuestionView, words: string, ruling: string | null, settles: boolean) => {
    const doing = `Answering ${q.question}…`;
    setStatus({ doing });
    const r = await run(() =>
      api.post<{ message: string }>(`/wiki/questions/${q.question}/answer?wiki=${which}`, {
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

  return (
    <>
      <PageHeader title="Wiki questions" project={selected} />
      <p className="muted">
        What agents, reverts and the calendar could not decide for themselves. Pick a side or answer in your
        own words; when the answer settles canon, make it a ruling and your words are kept as one. Agents see
        your answers.
      </p>
      <div role="status" aria-live="polite" className="wiki-status" data-testid="questions-status">
        {status?.doing && !status.done && <p>{status.doing}</p>}
        {status?.done && <p className={status.failed ? 'bad' : 'ok'}>{status.done}</p>}
      </div>
      <fieldset className="inline" aria-label="Which wiki">
        {(['trial', 'live'] as const).map((w) => (
          <label key={w} className="inline">
            <input type="radio" name="wiki" checked={which === w} onChange={() => setWhich(w)} />{' '}
            {w === 'trial' ? 'Trial wiki' : 'Live wiki'}
          </label>
        ))}
      </fieldset>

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
                The live wiki is a shadow of LegendKeeper: its questions are shown here, and answered once the
                wiki is primary. Answer in the trial wiki to try it.
              </p>
            )}
            {open.data.questions.length === 0 ? (
              <Empty>No open questions in the {which === 'trial' ? 'trial' : 'live'} wiki.</Empty>
            ) : (
              open.data.questions.map((q) => (
                <Question
                  key={q.question}
                  q={q}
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
              <li key={q.question} data-question={q.question}>
                <strong>{q.text}</strong>
                <br />
                <span>“{q.answer}”</span>
                {q.ruling && (
                  <>
                    {' '}
                    <Badge tone="info">ruling {q.ruling}</Badge>
                  </>
                )}
                {q.answeredAt && <span className="muted"> · {fmtAgo(q.answeredAt, now)}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/** One open question: its sides as one-click answers, or the owner's own words; and, optionally, a ruling. */
function Question(props: {
  q: QuestionView;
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
  const send = async (text: string) => {
    if (await props.onAnswer(text, makeRuling ? summary : null, canSettle && settles)) {
      setWords('');
      setMakeRuling(false);
      setSummary('');
    }
  };
  const off = !props.writable;
  return (
    <article className="question card" aria-label={`Question ${q.question}`} data-question={q.question}>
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
        disabled={off}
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
