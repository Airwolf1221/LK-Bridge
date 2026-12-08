/**
 * I1.2 (ADR 0096, part 8): the Clean-up page (Quality). Current canon states what is true now; design history (earlier
 * versions, retcons, "originally …") belongs in the Legacy Canon Archive or Design References. The nightly detection
 * scores each Authoritative page by its design-history sections, sentences and clauses (and its legacy-date
 * provenance).
 *
 * - **Pages**: the highest-scoring first, with their findings.
 * - **Proposals**: what agents propose to remove (a section, or anything larger than a small edit). Each shows its
 *   flags (no archive copy, a section, an item moved elsewhere, over the word limit) and how every name, date and
 *   figure it loses is accounted for. Accept (one job, If-Match, journaled under "Current-canon clean-up", with Revert),
 *   edit and accept (keep some of its cuts), or reject (remembered: never proposed again). Bulk accept takes every open
 *   proposal whose heading matches a pattern.
 * - **Direct edits**: the small trims agents made themselves (sentences and clauses only), each with Revert.
 */
import { useState } from 'react';
import { Badge, Button, Empty, ErrorNote, Loading, PageHeader, useAction, useConfirm } from '../components';
import { fmtTime } from '../format';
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
  readonly words: number;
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
  readonly state: string;
  readonly error?: string;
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
    const out = await run(
      () =>
        api.post(`/cleanup/proposals/${p.id}/accept`, { confirm: true, ...(keep.length ? { keep } : {}) }),
      'Accepting: one job.',
    );
    if (out) {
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
      {p.headings.length > 0 && <p className="small-text">Sections: {p.headings.join(', ')}</p>}
      {p.reason && <p className="small-text muted">{p.reason}</p>}
      <blockquote className="small-text">{p.removed}</blockquote>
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
      {open && (
        <div className="row">
          <Button variant="primary" busy={busy} disabled={!project} onClick={() => void accept()}>
            {editing && keep.length > 0 ? 'Accept the rest…' : 'Accept…'}
          </Button>
          <Button onClick={() => setEditing(!editing)}>{editing ? 'Done editing' : 'Edit…'}</Button>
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
                open={open === r.page.id}
                onToggle={() => setOpen(open === r.page.id ? null : r.page.id)}
              />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function PageLine({ r, open, onToggle }: { r: PageRow; open: boolean; onToggle: () => void }) {
  const findings = useScopedApi<{ findings: readonly Finding[] }>(
    open ? `/cleanup/findings?pageId=${encodeURIComponent(r.page.id)}` : null,
  );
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
              <div key={f.key} className="small-text">
                <Badge>{f.kind}</Badge> {f.heading ?? f.section ?? ''}{' '}
                <span className="muted">({f.words} words)</span>
                <blockquote>{f.text.length > 400 ? `${f.text.slice(0, 400)}…` : f.text}</blockquote>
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
