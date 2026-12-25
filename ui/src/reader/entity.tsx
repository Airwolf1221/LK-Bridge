/**
 * W4a (ADR 0119): an entity's page in the reader (design topic 4 D), as of the reader's date: its name then (earlier
 * names one click away), its type, identity facts with their truth, its portrait, its lives (the one the date falls in
 * first), a tab per document and the generated tabs, and the sidebar. Documents are shown as written.
 */
import {
  Fragment,
  lazy,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { useLiveRead, affectsDocument, affectsPage, includes, useLiveView } from './live';
import { draw, reuseParagraphHeights, OWNER_FORMS, Places, usePlace, type Place } from './place';
import { createPortal } from 'react-dom';
import { laneFromParam, type LaneSpec } from '../../../src/wiki/timeline-lanes';
import { Badge, Empty, ErrorNote, Loading, RefreshError, Part } from '../components';
import {
  FactValue,
  NoteMarker,
  Truth,
  UndatedNote,
  WLink,
  dateWords,
  innerOf,
  useGo,
  useReaderInfo,
  useReaderParams,
  useTabTitle,
  type Ambiguity,
  type EntityPageData,
  type ReaderFact,
} from './common';
import { EnrichmentHistory } from './enrichment';
import { AroundPerson, CompareLives, relationshipChange, type Relationships } from './life-relationships';
import { AddToCollection } from './collections';
import {
  cached,
  dropReaderCache,
  prefetch,
  PREFETCH_MAX_CHARS,
  seedReaderCache,
  useCachedRead,
  useReadPath,
} from './cache';
import {
  scrollToSection,
  ContentsColumn,
  ContentsDrawer,
  headerBottom,
  useActiveSection,
  useContents,
  WithContents,
} from './contents';
import { SwitchingPanel, usePanelReady, usePanelShown } from './panel';
import { SideSection, useSidebarOpen } from './side';
import { MapsSection, NewMapForm } from './maps';
import {
  DeleteDocumentDialog,
  DocumentTabMenu,
  droppedOnto,
  OwnerMenu,
  RenameDocument,
  said,
  SortAZ,
  useOrderDocuments,
  useOwnerApi,
  type OwnedDocument,
} from './owner';
import { draftsOf } from '../editor/drafts';
import { passagesInPage, sectionOf, type SectionInfo } from '../editor/sections';
import { Link, useRoute } from '../router';
import { MeasureButton } from './measure';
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
const DressTab = lazy(() => import('./dress'));
// FB-147: a person's life in chapters, its own chunk.
const LifeTab = lazy(() => import('./life'));
const GalleryTab = lazy(() => import('./gallery').then((m) => ({ default: m.GalleryTab })));
/** W5b.1 (ADR 0140): the Timeline tab drawn, and “Add to timeline”, in the timelines' own chunk. */
const EntityTimeline = lazy(() => import('./timeline').then((m) => ({ default: m.EntityTimeline })));
const AddToTimeline = lazy(() => import('./timeline').then((m) => ({ default: m.AddToTimeline })));
/** R2.2 (ADR 0152): the gallery's import, opened from Add with the entity named as what the art depicts. */
const ImportDialog = lazy(() => import('./gallery').then((m) => ({ default: m.ImportDialog })));

/** R2.2 (ADR 0152, part 7): “An image” in Add: the art import, depicting this entity (the Gallery tab need not show). */
function AddImage({ entity, name }: { entity: string; name: string }) {
  const { writable, refresh } = useEdit();
  const [open, setOpen] = useState(false);
  if (!writable) return null;
  return (
    <div className="add-fact">
      <button
        type="button"
        className="link-button small-text"
        onClick={() => setOpen(true)}
        data-testid="add-image"
      >
        An image
      </button>
      {open && (
        <Part fallback={null}>
          <ImportDialog
            depicting={{ uid: entity, name }}
            onClose={() => {
              setOpen(false);
              // The page is read again (a Gallery tab may show now).
              refresh?.();
            }}
          />
        </Part>
      )}
    </div>
  );
}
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

export function DocumentView({
  uid,
  showWritten = true,
  variant = 'document',
  startEditing = false,
  placeholder,
}: {
  uid: string;
  showWritten?: boolean;
  /**
   * R2.2 (ADR 0152, part 6): `description`: an entity's description at the top of its page, edited in place like a
   * section, with no hints around it; empty, the owner sees “Add a description” (which opens it in the editor).
   */
  variant?: 'document' | 'description';
  /** R2.2: opens straight in the editor (a description just made). */
  startEditing?: boolean;
  /** R2.2: a description's words from the page, shown while its passages are read (no “Loading” at the page's top). */
  placeholder?: string;
}) {
  const isDescription = variant === 'description';
  const { refresh } = useEdit();
  // R1.1 (ADR 0151): through the reader's cache: a document already read shows at once, with no request.
  const doc = useCachedRead<{ uid: string; name: string; scope: string[]; html: string; blocks: number }>(
    `document?uid=${encodeURIComponent(uid)}`,
  );
  const shown = usePanelShown();
  usePanelReady(doc.data !== undefined || doc.error !== undefined);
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
    writable && (query.get('edit') === uid || startEditing)
      ? { mode: 'whole', block: null, x: -1, y: -1 }
      : null,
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
  // A new description can arrive with its editor already open.
  useLayoutEffect(() => {
    if (editing && frozen === null && doc.data) setFrozen(doc.data.html);
  }, [editing, frozen, doc.data]);
  const html = frozen ?? doc.data?.html;
  const wholeOpen = editing?.mode === 'whole';
  // DASH-1: while the editor's save is on its way, live changes to the document wait for its reply; then the owner's
  // own revision is known (and skipped), and the document as saved becomes what others' changes are compared with.
  const savingRef = useRef(false);
  const adopt = useRef(false);
  const [seen, setSeen] = useState<string | null>(null);
  const live = useLiveView(
    'doc:' + uid,
    {
      match: (s) => affectsDocument(uid, doc.data?.html ?? '', s),
      refresh: doc.backgroundReload,
      blocked: () => savingRef.current,
    },
    shown,
  );
  useEffect(() => {
    if (!adopt.current || !doc.data || !editing) return;
    adopt.current = false;
    setSeen(doc.data.html);
  }, [doc.data, editing]);
  useLayoutEffect(() => {
    if (box.current && html !== undefined && !wholeOpen) draw(box.current, html, !isDescription);
  }, [html, wholeOpen, isDescription]);
  useLayoutEffect(() => {
    if (shown && box.current && doc.data && !editing) return reuseParagraphHeights(box.current, doc.data);
  }, [shown, editing, doc.data]);
  usePlace(box, uid + '|' + (asOf ?? ''), shown && !isDescription && html !== undefined && !editing);
  const changed = useMemo(() => {
    const was = seen ?? frozen;
    if (!editing || !doc.data || was === null || was === doc.data.html) return [];
    const read = (source: string) => {
      const t = document.createElement('template');
      t.innerHTML = source;
      return new Map(Array.from(t.content.querySelectorAll<HTMLElement>('[id^="b_"]'), (b) => [b.id, b]));
    };
    const before = read(was),
      now = read(doc.data.html);
    const section =
      editing.mode === 'section'
        ? (editing.info ??
          sectionOf(
            Array.from(before, ([uid, b]) => ({
              uid,
              level: /^H[1-6]$/.test(b.tagName) ? Number(b.tagName.slice(1)) : null,
            })),
            editing.clicked,
          ))
        : null;
    const ids = section?.uids ?? Array.from(new Set([...before.keys(), ...now.keys()]));
    return ids.flatMap((id) =>
      before.get(id)?.outerHTML === now.get(id)?.outerHTML
        ? []
        : [now.get(id)?.textContent || 'Passage removed.'],
    );
  }, [doc.data, editing, frozen, seen]);
  const notice = changed.length > 0 && (
    <aside className="note note-info live-conflict" role="status">
      <strong>This passage changed while you were editing</strong>
      {changed.map((text, i) => (
        <p key={i}>{text}</p>
      ))}
    </aside>
  );
  const onRevision = (revision: string) => {
    live?.saved(revision);
    adopt.current = true;
    doc.backgroundReload();
  };
  const onSaving = (on: boolean) => {
    savingRef.current = on;
  };
  useEffect(() => {
    const root = box.current;
    if (!root || !html) return;
    for (const old of root.querySelectorAll('.wiki-highlight')) old.classList.remove('wiki-highlight');
    const id = hash.replace(/^#/, '');
    if (!/^b_[0-9a-z]+$/.test(id)) return;
    const el = root.querySelector<HTMLElement>(`[id="${id}"]`);
    if (!el) return;
    el.classList.add('wiki-highlight');
    // R1.1: a document read behind the one shown scrolls to its block once it is on screen.
    if (shown && window.location.hash === hash) el.scrollIntoView?.({ block: 'center' });
  }, [html, hash, editing, shown]);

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
      if (!el.classList.contains('wiki-timeline-drawn')) el.textContent = '';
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

  if (doc.error && !doc.data) return <ErrorNote error={doc.error} onRetry={doc.reload} />;
  if (!doc.data)
    return isDescription ? (
      placeholder ? (
        <div className="wiki-prose wiki-description">
          <p>{placeholder}</p>
        </div>
      ) : null
    ) : (
      <Loading what="Loading the document…" />
    );
  const close = (saved: boolean) => {
    setEditing(null);
    setFrozen(null);
    setSeen(null);
    adopt.current = false;
    // R1.1: a save drops what the reader had kept (the document and anything showing it), then reads it afresh.
    if (saved) {
      dropReaderCache();
      doc.reload();
      // R2.2 (ADR 0152): a description saved changes the page around it (no longer a stub): read it again too.
      if (isDescription) refresh?.();
    }
    if (new URLSearchParams(window.location.search).has('edit')) {
      const q = new URLSearchParams(window.location.search);
      q.delete('edit');
      const s = q.toString();
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${s ? `?${s}` : ''}`);
    }
  };
  const whole = (block: string | null = null) => {
    setFrozen(doc.data!.html);
    setEditing({ mode: 'whole', block, x: -1, y: -1 });
  };
  if (editing?.mode === 'whole' && writable)
    return (
      <Part fallback={<Loading what="Opening the editor…" />}>
        {notice}
        <DocumentEditor
          onRevision={onRevision}
          onSaving={onSaving}
          uid={uid}
          types={info?.types ?? []}
          startAt={editing}
          onClose={close}
        />
      </Part>
    );
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest('a');
    const href = a?.getAttribute('href');
    if (a) {
      if (a.classList.contains('heading-anchor') && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        scrollToSection({ id: a.id, el: a.parentElement!, level: 1, label: '' });
        return;
      }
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
  // R2.2: an empty description is, to the owner, a way to add one; to readers, nothing.
  if (isDescription && !doc.data.html.replace(/<[^>]*>/g, '').trim())
    return writable ? (
      <p className="add-description">
        <button type="button" className="link-button" onClick={() => whole()} data-testid="add-description">
          Add a description
        </button>
      </p>
    ) : null;
  return (
    <>
      {notice}
      {showWritten && asOf && !isDescription && (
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
      {writable && !isDescription && (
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
      {doc.data.blocks === 0 && !isDescription && <Empty>This document has no passages yet.</Empty>}
      {/* The bridge renders this HTML from the wiki's schema: every text escaped, links only to safe addresses. */}
      <div
        ref={box}
        className={`wiki-prose${isDescription ? ' wiki-description' : ''}${writable ? ' wiki-prose-editable' : ''}${editing ? ' wiki-prose-around' : ''}`}
        data-testid={isDescription ? 'description-text' : 'wiki-document'}
        onClick={onClick}
        data-document={uid}
      />
      {slots.map((t, i) =>
        createPortal(
          <Part fallback={<Loading what="Drawing the timeline…" />}>
            <TimelineBlock lanes={t.lanes} from={t.from} to={t.to} title={t.title} href={t.href} />
          </Part>,
          t.el,
          `timeline-${i}`,
        ),
      )}
      {editing?.mode === 'section' &&
        writable &&
        mountAt &&
        createPortal(
          <Part fallback={<Loading what="Opening the editor…" />}>
            <DocumentEditor
              onRevision={onRevision}
              onSaving={onSaving}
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
          </Part>,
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

function NameRows({ names }: { names: EntityPageData['names'] }) {
  const ordered = names.some((n) => n.after !== undefined);
  return (
    <ul className="names-list" data-testid="names-list">
      {names.map((n, i) => (
        <li key={`${n.name}-${i}`}>
          <EditableFact nameActions fact={n.fact} label={`the name ${n.name}`}>
            {n.retrospective && <span className="muted small-text">later known as </span>}
            {n.alsoKnownAs && <span className="muted small-text">also known as </span>}
            <strong>{n.name}</strong> {n.nameKind && <Badge>{n.nameKind}</Badge>}{' '}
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
              {n.truth && <span title={n.reason}> · {n.truth}</span>}
              {n.current ? ' · current' : ordered && !n.alsoKnownAs ? ' · formerly' : ''}
            </span>
          </EditableFact>
          {n.mismatch && <p className="note note-warn">{n.mismatch}</p>}
        </li>
      ))}
    </ul>
  );
}

function Names({ page }: { page: EntityPageData }) {
  const [open, setOpen] = useState(false);
  const { writable } = useEdit();
  // R1.1 (ADR 0151): a person's page lists the open life's names too, under the life's own heading.
  const life = page.openLife;
  const [history, setHistory] = useState(false);
  const lifeNames = life?.names ?? [];
  const all = [...page.names, ...lifeNames];
  const earlier = all.filter((n) => n.name !== page.name.name || !n.current);
  // W4f (ADR 0135): spoken of with its pronouns (a person's recorded ones; they/their when none are; it/its otherwise).
  const p = page.pronouns ?? { subject: 'it', possessive: 'its', has: 'has' };
  if (!life && earlier.length === 0 && !writable) return null;
  return (
    <div className="names">
      <button type="button" className="link-button small" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open
          ? `Hide ${p.possessive} names`
          : earlier.length === 0
            ? `${capital(p.possessive)} names`
            : `Every name ${p.subject} ${p.has} had (${all.length})`}
      </button>
      {life && (
        <>
          {' '}
          ·{' '}
          <button
            type="button"
            className="link-button small"
            aria-expanded={history}
            onClick={() => setHistory(!history)}
          >
            {history ? 'Hide all lives' : 'Names across all lives'}
          </button>
        </>
      )}
      {open && (
        <>
          {life && (
            <div className="names-life" data-testid="life-names">
              <p className="small-text muted">{life.name}’s life record</p>
              <NameRows names={lifeNames} />
              {writable && <p className="muted small-text">A new name goes on this life.</p>}
              <AddName entity={life.uid} name={life.name} possessive={p.possessive} />
            </div>
          )}
          {life && <p className="small-text muted">Person record · all lives</p>}
          <NameRows names={page.names} />
          <AddName
            across={!!life}
            entity={page.uid}
            name={page.name.name}
            possessive={p.possessive}
            undated={page.type === 'image' || page.type === 'event' ? page.type : undefined}
          />
        </>
      )}
      {history && (
        <section aria-label="Names across all lives">
          {[...page.lives]
            .sort((a, b) => a.ordinal - b.ordinal)
            .map((l) => (
              <div key={l.uid}>
                <h3>
                  Life {l.ordinal} · {l.name}
                </h3>
                <NameRows names={l.history ?? []} />
              </div>
            ))}
          <h3>Person record · all lives</h3>
          <NameRows names={page.names} />
        </section>
      )}
    </div>
  );
}

// --------------------------------------------------------------------------------------------- generated tabs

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

function RelationshipsTab({ page }: { page: EntityPageData }) {
  const uid = page.uid;
  const life = page.openLife?.uid;
  const { query, path } = useRoute();
  const go = useGo();
  const around = query.get('around') === '1' && (!!page.openLife || page.type === 'character');
  const r = useCachedRead<Relationships>(`relationships?ref=${uid}`, life ? { life } : {});
  useLiveView('relationships:' + uid, {
    match: (s) => relationshipChange(s, uid, r.data, life),
    refresh: r.backgroundReload,
    blocked: () => !!document.querySelector('.fact-editor'),
  });
  usePanelReady(r.data !== undefined || r.error !== undefined);
  const edit = useTabEdit(r.reload);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  if (r.data.relationships.length === 0) return <Empty>No relationship holds at this date.</Empty>;
  return (
    <EditContext.Provider value={edit}>
      <RefreshError of={r} />
      {(page.openLife || page.type === 'character') && (
        <button
          type="button"
          className="around-toggle"
          aria-pressed={around}
          onClick={() => go(path, { ...queryBesidesDate(), around: around ? '' : '1' }, { scroll: 'keep' })}
        >
          {around ? 'Back to relationships' : 'Around this person'}
        </button>
      )}
      {around ? (
        <AroundPerson key={life} page={page} data={r.data} />
      ) : (
        <ul className="plain-list">
          {r.data.relationships.map((rel) => (
            <li key={rel.uid} className="card-lite">
              <h3>
                <WLink href={rel.href}>{rel.name}</WLink>
                <Truth truth={rel.participation} />
              </h3>
              <p className="small-text">
                {rel.participants.map((p, i) => (
                  <span key={p.fact}>
                    {i > 0 && ', '}
                    <EditableFact fact={p.fact} label={`${p.name} in ${rel.name}`}>
                      {p.uid === uid || p.uid === life ? (
                        <strong>{p.name}</strong>
                      ) : (
                        <WLink href={p.href}>{p.name}</WLink>
                      )}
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
                          quiet
                        />
                        {/* R1.1 (ADR 0151): a "possibly"'s reason behind the marker, as the sidebar's notes are. */}
                        {p.truth === 'possibly' && p.reason && (
                          <>
                            {' '}
                            <NoteMarker
                              note={`Possibly: ${p.reason}`}
                              label={`Note on the phase ${p.phase}`}
                            />
                          </>
                        )}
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
      )}
    </EditContext.Provider>
  );
}

/**
 * R1.2 (ADR 0151): the Timeline tab is the vertical list of the entity's lanes (its undated events last, where the
 * owner adds a date), with the chart a click away (`view=chart`). It replaces W4c.2's list; `view=list` still opens it.
 */
function TimelineTab({ uid, name }: { uid: string; name: string; address: string }) {
  return (
    <Part fallback={<Loading />}>
      <EntityTimeline uid={uid} name={name} />
    </Part>
  );
}

function PointHistory({ point: p }: { point: UnresolvedPoint }) {
  return (
    <span className="small-text muted">
      {[
        ['recorded', p.recordedIn],
        ['narrowed', p.narrowedIn],
        ['settled', p.settledIn],
        ['withdrawn', p.withdrawnIn],
      ].map(
        ([action, revision]) =>
          revision && (
            <span key={action}>
              {' '}
              {action} in <Link to={'/review?revision=' + revision}>{revision}</Link>
            </span>
          ),
      )}
    </span>
  );
}

interface UnresolvedPoint {
  recordedIn: string | null;
  narrowedIn?: string;
  withdrawnIn?: string;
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
  const r = useCachedRead<{
    points: UnresolvedPoint[];
    questions: { question: string; kind: string; text: string; point?: string; retired?: true }[];
  }>(`questions?ref=${uid}`);
  useLiveView('questions:' + uid, {
    match: (s) => includes(s.pages, uid),
    refresh: r.backgroundReload,
    blocked: () => !!document.querySelector('.fact-editor'),
  });
  usePanelReady(r.data !== undefined || r.error !== undefined);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const points = r.data.points ?? [];
  const open = points.filter((p) => p.state === 'open');
  const settled = points.filter((p) => p.state === 'settled');
  const withdrawn = points.filter((p) => p.state === 'withdrawn');
  const { questions } = r.data;
  if (!points.length && !questions.length)
    return <Empty>Nothing is recorded as unresolved about it, and no question about it waits for you.</Empty>;
  return (
    <div className="unresolved-tab">
      <RefreshError of={r} />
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
                <PointHistory point={p} />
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
        {withdrawn.length > 0 && (
          <details>
            <summary>Withdrawn ({withdrawn.length})</summary>
            <ul className="plain-list">
              {withdrawn.map((p) => (
                <li key={p.point} className="card-lite muted">
                  {p.text} ({p.point})<PointHistory point={p} />
                </li>
              ))}
            </ul>
          </details>
        )}
        {settled.length > 0 && (
          <details>
            <summary>Settled ({settled.length})</summary>
            <ul className="plain-list">
              {settled.map((p) => (
                <li key={p.point} className="card-lite muted">
                  {p.text} <Badge tone="ok">settled</Badge>
                  {p.settlement ? <> {p.settlement}</> : null} <span className="small-text">({p.point})</span>
                  <PointHistory point={p} />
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
  const r = useCachedRead<Mentions>(`mentions?ref=${uid}&limit=${limit}`);
  useLiveView('mentions:' + uid, {
    match: (s) => includes(s.pages, uid) || includes(s.mentions, uid),
    refresh: r.backgroundReload,
    blocked: () => !!document.querySelector('.fact-editor'),
  });
  usePanelReady(r.data !== undefined || r.error !== undefined);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  if (r.data.total === 0) return <Empty>No passage elsewhere mentions it yet.</Empty>;
  return (
    <>
      <RefreshError of={r} />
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

interface HolderEntry {
  fact: string;
  uid: string;
  name: string;
  href: string;
  type: string;
  life?: { uid: string; name: string };
  current: boolean;
  truth: string;
  reason?: string;
  status?: string;
  start: string | null;
  end: string | null;
  holders?: { current: HolderEntry[]; former: HolderEntry[] };
}
interface HolderSectionData {
  key: string;
  label: string;
  total: number;
  currentTotal: number;
  offset: number;
  entries: HolderEntry[];
}
interface Holders {
  sections: HolderSectionData[];
}

/** FB-135: one holder or member: the person (a life named), linked, with the fact's dates and how sure it is. */
function HolderLine({ e }: { e: HolderEntry }) {
  const dates = dateWords(e.start, e.end);
  return (
    <>
      <WLink href={e.href}>{e.name}</WLink>
      {e.life && e.life.name !== e.name && <span className="muted"> ({e.life.name})</span>}
      {dates && <span className="muted small-text"> {dates}</span>}
      {e.current && (
        <Truth
          truth={e.truth}
          {...(e.reason ? { reason: e.reason } : {})}
          {...(e.status ? { status: e.status } : {})}
        />
      )}
    </>
  );
}

/** FB-135: a list of entries, those holding at the date first, then the earlier ones folded under “Former”. */
function HolderList({
  entries,
  label,
  formerTotal,
}: {
  entries: HolderEntry[];
  label: string;
  formerTotal: number;
}) {
  const now = entries.filter((e) => e.current);
  const before = entries.filter((e) => !e.current);
  const item = (e: HolderEntry) => (
    <li key={e.fact}>
      <HolderLine e={e} />
      {e.holders && (e.holders.current.length > 0 || e.holders.former.length > 0) && (
        <div className="small-text">
          {e.holders.current.length > 0 ? (
            <ul className="plain-list">
              {e.holders.current.map((h) => (
                <li key={h.fact}>
                  <HolderLine e={h} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No holder at this date.</p>
          )}
          {e.holders.former.length > 0 && (
            <details>
              <summary>Former holders ({e.holders.former.length})</summary>
              <ul className="plain-list">
                {e.holders.former.map((h) => (
                  <li key={h.fact}>
                    <HolderLine e={h} />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </li>
  );
  return (
    <>
      {now.length > 0 ? (
        <ul className="plain-list">{now.map(item)}</ul>
      ) : (
        <p className="muted small-text">None at this date.</p>
      )}
      {before.length > 0 && (
        <details data-testid={`holders-former-${label}`}>
          <summary>Former ({Math.max(formerTotal, before.length)})</summary>
          <ul className="plain-list">{before.map(item)}</ul>
        </details>
      )}
    </>
  );
}

/** FB-135 (the owner's decision 6): entries a “Show more” adds (the server's `HOLDERS_PAGE`). */
const HOLDERS_PAGE = 50;

/**
 * FB-135: a section, its first page from the tab's read; “Show more” reads the next page alone (`offset` past the
 * entries loaded, 50 at a time) and appends it, so a section of any size keeps loading (the server caps one read).
 */
function HolderSection({ uid, first }: { uid: string; first: HolderSectionData }) {
  const [extra, setExtra] = useState<HolderEntry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  // A fresh first page (the page changed) starts the section again.
  useEffect(() => {
    setExtra([]);
    setNext(null);
  }, [first]);
  const more = useCachedRead<Holders>(
    next === null ? null : `holders?ref=${uid}&section=${first.key}&offset=${next}&limit=${HOLDERS_PAGE}`,
  );
  useEffect(() => {
    if (next === null || !more.data || more.loading) return;
    const got = more.data.sections[0];
    if (got && got.offset !== next) return;
    setExtra((xs) => {
      const seen = new Set([...first.entries, ...xs].map((e) => e.fact));
      return [...xs, ...(got?.entries ?? []).filter((e) => !seen.has(e.fact))];
    });
    setNext(null);
  }, [next, more.data, more.loading, first]);
  const entries = [...first.entries, ...extra];
  return (
    <section className="card-lite" data-testid={`holders-${first.key}`}>
      <h3>
        {first.label} <span className="muted small-text">({first.total})</span>
      </h3>
      <HolderList entries={entries} label={first.key} formerTotal={first.total - first.currentTotal} />
      {more.error && <ErrorNote error={more.error} onRetry={more.reload} />}
      {entries.length < first.total && (
        <button
          type="button"
          className="small"
          disabled={next !== null}
          onClick={() => setNext(entries.length)}
        >
          Show more
        </button>
      )}
    </section>
  );
}

/**
 * FB-135 (the owner's decisions of 22 December 2026): Holders and members, the reverse of other pages' facts: one
 * section per reverse label (Holders, Members, Sworn to it…), those holding at the reader's date first, the rest under
 * Former; an office in Offices with its holders.
 */
export function HoldersTab({ uid }: { uid: string }) {
  const r = useCachedRead<Holders>(`holders?ref=${uid}`);
  useLiveView('holders:' + uid, {
    match: (s) => includes(s.pages, uid) || s.types !== undefined,
    refresh: r.backgroundReload,
  });
  usePanelReady(r.data !== undefined || r.error !== undefined);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  if (r.data.sections.length === 0) return <Empty>No other page names it as a holder or member yet.</Empty>;
  return (
    <div data-testid="holders">
      <RefreshError of={r} />
      {r.data.sections.map((s) => (
        <HolderSection key={s.key} uid={uid} first={s} />
      ))}
    </div>
  );
}

// --------------------------------------------------------------------------------------------- the page

type Tab = {
  key: string;
  label: string;
  scope?: string[];
  routing?: boolean;
  life?: boolean;
  /** R2.1 (ADR 0152): a document's tab: what the owner's controls need. */
  doc?: OwnedDocument;
};

/** The generated tabs that say when they are ready (the rest show at once, with their own loading line). */
const WAITING_TABS = new Set(['life', 'relationships', 'questions', 'mentions', 'holders']);

/** The address's query, but for the date (the reader carries that itself), to keep across a rewrite. */
function queryBesidesDate(): Record<string, string> {
  const q = new URLSearchParams(window.location.search);
  q.delete('asOf');
  return Object.fromEntries(q);
}

interface EntityRoute {
  address: string;
  tab: string | null;
}

/** A navigation starts a fresh page. A live correction of this entity's own
 * address keeps the mounted document, its measured heights and its editors. */
export function EntityView(props: EntityRoute) {
  const [route, setRoute] = useState({ address: props.address, key: 0 });
  if (route.address !== props.address) {
    setRoute({ address: props.address, key: route.key + 1 });
    return null;
  }
  return (
    <EntityAtAddress
      key={route.key}
      {...props}
      renamed={(address) => setRoute({ address, key: route.key })}
    />
  );
}

function EntityAtAddress({ address, tab, renamed }: EntityRoute & { renamed: (address: string) => void }) {
  const { query } = useRoute();
  const life = query.get('life');
  // R1.1 (ADR 0151): read through the reader's cache: a life already read switches at once; otherwise the page shown
  // stays (dimmed) until the life arrives. The header, tabs and sidebar stay mounted either way.
  const r = useCachedRead<EntityPageData | Ambiguity>(
    `entity?ref=${encodeURIComponent(address)}`,
    life ? { life } : {},
  );
  // W4f (ADR 0135): the tab names the entity as of the reader's date (never the open document).
  useTabTitle(r.data ? ('ambiguous' in r.data ? r.data.ambiguous.ref : r.data.name.name) : undefined);
  const go = useGo();
  const info = useReaderInfo();
  const pathOf = useReadPath();
  const [said, setSaid] = useState<Saved | null>(null);
  const reload = r.reload;
  const page = r.data && !('ambiguous' in r.data) ? r.data : null;
  const places = useRef(new Map<string, Place>());
  const [gone, setGone] = useState<{ into: string | null; revision: string | undefined } | null>(null);
  const live = useLiveView('entity:' + address, {
    match: (s) => !page || affectsPage(page, s),
    blocked: () =>
      !!document.querySelector(
        `.entity-layout :is(${OWNER_FORMS},.owner-dialog,[draggable="true"]:active,[role="tablist"]:hover,.life-switcher:hover,.entity-side:hover,.tab-dragged)`,
      ),
    refresh: (change) => {
      const ids = change?.scope?.gone;
      const removed = ids && ids !== 'many' ? ids.find(([id]) => id === page?.uid) : undefined;
      if (removed) {
        setGone({ into: removed[1], revision: change?.revision });
        return;
      }
      setGone(null);
      r.backgroundReload();
    },
  });
  const previous = useRef(page);
  useEffect(() => {
    const old = previous.current;
    previous.current = page;
    if (!page || !old || old.uid !== page.uid || old.address === page.address || r.stale) return;
    const canonical = pathOf('entity?ref=' + encodeURIComponent(page.address), life ? { life } : {});
    if (canonical) seedReaderCache(canonical, { ...page, arrival: { uid: page.uid } });
    go(
      '/w/' + encodeURIComponent(page.address) + (tab ? '/' + encodeURIComponent(tab) : '') + location.hash,
      queryBesidesDate(),
      { replace: true, scroll: 'keep' },
    );
    renamed(page.address);
  }, [page, life, tab, r.stale, pathOf, go, renamed]);
  // W4c.2: a save reloads the page and says what it made; a closed form changes nothing. R1.1: and drops what the
  // reader had kept (any of it may show what changed).
  const edit = useMemo(
    () => ({
      writable: info?.writable === true,
      saved: (s: Saved | null) => {
        if (!s) return;
        live?.saved(s.revision);
        setSaid(s);
        dropReaderCache();
        reload();
      },
      // R2.2: read the page again, saying nothing (after an import from Add).
      refresh: () => {
        dropReaderCache();
        reload();
      },
    }),
    [info?.writable, reload, live],
  );
  // R1.1: a life's own address opens its person's page on that life: the address is rewritten (replaced, so Back
  // skips it), and the answer kept for the person's address, so nothing is read twice.
  const toPerson = page && !r.stale && page.arrival.life ? page : null;
  useEffect(() => {
    if (!toPerson) return;
    const lifeAddress = toPerson.openLife?.address ?? toPerson.arrival.life!;
    const canonical = pathOf(`entity?ref=${encodeURIComponent(toPerson.address)}`, { life: lifeAddress });
    if (canonical) seedReaderCache(canonical, { ...toPerson, arrival: { uid: toPerson.uid } });
    const hash = window.location.hash;
    go(
      `/w/${encodeURIComponent(toPerson.address)}${tab ? `/${encodeURIComponent(tab)}` : ''}${hash}`,
      { ...queryBesidesDate(), life: lifeAddress },
      { scroll: 'keep', replace: true },
    );
  }, [toPerson, tab, go, pathOf]);
  if (r.error && !r.data) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data || toPerson) return <Loading />;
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
    <Places.Provider value={places.current}>
      <EditContext.Provider value={edit}>
        {gone && (
          <p className="note note-info" role="status">
            {gone.into ? (
              <>
                This page was merged. <WLink href={'/w/' + gone.into}>Open the surviving page</WLink>
              </>
            ) : (
              <>
                This page was deleted.{' '}
                <Link to={'/review?revision=' + gone.revision}>View revision and Revert</Link>
              </>
            )}
          </p>
        )}
        {said && <SavedNote saved={said} onClose={() => setSaid(null)} />}
        {r.error && <ErrorNote error={r.error} onRetry={r.reload} />}
        {!gone && <EntityArticle page={r.data} address={address} tab={tab} go={go} stale={r.stale} />}
      </EditContext.Provider>
    </Places.Provider>
  );
}

const Lightbox = lazy(() => import('./gallery').then((m) => ({ default: m.Lightbox })));
const DeleteEntityDialog = lazy(() =>
  import('./owner-dialogs').then((m) => ({ default: m.DeleteEntityDialog })),
);
/** FB-140 (ADR 0162): an image is deleted for good through the bin, never by the entity's own Delete. */
const DeleteImagesDialog = lazy(() => import('./gallery').then((m) => ({ default: m.DeleteImagesDialog })));

/**
 * R2.1 (ADR 0152, part 1): the header's portrait is a link to the full-size file: a click opens the viewer; a
 * middle-click, a Ctrl- or ⌘-click or "Open link in new tab" opens the image as uploaded.
 */
function Portrait({ portrait: p }: { portrait: NonNullable<EntityPageData['portrait']> }) {
  const [open, setOpen] = useState(false);
  return (
    <figure className="portrait">
      <a
        href={p.src}
        aria-label={`View ${p.name}`}
        data-testid="portrait-link"
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        <img src={p.large} alt={p.name} loading="lazy" />
      </a>
      {open && (
        <Part fallback={null}>
          <Lightbox
            images={[
              {
                uid: p.uid,
                name: p.name,
                href: p.href,
                src: p.src,
                thumb: p.large,
                large: p.large,
                width: 0,
                height: 0,
                authority: 'approved_reference',
                life: null,
                outfits: [],
                periods: [],
                applies: true,
              },
            ]}
            index={0}
            onIndex={() => undefined}
            onClose={() => setOpen(false)}
          />
        </Part>
      )}
    </figure>
  );
}

/**
 * R1.1 (ADR 0151): switching never jumps to the page's top. With the tab bar on screen, nothing scrolls; once it has
 * scrolled off, the page scrolls just enough to put it at the top (under the sticky header).
 */
function keepTabBarInView(bar: HTMLElement | null): void {
  if (!bar) return;
  const line = headerBottom();
  const top = bar.getBoundingClientRect().top;
  if (top < line) window.scrollBy?.(0, top - line - 8);
}

/** R1.1 (ADR 0151): a person's lives, above the document tabs: each by its name and dates; the open one pressed. */
function LifeSwitcher({
  page,
  onSwitch,
  compare,
  onCompare,
}: {
  compare: boolean;
  onCompare: () => void;
  page: EntityPageData;
  onSwitch: (life: EntityPageData['lives'][number]) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const open = page.openLife?.uid;
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = page.lives.length;
    const to =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? (i + 1) % n
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? (i - 1 + n) % n
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : -1;
    if (to < 0) return;
    e.preventDefault();
    refs.current[to]?.focus();
  };
  return (
    <div className="life-switcher-wrap">
      <div className="life-switcher" role="group" aria-label="Lives" data-testid="lives">
        <span className="life-switcher-label muted small-text">Lives</span>
        {page.lives.map((l, i) => (
          <button
            key={l.uid}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            className={`life-choice${l.uid === open ? ' life-choice-on' : ''}`}
            aria-pressed={l.uid === open}
            onClick={() => l.uid !== open && onSwitch(l)}
            onKeyDown={(e) => onKey(e, i)}
            data-testid="life-choice"
          >
            <span className="life-name">{l.name}</span>
            {l.dates && <span className="life-dates">{l.dates}</span>}
            {l.current && <span className="life-now">the date falls in this life</span>}
          </button>
        ))}
      </div>
      <button type="button" className="compare-toggle" aria-expanded={compare} onClick={onCompare}>
        Compare lives
      </button>
    </div>
  );
}

/**
 * R2.2 (ADR 0152, part 6): the descriptions at the top of the page, where the stub notice was: the person's, with the
 * open life's beneath it. Each is edited in place like a section; readers see only those with words, and the owner sees
 * “Add a description” where there is none.
 */
function Descriptions({ page }: { page: EntityPageData }) {
  const { writable } = useEdit();
  const shown = (page.descriptions ?? []).filter((d) => d.text || writable);
  if (!shown.length) return null;
  return (
    <div className="entity-descriptions" data-testid="descriptions">
      {shown.map((d) => (
        <DescriptionOf key={d.entity} d={d} />
      ))}
    </div>
  );
}

function DescriptionOf({ d }: { d: NonNullable<EntityPageData['descriptions']>[number] }) {
  const api = useOwnerApi();
  const { writable } = useEdit();
  const [made, setMade] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const document = d.document ?? made;
  const label = d.life ? `Description of the life ${d.name}` : `Description of ${d.name}`;
  if (!document) {
    if (!writable) return null;
    const make = async () => {
      setBusy(true);
      setProblem(null);
      try {
        // Made (or found) without reloading the page: it opens straight in the editor where it stands.
        const r = await api.post<{ document: string }>('description', { entity: d.entity });
        setMade(r.document);
      } catch (e) {
        setProblem(said(e));
      } finally {
        setBusy(false);
      }
    };
    return (
      <p className="add-description" data-testid="description-missing">
        <button
          type="button"
          className="link-button"
          onClick={() => void make()}
          disabled={busy}
          data-testid="add-description"
        >
          {d.life ? `Add a description of this life (${d.name})` : 'Add a description'}
        </button>
        {problem && (
          <span className="date-problem" role="alert">
            {' '}
            {problem}
          </span>
        )}
      </p>
    );
  }
  return (
    <section
      className={`entity-description${d.life ? ' entity-description-life' : ''}`}
      aria-label={label}
      data-testid="description"
    >
      {d.life && <p className="small-text muted entity-description-whose">This life: {d.name}</p>}
      <DocumentView
        uid={document}
        showWritten={false}
        variant="description"
        startEditing={made !== null}
        placeholder={d.text}
      />
    </section>
  );
}

function EntityArticle({
  page,
  address,
  tab,
  go,
  stale,
}: {
  page: EntityPageData;
  /** The address as written (a former name stays in the address, so the page and its note stay as they are). */
  address: string;
  tab: string | null;
  go: ReturnType<typeof useGo>;
  /** The previous life's page, still shown while the life switched to is read. */
  stale: boolean;
}) {
  const { query, path } = useRoute();
  const compare = query.get('compare') === 'lives' && page.lives.length > 1;
  const tabs: Tab[] = [
    ...page.documents.map((d) => ({
      key: d.uid,
      label: d.name,
      scope: d.scope,
      routing: d.routing,
      ...(d.life ? { life: true } : {}),
      doc: { uid: d.uid, name: d.name, chars: d.chars, version: d.version, entity: d.entity },
    })),
    ...page.generated.map((g) => ({ key: g.key, label: g.label })),
  ];
  // R2.1 (ADR 0152): a document is also found by a name it had before (its old address keeps working after a rename).
  const formerly = tab
    ? page.documents.find((d) => d.formerSlugs.includes(tab) && d.slug !== tab)
    : undefined;
  const wanted = tab
    ? (tabs.find((t) => t.key === tab) ??
      tabs.find((t) => page.documents.find((d) => d.uid === t.key)?.slug === tab) ??
      (formerly ? tabs.find((t) => t.key === formerly.uid) : undefined))
    : undefined;
  // W5a.2: an image opens on its own page (the image, its notes and links), whatever documents it has.
  const current =
    wanted ??
    (page.type === 'image'
      ? tabs.find((t) => t.key === 'image')
      : page.stub
        ? tabs.find((t) => t.key === 'mentions')
        : undefined) ??
    // FB-147: the Life tab is never the one a page opens on (unless it is the page's only tab).
    tabs.find((t) => t.key !== 'life') ??
    tabs[0];
  // R2.2 (ADR 0152, part 7): a page with one tab's worth shows it as a headed section; with none, only its header,
  // description and sidebar.
  const single = tabs.length === 1;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const tabBar = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const lifeQuery = query.get('life');
  const carry = lifeQuery ? { life: lifeQuery } : {};
  const slugOf = (t: Tab) => page.documents.find((d) => d.uid === t.key)?.slug ?? t.key;
  // R1.1 (ADR 0151): a tab switches in place: the address changes (Back returns to the previous one), the page does
  // not jump.
  const select = (t: Tab, focus = false) => {
    window.dispatchEvent(new window.Event('wiki-leave'));
    keepTabBarInView(tabBar.current);
    go(`/w/${encodeURIComponent(address)}/${slugOf(t)}`, carry, { scroll: 'keep' });
    if (focus) refs.current[tabs.indexOf(t)]?.focus();
  };
  const switchLife = (l: EntityPageData['lives'][number]) => {
    window.dispatchEvent(new window.Event('wiki-leave'));
    keepTabBarInView(tabBar.current);
    go(
      `/w/${encodeURIComponent(address)}${tab ? `/${encodeURIComponent(tab)}` : ''}`,
      { life: l.address, ...(tab === 'relationships' && query.has('around') ? { around: '1' } : {}) },
      {
        scroll: 'keep',
      },
    );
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
  const via = page.arrival.via;

  // R2.1 (ADR 0152): an old address (a document's earlier name) is rewritten to its present one, replacing the entry.
  const renamedTo = formerly && !page.documents.some((d) => d.slug === tab) ? formerly.slug : null;
  useEffect(() => {
    if (!renamedTo || stale) return;
    go(`/w/${encodeURIComponent(address)}/${renamedTo}${window.location.hash}`, carry, {
      scroll: 'keep',
      replace: true,
    });
  }, [renamedTo, stale]);

  // R2.1 (ADR 0152, parts 2 and 3): the owner's controls on the tabs.
  const { writable } = useEdit();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<OwnedDocument | null>(null);
  const [dragged, setDraggedState] = useState<string | null>(null);
  // Read by dragover and drop, which can come before React draws the drag's start.
  const draggedRef = useRef<string | null>(null);
  const setDragged = (k: string | null) => {
    draggedRef.current = k;
    setDraggedState(k);
  };
  const [startingMap, setStartingMap] = useState(false);
  const [deletingEntity, setDeletingEntity] = useState(false);
  const order = useOrderDocuments();
  const groupOf = (entity: string): OwnedDocument[] =>
    tabs.filter((t) => t.doc?.entity === entity).map((t) => t.doc!);
  const manualGroups = Object.entries(page.documentOrder)
    .filter(([e, o]) => o === 'manual' && groupOf(e).length > 0)
    .map(([e]) => e);
  const sortLabel = (entity: string) =>
    manualGroups.length < 2
      ? 'Sort A–Z'
      : entity === page.openLife?.uid
        ? `Sort ${page.openLife.name}’s documents A–Z`
        : `Sort ${page.name.name}’s documents A–Z`;

  // R1.1: once the open view has drawn, the page's other documents (then its other lives) are read quietly, a couple
  // at a time, so most switches are instant. Documents over the limit load when opened.
  const pathOf = useReadPath();
  const [drawn, setDrawn] = useState(false);
  const onShown = useCallback(() => setDrawn(true), []);
  // Reconnecting rebuilds the project's path function. Key the prefetch by the resulting address
  // so a fresh epoch cannot read hidden documents again.
  const prefetchKey = pathOf('entity?ref=' + page.uid, { life: page.openLife?.uid ?? '' });
  useEffect(() => {
    if (!drawn || stale || !prefetchKey) return;
    const t = setTimeout(() => {
      const paths: (string | null)[] = [];
      // The page as the address will name it when the open life is chosen again.
      if (page.openLife && !lifeQuery) seedReaderCacheFrom(pathOf, page, page.openLife.address);
      for (const d of page.documents)
        if (d.uid !== current?.key && d.chars <= PREFETCH_MAX_CHARS)
          paths.push(pathOf(`document?uid=${encodeURIComponent(d.uid)}`));
      for (const l of page.lives)
        if (l.uid !== page.openLife?.uid)
          paths.push(pathOf(`entity?ref=${encodeURIComponent(address)}`, { life: l.address }));
      prefetch(paths.filter((p): p is string => p !== null));
    }, 150);
    return () => clearTimeout(t);
    // Once for each page, life and date drawn.
  }, [drawn, stale, prefetchKey]);

  const contents = useContents(panel, current?.key ?? '');
  const active = useActiveSection(contents);
  const [sideOpen, setSideOpen] = useSidebarOpen();

  return (
    <div
      className={`entity-layout${sideOpen ? '' : ' entity-layout-side-closed'}${stale ? ' entity-stale' : ''}`}
      aria-busy={stale || undefined}
    >
      <ContentsColumn entries={contents} active={active} />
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
            <div className="heading-name">
              <h1
                dir="auto"
                data-testid="entity-name"
                tabIndex={page.nameSource ? 0 : undefined}
                aria-describedby={page.nameSource ? 'name-source' : undefined}
              >
                {page.name.name}
                <Truth truth={page.name.truth} {...(page.name.reason ? { reason: page.name.reason } : {})} />
              </h1>
              {page.nameSource && (
                <>
                  <span role="tooltip" id="name-source">
                    {page.nameSource.record},{' '}
                    {dateWords(page.nameSource.start, page.nameSource.end) || 'undated'}
                  </span>
                  <EditableFact
                    key={page.nameSource.fact}
                    fact={page.nameSource.fact}
                    label={'the displayed name ' + page.name.name}
                  >
                    {null}
                  </EditableFact>
                </>
              )}
            </div>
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
            {/* UI-3: an event's own page starts or finishes measuring the time to another event. */}
            {page.type === 'event' && (
              <p className="entity-measure">
                <MeasureButton
                  event={{
                    uid: page.uid,
                    name: page.name.name,
                    href: `/ui/w/${encodeURIComponent(page.address)}`,
                  }}
                />
              </p>
            )}
          </div>
          {page.portrait && <Portrait portrait={page.portrait} />}
          {writable && !page.person && (
            <OwnerMenu
              label={`Options for ${page.name.name}`}
              className="entity-owner"
              testid="entity-menu"
              items={[
                {
                  label: page.type === 'image' ? 'Delete for good…' : 'Delete…',
                  danger: true,
                  onChoose: () => setDeletingEntity(true),
                  testid: 'entity-delete',
                },
              ]}
            />
          )}
        </header>
        {page.missingMap && (
          <section className="note">
            <h2>No map yet</h2>
            {writable &&
              (startingMap ? (
                <Part fallback={null}>
                  <NewMapForm
                    key={page.uid}
                    map={page.uid}
                    portrait={page.portrait?.chosen ? page.portrait : null}
                    onCancel={() => setStartingMap(false)}
                  />
                </Part>
              ) : (
                <button type="button" onClick={() => setStartingMap(true)}>
                  Start map
                </button>
              ))}
          </section>
        )}
        {deletingEntity && page.type === 'image' && (
          <Part fallback={null}>
            <DeleteImagesDialog
              images={[page.uid]}
              onClose={() => setDeletingEntity(false)}
              leave="/w/gallery?view=bin"
            />
          </Part>
        )}
        {deletingEntity && page.type !== 'image' && (
          <Part fallback={null}>
            <DeleteEntityDialog
              entity={page.uid}
              name={page.name.name}
              onClose={() => setDeletingEntity(false)}
              onDeleted={() => go('/w/browse')}
            />
          </Part>
        )}

        {/* R2.2 (ADR 0152): the descriptions stand where the stub notice was (which is gone). */}
        <div hidden={compare}>
          <Descriptions page={page} />
          {!page.person && <EnrichmentHistory key={page.uid} entity={page.uid} />}
        </div>

        {page.lives.length > 1 && (
          <LifeSwitcher
            page={page}
            onSwitch={switchLife}
            compare={compare}
            onCompare={() =>
              go(path, { ...queryBesidesDate(), compare: compare ? '' : 'lives' }, { scroll: 'keep' })
            }
          />
        )}
        {compare && <CompareLives uid={page.uid} />}

        {/* R2.2 (ADR 0152, part 7): one tab's worth is a headed section, with no tab bar. */}
        {single && current && (
          <div className="single-section-head">
            <h2 id={`tab-${current.key}`} data-testid="single-section">
              {current.label}
            </h2>
            {current.doc && renaming !== current.key && (
              <DocumentTabMenu
                doc={current.doc}
                group={groupOf(current.doc.entity)}
                onRename={() => setRenaming(current.key)}
                onDelete={() => setDeleting(current.doc!)}
                onMove={() => undefined}
              />
            )}
            {renaming === current.key && current.doc && (
              <RenameDocument doc={current.doc} onDone={() => setRenaming(null)} />
            )}
          </div>
        )}
        {!single && current && (
          <div
            ref={tabBar}
            className="tabs tabs-wrap"
            role="tablist"
            aria-label={`${page.name.name}: documents and views`}
          >
            {tabs.map((t, i) => (
              <Fragment key={t.key}>
                {/* The generated tabs start a row of their own; each row wraps onto more lines, never sideways. */}
                {i === page.documents.length && i > 0 && <span className="tabs-break" role="presentation" />}
                {renaming === t.key && t.doc ? (
                  <RenameDocument
                    doc={t.doc}
                    onDone={() => {
                      setRenaming(null);
                      refs.current[i]?.focus();
                    }}
                  />
                ) : (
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
                    className={`tab ${t === current ? 'tab-current' : ''} ${t.routing ? 'tab-routing' : ''} ${t.life ? 'tab-life' : ''}${dragged === t.key ? ' tab-dragged' : ''}`}
                    onClick={() => select(t)}
                    onKeyDown={(e) => onKey(e, i)}
                    // R2.1 (ADR 0152, part 3): the owner drags a document's tab among its entity's documents.
                    draggable={writable && t.doc ? true : undefined}
                    onDragStart={
                      writable && t.doc
                        ? (e) => {
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/plain', t.doc!.name);
                            setDragged(t.key);
                          }
                        : undefined
                    }
                    onDragEnd={writable && t.doc ? () => setDragged(null) : undefined}
                    onDragOver={
                      writable && t.doc
                        ? (e) => {
                            const from = tabs.find((x) => x.key === draggedRef.current)?.doc;
                            if (from && from.entity === t.doc!.entity && from.uid !== t.key)
                              e.preventDefault();
                          }
                        : undefined
                    }
                    onDrop={
                      writable && t.doc
                        ? (e) => {
                            e.preventDefault();
                            const from = tabs.find((x) => x.key === draggedRef.current)?.doc;
                            setDragged(null);
                            if (!from || from.entity !== t.doc!.entity) return;
                            const next = droppedOnto(groupOf(from.entity), from.uid, t.key);
                            if (next) void order.save(from.entity, next);
                          }
                        : undefined
                    }
                    data-testid={t.doc ? 'document-tab' : undefined}
                  >
                    {t.label}
                  </button>
                )}
                {t === current && t.doc && renaming !== t.key && (
                  <DocumentTabMenu
                    doc={t.doc}
                    group={groupOf(t.doc.entity)}
                    onRename={() => setRenaming(t.key)}
                    onDelete={() => setDeleting(t.doc!)}
                    onMove={(next) => {
                      void order.save(t.doc!.entity, next).then(() => refs.current[i]?.focus());
                    }}
                  />
                )}
              </Fragment>
            ))}
            <AddDocument
              entity={page.uid}
              onMade={(doc) => go(`/w/${encodeURIComponent(address)}/${doc}`, { ...carry, edit: doc })}
            />
          </div>
        )}
        {writable && (manualGroups.length > 0 || order.problem) && (
          <p className="row small-text tab-order-line" data-testid="tab-order-line">
            {manualGroups.length > 0 && <span className="muted">Arranged by hand.</span>}
            {manualGroups.map((e) => (
              <SortAZ
                key={e}
                entity={e}
                label={sortLabel(e)}
                onSort={(x) => void order.save(x, 'automatic')}
              />
            ))}
            {order.problem && (
              <span className="date-problem" role="alert">
                {order.problem}
              </span>
            )}
          </p>
        )}
        {deleting && (
          <DeleteDocumentDialog
            doc={deleting}
            onClose={() => setDeleting(null)}
            onDeleted={(entity) => go(`/w/${encodeURIComponent(entity)}`, carry)}
          />
        )}
        {current && (
          <>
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
            <ContentsDrawer entries={contents} active={active} />
            <section
              ref={panel}
              id="tab-panel"
              role={single ? 'region' : 'tabpanel'}
              aria-labelledby={`tab-${current.key}`}
              className="tab-panel"
              tabIndex={0}
            >
              <SwitchingPanel
                panelKey={current.key}
                waits={WAITING_TABS.has(current.key) || page.documents.some((d) => d.uid === current.key)}
                onShown={onShown}
              >
                {current.key === 'life' ? (
                  <Part fallback={<Loading />}>
                    <LifeTab page={page} />
                  </Part>
                ) : current.key === 'relationships' ? (
                  <RelationshipsTab page={page} />
                ) : current.key === 'timeline' ? (
                  <TimelineTab uid={page.uid} name={page.name.name} address={page.address} />
                ) : current.key === 'questions' ? (
                  <QuestionsTab uid={page.uid} />
                ) : current.key === 'mentions' ? (
                  <MentionsTab uid={page.uid} />
                ) : current.key === 'holders' ? (
                  <HoldersTab uid={page.uid} />
                ) : current.key === 'dress' ? (
                  <Part fallback={<Loading />}>
                    <DressTab key={page.uid} uid={page.uid} />
                  </Part>
                ) : current.key === 'gallery' ? (
                  <Part fallback={<Loading />}>
                    <GalleryTab uid={page.uid} />
                  </Part>
                ) : current.key === 'image' ? (
                  <Part fallback={<Loading />}>
                    <ImageTab uid={page.uid} />
                  </Part>
                ) : (
                  <DocumentView uid={current.key} />
                )}
              </SwitchingPanel>
            </section>
          </>
        )}
      </article>

      <Sidebar
        page={page}
        open={sideOpen}
        setOpen={setSideOpen}
        // R2.2 (ADR 0152, part 7): with no tab bar, “+ New document” is “A document” in Add.
        newDocument={
          single || !current
            ? (doc) => go(`/w/${encodeURIComponent(address)}/${doc}`, { ...carry, edit: doc })
            : null
        }
      />
    </div>
  );
}

/** Seeds the cache with the page as the address names it once its open life is chosen (`?life=`). */
function seedReaderCacheFrom(
  pathOf: ReturnType<typeof useReadPath>,
  page: EntityPageData,
  life: string,
): void {
  const p = pathOf(`entity?ref=${encodeURIComponent(page.address)}`, { life });
  if (p && cached(p) === undefined) seedReaderCache(p, { ...page, arrival: { uid: page.uid } });
}

/**
 * R1.1 (ADR 0151): the sidebar, quieter: facts show their value, link and dates (notes behind a marker), and every
 * section folds with a count in its heading, remembered per browser, the first two open by default. The whole sidebar
 * folds away too, giving the document the width.
 */
function EntityTags({ entity, tags }: { entity: string; tags: readonly string[] }) {
  const { writable, saved } = useEdit();
  const api = useOwnerApi();
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const change = async (tag: string, remove: boolean) => {
    setBusy(true);
    setProblem('');
    try {
      const result = await api.post<Saved>('tag', { entity, tag, remove });
      if (!remove) setValue('');
      saved(result);
    } catch (e) {
      setProblem(said(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="tags">
        {tags.map((t) => (
          <Badge key={t}>
            {t}
            {writable && (
              <button
                type="button"
                disabled={busy}
                className="link-button"
                aria-label={`Remove tag ${t}`}
                onClick={() => void change(t, true)}
              >
                {' '}
                ×
              </button>
            )}
          </Badge>
        ))}
      </div>
      {writable && (
        <form
          className="tag-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim() && !busy) void change(value, false);
          }}
        >
          <input
            aria-label="Tag name"
            placeholder="Tag name"
            value={value}
            disabled={busy}
            onChange={(e) => setValue(e.target.value)}
          />
          <button type="submit" className="small" disabled={!value.trim() || busy}>
            Add tag
          </button>
        </form>
      )}
      {problem && <p role="alert">{problem}</p>}
    </>
  );
}
function Sidebar({
  page,
  open,
  setOpen,
  newDocument,
}: {
  page: EntityPageData;
  open: boolean;
  setOpen: (v: boolean) => void;
  /** R2.2: Add offers “A document” (the page has no tab bar), opening the new one with this. */
  newDocument: ((doc: string) => void) | null;
}) {
  const info = useReaderInfo();
  const name = page.name.name;
  if (!open)
    return (
      <aside className="entity-side entity-side-closed" aria-label="About it">
        <button
          type="button"
          className="small link-button side-fold"
          aria-expanded={false}
          onClick={() => setOpen(true)}
          data-testid="sidebar-show"
        >
          Show the sidebar
        </button>
      </aside>
    );
  const deps = page.sidebar.links.filter((l) => l.rel === 'Depends on');
  const related = page.sidebar.links.filter((l) => l.rel !== 'Depends on' && l.rel !== 'Followed by');
  const following = page.sidebar.links.filter((l) => l.rel === 'Followed by');
  const linkRows = (ls: typeof page.sidebar.links) => (
    <ul className="plain-list side-rows">
      {ls.map((l, i) => (
        <li key={i}>
          {l.direction === 'incoming' && l.rel !== 'Followed by' && (
            <span className="muted small-text">(from) </span>
          )}
          <WLink href={l.href}>{l.name}</WLink>
          {l.document && l.document !== l.name && <span className="muted small-text"> · {l.document}</span>}
          {l.link && (
            <>
              {' '}
              <RemoveLink entity={page.uid} link={l.link} name={l.name} />
            </>
          )}
        </li>
      ))}
    </ul>
  );
  const factRows = (facts: readonly ReaderFact[]) => (
    <ul className="plain-list side-rows">
      {facts.map((f) => (
        <li key={f.fact}>
          <EditableFact fact={f.fact} label={`${name}’s ${f.label.toLowerCase()}`}>
            <span className="muted small-text">{f.label}: </span>
            <FactValue f={f} />
          </EditableFact>
        </li>
      ))}
    </ul>
  );
  // The sections present, in order; the first two start open.
  const sections: { id: string; title: string; count?: number; body: ReactNode }[] = [];
  if (page.sidebar.belongs.length)
    sections.push({
      id: 'belongs',
      title: 'Memberships and offices',
      count: page.sidebar.belongs.length,
      body: (
        <>
          {factRows(page.sidebar.belongs)}
          <UndatedNote show={page.sidebar.belongs.some((f) => f.importedUndated)} />
        </>
      ),
    });
  if (page.sidebar.containedIn.length)
    sections.push({
      id: 'within',
      title: 'Within',
      count: page.sidebar.containedIn.length,
      body: (
        <ul className="plain-list side-rows">
          {page.sidebar.containedIn.map((c) => (
            <li key={c.uid}>
              <EditableFact fact={c.fact} label={`where ${name} is`}>
                <WLink href={c.href}>{c.name}</WLink>
                <Truth truth={c.truth} {...(c.status ? { status: c.status } : {})} />
              </EditableFact>
            </li>
          ))}
        </ul>
      ),
    });
  const mapsAt = sections.length;
  const after: typeof sections = [];
  if (page.sidebar.facts.length)
    after.push({
      id: 'facts',
      title: 'Facts',
      count: page.sidebar.facts.length,
      body: (
        <>
          {factRows(page.sidebar.facts)}
          <UndatedNote show={page.sidebar.facts.some((f) => f.importedUndated)} />
        </>
      ),
    });
  const participants = page.sidebar.participants ?? [];
  if (participants.length)
    after.push({
      id: 'participants',
      title: 'Participants',
      count: participants.reduce((n, g) => n + g.participants.length, 0),
      body: participants.map((g, i) => (
        <div key={i}>
          {participants.length > 1 || g.side ? (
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
          <ul className="plain-list side-rows">
            {g.participants.map((p) => (
              <li key={p.fact}>
                <WLink href={p.href}>{p.name}</WLink>
                {p.role && <span className="muted small-text"> · {p.role.replace(/_/g, ' ')}</span>}
                {p.truth !== 'true' && (
                  <Truth truth={p.truth} {...(p.reason ? { reason: p.reason } : {})} quiet />
                )}
              </li>
            ))}
          </ul>
        </div>
      )),
    });
  if (deps.length)
    after.push({ id: 'dependencies', title: 'Dependencies', count: deps.length, body: linkRows(deps) });
  if (following.length)
    after.push({ id: 'following', title: 'Followed by', count: following.length, body: linkRows(following) });
  if (related.length)
    after.push({ id: 'related', title: 'Related sources', count: related.length, body: linkRows(related) });
  if (info?.writable)
    after.push({
      id: 'add',
      title: 'Add',
      body: (
        <div className="side-add" data-testid="sidebar-add">
          <AddFact target={{ entity: page.uid, title: `Add a fact to ${name}` }}>
            A fact (membership, office, where it is, …)
          </AddFact>
          {page.openLife && (
            <AddFact
              target={{ entity: page.openLife.uid, title: `Add a fact to the life ${page.openLife.name}` }}
            >
              A fact of this life ({page.openLife.name})
            </AddFact>
          )}
          <AddLink entity={page.uid} />
          <AddToCollection entity={page.uid} name={name} />
          <Part fallback={null}>
            <AddToTimeline entity={page.uid} name={name} />
          </Part>
          {/* R2.2 (ADR 0152, part 7): what a hidden tab would have offered stays here. */}
          <AddImage entity={page.uid} name={name} />
          {newDocument && <AddDocument entity={page.uid} onMade={newDocument} inAdd />}
        </div>
      ),
    });
  if (page.sidebar.tags.length || info?.writable)
    after.push({
      id: 'tags',
      title: 'Tags',
      count: page.sidebar.tags.length,
      body: <EntityTags key={page.uid} entity={page.uid} tags={page.sidebar.tags} />,
    });
  if (page.sidebar.workstreams.length)
    after.push({
      id: 'workstreams',
      title: 'Workstreams',
      count: page.sidebar.workstreams.length,
      body: (
        <ul className="plain-list side-rows">
          {page.sidebar.workstreams.map((w) => (
            <li key={w.uid}>{w.title}</li>
          ))}
        </ul>
      ),
    });
  const section = (s: (typeof sections)[number], index: number) => (
    <SideSection
      key={s.id}
      id={s.id}
      title={s.title}
      {...(s.count !== undefined ? { count: s.count } : {})}
      index={index}
    >
      {s.body}
    </SideSection>
  );
  return (
    <aside className="entity-side" aria-label="About it" data-testid="entity-side">
      <div className="side-top">
        <button
          type="button"
          className="small link-button side-fold"
          aria-expanded={true}
          onClick={() => setOpen(false)}
          data-testid="sidebar-hide"
        >
          Hide the sidebar
        </button>
      </div>
      {sections.map((s, i) => section(s, i))}
      <MapsSection entity={page.uid} name={name} index={mapsAt} />
      {after.map((s, i) => section(s, mapsAt + i))}
    </aside>
  );
}

/** A wiki-level document read on its own. */
export function WikiDocumentView({ uid }: { uid: string }) {
  const r = useLiveRead<{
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
  }>(`document?uid=${encodeURIComponent(uid)}`, (s) => includes(s.tabs, uid));
  // W4f: the tab names the document's entity as of the reader's date; a document of no entity by its story or itself.
  useTabTitle(r.data ? (r.data.entityName ?? r.data.narrative?.story?.title ?? r.data.name) : undefined);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  // R1.1 (ADR 0151): its contents beside it.
  return (
    <WithContents contentsKey={uid}>
      <RefreshError of={r} />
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
        <h1 dir="auto">{r.data.name}</h1>
        {r.data.superseded && (
          <p className="note" role="note" data-testid="superseded">
            Superseded: {r.data.superseded.note}
            {r.data.superseded.tools.length > 0 &&
              ` It names old tools: ${r.data.superseded.tools.join(', ')}.`}
          </p>
        )}
        <DocumentView uid={uid} showWritten={false} />
      </article>
    </WithContents>
  );
}

export { innerOf };
