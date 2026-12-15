import { useState, type ReactNode } from 'react';
import { qs } from '../api';
import { Badge, Button, Empty, ErrorNote, Loading, PageHeader, useAction, useConfirm } from '../components';
import { fmtAgo, fmtTime } from '../format';
import { useNow, useReloadOn } from '../hooks';
import { useProject, useProjectApi, useScopedApi } from '../project';
import { Link, useRoute } from '../router';
import { TextChangesList } from '../text-change';
import type { MarkdownDiff, TextChange } from '../types';
import { MarkdownDiffView } from './proposals';

/**
 * W4c.5 (ADR 0126): Review, for the wiki, on the LegendKeeper-era Review page's structure (ADR 0055, 0081). Every
 * revision of the wiki is listed newest first, with who made it (connection and profile; the nightly sweep is its own),
 * its tool, its summary and the entities it touched; each opens to its changes (prose as word-level diffs, facts as
 * sentences). Grouped by workstream, then by connection, each group with its own Mark reviewed; housekeeping revisions
 * grouped and collapsed. Filters: Unreviewed, Reviewed or All; by author; by entity. Mark reviewed on one, or Mark all
 * reviewed on the filtered set (confirmed, with the fingerprint of the set). Revert shows a preview first (what goes
 * back, what overlaps a later edit); several can be reverted together. The page reloads on the dashboard's `wiki`
 * event. Which wiki is in the address (`?wiki=trial`): the live wiki by default in primary, the trial in shadow.
 *
 * W3a (ADR 0113) and W3b (ADR 0114) stay here: the trial wiki's card (clone, throw away), the open findings with
 * Dismiss, and the questions a revert left open with both versions. Nothing here reads LegendKeeper.
 */

/** W3b (ADR 0114): what a live check found (or the import, for identity copies). */
export interface FindingView {
  finding: string;
  kind: 'lifespan' | 'prose' | 'deduction' | 'identity_copy' | 'sweep' | 'unlinked_name';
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
  // W4c.1 (ADR 0122): a name the owner left unlinked.
  unlinked_name: 'unlinked name',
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
  entities: { uid: string; name: string }[];
  moreEntities: number;
  reverts: string | null;
  revertsTogether?: string[];
  revertedBy: string[];
  reviewed: { at: number; via: 'marked' | 'own' | 'import' | 'revert' } | null;
  appliedAt: number | null;
  createdAt: number;
  canRevert: boolean;
  openFindings: number;
}

interface ReviewPayload {
  wiki: 'trial' | 'live';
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
  document: { uid: string; name: string };
  entity: { uid: string; name: string } | null;
  textChanges: TextChange[];
  diff: MarkdownDiff | null;
}

interface FactChange {
  fact: string;
  subject: { uid: string; name: string };
  what: 'new' | 'changed' | 'retracted' | 'restored';
  before: string | null;
  after: string | null;
}

interface DetailPayload {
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

type Which = 'trial' | 'live';
type Show = 'unreviewed' | 'reviewed' | 'all';

/** Review's wiki: the one in the address, else the live wiki in primary and the trial in shadow. */
export function reviewWiki(query: URLSearchParams, mode: 'shadow' | 'primary' | undefined): Which {
  const w = query.get('wiki');
  if (w === 'trial' || w === 'live') return w;
  return mode === 'primary' ? 'live' : 'trial';
}

export function WikiReviewPage({ mode }: { mode?: 'shadow' | 'primary' | undefined }) {
  const { selected } = useProject();
  const { query, navigate } = useRoute();
  const which = reviewWiki(query, mode);
  const [show, setShow] = useState<Show>('unreviewed');
  const [author, setAuthor] = useState('');
  const [entity, setEntity] = useState('');
  const [entityInput, setEntityInput] = useState('');
  const [offset, setOffset] = useState(0);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const filter = { ...(author ? { author } : {}), ...(entity ? { entity } : {}) };
  const list = useScopedApi<ReviewPayload>(
    `/wiki/review${qs({ wiki: which, state: show, ...filter, offset, limit: PAGE })}`,
  );
  const trial = useScopedApi<TrialPayload>('/wiki/trial');
  const overlaps = useScopedApi<{ questions: OverlapQuestion[] }>(`/wiki/revisions?wiki=${which}&limit=1`);
  const open = useScopedApi<FindingsPayload>(`/wiki/findings?wiki=${which}&limit=${PAGE}`);
  const api = useProjectApi();
  const confirm = useConfirm();
  const { run, busy } = useAction();
  const now = useNow(30_000);
  // What the page is doing now, then how the last action ended (an announced status line).
  const [status, setStatus] = useState<{ doing?: string; done?: string; failed?: boolean } | null>(null);
  const reloadAll = () => {
    list.reload();
    trial.reload();
    overlaps.reload();
    open.reload();
  };
  // A revision applied or reverted, a question or finding opened or closed, in this wiki (or one the page cannot tell).
  useReloadOn(['wiki'], reloadAll, 500, (data) => {
    const w = (data as { wiki?: string } | null)?.wiki;
    return !w || !list.data || w === list.data.slug;
  });

  const act = async <T extends { message: string }>(doing: string, fn: () => Promise<T>) => {
    setStatus({ doing });
    const r = await run(fn);
    setStatus(
      r
        ? { done: r.message }
        : { done: `${doing.replace(/…$/, '')} did not finish: see the message.`, failed: true },
    );
    reloadAll();
    return r;
  };

  const pickWiki = (w: Which) => {
    setOffset(0);
    setPicked(new Set());
    navigate(`/review${qs({ wiki: w })}`, { replace: true });
  };
  const filterBy = (f: () => void) => {
    f();
    setOffset(0);
    setPicked(new Set());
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

  const mark = (revisions: string[], what: string) =>
    act(`Marking ${what} reviewed…`, () =>
      api.post<{ message: string }>(`/wiki/review/mark?wiki=${which}`, { revisions }),
    );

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
          {d.entity ? ` touching ${d.entity.name}` : ''} in the {which === 'trial' ? 'trial' : 'live'} wiki is
          marked reviewed. Nothing in the wiki changes.
        </p>
      ),
      confirmLabel: 'Mark all reviewed',
    });
    if (!ok) return;
    await act('Marking them reviewed…', () =>
      api.post<{ message: string }>(`/wiki/review/mark-all?wiki=${which}`, {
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
      api.get<RevertPreview>(`/wiki/revert-preview?wiki=${which}&revisions=${revisions.join(',')}`),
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
        ? api.post<{ message: string }>(`/wiki/revisions/revert-together?wiki=${which}`, { revisions })
        : api.post<{ message: string }>(`/wiki/revisions/${revisions[0]}/revert?wiki=${which}`),
    );
    if (r) setPicked(new Set());
  };

  const dismiss = (f: FindingView, reason: string) =>
    act(`Dismissing ${f.finding}…`, () =>
      api.post<{ message: string }>(`/wiki/findings/${f.finding}/dismiss?wiki=${which}`, { reason }),
    );

  const settle = (q: OverlapQuestion, choice: 'keep' | 'put_back') =>
    act(choice === 'keep' ? 'Keeping what stands now…' : 'Putting the earlier version back…', () =>
      api.post<{ message: string }>(`/wiki/questions/${q.question}/settle?wiki=${which}`, { choice }),
    );

  const d = list.data;
  const writable = d?.writable ?? false;
  const toggle = (rev: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(rev)) next.delete(rev);
      else next.add(rev);
      return next;
    });

  return (
    <>
      <PageHeader title="Review" project={selected}>
        <span className="muted small-text">Every change to the wiki, to look at afterwards</span>
      </PageHeader>
      <div role="status" aria-live="polite" className="wiki-status" data-testid="wiki-status">
        {status?.doing && !status.done && <p>{status.doing}</p>}
        {status?.done && <p className={status.failed ? 'bad' : 'ok'}>{status.done}</p>}
      </div>

      <section className="card" aria-labelledby="wr-h">
        <h2 id="wr-h" className="visually-hidden">
          Which revisions
        </h2>
        <div className="row">
          <fieldset className="inline" aria-label="Which wiki">
            {(['live', 'trial'] as const).map((w) => (
              <label key={w} className="inline">
                <input type="radio" name="wiki" checked={which === w} onChange={() => pickWiki(w)} />{' '}
                {w === 'trial' ? 'Trial wiki' : 'Live wiki'}
              </label>
            ))}
          </fieldset>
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
            {d.counts.unreviewed} unreviewed in the {which === 'trial' ? 'trial' : 'live'} wiki
            {d.entity ? `; showing the revisions touching ${d.entity.name}` : ''}. Your own revisions are
            reviewed when you make them.{' '}
            <Link to={`/wiki-questions${qs({ wiki: which })}`} data-testid="open-questions">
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
            The live wiki is a shadow of LegendKeeper: only the import changes it, so its revisions cannot be
            reverted here. Revert in the trial wiki.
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

      {list.error ? (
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
              which={which}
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

      <TrialCard
        trial={trial.data}
        error={trial.error}
        busy={busy}
        onClone={() => void clone()}
        onDiscard={() => void discard()}
      />
    </>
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
  which: Which;
  picked: ReadonlySet<string>;
  onPick: (rev: string) => void;
  onMark: (revisions: string[], what: string) => void;
  onRevert: (rev: string) => void;
  onEntity: (e: { uid: string; name: string }) => void;
  onDismiss: (f: FindingView, reason: string) => void;
}

function ReviewGroup(props: RowActions & { group: ReviewGroupOf }) {
  const { group } = props;
  const unreviewed = group.items.filter((i) => !i.reviewed).map((i) => i.revision);
  const label = `${group.workstream?.title ?? 'No workstream'} · ${group.connection}`;
  return (
    <section className="review-group" aria-label={label}>
      <div className="row row-between">
        <h2 className="h3">
          {group.workstream?.title ?? <span className="muted">No workstream</span>}{' '}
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
    <li className="review-item card" data-revision={r.revision} aria-label={`Revision ${r.revision}`}>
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
                : 'The live wiki is a shadow of LegendKeeper: revert in the trial wiki.'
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
  which: Which;
  busy: boolean;
  onDismiss: (f: FindingView, reason: string) => void;
}) {
  const d = useScopedApi<DetailPayload>(`/wiki/review/${props.revision}?wiki=${props.which}`);
  useReloadOn(['wiki'], d.reload, 800);
  if (d.error) return <ErrorNote error={d.error} onRetry={d.reload} />;
  if (!d.data) return <Loading />;
  const x = d.data;
  const nothing = !x.prose.length && !x.facts.length && !x.other.length;
  return (
    <div className="review-detail" data-testid="review-detail">
      {nothing && <p className="muted">No change recorded.</p>}
      {x.prose.map((p) => (
        <div key={p.document.uid} className="change" data-document={p.document.uid}>
          <h4>
            {p.entity ? `${p.entity.name} · ` : ''}
            {p.document.name}
          </h4>
          {p.textChanges.length > 0 ? (
            <TextChangesList changes={p.textChanges} label={`Words that changed in ${p.document.name}`} />
          ) : (
            <p className="muted small-text">No change of words (formatting, links or order only).</p>
          )}
          {p.diff && (
            <details>
              <summary>The whole diff</summary>
              <MarkdownDiffView diff={p.diff} title={p.document.name} />
            </details>
          )}
        </div>
      ))}
      {x.facts.length > 0 && (
        <ul className="changes" data-testid="fact-changes" aria-label="Facts">
          {x.facts.map((f) => (
            <li key={f.fact}>
              <Badge tone="neutral">{FACT_WORDS[f.what]}</Badge> {f.subject.name}:{' '}
              {f.before && f.after ? (
                <>
                  <del>{f.before}</del> <ins>{f.after}</ins>
                </>
              ) : f.after ? (
                <ins>{f.after}</ins>
              ) : (
                <del>{f.before}</del>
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
      {x.more > 0 && <p className="muted">…and {x.more} more changes.</p>}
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
function Finding(props: { f: FindingView; busy: boolean; onDismiss: (reason: string) => void }) {
  const { f } = props;
  const [reason, setReason] = useState('');
  const id = `dismiss-${f.finding}`;
  return (
    <li className="finding" data-finding={f.finding}>
      <Badge tone={f.state === 'open' ? 'warn' : 'neutral'}>{KIND_WORDS[f.kind] ?? f.kind}</Badge>{' '}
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
  onSettle: (q: OverlapQuestion, choice: 'keep' | 'put_back') => Promise<unknown>;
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
