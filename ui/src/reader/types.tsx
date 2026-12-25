/**
 * W4f (ADR 0135): the reader's Types page, at `/w/types`. Every type of the wiki with its fields, and the counts of the
 * entities and facts using each. Where the wiki is writable the owner changes them in place: add a type, add a field
 * (one at a time), reword a label or a type's or field's line for agents, add vocabulary values, let an entity field
 * name more types, remove a field, convert a text field to entities (W4g.2: a preview first, every value mapped), and
 * write a type's enrichment checklist (E1, ADR 0146: up to 1,200 characters; agents read it with the type's fields), and
 * (FB-135, #261) name, change or take away the heading an entity field's facts are listed under on the page they name.
 * FB-145: adding a field, editing one or the type asks, with a tick box off by default, whether every finished page of
 * the type is to be enriched again for it (showing how many); unticked, nothing comes due but for the checklist's words.
 * Each change is one revision by the owner, on Review with Revert. A change that would
 * take away what facts use is refused in words, with the counts; a type change never deletes facts.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '../api';
import { ErrorNote, Loading, RefreshError } from '../components';
import { useLiveRead } from './live';
import { useProjectApi } from '../project';
import { useTabTitle, WLink } from './common';
import { EventCategories } from './categories';
import { useChanged, useUnsaved } from '../unsaved';

type Kind = 'text' | 'entity' | 'date' | 'number' | 'vocabulary' | 'recurring';
const KINDS: readonly Kind[] = ['text', 'entity', 'date', 'number', 'vocabulary', 'recurring'];

interface FieldRow {
  key: string;
  label: string;
  kind: Kind;
  values?: string[];
  types?: string[];
  level?: 'person' | 'life' | 'either';
  single: boolean;
  /** W4g (ADR 0138): it holds for the subject's whole life. */
  lifelong: boolean;
  about?: string;
  /** FB-135 (#261): an entity field's heading on the page it names; absent: not listed there. */
  inverse?: string;
  facts: number;
  entities: number;
  common: boolean;
}

interface TypeRow {
  key: string;
  /** DASH-8 (#330): the type's version, named by every change made here (refused once it has changed since). */
  version: number;
  label: string;
  about?: string;
  /** E1 (ADR 0146): the owner's enrichment checklist. */
  checklist?: string;
  lives: boolean;
  lifecycle: string[];
  entities: number;
  /** FB-145: its finished pages, which the tick box “Enrich every … again” makes due. */
  enriched: number;
  fields: FieldRow[];
}

interface TypesData {
  types: TypeRow[];
  writable: boolean;
}

/** E1 (ADR 0146): the longest a checklist may be (src/wiki/types.ts, CHECKLIST_MAX). */
const CHECKLIST_MAX = 1200;

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const list = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** FB-135 (src/wiki/types.ts): the longest a heading on the page a field names may be. */
const INVERSE_MAX = 80;
const HEADING = 'Heading on the page it names';

/** The Add a type form with nothing in it. */
const NO_TYPE = { key: '', label: '', about: '', lives: false };

/** DASH-2: a form changed and not saved asks before the owner leaves. */
function useAskBeforeLeaving(value: unknown, what: string): void {
  const { changed } = useChanged(value);
  useUnsaved(changed ? `${what} is not saved. Leave anyway?` : null);
}

/** DASH-8 (#330): what a type holds now, as a refused change (`CONFLICT`) says it. */
export interface TypeNow {
  version: number;
  label: string;
  about?: string;
  lifecycle: string[];
  checklist: string;
}

const typeNow = (e: unknown): TypeNow | null => {
  if (!(e instanceof ApiError) || e.code !== 'CONFLICT') return null;
  const d = e.extra.details as Partial<TypeNow> | undefined;
  return d && typeof d.version === 'number' && typeof d.checklist === 'string' ? (d as TypeNow) : null;
};

/**
 * Posts one type change; says back what happened, or why it was refused. DASH-8 (#330): every change but a new type's
 * names the type's version it was made from (`version`, the page's when the form opened); one made since refuses it,
 * and `now` holds what the type says now (the page is read again too).
 */
function useTypeChange(onDone: () => void, version?: number) {
  const api = useProjectApi();
  const [busy, setBusy] = useState(false);
  const [said_, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState<TypeNow | null>(null);
  const send = async (operation: Record<string, unknown>, from = version): Promise<boolean> => {
    setBusy(true);
    setSaid(null);
    try {
      const r = await api.post<{ revision: string; message: string }>('/wiki/types/change', {
        operation:
          operation.op !== 'add_type' && from !== undefined ? { ...operation, version: from } : operation,
      });
      setSaid({ ok: true, text: r.message });
      setNow(null);
      onDone();
      return true;
    } catch (e) {
      setSaid({ ok: false, text: said(e) });
      const n = typeNow(e);
      setNow(n);
      if (n) onDone();
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, said: said_, send, now, clear: () => setNow(null) };
}

function Said({ said: s }: { said: { ok: boolean; text: string } | null }) {
  if (!s) return null;
  return (
    <p className={s.ok ? 'note' : 'note note-warn'} role={s.ok ? 'status' : 'alert'}>
      {s.text}
    </p>
  );
}

/**
 * FB-145: off by default. A new field, new values, a reworded label or line, or a new stage makes no finished page due
 * by itself (the checklist's own words still do); ticked, every page of the type is enriched again for this change.
 */
function EnrichAgain({
  type: t,
  checked,
  onChange,
}: {
  type: TypeRow;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> Enrich every{' '}
      {t.label.toLowerCase()} again for this{' '}
      <span className="muted">
        (
        {t.enriched
          ? `${t.enriched.toLocaleString('en-GB')} finished ${t.enriched === 1 ? 'page' : 'pages'} made due`
          : 'no finished pages yet'}
        )
      </span>
    </label>
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function TypesPage() {
  const r = useLiveRead<TypesData>(
    'types',
    (s) => !!s.types,
    () => !!document.querySelector('.types-page .types-form'),
  );
  useTabTitle('Types');
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const { types, writable } = r.data;
  return (
    <article className="types-page">
      <RefreshError of={r} />
      <h1>Types</h1>
      <p className="muted">
        Every type of the wiki, its fields, and what uses each.{' '}
        {writable
          ? 'Each change is a revision of yours, on Review with Revert. A change that would take away what facts use is refused, with the counts; a type change never deletes facts.'
          : 'The wiki is not writable here, so the types cannot be changed.'}
      </p>
      {writable && <AddType onDone={r.reload} />}
      {/* R1.2 (ADR 0151): the event categories, a section of their own (categories.tsx). */}
      <EventCategories event={types.find((t) => t.key === 'event')} writable={writable} onDone={r.reload} />
      {types.map((t) => (
        <TypeSection key={t.key} type={t} writable={writable} onDone={r.reload} />
      ))}
    </article>
  );
}

function AddType({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const c = useTypeChange(onDone);
  const [v, setV] = useState(NO_TYPE);
  // DASH-2: an open form with nothing typed in it never asks; the comparison is with the empty form.
  useAskBeforeLeaving(open ? v : NO_TYPE, 'The new type');
  if (!open)
    return (
      <p>
        <button type="button" onClick={() => setOpen(true)}>
          Add a type
        </button>
        <Said said={c.said} />
      </p>
    );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await c.send({
      op: 'add_type',
      key: v.key.trim(),
      label: v.label.trim(),
      about: v.about.trim(),
      ...(v.lives ? { lives: true } : {}),
    });
    if (ok) {
      setOpen(false);
      setV(NO_TYPE);
    }
  };
  return (
    <form className="types-form" aria-label="Add a type" onSubmit={(e) => void submit(e)}>
      <Labelled label="Key (lower case, e.g. vessel_class)">
        <input value={v.key} onChange={(e) => setV({ ...v, key: e.target.value })} required />
      </Labelled>
      <Labelled label="Label">
        <input value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} required />
      </Labelled>
      <Labelled label="A line for agents: what it is">
        <input value={v.about} onChange={(e) => setV({ ...v, about: e.target.value })} required />
      </Labelled>
      <label className="check">
        <input type="checkbox" checked={v.lives} onChange={(e) => setV({ ...v, lives: e.target.checked })} />{' '}
        Its entities are persons with lives
      </label>
      <p>
        <button type="submit" disabled={c.busy}>
          Add the type
        </button>{' '}
        <button type="button" className="link-button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </p>
      <Said said={c.said} />
    </form>
  );
}

function TypeSection({
  type: t,
  writable,
  onDone,
}: {
  type: TypeRow;
  writable: boolean;
  onDone: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [listing, setListing] = useState(false);
  const c = useTypeChange(onDone, t.version);
  return (
    <section className="types-type" aria-labelledby={`type-${t.key}`}>
      <h2 id={`type-${t.key}`}>
        {t.label} <code className="muted">{t.key}</code>
      </h2>
      <p className="muted">
        {plural(t.entities, 'entity', 'entities')}
        {t.entities > 0 && t.key !== 'incarnation' && (
          <>
            {' '}
            ·{' '}
            <WLink href="/w/browse" extra={{ type: t.key }}>
              View enrichment
            </WLink>
          </>
        )}
        {t.lives ? ' · persons with lives' : ''}
        {t.lifecycle.length ? ` · stages: ${t.lifecycle.join(', ')}` : ''}
      </p>
      {t.about && <p>{t.about}</p>}
      {t.checklist ? (
        <details className="types-checklist">
          <summary>Enrichment checklist</summary>
          <p className="types-checklist-text">{t.checklist}</p>
        </details>
      ) : (
        <p className="muted">No enrichment checklist: agents enriching one work from its fields alone.</p>
      )}
      {writable && !editing && (
        <p>
          <button type="button" className="link-button" onClick={() => setEditing(true)}>
            Edit the type
          </button>
          {' · '}
          <button type="button" className="link-button" onClick={() => setListing(true)}>
            {t.checklist ? 'Edit the checklist' : 'Write a checklist'}
          </button>
          {' · '}
          <button type="button" className="link-button" onClick={() => setAdding(true)}>
            Add a field
          </button>
        </p>
      )}
      {editing && <EditType type={t} change={c} onClose={() => setEditing(false)} />}
      {listing && <EditChecklist type={t} change={c} onClose={() => setListing(false)} />}
      {adding && <AddField type={t} change={c} onClose={() => setAdding(false)} />}
      <Said said={c.said} />
      <table className="types-fields">
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Holds</th>
            {t.lives && <th scope="col">Of</th>}
            <th scope="col">Used by</th>
            {writable && <th scope="col">Change</th>}
          </tr>
        </thead>
        <tbody>
          {t.fields.map((f) => (
            <FieldLine key={f.key} type={t} field={f} writable={writable} onDone={onDone} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function EditType({
  type: t,
  change: c,
  onClose,
}: {
  type: TypeRow;
  change: ReturnType<typeof useTypeChange>;
  onClose: () => void;
}) {
  const [v, setV] = useState({ label: t.label, about: t.about ?? '', stages: '', again: false });
  useAskBeforeLeaving(v, `The change to ${t.label}`);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const stages = list(v.stages);
    const ok = await c.send({
      op: 'change_type',
      type: t.key,
      ...(v.label.trim() !== t.label ? { label: v.label.trim() } : {}),
      ...(v.about.trim() && v.about.trim() !== (t.about ?? '') ? { about: v.about.trim() } : {}),
      ...(stages.length ? { addLifecycle: stages } : {}),
      ...(v.again ? { enrichAgain: true } : {}),
    });
    if (ok) onClose();
  };
  return (
    <form className="types-form" aria-label={`Edit the type ${t.label}`} onSubmit={(e) => void submit(e)}>
      <Labelled label="Label">
        <input value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} required />
      </Labelled>
      <Labelled label="A line for agents">
        <input value={v.about} onChange={(e) => setV({ ...v, about: e.target.value })} />
      </Labelled>
      <Labelled label="Add stages (commas)">
        <input value={v.stages} onChange={(e) => setV({ ...v, stages: e.target.value })} />
      </Labelled>
      <EnrichAgain type={t} checked={v.again} onChange={(again) => setV({ ...v, again })} />
      <p>
        <button type="submit" disabled={c.busy}>
          Save
        </button>{' '}
        <button type="button" className="link-button" onClick={onClose}>
          Cancel
        </button>
      </p>
    </form>
  );
}

/**
 * E1 (ADR 0146): the type's enrichment checklist, whole; emptied, it is taken away. DASH-8 (#330): it is sent with the
 * type's version when the form opened; changed since (an agent's `wiki_type`), it is refused, and the form shows both
 * texts, keeping the owner's: they save theirs over it, or take the one there now (to edit further, or leave).
 */
function EditChecklist({
  type: t,
  change: c,
  onClose,
}: {
  type: TypeRow;
  change: ReturnType<typeof useTypeChange>;
  onClose: () => void;
}) {
  const [text, setText] = useState(t.checklist ?? '');
  useAskBeforeLeaving(text, `The checklist of ${t.label}`);
  // The version and text the owner is working from: the page's when the form opened, or the newer one they took.
  const [base, setBase] = useState({ version: t.version, text: t.checklist ?? '' });
  const now = c.now;
  const save = async (version: number) => {
    const ok = await c.send({ op: 'change_type', type: t.key, checklist: text.trim() }, version);
    if (ok) onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(base.version);
  };
  return (
    <form className="types-form" aria-label={`The enrichment checklist of ${t.label}`} onSubmit={submit}>
      {now && (
        <div className="note note-warn" role="group" aria-label="The checklist was changed meanwhile">
          <p>
            The checklist was changed while you were writing (the type is now at version {now.version}). Yours
            is still in the box below; this is the one there now:
          </p>
          <pre className="types-checklist-text">{now.checklist || '(no checklist)'}</pre>
          <p>
            <button type="button" disabled={c.busy} onClick={() => void save(now.version)}>
              Save mine over it
            </button>{' '}
            <button
              type="button"
              disabled={c.busy}
              onClick={() => {
                setText(now.checklist);
                setBase({ version: now.version, text: now.checklist });
                c.clear();
              }}
            >
              Take the one there now
            </button>
          </p>
        </div>
      )}
      <Labelled label="Enrichment checklist (Markdown bullets welcome; empty takes it away)">
        <textarea
          value={text}
          rows={10}
          maxLength={CHECKLIST_MAX}
          onChange={(e) => setText(e.target.value)}
        />
      </Labelled>
      <p className="muted" aria-live="polite">
        {text.length.toLocaleString('en-GB')} of {CHECKLIST_MAX.toLocaleString('en-GB')} characters
      </p>
      <p>
        <button type="submit" disabled={c.busy || !!now || text.trim() === base.text}>
          Save the checklist
        </button>{' '}
        <button type="button" className="link-button" onClick={onClose}>
          {now ? 'Close' : 'Cancel'}
        </button>
      </p>
    </form>
  );
}

function AddField({
  type: t,
  change: c,
  onClose,
}: {
  type: TypeRow;
  change: ReturnType<typeof useTypeChange>;
  onClose: () => void;
}) {
  const [v, setV] = useState({
    key: '',
    label: '',
    kind: 'text' as Kind,
    values: '',
    types: '',
    level: 'life' as 'person' | 'life',
    single: false,
    lifelong: false,
    inverse: '',
    about: '',
    again: false,
  });
  useAskBeforeLeaving(v, 'The new field');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const values = list(v.values);
    const types = list(v.types);
    const inverse = v.inverse.trim();
    const ok = await c.send({
      op: 'add_field',
      type: t.key,
      field: {
        key: v.key.trim(),
        label: v.label.trim(),
        value: v.kind,
        ...(v.kind === 'vocabulary' && values.length ? { values } : {}),
        ...(v.kind === 'entity' && types.length ? { types } : {}),
        ...(t.lives ? { level: v.level } : {}),
        ...(v.single ? { single: true } : {}),
        ...(v.lifelong ? { lifelong: true } : {}),
        ...(v.kind === 'entity' && inverse ? { inverse } : {}),
        about: v.about.trim(),
      },
      ...(v.again ? { enrichAgain: true } : {}),
    });
    if (ok) onClose();
  };
  return (
    <form className="types-form" aria-label={`Add a field to ${t.label}`} onSubmit={(e) => void submit(e)}>
      <Labelled label="Key (lower case)">
        <input value={v.key} onChange={(e) => setV({ ...v, key: e.target.value })} required />
      </Labelled>
      <Labelled label="Label">
        <input value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} required />
      </Labelled>
      <Labelled label="Holds">
        <select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as Kind })}>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </Labelled>
      {v.kind === 'vocabulary' && (
        <Labelled label="Values (commas)">
          <input value={v.values} onChange={(e) => setV({ ...v, values: e.target.value })} required />
        </Labelled>
      )}
      {v.kind === 'entity' && (
        <>
          <Labelled label="Of the types (commas; any when empty)">
            <input value={v.types} onChange={(e) => setV({ ...v, types: e.target.value })} />
          </Labelled>
          <Labelled label={`${HEADING} (optional)`}>
            <input
              value={v.inverse}
              maxLength={INVERSE_MAX}
              aria-describedby={`inverse-hint-${t.key}`}
              onChange={(e) => setV({ ...v, inverse: e.target.value })}
            />
          </Labelled>
          <p className="muted" id={`inverse-hint-${t.key}`}>
            Its facts are listed under this heading on the page each one names (an office’s page lists its
            Holders). Left empty, the field takes its key’s usual heading, if it has one (office: Holders,
            member_of: Members); otherwise it is not listed there.
          </p>
        </>
      )}
      {t.lives && (
        <Labelled label="Of">
          <select
            value={v.level}
            onChange={(e) => setV({ ...v, level: e.target.value as 'person' | 'life' })}
          >
            <option value="life">one life</option>
            <option value="person">the person</option>
          </select>
        </Labelled>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={v.single}
          onChange={(e) => setV({ ...v, single: e.target.checked })}
        />{' '}
        One value at a time
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={v.lifelong}
          onChange={(e) => setV({ ...v, lifelong: e.target.checked })}
        />{' '}
        Lifelong (an undated fact holds for the whole life)
      </label>
      <Labelled label="A line for agents: what it holds and when to record it">
        <input value={v.about} onChange={(e) => setV({ ...v, about: e.target.value })} required />
      </Labelled>
      <EnrichAgain type={t} checked={v.again} onChange={(again) => setV({ ...v, again })} />
      <p>
        <button type="submit" disabled={c.busy}>
          Add the field
        </button>{' '}
        <button type="button" className="link-button" onClick={onClose}>
          Cancel
        </button>
      </p>
    </form>
  );
}

function FieldLine({
  type: t,
  field: f,
  writable,
  onDone,
}: {
  type: TypeRow;
  field: FieldRow;
  writable: boolean;
  onDone: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [converting, setConverting] = useState(false);
  const c = useTypeChange(onDone, t.version);
  const convertible = (f.kind === 'text' || f.kind === 'vocabulary') && f.facts > 0;
  const holds =
    f.kind === 'vocabulary'
      ? `vocabulary: ${(f.values ?? []).join(', ')}`
      : f.kind === 'entity' && f.types
        ? `entity (${f.types.join(' or ')})`
        : f.kind;
  const cols = 3 + (t.lives ? 1 : 0) + (writable ? 1 : 0);
  return (
    <>
      <tr>
        <td>
          {f.label} <code className="muted">{f.key}</code>
          {f.about && <div className="muted">{f.about}</div>}
        </td>
        <td>
          {holds}
          {f.single ? ' · one at a time' : ''}
          {f.lifelong ? ' · lifelong' : ''}
          {f.kind === 'entity' && (
            <div className="muted">
              {f.inverse ? `Listed on the page it names as: ${f.inverse}` : 'Not listed on the page it names'}
            </div>
          )}
        </td>
        {t.lives && (
          <td>{f.level === 'person' ? 'the person' : f.level === 'life' ? 'one life' : 'either'}</td>
        )}
        <td>
          {plural(f.facts, 'fact')} on {plural(f.entities, 'entity', 'entities')}
        </td>
        {writable && (
          <td>
            {f.common ? (
              <span className="muted">every type’s</span>
            ) : (
              <>
                <button
                  type="button"
                  className="link-button"
                  aria-label={`Edit the field ${f.label} of ${t.label}`}
                  onClick={() => setEditing(!editing)}
                >
                  Edit
                </button>
                {convertible && (
                  <>
                    {' · '}
                    <button
                      type="button"
                      className="link-button"
                      aria-label={`Convert the field ${f.label} of ${t.label} to entities`}
                      onClick={() => setConverting(!converting)}
                    >
                      Convert
                    </button>
                  </>
                )}
                {' · '}
                <button
                  type="button"
                  className="link-button"
                  aria-label={`Remove the field ${f.label} from ${t.label}`}
                  disabled={c.busy}
                  onClick={() => void c.send({ op: 'remove_field', type: t.key, field: f.key })}
                >
                  Remove
                </button>
              </>
            )}
          </td>
        )}
      </tr>
      {(editing || converting || c.said) && (
        <tr>
          <td colSpan={cols}>
            {editing && <EditField type={t} field={f} change={c} onClose={() => setEditing(false)} />}
            {converting && (
              <ConvertField type={t} field={f} change={c} onClose={() => setConverting(false)} />
            )}
            <Said said={c.said} />
          </td>
        </tr>
      )}
    </>
  );
}

function EditField({
  type: t,
  field: f,
  change: c,
  onClose,
}: {
  type: TypeRow;
  field: FieldRow;
  change: ReturnType<typeof useTypeChange>;
  onClose: () => void;
}) {
  const [v, setV] = useState({
    label: f.label,
    about: f.about ?? '',
    values: '',
    types: '',
    lifelong: f.lifelong,
    inverse: f.inverse ?? '',
    again: false,
  });
  useAskBeforeLeaving(v, `The change to ${f.label}`);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const values = list(v.values);
    const types = list(v.types);
    const inverse = v.inverse.trim();
    const ok = await c.send({
      op: 'change_field',
      type: t.key,
      field: f.key,
      ...(v.label.trim() !== f.label ? { label: v.label.trim() } : {}),
      ...(v.about.trim() && v.about.trim() !== (f.about ?? '') ? { about: v.about.trim() } : {}),
      ...(values.length ? { addValues: values } : {}),
      ...(types.length ? { addTypes: types } : {}),
      ...(v.lifelong !== f.lifelong ? { lifelong: v.lifelong } : {}),
      // FB-135 (#261): sent only when it changed; emptied, it is sent empty and the field is no longer listed there.
      ...(f.kind === 'entity' && inverse !== (f.inverse ?? '') ? { inverse } : {}),
      ...(v.again ? { enrichAgain: true } : {}),
    });
    if (ok) onClose();
  };
  return (
    <form className="types-form" aria-label={`Edit the field ${f.label}`} onSubmit={(e) => void submit(e)}>
      <Labelled label="Label">
        <input value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} required />
      </Labelled>
      <Labelled label="A line for agents">
        <input value={v.about} onChange={(e) => setV({ ...v, about: e.target.value })} />
      </Labelled>
      {f.kind === 'vocabulary' && (
        <Labelled label="Add values (commas)">
          <input value={v.values} onChange={(e) => setV({ ...v, values: e.target.value })} />
        </Labelled>
      )}
      {f.kind === 'entity' && f.types && (
        <Labelled label="May also name the types (commas)">
          <input value={v.types} onChange={(e) => setV({ ...v, types: e.target.value })} />
        </Labelled>
      )}
      {f.kind === 'entity' && (
        <Labelled label={`${HEADING} (empty: not listed there)`}>
          <input
            value={v.inverse}
            maxLength={INVERSE_MAX}
            onChange={(e) => setV({ ...v, inverse: e.target.value })}
          />
        </Labelled>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={v.lifelong}
          onChange={(e) => setV({ ...v, lifelong: e.target.checked })}
        />{' '}
        Lifelong (an undated fact holds for the whole life)
      </label>
      <EnrichAgain type={t} checked={v.again} onChange={(again) => setV({ ...v, again })} />
      <p>
        <button type="submit" disabled={c.busy}>
          Save
        </button>{' '}
        <button type="button" className="link-button" onClick={onClose}>
          Cancel
        </button>
      </p>
    </form>
  );
}

interface Candidate {
  uid: string;
  name: string;
  type: string;
}
interface ConvertPreview {
  facts: number;
  matched: { value: string; facts: number; entity: Candidate }[];
  unmatched: { value: string; facts: number }[];
  ambiguous: { value: string; facts: number; candidates: Candidate[] }[];
}
/** What a value becomes: an entity (uid), or a stub of a type (`stub:<type>`); empty: not mapped yet. */
type Choice = string;

/**
 * W4g.2 (ADR 0138, 2g): converts a text field to entities. The preview proposes an entity for each value it matches
 * (by name or alias, singular or plural); unmatched and ambiguous values are listed apart and never guessed. Converting is
 * refused while any value is unmapped; one revision, reverted exactly.
 */
function ConvertField({
  type: t,
  field: f,
  change: c,
  onClose,
}: {
  type: TypeRow;
  field: FieldRow;
  change: ReturnType<typeof useTypeChange>;
  onClose: () => void;
}) {
  const api = useProjectApi();
  const [types, setTypes] = useState(f.key);
  useAskBeforeLeaving(types, `The conversion of ${f.label}`);
  const [preview, setPreview] = useState<ConvertPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [choice, setChoice] = useState<Record<string, Choice>>({});
  const named = list(types);
  const look = async (e: FormEvent) => {
    e.preventDefault();
    setProblem(null);
    try {
      const q = new URLSearchParams({ type: t.key, field: f.key, types: named.join(',') });
      const p = await api.get<ConvertPreview>(`/wiki/read/types/convert?${q.toString()}`);
      setPreview(p);
      setChoice(Object.fromEntries(p.matched.map((m) => [m.value, m.entity.uid])));
    } catch (err) {
      setProblem(said(err));
    }
  };
  const all = preview
    ? [...preview.matched, ...preview.unmatched, ...preview.ambiguous].map((x) => x.value)
    : [];
  const unmapped = all.filter((v) => !choice[v]);
  const convert = async () => {
    const map = all.map((value) => {
      const ch = choice[value]!;
      return ch.startsWith('stub:') ? { value, stub: ch.slice(5) } : { value, entity: ch };
    });
    const ok = await c.send({ op: 'convert_field', type: t.key, field: f.key, types: named, map });
    if (ok) onClose();
  };
  const pick = (value: string, options: Candidate[]) => (
    <select
      aria-label={`What “${value}” becomes`}
      value={choice[value] ?? ''}
      onChange={(e) => setChoice({ ...choice, [value]: e.target.value })}
    >
      <option value="">Choose…</option>
      {options.map((o) => (
        <option key={o.uid} value={o.uid}>
          {o.name} ({o.type})
        </option>
      ))}
      {named.map((k) => (
        <option key={`stub:${k}`} value={`stub:${k}`}>
          A new {k} “{value}”
        </option>
      ))}
    </select>
  );
  return (
    <div className="types-form" aria-label={`Convert ${f.label} to entities`}>
      <form onSubmit={(e) => void look(e)}>
        <Labelled label="The types it will name (commas)">
          <input value={types} onChange={(e) => setTypes(e.target.value)} required />
        </Labelled>
        <p>
          <button type="submit">Preview</button>{' '}
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
        </p>
      </form>
      {problem && (
        <p className="note note-warn" role="alert">
          {problem}
        </p>
      )}
      {preview && (
        <>
          <p className="muted">
            {plural(preview.facts, 'fact')}: {preview.matched.length} matched, {preview.unmatched.length}{' '}
            unmatched, {preview.ambiguous.length} ambiguous. Prose is untouched; the facts keep their dates,
            sources and status.
          </p>
          <table className="types-fields">
            <thead>
              <tr>
                <th scope="col">Value</th>
                <th scope="col">Facts</th>
                <th scope="col">Becomes</th>
              </tr>
            </thead>
            <tbody>
              {preview.matched.map((m) => (
                <tr key={m.value}>
                  <td>{m.value}</td>
                  <td>{m.facts}</td>
                  <td>{pick(m.value, [m.entity])}</td>
                </tr>
              ))}
              {preview.ambiguous.map((m) => (
                <tr key={m.value}>
                  <td>
                    {m.value} <span className="muted">· ambiguous</span>
                  </td>
                  <td>{m.facts}</td>
                  <td>{pick(m.value, m.candidates)}</td>
                </tr>
              ))}
              {preview.unmatched.map((m) => (
                <tr key={m.value}>
                  <td>
                    {m.value} <span className="muted">· unmatched</span>
                  </td>
                  <td>{m.facts}</td>
                  <td>{pick(m.value, [])}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            <button type="button" disabled={c.busy || unmapped.length > 0} onClick={() => void convert()}>
              Convert
            </button>{' '}
            {unmapped.length > 0 && (
              <span className="muted">{plural(unmapped.length, 'value')} still to map</span>
            )}
          </p>
        </>
      )}
    </div>
  );
}
