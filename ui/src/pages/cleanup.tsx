/**
 * I1.2 (ADR 0097, part 8): the Clean-up page (Quality). Current canon states what is true now; design history (earlier
 * versions, retcons, "originally …") belongs in the Legacy Canon Archive or Design References. The nightly detection
 * scores each Authoritative page by its design-history sections, sentences and clauses (and its legacy-date
 * provenance).
 *
 * - **Pages**: the highest-scoring first, with their findings.
 * - **Proposals**: what agents propose to remove (a section, or anything larger than a small edit). Each shows its
 *   flags (no archive copy, a section, an item moved elsewhere, over the word limit) and how every name, date and
 *   figure it loses is accounted for. Accept (one job, If-Match, journaled under "Current-canon clean-up", with Revert),
 *   edit and accept (keep some of its cuts), or reject (remembered: never proposed again). Bulk accept takes every open
 *   proposal whose heading matches a pattern. C1.1 (ADR 0099): sentences split by bold dates, links or mentions are cut
 *   all the same; where the bridge still cannot make it (an inline icon inside it), Accept opens Edit and apply with the
 *   blocks as Markdown, and Edit and apply is always there for your own text.
 * - **Direct edits**: the small trims agents made themselves (sentences and clauses only), each with Revert.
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
import { draftFrom, EditAndApply, type EditDraft, type EditedBlock } from './edit-apply';
import { fmtTime } from '../format';
import { ReadableBlocks, type BlockView } from '../readable-blocks';
import { useProject, useProjectApi, useProjectReloadOn, useScopedApi } from '../project';
import { RevertButton } from './review';

interface PageRow {
  readonly page: { readonly id: string; readonly name: string };
  readonly score: number;
  readonly findings: number;
  readonly sections: number;
  readonly openProposals?: number;
}

interface Finding {
  readonly key: string;
  readonly kind: string;
  readonly heading: string | null;
  readonly section: string | null;
  readonly text: string;
  readonly phrase: string | null;
  /** C1.1: the words the pattern matched (what "Not design history" excludes). */
  readonly matched?: string | null;
  /** C1.1: design history only outside an in-world context: a proposal, never a small edit. */
  readonly ambiguous?: boolean;
  /** C1.1: the Inconsistencies item this finding also is (a negated retired mention). */
  readonly itemKey?: string | null;
  readonly words: number;
}

interface Exclusion {
  readonly id: string;
  readonly phrase: string;
  readonly pageId: string | null;
  readonly note: string;
  readonly createdAt: string;
}

interface Cut {
  readonly blockId: string;
  readonly text: string;
}

interface AccountedItem {
  readonly kind: string;
  readonly text: string;
  readonly as: string | null;
  readonly verified: boolean;
  readonly why?: string;
}

interface Proposal {
  readonly id: string;
  readonly page: { readonly id: string; readonly name: string };
  readonly flags: readonly string[];
  readonly headings: readonly string[];
  readonly cuts: readonly Cut[];
  readonly removeBlocks: readonly string[];
  readonly removed: string;
  readonly accounting: { readonly items?: readonly AccountedItem[]; readonly archive?: unknown };
  readonly reason: string;
  /** I1.4 (ADR 0103, part 11): the proposal's own account, and what goes as readable blocks. */
  readonly summary?: string;
  readonly question?: string;
  readonly context?: string;
  readonly removedBlocks?: readonly BlockView[];
  readonly state: string;
  readonly error?: string;
  /** I1.3 (ADR 0102, part 5): the blocks LegendKeeper refused on the last write, and why. */
  readonly refused?: readonly { readonly blockId: string | null; readonly why: string }[];
  readonly jobId?: string;
  readonly agent: string;
  readonly createdAt: string;
}

interface Edit {
  readonly id: string;
  readonly page: { readonly id: string; readonly name: string };
  readonly removed: string;
  readonly words: number;
  readonly jobId: string | null;
  readonly state: string;
  readonly error?: string;
  readonly agent: string;
  readonly createdAt: string;
}

const FLAG: Readonly<Record<string, string>> = {
  section: 'removes a section',
  moved: 'moves an item elsewhere',
};

export function CleanupPage() {
  const { selected } = useProject();
  const [tab, setTab] = useState<'proposals' | 'pages' | 'edits'>('proposals');
  return (
    <div className="stack">
      <PageHeader title="Current-canon clean-up" project={selected} />
      <p className="muted">
        Current canon states what is true now; design history belongs in the Legacy Canon Archive or Design
        References. Agents trim sentences and clauses directly (each one job, with Revert) and propose
        anything larger for you to accept or reject here. A rejection is remembered.
      </p>
      <div className="row" role="tablist" aria-label="Clean-up views">
        {(['proposals', 'pages', 'edits'] as const).map((t) => (
          <Button
            key={t}
            role="tab"
            aria-selected={tab === t}
            variant={tab === t ? 'primary' : 'default'}
            onClick={() => setTab(t)}
          >
            {t === 'proposals' ? 'Proposals' : t === 'pages' ? 'Pages' : 'Direct edits'}
          </Button>
        ))}
      </div>
      {tab === 'proposals' && <Proposals project={selected} />}
      {tab === 'pages' && <Pages project={selected} />}
      {tab === 'edits' && <Edits project={selected} />}
    </div>
  );
}

function Proposals({ project }: { project: string | null }) {
  const api = useProjectApi();
  const confirm = useConfirm();
  const { run, busy } = useAction();
  const [state, setState] = useState('open');
  const [pattern, setPattern] = useState('');
  const list = useScopedApi<{ proposals: readonly Proposal[] }>(`/cleanup/proposals?state=${state}`);
  useProjectReloadOn(['job'], list.reload, 1000);
  const bulk = async () => {
    const yes = await confirm({
      title: 'Accept every open proposal whose heading matches?',
      message: (
        <p>
          Pattern <span className="mono">{pattern}</span>: each proposal is one job (If-Match, with Revert).
        </p>
      ),
      confirmLabel: 'Accept them',
    });
    if (!yes) return;
    const out = await run(
      () =>
        api.post<{ accepted: unknown[]; refused: unknown[] }>('/cleanup/bulk-accept', {
          pattern,
          confirm: true,
        }),
      'Accepting.',
    );
    if (out) list.reload();
  };
  return (
    <section className="stack" aria-label="Proposals">
      <form
        className="row"
        aria-label="Proposal filters"
        onSubmit={(e) => {
          e.preventDefault();
          void bulk();
        }}
      >
        <label htmlFor="cu-state">State</label>
        <select id="cu-state" value={state} onChange={(e) => setState(e.target.value)}>
          <option value="open">Open</option>
          <option value="applying">Applying</option>
          <option value="applied">Applied</option>
          <option value="rejected">Rejected</option>
          <option value="all">All</option>
        </select>
        <label htmlFor="cu-pattern">Heading pattern</label>
        <input
          id="cu-pattern"
          value={pattern}
          maxLength={300}
          placeholder="^(Earlier|Former) versions?$"
          onChange={(e) => setPattern(e.target.value)}
        />
        <Button type="submit" busy={busy} disabled={!project || pattern.trim() === ''}>
          Bulk accept…
        </Button>
      </form>
      {list.error && <ErrorNote error={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Loading />}
      {list.data && list.data.proposals.length === 0 && <Empty>No proposals here.</Empty>}
      {list.data?.proposals.map((p) => (
        <ProposalCard key={p.id} p={p} project={project} reload={list.reload} />
      ))}
    </section>
  );
}

function ProposalCard({ p, project, reload }: { p: Proposal; project: string | null; reload: () => void }) {
  const api = useProjectApi();
  const confirm = useConfirm();
  const { run, busy } = useAction();
  const [editing, setEditing] = useState(false);
  const [keep, setKeep] = useState<readonly string[]>([]);
  const [note, setNote] = useState('');
  const toast = useToast();
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [drafting, setDrafting] = useState(false);
  const openEditor = async () => {
    setDrafting(true);
    try {
      const r = await api.post<{ draft: EditDraft }>(`/cleanup/proposals/${p.id}/draft`, {});
      setDraft(r.draft);
    } catch (e) {
      toast('error', e instanceof Error ? e.message : String(e));
    } finally {
      setDrafting(false);
    }
  };
  const editApply = async (blocks: readonly EditedBlock[], documentId: string) => {
    try {
      await api.post(`/cleanup/proposals/${p.id}/edit-apply`, { confirm: true, documentId, blocks });
      toast('ok', 'Applying your text: one job.');
      setDraft(null);
      reload();
    } catch (e) {
      const d = draftFrom(e);
      if (d) setDraft(d);
      toast('error', e instanceof Error ? e.message : String(e));
    }
  };
  const accept = async () => {
    const yes = await confirm({
      title: 'Accept this clean-up?',
      message: (
        <div>
          <p>
            The bridge removes this from <strong>{p.page.name}</strong> as one job (checked against the page
            as it is now, written with If-Match; on the Review page with Revert).
          </p>
          {p.flags.includes('no archive copy') && (
            <p className="note note-warn small-text">The Legacy Canon Archive holds no copy of this text.</p>
          )}
        </div>
      ),
      confirmLabel: 'Accept',
    });
    if (!yes) return;
    const out = await run(async () => {
      try {
        return await api.post(`/cleanup/proposals/${p.id}/accept`, {
          confirm: true,
          ...(keep.length ? { keep } : {}),
        });
      } catch (e) {
        // Never a dead end: what the bridge cannot cut by itself opens Edit and apply.
        const d = draftFrom(e);
        if (d) {
          setDraft(d);
          return undefined;
        }
        throw e;
      }
    });
    if (out) {
      toast('ok', 'Accepting: one job.');
      setEditing(false);
      reload();
    }
  };
  const reject = async () => {
    const out = await run(
      () => api.post(`/cleanup/proposals/${p.id}/reject`, note.trim() ? { note } : {}),
      'Rejected: never proposed again.',
    );
    if (out) reload();
  };
  const toggle = (id: string) => setKeep(keep.includes(id) ? keep.filter((x) => x !== id) : [...keep, id]);
  const open = p.state === 'open' || p.state === 'failed';
  return (
    <article className="card stack" data-proposal={p.id}>
      <div className="row">
        <strong>{p.page.name}</strong>
        <Badge tone={p.state === 'applied' ? 'ok' : p.state === 'open' ? 'warn' : 'info'}>{p.state}</Badge>
        {p.flags.map((f) => (
          <Badge key={f} tone="warn">
            {FLAG[f] ?? f}
          </Badge>
        ))}
        <span className="small-text muted">
          proposed by {p.agent}, {fmtTime(Date.parse(p.createdAt))}
        </span>
      </div>
      {p.summary && <p className="proposal-summary">{p.summary}</p>}
      {p.headings.length > 0 && <p className="small-text">Sections: {p.headings.join(', ')}</p>}
      {p.question && (
        <p className="small-text">
          <strong>Question:</strong> {p.question}
        </p>
      )}
      {(p.context || p.reason) && <p className="small-text muted">{p.context || p.reason}</p>}
      {p.removedBlocks && p.removedBlocks.length > 0 ? (
        <ReadableBlocks blocks={p.removedBlocks} label="What it removes" />
      ) : (
        <blockquote className="small-text">{p.removed}</blockquote>
      )}
      {p.accounting.items && p.accounting.items.length > 0 && (
        <table aria-label="What it loses">
          <thead>
            <tr>
              <th>Item</th>
              <th>Accounted as</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {p.accounting.items.map((x, n) => (
              <tr key={`${x.text}${n}`}>
                <td>{x.text}</td>
                <td>{x.as ?? '—'}</td>
                <td className="small-text">
                  {x.verified ? <Badge tone="ok">checked</Badge> : (x.why ?? '')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {p.error && (
        <p className="small-text" role="alert">
          {p.error}
        </p>
      )}
      {(p.refused ?? []).filter((r) => r.blockId).length > 0 && (
        <p className="small-text" data-testid="refused">
          Refused:{' '}
          {(p.refused ?? [])
            .filter((r) => r.blockId)
            .map((r) => (
              <span key={r.blockId}>
                block <span className="mono">{r.blockId}</span> ({r.why}){' '}
              </span>
            ))}
          — Edit and apply shows it.
        </p>
      )}
      {editing && (
        <fieldset className="stack">
          <legend className="small-text">Keep (tick what should stay)</legend>
          {p.cuts.map((c) => (
            <label key={`${c.blockId}:${c.text}`} className="inline small-text">
              <input type="checkbox" checked={keep.includes(c.text)} onChange={() => toggle(c.text)} /> “
              {c.text}”
            </label>
          ))}
          {p.removeBlocks.map((b) => (
            <label key={b} className="inline small-text">
              <input type="checkbox" checked={keep.includes(b)} onChange={() => toggle(b)} /> block{' '}
              <span className="mono">{b}</span>
            </label>
          ))}
        </fieldset>
      )}
      {draft && open && <EditAndApply draft={draft} onApply={editApply} onCancel={() => setDraft(null)} />}
      {open && !draft && (
        <div className="row">
          <Button variant="primary" busy={busy} disabled={!project} onClick={() => void accept()}>
            {editing && keep.length > 0 ? 'Accept the rest…' : 'Accept…'}
          </Button>
          <Button onClick={() => setEditing(!editing)}>{editing ? 'Done editing' : 'Edit…'}</Button>
          {(p.cuts.length > 0 || (p.refused ?? []).some((r) => r.blockId)) && (
            <Button busy={drafting} disabled={!project} onClick={() => void openEditor()}>
              Edit and apply…
            </Button>
          )}
          <input
            aria-label="Rejection note"
            value={note}
            maxLength={2000}
            placeholder="Why (optional)"
            onChange={(e) => setNote(e.target.value)}
          />
          <Button busy={busy} onClick={() => void reject()}>
            Reject
          </Button>
        </div>
      )}
      {p.state === 'applied' && p.jobId && <RevertButton jobId={p.jobId} project={project} onDone={reload} />}
    </article>
  );
}

function Pages({ project }: { project: string | null }) {
  const api = useProjectApi();
  const { run, busy } = useAction();
  const list = useScopedApi<{ pages: readonly PageRow[]; total: number; scannedAt: string; rule: string }>(
    '/cleanup/pages?limit=100',
  );
  const [open, setOpen] = useState<string | null>(null);
  const scan = async () => {
    const out = await run(() => api.post('/cleanup/scan', {}), 'Scanned.');
    if (out) list.reload();
  };
  return (
    <section className="stack" aria-label="Pages">
      {list.data && <p className="small-text muted">{list.data.rule}</p>}
      <div className="row">
        <Button busy={busy} disabled={!project} onClick={() => void scan()}>
          Scan now
        </Button>
        {list.data && (
          <span className="small-text muted">scanned {fmtTime(Date.parse(list.data.scannedAt))}</span>
        )}
      </div>
      {list.error && <ErrorNote error={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Loading />}
      {list.data && list.data.pages.length === 0 && <Empty>No design history found in current canon.</Empty>}
      {list.data && list.data.pages.length > 0 && (
        <table aria-label="Pages by design-history score">
          <thead>
            <tr>
              <th>Page</th>
              <th>Score (words)</th>
              <th>Findings</th>
              <th>Sections</th>
              <th>Open proposals</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data.pages.map((r) => (
              <PageLine
                key={r.page.id}
                r={r}
                project={project}
                open={open === r.page.id}
                onToggle={() => setOpen(open === r.page.id ? null : r.page.id)}
                onChanged={list.reload}
              />
            ))}
          </tbody>
        </table>
      )}
      <Exclusions project={project} />
    </section>
  );
}

/** C1.1 (ADR 0099): the owner's "Not design history" exclusions, each one taken back with Remove. */
function Exclusions({ project }: { project: string | null }) {
  const api = useProjectApi();
  const { run, busy } = useAction();
  const list = useScopedApi<{ exclusions: readonly Exclusion[] }>('/cleanup/exclusions');
  if (!list.data || list.data.exclusions.length === 0) return null;
  const remove = async (id: string) => {
    const out = await run(
      () => api.post(`/cleanup/exclusions/${id}/remove`, {}),
      'Removed: flagged again from the next scan.',
    );
    if (out) list.reload();
  };
  return (
    <details>
      <summary>Not design history ({list.data.exclusions.length})</summary>
      <ul className="small-text">
        {list.data.exclusions.map((x) => (
          <li key={x.id}>
            “{x.phrase}” {x.pageId ? 'on one page' : 'everywhere'}
            {x.note ? `: ${x.note}` : ''} <span className="muted">{fmtTime(Date.parse(x.createdAt))}</span>{' '}
            <Button className="small" busy={busy} disabled={!project} onClick={() => void remove(x.id)}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function PageLine({
  r,
  project,
  open,
  onToggle,
  onChanged,
}: {
  r: PageRow;
  project: string | null;
  open: boolean;
  onToggle: () => void;
  onChanged: () => void;
}) {
  const api = useProjectApi();
  const { run, busy } = useAction();
  const findings = useScopedApi<{ findings: readonly Finding[] }>(
    open ? `/cleanup/findings?pageId=${encodeURIComponent(r.page.id)}` : null,
  );
  // C1.1 (ADR 0099, addendum 11): "Not design history": the matched words are never flagged again (here, or everywhere).
  const notDesign = async (f: Finding, scope: 'page' | 'everywhere') => {
    const out = await run(
      () => api.post(`/cleanup/findings/${f.key}/not-design-history`, { scope }),
      f.itemKey
        ? 'Not design history: the Inconsistencies item is marked intentional too.'
        : 'Not design history.',
    );
    if (out) {
      findings.reload();
      onChanged();
    }
  };
  return (
    <>
      <tr data-page={r.page.id}>
        <td>{r.page.name}</td>
        <td>{r.score}</td>
        <td>{r.findings}</td>
        <td>{r.sections}</td>
        <td>{r.openProposals ?? '—'}</td>
        <td>
          <Button className="small" onClick={onToggle}>
            {open ? 'Hide' : 'Findings'}
          </Button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6}>
            {findings.loading && !findings.data && <Loading />}
            {findings.data?.findings.map((f) => (
              <div key={f.key} className="small-text" data-finding={f.key}>
                <Badge>{f.kind}</Badge> {f.ambiguous && <Badge tone="warn">ambiguous</Badge>}{' '}
                {f.itemKey && <Badge tone="info">negated mention (also on Inconsistencies)</Badge>}{' '}
                {f.heading ?? f.section ?? ''} <span className="muted">({f.words} words)</span>
                {f.matched && <span className="muted"> matched “{f.matched}”</span>}
                <blockquote>{f.text.length > 400 ? `${f.text.slice(0, 400)}…` : f.text}</blockquote>
                <div className="row">
                  <Button
                    className="small"
                    busy={busy}
                    disabled={!project}
                    onClick={() => void notDesign(f, 'page')}
                  >
                    Not design history (this page)
                  </Button>
                  <Button
                    className="small"
                    busy={busy}
                    disabled={!project}
                    onClick={() => void notDesign(f, 'everywhere')}
                  >
                    Not design history (everywhere)
                  </Button>
                </div>
              </div>
            ))}
          </td>
        </tr>
      )}
    </>
  );
}

function Edits({ project }: { project: string | null }) {
  const list = useScopedApi<{ edits: readonly Edit[] }>('/cleanup/edits');
  useProjectReloadOn(['job'], list.reload, 1000);
  return (
    <section className="stack" aria-label="Direct edits">
      {list.error && <ErrorNote error={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Loading />}
      {list.data && list.data.edits.length === 0 && <Empty>No direct edits yet.</Empty>}
      {list.data && list.data.edits.length > 0 && (
        <table aria-label="Direct edits">
          <thead>
            <tr>
              <th>Page</th>
              <th>Removed</th>
              <th>Words</th>
              <th>By</th>
              <th>State</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data.edits.map((e) => (
              <tr key={e.id} data-edit={e.id}>
                <td>{e.page.name}</td>
                <td className="small-text">“{e.removed}”</td>
                <td>{e.words}</td>
                <td className="small-text">
                  {e.agent}
                  <div className="muted">{fmtTime(Date.parse(e.createdAt))}</div>
                </td>
                <td>
                  {e.state}
                  {e.error && <div className="small-text">{e.error}</div>}
                </td>
                <td>
                  {e.jobId && e.state === 'done' && (
                    <RevertButton jobId={e.jobId} project={project} onDone={list.reload} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
