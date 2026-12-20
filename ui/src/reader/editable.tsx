/**
 * W4c.2 (ADR 0123): facts edited where they are shown. When the reader's wiki is writable, a fact the page shows opens
 * its form in place (click it, or its Edit button), and each list offers "Add". The forms are their own chunk
 * (`./facts`), loaded on the first edit; reading loads none of it.
 */
import { createContext, lazy, Suspense, useContext, useState, type MouseEvent, type ReactNode } from 'react';
import type { FactTarget, Saved } from './facts';

const FactForm = lazy(() => import('./facts').then((m) => ({ default: m.FactForm })));
const RenameForm = lazy(() => import('./facts').then((m) => ({ default: m.RenameForm })));
const LinkForm = lazy(() => import('./facts').then((m) => ({ default: m.LinkForm })));
const NewDocumentForm = lazy(() => import('./facts').then((m) => ({ default: m.NewDocumentForm })));
const RetireFormLazy = lazy(() => import('./facts').then((m) => ({ default: m.RetireForm })));
const SavedNoteLazy = lazy(() => import('./facts').then((m) => ({ default: m.SavedNote })));
const RemoveLinkLazy = lazy(() => import('./facts').then((m) => ({ default: m.RemoveLinkButton })));

export type { Saved };

/** Whether the page's facts can be edited, and what to do once a form has saved. */
export interface EditState {
  writable: boolean;
  /** A form saved (the page reloads and says so) or closed (`null`). */
  saved: (s: Saved | null) => void;
  /** R2.2 (ADR 0152): reads the page again without saying anything (an import from Add). */
  refresh?: () => void;
}

export const EditContext = createContext<EditState>({ writable: false, saved: () => undefined });
export const useEdit = (): EditState => useContext(EditContext);

const opening = <span className="muted small-text">Opening the form…</span>;

/** Clicking a fact opens its form; a link inside it is still a link. */
function clickedOnText(e: MouseEvent<HTMLElement>): boolean {
  const t = e.target as HTMLElement;
  if (t.closest('a, button, input, select, textarea, label')) return false;
  const sel = window.getSelection();
  return !(sel && !sel.isCollapsed && sel.toString().trim());
}

/** A fact shown in the reader, editable in place when the wiki is writable. */
export function EditableFact({
  fact,
  children,
  nameActions = false,
  label,
}: {
  fact: string | undefined;
  children: ReactNode;
  nameActions?: boolean;
  /** What the Edit button says it edits, for a screen reader. */
  label: string;
}) {
  const { writable, saved } = useEdit();
  const [open, setOpen] = useState<false | 'edit' | 'end' | 'retract'>(false);
  if (!writable || !fact) return <>{children}</>;
  return (
    <>
      <span
        className="fact-editable"
        onClick={(e) => {
          if (clickedOnText(e)) setOpen('edit');
        }}
      >
        {children}{' '}
        <button
          type="button"
          className="link-button fact-edit"
          aria-label={`Edit ${label}`}
          aria-expanded={!!open}
          onClick={() => setOpen(open ? false : 'edit')}
        >
          Edit
        </button>
        {nameActions && !open && (
          <>
            <button
              type="button"
              className="link-button small-text"
              aria-label={'End ' + label}
              onClick={() => setOpen('end')}
            >
              End
            </button>{' '}
            <button
              type="button"
              className="link-button small-text"
              aria-label={'Retract ' + label}
              onClick={() => setOpen('retract')}
            >
              Retract
            </button>
          </>
        )}
      </span>
      {open && (
        <Suspense fallback={opening}>
          <FactForm
            action={open}
            target={{ fact }}
            onDone={(s) => {
              setOpen(false);
              saved(s);
            }}
          />
        </Suspense>
      )}
    </>
  );
}

/** "Add …": a new fact on an entity, its field chosen or given. */
export function AddFact({
  target,
  children,
  className,
}: {
  target: Extract<FactTarget, { entity: string }>;
  children: ReactNode;
  className?: string;
}) {
  const { writable, saved } = useEdit();
  const [open, setOpen] = useState(false);
  if (!writable) return null;
  return (
    <div className={`add-fact ${className ?? ''}`}>
      {!open && (
        <button type="button" className="link-button small-text" onClick={() => setOpen(true)}>
          {children}
        </button>
      )}
      {open && (
        <Suspense fallback={opening}>
          <FactForm
            target={target}
            onDone={(s) => {
              setOpen(false);
              saved(s);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

/** "A new name from a date". */
export function AddName({
  entity,
  name,
  possessive,
  across = false,
  undated = false,
}: {
  entity: string;
  name: string;
  possessive?: string;
  across?: boolean;
  /** W4g.2 (FB-055): an image's catalogue title, retitled without a date. */
  undated?: boolean;
}) {
  const { writable, saved } = useEdit();
  const [open, setOpen] = useState(false);
  if (!writable) return null;
  return open ? (
    <Suspense fallback={opening}>
      <RenameForm
        entity={entity}
        name={name}
        {...(possessive ? { possessive } : {})}
        undated={undated}
        onDone={(s) => {
          setOpen(false);
          saved(s);
        }}
      />
    </Suspense>
  ) : (
    <button type="button" className="link-button small-text" onClick={() => setOpen(true)}>
      {undated ? 'A new title' : across ? 'A new name across all lives' : 'A new name from a date'}
    </button>
  );
}

/** "Add a link" (Dependencies, Related). */
export function AddLink({ entity }: { entity: string }) {
  const { writable, saved } = useEdit();
  const [open, setOpen] = useState(false);
  if (!writable) return null;
  return open ? (
    <Suspense fallback={opening}>
      <LinkForm
        entity={entity}
        onDone={(s) => {
          setOpen(false);
          saved(s);
        }}
      />
    </Suspense>
  ) : (
    <button type="button" className="link-button small-text" onClick={() => setOpen(true)}>
      Add a link
    </button>
  );
}

/** Removes an outgoing sidebar link (one revision, revertible). */
export function RemoveLink(props: {
  entity: string;
  link: { rel: 'depends_on' | 'related'; to?: string; document?: string };
  name: string;
}) {
  const { writable, saved } = useEdit();
  const [problem, setProblem] = useState<string | null>(null);
  if (!writable) return null;
  return (
    <Suspense fallback={null}>
      <RemoveLinkLazy
        {...props}
        onDone={(s, p) => {
          if (p) setProblem(p);
          else saved(s);
        }}
      />
      {problem && (
        <span className="date-problem small-text" role="alert">
          {' '}
          {problem}
        </span>
      )}
    </Suspense>
  );
}

/** "New document" on an entity: made, then opened in the editor. */
export function AddDocument({
  entity,
  onMade,
  inAdd = false,
}: {
  entity: string;
  onMade: (document: string) => void;
  /** R2.2 (ADR 0152, part 7): in the sidebar's Add (“A document”), where the page has no tab bar. */
  inAdd?: boolean;
}) {
  const { writable, saved } = useEdit();
  const [open, setOpen] = useState(false);
  if (!writable) return null;
  return open ? (
    <Suspense fallback={opening}>
      <NewDocumentForm
        entity={entity}
        onCancel={() => setOpen(false)}
        onMade={(doc, s) => {
          setOpen(false);
          saved(s);
          onMade(doc);
        }}
      />
    </Suspense>
  ) : (
    <button
      type="button"
      className={inAdd ? 'link-button small-text' : 'tab tab-new'}
      onClick={() => setOpen(true)}
      data-testid={inAdd ? 'add-document' : 'new-document-button'}
    >
      {inAdd ? 'A document' : '+ New document'}
    </button>
  );
}

/** What the last save said, under the page's header. */
export function SavedNote({ saved, onClose }: { saved: Saved; onClose: () => void }) {
  return (
    <Suspense fallback={null}>
      <SavedNoteLazy saved={saved} onClose={onClose} />
    </Suspense>
  );
}

/**
 * W4e (ADR 0132): the document's menu, with “Retire this document”: its preview and confirmation open in place; once
 * retired, the entity's page opens without it.
 */
export function DocumentMenu({
  document: doc,
  onRetired,
}: {
  document: string;
  onRetired: (entity: string) => void;
}) {
  const { writable, saved } = useEdit();
  const [retiring, setRetiring] = useState(false);
  if (!writable) return null;
  if (retiring)
    return (
      <Suspense fallback={opening}>
        <RetireFormLazy
          document={doc}
          onCancel={() => setRetiring(false)}
          onDone={(s, entity) => {
            setRetiring(false);
            saved(s);
            onRetired(entity);
          }}
        />
      </Suspense>
    );
  return (
    <details className="doc-menu" data-testid="document-menu">
      <summary className="link-button small-text">Document ▾</summary>
      <ul className="plain-list">
        <li>
          <button
            type="button"
            className="link-button"
            onClick={() => setRetiring(true)}
            data-testid="retire-document"
          >
            Retire this document
          </button>
        </li>
      </ul>
    </details>
  );
}
