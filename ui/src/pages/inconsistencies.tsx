/**
 * I1 (ADR 0094, Part 3): the Inconsistencies page. One list of everything inconsistent the bridge knows of: the nightly
 * consistency check's findings (arkona_consistency), the retired-description findings (Part 1) and the agents' reports
 * (Part 2), filterable by subject, source (rule, agent) and state. Each item shows its passages side by side with the
 * authority. The owner decides:
 *
 * - **Fix**: the stale passage edited (the suggested correction pre-filled, editable) and confirmed: ONE job, written
 *   with If-Match, on the Review page with Revert. A consistency finding keeps its own "Pick the right value".
 * - **Not a conflict** (an optional note; I1.3, ADR 0102, was Intentional and Dismiss) or **Not now** (raised again
 *   once its passages change); agents read these decisions.
 *
 * I1.3 (ADR 0102): a question is answered per side ("This side is right"), "Both stand: not a conflict" or "Something
 * else" (the owner's words, which the next sweep acts on); each losing passage is its own row with its own Fix and Edit
 * and apply, and the item stays "answered: awaiting corrections" until every one is corrected or changed.
 *
 * Below, the owner's retired descriptions: what no longer describes a subject, and the authority pages that say so.
 *
 * I1.2 (ADR 0097): an agent's report shows its decided side first, with its kind and what decided it (its basis); Fix
 * edits the losing passage; Flip makes the other side the decided one; a question is answered here. A figure on one side
 * that may total the other's raises the sums warning. Fix shows `fixing` until its job finishes (`fixed`) or fails (open
 * again, with the error). Sweep first puts a subject at the front of the agents' queue. The Legacy dates view lists the
 * legacy era dates in current canon (accept one, or several at once; rejections are remembered).
 */
import { useState } from 'react';
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  useAction,
  useConfirm,
  useToast,
} from '../components';
import { ApiError } from '../api';
import { fmtTime } from '../format';
import { useProject, useProjectApi, useProjectReloadOn, useScopedApi } from '../project';
import { ConsistencyPick } from './consistency-pick';
import { draftFrom, EditAndApply, type EditDraft, type EditedBlock } from './edit-apply';
import { ReadableBlocks, type BlockView } from '../readable-blocks';

type State = 'open' | 'answered' | 'fixing' | 'intentional' | 'not_now' | 'dismissed' | 'fixed';

interface PassageView {
  readonly role: 'authority' | 'stale' | 'side';
  readonly passageId?: string;
  readonly page?: { readonly id: string; readonly name: string };
  readonly lifecycle?: string | null;
  readonly section?: string | null;
  readonly field?: string | null;
  readonly excerpt?: string;
  readonly correction?: string;
  /** Where the passage stands (a block of the page's text; none for a sidebar field). */
  readonly documentId?: string | null;
  readonly blockId?: string | null;
  /** A consistency value. */
  readonly value?: string;
  readonly changedAt?: string;
  /** I1.3 (ADR 0102): a question's side label; a losing passage's own correction state, by whom, and its last error. */
  readonly side?: string;
  readonly correctionState?: 'pending' | 'fixing' | 'corrected' | 'changed';
  readonly correctionBy?: string;
  readonly error?: string;
  /** I1.4 (ADR 0103, part 1): a retired description with no drop-in term: nothing for Fix to substitute. */
  readonly noDropIn?: boolean;
  /** I1.4 (ADR 0103, part 12): a question's side passage as its block, readable. */
  readonly blocks?: readonly BlockView[];
}

type ReportKind = 'stale' | 'authority_outdated' | 'internal' | 'unowned' | 'question';

export interface ItemView {
  readonly key: string;
  readonly source: 'rule' | 'agent';
  readonly kind: 'consistency' | 'retired' | 'report';
  readonly subject: string;
  readonly subjectKey: string;
  readonly state: State;
  readonly summary: string;
  readonly code: string | null;
  readonly findingId: number | null;
  readonly reportId: string | null;
  readonly authority: { readonly id: string; readonly name: string } | null;
  readonly passages: readonly PassageView[];
  readonly reasoning: string | null;
  readonly agent: string | null;
  readonly decision: {
    readonly decision: State;
    readonly note: string;
    readonly decidedAt: string;
    readonly jobId: string | null;
  } | null;
  readonly fix: 'fix' | 'pick' | null;
  readonly negated?: boolean;
  readonly createdAt: string | null;
  readonly fixError?: string | null;
  readonly reportKind?: ReportKind;
  readonly basis?: string | null;
  readonly question?: string | null;
  /** I1.4 (ADR 0103, part 12): what the owner needs to know to answer (at most 300 characters). */
  readonly context?: string;
  readonly answer?: {
    readonly kind?: 'side' | 'both' | 'other';
    readonly side: readonly string[];
    readonly note: string;
    readonly at: string;
  } | null;
  readonly flipped?: boolean;
  readonly sums?: string;
  readonly linked?: { readonly key: string; readonly summary: string } | null;
  readonly followUps?: readonly string[];
  /** I1.4 (ADR 0103, part 2): corrected or changed, of every losing passage. */
  readonly progress?: { readonly done: number; readonly total: number };
}

interface ListView {
  readonly items: readonly ItemView[];
  readonly total: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly subjects: readonly { readonly key: string; readonly name: string }[];
  readonly rule: string;
}

interface Declaration {
  readonly id: string;
  readonly subject: string;
  readonly identityPageId: string | null;
  readonly authorityPageIds: readonly string[];
  readonly terms: readonly string[];
  /** I1.4 (ADR 0103): a drop-in (the only text a Fix substitutes) and what replaced the terms (for reading). */
  readonly replacementTerm: string;
  readonly explanation: string;
  readonly aliases: readonly string[];
  readonly note: string;
  readonly active: boolean;
  readonly updatedAt: string;
  readonly origin?: 'owner' | 'agent';
  readonly createdBy?: string;
  readonly basis?: unknown;
}

const KIND: Readonly<Record<ItemView['kind'], string>> = {
  consistency: 'Consistency check',
  retired: 'Retired description',
  report: 'Agent report',
};
const REPORT_KIND: Readonly<Record<ReportKind, string>> = {
  stale: 'Stale passage',
  authority_outdated: 'Authority outdated',
  internal: 'Contradicts itself',
  unowned: 'No authority page',
  question: 'Question for you',
};
const BASIS: Readonly<Record<string, string>> = {
  newer: 'decided: the newer passage',
  valid: 'decided: the valid date',
  canon_date: 'decided: the canon date',
  consensus: 'decided: the consensus',
  owner: 'decided: the authority page (or you)',
};
const STATE_TONE: Readonly<Record<State, 'warn' | 'info' | 'neutral' | 'ok'>> = {
  open: 'warn',
  answered: 'warn',
  fixing: 'info',
  intentional: 'info',
  not_now: 'neutral',
  dismissed: 'info',
  fixed: 'ok',
};
/** I1.3 (ADR 0102): the states as the owner reads them ("Dismiss" is gone: it read as "this is fine"). */
const STATE_LABEL: Readonly<Record<State, string>> = {
  open: 'open',
  answered: 'answered: awaiting corrections',
  fixing: 'fixing',
  intentional: 'not a conflict',
  not_now: 'not now',
  dismissed: 'not a conflict',
  fixed: 'fixed',
};
const DECISION_LABEL: Readonly<Record<string, string>> = {
  fixed: 'Fixed',
  fixing: 'Fixing (the job is running)',
  intentional: 'Not a conflict',
  dismissed: 'Not a conflict',
  not_now: 'Not now',
};
const PAGE_SIZE = 50;

export function InconsistenciesPage() {
  const { selected } = useProject();
  const [subject, setSubject] = useState('');
  const [source, setSource] = useState('');
  const [state, setState] = useState<State | 'all'>('open');
  const [offset, setOffset] = useState(0);
  const [view, setView] = useState<'items' | 'legacy'>('items');
  const q = new URLSearchParams({ state, limit: String(PAGE_SIZE), offset: String(offset) });
  if (subject) q.set('subject', subject);
  if (source) q.set('source', source);
  const list = useScopedApi<ListView>(`/inconsistencies?${q.toString()}`);
  useProjectReloadOn(['audits', 'job'], list.reload, 1000);
  const counts = list.data?.counts ?? {};
  return (
    <div className="stack">
      <PageHeader title="Inconsistencies" project={selected} />
      <p className="muted">
        What the nightly checks and the agents’ sweeps found contradicting a subject’s authority pages. You
        decide: Fix or Edit and apply corrects one losing passage as one job (on the Review page, with
        Revert), and an item closes once every losing passage is corrected. Answer a question with the side
        that is right, or in your own words. Not a conflict is never raised again; Not now closes it until its
        passages change. Agents only report.
      </p>
      <form className="row" aria-label="Filters" onSubmit={(e) => e.preventDefault()}>
        <label htmlFor="inc-view">Show</label>
        <select id="inc-view" value={view} onChange={(e) => setView(e.target.value as 'items' | 'legacy')}>
          <option value="items">Inconsistencies</option>
          <option value="legacy">Legacy dates</option>
        </select>
        {view === 'items' && (
          <>
            <label htmlFor="inc-subject">Subject</label>
            <select
              id="inc-subject"
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">All subjects</option>
              {(list.data?.subjects ?? []).map((s) => (
                <option key={s.key} value={s.key}>
                  {s.name}
                </option>
              ))}
            </select>
            <label htmlFor="inc-source">Source</label>
            <select
              id="inc-source"
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">Rules and agents</option>
              <option value="rule">Rules (nightly checks)</option>
              <option value="agent">Agents (sweeps)</option>
            </select>
            <label htmlFor="inc-state">State</label>
            <select
              id="inc-state"
              value={state}
              onChange={(e) => {
                setState(e.target.value as State | 'all');
                setOffset(0);
              }}
            >
              <option value="open">Open ({(counts.open ?? 0) + (counts.answered ?? 0)})</option>
              <option value="answered">Answered: awaiting corrections ({counts.answered ?? 0})</option>
              <option value="fixing">Fixing ({counts.fixing ?? 0})</option>
              <option value="intentional">Not a conflict ({counts.intentional ?? 0})</option>
              <option value="not_now">Not now ({counts.not_now ?? 0})</option>
              <option value="fixed">Fixed ({counts.fixed ?? 0})</option>
              <option value="all">All</option>
            </select>
          </>
        )}
      </form>
      {view === 'legacy' && <LegacyDates project={selected} />}
      {view === 'items' && list.data && (
        <p className="small-text muted" data-testid="inc-counts">
          {(counts.open ?? 0) + (counts.answered ?? 0)} open: {counts.rule ?? 0} from the rules,{' '}
          {counts.agent ?? 0} from agents
          {counts.answered ? `; ${counts.answered} answered, awaiting corrections` : ''}.
        </p>
      )}
      {view === 'items' && list.error && <ErrorNote error={list.error} onRetry={list.reload} />}
      {view === 'items' && list.loading && !list.data && <Loading />}
      {view === 'items' && list.data && list.data.items.length === 0 && <Empty>Nothing here.</Empty>}
      {view === 'items' &&
        list.data?.items.map((i) => <Item key={i.key} item={i} project={selected} reload={list.reload} />)}
      {view === 'items' && list.data && list.data.total > PAGE_SIZE && (
        <div className="row">
          <Button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
            Previous
          </Button>
          <span className="small-text muted">
            {offset + 1}–{Math.min(offset + PAGE_SIZE, list.data.total)} of {list.data.total}
          </span>
          <Button
            disabled={offset + PAGE_SIZE >= list.data.total}
            onClick={() => setOffset(offset + PAGE_SIZE)}
          >
            Next
          </Button>
        </div>
      )}
      {view === 'items' && <RetiredDescriptions />}
    </div>
  );
}

function Passage({ p }: { p: PassageView }) {
  return (
    <div className="small-text" data-passage={p.passageId ?? ''}>
      {p.page && <strong>{p.page.name}</strong>}{' '}
      {p.lifecycle && <Badge tone={p.lifecycle === 'Authoritative' ? 'ok' : 'info'}>{p.lifecycle}</Badge>}
      {(p.section || p.field) && <div className="muted">{p.field ? `field ${p.field}` : p.section}</div>}
      {p.changedAt && <div className="muted">written {fmtTime(Date.parse(p.changedAt))}</div>}
      {p.value && <div>{p.value}</div>}
      {p.blocks && p.blocks.length > 0 ? (
        <ReadableBlocks blocks={p.blocks} label={p.page ? `${p.page.name}: the passage` : 'The passage'} />
      ) : p.excerpt ? (
        <blockquote>“{p.excerpt}”</blockquote>
      ) : null}
    </div>
  );
}

/** I1.3 (ADR 0102): a question's sides: passages with one `side` label are one side (default: each its own). */
function sidesOf(
  passages: readonly PassageView[],
): { readonly label: string; readonly named: boolean; readonly passages: PassageView[] }[] {
  const out = new Map<string, PassageView[]>();
  for (const p of passages) {
    if (p.role !== 'side' || !p.passageId) continue;
    const label = p.side ?? p.passageId;
    out.set(label, [...(out.get(label) ?? []), p]);
  }
  return [...out].map(([label, ps]) => ({ label, named: ps.some((p) => p.side === label), passages: ps }));
}

const CORRECTION_LABEL: Readonly<Record<NonNullable<PassageView['correctionState']>, string>> = {
  pending: 'awaiting its correction',
  fixing: 'being written',
  corrected: 'corrected',
  changed: 'changed on its page',
};
const CORRECTION_TONE: Readonly<Record<NonNullable<PassageView['correctionState']>, 'warn' | 'info' | 'ok'>> =
  {
    pending: 'warn',
    fixing: 'info',
    corrected: 'ok',
    changed: 'ok',
  };

const NOT_A_CONFLICT_TIP =
  'Both stand as written: the bridge never raises this again for these passages, and agents read your note.';
const NOT_NOW_TIP =
  'Close it for now: it is raised again if any of these passages change. Nothing is decided.';

function Item({ item: i, project, reload }: { item: ItemView; project: string | null; reload: () => void }) {
  const api = useProjectApi();
  const confirm = useConfirm();
  const { run, busy } = useAction();
  const [panel, setPanel] = useState<'fix' | 'pick' | 'not-a-conflict' | 'answer' | null>(null);
  const [answerKind, setAnswerKind] = useState<'side' | 'both' | 'other'>('side');
  const [picked, setPicked] = useState<readonly string[]>([]);
  const stale = i.passages.filter((p) => p.role === 'stale' && p.passageId);
  // I1.3 (ADR 0102, part 3): each losing passage is written on its own; only those awaiting a correction are offered.
  const writable = stale.filter((p) => !p.correctionState || p.correctionState === 'pending');
  const [which, setWhich] = useState(writable[0]?.passageId ?? stale[0]?.passageId ?? '');
  const chosen = stale.find((p) => p.passageId === which) ?? writable[0] ?? stale[0];
  const [text, setText] = useState(chosen?.correction ?? chosen?.excerpt ?? '');
  const [note, setNote] = useState('');
  const [other, setOther] = useState('');
  const authority = i.passages.filter((p) => p.role === 'authority');
  const toast = useToast();
  // C1.1 (ADR 0099): Edit and apply (also Remove's preview, and where a Fix cannot be planned by itself).
  const [draft, setDraft] = useState<{ draft: EditDraft; removing: boolean; passageId?: string } | null>(
    null,
  );
  const [drafting, setDrafting] = useState(false);
  const choose = (p: PassageView) => {
    setWhich(p.passageId ?? '');
    setText(p.correction ?? p.excerpt ?? '');
  };
  const openEditor = async (remove: boolean, p: PassageView | undefined = chosen) => {
    if (!p) return;
    setDrafting(true);
    try {
      const own = p === chosen && text.trim() && text.trim() !== p.excerpt ? text : null;
      const r = await api.post<{ draft: EditDraft }>('/inconsistencies/draft', {
        key: i.key,
        passageId: p.passageId,
        ...(remove ? { remove: true } : own ? { text: own } : {}),
      });
      setPanel(null);
      setDraft({ draft: r.draft, removing: remove, ...(p.passageId ? { passageId: p.passageId } : {}) });
    } catch (e) {
      toast('error', e instanceof Error ? e.message : String(e));
    } finally {
      setDrafting(false);
    }
  };
  const editApply = async (blocks: readonly EditedBlock[], documentId: string) => {
    const passageId = draft?.passageId ?? chosen?.passageId;
    try {
      await api.post('/inconsistencies/edit-apply', {
        key: i.key,
        passageId,
        documentId,
        blocks,
        confirm: true,
      });
      toast('ok', 'Applying your text: follow the job on the Jobs page.');
      setDraft(null);
      reload();
    } catch (e) {
      const d = draftFrom(e);
      if (d) setDraft({ draft: d, removing: false, ...(passageId ? { passageId } : {}) });
      toast('error', e instanceof Error ? e.message : String(e));
    }
  };

  const fix = async () => {
    if (!chosen) return;
    const yes = await confirm({
      title: 'Apply this fix?',
      message: (
        <div>
          <p>
            The bridge edits <strong>{chosen.page?.name}</strong>, changing only the words that differ, as one
            job (checked against the page as it is now, written with If-Match; on the Review page with
            Revert).
          </p>
          <p className="small-text">
            <span className="muted">From:</span> “{chosen.excerpt}”
            <br />
            <span className="muted">To:</span> “{text}”
          </p>
        </div>
      ),
      confirmLabel: 'Fix',
    });
    if (!yes) return;
    const out = await run(async () => {
      try {
        return await api.post<{ jobId?: string }>('/inconsistencies/fix', {
          key: i.key,
          passageId: chosen.passageId,
          text,
          confirm: true,
        });
      } catch (e) {
        // Never a dead end: what the bridge cannot plan by itself opens Edit and apply, the change made as far as it could be.
        const d = draftFrom(e);
        if (d) {
          setPanel(null);
          setDraft({
            draft: d,
            removing: false,
            ...(chosen.passageId ? { passageId: chosen.passageId } : {}),
          });
          return undefined;
        }
        throw e;
      }
    });
    if (out) {
      toast('ok', 'Fixing: follow the job on the Jobs page.');
      setPanel(null);
      reload();
    }
  };
  const decide = async (decision: 'intentional' | 'not_now') => {
    const out = await run(
      () =>
        api.post('/inconsistencies/decide', {
          key: i.key,
          decision,
          ...(decision === 'intentional' && note.trim() ? { note } : {}),
        }),
      decision === 'intentional' ? 'Not a conflict: it will not be raised again.' : 'Closed for now.',
    );
    if (out) {
      setPanel(null);
      reload();
    }
  };
  const reopen = async () => {
    const out = await run(() => api.post('/inconsistencies/reopen', { key: i.key }), 'Reopened.');
    if (out) reload();
  };
  const flip = async () => {
    const out = await run(
      () => api.post('/inconsistencies/flip', { key: i.key }),
      'Flipped: the other side is now the decided one.',
    );
    if (out) reload();
  };
  const answer = async () => {
    const body =
      answerKind === 'side'
        ? { key: i.key, kind: 'side', decided: picked, ...(note.trim() ? { note } : {}) }
        : answerKind === 'both'
          ? { key: i.key, kind: 'both', ...(note.trim() ? { note } : {}) }
          : { key: i.key, kind: 'other', text: other };
    const out = await run(
      () => api.post('/inconsistencies/answer', body),
      answerKind === 'side'
        ? 'Answered: correct each losing passage, or the next sweep files the corrections.'
        : answerKind === 'both'
          ? 'Answered: not a conflict.'
          : 'Answered: the next sweep acts on your words.',
    );
    if (out) {
      setPanel(null);
      reload();
    }
  };
  const startAnswer = (kind: 'side' | 'both' | 'other', side: readonly string[] = []) => {
    setAnswerKind(kind);
    setPicked(side);
    setPanel('answer');
  };
  const sweepFirst = async () => {
    await run(
      () =>
        api.post('/inconsistencies/prioritise', {
          subjects: [i.subjectKey],
          reason: 'the owner, from the pane',
        }),
      'At the front of the agents’ queue.',
    );
  };
  const isReport = i.kind === 'report';
  const isQuestion = i.reportKind === 'question' && !i.answer;
  const sides = isQuestion ? sidesOf(i.passages) : [];
  const actionable = i.state === 'open' || i.state === 'answered';
  const answerWords =
    i.answer?.kind === 'other'
      ? `Something else: “${i.answer.note}”`
      : i.answer?.kind === 'both'
        ? `Both stand: not a conflict${i.answer.note ? ` (${i.answer.note})` : ''}`
        : i.answer
          ? `This side is right${i.answer.note ? `: ${i.answer.note}` : ''}`
          : null;
  const awaiting = stale.filter((p) => p.correctionState === 'pending').length;

  return (
    <article className="card stack" data-item={i.key} aria-label={`${i.subject}: ${i.summary}`}>
      <div className="row">
        <strong>{i.subject || 'No subject'}</strong>
        <Badge tone={i.source === 'agent' ? 'info' : 'neutral'}>
          {i.source === 'agent' ? 'Agent' : 'Rule'}
        </Badge>
        <Badge>{i.reportKind ? REPORT_KIND[i.reportKind] : KIND[i.kind]}</Badge>
        <Badge tone={STATE_TONE[i.state]}>{STATE_LABEL[i.state]}</Badge>
        {i.progress && i.progress.done < i.progress.total && (
          <span data-testid="progress">
            <Badge tone="info">
              {i.progress.done} of {i.progress.total} corrected
            </Badge>
          </span>
        )}
        {i.negated && <Badge tone="info">negated mention</Badge>}
        {i.basis && !isQuestion && <span className="small-text muted">{BASIS[i.basis] ?? i.basis}</span>}
        {i.flipped && <Badge tone="info">flipped by you</Badge>}
        {i.agent && <span className="small-text muted">reported by {i.agent}</span>}
        {i.createdAt && <span className="small-text muted">{fmtTime(Date.parse(i.createdAt))}</span>}
      </div>
      <p>{i.summary}</p>
      {i.question && <p data-testid="question">{i.question}</p>}
      {i.context && (
        <p className="small-text muted" data-testid="context">
          {i.context}
        </p>
      )}
      {i.linked && (
        <p className="small-text muted" data-testid="linked">
          Acting on your answer to: {i.linked.summary}
        </p>
      )}
      {answerWords && (
        <p className="small-text" data-testid="answer">
          <strong>You answered:</strong> {answerWords}
          {i.answer?.at ? ` (${fmtTime(Date.parse(i.answer.at))})` : ''}
          {i.state === 'answered' && i.answer?.kind !== 'other' && stale.length > 0
            ? `. Awaiting corrections: ${awaiting} of ${stale.length}.`
            : ''}
          {i.state === 'answered' && i.answer?.kind === 'other'
            ? `. The next sweep acts on your words${i.followUps?.length ? ` (${i.followUps.length} report${i.followUps.length === 1 ? '' : 's'} filed)` : ''}.`
            : ''}
        </p>
      )}
      {i.sums && (
        <p className="note note-warn small-text" role="note" data-testid="sums">
          {i.sums}
        </p>
      )}
      {i.fixError && (
        <p className="small-text" role="alert" data-testid="fix-error">
          The last fix failed: {i.fixError}
        </p>
      )}
      {isQuestion && sides.length > 0 && (
        <div className="inc-side-by-side" data-testid="sides">
          {sides.map((s, n) => (
            <div key={s.label} data-side={s.label}>
              <h3 className="small-text">
                {s.named
                  ? s.label
                  : sides.length === 2
                    ? n === 0
                      ? 'One side'
                      : 'The other side'
                    : `Side ${n + 1}`}
              </h3>
              {s.passages.map((p) => (
                <div key={p.passageId}>
                  <Passage p={p} />
                </div>
              ))}
              {actionable && (
                <Button
                  disabled={!project}
                  title="These passages are right: every other passage loses and needs its correction."
                  onClick={() =>
                    startAnswer(
                      'side',
                      s.passages.map((p) => p.passageId!),
                    )
                  }
                >
                  This side is right…
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {!isQuestion && i.passages.length > 0 && (
        <div className="inc-side-by-side" data-testid="side-by-side">
          <div>
            <h3 className="small-text">
              {isReport ? 'Decided side' : `Authority${i.authority ? `: ${i.authority.name}` : ''}`}
            </h3>
            {authority.map((p, n) => (
              <Passage key={`a${n}`} p={p} />
            ))}
          </div>
          <div>
            <h3 className="small-text">
              {i.kind === 'consistency'
                ? 'Restated as'
                : isReport
                  ? stale.length > 1
                    ? `Losing side (${stale.length} passages, each corrected on its own)`
                    : 'Losing side (Fix edits it)'
                  : 'Stale passage'}
            </h3>
            {stale.map((p, n) => (
              <div key={`s${n}`} className="stack" data-losing={p.passageId ?? ''}>
                <Passage p={p} />
                {p.correctionState && (
                  <div className="row">
                    <Badge tone={CORRECTION_TONE[p.correctionState]}>
                      {CORRECTION_LABEL[p.correctionState]}
                    </Badge>
                    {p.correctionBy && (
                      <span className="small-text muted">correction by {p.correctionBy}</span>
                    )}
                  </div>
                )}
                {p.correction && p.correction !== p.excerpt && (
                  <div className="small-text">
                    <span className="muted">Suggested:</span> “{p.correction}”
                  </div>
                )}
                {p.error && (
                  <p className="small-text" role="alert">
                    Not written: {p.error}
                  </p>
                )}
                {isReport &&
                  actionable &&
                  i.fix === 'fix' &&
                  !draft &&
                  (!p.correctionState || p.correctionState === 'pending') && (
                    <div className="row">
                      <Button
                        disabled={!project}
                        onClick={() => {
                          choose(p);
                          setPanel(panel === 'fix' && which === p.passageId ? null : 'fix');
                        }}
                      >
                        Fix…
                      </Button>
                      {p.blockId && (
                        <Button
                          busy={drafting}
                          disabled={!project}
                          onClick={() => {
                            choose(p);
                            void openEditor(false, p);
                          }}
                        >
                          Edit and apply…
                        </Button>
                      )}
                    </div>
                  )}
              </div>
            ))}
          </div>
        </div>
      )}
      {i.reasoning && <p className="small-text muted">{i.reasoning}</p>}
      {!isReport && actionable && chosen?.noDropIn && !chosen.correctionBy && (
        <p className="small-text" data-testid="no-drop-in">
          No drop-in term replaces this description, so there is nothing for Fix to substitute: rewrite the
          sentence with Edit and apply, or wait for a sweep to file its correction.
        </p>
      )}
      {i.decision && i.decision.decision !== 'answered' && (
        <p className="small-text" data-testid="decision">
          {DECISION_LABEL[i.decision.decision] ?? i.decision.decision}{' '}
          {fmtTime(Date.parse(i.decision.decidedAt))}
          {i.decision.note ? `: ${i.decision.note}` : ''}
          {i.decision.jobId ? ` (job ${i.decision.jobId})` : ''}
        </p>
      )}
      {draft && actionable && (
        <div className="stack" data-testid={draft.removing ? 'remove-preview' : 'edit-and-apply'}>
          {draft.removing && (
            <p className="small-text">
              Remove takes out the negated clause, or the whole sentence where nothing else would stand. Check
              the block as it would read, change it if you like, then apply.
            </p>
          )}
          <EditAndApply draft={draft.draft} onApply={editApply} onCancel={() => setDraft(null)} />
        </div>
      )}
      {actionable && !draft && (
        <div className="row">
          {i.negated && stale.length > 0 && chosen?.blockId && (
            <Button busy={drafting} disabled={!project} onClick={() => void openEditor(true)}>
              Remove…
            </Button>
          )}
          {!isReport &&
            i.fix === 'fix' &&
            stale.length > 0 &&
            !(chosen?.noDropIn && !chosen.correctionBy) && (
              <Button disabled={!project} onClick={() => setPanel(panel === 'fix' ? null : 'fix')}>
                Fix…
              </Button>
            )}
          {!isReport && i.fix === 'fix' && stale.length > 0 && chosen?.blockId && (
            <Button busy={drafting} disabled={!project} onClick={() => void openEditor(false)}>
              Edit and apply…
            </Button>
          )}
          {i.fix === 'pick' && i.findingId !== null && (
            <Button disabled={!project} onClick={() => setPanel(panel === 'pick' ? null : 'pick')}>
              Pick the right value
            </Button>
          )}
          {isQuestion && (
            <>
              <Button
                title="Both passages are right as written: it is not a conflict, and it is never raised again."
                onClick={() => startAnswer('both')}
              >
                Both stand: not a conflict…
              </Button>
              <Button
                title="Say what is right in your own words: the next sweep acts on them before any other rule."
                onClick={() => startAnswer('other')}
              >
                Something else…
              </Button>
            </>
          )}
          {isReport && !isQuestion && i.state === 'open' && !i.answer && (
            <Button busy={busy} onClick={() => void flip()}>
              Flip
            </Button>
          )}
          {!isQuestion && (
            <Button
              title={NOT_A_CONFLICT_TIP}
              onClick={() => setPanel(panel === 'not-a-conflict' ? null : 'not-a-conflict')}
            >
              Not a conflict…
            </Button>
          )}
          <Button busy={busy} title={NOT_NOW_TIP} onClick={() => void decide('not_now')}>
            Not now
          </Button>
          <Button busy={busy} onClick={() => void sweepFirst()}>
            Sweep first
          </Button>
        </div>
      )}
      {(i.state === 'intentional' || i.state === 'dismissed' || i.state === 'not_now') && (
        <div className="row">
          <Button busy={busy} onClick={() => void reopen()}>
            Reopen
          </Button>
        </div>
      )}
      {panel === 'fix' && chosen && (
        <form
          className="stack"
          aria-label="Fix"
          onSubmit={(e) => {
            e.preventDefault();
            void fix();
          }}
        >
          {!isReport && stale.length > 1 && (
            <label>
              Passage{' '}
              <select
                value={which}
                onChange={(e) => {
                  const p = stale.find((x) => x.passageId === e.target.value);
                  if (p) choose(p);
                }}
              >
                {stale.map((p) => (
                  <option key={p.passageId} value={p.passageId}>
                    {p.page?.name}: {p.excerpt?.slice(0, 60)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {isReport && stale.length > 1 && (
            <p className="small-text muted">
              {chosen.page?.name}: “{chosen.excerpt}”
            </p>
          )}
          <label htmlFor={`fix-${i.key}`}>The passage as it should read</label>
          <textarea
            id={`fix-${i.key}`}
            value={text}
            rows={3}
            maxLength={4000}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row">
            <Button
              type="submit"
              variant="primary"
              busy={busy}
              disabled={!project || text.trim() === '' || text.trim() === chosen.excerpt}
            >
              Apply fix…
            </Button>
          </div>
        </form>
      )}
      {panel === 'not-a-conflict' && (
        <form
          className="row"
          aria-label="Not a conflict"
          onSubmit={(e) => {
            e.preventDefault();
            void decide('intentional');
          }}
        >
          <label htmlFor={`note-${i.key}`}>Note (optional)</label>
          <input
            id={`note-${i.key}`}
            value={note}
            maxLength={2000}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Why both stand"
          />
          <Button type="submit" busy={busy} title={NOT_A_CONFLICT_TIP}>
            Mark not a conflict
          </Button>
        </form>
      )}
      {panel === 'answer' && (
        <form
          className="stack"
          aria-label="Answer"
          onSubmit={(e) => {
            e.preventDefault();
            void answer();
          }}
        >
          {answerKind === 'side' && (
            <>
              <p className="small-text">
                These passages are right. Every other passage loses: each gets its own correction (Fix or Edit
                and apply), or the next sweep files one for you.
              </p>
              {i.passages
                .filter((p) => p.passageId)
                .map((p) => (
                  <label key={p.passageId} className="inline">
                    <input
                      type="checkbox"
                      checked={picked.includes(p.passageId!)}
                      onChange={(e) =>
                        setPicked(
                          e.target.checked
                            ? [...picked, p.passageId!]
                            : picked.filter((x) => x !== p.passageId),
                        )
                      }
                    />{' '}
                    {p.page?.name}: “{p.excerpt?.slice(0, 120)}”
                  </label>
                ))}
            </>
          )}
          {answerKind === 'both' && (
            <p className="small-text">Both stand as written: not a conflict. It is never raised again.</p>
          )}
          {answerKind !== 'other' && (
            <>
              <label htmlFor={`ans-${i.key}`}>Note (optional; agents read it)</label>
              <input
                id={`ans-${i.key}`}
                value={note}
                maxLength={2000}
                onChange={(e) => setNote(e.target.value)}
              />
            </>
          )}
          {answerKind === 'other' && (
            <>
              <label htmlFor={`other-${i.key}`}>What is right (the next sweep acts on your words)</label>
              <textarea
                id={`other-${i.key}`}
                value={other}
                rows={3}
                maxLength={4000}
                onChange={(e) => setOther(e.target.value)}
              />
            </>
          )}
          <div className="row">
            <Button
              type="submit"
              variant="primary"
              busy={busy}
              disabled={
                (answerKind === 'side' && picked.length === 0) ||
                (answerKind === 'other' && other.trim() === '')
              }
            >
              {answerKind === 'side'
                ? 'This side is right'
                : answerKind === 'both'
                  ? 'Both stand: not a conflict'
                  : 'Send my answer'}
            </Button>
            <Button onClick={() => setPanel(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {panel === 'pick' && i.findingId !== null && (
        <table aria-label="Pick the right value">
          <tbody>
            <ConsistencyPick findingId={i.findingId} project={project} colspan={1} reload={reload} />
          </tbody>
        </table>
      )}
    </article>
  );
}

// ------------------------------------------------------------------------------------------------ retired descriptions

const splitList = (s: string) =>
  s
    .split(/[,\n]/u)
    .map((x) => x.trim())
    .filter((x) => x !== '');

interface DeclarationForm {
  subject: string;
  identityPageId: string;
  authorityPageIds: string;
  terms: string;
  replacementTerm: string;
  explanation: string;
  aliases: string;
  note: string;
  active: boolean;
}

/** I1.4 (ADR 0103, part 9): the same limits as the agents' tool (src/inconsistencies/limits.ts). */
const REPLACEMENT_TERM_MAX = 80;
const EXPLANATION_MAX = 1000;
const EMPTY_FORM: DeclarationForm = {
  subject: '',
  identityPageId: '',
  authorityPageIds: '',
  terms: '',
  replacementTerm: '',
  explanation: '',
  aliases: '',
  note: '',
  active: true,
};
const formOf = (d: Declaration): DeclarationForm => ({
  subject: d.subject,
  identityPageId: d.identityPageId ?? '',
  authorityPageIds: d.authorityPageIds.join(', '),
  terms: d.terms.join(', '),
  replacementTerm: d.replacementTerm,
  explanation: d.explanation,
  aliases: d.aliases.join(', '),
  note: d.note,
  active: d.active,
});

function RetiredDescriptions() {
  const api = useProjectApi();
  const confirm = useConfirm();
  const { run, busy } = useAction();
  const list = useScopedApi<{ declarations: readonly Declaration[]; rule: string }>(
    '/inconsistencies/declarations',
  );
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<DeclarationForm>(EMPTY_FORM);
  const set = (k: keyof DeclarationForm) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  const save = async () => {
    const body = {
      subject: form.subject,
      ...(form.identityPageId.trim() ? { identityPageId: form.identityPageId.trim() } : {}),
      authorityPageIds: splitList(form.authorityPageIds),
      terms: splitList(form.terms),
      replacementTerm: form.replacementTerm,
      explanation: form.explanation,
      aliases: splitList(form.aliases),
      note: form.note,
      active: form.active,
    };
    const send = (b: object) =>
      editing && editing !== 'new'
        ? api.post(`/inconsistencies/declarations/${editing}`, b)
        : api.post('/inconsistencies/declarations', b);
    const out = await run(async () => {
      try {
        return await send(body);
      } catch (e) {
        // I1.4 (ADR 0103, part 1): a term that is a current page's name is kept only once the owner says so.
        if (!(e instanceof ApiError) || e.code !== 'TERM_IS_A_NAME') throw e;
        const yes = await confirm({
          title: 'A retired term is a page’s name',
          message: (
            <div>
              <p>{e.message}</p>
              <p className="small-text">Keep it anyway only if every mention of that name is retired.</p>
            </div>
          ),
          confirmLabel: 'Keep it anyway',
          danger: true,
        });
        if (!yes) return undefined;
        return await send({ ...body, allowNameTerms: true });
      }
    }, 'Saved: the next nightly audit reads it.');
    if (out) {
      setEditing(null);
      setForm(EMPTY_FORM);
      list.reload();
    }
  };
  const remove = async (d: Declaration) => {
    const yes = await confirm({
      title: 'Delete this retired description?',
      message: <p>Its findings clear at the next nightly audit. Decisions already made are kept.</p>,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!yes) return;
    const out = await run(() => api.post(`/inconsistencies/declarations/${d.id}/delete`, {}), 'Deleted.');
    if (out) list.reload();
  };
  const toggle = async (d: Declaration) => {
    // I1.4 (ADR 0103, part 9): Disable and Enable never send (or re-check) the record's other fields.
    const out = await run(
      () => api.post(`/inconsistencies/declarations/${d.id}/active`, { active: !d.active }),
      d.active ? 'Disabled.' : 'Enabled.',
    );
    if (out) list.reload();
  };
  return (
    <section className="card stack" aria-labelledby="retired-title">
      <h2 id="retired-title">Retired descriptions</h2>
      {list.data && <p className="small-text muted">{list.data.rule}</p>}
      {list.error && <ErrorNote error={list.error} onRetry={list.reload} />}
      {list.data && list.data.declarations.length === 0 && <Empty>None yet.</Empty>}
      {list.data && list.data.declarations.length > 0 && (
        <table aria-label="Retired descriptions">
          <thead>
            <tr>
              <th>Subject</th>
              <th>Retired terms</th>
              <th>Now</th>
              <th>Authority pages</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data.declarations.map((d) => (
              <tr key={d.id} data-declaration={d.id}>
                <td>
                  {d.subject} {!d.active && <Badge>inactive</Badge>}
                  {d.origin === 'agent' && <Badge tone="info">declared by {d.createdBy ?? 'an agent'}</Badge>}
                  {d.aliases.length > 0 && (
                    <div className="small-text muted">also: {d.aliases.join(', ')}</div>
                  )}
                </td>
                <td>{d.terms.join(', ')}</td>
                <td>
                  {d.replacementTerm ? (
                    <strong>{d.replacementTerm}</strong>
                  ) : (
                    <span className="muted">no drop-in</span>
                  )}
                  {d.explanation && d.explanation !== d.replacementTerm && (
                    <div className="small-text muted">{d.explanation}</div>
                  )}
                </td>
                <td className="small-text mono">{d.authorityPageIds.join(', ')}</td>
                <td>
                  <Button
                    className="small"
                    onClick={() => {
                      setEditing(d.id);
                      setForm(formOf(d));
                    }}
                  >
                    Edit
                  </Button>{' '}
                  <Button className="small" busy={busy} onClick={() => void toggle(d)}>
                    {d.active ? 'Disable' : 'Enable'}
                  </Button>{' '}
                  <Button variant="danger" className="small" busy={busy} onClick={() => void remove(d)}>
                    Delete
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing === null ? (
        <div>
          <Button
            onClick={() => {
              setEditing('new');
              setForm(EMPTY_FORM);
            }}
          >
            Add a retired description
          </Button>
        </div>
      ) : (
        <form
          className="stack"
          aria-label="Retired description"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label htmlFor="rd-subject">Subject (a character’s name, or any subject)</label>
          <input id="rd-subject" value={form.subject} onChange={set('subject')} maxLength={200} required />
          <label htmlFor="rd-authority">
            Authority pages (ids, comma-separated: the pages that say it is retired)
          </label>
          <input
            id="rd-authority"
            value={form.authorityPageIds}
            onChange={set('authorityPageIds')}
            required
          />
          <label htmlFor="rd-terms">Retired terms (comma-separated: blonde, blue-violet)</label>
          <input id="rd-terms" value={form.terms} onChange={set('terms')} required />
          <label htmlFor="rd-replacement-term">
            Replacement term (optional): a drop-in that can stand where the old term stood, such as “Mehrana
            al-Azraq” or “Qishen”. Fix substitutes only this; at most four words, no sentence punctuation.
          </label>
          <input
            id="rd-replacement-term"
            value={form.replacementTerm}
            onChange={set('replacementTerm')}
            maxLength={REPLACEMENT_TERM_MAX}
          />
          <label htmlFor="rd-explanation">
            Explanation (optional): what replaced them, for you and the agents. Never pasted into a page.
          </label>
          <textarea
            id="rd-explanation"
            value={form.explanation}
            onChange={set('explanation')}
            rows={2}
            maxLength={EXPLANATION_MAX}
          />
          <label htmlFor="rd-aliases">
            Names that mean this subject on every page (optional, comma-separated; even a name another
            character shares)
          </label>
          <input id="rd-aliases" value={form.aliases} onChange={set('aliases')} />
          <label htmlFor="rd-identity">
            Identity page id (optional: found from the authority pages otherwise)
          </label>
          <input
            id="rd-identity"
            value={form.identityPageId}
            onChange={set('identityPageId')}
            maxLength={64}
          />
          <label htmlFor="rd-note">Note (optional)</label>
          <input id="rd-note" value={form.note} onChange={set('note')} maxLength={2000} />
          <label className="inline" htmlFor="rd-active">
            <input
              id="rd-active"
              type="checkbox"
              checked={form.active}
              onChange={(e) => setForm({ ...form, active: e.target.checked })}
            />{' '}
            Active
          </label>
          <div className="row">
            <Button type="submit" variant="primary" busy={busy}>
              Save
            </Button>
            <Button type="button" onClick={() => setEditing(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ legacy dates (I1.2)

interface LegacyDateView {
  readonly key: string;
  readonly page: { readonly id: string; readonly name: string };
  readonly section?: string;
  readonly field?: string;
  readonly excerpt: string;
  readonly expression: string;
  readonly kind: 'provenance' | 'claim';
  readonly reclassified?: { readonly kind: string; readonly reason: string; readonly by: string };
  readonly conversion:
    | { readonly converted: string }
    | {
        readonly ambiguous: true;
        readonly candidates: readonly string[];
        readonly overflow: string | null;
        readonly why: string;
      }
    | { readonly error: string };
  readonly canon: {
    readonly result: 'match' | 'mismatch' | 'none' | 'ambiguous';
    readonly canon?: string;
    readonly where?: 'sentence' | 'section' | 'sidebar';
  };
  readonly suggestion: string | null;
  readonly corrected: string | null;
  readonly state: 'open' | 'fixing' | 'accepted' | 'rejected' | 'gone';
  readonly fixError?: string | null;
  readonly note?: string;
  readonly jobId?: string;
}

function LegacyDates({ project }: { project: string | null }) {
  const api = useProjectApi();
  const confirm = useConfirm();
  const { run, busy } = useAction();
  const [state, setState] = useState<'open' | 'fixing' | 'accepted' | 'rejected' | 'all'>('open');
  const [kind, setKind] = useState<'' | 'claim' | 'provenance'>('claim');
  const [selected, setSelected] = useState<readonly string[]>([]);
  const q = new URLSearchParams({ state });
  if (kind) q.set('kind', kind);
  const list = useScopedApi<{ dates: readonly LegacyDateView[]; scannedAt: string | null; rule: string }>(
    `/legacy-dates?${q.toString()}`,
  );
  useProjectReloadOn(['audits', 'job'], list.reload, 1000);
  const acceptable = (d: LegacyDateView) => d.state === 'open' && d.suggestion !== null && d.kind === 'claim';
  const scan = async () => {
    const out = await run(() => api.post('/legacy-dates/scan', {}), 'Scanned.');
    if (out) list.reload();
  };
  const bulk = async () => {
    const yes = await confirm({
      title: `Accept ${selected.length} converted dates?`,
      message: (
        <p>Each is one job (checked against the page as it is now, written with If-Match; with Revert).</p>
      ),
      confirmLabel: 'Accept',
    });
    if (!yes) return;
    const out = await run(
      () => api.post('/legacy-dates/bulk-accept', { keys: selected, confirm: true }),
      'Accepting.',
    );
    if (out) {
      setSelected([]);
      list.reload();
    }
  };
  const toast = useToast();
  // C1.1 (ADR 0099): Edit and apply of a date's block; also where Accept cannot be planned by itself.
  const [draft, setDraft] = useState<{ key: string; draft: EditDraft } | null>(null);
  const one = async (path: string, body: object, done: string) => {
    const key = (body as { key?: string }).key ?? '';
    const out = await run(async () => {
      try {
        return await api.post(path, body);
      } catch (e) {
        const d = draftFrom(e);
        if (d) {
          setDraft({ key, draft: d });
          return undefined;
        }
        throw e;
      }
    });
    if (out) {
      toast('ok', done);
      list.reload();
    }
  };
  const openEditor = async (key: string) => {
    const out = await run(() => api.post<{ draft: EditDraft }>('/legacy-dates/draft', { key }));
    if (out) setDraft({ key, draft: out.draft });
  };
  const editApply = async (key: string, blocks: readonly EditedBlock[], documentId: string) => {
    try {
      await api.post('/legacy-dates/edit-apply', { key, documentId, blocks, confirm: true });
      toast('ok', 'Applying your text: one job.');
      setDraft(null);
      list.reload();
    } catch (e) {
      const d = draftFrom(e);
      if (d) setDraft({ key, draft: d });
      toast('error', e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <section className="stack" aria-label="Legacy dates">
      {list.data && <p className="small-text muted">{list.data.rule}</p>}
      <div className="row">
        <label htmlFor="ld-kind">Kind</label>
        <select id="ld-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          <option value="claim">Claims (suggestions)</option>
          <option value="provenance">Provenance (to the clean-up)</option>
          <option value="">Both</option>
        </select>
        <label htmlFor="ld-state">State</label>
        <select id="ld-state" value={state} onChange={(e) => setState(e.target.value as typeof state)}>
          <option value="open">Open</option>
          <option value="fixing">Fixing</option>
          <option value="accepted">Accepted</option>
          <option value="rejected">Rejected</option>
          <option value="all">All</option>
        </select>
        <Button busy={busy} disabled={!project} onClick={() => void scan()}>
          Scan now
        </Button>
        <Button
          variant="primary"
          busy={busy}
          disabled={!project || selected.length === 0}
          onClick={() => void bulk()}
        >
          Accept selected ({selected.length})
        </Button>
        {list.data?.scannedAt && (
          <span className="small-text muted">scanned {fmtTime(Date.parse(list.data.scannedAt))}</span>
        )}
      </div>
      {list.error && <ErrorNote error={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Loading />}
      {list.data && list.data.dates.length === 0 && <Empty>No legacy dates here.</Empty>}
      {list.data?.dates.map((d) => (
        <article key={d.key} className="card stack" data-legacy={d.key}>
          <div className="row">
            {acceptable(d) && (
              <input
                type="checkbox"
                aria-label={`Select ${d.expression}`}
                checked={selected.includes(d.key)}
                onChange={(e) =>
                  setSelected(e.target.checked ? [...selected, d.key] : selected.filter((x) => x !== d.key))
                }
              />
            )}
            <strong>{d.page.name}</strong>
            <Badge tone={d.kind === 'claim' ? 'warn' : 'neutral'}>{d.kind}</Badge>
            <Badge tone={d.state === 'accepted' ? 'ok' : d.state === 'open' ? 'warn' : 'info'}>
              {d.state}
            </Badge>
            {d.reclassified && (
              <span className="small-text muted">reclassified: {d.reclassified.reason}</span>
            )}
          </div>
          {d.section && <div className="small-text muted">{d.section}</div>}
          <blockquote className="small-text">“{d.excerpt}”</blockquote>
          <p className="small-text">
            <span className="mono">{d.expression}</span> →{' '}
            {'converted' in d.conversion ? (
              <strong>{d.conversion.converted}</strong>
            ) : 'ambiguous' in d.conversion ? (
              <span>
                ambiguous ({d.conversion.why}): {d.conversion.candidates.join(' or ')}
                {d.conversion.overflow ? `; overflow ${d.conversion.overflow}` : ''}
              </span>
            ) : (
              <span className="muted">{d.conversion.error}</span>
            )}
          </p>
          {d.canon.canon && (
            <p className="small-text">
              Canon date in the same {d.canon.where ?? 'page'}: “{d.canon.canon}”{' '}
              {d.canon.result === 'match' ? (
                <Badge tone="ok">matches</Badge>
              ) : (
                <Badge tone="warn">{d.canon.result === 'mismatch' ? 'differs' : d.canon.result}</Badge>
              )}
            </p>
          )}
          {d.fixError && (
            <p className="small-text" role="alert">
              The last accept failed: {d.fixError}
            </p>
          )}
          {d.note && <p className="small-text muted">Rejected: {d.note}</p>}
          {draft?.key === d.key && d.state === 'open' && (
            <EditAndApply
              draft={draft.draft}
              onApply={(blocks, documentId) => editApply(d.key, blocks, documentId)}
              onCancel={() => setDraft(null)}
            />
          )}
          <div className="row">
            {d.state === 'open' && !d.field && draft?.key !== d.key && (
              <Button busy={busy} disabled={!project} onClick={() => void openEditor(d.key)}>
                Edit and apply…
              </Button>
            )}
            {acceptable(d) && (
              <Button
                busy={busy}
                disabled={!project}
                onClick={() =>
                  void one('/legacy-dates/accept', { key: d.key, confirm: true }, 'Accepting: one job.')
                }
              >
                Accept
              </Button>
            )}
            {d.state === 'open' && (
              <Button
                busy={busy}
                onClick={() => void one('/legacy-dates/reject', { key: d.key }, 'Rejected: remembered.')}
              >
                Reject
              </Button>
            )}
            {d.state === 'rejected' && (
              <Button
                busy={busy}
                onClick={() => void one('/legacy-dates/reopen', { key: d.key }, 'Reopened.')}
              >
                Reopen
              </Button>
            )}
          </div>
        </article>
      ))}
    </section>
  );
}
