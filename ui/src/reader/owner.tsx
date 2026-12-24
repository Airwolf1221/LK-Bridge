/**
 * R2.1 (ADR 0152): the owner's controls in the reader. Shown only on a writable page (as the editor's are); a read-only
 * connection sees none of them. Every change is one owner revision on Wiki review, made with the version the page was
 * read at, undone by Revert.
 *
 * - `OwnerMenu`: a ⋯ button opening a menu (`role="menu"`): arrow keys, Home and End move; Enter or Space chooses;
 *   Escape or Tab closes it and returns focus to the button. Right-click stays the browser's.
 * - `Dialog`: a modal that holds focus while open (Tab and Shift-Tab cycle inside it) and returns it on close; Escape
 *   closes it.
 * - `DocumentTabMenu`: on the open document's tab: Rename, Delete…, Move left, Move right.
 * - `RenameDocument`: the tab's name edited in place (Enter saves, Escape cancels).
 * - `SortAZ`: shown beside the tabs only while an entity's order is manual; returns it to automatic order.
 */
import {
  lazy,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Part } from '../components';
import { useProjectApi } from '../project';
import { useEdit, type Saved } from './editable';

const RetireForm = lazy(() => import('./facts').then((m) => ({ default: m.RetireForm })));

export const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The owner's edit API (`/wiki/edit/…`). */
export function useOwnerApi() {
  const api = useProjectApi();
  return {
    get: <T,>(p: string) => api.get<T>(`/wiki/edit/${p}`),
    post: <T,>(p: string, body: unknown) => api.post<T>(`/wiki/edit/${p}`, body),
  };
}

// --------------------------------------------------------------------------------------------- the menu

export interface MenuItem {
  readonly label: string;
  readonly onChoose: () => void;
  readonly disabled?: boolean;
  readonly danger?: boolean;
  readonly testid?: string;
}

export function OwnerMenu({
  label,
  items,
  className = '',
  testid,
}: {
  /** What the button says to a screen reader ("Options for Character Core"). */
  label: string;
  items: readonly MenuItem[];
  className?: string;
  testid?: string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  const enabled = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);
  const focusAt = (i: number) => refs.current[i]?.focus();
  useLayoutEffect(() => {
    if (open && enabled.length) focusAt(enabled[0]!);
    // Only when it opens.
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target as Node;
      if (!button.current?.parentElement?.contains(t)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const close = (focus = true) => {
    setOpen(false);
    if (focus) button.current?.focus();
  };
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = enabled.indexOf(refs.current.indexOf(document.activeElement as HTMLButtonElement));
    const n = enabled.length;
    let to = -1;
    if (e.key === 'ArrowDown') to = (at + 1) % n;
    else if (e.key === 'ArrowUp') to = (at - 1 + n) % n;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = n - 1;
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    } else if (e.key === 'Tab') {
      close(false);
      return;
    }
    if (to < 0 || !n) return;
    e.preventDefault();
    focusAt(enabled[to]!);
  };
  return (
    <span className={`owner-menu ${className}`}>
      <button
        ref={button}
        type="button"
        className="owner-menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        title={label}
        data-testid={testid}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        ⋯
      </button>
      {open && (
        <div id={id} role="menu" aria-label={label} className="owner-menu-list" onKeyDown={onMenuKey}>
          {items.map((it, i) => (
            <button
              key={it.label}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={it.disabled}
              aria-disabled={it.disabled}
              className={it.danger ? 'owner-menu-danger' : ''}
              data-testid={it.testid}
              onClick={() => {
                // Focus back on the ⋯ button first, so a dialog the item opens returns it there when it closes.
                close();
                it.onChoose();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

// --------------------------------------------------------------------------------------------- the dialog

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Dialog({
  label,
  onClose,
  children,
  testid,
  wide = false,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  testid?: string;
  wide?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const onKey = useHeldFocus(box, onClose);
  return (
    <div
      className="owner-dialog-scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={box}
        className={`owner-dialog${wide ? ' owner-dialog-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={onKey}
        data-testid={testid}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * A dialog's focus: it moves into the box when it opens and goes back where it was when it closes; Tab stays inside;
 * Escape closes. Returns the box's keydown handler. R2.2: the gallery's import dialog holds focus with it too.
 */
export function useHeldFocus(box: RefObject<HTMLElement | null>, onClose: () => void) {
  const back = useRef<Element | null>(null);
  useEffect(() => {
    back.current = document.activeElement;
    const first = box.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box.current)?.focus();
    return () => {
      const b = back.current as HTMLElement | null;
      if (b && b.isConnected) b.focus();
    };
  }, []);
  return (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const all = [...(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    if (!all.length) return;
    const first = all[0]!;
    const last = all[all.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
}

// --------------------------------------------------------------------------------------------- documents

export interface OwnedDocument {
  readonly uid: string;
  readonly name: string;
  readonly chars: number;
  readonly version: number;
  /** The entity whose order it follows (the open life's, or the page's own). */
  readonly entity: string;
}

/** The order of `group` with `uid` moved by `by` places (−1 left, +1 right), or null when it cannot move. */
export function movedBy(group: readonly OwnedDocument[], uid: string, by: -1 | 1): OwnedDocument[] | null {
  const i = group.findIndex((d) => d.uid === uid);
  const j = i + by;
  if (i < 0 || j < 0 || j >= group.length) return null;
  const out = [...group];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** The order of `group` with `uid` dropped onto `onto` (before it when moving left, after it when moving right). */
export function droppedOnto(
  group: readonly OwnedDocument[],
  uid: string,
  onto: string,
): OwnedDocument[] | null {
  const from = group.findIndex((d) => d.uid === uid);
  const to = group.findIndex((d) => d.uid === onto);
  if (from < 0 || to < 0 || from === to) return null;
  const out = [...group];
  const [moved] = out.splice(from, 1);
  out.splice(to, 0, moved!);
  return out;
}

/** Saves an entity's documents in the order given (manual). */
export function useOrderDocuments() {
  const api = useOwnerApi();
  const { saved } = useEdit();
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (entity: string, order: readonly OwnedDocument[] | 'automatic') => {
    setProblem(null);
    try {
      const r = await api.post<Saved>(
        'documents/order',
        order === 'automatic'
          ? { entity, automatic: true }
          : { entity, documents: order.map((d) => ({ uid: d.uid, version: d.version })) },
      );
      saved(r);
    } catch (e) {
      setProblem(said(e));
    }
  };
  return { save, problem, clear: () => setProblem(null) };
}

/** The open document tab's menu: Rename, Delete…, Move left, Move right. */
export function DocumentTabMenu({
  doc,
  group,
  onRename,
  onDelete,
  onMove,
}: {
  doc: OwnedDocument;
  /** The documents it is ordered among (its entity's). */
  group: readonly OwnedDocument[];
  onRename: () => void;
  onDelete: () => void;
  onMove: (order: OwnedDocument[]) => void;
}) {
  const { writable } = useEdit();
  if (!writable) return null;
  const left = movedBy(group, doc.uid, -1);
  const right = movedBy(group, doc.uid, 1);
  return (
    <OwnerMenu
      label={`Options for ${doc.name}`}
      className="tab-owner-menu"
      testid="document-tab-menu"
      items={[
        { label: 'Rename', onChoose: onRename, testid: 'document-rename' },
        { label: 'Delete…', onChoose: onDelete, danger: true, testid: 'document-delete' },
        {
          label: 'Move left',
          onChoose: () => left && onMove(left),
          disabled: !left,
          testid: 'document-move-left',
        },
        {
          label: 'Move right',
          onChoose: () => right && onMove(right),
          disabled: !right,
          testid: 'document-move-right',
        },
      ]}
    />
  );
}

/** The open tab's name, edited in place: Enter saves, Escape cancels. */
export function RenameDocument({
  doc,
  onDone,
}: {
  doc: OwnedDocument;
  /** Closed: with the new name once saved, or null when cancelled. */
  onDone: (name: string | null) => void;
}) {
  const api = useOwnerApi();
  const { saved } = useEdit();
  const [name, setName] = useState(doc.name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n || n === doc.name) return onDone(null);
    setBusy(true);
    try {
      const r = await api.post<Saved & { name: string }>('document/rename', {
        document: doc.uid,
        version: doc.version,
        name: n,
      });
      onDone(r.name);
      saved(r);
    } catch (err) {
      setProblem(said(err));
      setBusy(false);
    }
  };
  const problemId = useId();
  return (
    <form
      className="tab-rename"
      onSubmit={(e) => void submit(e)}
      data-testid="rename-document-form"
      aria-label={`Rename ${doc.name}`}
    >
      <input
        ref={input}
        value={name}
        maxLength={200}
        aria-label="The document’s name"
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? problemId : undefined}
        disabled={busy}
        onChange={(e) => {
          setName(e.target.value);
          setProblem(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onDone(null);
          }
        }}
        data-testid="rename-document-input"
      />
      <button type="submit" disabled={busy}>
        {busy ? 'Saving…' : 'Save'}
      </button>
      <button type="button" onClick={() => onDone(null)} disabled={busy}>
        Cancel
      </button>
      {problem && (
        <span id={problemId} className="date-problem small-text" role="alert">
          {problem}
        </span>
      )}
    </form>
  );
}

/** Delete…: the document's name and size, what links into it, then one revision retiring it (Revert restores it). */
export function DeleteDocumentDialog({
  doc,
  onClose,
  onDeleted,
}: {
  doc: OwnedDocument;
  onClose: () => void;
  onDeleted: (entity: string) => void;
}) {
  const { saved } = useEdit();
  return (
    <Dialog label={`Delete ${doc.name}`} onClose={onClose} testid="delete-document-dialog">
      <Part fallback={<p className="muted small-text">Opening…</p>}>
        <RetireForm
          document={doc.uid}
          asDelete={{ name: doc.name, chars: doc.chars, version: doc.version }}
          onCancel={onClose}
          onDone={(s, entity) => {
            onClose();
            saved(s);
            onDeleted(entity);
          }}
        />
      </Part>
    </Dialog>
  );
}

/** Sort A–Z: shown only while the entity's order is manual. */
export function SortAZ({
  entity,
  label,
  onSort,
}: {
  entity: string;
  label?: string;
  onSort: (entity: string) => void;
}) {
  const { writable } = useEdit();
  if (!writable) return null;
  return (
    <button
      type="button"
      className="link-button small-text sort-az"
      onClick={() => onSort(entity)}
      data-testid="sort-az"
      title="Return to automatic order: a Core document first, then A–Z"
    >
      {label ?? 'Sort A–Z'}
    </button>
  );
}
