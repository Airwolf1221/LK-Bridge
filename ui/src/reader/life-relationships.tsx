import { useState } from 'react';
import { laneParam } from '../../../src/wiki/timeline-lanes';
import { ErrorNote, Loading, RefreshError } from '../components';
import { WLink, Truth, dateWords, type EntityPageData } from './common';
import { entityChanged, touches, useLiveRead } from './live';
import type { WikiScope } from '../../../src/wiki/scope-types';
import './life-relationships.css';

interface RecordLink {
  uid: string;
  name: string;
  href: string;
}
interface Dated {
  fact: string;
  start: string | null;
  end: string | null;
  truth: string;
  reason?: string;
  status?: string;
}
interface Phase extends Dated {
  phase: string;
  importedUndated?: true;
}
interface Participant extends RecordLink, Dated {
  type: string;
  ordinal: number | null;
  role: string | null;
}
type Relationship = RecordLink & {
  participation: string;
  participants: Participant[];
  phases: Phase[];
};
export interface Relationships {
  date: { text: string };
  relationships: Relationship[];
}

type Life = RecordLink & {
  ordinal: number | null;
  born: string | null;
  died: string | null;
  portrait: { uid: string; full: string; src: string; name: string } | null;
  description: string | null;
  personality: { href: string; passage: string } | null;
  relationships: (RecordLink & {
    roles: (Dated & { role: string | null })[];
    phases: (Phase & {
      source: string | null;
      note?: string;
      between: { from: string; to: string } | null;
    })[];
  })[];
};
interface Comparison {
  person: Life;
  lives: Life[];
}

export function relationshipChange(scope: WikiScope, uid: string, data?: Relationships, life?: string) {
  const ids = new Set([uid, ...(life ? [life] : [])]);
  for (const r of data?.relationships ?? []) {
    ids.add(r.uid);
    for (const p of r.participants) ids.add(p.uid);
  }
  return entityChanged(ids, scope);
}

function Standing({ entry }: { entry: Dated }) {
  return (
    <>
      <Truth truth={entry.truth} {...(entry.status ? { status: entry.status } : {})} quiet />
      {entry.reason && <span className="tie-reason"> {entry.reason}</span>}
    </>
  );
}

function Written({ record, person }: { record: Life; person: string }) {
  const excerpt = record.personality;
  return (
    <>
      {record.description && <p>{record.description}</p>}
      {excerpt && (
        <blockquote>
          <WLink href={excerpt.href}>Personality</WLink> · as written
          <p>{excerpt.passage}</p>
        </blockquote>
      )}
      {record.relationships.map((rel) => (
        <div key={rel.uid} className="life-bond">
          <WLink href={rel.href}>{rel.name}</WLink>
          {rel.roles.map((r) => (
            <span key={r.fact} className="small-text muted">
              {' '}
              · {r.role ?? 'Participant'} {dateWords(r.start, r.end)}
              <Standing entry={r} />
            </span>
          ))}
          {rel.phases.map((p) => (
            <div key={p.fact} className="life-phase">
              {p.source ? (
                <WLink href={p.source}>{p.phase}</WLink>
              ) : (
                <details>
                  <summary>{p.phase}</summary>
                  <p className="small-text">
                    Phase on <WLink href={rel.href}>{rel.name}</WLink> · <code>{p.fact}</code>
                  </p>
                  {p.note && <p>{p.note}</p>}
                </details>
              )}
              <span className="small-text">
                {dateWords(p.start, p.end) || 'Undated'}
                <Standing entry={p} />
              </span>
              {p.between && (
                <WLink
                  className="between-link small-text"
                  href="/w/timeline"
                  extra={{ lane: laneParam({ kind: 'entity', entity: person }), ...p.between }}
                >
                  Events between {p.between.from} and {p.between.to}
                </WLink>
              )}
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

export function CompareLives({ uid }: { uid: string }) {
  const r = useLiveRead<Comparison>('compare-lives?ref=' + uid, (s, data) => {
    const ids = new Set([uid]);
    if (data)
      for (const row of [data.person, ...data.lives]) {
        ids.add(row.uid);
        if (row.portrait) ids.add(row.portrait.uid);
        for (const rel of row.relationships) ids.add(rel.uid);
      }
    return entityChanged(ids, s) || touches(ids, s.entities, s.depicted);
  });
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const { person, lives } = r.data;
  return (
    <section className="life-comparison" aria-label="Compare lives">
      <RefreshError of={r} />
      <header>
        <h2>Compare lives</h2>
        <span className="muted small-text">All dates · as written</span>
      </header>
      {(person.description || person.personality || person.relationships.length > 0) && (
        <div className="life-common">
          <strong>Person record · {person.name}</strong>
          <Written record={person} person={uid} />
        </div>
      )}
      {lives.map((l) => (
        <article key={l.uid} className="life-row">
          <header>
            {l.portrait && (
              <a href={l.portrait.full} target="_blank" rel="noreferrer">
                <img src={l.portrait.src} alt={l.portrait.name} loading="lazy" />
              </a>
            )}
            <div>
              <span className="life-number">Life {l.ordinal}</span>
              <h3>
                <WLink href={l.href}>{l.name}</WLink>
              </h3>
              <span className="small-text">
                {l.born && l.died ? l.born + ' – ' + l.died : dateWords(l.born, l.died) || 'Dates unrecorded'}
              </span>
            </div>
          </header>
          <div>
            <Written record={l} person={uid} />
          </div>
        </article>
      ))}
    </section>
  );
}

// Roles are free text. Only a complete recorded family role qualifies. Never classify names or prose.
const familyRole =
  /^(?:family|kin|relative|parent|child|mother|father|son|daughter|brother|sister|sibling|spouse|husband|wife|grandparent|grandmother|grandfather|grandchild|grandson|granddaughter|aunt|uncle|cousin|niece|nephew|twin|half-brother|half-sister|stepmother|stepfather|adoptive mother|adoptive father|adopted child)$/i;
const limit = 4;

function Junction({
  rel,
  roots,
  sentences,
  family,
  expanded,
  onExpand,
}: {
  rel: Relationship;
  roots: string[];
  sentences: boolean;
  family: boolean;
  expanded?: string | undefined;
  onExpand?: (p: Participant) => void;
}) {
  const [all, setAll] = useState(false);
  const anchors = rel.participants.filter((p) => roots.includes(p.uid));
  const others = rel.participants.filter(
    (p) => !roots.includes(p.uid) && (!family || familyRole.test(p.role?.trim() ?? '')),
  );
  if (family && (!others.length || !anchors.some((p) => familyRole.test(p.role?.trim() ?? '')))) return null;
  const visible = all ? others : others.slice(0, limit);
  return (
    <article className="junction" data-possible={anchors.every((p) => p.truth === 'possibly')}>
      <h4>
        <WLink href={rel.href}>{rel.name}</WLink>
      </h4>
      {anchors.map((p) => (
        <div key={p.fact} className="anchor-role" data-possible={p.truth === 'possibly'}>
          {p.name} · {p.ordinal ? 'Life ' + p.ordinal : 'Person record'} · {p.role ?? 'Participant'}
          <Standing entry={p} />
        </div>
      ))}
      {rel.phases.map((p) => (
        <p key={p.fact} className="tie-phase" data-possible={p.truth === 'possibly'}>
          <strong>{p.phase}</strong> {dateWords(p.start, p.end)}
          <Standing entry={p} />
        </p>
      ))}
      <ul className="tie-members">
        {visible.map((p) => (
          <li key={p.fact} data-possible={p.truth === 'possibly'}>
            <div>
              <WLink href={p.href}>{p.name}</WLink>
              {p.ordinal && <span> · Life {p.ordinal}</span>}
              {sentences ? (
                <>
                  {' '}
                  is recorded{' '}
                  {p.role && (
                    <>
                      as <strong>{p.role}</strong>{' '}
                    </>
                  )}
                  in <WLink href={rel.href}>{rel.name}</WLink>.
                </>
              ) : (
                p.role && <> · {p.role}</>
              )}
              <Standing entry={p} />
            </div>
            {onExpand && (p.type === 'character' || p.type === 'incarnation') && (
              <button
                type="button"
                className="small"
                aria-expanded={expanded === p.uid}
                aria-label={(expanded === p.uid ? 'Collapse ' : 'Expand ') + p.name}
                onClick={() => onExpand(p)}
              >
                {expanded === p.uid ? 'Collapse' : 'Expand'}
              </button>
            )}
          </li>
        ))}
      </ul>
      {others.length > limit && (
        <button type="button" className="link-button small" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer participants' : 'Show remaining participants (' + (others.length - limit) + ')'}
        </button>
      )}
    </article>
  );
}

function Further({
  who,
  skip,
  sentences,
  family,
}: {
  who: Participant;
  skip: Set<string>;
  sentences: boolean;
  family: boolean;
}) {
  const r = useLiveRead<Relationships>('relationships?ref=' + who.uid, (s, data) =>
    relationshipChange(s, who.uid, data),
  );
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const groups = r.data.relationships.filter((rel) => !skip.has(rel.uid));
  return (
    <section className="further" aria-label={'Around ' + who.name}>
      <RefreshError of={r} />
      <h3>
        Around <WLink href={who.href}>{who.name}</WLink>
      </h3>
      <div className="junctions">
        {groups.map((rel) => (
          <Junction key={rel.uid} rel={rel} roots={[who.uid]} sentences={sentences} family={family} />
        ))}
      </div>
      <p className="no-ties muted">No further matching relationships at this date.</p>
    </section>
  );
}

export function AroundPerson({ page, data }: { page: EntityPageData; data: Relationships }) {
  const [sentences, setSentences] = useState(false);
  const [family, setFamily] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const life = page.openLife;
  const roots = life ? [page.uid, life.uid] : [page.uid];
  const expanded = data.relationships
    .flatMap((r) => r.participants)
    .find((p) => p.uid === selected && !roots.includes(p.uid));
  return (
    <section className={'around-person' + (sentences ? ' as-sentences' : '')} aria-label="Around this person">
      <div className="tie-controls">
        <button
          type="button"
          aria-pressed={family}
          onClick={() => {
            setFamily(!family);
            setSelected(null);
          }}
        >
          {family ? 'Show all roles' : 'Family only'}
        </button>
        <button type="button" aria-pressed={sentences} onClick={() => setSentences(!sentences)}>
          {sentences ? 'Show diagram' : 'Read as sentences'}
        </button>
      </div>
      <header className="tie-centre">
        <span className="small-text">As of {data.date.text} · as written</span>
        <h3>{life?.name ?? page.name.name}</h3>
        {life && (
          <span className="small-text">
            Life {page.lives.find((l) => l.uid === life.uid)?.ordinal} · {page.name.name}
          </span>
        )}
      </header>
      <div className="junctions">
        {data.relationships.map((rel) => (
          <Junction
            key={rel.uid}
            rel={rel}
            roots={roots}
            family={family}
            sentences={sentences}
            expanded={expanded?.uid}
            onExpand={(p) => setSelected(selected === p.uid ? null : p.uid)}
          />
        ))}
      </div>
      <p className="no-ties muted">No matching roles at this date.</p>
      <div aria-live="polite">
        {expanded && (
          <Further
            key={expanded.uid + data.date.text}
            who={expanded}
            sentences={sentences}
            family={family}
            skip={new Set(data.relationships.map((r) => r.uid))}
          />
        )}
      </div>
    </section>
  );
}
