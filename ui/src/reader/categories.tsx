/**
 * R1.2 (ADR 0151; the owner's decisions of 18 December 2026): the event categories, a section of their own on the Types
 * page. They are the event type's `category` vocabulary: its values in order, each with a colour. The owner adds one
 * (a name and a colour), recolours, moves and removes them; each change is one revision on Review with Revert, sent as
 * an ordinary type change (`change_field` on event.category). A colour is shown on both themes' cards with its
 * contrast, and one that would be hard to see on either, or whose chip's text would be hard to read, is refused in
 * words before it is sent (the server refuses it too). A category events use cannot be removed.
 */
import { useState, type FormEvent } from 'react';
import { useProjectApi } from '../project';
import {
  CATEGORY_FIELD,
  checkColour,
  GRAPHIC_MIN,
  HEX,
  SURFACES,
  TEXT_MIN,
} from '../../../src/wiki/categories';

/** As much of the Types page's event type as the section reads. */
export interface EventTypeRow {
  key: string;
  /** DASH-8 (#330): the type's version, named by every change made here. */
  version: number;
  fields: {
    key: string;
    values?: string[];
    colours?: Record<string, string>;
    valueUses?: Record<string, number>;
  }[];
}

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ratio = (n: number) => `${n.toFixed(1)}:1`;

/** The section; nothing where the wiki has no event type. */
export function EventCategories({
  event,
  writable,
  onDone,
}: {
  event: EventTypeRow | undefined;
  writable: boolean;
  onDone: () => void;
}) {
  const api = useProjectApi();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  if (!event) return null;
  const field = event.fields.find((f) => f.key === CATEGORY_FIELD);
  const values = field?.values ?? [];
  const colours = field?.colours ?? {};
  const uses = field?.valueUses ?? {};
  const send = async (change: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    setNote(null);
    try {
      const r = await api.post<{ revision: string; message: string }>('/wiki/types/change', {
        operation: {
          op: 'change_field',
          type: event.key,
          field: CATEGORY_FIELD,
          version: event.version,
          ...change,
        },
      });
      setNote({ ok: true, text: `${r.message} It is on Review, where you can revert it.` });
      onDone();
      return true;
    } catch (e) {
      setNote({ ok: false, text: said(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const move = (i: number, by: -1 | 1) => {
    const order = [...values];
    const [v] = order.splice(i, 1);
    order.splice(i + by, 0, v!);
    void send({ order });
  };
  return (
    <section
      className="types-type event-categories"
      aria-labelledby="event-categories"
      data-testid="event-categories"
    >
      <h2 id="event-categories">Event categories</h2>
      <p className="muted small-text">
        An event’s category is its track on a timeline, in its colour, and agents set it from what the event
        is.{' '}
        {writable
          ? 'Each change is a revision of yours, on Review with Revert. A colour must stand out on both light and dark cards, with its chip’s text readable; one in use cannot be removed.'
          : ''}
      </p>
      {!field ? (
        <p className="note">
          The event type has no categories yet: the bridge adds them when it next starts.
        </p>
      ) : (
        <ol className="plain-list category-list">
          {values.map((v, i) => (
            <CategoryRow
              key={v}
              name={v}
              colour={colours[v] ?? null}
              uses={uses[v] ?? 0}
              first={i === 0}
              last={i === values.length - 1}
              writable={writable}
              busy={busy}
              onMove={(by) => move(i, by)}
              onColour={(c) => send({ colours: { [v]: c } })}
              onRemove={() => void send({ removeValues: [v] })}
            />
          ))}
        </ol>
      )}
      {note && (
        <p className={note.ok ? 'note' : 'note note-warn'} role={note.ok ? 'status' : 'alert'}>
          {note.text}
        </p>
      )}
      {writable && field && (
        <AddCategory
          busy={busy}
          taken={values}
          onAdd={(name, colour) => send({ addValues: [name], colours: { [name]: colour } })}
        />
      )}
    </section>
  );
}

function CategoryRow({
  name,
  colour,
  uses,
  first,
  last,
  writable,
  busy,
  onMove,
  onColour,
  onRemove,
}: {
  name: string;
  colour: string | null;
  uses: number;
  first: boolean;
  last: boolean;
  writable: boolean;
  busy: boolean;
  onMove: (by: -1 | 1) => void;
  onColour: (c: string) => Promise<boolean>;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <li className="category-row" data-testid="category-row">
      <div className="category-head">
        <strong>{name}</strong>
        <span className="muted small-text">
          {uses === 1 ? '1 event' : `${uses} events`}
          {colour ? ` · ${colour}` : ' · no colour (shown neutral)'}
        </span>
        {writable && (
          <span className="category-actions">
            <button
              type="button"
              className="small"
              disabled={busy || first}
              onClick={() => onMove(-1)}
              aria-label={`Move ${name} up`}
            >
              ↑
            </button>
            <button
              type="button"
              className="small"
              disabled={busy || last}
              onClick={() => onMove(1)}
              aria-label={`Move ${name} down`}
            >
              ↓
            </button>
            <button
              type="button"
              className="small link-button"
              onClick={() => setEditing(editing === null ? (colour ?? '#3d6fb0') : null)}
              aria-expanded={editing !== null}
            >
              Change colour
            </button>
            <button
              type="button"
              className="small link-button"
              disabled={busy || uses > 0}
              onClick={onRemove}
              aria-label={`Remove ${name}`}
              title={
                uses > 0
                  ? `In use by ${uses} event${uses === 1 ? '' : 's'}: recategorise them first`
                  : undefined
              }
            >
              Remove
            </button>
          </span>
        )}
      </div>
      {colour && <Preview name={name} colour={colour} />}
      {editing !== null && (
        <ColourForm
          label={`A colour for ${name}`}
          name={name}
          value={editing}
          onChange={setEditing}
          busy={busy}
          submit="Save the colour"
          onSubmit={async (c) => {
            if (await onColour(c)) setEditing(null);
          }}
          onCancel={() => setEditing(null)}
        />
      )}
    </li>
  );
}

/** The chip on both themes' cards, with its contrast; what is wrong with it, in words. */
export function Preview({ name, colour }: { name: string; colour: string }) {
  const c = checkColour(colour);
  return (
    <div className="category-preview" data-testid="category-preview">
      {(['light', 'dark'] as const).map((theme) => (
        <div
          key={theme}
          className={`category-card category-card-${theme}`}
          style={{ background: SURFACES[theme] }}
          aria-label={`On a ${theme} card: ${ratio(c[theme])} against the card, its text ${ratio(c.textRatio)}`}
          role="img"
        >
          <span className="category-dot" style={{ background: colour }} />
          <span className="tl-chip" style={{ background: colour, color: c.text, borderColor: colour }}>
            {name}
          </span>
          <span className="category-ratio" aria-hidden="true">
            {theme} {ratio(c[theme])}
          </span>
        </div>
      ))}
      {!c.ok && (
        <p className="note note-warn small-text" role="alert">
          {c.why}
        </p>
      )}
    </div>
  );
}

function ColourForm({
  label,
  name,
  value,
  onChange,
  busy,
  submit,
  onSubmit,
  onCancel,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (v: string) => void;
  busy: boolean;
  submit: string;
  onSubmit: (c: string) => void | Promise<void>;
  onCancel?: () => void;
}) {
  const hex = value.trim().toLowerCase();
  const valid = HEX.test(hex);
  const ok = valid && checkColour(hex).ok;
  return (
    <form
      className="types-form category-form"
      aria-label={label}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (ok) void onSubmit(hex);
      }}
    >
      <label className="field">
        <span>Colour</span>
        <span className="category-colour">
          <input
            type="color"
            value={valid ? hex : '#000000'}
            onChange={(e) => onChange(e.target.value)}
            aria-label={`${label} (picker)`}
          />
          <input
            value={value}
            onChange={(e) => onChange(e.target.value)}
            size={8}
            aria-label={`${label} (#rrggbb)`}
            pattern="#[0-9a-fA-F]{6}"
          />
        </span>
      </label>
      {valid ? (
        <Preview name={name || 'Category'} colour={hex} />
      ) : (
        <p className="muted small-text">A colour as #rrggbb.</p>
      )}
      <p className="muted small-text">
        At least {GRAPHIC_MIN}:1 against both cards, and {TEXT_MIN}:1 for the chip’s text.
      </p>
      <p>
        <button type="submit" className="small" disabled={busy || !ok}>
          {submit}
        </button>{' '}
        {onCancel && (
          <button type="button" className="small link-button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </p>
    </form>
  );
}

function AddCategory({
  busy,
  taken,
  onAdd,
}: {
  busy: boolean;
  taken: readonly string[];
  onAdd: (name: string, colour: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [colour, setColour] = useState('#3d7a8a');
  const clash = taken.some((t) => t.toLowerCase() === name.trim().toLowerCase());
  if (!open)
    return (
      <p>
        <button type="button" className="small" onClick={() => setOpen(true)}>
          Add a category
        </button>
      </p>
    );
  return (
    <div className="category-add">
      <label className="field">
        <span>Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} aria-label="The new category’s name" />
      </label>
      {clash && (
        <p className="note note-warn small-text" role="alert">
          There is already a category “{name.trim()}”.
        </p>
      )}
      <ColourForm
        label="The new category’s colour"
        name={name.trim()}
        value={colour}
        onChange={setColour}
        busy={busy || !name.trim() || clash}
        submit="Add the category"
        onSubmit={async (c) => {
          if (await onAdd(name.trim(), c)) {
            setName('');
            setOpen(false);
          }
        }}
        onCancel={() => setOpen(false)}
      />
    </div>
  );
}
