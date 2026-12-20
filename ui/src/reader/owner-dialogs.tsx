/**
 * R2.1 (ADR 0152, part 4): “Delete…” on an entity's page (and on a map's). Loaded when first opened.
 *
 * The dialog lists what goes with the entity (its documents by name and size, its facts and names, a person's lives, a
 * map's features) and what refers to it, grouped (mentions by document with counts, facts naming it by subject and
 * property, links, collections, timelines, map features, maps of it, images depicting it). When anything refers to it,
 * the owner chooses: send them to another entity (the entity picker), or keep the words as plain text. Before the
 * confirmation it says what will happen in a sentence. One revision; Revert on Wiki review undoes all of it.
 */
import { useEffect, useId, useState, type FormEvent } from 'react';
import { Badge } from '../components';
import { EntityPicker } from './facts';
import { Dialog, said, useOwnerApi } from './owner';
import { useEdit, type Saved } from './editable';
import { WLink } from './common';

interface Named {
  uid: string;
  name: string;
}

export interface EntityDeletePreview {
  entity: Named & { type: string; typeLabel: string; version: number };
  goes: {
    documents: (Named & { chars: number; of: string })[];
    facts: number;
    names: string[];
    lives: Named[];
    points: number;
    features: (Named & { type: string })[];
  };
  refers: {
    mentions: { document: Named; entity: Named | null; count: number }[];
    facts: { subject: Named; property: string; count: number }[];
    links: { from: Named; rel: string }[];
    collections: Named[];
    timelines: Named[];
    features: (Named & { map: Named })[];
    maps: Named[];
    images: Named[];
  };
  held: { questions: number; rulings: number; externalPoints?: string[] };
  referred: boolean;
  lifeReferences: number;
  words: { plain: string; send: string | null; simple: string };
}

const n = (k: number, one: string, many = `${one}s`) =>
  `${k.toLocaleString('en-GB')} ${k === 1 ? one : many}`;
const href = (uid: string) => `/ui/w/${uid}`;

function Group({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  if (!count) return null;
  return (
    <div className="delete-group">
      <h4>
        {title} <span className="muted">({count})</span>
      </h4>
      <ul className="plain-list small-text">{children}</ul>
    </div>
  );
}

export function DeleteEntityDialog({
  entity,
  name,
  onClose,
  onDeleted,
}: {
  entity: string;
  name: string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const api = useOwnerApi();
  const { saved } = useEdit();
  const [choice, setChoice] = useState<'send' | 'plain' | null>(null);
  const [to, setTo] = useState<Named | null>(null);
  const [preview, setPreview] = useState<EntityDeletePreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const headId = useId();
  const sendTo = choice === 'send' && to ? to.uid : '';
  useEffect(() => {
    let live = true;
    api
      .get<EntityDeletePreview>(
        `entity/delete?entity=${encodeURIComponent(entity)}${sendTo ? `&to=${encodeURIComponent(sendTo)}` : ''}`,
      )
      .then(
        (p) => live && (setPreview(p), setProblem(null)),
        (e: unknown) => live && setProblem(said(e)),
      );
    return () => {
      live = false;
    };
    // The API object is rebuilt each render; the preview depends only on the entity and the target.
  }, [entity, sendTo]);
  const externalPoints = preview?.held.externalPoints ?? [];
  const held = preview ? preview.held.rulings : 0;
  const ready =
    preview !== null &&
    (!preview.referred || choice === 'plain' || (choice === 'send' && to !== null)) &&
    !(choice === 'plain' && (held > 0 || externalPoints.length > 0));
  const words = !preview
    ? ''
    : !preview.referred
      ? preview.words.simple
      : choice === 'send'
        ? (preview.words.send ?? '')
        : choice === 'plain'
          ? preview.words.plain
          : 'Choose what happens to what refers to it.';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!preview || !ready) return;
    setBusy(true);
    try {
      const r = await api.post<Saved>('entity/delete', {
        entity: preview.entity.uid,
        version: preview.entity.version,
        ...(preview.referred ? { references: choice } : {}),
        ...(choice === 'send' && to ? { to: to.uid } : {}),
      });
      onClose();
      saved(r);
      onDeleted();
    } catch (err) {
      setProblem(said(err));
      setBusy(false);
    }
  };
  const r = preview?.refers;
  const g = preview?.goes;
  return (
    <Dialog label={`Delete ${name}`} onClose={onClose} testid="delete-entity-dialog" wide>
      <form onSubmit={(e) => void submit(e)} aria-labelledby={headId}>
        <h3 id={headId}>
          Delete {name}? {preview && <Badge>{preview.entity.typeLabel}</Badge>}
        </h3>
        {!preview && !problem && <p className="muted small-text">Working out what it would change…</p>}
        {preview && g && r && (
          <>
            <section aria-label="What goes with it" data-testid="delete-goes">
              <p className="small-text">
                <strong>Goes with it:</strong> the {preview.entity.typeLabel.toLowerCase()} itself
                {g.names.length > 0 && <> ({g.names.map((x) => `“${x}”`).join(', ')})</>}
                {g.facts > 0 && <>, {n(g.facts, 'fact')} of its own</>}
                {g.points > 0 && <>, {n(g.points, 'unresolved point')}</>}.
              </p>
              <Group title="Documents" count={g.documents.length}>
                {g.documents.map((d) => (
                  <li key={d.uid}>
                    “{d.name}” <span className="muted">· {n(d.chars, 'character')}</span>
                    {d.of !== preview.entity.name && <span className="muted"> · {d.of}</span>}
                  </li>
                ))}
              </Group>
              <Group title="Lives" count={g.lives.length}>
                {g.lives.map((l) => (
                  <li key={l.uid}>{l.name}</li>
                ))}
              </Group>
              <Group title="Map features" count={g.features.length}>
                {g.features.map((f) => (
                  <li key={f.uid}>
                    {f.name} <span className="muted">({f.type})</span>
                  </li>
                ))}
              </Group>
              {g.features.length > 0 && <p className="muted small-text">Its art stays in the library.</p>}
            </section>
            {preview.referred ? (
              <section aria-label="What refers to it" data-testid="delete-refers">
                <p className="small-text">
                  <strong>Refers to it:</strong>
                </p>
                <Group title="Mentions" count={r.mentions.reduce((k, m) => k + m.count, 0)}>
                  {r.mentions.map((m) => (
                    <li key={m.document.uid}>
                      “{m.document.name}”{m.entity && <> of {m.entity.name}</>}: {n(m.count, 'mention')}
                    </li>
                  ))}
                </Group>
                <Group title="Facts naming it" count={r.facts.reduce((k, f) => k + f.count, 0)}>
                  {r.facts.map((f) => (
                    <li key={`${f.subject.uid}:${f.property}`}>
                      <WLink href={href(f.subject.uid)}>{f.subject.name}</WLink>:{' '}
                      {f.property.replace(/_/g, ' ')}
                      {f.count > 1 && <span className="muted"> ×{f.count}</span>}
                    </li>
                  ))}
                </Group>
                <Group title="Links" count={r.links.length}>
                  {r.links.map((l, i) => (
                    <li key={i}>
                      {l.from.name}{' '}
                      <span className="muted">({l.rel === 'depends_on' ? 'depends on' : 'related'})</span>
                    </li>
                  ))}
                </Group>
                <Group title="Collections" count={r.collections.length}>
                  {r.collections.map((c) => (
                    <li key={c.uid}>{c.name}</li>
                  ))}
                </Group>
                <Group title="Timelines" count={r.timelines.length}>
                  {r.timelines.map((c) => (
                    <li key={c.uid}>{c.name}</li>
                  ))}
                </Group>
                <Group title="Map features linked to it" count={r.features.length + r.maps.length}>
                  {r.features.map((f) => (
                    <li key={f.uid}>
                      {f.name} <span className="muted">on {f.map.name}</span>
                    </li>
                  ))}
                  {r.maps.map((m) => (
                    <li key={m.uid}>
                      {m.name} <span className="muted">(a map of it)</span>
                    </li>
                  ))}
                </Group>
                <Group title="Images that depict it" count={r.images.length}>
                  {r.images.map((i) => (
                    <li key={i.uid}>{i.name}</li>
                  ))}
                </Group>
                <fieldset className="delete-choice">
                  <legend>What refers to it</legend>
                  <label>
                    <input
                      type="radio"
                      name="delete-references"
                      checked={choice === 'send'}
                      onChange={() => setChoice('send')}
                      data-testid="delete-send"
                      disabled={preview.lifeReferences > 0 || preview.entity.type === 'image'}
                    />{' '}
                    Send them to another entity
                  </label>
                  {preview.lifeReferences > 0 && (
                    <p className="muted small-text">
                      Not for this one: {n(preview.lifeReferences, 'reference')} name one of its lives.
                    </p>
                  )}
                  {choice === 'send' && (
                    <div className="delete-picker">
                      <EntityPicker label="Send them to" value={to} onChange={(c) => setTo(c)} autoFocus />
                    </div>
                  )}
                  <label>
                    <input
                      type="radio"
                      name="delete-references"
                      checked={choice === 'plain'}
                      onChange={() => setChoice('plain')}
                      data-testid="delete-plain"
                    />{' '}
                    Keep the words as plain text
                  </label>
                  <p className="muted small-text">
                    Mentions become their own words, unlinked; facts naming it are withdrawn; links,
                    collection entries and timeline lanes are removed; map features are unlinked; images no
                    longer depict it.
                  </p>
                  {choice === 'plain' && externalPoints.length > 0 && (
                    <p className="note note-bad small-text" role="alert">
                      Check the points linked to other entities before deleting this one (
                      {externalPoints.join(', ')}).
                    </p>
                  )}
                  {choice === 'plain' && held > 0 && (
                    <p className="note note-bad small-text" role="alert">
                      {n(held, 'ruling')} still {held === 1 ? 'refers' : 'refer'} to this entity. Send
                      references to another entity first.
                    </p>
                  )}
                </fieldset>
              </section>
            ) : (
              <p className="small-text" data-testid="delete-nothing-refers">
                Nothing else refers to it.
              </p>
            )}
            <p className="delete-words" role="status" data-testid="delete-words">
              {words}
            </p>
            <p className="muted small-text">
              One revision on Wiki review: Revert restores {name} and everything here exactly as it was.
            </p>
          </>
        )}
        {problem && (
          <p className="note note-bad" role="alert">
            {problem}
          </p>
        )}
        <p className="row fact-actions">
          <button
            type="submit"
            className="primary danger"
            disabled={busy || !ready}
            data-testid="delete-confirm"
          >
            {busy ? 'Deleting…' : 'Delete'}
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
        </p>
      </form>
    </Dialog>
  );
}
