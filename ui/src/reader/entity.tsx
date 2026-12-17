/**
 * W4a (ADR 0119): an entity's page in the reader (design topic 4 D), as of the reader's date: its name then (earlier
 * names one click away), its type, identity facts with their truth, its portrait, its lives (the one the date falls in
 * first), a tab per document and the generated tabs, and the sidebar. Documents are shown as written.
 */
import {
  Fragment,
  lazy,
  useCallback,
  useLayoutEffect,
  useMemo,
  Suspense,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { laneFromParam, type LaneSpec } from '../../../src/wiki/timeline-lanes';
import { Badge, Empty, ErrorNote, Loading } from '../components';
import {
  FactValue,
  Truth,
  UndatedNote,
  WLink,
  dateWords,
  innerOf,
  useGo,
  useReadApi,
  useReaderInfo,
  useReaderParams,
  useTabTitle,
  type Ambiguity,
  type EntityPageData,
  type ReaderFact,
} from './common';
import { AddToCollection } from './collections';
import { MapsSection } from './maps';
import { draftsOf } from '../editor/drafts';
import { passagesInPage, sectionOf, type SectionInfo } from '../editor/sections';
import { Link, useRoute } from '../router';
import {
  AddDocument,
  DocumentMenu,
  AddFact,
  AddLink,
  AddName,
  EditableFact,
  EditContext,
  RemoveLink,
  SavedNote,
  useEdit,
  type Saved,
} from './editable';

/** W5a.2 (ADR 0134): the gallery is its own chunk, loaded when a Gallery or Image tab is opened. */
const GalleryTab = lazy(() => import('./gallery').then((m) => ({ default: m.GalleryTab })));
/** W5b.1 (ADR 0140): the Timeline tab drawn, and “Add to timeline”, in the timelines' own chunk. */
const EntityTimeline = lazy(() => import('./timeline').then((m) => ({ default: m.EntityTimeline })));
const AddToTimeline = lazy(() => import('./timeline').then((m) => ({ default: m.AddToTimeline })));
const ViewSwitch = lazy(() => import('./timeline').then((m) => ({ default: m.ViewSwitch })));
const ImageTab = lazy(() => import('./gallery').then((m) => ({ default: m.ImageTab })));

/** W4c.1: the editor is its own chunk, loaded when the owner first starts editing (reading stays as light as it was). */
const DocumentEditor = lazy(() =>
  import('../editor/DocumentEditor').then((m) => ({ default: m.DocumentEditor })),
);

/**
 * What the owner is editing in a document: one section, in place where it stands (W4c.4, ADR 0125), or the whole
 * document (W4c.1's editor, for reordering across sections).
 */
type Editing =
  | { mode: 'whole'; block: string | null; x: number; y: number }
  | {
      mode: 'section';
      clicked: string;
      x: number;
      y: number;
      /** The clicked passage's place on the screen, kept as the editor opens. */
      top: number | null;
      /** Going back to a section's draft: the section as it was opened. */
      info?: SectionInfo;
    };

/** The wiki's own HTML for one document, its links kept inside the reader and `#b_…` scrolled to and highlighted. */
/** A timeline block in a document's HTML, and what to draw there. */
interface TimelineSlot {
  el: HTMLElement;
  lanes: LaneSpec[];
  from: string | null;
  to: string | null;
  title: string | null;
  href: string;
}
const TimelineBlock = lazy(() => import('./timeline').then((m) => ({ default: m.TimelineBlock })));

export function DocumentView({ uid, showWritten = true }: { uid: string; showWritten?: boolean }) {
  const doc = useReadApi<{ uid: string; name: string; scope: string[]; html: string; blocks: number }>(
    `document?uid=${encodeURIComponent(uid)}`,
  );
  const { asOf } = useReaderParams();
  const info = useReaderInfo();
  const box = useRef<HTMLDivElement>(null);
  const go = useGo();
  const [hash, setHash] = useState(() => window.location.hash);
  // W4c.1 (ADR 0122): no edit mode: clicking a passage opens it for editing where it stands; W4c.4: its section.
  const { query } = useRoute();
  const writable = info?.writable === true;
  // W4c.2: a new document opens straight in the editor (`edit=<its uid>` in the address).
  const [editing, setEditing] = useState<Editing | null>(() =>
    writable && query.get('edit') === uid ? { mode: 'whole', block: null, x: -1, y: -1 } : null,
  );
  // While a section is edited the reading text around it stays exactly as it was drawn.
  const [frozen, setFrozen] = useState<string | null>(null);
  const [mountAt, setMountAt] = useState<HTMLElement | null>(null);
  const hidden = useRef<{ el: HTMLElement; display: string }[]>([]);
  const drafts = writable && !editing ? draftsOf(uid) : [];
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    window.addEventListener('wiki-hash', on);
    window.addEventListener('popstate', on);
    return () => {
      window.removeEventListener('hashchange', on);
      window.removeEventListener('wiki-hash', on);
      window.removeEventListener('popstate', on);
    };
  }, []);
  const html = frozen ?? doc.data?.html;
  useEffect(() => {
    const root = box.current;
    if (!root || !html) return;
    for (const old of root.querySelectorAll('.wiki-highlight')) old.classList.remove('wiki-highlight');
    const id = decodeURIComponent(hash.replace(/^#/, ''));
    if (!/^b_[0-9a-z]+$/.test(id)) return;
    const el = root.querySelector<HTMLElement>(`[id="${id}"]`);
    if (!el) return;
    el.classList.add('wiki-highlight');
    el.scrollIntoView?.({ block: 'center' });
  }, [html, hash, editing]);

  /** Hides the passages the section editor stands in for (and shows again those it no longer does). */
  const hide = useCallback((uids: readonly string[]) => {
    for (const h of hidden.current) h.el.style.display = h.display;
    hidden.current = [];
    const root = box.current;
    if (!root) return;
    for (const u of uids) {
      const el = root.querySelector<HTMLElement>(`[id="${u}"]`);
      if (!el) continue;
      hidden.current.push({ el, display: el.style.display });
      el.style.display = 'none';
    }
  }, []);

  // A section opens where it stands: the editor goes in before its first passage, which it stands in for.
  const sectionKey = editing?.mode === 'section' ? `${editing.clicked}:${editing.info?.start ?? ''}` : null;
  useLayoutEffect(() => {
    if (editing?.mode !== 'section') return;
    const root = box.current;
    if (!root) return;
    const s = editing.info ?? sectionOf(passagesInPage(root), editing.clicked);
    const first = s ? root.querySelector<HTMLElement>(`[id="${s.start}"]`) : null;
    const mount = document.createElement('div');
    mount.className = 'section-editor';
    mount.dataset.testid = 'section-editor';
    if (first?.parentNode) first.parentNode.insertBefore(mount, first);
    else root.appendChild(mount);
    hide(s?.uids ?? []);
    setMountAt(mount);
    return () => {
      hide([]);
      mount.remove();
      setMountAt(null);
    };
    // Placed once for each section opened.
  }, [sectionKey, hide]);

  // W5b.2 (ADR 0141): each timeline block is drawn where it stands (a saved one that is gone keeps the server's words).
  const [slots, setSlots] = useState<TimelineSlot[]>([]);
  const wholeOpen = editing?.mode === 'whole';
  useLayoutEffect(() => {
    const root = box.current;
    if (!root || !html || wholeOpen) {
      setSlots([]);
      return;
    }
    const out: TimelineSlot[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('.wiki-timeline-view[data-lanes]')) {
      let params: unknown;
      try {
        params = JSON.parse(el.dataset.lanes ?? '[]');
      } catch {
        params = [];
      }
      const lanes = (Array.isArray(params) ? params : [])
        .map((p) => (typeof p === 'string' ? laneFromParam(p) : null))
        .filter((l): l is LaneSpec => l !== null);
      if (!lanes.length) continue;
      el.textContent = '';
      el.classList.add('wiki-timeline-drawn');
      out.push({
        el,
        lanes,
        from: el.dataset.fromText ?? null,
        to: el.dataset.toText ?? null,
        title: el.dataset.title ?? null,
        href: el.dataset.href ?? '/ui/w/timelines',
      });
    }
    setSlots(out);
  }, [html, wholeOpen]);

  if (doc.error) return <ErrorNote error={doc.error} onRetry={doc.reload} />;
  if (!doc.data) return <Loading what="Loading the document…" />;
  const close = (saved: boolean) => {
    setEditing(null);
    setFrozen(null);
    if (saved) doc.reload();
    if (new URLSearchParams(window.location.search).has('edit')) {
      const q = new URLSearchParams(window.location.search);
      q.delete('edit');
      const s = q.toString();
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${s ? `?${s}` : ''}`);
    }
  };
  const whole = (block: string | null = null) => {
    setFrozen(null);
    setEditing({ mode: 'whole', block, x: -1, y: -1 });
  };
  if (editing?.mode === 'whole' && writable)
    return (
      <Suspense fallback={<Loading what="Opening the editor…" />}>
        <DocumentEditor uid={uid} types={info?.types ?? []} startAt={editing} onClose={close} />
      </Suspense>
    );
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest('a');
    const href = a?.getAttribute('href');
    if (a) {
      if (!href || !href.startsWith('/ui/w/')) return;
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      // W5c.2 (ADR 0143): a map block's "Open map" carries its view (asOf, at, zoom, layers) in its query.
      go(href, Object.fromEntries(new URLSearchParams(href.split('#')[0]!.split('?')[1] ?? '')));
      return;
    }
    if (!writable || e.button !== 0 || editing) return;
    // A timeline block is moved and zoomed where it stands; its caption opens it for editing.
    if ((e.target as HTMLElement).closest('.wiki-timeline-view')) return;
    // Selecting words to copy them is not a click to edit.
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    const block = (e.target as HTMLElement).closest<HTMLElement>('[id^="b_"]');
    if (!block) return;
    const top = block.getBoundingClientRect?.().top;
    setFrozen(doc.data!.html);
    setEditing({ mode: 'section', clicked: block.id, x: e.clientX, y: e.clientY, top: top ?? null });
  };
  return (
    <>
      {showWritten && asOf && (
        <p className="muted small-text written-note">
          Shown as written: a document is not changed by the date. Names, facts and the sidebar follow it.
        </p>
      )}
      {drafts.map(({ key, draft }) => (
        <p key={key} className="note" role="status">
          You have an unsaved edit of {draft.section ? 'a section of ' : ''}this document from{' '}
          {new Date(draft.at).toLocaleString()}.{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              if (draft.section) {
                setFrozen(doc.data!.html);
                setEditing({
                  mode: 'section',
                  clicked: draft.section.start,
                  x: -1,
                  y: -1,
                  top: null,
                  info: draft.section,
                });
              } else whole();
            }}
          >
            Go back to it
          </button>
        </p>
      ))}
      {writable && (
        <p className="muted small-text edit-hint">
          {editing ? (
            'Editing a section: the rest of the document reads as it was.'
          ) : (
            <>
              Click a passage to edit its section, or{' '}
              <button type="button" className="link-button" onClick={() => whole()}>
                edit the whole document
              </button>
              .
            </>
          )}
        </p>
      )}
      {doc.data.blocks === 0 && <Empty>This document has no passages yet.</Empty>}
      {/* The bridge renders this HTML from the wiki's schema: every text escaped, links only to safe addresses. */}
      <div
        ref={box}
        className={`wiki-prose${writable ? ' wiki-prose-editable' : ''}${editing ? ' wiki-prose-around' : ''}`}
        data-testid="wiki-document"
        onClick={onClick}
        dangerouslySetInnerHTML={{ __html: html ?? '' }}
      />
      {slots.map((t, i) =>
        createPortal(
          <Suspense fallback={<Loading what="Drawing the timeline…" />}>
            <TimelineBlock lanes={t.lanes} from={t.from} to={t.to} title={t.title} href={t.href} />
          </Suspense>,
          t.el,
          `timeline-${i}`,
        ),
      )}
      {editing?.mode === 'section' &&
        writable &&
        mountAt &&
        createPortal(
          <Suspense fallback={<Loading what="Opening the editor…" />}>
            <DocumentEditor
              uid={uid}
              types={info?.types ?? []}
              startAt={{ block: editing.clicked, x: editing.x, y: editing.y }}
              section={editing.info ? { info: editing.info } : { clicked: editing.clicked }}
              keepAt={editing.top !== null ? { uid: editing.clicked, top: editing.top } : null}
              onSection={(s) => {
                if (s) hide(s.uids);
                else whole(editing.clicked);
              }}
              onWhole={() => whole(editing.clicked)}
              onClose={close}
            />
          </Suspense>,
          mountAt,
        )}
    </>
  );
}

function Identity({ facts, entity, name }: { facts: ReaderFact[]; entity: string; name: string }) {
  const { writable } = useEdit();
  if (!facts.length && !writable) return null;
  return (
    <>
      {facts.length > 0 && (
        <dl className="identity" data-testid="identity">
          {facts.map((f) => (
            <div key={f.fact} className="identity-row">
              <dt>{f.label}</dt>
              <dd>
                <EditableFact fact={f.fact} label={`${name}’s ${f.label.toLowerCase()}`}>
                  <FactValue f={f} />
                </EditableFact>
              </dd>
            </div>
          ))}
        </dl>
      )}
      <UndatedNote show={facts.some((f) => f.importedUndated)} />
      <AddFact target={{ entity, title: `Add a fact to ${name}` }}>Add a fact</AddFact>
    </>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Names({ page }: { page: EntityPageData }) {
  const [open, setOpen] = useState(false);
  const { writable } = useEdit();
  const earlier = page.names.filter((n) => n.name !== page.name.name || !n.current);
  // W4f (ADR 0135): spoken of with its pronouns (a person's recorded ones; they/their when none are; it/its otherwise).
  const p = page.pronouns ?? { subject: 'it', possessive: 'its', has: 'has' };
  const ordered = page.names.some((n) => n.after !== undefined);
  if (earlier.length === 0 && !writable) return null;
  return (
    <div className="names">
      <button type="button" className="link-button small" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open
          ? `Hide ${p.possessive} names`
          : earlier.length === 0
            ? `${capital(p.possessive)} names`
            : `Every name ${p.subject} ${p.has} had (${page.names.length})`}
      </button>
      {open && (
        <>
          <ul className="names-list" data-testid="names-list">
            {page.names.map((n, i) => (
              <li key={`${n.name}-${i}`}>
                <EditableFact fact={n.fact} label={`the name ${n.name}`}>
                  {n.retrospective && <span className="muted small-text">later known as </span>}
                  {n.alsoKnownAs && <span className="muted small-text">also known as </span>}
                  <strong>{n.name}</strong>{' '}
                  <span className="muted small-text">
                    {n.retrospective
                      ? n.start
                        ? `(in use from ${n.start})`
                        : ''
                      : // W4f (ADR 0135, FB-028): in an order of names, each says what it came after (no date
                        // claimed); the earlier ones read formerly.
                        ordered && !n.alsoKnownAs
                        ? [dateWords(n.start, n.end), n.after ? `after ${n.after}` : 'first']
                            .filter(Boolean)
                            .join(' · ')
                        : dateWords(n.start, n.end) || 'undated'}
                    {n.current ? ' · current' : ordered && !n.alsoKnownAs ? ' · formerly' : ''}
                  </span>
                </EditableFact>
              </li>
            ))}
          </ul>
          <AddName
            entity={page.uid}
            name={page.name.name}
            possessive={p.possessive}
            undated={page.type === 'image'}
          />
        </>
      )}
    </div>
  );
}

// --------------------------------------------------------------------------------------------- generated tabs

interface Relationships {
  relationships: {
    uid: string;
    name: string;
    href: string;
    role: string | null;
    participation: string;
    participants: {
      fact?: string;
      uid: string;
      name: string;
      href: string;
      role: string | null;
      truth: string;
      reason?: string;
    }[];
    phases: {
      fact?: string;
      phase: string;
      truth: string;
      reason?: string;
      status?: string;
      start: string | null;
      end: string | null;
      importedUndated?: true;
    }[];
  }[];
}

/** A generated tab's own edits reload the tab as well as the page. */
function useTabEdit(reload: () => void) {
  const outer = useEdit();
  return useMemo(
    () => ({
      writable: outer.writable,
      saved: (s: Saved | null) => {
        if (s) reload();
        outer.saved(s);
      },
    }),
    [outer, reload],
  );
}

function RelationshipsTab({ uid }: { uid: string }) {
  const r = useReadApi<Relationships>(`relationships?ref=${uid}`);
  const edit = useTabEdit(r.reload);
  if (r.error) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  if (r.data.relationships.length === 0) return <Empty>No relationship holds at this date.</Empty>;
  return (
    <EditContext.Provider value={edit}>
      <ul className="plain-list">
        {r.data.relationships.map((rel) => (
          <li key={rel.uid} className="card-lite">
            <h3>
              <WLink href={rel.href}>{rel.name}</WLink>
              <Truth truth={rel.participation} />
            </h3>
            <p className="small-text">
              {rel.participants.map((p, i) => (
                <span key={p.uid}>
                  {i > 0 && ', '}
                  <EditableFact fact={p.fact} label={`${p.name} in ${rel.name}`}>
                    {p.uid === uid ? <strong>{p.name}</strong> : <WLink href={p.href}>{p.name}</WLink>}
                    {p.role && <span className="muted"> ({p.role})</span>}
                    <Truth truth={p.truth} {...(p.reason ? { reason: p.reason } : {})} />
                  </EditableFact>
                </span>
              ))}
            </p>
            {rel.phases.length > 0 && (
              <ul className="phases">
                {rel.phases.map((p, i) => (
                  <li key={p.fact ?? i}>
                    <EditableFact fact={p.fact} label={`the phase ${p.phase}`}>
                      {p.phase} <span className="muted small-text">{dateWords(p.start, p.end)}</span>
                      <Truth
                        truth={p.truth}
                        {...(p.reason ? { reason: p.reason } : {})}
                        {...(p.status ? { status: p.status } : {})}
                      />
                    </EditableFact>
                  </li>
                ))}
              </ul>
            )}
            <UndatedNote show={rel.phases.some((p) => p.importedUndated)} />
            <AddFact
              target={{
                entity: rel.uid,
                property: 'phase',
                fixed: true,
                title: `Add a phase to ${rel.name}`,
              }}
            >
              Add a phase
            </AddFact>
          </li>
        ))}
      </ul>
    </EditContext.Provider>
  );
}

/**
 * W5b.1 (ADR 0140): the Timeline tab is the entity's lanes drawn; its list (W4c.2) stays as the List view (`view=list`):
 * the accessible alternative, and where the owner adds an undated event's date.
 */
function TimelineTab({ uid, name, address }: { uid: string; name: string; address: string }) {
  const { query } = useRoute();
  const list = query.get('view') === 'list';
  return (
    <Suspense fallback={<Loading />}>
      <ViewSwitch href={`/w/${encodeURIComponent(address)}/timeline`} list={list} />
      {list ? <TimelineList uid={uid} /> : <EntityTimeline uid={uid} name={name} />}
    </Suspense>
  );
}

function TimelineList({ uid }: { uid: string }) {
  const r = useReadApi<{
    events: {
      uid: string;
      name: string;
      href: string;
      role: string | null;
      date: string | null;
      precision: string;
      /** W4d.1 (ADR 0128): it lasted (a span), drawn as a bar. */
      lasts?: true;
      life?: string;
      /** W4c.2: the event's date fact, to edit. */
      dateFact?: string;
    }[];
  }>(`timeline?ref=${uid}`);
  const edit = useTabEdit(r.reload);
  if (r.error) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  if (r.data.events.length === 0) return <Empty>It took part in no event the wiki knows of.</Empty>;
  return (
    <EditContext.Provider value={edit}>
      <ol className="timeline" data-testid="timeline">
        {r.data.events.map((e) => (
          <li
            key={`${e.uid}-${e.role ?? ''}-${e.life ?? ''}`}
            className={e.lasts ? 'timeline-lasts' : undefined}
          >
            {e.lasts && (
              <span className="timeline-bar" aria-label="lasted" title={`lasted ${e.date ?? ''}`} />
            )}
            <EditableFact fact={e.dateFact} label={`the date of ${e.name}`}>
              <span className="timeline-date">{e.date ?? 'Undated'}</span>
              <span className="muted small-text"> ({e.precision})</span>
            </EditableFact>{' '}
            <WLink href={e.href}>{e.name}</WLink>
            {e.role && <span className="muted"> · {e.role}</span>}
            {e.life && <span className="muted small-text"> · in the life “{e.life}”</span>}
            {!e.dateFact && (
              <AddFact
                target={{ entity: e.uid, property: 'date', fixed: true, title: `The date of ${e.name}` }}
                className="inline-add"
              >
                Add its date
              </AddFact>
            )}
          </li>
        ))}
      </ol>
    </EditContext.Provider>
  );
}

interface UnresolvedPoint {
  point: string;
  entity: { uid: string; name: string };
  text: string;
  state: 'open' | 'settled' | 'withdrawn';
  items: string[];
  /** W4e (ADR 0132): its items that are passages of a retired document. */
  retired?: string[];
  recordedBy: string | null;
  recordedAt: number;
  settlement?: string;
  settledIn?: string;
  questions: { question: string; text: string; state: string }[];
}

/**
 * W4c.6 (ADR 0127): the Unresolved tab. Its unresolved points (what is not established about it and its lives: open,
 * then settled with what settled them), and apart from them the questions waiting for the owner.
 */
function QuestionsTab({ uid }: { uid: string }) {
  const r = useReadApi<{
    points: UnresolvedPoint[];
    questions: { question: string; kind: string; text: string; point?: string; retired?: true }[];
  }>(`questions?ref=${uid}`);
  if (r.error) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const points = r.data.points ?? [];
  const open = points.filter((p) => p.state === 'open');
  const settled = points.filter((p) => p.state === 'settled');
  const { questions } = r.data;
  if (!points.length && !questions.length)
    return <Empty>Nothing is recorded as unresolved about it, and no question about it waits for you.</Empty>;
  return (
    <div className="unresolved-tab">
      <section aria-label="Unresolved points">
        <h3>Not established</h3>
        {open.length === 0 ? (
          <p className="muted">No open point.</p>
        ) : (
          <ul className="plain-list">
            {open.map((p) => (
              <li key={p.point} className="card-lite" data-testid="unresolved-point">
                {p.text}{' '}
                <span className="muted small-text">
                  ({p.point}
                  {p.entity.uid !== uid ? `, on ${p.entity.name}` : ''}
                  {p.items.length
                    ? `; about ${p.items.length} fact${p.items.length === 1 ? '' : 's'} or passages`
                    : ''}
                  {p.questions.some((q) => q.state === 'open') ? '; asked about' : ''})
                </span>
                {p.retired?.length ? (
                  <span className="muted small-text" data-testid="in-retired">
                    {' '}
                    {p.retired.length === p.items.length
                      ? 'In a retired document.'
                      : `${p.retired.length} of them in a retired document.`}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {settled.length > 0 && (
          <details>
            <summary>Settled ({settled.length})</summary>
            <ul className="plain-list">
              {settled.map((p) => (
                <li key={p.point} className="card-lite muted">
                  {p.text} <Badge tone="ok">settled</Badge>
                  {p.settlement ? <> {p.settlement}</> : null}{' '}
                  <span className="small-text">
                    ({p.point}
                    {p.settledIn ? `, by ${p.settledIn}` : ''})
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
      <section aria-label="Questions for you">
        <h3>Questions for you</h3>
        {questions.length === 0 ? (
          <p className="muted">No open question about it.</p>
        ) : (
          <ul className="plain-list">
            {questions.map((q) => (
              <li key={q.question} className="card-lite">
                {q.text}{' '}
                <span className="muted small-text">
                  ({q.question}
                  {q.point ? `, about ${q.point}` : ''}
                  {q.retired ? '; a passage it cites is in a retired document' : ''})
                </span>
              </li>
            ))}
          </ul>
        )}
        {questions.length > 0 && (
          <p className="small-text">
            <Link to="/wiki-questions">Answer them on the Questions page</Link>
          </p>
        )}
      </section>
    </div>
  );
}

interface Mentions {
  total: number;
  offset: number;
  mentions: {
    block: string;
    document: string;
    documentName: string;
    entity: string | null;
    entityName: string | null;
    words: string[];
    passage: string;
    href: string;
  }[];
}

export function MentionsTab({ uid }: { uid: string }) {
  const [limit, setLimit] = useState(50);
  const r = useReadApi<Mentions>(`mentions?ref=${uid}&limit=${limit}`);
  if (r.error) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  if (r.data.total === 0) return <Empty>No passage elsewhere mentions it yet.</Empty>;
  return (
    <>
      <p className="muted small-text">
        {r.data.total} passage{r.data.total === 1 ? '' : 's'} elsewhere mention{r.data.total === 1 ? 's' : ''}{' '}
        it.
      </p>
      <ul className="plain-list" data-testid="mentions">
        {r.data.mentions.map((m) => (
          <li key={m.block} className="card-lite">
            <p className="small-text">
              <strong>{m.entityName ?? 'Wiki document'}</strong> · {m.documentName} · written as{' '}
              {m.words.map((w) => `“${w}”`).join(', ')}
            </p>
            <p className="passage">{m.passage}</p>
            <WLink href={m.href} className="small-text">
              Read it in place
            </WLink>
          </li>
        ))}
      </ul>
      {r.data.mentions.length < r.data.total && (
        <button type="button" className="small" onClick={() => setLimit(limit + 50)}>
          Show more
        </button>
      )}
    </>
  );
}

// --------------------------------------------------------------------------------------------- the page

type Tab = { key: string; label: string; scope?: string[]; routing?: boolean };

export function EntityView({ address, tab }: { address: string; tab: string | null }) {
  const r = useReadApi<EntityPageData | Ambiguity>(`entity?ref=${encodeURIComponent(address)}`);
  // W4f (ADR 0135): the tab names the entity as of the reader's date (never the open document).
  useTabTitle(r.data ? ('ambiguous' in r.data ? r.data.ambiguous.ref : r.data.name.name) : undefined);
  const go = useGo();
  const info = useReaderInfo();
  const [said, setSaid] = useState<Saved | null>(null);
  const reload = r.reload;
  // W4c.2: a save reloads the page and says what it made; a closed form changes nothing.
  const edit = useMemo(
    () => ({
      writable: info?.writable === true,
      saved: (s: Saved | null) => {
        if (!s) return;
        setSaid(s);
        reload();
      },
    }),
    [info?.writable, reload],
  );
  if (r.error) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  if ('ambiguous' in r.data)
    return (
      <article>
        <h1>“{r.data.ambiguous.ref}” names several entities</h1>
        <ul className="plain-list">
          {r.data.ambiguous.choices.map((c) => (
            <li key={c.uid}>
              <WLink href={`/w/${c.address}`}>{c.name}</WLink> <Badge>{c.type}</Badge>
            </li>
          ))}
        </ul>
      </article>
    );
  return (
    <EditContext.Provider value={edit}>
      {said && <SavedNote saved={said} onClose={() => setSaid(null)} />}
      <EntityArticle page={r.data} address={address} tab={tab} go={go} />
    </EditContext.Provider>
  );
}

function EntityArticle({
  page,
  address,
  tab,
  go,
}: {
  page: EntityPageData;
  /** The address as written (a former name stays in the address, so the page and its note stay as they are). */
  address: string;
  tab: string | null;
  go: ReturnType<typeof useGo>;
}) {
  const tabs: Tab[] = [
    ...page.documents.map((d) => ({ key: d.uid, label: d.name, scope: d.scope, routing: d.routing })),
    ...page.generated.map((g) => ({ key: g.key, label: g.label })),
  ];
  const wanted = tab
    ? (tabs.find((t) => t.key === tab) ??
      tabs.find((t) => page.documents.find((d) => d.uid === t.key)?.slug === tab))
    : undefined;
  // W5a.2: an image opens on its own page (the image, its notes and links), whatever documents it has.
  const current =
    wanted ??
    (page.type === 'image'
      ? tabs.find((t) => t.key === 'image')
      : page.stub
        ? tabs.find((t) => t.key === 'mentions')
        : tabs[0]) ??
    tabs[0]!;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const select = (t: Tab, focus = false) => {
    const doc = page.documents.find((d) => d.uid === t.key);
    go(`/w/${encodeURIComponent(address)}/${doc ? doc.slug : t.key}`);
    if (focus) refs.current[tabs.indexOf(t)]?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = tabs.length;
    const to =
      e.key === 'ArrowRight'
        ? (i + 1) % n
        : e.key === 'ArrowLeft'
          ? (i - 1 + n) % n
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : -1;
    if (to < 0) return;
    e.preventDefault();
    select(tabs[to]!, true);
  };
  const info = useReaderInfo();
  const via = page.arrival.via;
  const current_life = page.lives[0];
  return (
    <div className="entity-layout">
      <article className="entity-main">
        {via && (
          <p className="note note-info arrival" role="note" data-testid="arrival">
            {via.kind === 'former' ? `You followed a former name. ${via.words}` : via.words}
          </p>
        )}
        <header className="entity-header">
          <div className="entity-head-text">
            <p className="entity-type">
              {page.typeLabel}
              {page.stub && (
                <>
                  {' '}
                  <Badge tone="warn">stub</Badge>
                </>
              )}
            </p>
            <h1 data-testid="entity-name">
              {page.name.name}
              <Truth truth={page.name.truth} {...(page.name.reason ? { reason: page.name.reason } : {})} />
            </h1>
            {page.presentName && (
              <p className="small-text muted" data-testid="present-name">
                Known now as {page.presentName}
              </p>
            )}
            {page.otherNames.length > 0 && (
              <p className="small-text muted" data-testid="other-names">
                Also, at this date:{' '}
                {page.otherNames.map((n, i) => (
                  <span key={`${i}:${n.name}`}>
                    {i > 0 && ', '}
                    {n.name}
                    <Truth truth={n.truth} {...(n.reason ? { reason: n.reason } : {})} />
                  </span>
                ))}
              </p>
            )}
            {page.person && (
              <p className="small-text">
                A life of <WLink href={page.person.href}>{page.person.name}</WLink>
              </p>
            )}
            <Names page={page} />
            <Identity facts={page.identity} entity={page.uid} name={page.name.name} />
          </div>
          {page.portrait && (
            <figure className="portrait">
              <img src={page.portrait.src} alt={page.portrait.name} loading="lazy" />
            </figure>
          )}
        </header>

        {page.lives.length > 1 && (
          <section className="lives" aria-label="Lives" data-testid="lives">
            <h2>Lives</h2>
            <div className="lives-grid">
              {page.lives.map((l) => (
                <div key={l.uid} className={`life ${l === current_life && l.current ? 'life-current' : ''}`}>
                  <h3>
                    <WLink href={l.href}>{l.name}</WLink>
                    {l.current && <span className="muted small-text"> · the date falls in this life</span>}
                  </h3>
                  {l.names.length > 1 && (
                    <p className="small-text muted">Names: {l.names.map((n) => n.name).join(', ')}</p>
                  )}
                  <Identity facts={l.facts} entity={l.uid} name={l.name} />
                </div>
              ))}
            </div>
          </section>
        )}

        {page.stub && (
          <p className="note" data-testid="stub-note">
            {page.name.name} is a stub: no document of {page.pronouns?.possessive ?? 'its'} own yet. This page
            is made from {page.pronouns?.possessive ?? 'its'} facts and the passages that mention{' '}
            {page.pronouns?.object ?? 'it'}.
          </p>
        )}

        <div className="tabs tabs-wrap" role="tablist" aria-label={`${page.name.name}: documents and views`}>
          {tabs.map((t, i) => (
            <Fragment key={t.key}>
              {/* The generated tabs start a row of their own; each row wraps onto more lines, never sideways. */}
              {i === page.documents.length && i > 0 && <span className="tabs-break" role="presentation" />}
              <button
                ref={(el) => {
                  refs.current[i] = el;
                }}
                type="button"
                role="tab"
                id={`tab-${t.key}`}
                aria-selected={t === current}
                aria-controls="tab-panel"
                tabIndex={t === current ? 0 : -1}
                className={`tab ${t === current ? 'tab-current' : ''} ${t.routing ? 'tab-routing' : ''}`}
                onClick={() => select(t)}
                onKeyDown={(e) => onKey(e, i)}
              >
                {t.label}
              </button>
            </Fragment>
          ))}
          <AddDocument
            entity={page.uid}
            onMade={(doc) => go(`/w/${encodeURIComponent(address)}/${doc}`, { edit: doc })}
          />
        </div>
        {/* The active document's scope, in full, wrapping like body text (not inside its tab). */}
        {current.scope && current.scope.length > 0 && (
          <p className="tab-scope-line" data-testid="tab-scope">
            {current.scope.join(' · ')}
          </p>
        )}
        {current.routing && (
          <p className="muted small-text" data-testid="routing-note">
            Made from a LegendKeeper index page: routing for the old repository, not a source of facts. It
            will be retired during enrichment.
          </p>
        )}
        {page.documents.some((d) => d.uid === current.key) && (
          <DocumentMenu
            key={current.key}
            document={current.key}
            onRetired={(entity) => go(`/w/${encodeURIComponent(entity)}`)}
          />
        )}
        <section
          id="tab-panel"
          role="tabpanel"
          aria-labelledby={`tab-${current.key}`}
          className="tab-panel"
          tabIndex={0}
        >
          {current.key === 'relationships' ? (
            <RelationshipsTab uid={page.uid} />
          ) : current.key === 'timeline' ? (
            <TimelineTab uid={page.uid} name={page.name.name} address={page.address} />
          ) : current.key === 'questions' ? (
            <QuestionsTab uid={page.uid} />
          ) : current.key === 'mentions' ? (
            <MentionsTab uid={page.uid} />
          ) : current.key === 'gallery' ? (
            <Suspense fallback={<Loading />}>
              <GalleryTab uid={page.uid} />
            </Suspense>
          ) : current.key === 'image' ? (
            <Suspense fallback={<Loading />}>
              <ImageTab uid={page.uid} />
            </Suspense>
          ) : (
            <DocumentView key={current.key} uid={current.key} />
          )}
        </section>
      </article>

      <aside className="entity-side" aria-label="About it">
        {page.sidebar.belongs.length > 0 && (
          <section>
            <h2>Memberships and offices</h2>
            <ul className="plain-list">
              {page.sidebar.belongs.map((f) => (
                <li key={f.fact}>
                  <EditableFact fact={f.fact} label={`${page.name.name}’s ${f.label.toLowerCase()}`}>
                    <span className="muted small-text">{f.label}: </span>
                    <FactValue f={f} />
                  </EditableFact>
                </li>
              ))}
            </ul>
            <UndatedNote show={page.sidebar.belongs.some((f) => f.importedUndated)} />
          </section>
        )}
        {page.sidebar.containedIn.length > 0 && (
          <section>
            <h2>Within</h2>
            <ul className="plain-list">
              {page.sidebar.containedIn.map((c) => (
                <li key={c.uid}>
                  <EditableFact fact={c.fact} label={`where ${page.name.name} is`}>
                    <WLink href={c.href}>{c.name}</WLink>
                    <Truth truth={c.truth} {...(c.status ? { status: c.status } : {})} />
                  </EditableFact>
                </li>
              ))}
            </ul>
          </section>
        )}
        <MapsSection entity={page.uid} name={page.name.name} />
        {page.sidebar.facts.length > 0 && (
          <section>
            <h2>Facts</h2>
            <ul className="plain-list">
              {page.sidebar.facts.map((f) => (
                <li key={f.fact}>
                  <EditableFact fact={f.fact} label={`${page.name.name}’s ${f.label.toLowerCase()}`}>
                    <span className="muted small-text">{f.label}: </span>
                    <FactValue f={f} />
                  </EditableFact>
                </li>
              ))}
            </ul>
            <UndatedNote show={page.sidebar.facts.some((f) => f.importedUndated)} />
          </section>
        )}
        {(page.sidebar.participants?.length ?? 0) > 0 && (
          <section>
            <h2>Participants</h2>
            {page.sidebar.participants!.map((g, i) => (
              <div key={i}>
                {page.sidebar.participants!.length > 1 || g.side ? (
                  <h3 className="small-text">
                    {g.side ? (
                      g.side.href ? (
                        <WLink href={g.side.href}>{g.side.name}</WLink>
                      ) : (
                        g.side.name
                      )
                    ) : (
                      'No side given'
                    )}
                  </h3>
                ) : null}
                <ul className="plain-list">
                  {g.participants.map((p) => (
                    <li key={p.fact}>
                      <WLink href={p.href}>{p.name}</WLink>
                      {p.role && <span className="muted small-text"> · {p.role.replace(/_/g, ' ')}</span>}
                      {p.truth !== 'true' && (
                        <span className="muted small-text" title={p.reason}>
                          {' '}
                          ({p.truth})
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        )}
        {page.sidebar.links.length > 0 && (
          <section>
            <h2>Dependencies and related sources</h2>
            <ul className="plain-list">
              {page.sidebar.links.map((l, i) => (
                <li key={i}>
                  <span className="muted small-text">
                    {l.direction === 'incoming' ? `${l.rel} (from)` : l.rel}:{' '}
                  </span>
                  <WLink href={l.href}>{l.name}</WLink>
                  {l.document && l.document !== l.name && (
                    <span className="muted small-text"> · {l.document}</span>
                  )}
                  {l.link && (
                    <>
                      {' '}
                      <RemoveLink entity={page.uid} link={l.link} name={l.name} />
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {info?.writable && (
          <section data-testid="sidebar-add">
            <h2>Add</h2>
            <AddFact target={{ entity: page.uid, title: `Add a fact to ${page.name.name}` }}>
              A fact (membership, office, where it is, …)
            </AddFact>
            <AddLink entity={page.uid} />
            <AddToCollection entity={page.uid} name={page.name.name} />
            <Suspense fallback={null}>
              <AddToTimeline entity={page.uid} name={page.name.name} />
            </Suspense>
          </section>
        )}
        {page.sidebar.tags.length > 0 && (
          <section>
            <h2>Tags</h2>
            <p className="tags">
              {page.sidebar.tags.map((t) => (
                <Badge key={t}>{t}</Badge>
              ))}
            </p>
          </section>
        )}
        {page.sidebar.workstreams.length > 0 && (
          <section>
            <h2>Workstreams</h2>
            <ul className="plain-list">
              {page.sidebar.workstreams.map((w) => (
                <li key={w.uid}>{w.title}</li>
              ))}
            </ul>
          </section>
        )}
      </aside>
    </div>
  );
}

/** A wiki-level document read on its own. */
export function WikiDocumentView({ uid }: { uid: string }) {
  const r = useReadApi<{
    name: string;
    kind: string;
    folder: string;
    entityAddress: string | null;
    narrative?: {
      role: string;
      number?: number;
      dateline?: string;
      story: { uid: string; title: string } | null;
    };
    superseded?: { note: string; tools: string[] };
    entityName: string | null;
  }>(`document?uid=${encodeURIComponent(uid)}`);
  // W4f: the tab names the document's entity as of the reader's date; a document of no entity by its story or itself.
  useTabTitle(r.data ? (r.data.entityName ?? r.data.narrative?.story?.title ?? r.data.name) : undefined);
  if (r.error) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  return (
    <article>
      <p className="entity-type">
        {r.data.entityAddress ? (
          <WLink href={`/w/${r.data.entityAddress}`}>Back to its entity</WLink>
        ) : r.data.narrative?.story ? (
          <WLink href={`/w/story/${r.data.narrative.story.uid}`}>{r.data.narrative.story.title}</WLink>
        ) : (
          `${r.data.kind}${r.data.folder ? ` · ${r.data.folder}` : ''}`
        )}
      </p>
      <h1>{r.data.name}</h1>
      {r.data.superseded && (
        <p className="note" role="note" data-testid="superseded">
          Superseded: {r.data.superseded.note}
          {r.data.superseded.tools.length > 0 &&
            ` It names old tools: ${r.data.superseded.tools.join(', ')}.`}
        </p>
      )}
      <DocumentView uid={uid} showWritten={false} />
    </article>
  );
}

export { innerOf };
