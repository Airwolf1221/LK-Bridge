/** P-10. The evidence follows the settled pair, independent of which date is showing. */
import { memo, useState } from 'react';
import type { mapComparison, comparisonEvents } from '../../../src/wiki/maps/comparison';
import { ErrorNote, Loading, RefreshError } from '../components';
import { Truth, WLink } from './common';
import { EntityPicker } from './facts';
import { includes, useLiveApi } from './live';

export interface Polity {
  uid: string;
  name: string;
}
export interface Pin {
  polity: Polity;
  start: string;
}

const POLITY = ['polity'];

export function PinDate({
  selected,
  disabled,
  date,
  pin,
}: {
  selected: Polity | null;
  disabled: boolean;
  date: string;
  pin: (p: Pin) => void;
}) {
  const [choice, setChoice] = useState<Polity | null>(selected);
  return (
    <div className="map-pin-date">
      <h2>Compare dates</h2>
      <p>Choose a polity and pin the date shown on the map.</p>
      <EntityPicker label="Polity" types={POLITY} value={choice} onChange={setChoice} />
      <button
        type="button"
        className="small"
        disabled={!choice || disabled}
        onClick={() => choice && pin({ polity: choice, start: date })}
      >
        Pin start date · {date}
      </button>
    </div>
  );
}

const labels = { controlled_by: 'Controller', sovereign: 'Sovereign', claimed_by: 'Claim' };
type Comparison = ReturnType<typeof mapComparison>;
type Change = Comparison['rows'][number]['changes'][number];

function Holders({ values }: { values: Change['before'] }) {
  if (!values.length) return <span className="muted">Not recorded</span>;
  return (
    <>
      {values.map((h, i) => (
        <span key={i}>
          {i > 0 && ', '}
          <WLink href={h.href}>{h.name}</WLink>
          <Truth truth={h.truth} {...(h.reason ? { reason: h.reason } : {})} quiet />
          {h.deduction && ' (deduction)'}
        </span>
      ))}
    </>
  );
}

// Equal evidence can be shown once even when it is uncertain at both dates.
function sameEvidence({ before, after }: Change) {
  return (
    before.length === after.length &&
    before.every((v, i) => {
      const w = after[i]!;
      return v.uid === w.uid && v.truth === w.truth && v.reason === w.reason && v.deduction === w.deduction;
    })
  );
}

function Events({ dates, uid, unlocated = false }: { dates: string; uid: string; unlocated?: boolean }) {
  const r = useLiveApi<ReturnType<typeof comparisonEvents>>(
    '/wiki/read/map-events?' + dates + '&ref=' + encodeURIComponent(uid) + (unlocated ? '&unlocated=1' : ''),
    (s) => !!(s.events || s.facts || s.renamed || s.gone || s.restored || s.points),
  );
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  if (!r.data.length) return <p className="muted">No matching events in this interval.</p>;
  return (
    <>
      <RefreshError of={r} />
      <ol className="plain-list">
        {r.data.map((e) => (
          <li key={e.fact}>
            <strong>{e.date}</strong> <Truth truth={e.truth} /> · <WLink href={e.href}>{e.name}</WLink>
            {e.location && e.location !== 'true' && (
              <div>
                Location <Truth truth={e.location} />
              </div>
            )}
            {e.sides.map((g, i) => (
              <div key={i}>
                {g.side && <strong>{g.side} · </strong>}
                {g.participants.map((p, j) => (
                  <span key={p.fact}>
                    {j > 0 && ', '}
                    <WLink href={p.href}>
                      {p.name}
                      {p.life !== null && ` · life ${p.life}`}
                    </WLink>
                    {p.role && ` (${p.role})`}
                    <Truth truth={p.truth} {...(p.reason ? { reason: p.reason } : {})} quiet />
                  </span>
                ))}
              </div>
            ))}
          </li>
        ))}
      </ol>
    </>
  );
}

interface Selection {
  map: string;
  pin: Pin;
  chosen: string | undefined;
  choose: (uid: string | null) => void;
}

export function PinnedDates({
  end,
  date,
  loading,
  changeDate,
  unpin,
  ...selection
}: Selection & {
  end: string | undefined;
  date: string;
  loading: boolean;
  changeDate: (text: string) => void;
  unpin: () => void;
}) {
  const { start, polity } = selection.pin;
  const other = end !== start ? end : undefined;
  return (
    <div className="map-comparison small-text">
      <header>
        <h2>{polity.name}</h2>
        <button type="button" className="small link-button" onClick={unpin}>
          Unpin
        </button>
      </header>
      <div className="map-pair" role="group" aria-label="Show date">
        <button
          type="button"
          className="small"
          aria-pressed={date === start}
          onClick={() => changeDate(start)}
        >
          {start}
        </button>
        {other && (
          <>
            <span aria-hidden="true">→</span>
            <button
              type="button"
              className="small"
              aria-pressed={date === other}
              onClick={() => changeDate(other)}
            >
              {other}
            </button>
          </>
        )}
      </div>
      {loading && <p role="status">Loading the map…</p>}
      {other ? (
        <ComparisonList key={other} {...selection} end={other} />
      ) : (
        <p>Start date pinned. Move the slider or choose another date to compare.</p>
      )}
    </div>
  );
}

const ComparisonList = memo(function ComparisonList({
  map,
  pin,
  end,
  chosen,
  choose,
}: Selection & { end: string }) {
  const dates = new URLSearchParams({ from: pin.start, asOf: end }).toString();
  const r = useLiveApi<Comparison>(
    '/wiki/read/map-comparison?' +
      dates +
      '&' +
      new URLSearchParams({ ref: map, polity: pin.polity.uid }).toString(),
    (s) =>
      !!(
        includes(s.maps, map) ||
        s.features ||
        s.facts ||
        s.renamed ||
        s.gone ||
        s.restored ||
        s.points ||
        s.retyped
      ),
  );
  const [showUnlocated, setShowUnlocated] = useState(false);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const { rows, missing, total } = r.data;
  return (
    <>
      <RefreshError of={r} />
      <p className="muted">
        Select a place for events. Participation alone does not establish physical presence.
      </p>
      {!rows.length && <p>No linked place names this polity in a political fact at either date.</p>}
      {rows.map((p) => {
        const open = chosen === p.uid;
        return (
          <section key={p.uid} className="map-place">
            <button
              type="button"
              className="link-button"
              aria-expanded={open}
              onClick={() => choose(open ? null : p.uid)}
            >
              {p.name} {open ? '−' : '+'}
            </button>
            <dl>
              {p.changes.map((c) => (
                <div key={c.field}>
                  <dt>
                    {labels[c.field]} <span data-result={c.result}>{c.result}</span>
                  </dt>
                  {open && (
                    <dd>
                      <Holders values={c.before} />
                      {!sameEvidence(c) && (
                        <>
                          {' '}
                          → <Holders values={c.after} />
                        </>
                      )}
                    </dd>
                  )}
                </div>
              ))}
            </dl>
            {open && (
              <>
                <strong>
                  Events at <WLink href={p.href}>{p.name}</WLink>
                </strong>
                <Events dates={dates} uid={p.uid} />
              </>
            )}
          </section>
        );
      })}
      <button
        type="button"
        className="link-button"
        aria-expanded={showUnlocated}
        onClick={() => setShowUnlocated(!showUnlocated)}
      >
        Unlocated events {showUnlocated ? '−' : '+'}
      </button>
      {showUnlocated && (
        <>
          <p>Events naming {pin.polity.name} as a participant with no recorded place.</p>
          <Events dates={dates} uid={pin.polity.uid} unlocated />
        </>
      )}
      {missing > 0 && (
        <p className="muted">
          Missing coverage · {missing} of {total} linked {total === 1 ? 'place' : 'places'}{' '}
          {missing === 1 ? 'has' : 'have'} no political facts at either date.
        </p>
      )}
    </>
  );
});
