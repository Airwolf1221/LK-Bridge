/**
 * W4c.3 (ADR 0124): collections in the reader (design topic 4 C). A collection is the owner's: a title, a description,
 * and either a list (entities in the owner's order, each with an optional note) or a saved query over Browse's filters,
 * read as of the reader's date. Its page shows each entity with the facts its header shows.
 *
 * Where the wiki is writable (once it is primary) the owner makes and changes them:
 * "Save as collection" on Browse and Search, "Add to collection" on an entity's page, and on the collection's own page
 * reordering, notes, the query's filters, its title and description, and Delete. Each change is one revision by the
 * owner, on Wiki review with Revert; a change made on a collection someone else changed meanwhile is refused in words.
 */
import { useRef, useMemo, useState, type FormEvent } from 'react';
import { ApiError } from '../api';
import { Empty, ErrorNote, Loading, RefreshError } from '../components';
import { useProjectApi } from '../project';
import { useUnsaved } from '../unsaved';
import { useLiveRead, includes, entityChanged } from './live';
import { useListPlace } from './list-place';
import { DescriptionLine, TYPE_NAMES, useGo, useReadApi, useReaderInfo, useTabTitle, WLink } from './common';

// ------------------------------------------------------------------------------------------------- shapes

export interface CollectionQuery {
  type?: string;
  species?: string;
  culture?: string;
  lifeState?: string;
  memberOf?: string;
  hideStubs?: boolean;
  text?: string;
}

interface Summary {
  uid: string;
  title: string;
  description: string;
  kind: 'list' | 'query';
  count: number | null;
  words: string | null;
  version: number;
}

interface Member {
  uid: string;
  name: string;
  type: string;
  typeLabel: string;
  href: string;
  stub: boolean;
  identity: { fact: string; label: string; value: string }[];
  /** R2.2 (ADR 0152): its description, short. */
  description?: string | null;
  note?: string;
  listed?: string;
}

interface CollectionData extends Summary {
  query: CollectionQuery | null;
  items: { entity: string; note?: string }[];
  total: number;
  offset: number;
  members: Member[];
  gone: { entity: string; note?: string }[];
}

interface Changed {
  revision: string;
  collection: Summary | null;
  message: string;
}

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The owner's collection changes on the wiki. */
function useCollectionApi() {
  const api = useProjectApi();
  return useMemo(
    () => ({ post: <T,>(p: string, body: unknown) => api.post<T>(`/wiki/edit/${p}`, body) }),
    [api],
  );
}

/** A change refused because the collection moved on meanwhile: said, with a way to read it as it is now. */
function Refusal({ error, onReload }: { error: string; onReload: () => void }) {
  return (
    <p className="note note-warn" role="alert">
      {error}{' '}
      <button type="button" className="link-button" onClick={onReload}>
        Read it again
      </button>
    </p>
  );
}

// ------------------------------------------------------------------------------------------------ the list

export function CollectionsView() {
  const r = useLiveRead<{ collections: Summary[] }>('collections', (s) => !!s.collections);
  useTabTitle('Collections');
  const writable = useReaderInfo()?.writable === true;
  const [making, setMaking] = useState(false);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  return (
    <article>
      <RefreshError of={r} />
      <h1>Collections</h1>
      <p className="muted small-text">
        Your own lists of entities, and saved searches that follow the reading date.
        {writable ? ' Save one from Browse or Search, or add an entity to one from its page.' : ''}
      </p>
      {writable &&
        (making ? (
          <NewCollectionForm query={null} onClose={() => setMaking(false)} />
        ) : (
          <p>
            <button type="button" className="small" onClick={() => setMaking(true)}>
              New list
            </button>
          </p>
        ))}
      {r.data.collections.length === 0 ? (
        <Empty>No collections yet.</Empty>
      ) : (
        <ul className="collection-list" data-testid="collection-list">
          {r.data.collections.map((c) => (
            <li key={c.uid}>
              <WLink href={`/w/collection/${c.uid}`}>{c.title}</WLink>{' '}
              <span className="muted small-text">
                · {c.kind === 'list' ? `a list of ${c.count ?? 0}` : `saved search: ${c.words ?? ''}`}
              </span>
              {c.description && <div className="small-text">{c.description}</div>}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

/** A new collection: a list (empty, or with one entity) or a saved query (Browse's or Search's filters). */
function NewCollectionForm({
  query,
  entity,
  onClose,
}: {
  query: CollectionQuery | null;
  entity?: string;
  onClose: () => void;
}) {
  const api = useCollectionApi();
  const go = useGo();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Give it a title.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<Changed>('collection', {
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(query ? { query } : { list: entity ? [{ entity }] : [] }),
      });
      go(`/w/collection/${r.collection!.uid}`);
    } catch (err) {
      setError(said(err));
      setBusy(false);
    }
  };
  return (
    <form className="collection-form" onSubmit={(e) => void submit(e)} aria-label="New collection">
      {query && (
        <p className="muted small-text" data-testid="query-said">
          A saved search, following the reading date: {describeQuery(query)}.
        </p>
      )}
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus />
      </label>
      <label>
        Description <span className="muted">(optional)</span>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          maxLength={2000}
        />
      </label>
      {error && (
        <p className="note note-warn" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button type="submit" className="small" disabled={busy}>
          {busy ? 'Saving…' : query ? 'Save the search' : 'Make the list'}
        </button>
        <button type="button" className="small link-button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** A saved search in words, as the form shows it before it is saved (the server's words are shown after). */
export function describeQuery(q: CollectionQuery): string {
  const parts = [
    q.type ? (TYPE_NAMES[q.type] ?? q.type).toLowerCase() : 'any type',
    ...(q.text ? [`names with “${q.text}”`] : []),
    ...(q.species ? [`race ${q.species}`] : []),
    ...(q.culture ? [`cultural belonging ${q.culture}`] : []),
    ...(q.lifeState ? [`life state ${q.lifeState}`] : []),
    ...(q.memberOf ? ['members of the chosen entity'] : []),
    ...(q.hideStubs ? ['no stubs'] : []),
  ];
  return parts.join(', ');
}

/** "Save as collection" on Browse and Search: the filters shown, kept as a saved query. */
export function SaveAsCollection({ query }: { query: CollectionQuery }) {
  const writable = useReaderInfo()?.writable === true;
  const [open, setOpen] = useState(false);
  if (!writable) return null;
  return open ? (
    <NewCollectionForm query={query} onClose={() => setOpen(false)} />
  ) : (
    <button type="button" className="small" onClick={() => setOpen(true)}>
      Save as collection
    </button>
  );
}

/** "Add to collection" on an entity's page: its lists, each with Add (or "already in"), or a new list. */
export function AddToCollection({ entity, name }: { entity: string; name: string }) {
  const writable = useReaderInfo()?.writable === true;
  const [open, setOpen] = useState(false);
  if (!writable) return null;
  return open ? (
    <AddPanel entity={entity} name={name} onClose={() => setOpen(false)} />
  ) : (
    <button type="button" className="small" onClick={() => setOpen(true)}>
      Add to collection
    </button>
  );
}

function AddPanel({ entity, name, onClose }: { entity: string; name: string; onClose: () => void }) {
  const r = useLiveRead<{ lists: { uid: string; title: string; count: number; has: boolean }[] }>(
    `collections-of?entity=${encodeURIComponent(entity)}`,
    (s) => !!s.collections,
  );
  const api = useCollectionApi();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [said_, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const add = async (collection: string) => {
    setBusy(collection);
    setError(null);
    try {
      const x = await api.post<Changed | { already: true; message: string }>('collection/add', {
        collection,
        entity,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setSaid('already' in x ? x.message : `${x.message} It is on Wiki review, where you can revert it.`);
      r.reload();
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section
      className="collection-add"
      aria-label={`Add ${name} to a collection`}
      data-testid="add-to-collection"
    >
      <h2 className="small-heading">Add {name} to a collection</h2>
      <RefreshError of={r} />
      {r.error && r.data === undefined ? (
        <ErrorNote error={r.error} onRetry={r.reload} />
      ) : !r.data ? (
        <Loading />
      ) : (
        <>
          <label className="collection-note">
            Note <span className="muted">(optional, shown beside it)</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </label>
          {r.data.lists.length === 0 ? (
            <p className="muted small-text">You have no lists yet.</p>
          ) : (
            <ul className="plain-list">
              {r.data.lists.map((l) => (
                <li key={l.uid}>
                  {l.title} <span className="muted small-text">({l.count})</span>{' '}
                  {l.has ? (
                    <span className="muted small-text">· already in it</span>
                  ) : (
                    <button
                      type="button"
                      className="small"
                      disabled={busy !== null}
                      onClick={() => void add(l.uid)}
                      aria-label={`Add to ${l.title}`}
                    >
                      {busy === l.uid ? 'Adding…' : 'Add'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {making ? (
            <NewCollectionForm query={null} entity={entity} onClose={() => setMaking(false)} />
          ) : (
            <button type="button" className="small link-button" onClick={() => setMaking(true)}>
              A new list with {name}
            </button>
          )}
        </>
      )}
      {said_ && (
        <p className="note note-ok" role="status">
          {said_}
        </p>
      )}
      {error && (
        <p className="note note-warn" role="alert">
          {error}
        </p>
      )}
      <p>
        <button type="button" className="small link-button" onClick={onClose}>
          Close
        </button>
      </p>
    </section>
  );
}

// ------------------------------------------------------------------------------------------- one collection

export function CollectionView({ uid }: { uid: string }) {
  const [offset, setOffset] = useState(0);
  const root = useRef<HTMLElement>(null);
  const r = useLiveRead<CollectionData>(
    `collection?uid=${encodeURIComponent(uid)}${offset ? `&offset=${offset}` : ''}`,
    (s, d) =>
      includes(s.collections, uid) ||
      (!!d &&
        ((d.kind === 'query' && !!(s.pages || s.types)) ||
          entityChanged(new Set([...d.members.map((m) => m.uid), ...d.gone.map((m) => m.entity)]), s) ||
          d.members.some((m) => includes(s.types, m.type)))),
    () => !!root.current?.querySelector('form'),
  );
  useListPlace('collection:' + uid + ':' + offset, root, r.data);
  useTabTitle(r.data ? r.data.title : undefined);
  const writable = useReaderInfo()?.writable === true;
  const api = useCollectionApi();
  const go = useGo();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<'details' | 'query' | null>(null);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const c = r.data;

  /** One change, on the version shown. */
  const change = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const x = await api.post<Changed>('collection/change', {
        collection: c.uid,
        version: c.version,
        ...body,
      });
      setSavedNote(`${x.message}`);
      setEditing(null);
      r.reload();
      return true;
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? err.message : said(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Delete “${c.title}”? Revert on Wiki review brings it back.`)) return;
    setBusy(true);
    try {
      await api.post<Changed>('collection/delete', { collection: c.uid, version: c.version });
      go('/w/collections');
    } catch (err) {
      setError(said(err));
      setBusy(false);
    }
  };
  // A list's entries, as the change sends them (whole, in order).
  const items = c.items;
  const indexOf = (m: Member) => items.findIndex((i) => i.entity === (m.listed ?? m.uid));
  const move = (from: number, to: number) => {
    const next = [...items];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x!);
    void change({ list: next });
  };

  return (
    <article ref={root} className="collection" data-testid="collection">
      <RefreshError of={r} />
      <p className="muted small-text">
        <WLink href="/w/collections">Collections</WLink> ·{' '}
        {c.kind === 'list' ? 'a list' : 'a saved search, as of the reading date'}
      </p>
      {editing === 'details' ? (
        <DetailsForm c={c} busy={busy} onSave={(b) => void change(b)} onClose={() => setEditing(null)} />
      ) : (
        <>
          <h1>{c.title}</h1>
          {c.description && <p>{c.description}</p>}
        </>
      )}
      {c.kind === 'query' && editing !== 'query' && (
        <p className="collection-words" data-testid="collection-words">
          {c.words}
        </p>
      )}
      {editing === 'query' && c.query && (
        <QueryForm
          query={c.query}
          busy={busy}
          onSave={(q) => void change({ query: q })}
          onClose={() => setEditing(null)}
        />
      )}
      {writable && editing === null && (
        <p className="collection-actions">
          <button type="button" className="small" onClick={() => setEditing('details')}>
            Edit title and description
          </button>{' '}
          {c.kind === 'query' && (
            <button type="button" className="small" onClick={() => setEditing('query')}>
              Edit the search
            </button>
          )}{' '}
          <button type="button" className="small danger" onClick={() => void remove()} disabled={busy}>
            Delete
          </button>
        </p>
      )}
      {error && (
        <Refusal
          error={error}
          onReload={() => {
            setError(null);
            r.reload();
          }}
        />
      )}
      {savedNote && (
        <p className="note note-ok" role="status">
          {savedNote}{' '}
          <button type="button" className="link-button" onClick={() => setSavedNote(null)}>
            Dismiss
          </button>
        </p>
      )}
      <p className="muted small-text">
        {c.total} {c.total === 1 ? 'entity' : 'entities'}
      </p>
      {c.members.length === 0 ? (
        <Empty>
          {c.kind === 'list'
            ? 'Nothing in it yet: add entities from their pages.'
            : 'Nothing matches as of this date.'}
        </Empty>
      ) : (
        <ol className="collection-members" data-testid="collection-members" start={c.offset + 1}>
          {c.members.map((m) => {
            const i = indexOf(m);
            return (
              <li className="entity-entry" key={m.uid} data-live-row={m.uid}>
                <div className="member-head">
                  <WLink href={m.href}>{m.name}</WLink>{' '}
                  <span className="muted small-text">
                    · {m.typeLabel}
                    {m.stub ? ' · stub' : ''}
                  </span>
                </div>
                {m.description && <DescriptionLine text={m.description} />}
                {m.identity.length > 0 && (
                  <div className="member-facts small-text">
                    {m.identity.map((f) => `${f.label}: ${f.value}`).join(' · ')}
                  </div>
                )}
                {writable && c.kind === 'list' && i >= 0 ? (
                  <MemberEdit
                    key={`${m.uid}:${items[i]!.note ?? ''}`}
                    note={items[i]!.note ?? ''}
                    name={m.name}
                    first={i === 0}
                    last={i === items.length - 1}
                    busy={busy}
                    onUp={() => move(i, i - 1)}
                    onDown={() => move(i, i + 1)}
                    onNote={(note) =>
                      change({
                        list: items.map((x, j) =>
                          j === i ? { entity: x.entity, ...(note ? { note } : {}) } : x,
                        ),
                      })
                    }
                    onRemove={() => void change({ list: items.filter((_, j) => j !== i) })}
                  />
                ) : (
                  m.note && <div className="member-note">{m.note}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {c.total > c.offset + c.members.length || c.offset > 0 ? (
        <p className="pager">
          <button
            type="button"
            className="small"
            disabled={c.offset === 0}
            onClick={() => setOffset(Math.max(0, c.offset - 100))}
          >
            Earlier
          </button>{' '}
          <button
            type="button"
            className="small"
            disabled={c.offset + c.members.length >= c.total}
            onClick={() => setOffset(c.offset + 100)}
          >
            Later
          </button>
        </p>
      ) : null}
      {c.gone.length > 0 && (
        <p className="muted small-text">
          {c.gone.length} listed {c.gone.length === 1 ? 'entity is' : 'entities are'} no longer in the wiki.
        </p>
      )}
    </article>
  );
}

function MemberEdit({
  note,
  name,
  first,
  last,
  busy,
  onUp,
  onDown,
  onNote,
  onRemove,
}: {
  note: string;
  name: string;
  first: boolean;
  last: boolean;
  busy: boolean;
  onUp: () => void;
  onDown: () => void;
  onNote: (note: string) => Promise<boolean>;
  onRemove: () => void;
}) {
  const [text, setText] = useState(note);
  const [open, setOpen] = useState(false);
  // DASH-2: the note is closed only once it is saved; leaving with it changed asks first.
  useUnsaved(open && text !== note ? `The note on ${name} is not saved. Leave anyway?` : null);
  return (
    <div className="member-edit">
      {open ? (
        <form
          className="member-note-form"
          onSubmit={(e) => {
            e.preventDefault();
            void onNote(text.trim()).then((ok) => ok && setOpen(false));
          }}
        >
          <label>
            Note on {name}
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={500} autoFocus />
          </label>
          <button type="submit" className="small" disabled={busy}>
            Save
          </button>{' '}
          <button type="button" className="small link-button" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <>
          {note && <span className="member-note">{note} </span>}
          <span className="member-buttons">
            <button
              type="button"
              className="small link-button"
              onClick={() => {
                setText(note);
                setOpen(true);
              }}
              aria-label={`Note on ${name}`}
            >
              {note ? 'Edit note' : 'Add a note'}
            </button>
            <button
              type="button"
              className="small"
              disabled={busy || first}
              onClick={onUp}
              aria-label={`Move ${name} up`}
            >
              ↑
            </button>
            <button
              type="button"
              className="small"
              disabled={busy || last}
              onClick={onDown}
              aria-label={`Move ${name} down`}
            >
              ↓
            </button>
            <button
              type="button"
              className="small link-button"
              disabled={busy}
              onClick={onRemove}
              aria-label={`Take ${name} out`}
            >
              Take out
            </button>
          </span>
        </>
      )}
    </div>
  );
}

function DetailsForm({
  c,
  busy,
  onSave,
  onClose,
}: {
  c: Summary;
  busy: boolean;
  onSave: (b: { title: string; description: string }) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(c.title);
  const [description, setDescription] = useState(c.description);
  return (
    <form
      className="collection-form"
      aria-label="Title and description"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) onSave({ title: title.trim(), description: description.trim() });
      }}
    >
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus />
      </label>
      <label>
        Description
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          maxLength={2000}
        />
      </label>
      <div className="form-actions">
        <button type="submit" className="small" disabled={busy || !title.trim()}>
          Save
        </button>
        <button type="button" className="small link-button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

interface Facets {
  types: { type: string; label: string }[];
  facets: {
    species: { value: string; n: number }[];
    culture: { value: string; n: number }[];
    lifeState: { value: string; n: number }[];
    memberOf: { uid: string; name: string; n: number }[];
  };
}

/** A saved search's filters, as Browse offers them (and words in a name). */
function QueryForm({
  query,
  busy,
  onSave,
  onClose,
}: {
  query: CollectionQuery;
  busy: boolean;
  onSave: (q: CollectionQuery) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState<CollectionQuery>(query);
  const f = useReadApi<Facets>(`browse?limit=1${q.type ? `&type=${encodeURIComponent(q.type)}` : ''}`);
  const set = (k: keyof CollectionQuery, v: string | boolean) =>
    setQ((x) => {
      const next: CollectionQuery = { ...x };
      if (v === '' || v === false) delete next[k];
      else (next as Record<string, unknown>)[k] = v;
      return next;
    });
  const choose = (k: 'species' | 'culture' | 'lifeState', label: string) => (
    <label>
      {label}{' '}
      <select value={q[k] ?? ''} onChange={(e) => set(k, e.target.value)}>
        <option value="">Any</option>
        {q[k] && !(f.data?.facets[k] ?? []).some((o) => o.value === q[k]) && (
          <option value={q[k]}>{q[k]}</option>
        )}
        {(f.data?.facets[k] ?? []).map((o, i) => (
          <option key={`${i}:${o.value}`} value={o.value}>
            {o.value} ({o.n})
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <form
      className="collection-form filter-row"
      aria-label="The search"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(q);
      }}
    >
      <label>
        Type{' '}
        <select value={q.type ?? ''} onChange={(e) => set('type', e.target.value)}>
          <option value="">Any type</option>
          {(f.data?.types ?? []).map((t) => (
            <option key={t.type} value={t.type}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      {choose('species', 'Race')}
      {choose('culture', 'Cultural belonging')}
      {choose('lifeState', 'Life state')}
      <label>
        Member of{' '}
        <select value={q.memberOf ?? ''} onChange={(e) => set('memberOf', e.target.value)}>
          <option value="">Any</option>
          {(f.data?.facets.memberOf ?? []).map((o) => (
            <option key={o.uid} value={o.uid}>
              {o.name} ({o.n})
            </option>
          ))}
        </select>
      </label>
      <label>
        Words in a name{' '}
        <input value={q.text ?? ''} onChange={(e) => set('text', e.target.value)} maxLength={200} />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={q.hideStubs === true}
          onChange={(e) => set('hideStubs', e.target.checked)}
        />{' '}
        Hide stubs
      </label>
      <div className="form-actions">
        <button type="submit" className="small" disabled={busy}>
          Save the search
        </button>
        <button type="button" className="small link-button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
