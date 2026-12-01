import { useState } from 'react';
import { api } from '../api';
import { Button, ErrorNote, Loading, useAction } from '../components';
import { useScopedApi } from '../project';

interface Queue {
  byKind: Record<string, number>;
  byDecision: Record<string, number>;
  total: number;
  nextOffset: number | null;
  items: {
    key: string;
    kind: string;
    pageName: string;
    section: string | null;
    field: string | null;
    sentence: string;
    decision: { label: string } | null;
  }[];
}
const kinds = ['undated_explicit', 'undated_relative', 'undated_agent'];
const decisions = ['undecided', 'dated', 'unresolved', 'not_event', 'duplicate'];
const label = (s: string) =>
  s === 'unresolved' ? 'deliberately unresolved' : s.replace('undated_', '').replace('_', ' ');
export function UndatedCard({ project }: { project: string | null }) {
  const [kind, setKind] = useState('');
  const [decision, setDecision] = useState('');
  const [offset, setOffset] = useState(0);
  const qs = new URLSearchParams({ offset: String(offset) });
  if (kind) qs.set('kind', kind);
  if (decision) qs.set('decision', decision);
  const r = useScopedApi<Queue>('/chronology/undated?' + qs.toString());
  const { run, busy } = useAction();
  if (!project) return null;
  return (
    <section className="card">
      <h2>Undated events</h2>
      <Button
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await api.post('/chronology/undated/run', { project, confirm: true });
            setOffset(0);
            r.reload();
          }, 'Undated-event scan complete.')
        }
      >
        Run the undated-event scan now
      </Button>
      <p>
        <label>
          Kind{' '}
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All kinds</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {label(k)}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Decision{' '}
          <select
            value={decision}
            onChange={(e) => {
              setDecision(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All decisions</option>
            {decisions.map((k) => (
              <option key={k} value={k}>
                {label(k)}
              </option>
            ))}
          </select>
        </label>
      </p>
      {r.error ? (
        <ErrorNote error={r.error} onRetry={r.reload} />
      ) : !r.data ? (
        <Loading />
      ) : (
        <>
          <p>
            {Object.entries(r.data.byKind)
              .map(([k, n]) => label(k) + ' ' + n)
              .join(' · ')}
          </p>
          <p>
            {Object.entries(r.data.byDecision)
              .map(([k, n]) => label(k) + ' ' + n)
              .join(' · ')}
          </p>
          {r.data.items.length ? (
            <table>
              <thead>
                <tr>
                  <th>Page and section</th>
                  <th>Sentence or field</th>
                  <th>Kind</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {r.data.items.map((i) => (
                  <tr key={i.key}>
                    <td>
                      {i.pageName}
                      {i.section && ' / ' + i.section}
                    </td>
                    <td>{i.sentence || i.field + ' is empty.'}</td>
                    <td>{label(i.kind)}</td>
                    <td>{i.decision?.label ?? 'undecided'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>No matching events.</p>
          )}
          {(offset > 0 || r.data.nextOffset !== null) && (
            <p>
              <Button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 25))}>
                Previous
              </Button>{' '}
              <Button disabled={r.data.nextOffset === null} onClick={() => setOffset(r.data!.nextOffset!)}>
                Next
              </Button>
            </p>
          )}
        </>
      )}
    </section>
  );
}
