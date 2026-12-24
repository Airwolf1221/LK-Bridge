import { useState } from 'react';
import { qs } from '../api';
import { Button, ErrorNote, Loading, PageHeader, RefreshError } from '../components';
import { fmtTime } from '../format';
import { useApi } from '../hooks';
import type { AuditEntry } from '../types';

type AuditPage = {
  entries: AuditEntry[];
  nextBeforeId: number | null;
};

export function AuditLogPage() {
  const [filter, setFilter] = useState('');
  const [action, setAction] = useState('');
  const [cursors, setCursors] = useState<number[]>([]);
  const log = useApi<AuditPage>(`/audit${qs({ action, beforeId: cursors.at(-1), limit: 50 })}`);
  const next = log.data?.nextBeforeId ?? null;
  return (
    <>
      <PageHeader title="Audit log" />
      <form
        className="field-row"
        onSubmit={(e) => {
          e.preventDefault();
          setAction(filter.trim());
          setCursors([]);
        }}
      >
        <div>
          <label htmlFor="audit-action">Action</label>
          <input
            id="audit-action"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            maxLength={100}
          />
        </div>
        <Button type="submit">Filter</Button>
      </form>
      <RefreshError of={log} />
      {log.loading ? (
        <Loading />
      ) : log.error && log.data === undefined ? (
        <ErrorNote error={log.error} onRetry={log.reload} />
      ) : log.data?.entries.length ? (
        <div className="table-wrap">
          <table aria-label="Audit entries">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Actor</th>
                <th scope="col">Action</th>
                <th scope="col">Target</th>
              </tr>
            </thead>
            <tbody>
              {log.data.entries.map((entry) => (
                <tr key={entry.id}>
                  <td>
                    <time dateTime={new Date(entry.at).toISOString()}>{fmtTime(entry.at)}</time>
                  </td>
                  <td>{entry.actor}</td>
                  <td className="mono">{entry.action}</td>
                  <td className="mono">{entry.target ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">No audit entries found.</p>
      )}
      {(cursors.length > 0 || next !== null) && (
        <nav className="row mt" aria-label="Audit log pages">
          <Button
            disabled={log.loading || cursors.length === 0}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            Previous page
          </Button>
          <span>Page {cursors.length + 1}</span>
          <Button
            disabled={log.loading || !!log.error || next === null}
            onClick={() => {
              if (next !== null) setCursors([...cursors, next]);
            }}
          >
            Next page
          </Button>
        </nav>
      )}
    </>
  );
}
