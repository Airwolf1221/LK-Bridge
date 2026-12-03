/**
 * T2 (ADR 0092): the owner's review of agents' suggestions and questions, in the builder's side panel. The open items
 * of this tree (filtered by region and agent) are listed; picking one selects its node, whose review shows the node's
 * context, each suggestion beside the current content with the agent's rationale, and Approve, Edit and approve, and
 * Reject with a note; questions take an answer. Approving is the builder's own change (`applySuggestion`), so undo,
 * history, export and the digest treat it as any edit of the owner's; rejections and answers are recorded on the bridge.
 */
import { useMemo, useState } from 'react';
import { CATEGORY_LABEL, contentSummary, type Draft, type NodeContent, type Suggestion } from './model';

export interface ReviewActions {
  pick: (nodeId: string) => void;
  approve: (s: Suggestion, content?: NodeContent) => void;
  reject: (s: Suggestion, note: string) => Promise<boolean>;
  answer: (s: Suggestion, answer: string) => Promise<boolean>;
  reopen: (s: Suggestion) => Promise<boolean>;
}

const when = (at: number) => new Date(at).toLocaleString('en-GB');

export function ReviewPanel({
  draft,
  open,
  selectedNode,
  nodeHistory,
  readOnly,
  act,
}: {
  draft: Draft;
  /** The tree's open suggestions and questions (those a node has already taken up left out). */
  open: readonly Suggestion[] | undefined;
  selectedNode: string | null;
  /** Every suggestion and question on the selected node, decided ones included (undefined while loading). */
  nodeHistory: readonly Suggestion[] | undefined;
  readOnly: boolean;
  act: ReviewActions;
}) {
  const [region, setRegion] = useState('');
  const [agent, setAgent] = useState('');
  const nodes = useMemo(() => new Map(draft.nodes.map((n) => [n.nodeId, n])), [draft]);
  const agents = useMemo(
    () => [...new Set((open ?? []).map((s) => s.agent.label))].sort((a, b) => a.localeCompare(b)),
    [open],
  );
  const shown = (open ?? []).filter(
    (s) =>
      (!region || (nodes.get(s.nodeId)?.region ?? '') === (region === '-' ? '' : region)) &&
      (!agent || s.agent.label === agent),
  );
  const selected = selectedNode ? nodes.get(selectedNode) : undefined;
  return (
    <section aria-label="Agents’ suggestions">
      {selected && (
        <NodeReview
          draft={draft}
          nodeId={selected.nodeId}
          history={nodeHistory}
          open={(open ?? []).filter((s) => s.nodeId === selected.nodeId)}
          readOnly={readOnly}
          act={act}
        />
      )}
      <h3>Open for review ({open?.length ?? '…'})</h3>
      <div className="row">
        <label className="inline small-text">
          Region{' '}
          <select aria-label="Filter by region" value={region} onChange={(e) => setRegion(e.target.value)}>
            <option value="">All</option>
            {draft.regions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
            <option value="-">No region</option>
          </select>
        </label>
        <label className="inline small-text">
          Agent{' '}
          <select aria-label="Filter by agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">All</option>
            {agents.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
      </div>
      {!open ? (
        <p className="muted">Loading…</p>
      ) : !shown.length ? (
        <p className="muted">
          {open.length ? 'Nothing matches these filters.' : 'No suggestions or questions are waiting.'}
        </p>
      ) : (
        <ul className="st-review-list" aria-label="Open suggestions and questions">
          {shown.map((s) => {
            const n = nodes.get(s.nodeId);
            return (
              <li key={s.id}>
                <button
                  type="button"
                  className="link"
                  aria-current={s.nodeId === selectedNode || undefined}
                  onClick={() => act.pick(s.nodeId)}
                >
                  <span className={`badge ${s.kind === 'question' ? 'badge-warn' : 'badge-info'}`}>
                    {s.kind === 'question' ? 'Question' : 'Suggestion'}
                  </span>{' '}
                  <strong>{draft.layout.nodes[s.nodeId]?.label || s.nodeId}</strong>{' '}
                  <span className="muted small-text">
                    {n ? CATEGORY_LABEL[n.category] : s.category} · {s.agent.label} · {when(s.createdAt)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function NodeReview({
  draft,
  nodeId,
  history,
  open,
  readOnly,
  act,
}: {
  draft: Draft;
  nodeId: string;
  history: readonly Suggestion[] | undefined;
  open: readonly Suggestion[];
  readOnly: boolean;
  act: ReviewActions;
}) {
  const n = draft.nodes.find((x) => x.nodeId === nodeId)!;
  const region = draft.regions.find((r) => r.id === n.region);
  const taken = n.suggestion ?? null;
  const decided = (history ?? []).filter((s) => s.status !== 'open' && s.id !== taken);
  return (
    <div className="st-node-review" aria-label={`Review of ${nodeId}`}>
      <h3>
        {draft.layout.nodes[nodeId]?.label || nodeId} <span className="mono muted">{nodeId}</span>
      </h3>
      <p className="small-text">
        <span className="badge">{CATEGORY_LABEL[n.category]}</span> <span className="badge">{n.status}</span>{' '}
        {region && <span className="badge">{region.label}</span>}
      </p>
      {n.intent && (
        <p className="small-text">
          <strong>Your intent:</strong> {n.intent}
        </p>
      )}
      <div className="st-current">
        <strong className="small-text">Current content</strong>
        {n.content ? (
          <ContentView content={n.content} />
        ) : (
          <p className="muted small-text">None yet (a blank).</p>
        )}
        {taken && <p className="muted small-text">Approved from an agent’s suggestion.</p>}
      </div>
      {open.map((s) =>
        s.kind === 'question' ? (
          <QuestionCard key={s.id} s={s} readOnly={readOnly} act={act} />
        ) : (
          <SuggestionCard key={s.id} s={s} readOnly={readOnly} act={act} />
        ),
      )}
      {!open.length && <p className="muted small-text">Nothing open on this node.</p>}
      {decided.length > 0 && (
        <details className="st-earlier">
          <summary>Earlier ({decided.length})</summary>
          <ul>
            {decided.map((s) => (
              <li key={s.id} className="small-text">
                <span className="badge">{s.status}</span> {s.agent.label}, {when(s.createdAt)}:{' '}
                {s.kind === 'question' ? s.question : contentSummary(s.content) || '—'}
                {s.note && (
                  <>
                    {' '}
                    —{' '}
                    <em>
                      {s.kind === 'question' ? 'answer' : 'your note'}: {s.note}
                    </em>
                  </>
                )}
                {s.status === 'rejected' && !readOnly && (
                  <button type="button" className="small" onClick={() => void act.reopen(s)}>
                    Reopen
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function ContentView({ content }: { content: NodeContent }) {
  const ability = content.ability as Record<string, unknown> | undefined;
  return (
    <div className="st-content small-text">
      <p>{contentSummary(content) || '—'}</p>
      {content.description && <p>{content.description}</p>}
      {ability && (
        <dl className="st-ability">
          {(
            [
              ['name', 'Ability'],
              ['cost', 'Cost'],
              ['duration', 'Duration'],
              ['cooldown', 'Cooldown'],
              ['upkeep', 'Upkeep'],
              ['interruption', 'Interruption'],
              ['stackingStage', 'Stacking stage'],
            ] as const
          )
            .filter(([k]) => typeof ability[k] === 'string')
            .map(([k, label]) => (
              <div key={k}>
                <dt>{label}</dt>
                <dd>{String(ability[k])}</dd>
              </div>
            ))}
        </dl>
      )}
      <details>
        <summary>As stored</summary>
        <pre className="mono">{JSON.stringify(content, null, 2)}</pre>
      </details>
    </div>
  );
}

function SuggestionCard({ s, readOnly, act }: { s: Suggestion; readOnly: boolean; act: ReviewActions }) {
  const [mode, setMode] = useState<'view' | 'edit' | 'reject'>('view');
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => {
    if (mode !== 'edit') return null;
    try {
      const v = JSON.parse(text) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v)
        ? { ok: true as const, content: v as NodeContent }
        : { ok: false as const, error: 'The content is a JSON object.' };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  }, [mode, text]);
  return (
    <article className="card st-suggestion" aria-label={`Suggestion by ${s.agent.label}`}>
      <p className="small-text">
        <strong>{s.agent.label}</strong> <span className="muted">{when(s.createdAt)}</span>{' '}
        {s.revision && <span className="badge badge-warn">Revision of approved content</span>}
      </p>
      {s.content && <ContentView content={s.content} />}
      <p className="small-text">
        <strong>Rationale:</strong> {s.rationale}
      </p>
      {!readOnly && mode === 'view' && (
        <div className="row">
          <button type="button" className="primary small" onClick={() => act.approve(s)}>
            Approve
          </button>
          <button
            type="button"
            className="small"
            onClick={() => {
              setText(JSON.stringify(s.content, null, 2));
              setMode('edit');
            }}
          >
            Edit and approve…
          </button>
          <button type="button" className="small danger" onClick={() => setMode('reject')}>
            Reject…
          </button>
        </div>
      )}
      {mode === 'edit' && (
        <div>
          <label className="small-text" htmlFor={`edit-${s.id}`}>
            The content as it will be approved (JSON)
          </label>
          <textarea
            id={`edit-${s.id}`}
            rows={10}
            className="mono"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {parsed && !parsed.ok && <span className="st-invalid">{parsed.error}</span>}
          <div className="row">
            <button
              type="button"
              className="primary small"
              disabled={!parsed?.ok}
              onClick={() => parsed?.ok && act.approve(s, parsed.content)}
            >
              Approve with my edits
            </button>
            <button type="button" className="small" onClick={() => setMode('view')}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {mode === 'reject' && (
        <div>
          <label className="small-text" htmlFor={`reject-${s.id}`}>
            Your note to the agent (agents read it with the node)
          </label>
          <textarea id={`reject-${s.id}`} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="row">
            <button
              type="button"
              className="danger small"
              disabled={!note.trim() || busy}
              onClick={() => {
                setBusy(true);
                void act.reject(s, note).finally(() => setBusy(false));
              }}
            >
              Reject with this note
            </button>
            <button type="button" className="small" onClick={() => setMode('view')}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

function QuestionCard({ s, readOnly, act }: { s: Suggestion; readOnly: boolean; act: ReviewActions }) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <article className="card st-question" aria-label={`Question from ${s.agent.label}`}>
      <p className="small-text">
        <span className="badge badge-warn">Question</span> <strong>{s.agent.label}</strong>{' '}
        <span className="muted">{when(s.createdAt)}</span>
      </p>
      <p>{s.question}</p>
      {!readOnly && (
        <>
          <label className="small-text" htmlFor={`answer-${s.id}`}>
            Your answer (agents read it with the node)
          </label>
          <textarea
            id={`answer-${s.id}`}
            rows={3}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
          <button
            type="button"
            className="primary small"
            disabled={!answer.trim() || busy}
            onClick={() => {
              setBusy(true);
              void act.answer(s, answer).finally(() => setBusy(false));
            }}
          >
            Answer
          </button>
        </>
      )}
    </article>
  );
}
