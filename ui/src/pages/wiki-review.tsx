import { useEffect, useId, createContext, useContext, useState, type ReactNode } from 'react';
import { qs } from '../api';
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  useAction,
  useConfirm,
  RefreshError,
} from '../components';
import { fmtAgo, fmtTime } from '../format';
import { useNow } from '../hooks';
import { useListFilter, useActivity, questionsChanged } from './wiki-live';
import { useLiveApi, includes } from '../reader/live';
import { useProject, useProjectApi } from '../project';
import { Link } from '../router';
import { TextChangesList } from '../text-change';
import type { MarkdownDiff, TextChange } from '../types';
import { MarkdownDiffView } from '../markdown-diff';
import { LooseEndsLine, LooseEndsOf } from './wiki-loose-ends';

/**
 * W4c.5 (ADR 0126): Review, for the wiki, on the LegendKeeper-era Review page's structure (ADR 0055, 0081). Every
 * revision of the wiki is listed newest first, with who made it (connection and profile; the nightly sweep is its own),
 * its tool, its summary and the entities it touched; each opens to its changes (prose as word-level diffs, facts as
 * sentences). Grouped by workstream, then by connection, each group with its own Mark reviewed; housekeeping revisions
 * grouped and collapsed. Filters: Unreviewed, Reviewed or All; by author; by entity. Mark reviewed on one, or Mark all
 * reviewed on the filtered set (confirmed, with the fingerprint of the set). Revert shows a preview first (what goes
 * back, what overlaps a later edit); several can be reverted together. The page reloads on the dashboard's `wiki`
 * event. W4f (ADR 0135): one wiki; the trial and its card are gone.
 *
 * W3b (ADR 0114) stays here: the open findings with Dismiss, and the questions a revert left open with both versions.
 * Nothing here reads LegendKeeper.
 */

/** W3b (ADR 0114): what a live check found (or the import, for identity copies). */
export interface FindingView {
  finding: string;
  designHistory?: true;
  kind:
    | 'map'
    | 'lifespan'
    | 'prose'
    | 'deduction'
    | 'identity_copy'
    | 'sweep'
    | 'unlinked_name'
    | 'mention'
    | 'overlap'
    | 'sequence'
    | 'name'
    | 'same_event'
    | 'loose_end';
  state: 'open' | 'resolved' | 'dismissed';
  text: string;
  entity: string | null;
  entityName: string | null;
  item: { kind: string; uid: string } | null;
  raisedBy: string | null;
  resolvedBy?: string;
  reason?: string;
  /** W5b.2 (ADR 0141): a pair an agent resolved as different events, still remembered. */
  different?: { by: string; at: number };
  /** W5b.3 (ADR 0144): an occasion: a day's events joined by a participant in common, one finding. */
  occasion?: {
    events: { uid: string; name: string; date: string; participants: string[] }[];
    pairs: number;
    similar: [string, string][];
  };
  createdAt: number;
}

/** W5b.3 (ADR 0144): an occasion in one line: its day (or days) and its events. */
export function occasionLine(o: NonNullable<FindingView['occasion']>): string {
  const days = [...new Set(o.events.map((e) => e.date))];
  const names = o.events.map((e) => (days.length > 1 ? `“${e.name}” (${e.date})` : `“${e.name}”`));
  return `An occasion of ${o.events.length} events${days.length === 1 ? ` on ${days[0]}` : ''}: ${names.join('; ')}`;
}

interface FindingsPayload {
  total: number;
  findings: FindingView[];
}

const KIND_WORDS: Record<FindingView['kind'], string> = {
  map: 'map',
  lifespan: 'life span',
  prose: 'prose against facts',
  deduction: 'deduction',
  identity_copy: 'identity copy',
  // W4b.2 (ADR 0121): left by a nightly sweep.
  sweep: 'nightly sweep',
  // W4c.1 (ADR 0122): a name the owner left unlinked.
  unlinked_name: 'unlinked name',
  // W4g (ADR 0136).
  mention: 'mention syntax',
  overlap: 'overlap',
  // W5b.2 (ADR 0141): two events that may be one.
  sequence: 'event order',
  name: 'name and its parts',
  same_event: 'same event?',
  // FB-146 (#272): a place still saying what a correction changed; listed on its revision too.
  loose_end: 'loose end',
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
  /** WRITE-4 (ADR 0169): the version of what `now` shows. */
  nowVersion?: string;
}

export interface ReviewWho {
  key: string;
  connection: string;
  profile: string | null;
  label: string;
}

/** One revision as Review lists it (src/wiki/review.ts). */
export interface WikiReviewItem {
  revision: string;
  summary: string;
  state: string;
  housekeeping: boolean;
  author: string;
  who: ReviewWho;
  tool: string | null;
  workstream: { uid: string; title: string } | null;
  entities: { uid: string; name: string; inferred?: boolean }[];
  moreEntities: number;
  orderUncertain?: boolean;
  reverts: string | null;
  revertsTogether?: string[];
  revertedBy: string[];
  reviewed: { at: number; via: 'marked' | 'own' | 'import' | 'revert' } | null;
  appliedAt: number | null;
  createdAt: number;
  canRevert: boolean;
  openFindings: number;
  /** FB-146 (#272): its open loose ends (not among its open findings). */
  looseEnds?: number;
}

interface ReviewPayload {
  slug: string;
  writable: boolean;
  mode: 'shadow' | 'primary';
  total: number;
  offset: number;
  counts: { unreviewed: number; matching: number; unreviewedMatching: number };
  markAll: { count: number; fingerprint: string };
  facets: { authors: (ReviewWho & { count: number })[] };
  entity: { uid: string; name: string } | null;
  items: WikiReviewItem[];
  openQuestions: number;
  openFindings: number;
}

interface ProseChange {
  passages?: { uid: string; before: string | null; after: string | null }[];
  document: { uid: string; name: string };
  entity: { uid: string; name: string } | null;
  textChanges: TextChange[];
  diff: MarkdownDiff | null;
  /** DASH-6: the words that now link elsewhere, or gained or lost a link. */
  links?: string[];
}

interface FactChange {
  fact: string;
  subject: { uid: string; name: string };
  what: 'new' | 'changed' | 'retracted' | 'restored';
  before: string | null;
  after: string | null;
  /** DASH-6: a rewritten note as a word-level difference. */
  note?: string;
  /** DASH-6: what changed that the sentences don't say. */
  fields?: string[];
  /** DASH-6: the two sentences say the same: one is shown, with the fields that changed. */
  same?: boolean;
}

interface DetailPayload {
  reviewed?: boolean;
  nextOffset?: number;
  revision: string;
  prose: ProseChange[];
  facts: FactChange[];
  other: string[];
  more: number;
  findings: FindingView[];
}

interface RevertPreview {
  revisions: string[];
  ok: boolean;
  refused?: string;
  goesBack: string[];
  more: number;
  overlaps: { what: string; why: string; later: string[] }[];
  dependents: string[];
}

const PAGE = 50;

type Show = 'unreviewed' | 'reviewed' | 'all';

// A local mark refreshes the navigation even when the live stream is paused
// or reconnecting. Other windows hear the committed review event.
export const RefreshReviewCount = createContext<() => void>(() => {});
function useNearestPage(data: FindingsPayload | undefined, offset: number, move: (n: number) => void) {
  useEffect(() => {
    if (data && offset > 0 && offset >= data.total)
      move(Math.max(0, Math.floor((data.total - 1) / PAGE) * PAGE));
  }, [data]);
}
function FindingPager({
  label,
  total,
  offset,
  move,
}: {
  label: string;
  total: number;
  offset: number;
  move: (n: number) => void;
}) {
  return (
    <div className="actions" role="group" aria-label={label + ' pages'}>
      <span className="muted" role="status">
        {label} · {total ? Math.min(offset + 1, total) + '–' + Math.min(total, offset + PAGE) + ' of ' : ''}
        {total}
      </span>
      {total > PAGE && (
        <>
          <Button disabled={!offset} onClick={() => move(offset - PAGE)}>
            Previous
          </Button>
          <Button disabled={offset + PAGE >= total} onClick={() => move(offset + PAGE)}>
            Next
          </Button>
        </>
      )}
    </div>
  );
}
export function WikiReviewPage() {
  const refreshCount = useContext(RefreshReviewCount);
  const { selected } = useProject();
  // W5b.3 (ADR 0144): `?revision=r_…` (the Questions page's link to a revision that carried an answer out) shows it first.
  const linked = new URLSearchParams(window.location.search).get('revision')?.match(/^r_\w+$/)?.[0] ?? null;
  const [show, setShow] = useListFilter<Show>(selected + '.show', 'unreviewed');
  const [author, setAuthor] = useListFilter<string>(selected + '.author', '');
  const [entity, setEntity] = useListFilter<string>(selected + '.entity', '');
  const [entityInput, setEntityInput] = useState(entity);
  const [offset, setOffset] = useListFilter<number>(selected + '.offset', 0);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const filter = { ...(author ? { author } : {}), ...(entity ? { entity } : {}) };
  const list = useLiveApi<ReviewPayload>(
    `/wiki/review${qs({ state: show, ...filter, offset, limit: PAGE })}`,
    (s, d, c) =>
      c.change === 'review' ||
      !!d?.items.some((r) => r.workstream && includes(s.workstreams, r.workstream.uid)) ||
      ((c.change === 'applied' || c.change === 'reverted') &&
        (!entity || includes(s.entities, entity) || !!d?.items.some((r) => includes(s.reviews, r.revision)))),
    () => !!document.querySelector('.review-item [data-drafting=true]'),
  );
  const overlaps = useLiveApi<{ questions: OverlapQuestion[] }>('/wiki/revisions?limit=1', questionsChanged);
  const [kind, setKind] = useListFilter<string>(selected + '.findingKind', '');
  const [findingOffset, setFindingOffset] = useListFilter<number>(selected + '.findingOffset', 0);
  const [differentOffset, setDifferentOffset] = useListFilter<number>(selected + '.differentOffset', 0);
  const open = useLiveApi<FindingsPayload>(
    // FB-146 (#272): loose ends are a filter of their own, never among “All kinds” (they are not what needs the owner).
    `/wiki/findings${qs({ limit: PAGE, offset: findingOffset, kind: kind || undefined, notKind: kind ? undefined : 'loose_end' })}`,
    (s, d, c) =>
      c.change === 'finding' ||
      !!s.findings ||
      !!d?.findings.some((f) => !!f.entity && includes(s.names, f.entity)),
    () => !!document.querySelector('#wf-h ~ .findings [data-drafting=true]'),
  );
  // W5b.2 (ADR 0141): the pairs agents resolved as different events, each with Reopen.
  const different = useLiveApi<FindingsPayload>(
    `/wiki/findings?state=resolved&different=1&limit=${PAGE}&offset=${differentOffset}`,
    (s, _d, c) => c.change === 'finding' || !!s.findings,
  );
  useNearestPage(open.data, findingOffset, setFindingOffset);
  useNearestPage(different.data, differentOffset, setDifferentOffset);
  const distinct = different.data?.findings.filter((f) => f.different) ?? [];
  const api = useProjectApi();
  const confirm = useConfirm();
  const { run, busy } = useAction();
  const now = useNow(30_000);
  // What the page is doing now, then how the last action ended (an announced status line).
  const [status, setStatus] = useState<{ doing?: string; done?: string; failed?: boolean } | null>(null);
  const reloadAll = () => {
    list.reload();
    overlaps.reload();
    open.reload();
    different.reload();
  };
  const act = async <T extends { message: string }>(doing: string, fn: () => Promise<T>) => {
    setStatus({ doing });
    const r = await run(fn);
    setStatus(
      r
        ? { done: r.message }
        : { done: `${doing.replace(/…$/, '')} did not finish: see the message.`, failed: true },
    );
    if (r && 'marked' in r) refreshCount();
    reloadAll();
    return r;
  };

  const filterBy = (f: () => void) => {
    f();
    setOffset(0);
    setPicked(new Set());
  };

  const mark = (revisions: string[], what: string) =>
    act(`Marking ${what} reviewed…`, () => api.post<{ message: string }>(`/wiki/review/mark`, { revisions }));

  const markAll = async () => {
    const d = list.data;

    if (!d) return;
    const n = d.markAll.count;
    const ok = await confirm({
      title: `Mark ${n} revision${n === 1 ? '' : 's'} reviewed?`,
      message: (
        <p>
          Every unreviewed revision
          {author ? ` by ${d.facets.authors.find((a) => a.key === author)?.label ?? author}` : ''}
          {d.entity ? ` touching ${d.entity.name}` : ''} is marked reviewed. Nothing in the wiki changes.
        </p>
      ),
      confirmLabel: 'Mark all reviewed',
    });
    if (!ok) return;
    await act('Marking them reviewed…', () =>
      api.post<{ message: string }>(`/wiki/review/mark-all`, {
        filter,
        count: n,
        fingerprint: d.markAll.fingerprint,
        confirm: true,
      }),
    );
  };

  /** Revert one, or several together: the preview first, then the owner's yes. */
  const revert = async (revisions: string[]) => {
    setStatus({ doing: 'Working out what the revert would do…' });
    const p = await run(() =>
      api.get<RevertPreview>(`/wiki/revert-preview?revisions=${revisions.join(',')}`),
    );
    if (!p) {
      setStatus({ done: 'The preview did not finish: see the message.', failed: true });
      return;
    }
    setStatus(null);
    const several = revisions.length > 1;
    if (!p.ok) {
      setStatus({ done: p.refused ?? 'This cannot be reverted.', failed: true });
      return;
    }
    const yes = await confirm({
      title: several ? `Revert ${revisions.length} revisions together?` : `Revert ${revisions[0]}?`,
      message: <RevertPreviewView p={p} several={several} />,
      confirmLabel: several ? 'Revert them together' : 'Revert',
    });
    if (!yes) return;
    const r = await act(several ? 'Reverting them together…' : `Reverting ${revisions[0]}…`, () =>
      several
        ? api.post<{ message: string }>(`/wiki/revisions/revert-together`, { revisions })
        : api.post<{ message: string }>(`/wiki/revisions/${revisions[0]}/revert`),
    );
    if (r) setPicked(new Set());
  };

  const dismiss = (f: FindingView, reason: string) =>
    f.kind === 'loose_end'
      ? act(`Closing ${f.finding} as fine…`, () =>
          api.post<{ message: string }>(`/wiki/findings/${f.finding}/fine`, reason.trim() ? { reason } : {}),
        )
      : act(`Dismissing ${f.finding}…`, () =>
          api.post<{ message: string }>(`/wiki/findings/${f.finding}/dismiss`, { reason }),
        );

  const reopen = (f: FindingView) =>
    act(`Reopening ${f.finding}…`, () => api.post<{ message: string }>(`/wiki/findings/${f.finding}/reopen`));

  const settle = (q: OverlapQuestion, choice: 'keep' | 'put_back') =>
    act(choice === 'keep' ? 'Keeping what stands now…' : 'Putting the earlier version back…', () =>
      api.post<{ message: string }>(`/wiki/questions/${q.question}/settle`, {
        choice,
        // WRITE-4 (ADR 0169): the passage as this page shows it; one changed since is refused, with its words now.
        ...(choice === 'put_back' && q.nowVersion ? { seen: q.nowVersion } : {}),
      }),
    );

  const d = list.data;
  const { root, notice } = useActivity(
    JSON.stringify([selected, show, author, entity, offset]),
    d && open.data && different.data && overlaps.data
      ? [
          ...d.items.map((i) => i.revision),
          ...open.data.findings.map((f) => f.finding),
          ...distinct.map((f) => f.finding),
          ...overlaps.data.questions.map((q) => q.question),
        ]
      : undefined,
  );
  const writable = d?.writable ?? false;
  const toggle = (rev: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(rev)) next.delete(rev);
      else next.add(rev);
      return next;
    });

  return (
    <div ref={root}>
      {notice}
      <PageHeader title="Review" project={selected}>
        <span className="muted small-text">Every change to the wiki, to look at afterwards</span>
      </PageHeader>
      <div role="status" aria-live="polite" className="wiki-status" data-testid="wiki-status">
        {status?.doing && !status.done && <p>{status.doing}</p>}
        {status?.done && <p className={status.failed ? 'bad' : 'ok'}>{status.done}</p>}
      </div>

      {linked && (
        <section className="card" aria-labelledby="wr-one-h" data-testid="linked-revision">
          <h2 id="wr-one-h">Revision {linked}</h2>
          <ItemDetail
            key={linked}
            revision={linked}
            busy={busy}
            onDismiss={(f, reason) => void dismiss(f, reason)}
          />
          <LooseEndsOf revision={linked} onChange={reloadAll} />
        </section>
      )}

      <section className="card" aria-labelledby="wr-h">
        <h2 id="wr-h" className="visually-hidden">
          Which revisions
        </h2>
        <div className="row">
          <label htmlFor="review-state">Show</label>
          <select
            id="review-state"
            value={show}
            onChange={(e) => filterBy(() => setShow(e.target.value as Show))}
          >
            <option value="unreviewed">Unreviewed</option>
            <option value="reviewed">Reviewed</option>
            <option value="all">All</option>
          </select>
          <label htmlFor="review-author">Author</label>
          <select
            id="review-author"
            value={author}
            onChange={(e) => filterBy(() => setAuthor(e.target.value))}
          >
            <option value="">Everyone</option>
            {d?.facets.authors.map((a) => (
              <option key={a.key} value={a.key}>
                {a.label} ({a.count})
              </option>
            ))}
          </select>
          <form
            className="inline"
            onSubmit={(e) => {
              e.preventDefault();
              filterBy(() => setEntity(entityInput.trim()));
            }}
          >
            <label htmlFor="review-entity">Entity</label>{' '}
            <input
              id="review-entity"
              type="search"
              placeholder="A name or e_…"
              value={entityInput}
              onChange={(e) => setEntityInput(e.target.value)}
            />{' '}
            <Button type="submit" className="small">
              Filter
            </Button>
          </form>
          {entity && (
            <Button
              className="small"
              onClick={() =>
                filterBy(() => {
                  setEntity('');
                  setEntityInput('');
                })
              }
            >
              Every entity
            </Button>
          )}
          {d && d.markAll.count > 0 && show !== 'reviewed' && (
            <Button busy={busy} onClick={() => void markAll()}>
              Mark all reviewed ({d.markAll.count})
            </Button>
          )}
        </div>
        {d && (
          <p className="muted small-text" data-testid="review-counts">
            {d.counts.unreviewed} unreviewed
            {d.entity ? `; showing the revisions touching ${d.entity.name}` : ''}. Your own revisions are
            reviewed when you make them.{' '}
            <Link to="/wiki-questions" data-testid="open-questions">
              {d.openQuestions} open question{d.openQuestions === 1 ? '' : 's'}
            </Link>{' '}
            ·{' '}
            <a href="#wf-h" data-testid="open-findings-count">
              {d.openFindings} open finding{d.openFindings === 1 ? '' : 's'}
            </a>
          </p>
        )}
        {!writable && d && (
          <p className="muted" data-testid="live-note">
            The wiki is a shadow of LegendKeeper: only the import changes it, so its revisions cannot be
            reverted here until the switch-over.
          </p>
        )}
        {picked.size > 0 && (
          <div className="row" data-testid="picked">
            <span>
              {picked.size} revision{picked.size === 1 ? '' : 's'} chosen
            </span>
            <Button
              busy={busy}
              disabled={!writable || picked.size < 2}
              onClick={() => void revert([...picked])}
            >
              Revert them together
            </Button>
            <Button className="small" onClick={() => setPicked(new Set())}>
              Clear
            </Button>
          </div>
        )}
      </section>

      {overlaps.data && overlaps.data.questions.length > 0 && (
        <section className="card" aria-labelledby="wq-h">
          <h2 id="wq-h">Questions a revert left open</h2>
          {overlaps.data.questions.map((q) => (
            <Question key={q.question} q={q} busy={busy} writable={writable} onSettle={settle} />
          ))}
        </section>
      )}

      <RefreshError of={list} />
      {list.error && list.data === undefined ? (
        <ErrorNote error={list.error} onRetry={list.reload} />
      ) : !d ? (
        <Loading />
      ) : d.items.length === 0 ? (
        <Empty>
          {show === 'unreviewed' ? 'Nothing to review: no unreviewed revision here.' : 'No revision here.'}
        </Empty>
      ) : (
        <>
          {groupsOf(d.items).map((g) => (
            <ReviewGroup
              key={g.key}
              group={g}
              now={now}
              busy={busy}
              writable={writable}
              picked={picked}
              onPick={toggle}
              onMark={(revs, what) => void mark(revs, what)}
              onRevert={(rev) => void revert([rev])}
              onEntity={(e) =>
                filterBy(() => {
                  setEntity(e.uid);
                  setEntityInput(e.name);
                })
              }
              onDismiss={(f, reason) => void dismiss(f, reason)}
              onChanged={reloadAll}
            />
          ))}
          <div className="actions">
            {d.offset > 0 && (
              <Button onClick={() => setOffset(Math.max(0, d.offset - PAGE))}>Newer revisions</Button>
            )}
            {d.offset + d.items.length < d.total && (
              <Button onClick={() => setOffset(d.offset + PAGE)}>Older revisions</Button>
            )}
          </div>
        </>
      )}

      <section className="card" aria-labelledby="wf-h">
        <h2 id="wf-h">Open findings</h2>
        <p className="muted">
          What the live checks found and left open: a revision that puts it right resolves it on its own.
          Dismiss one that is as you mean it; it is not raised again.
        </p>
        <label>
          Finding kind{' '}
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setFindingOffset(0);
            }}
          >
            <option value="">All kinds</option>
            {Object.entries(KIND_WORDS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {open.data && (
          <FindingPager
            label="Open findings"
            total={open.data.total}
            offset={findingOffset}
            move={setFindingOffset}
          />
        )}
        {open.error && <ErrorNote error={open.error} onRetry={open.reload} />}
        {!open.data ? (
          !open.error && <Loading />
        ) : open.data.total === 0 ? (
          <Empty>No open findings.</Empty>
        ) : (
          <>
            <ul className="findings" data-testid="open-findings">
              {open.data.findings.map((f) => (
                <Finding
                  key={`${selected}/${f.finding}`}
                  f={f}
                  busy={busy}
                  onDismiss={(reason) => void dismiss(f, reason)}
                  sourceReview={
                    writable &&
                    f.designHistory && <SourceBoundaryReview finding={f.finding} onChange={reloadAll} />
                  }
                />
              ))}
            </ul>
          </>
        )}
        {writable && <SourceBoundaryApprovals key={selected} onChange={reloadAll} />}
        {different.error && <ErrorNote error={different.error} onRetry={different.reload} />}
        {different.data && (
          <FindingPager
            label="Different events"
            total={different.data.total}
            offset={differentOffset}
            move={setDifferentOffset}
          />
        )}
        {distinct.length > 0 && (
          <>
            <h3 id="wd-h">Different events</h3>
            <p className="muted">
              Pairs and occasions of events an agent found to be different, with its reason: they are not
              raised again. Reopen one to have it checked again.
            </p>
            <ul className="findings" data-testid="different-events" aria-labelledby="wd-h">
              {distinct.map((f) => (
                <li
                  key={f.finding}
                  className="finding"
                  data-finding={f.finding}
                  data-live-row={f.finding}
                  data-occasion={f.occasion ? f.occasion.events.length : undefined}
                >
                  {f.occasion ? occasionLine(f.occasion) : f.text}
                  {f.reason && <span> · “{f.reason}”</span>}
                  {f.different && (
                    <span className="muted">
                      {' '}
                      · {f.different.by}, {fmtAgo(f.different.at, now)}
                    </span>
                  )}{' '}
                  <Button
                    busy={busy}
                    className="small"
                    onClick={() => void reopen(f)}
                    aria-label={`Reopen ${f.finding}`}
                  >
                    Reopen
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

/** What a revert would do, as the confirm dialog shows it. */
function RevertPreviewView({ p, several }: { p: RevertPreview; several: boolean }) {
  return (
    <div data-testid="revert-preview">
      <p>
        A new revision by you puts back what {several ? 'they' : 'it'} changed. Later edits to other words are
        kept; where a later edit changed the same thing, nothing is overwritten and a question is left with
        both versions.
      </p>
      {p.goesBack.length > 0 && (
        <>
          <h4>What goes back</h4>
          <ul data-testid="goes-back">
            {p.goesBack.map((g, i) => (
              <li key={i}>
                <WordDiff text={g} />
              </li>
            ))}
            {p.more > 0 && <li className="muted">…and {p.more} more</li>}
          </ul>
        </>
      )}
      {p.overlaps.length > 0 && (
        <>
          <h4>What a later edit changed meanwhile (left as a question)</h4>
          <ul data-testid="overlaps">
            {p.overlaps.map((o, i) => (
              <li key={i}>
                {o.what}: {o.why}
                {o.later.length > 0 && <span className="muted"> (by {o.later.join(', ')})</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {p.dependents.length > 0 && (
        <>
          <h4>Later work that depends on it</h4>
          <ul data-testid="dependents">
            {p.dependents.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** W4c.5 (ADR 0126), as ADR 0081 D2: the revisions by workstream, then by connection, in the list's order. */
export interface ReviewGroupOf {
  readonly key: string;
  readonly workstream: { uid: string; title: string } | null;
  readonly connection: string;
  readonly items: WikiReviewItem[];
}

export function groupsOf(items: readonly WikiReviewItem[]): ReviewGroupOf[] {
  const out = new Map<string, ReviewGroupOf>();
  for (const it of items) {
    const key = `${it.workstream?.uid ?? ''}\u0000${it.who.connection}`;
    const g = out.get(key) ?? { key, workstream: it.workstream, connection: it.who.connection, items: [] };
    g.items.push(it);
    out.set(key, g);
  }
  return [...out.values()];
}

/** Revisions in order, each run of housekeeping revisions grouped and collapsed. */
export function groupHousekeeping<T extends { housekeeping: boolean }>(rs: readonly T[]): (T | T[])[] {
  const out: (T | T[])[] = [];
  for (const r of rs) {
    const last = out.at(-1);
    if (r.housekeeping && Array.isArray(last)) last.push(r);
    else out.push(r.housekeeping ? [r] : r);
  }
  return out;
}

interface RowActions {
  now: number;
  busy: boolean;
  writable: boolean;
  picked: ReadonlySet<string>;
  onPick: (rev: string) => void;
  onMark: (revisions: string[], what: string) => void;
  onRevert: (rev: string) => void;
  onEntity: (e: { uid: string; name: string }) => void;
  onDismiss: (f: FindingView, reason: string) => void;
  onChanged: () => void;
}

function ReviewGroup(props: RowActions & { group: ReviewGroupOf }) {
  const { group } = props;
  const unreviewed = group.items.filter((i) => !i.reviewed).map((i) => i.revision);
  const label = `${group.workstream?.title ?? 'No workstream'} · ${group.connection}`;
  return (
    <section className="review-group" aria-label={label}>
      <div className="row row-between">
        <h2 className="h3">
          {group.workstream ? (
            <Link to={'/workstreams/' + group.workstream.uid}>{group.workstream.title}</Link>
          ) : (
            <span className="muted">No workstream</span>
          )}{' '}
          <Badge>{group.connection}</Badge>{' '}
          <span className="muted small-text">
            {group.items.length} revision{group.items.length === 1 ? '' : 's'}
          </span>
        </h2>
        {unreviewed.length > 0 && (
          <Button
            className="small"
            busy={props.busy}
            onClick={() =>
              props.onMark(unreviewed, `${unreviewed.length} revision${unreviewed.length === 1 ? '' : 's'}`)
            }
            aria-label={`Mark reviewed: ${label}`}
          >
            Mark reviewed ({unreviewed.length})
          </Button>
        )}
      </div>
      <ul className="review-list" role="list">
        {groupHousekeeping(group.items).map((g) =>
          Array.isArray(g) ? (
            <li key={g[0]!.revision} className="housekeeping-run">
              <details className="housekeeping" data-testid="housekeeping-group">
                <summary>
                  {g.length} housekeeping revision{g.length === 1 ? '' : 's'} (formatting, spelling, link
                  targets)
                </summary>
                <ul className="review-list" role="list">
                  {g.map((r) => (
                    <ItemRow key={r.revision} r={r} {...props} />
                  ))}
                </ul>
              </details>
            </li>
          ) : (
            <ItemRow key={g.revision} r={g} {...props} />
          ),
        )}
      </ul>
    </section>
  );
}

const STATE_TONE: Record<string, 'ok' | 'info' | 'neutral' | 'warn'> = {
  applied: 'ok',
  verified: 'ok',
};

const REVIEWED_WORDS: Record<string, string> = {
  marked: 'reviewed',
  own: 'yours',
  import: 'the import',
  revert: 'reverted',
};

function ItemRow(props: RowActions & { r: WikiReviewItem }) {
  const { r } = props;
  const [open, setOpen] = useState(false);
  const when = r.appliedAt ?? r.createdAt;
  const reverted = r.revertedBy.length > 0;
  const title = r.summary || (r.reverts ? `Revert of ${r.reverts}` : r.revision);
  return (
    <li
      className="review-item card"
      data-revision={r.revision}
      data-live-row={r.revision}
      aria-label={`Revision ${r.revision}`}
    >
      <div className="row row-between">
        <div>
          <p>
            {r.canRevert && props.writable && (
              <input
                type="checkbox"
                aria-label={`Choose ${r.revision} to revert together`}
                checked={props.picked.has(r.revision)}
                onChange={() => props.onPick(r.revision)}
              />
            )}{' '}
            <strong>{title}</strong>
          </p>
          <p className="muted small-text">
            <span data-testid="who">{r.who.label}</span>
            {r.tool && <> · {r.tool}</>} · <span title={fmtTime(when)}>{fmtAgo(when, props.now)}</span> ·{' '}
            {r.revision}
            {r.reverts && (
              <>
                {' '}
                · reverts {r.revertsTogether?.length ? `${r.revertsTogether.join(', ')} together` : r.reverts}
              </>
            )}
            {r.orderUncertain && ' · approximate application order'}
            {reverted && <> · reverted by {r.revertedBy.join(', ')}</>}
          </p>
          {r.entities.length > 0 && (
            <p className="small-text" data-testid="entities">
              Touched:{' '}
              {r.entities.map((e, i) => (
                <span key={e.uid}>
                  {i > 0 && ', '}
                  <button
                    type="button"
                    className="link"
                    onClick={() => props.onEntity(e)}
                    title={`Show the revisions touching ${e.name}`}
                  >
                    {e.name}
                  </button>
                  {e.inferred && ' (inferred from current ownership)'}
                </span>
              ))}
              {r.moreEntities > 0 && <span className="muted"> and {r.moreEntities} more</span>}
            </p>
          )}
        </div>
        <div className="row">
          {reverted && <Badge tone="neutral">reverted</Badge>}
          {r.reviewed && !reverted && <Badge tone="ok">{REVIEWED_WORDS[r.reviewed.via] ?? 'reviewed'}</Badge>}
          {r.state !== 'verified' && <Badge tone={STATE_TONE[r.state] ?? 'neutral'}>{r.state}</Badge>}
          {r.openFindings > 0 && (
            <Badge tone="warn">
              {r.openFindings} open finding{r.openFindings === 1 ? '' : 's'}
            </Badge>
          )}
          {r.housekeeping && <Badge tone="neutral">housekeeping</Badge>}
        </div>
      </div>
      <LooseEndsLine revision={r.revision} count={r.looseEnds ?? 0} onChange={props.onChanged} />
      <div className="row">
        <Button className="small" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? 'Hide the changes' : 'Show the changes'}
        </Button>
        {!r.reviewed && (
          <Button
            className="small"
            busy={props.busy}
            onClick={() => props.onMark([r.revision], r.revision)}
            aria-label={`Mark ${r.revision} reviewed`}
          >
            Mark reviewed
          </Button>
        )}
        {r.canRevert && (
          <Button
            className="small"
            busy={props.busy}
            disabled={!props.writable}
            title={
              props.writable
                ? undefined
                : 'The wiki is a shadow of LegendKeeper: it is reverted only once it is primary.'
            }
            onClick={() => props.onRevert(r.revision)}
            aria-label={`Revert ${r.revision}`}
          >
            Revert
          </Button>
        )}
      </div>
      {open && <ItemDetail {...props} revision={r.revision} />}
    </li>
  );
}

const FACT_WORDS: Record<FactChange['what'], string> = {
  new: 'new',
  changed: 'changed',
  retracted: 'retracted',
  restored: 'restored',
};

function ItemDetail(props: {
  revision: string;
  busy: boolean;
  onDismiss: (f: FindingView, reason: string) => void;
}) {
  const api = useProjectApi();
  const factsId = useId();
  const [pages, setPages] = useState<DetailPayload[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const d = useLiveApi<DetailPayload>(
    `/wiki/review/${props.revision}`,
    (s, data, c) =>
      includes(s.reviews, props.revision) ||
      c.change === 'reverted' ||
      !!data?.findings.some((f) => includes(s.findings, f.finding)),
    () => !!document.querySelector('.review-item [data-drafting=true]'),
  );
  if (d.error && d.data === undefined) return <ErrorNote error={d.error} onRetry={d.reload} />;
  if (!d.data) return <Loading />;
  const first = d.data;
  const extra = pages.filter((p) => p.revision === first.revision);
  const last = extra.at(-1) ?? first;
  const parts = [first, ...extra];
  const documents = new Map<string, ProseChange[]>();
  for (const p of parts.flatMap((page) => page.prose)) {
    const group = documents.get(p.document.uid);
    if (group) group.push(p);
    else documents.set(p.document.uid, [p]);
  }
  const x = {
    ...first,
    more: last.more,
    prose: [...documents.values()].map((group) => ({
      ...group[0]!,
      textChanges: group.flatMap((p) => p.textChanges),
      passages: group.flatMap((p) => p.passages ?? []),
      links: group.flatMap((p) => p.links ?? []),
      diffs: group.flatMap((p) => (p.diff ? [p.diff] : [])),
    })),
    facts: parts.flatMap((p) => p.facts),
    other: parts.flatMap((p) => p.other),
  };
  const more = async () => {
    setLoading(true);
    setError('');
    try {
      const page = await api.get<DetailPayload>(
        `/wiki/review/${props.revision}?offset=${last.nextOffset ?? 400}`,
      );
      setPages([...extra, page]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load more changes.');
    } finally {
      setLoading(false);
    }
  };
  const nothing = !x.prose.length && !x.facts.length && !x.other.length;
  return (
    <div className="review-detail" data-testid="review-detail">
      <RefreshError of={d} />
      <div className="review-position">
        <strong>
          {x.revision} · {x.reviewed ? 'Reviewed' : 'Unreviewed'}
        </strong>{' '}
        · Mark reviewed covers the entire revision.{' '}
        {x.facts.length > 0 && <a href={'#' + factsId}>Jump to facts</a>}
      </div>
      {nothing && <p className="muted">No change recorded.</p>}
      {x.prose.map((p) => (
        <div key={p.document.uid} className="change" data-document={p.document.uid}>
          <h4>
            {p.entity ? `${p.entity.name} · ` : ''}
            {p.document.name}
          </h4>
          {p.textChanges.length > 0 ? (
            <TextChangesList
              max={p.textChanges.length}
              changes={p.textChanges}
              label={`Words that changed in ${p.document.name}`}
            />
          ) : p.diffs.length || p.links.length ? null : (
            <p className="muted small-text">No change of words (formatting or order only).</p>
          )}
          {p.links.length > 0 && (
            <ul
              className="changes"
              data-testid="link-changes"
              aria-label={`Links that changed in ${p.document.name}`}
            >
              {p.links.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          )}
          {p.passages.length > 0 && (
            <details>
              <summary>Full passages ({p.passages.length})</summary>
              {p.passages.map((c) => (
                <div key={c.uid}>
                  <strong>{c.uid}</strong>
                  <p>Before · {c.before ?? 'Absent'}</p>
                  <p>After · {c.after ?? 'Absent'}</p>
                </div>
              ))}
            </details>
          )}
          {p.diffs.length > 0 && (
            <details>
              <summary>The whole diff</summary>
              {p.diffs.map((diff, i) => (
                <MarkdownDiffView
                  key={i}
                  diff={diff}
                  title={p.diffs.length > 1 ? `Part ${i + 1}` : p.document.name}
                />
              ))}
            </details>
          )}
        </div>
      ))}
      {x.facts.length > 0 && (
        <ul id={factsId} className="changes" data-testid="fact-changes" aria-label="Facts">
          {x.facts.map((f) => (
            <li key={f.fact}>
              <Badge tone="neutral">{FACT_WORDS[f.what]}</Badge> {f.subject.name}:{' '}
              {f.before && f.after && !f.same ? (
                <>
                  <del>{f.before}</del> <ins>{f.after}</ins>
                </>
              ) : f.after ? (
                f.before ? (
                  // DASH-6: the same sentence is never printed twice; what changed is named below.
                  <span>{f.after}</span>
                ) : (
                  <ins>{f.after}</ins>
                )
              ) : (
                <del>{f.before}</del>
              )}
              {f.note !== undefined && (
                <span className="small-text" data-testid="fact-note">
                  {' '}
                  · Note: <WordDiff text={f.note} />
                </span>
              )}
              {f.fields && f.fields.length > 0 && (
                <span className="muted small-text" data-testid="fact-fields">
                  {' '}
                  · Changed: {f.fields.join('; ')}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {x.other.length > 0 && (
        <ul className="changes" data-testid="other-changes">
          {x.other.map((o, i) => (
            <li key={i}>
              <WordDiff text={o} />
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
      {x.more > 0 && (
        <Button busy={loading} onClick={() => void more()}>
          {x.more > 400 ? 'Show next 400 of ' + x.more : 'Show remaining ' + x.more}
        </Button>
      )}
      {x.findings.length > 0 ? (
        <ul className="findings" data-testid="findings" aria-label={`Findings of ${x.revision}`}>
          {x.findings.map((f) => (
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
          No findings.
        </p>
      )}
    </div>
  );
}

/** A finding: its kind, its words, and, while it is open, Dismiss with a reason. */
function Finding(props: {
  f: FindingView;
  busy: boolean;
  onDismiss: (reason: string) => void;
  sourceReview?: ReactNode;
}) {
  const { f } = props;
  const [reason, setReason] = useState('');
  const id = useId();
  return (
    <li className="finding" data-drafting={!!reason} data-finding={f.finding} data-live-row={f.finding}>
      <Badge tone={f.state === 'open' ? 'warn' : 'neutral'}>
        {f.designHistory ? 'design history' : (KIND_WORDS[f.kind] ?? f.kind)}
      </Badge>{' '}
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
            aria-label={f.kind === 'loose_end' ? `Fine as it is: ${f.finding}` : `Dismiss ${f.finding}`}
          >
            {f.kind === 'loose_end' ? 'Fine as it is' : 'Dismiss'}
          </Button>
        </span>
      )}
      {props.sourceReview}
    </li>
  );
}

interface SourcePassage {
  document: string;
  block: string;
  sentence: string;
  phrase: string;
}

function SourceBoundaryReview({ finding, onChange }: { finding: string; onChange: () => void }) {
  const api = useProjectApi();
  const { run, busy } = useAction();
  const [passages, setPassages] = useState<(SourcePassage & { version: string })[] | null>(null);
  const [reason, setReason] = useState('');
  const path = `/wiki/findings/${finding}/source-boundaries`;
  const inspect = async () => {
    const result = await run(() => api.get<{ passages: NonNullable<typeof passages> }>(path));
    if (result) setPassages(result.passages);
  };
  const approve = async (version: string) => {
    const result = await run(
      () => api.post<{ message: string }>(path, { version, reason }),
      'Source reference approved.',
    );
    if (result) {
      setPassages(null);
      setReason('');
      onChange();
    }
  };
  return (
    <div data-drafting={!!reason}>
      <Button busy={busy} onClick={() => void inspect()}>
        Inspect source references
      </Button>
      {passages?.length === 0 && <p>No exact source-boundary reference is eligible for approval.</p>}
      {!!passages?.length && (
        <>
          <label>
            Approval reason{' '}
            <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </label>
          <ul>
            {passages.map((passage) => (
              <li key={passage.version}>
                <p>{passage.sentence}</p>
                <p>
                  Matched “{passage.phrase}” · {passage.document} / {passage.block}
                </p>
                <Button
                  variant="primary"
                  busy={busy}
                  disabled={!reason.trim()}
                  onClick={() => void approve(passage.version)}
                >
                  Approve this source reference
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

type SourceApproval = SourcePassage & {
  id: number;
  active: boolean;
  approvedBy: string;
  approvedAt: number;
  reason: string;
};

function SourceBoundaryApprovals({ onChange }: { onChange: () => void }) {
  const api = useProjectApi();
  const { run, busy } = useAction();
  const [rows, setRows] = useState<SourceApproval[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const path = '/wiki/source-boundary-approvals';
  const load = async () => {
    const result = await run(() => api.get<{ approvals: SourceApproval[] }>(path));
    if (result) setRows(result.approvals);
  };
  const revoke = async (id: number) => {
    const result = await run(
      () => api.post<{ message: string }>(`${path}/${id}/revoke`, { reason }),
      'Source-boundary approval revoked.',
    );
    if (result) {
      setSelected(null);
      setReason('');
      onChange();
      await load();
    }
  };
  return (
    <div>
      <Button busy={busy} onClick={() => void load()}>
        View source-boundary approvals
      </Button>
      {rows?.length === 0 && <p>No source-boundary approvals.</p>}
      {!!rows?.length && (
        <ul>
          {rows.map((approval) => (
            <li key={approval.id}>
              <p>{approval.sentence}</p>
              <p>
                Matched “{approval.phrase}” · {approval.document} / {approval.block}
              </p>
              <p>
                {approval.active ? 'Active' : 'Expired'} · {approval.approvedBy} ·{' '}
                {fmtTime(approval.approvedAt)} · {approval.reason}
              </p>
              {selected === approval.id ? (
                <>
                  <label>
                    Revocation reason{' '}
                    <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
                  </label>
                  <Button busy={busy} disabled={!reason.trim()} onClick={() => void revoke(approval.id)}>
                    Revoke approval
                  </Button>
                  <Button
                    onClick={() => {
                      setSelected(null);
                      setReason('');
                    }}
                  >
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  onClick={() => {
                    setSelected(approval.id);
                    setReason('');
                  }}
                >
                  Review revocation
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Question(props: {
  q: OverlapQuestion;
  busy: boolean;
  writable: boolean;
  onSettle: (q: OverlapQuestion, choice: 'keep' | 'put_back') => Promise<unknown>;
}) {
  const { q } = props;
  return (
    <article
      className="card overlap"
      data-question={q.question}
      data-live-row={q.question}
      aria-label={`Question ${q.question}`}
    >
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
          <Button busy={props.busy} onClick={() => void props.onSettle(q, 'keep')}>
            Keep what stands now
          </Button>
          {q.canPutBack && (
            <Button busy={props.busy} onClick={() => void props.onSettle(q, 'put_back')}>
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
