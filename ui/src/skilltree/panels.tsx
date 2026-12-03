/**
 * The Skill Tree Builder's side panels (T1, ADR 0091): the palette, the inspector (the tree, a node, a root, a group
 * with its stamping tool, a link, or a whole selection), the problems list, the totals and the history.
 */
import { useEffect, useState, type ReactNode } from 'react';
import {
  CATEGORY_LABEL,
  FACT_KINDS,
  NODE_CATEGORIES,
  ROOT_LABEL,
  ROOT_TYPES,
  STACK_GROUPS,
  STAT_TARGETS,
  TREE_KINDS,
  MAX_STAT_EFFECTS,
  centreHolder,
  hasOtherEffects,
  nextEffect,
  statFor,
  statKey,
  statLabel,
  statOf,
  statProblem,
  statProblems,
  targetName,
  type CheckResult,
  type Draft,
  type DraftNode,
  type DraftRoot,
  type Group,
  type NodeCategory,
  type Orbit,
  type Problem,
  type Qualification,
  type RootType,
  type Stamp,
  type StatConfig,
  type StatEffect,
} from './model';

export type Armed =
  { kind: 'node'; category: NodeCategory } | { kind: 'root'; type: RootType } | { kind: 'group' };

export const CURRENCY_OF: Record<string, string> = {
  combat: 'ordinary',
  profession: 'ordinary',
  racial: 'racial',
  condition: 'racial',
  ascendant: 'ascendant',
  divine: 'divine',
};

// ------------------------------------------------------------------------------------------------ palette

export function Palette({ armed, onArm }: { armed: Armed | null; onArm: (a: Armed | null) => void }) {
  const is = (a: Armed) => JSON.stringify(a) === JSON.stringify(armed);
  const item = (a: Armed, label: string, hint: string) => (
    <li key={label}>
      <button
        type="button"
        className={`palette-item palette-${a.kind === 'node' ? a.category : a.kind}`}
        aria-pressed={is(a)}
        title={hint}
        onClick={() => onArm(is(a) ? null : a)}
      >
        <span className="palette-swatch" aria-hidden="true" />
        {label}
      </button>
    </li>
  );
  return (
    <nav className="st-palette" aria-label="Palette">
      <h3>Nodes</h3>
      <ul role="list">
        {NODE_CATEGORIES.map((c) =>
          item(
            { kind: 'node', category: c },
            CATEGORY_LABEL[c],
            c === 'minor'
              ? 'A stat node, configured on the spot'
              : `A blank ${CATEGORY_LABEL[c]} for an agent to fill`,
          ),
        )}
      </ul>
      <h3>Roots</h3>
      <ul role="list">
        {ROOT_TYPES.map((t) => item({ kind: 'root', type: t }, ROOT_LABEL[t], 'An entry to the tree'))}
      </ul>
      <h3>Layout</h3>
      <ul role="list">
        {item({ kind: 'group' }, 'Group with orbits', 'A cluster centre with concentric orbits')}
      </ul>
    </nav>
  );
}

// ------------------------------------------------------------------------------------------------ fields

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="st-field">
      <label htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

/** A text input that commits on blur or Enter (so typing is one undo step, not one per key). */
function TextInput({
  id,
  value,
  onCommit,
  disabled,
  validate,
  multiline,
  label,
}: {
  id: string;
  /** An accessible name, where no visible label names the input. */
  label?: string;
  value: string;
  onCommit: (v: string) => void;
  disabled?: boolean;
  validate?: (v: string) => string | null;
  multiline?: boolean;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const problem = validate && text !== value ? validate(text) : null;
  const commit = () => {
    if (text !== value && !problem) onCommit(text);
  };
  const props = {
    id,
    value: text,
    disabled,
    'aria-label': label,
    'aria-invalid': problem ? true : undefined,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
    onBlur: commit,
  };
  return (
    <>
      {multiline ? (
        <textarea {...props} rows={3} />
      ) : (
        <input {...props} onKeyDown={(e) => e.key === 'Enter' && commit()} />
      )}
      {problem && <span className="st-invalid">{problem}</span>}
    </>
  );
}

/**
 * The stat form: any number of effects (target, flat or percent, value, stack group) and the node's one price.
 *
 * The form keeps what is being typed in its own state, and starts again from `initial` only when `scope` (which node or
 * nodes it is for) or the saved configuration changes *by value*: callers build `initial` afresh on every render, so
 * comparing it by identity would throw the edit away at once.
 *
 * With `onChange` it is live: every valid change is passed on as it is made (an invalid one shows its problem and is
 * not). `onApply` is the explicit button: always there without `onChange`; with it, only while `unconfigured`.
 */
export function StatForm({
  initial,
  scope,
  applyLabel,
  onApply,
  onChange,
  unconfigured,
  disabled,
}: {
  initial: StatConfig;
  scope: string;
  applyLabel: string;
  onApply?: (c: StatConfig) => void;
  onChange?: (c: StatConfig) => void;
  unconfigured?: boolean;
  disabled?: boolean;
}) {
  const key = `${scope}\u0000${statKey(initial)}`;
  const [c, setC] = useState(initial);
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setC(initial);
  }
  const problems = statProblems(c);
  const problem = statProblem(c);
  const edit = (next: StatConfig) => {
    setC(next);
    if (onChange && !statProblem(next) && statKey(next) !== statKey(initial)) onChange(next);
  };
  const setEffect = (i: number, patch: Partial<StatEffect>) =>
    edit({ ...c, effects: c.effects.map((e, j) => (j === i ? { ...e, ...patch } : e)) });
  const many = c.effects.length > 1;
  return (
    <fieldset className="st-stat" disabled={disabled}>
      <legend>Stat</legend>
      {c.effects.map((e, i) => {
        const id = (name: string) => `stat-${name}-${i}`;
        const targets = (STAT_TARGETS as readonly string[]).includes(e.target)
          ? STAT_TARGETS
          : [...STAT_TARGETS, e.target];
        return (
          <div key={i} className="st-effect" role="group" aria-label={`Effect ${i + 1}`}>
            {many && <h4>Effect {i + 1}</h4>}
            <div className="st-grid">
              <Field id={id('target')} label="Target">
                <select
                  id={id('target')}
                  value={e.target}
                  onChange={(ev) => setEffect(i, { target: ev.target.value })}
                >
                  {targets.map((t) => (
                    <option key={t} value={t}>
                      {targetName(t)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id={id('kind')} label="Flat or percent">
                <select
                  id={id('kind')}
                  value={e.kind}
                  onChange={(ev) => setEffect(i, { kind: ev.target.value as StatEffect['kind'] })}
                >
                  <option value="flat">Flat</option>
                  <option value="percent">Percent</option>
                </select>
              </Field>
              <Field id={id('value')} label="Value">
                <input
                  id={id('value')}
                  value={e.value}
                  aria-invalid={problems.effects[i] ? true : undefined}
                  onChange={(ev) => setEffect(i, { value: ev.target.value.trim() })}
                />
              </Field>
              <Field id={id('group')} label="Stack group">
                <select
                  id={id('group')}
                  value={e.stackGroup}
                  onChange={(ev) => setEffect(i, { stackGroup: ev.target.value })}
                >
                  {STACK_GROUPS.map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
              </Field>
            </div>
            {problems.effects[i] && <p className="st-invalid">{problems.effects[i]}</p>}
            {many && (
              <button
                type="button"
                className="small"
                aria-label={`Remove effect ${i + 1}`}
                onClick={() => edit({ ...c, effects: c.effects.filter((_, j) => j !== i) })}
              >
                Remove effect
              </button>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="small"
        disabled={c.effects.length >= MAX_STAT_EFFECTS}
        onClick={() => edit({ ...c, effects: [...c.effects, nextEffect(c)] })}
      >
        Add an effect
      </button>
      <div className="st-grid">
        <Field id="stat-price" label="Price">
          <input
            id="stat-price"
            value={c.price}
            aria-invalid={problems.price ? true : undefined}
            onChange={(ev) => edit({ ...c, price: ev.target.value.trim() })}
          />
        </Field>
      </div>
      {(problems.list ?? problems.price) && <p className="st-invalid">{problems.list ?? problems.price}</p>}
      {onApply && (!onChange || unconfigured) && (
        <button type="button" className="primary small" disabled={!!problem} onClick={() => onApply(c)}>
          {applyLabel}
        </button>
      )}
    </fieldset>
  );
}

// ----------------------------------------------------------------------------------------------- inspector

export interface InspectorActions {
  change: (next: (d: Draft) => Draft | null, failure?: string) => void;
  rename: (from: string, to: string) => string | null;
  /** `live`: a change made as the owner edits one node (consecutive ones are a single undo step). */
  applyStat: (ids: ReadonlySet<string>, c: StatConfig, live?: boolean) => void;
  setRegion: (ids: ReadonlySet<string>, region: string | null) => void;
  setNodes: (ids: ReadonlySet<string>, patch: (n: DraftNode) => DraftNode) => void;
  setRoot: (id: string, patch: (r: DraftRoot) => DraftRoot) => void;
  approve: (ids: ReadonlySet<string>) => void;
  clear: (ids: ReadonlySet<string>) => void;
  remove: (ids: ReadonlySet<string>) => void;
  removeEdge: (e: readonly [string, string]) => void;
  setOrbits: (group: string, orbits: Orbit[]) => void;
  updateGroup: (group: string, patch: Partial<Pick<Group, 'label' | 'colour'>>) => void;
  deleteGroup: (group: string) => void;
  stamp: (s: Stamp) => string | null;
  setLabel: (id: string, label: string) => void;
  /** Anchors an element to a group's centre; the reason it cannot be, if so. */
  anchor: (id: string, group: string) => string | null;
  /** Puts an element on an orbit slot of a group; the reason it cannot be, if so. */
  placeOnSlot: (id: string, group: string, orbit: number, slot: number) => string | null;
  /** Takes elements out of their group, where they stand. */
  detach: (ids: ReadonlySet<string>) => void;
  duplicateGroup: (group: string) => void;
  /** Shows a group's own inspector (its centre node covers its handle on the canvas). */
  selectGroup: (group: string) => void;
}

const idProblem = (draft: Draft, current: string) => (v: string) => {
  const id = v.trim();
  if (!id) return 'An id is needed.';
  if (id.length > 120) return 'At most 120 characters.';
  if (
    id !== current &&
    [...draft.roots.map((r) => r.rootId), ...draft.nodes.map((n) => n.nodeId)].includes(id)
  )
    return 'Another element already has this id.';
  return null;
};

function RegionSelect({
  draft,
  value,
  onChange,
  id,
  disabled,
}: {
  draft: Draft;
  value: string | null;
  onChange: (r: string | null) => void;
  id: string;
  disabled?: boolean;
}) {
  return (
    <select
      id={id}
      value={value ?? ''}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value || null)}
    >
      <option value="">No region</option>
      {draft.regions.map((r) => (
        <option key={r.id} value={r.id}>
          {r.label === r.id ? r.id : `${r.label} (${r.id})`}
        </option>
      ))}
    </select>
  );
}

/** Where an element stands in a group: on an orbit slot, at its centre (its handle), or in none. */
function PlacementFields({
  draft,
  id,
  readOnly,
  act,
}: {
  draft: Draft;
  id: string;
  readOnly: boolean;
  act: InspectorActions;
}) {
  const l = draft.layout.nodes[id];
  if (!draft.layout.groups.length && !l?.group) return null;
  // It starts again from the saved placement whenever that changes by value (not on every render).
  const key = [id, l?.group, l?.orbit, l?.slot, !!l?.centre].join('|');
  return <PlacementForm key={key} draft={draft} id={id} readOnly={readOnly} act={act} />;
}

function PlacementForm({
  draft,
  id,
  readOnly,
  act,
}: {
  draft: Draft;
  id: string;
  readOnly: boolean;
  act: InspectorActions;
}) {
  const l = draft.layout.nodes[id];
  const groups = draft.layout.groups;
  const [group, setGroup] = useState(l?.group ?? groups[0]?.id ?? '');
  const [orbit, setOrbit] = useState(String(l?.orbit ?? 0));
  const [slot, setSlot] = useState(String(l?.slot ?? 0));
  const [error, setError] = useState<string | null>(null);
  const chosen = groups.find((g) => g.id === group);
  const where = l?.centre
    ? `At the centre of ${l.group}.`
    : l?.group && l.orbit !== null && l.slot !== null
      ? `On orbit ${l.orbit}, slot ${l.slot} of ${l.group}.`
      : l?.group
        ? `In ${l.group}, off its orbits.`
        : 'Not in a group.';
  const holder = chosen ? centreHolder(draft, chosen.id) : null;
  return (
    <fieldset className="st-placement" disabled={readOnly}>
      <legend>Group placement</legend>
      <p className="small-note">{where}</p>
      <Field id="place-group" label="Group">
        <select id="place-group" value={group} onChange={(e) => setGroup(e.target.value)}>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.label ? `${g.label} (${g.id})` : g.id}
            </option>
          ))}
        </select>
      </Field>
      <div className="st-grid">
        <Field id="place-orbit" label="Orbit">
          <select id="place-orbit" value={orbit} onChange={(e) => setOrbit(e.target.value)}>
            {(chosen?.orbits ?? []).map((o, i) => (
              <option key={i} value={i}>
                {i} (radius {o.radius}, {o.slots} slots)
              </option>
            ))}
          </select>
        </Field>
        <Field id="place-slot" label="Slot">
          <input
            id="place-slot"
            type="number"
            min={0}
            value={slot}
            onChange={(e) => setSlot(e.target.value)}
          />
        </Field>
      </div>
      <div className="row">
        <button
          type="button"
          className="small"
          disabled={!chosen}
          onClick={() => setError(act.placeOnSlot(id, group, Number(orbit), Math.round(Number(slot))))}
        >
          Place on the slot
        </button>
        <button
          type="button"
          className="small"
          disabled={!chosen}
          title={
            holder && holder !== id
              ? `Held by ${holder}`
              : 'Joins the group at its centre; dragging it then moves the group'
          }
          onClick={() => setError(act.anchor(id, group))}
        >
          Anchor to group centre
        </button>
        <button
          type="button"
          className="small"
          disabled={!l?.group}
          onClick={() => act.detach(new Set([id]))}
        >
          Detach
        </button>
        {l?.group && (
          <button type="button" className="small" onClick={() => act.selectGroup(l.group!)}>
            Select its group
          </button>
        )}
      </div>
      {error && (
        <p className="st-invalid" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}

export function Inspector({
  draft,
  selection,
  selectedEdge,
  selectedGroup,
  readOnly,
  act,
}: {
  draft: Draft;
  selection: ReadonlySet<string>;
  selectedEdge: readonly [string, string] | null;
  selectedGroup: string | null;
  readOnly: boolean;
  act: InspectorActions;
}) {
  if (selectedEdge)
    return (
      <section aria-label="Link">
        <h3>Link</h3>
        <p className="mono">
          {selectedEdge[0]} — {selectedEdge[1]}
        </p>
        {!readOnly && (
          <button type="button" className="danger small" onClick={() => act.removeEdge(selectedEdge)}>
            Remove this link
          </button>
        )}
      </section>
    );
  const group = selectedGroup ? draft.layout.groups.find((g) => g.id === selectedGroup) : undefined;
  if (group) return <GroupInspector draft={draft} group={group} readOnly={readOnly} act={act} />;
  if (selection.size === 0) return <TreeInspector draft={draft} readOnly={readOnly} act={act} />;
  if (selection.size === 1) {
    const id = [...selection][0]!;
    const node = draft.nodes.find((n) => n.nodeId === id);
    if (node) return <NodeInspector draft={draft} node={node} readOnly={readOnly} act={act} />;
    const root = draft.roots.find((r) => r.rootId === id);
    if (root) return <RootInspector draft={draft} root={root} readOnly={readOnly} act={act} />;
  }
  return <SelectionInspector draft={draft} selection={selection} readOnly={readOnly} act={act} />;
}

function TreeInspector({ draft, readOnly, act }: { draft: Draft; readOnly: boolean; act: InspectorActions }) {
  const set = (patch: Partial<Draft>) => act.change((d) => ({ ...d, ...patch }));
  return (
    <section aria-label="Tree">
      <h3>Tree</h3>
      <p className="muted small-note">Nothing is selected: these are the tree’s own settings.</p>
      <Field id="tree-title" label="Title">
        <TextInput
          id="tree-title"
          value={draft.title}
          disabled={readOnly}
          onCommit={(title) => set({ title })}
        />
      </Field>
      <Field id="tree-description" label="Description (agents read it)">
        <TextInput
          id="tree-description"
          value={draft.description ?? ''}
          disabled={readOnly}
          multiline
          onCommit={(description) => set({ description })}
        />
      </Field>
      <div className="st-grid">
        <Field id="tree-graph" label="Graph id">
          <TextInput
            id="tree-graph"
            value={draft.graphId}
            disabled={readOnly}
            validate={(v) => (v.trim() ? null : 'An id is needed.')}
            onCommit={(graphId) => set({ graphId: graphId.trim() })}
          />
        </Field>
        <Field id="tree-version" label="Version">
          <TextInput
            id="tree-version"
            value={draft.version}
            disabled={readOnly}
            validate={(v) => (v.trim() ? null : 'A version is needed.')}
            onCommit={(version) => set({ version: version.trim() })}
          />
        </Field>
        <Field id="tree-kind" label="Kind">
          <select
            id="tree-kind"
            value={draft.kind}
            disabled={readOnly}
            onChange={(e) =>
              set({
                kind: e.target.value as Draft['kind'],
                currency: CURRENCY_OF[e.target.value] ?? 'ordinary',
              })
            }
          >
            {TREE_KINDS.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </Field>
        <Field id="tree-currency" label="Currency">
          <select
            id="tree-currency"
            value={draft.currency}
            disabled={readOnly}
            onChange={(e) => set({ currency: e.target.value })}
          >
            {['ordinary', 'racial', 'ascendant', 'divine'].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field id="tree-rules" label="Rule set">
          <select
            id="tree-rules"
            value={draft.ruleVersion}
            disabled={readOnly}
            onChange={(e) => set({ ruleVersion: e.target.value })}
          >
            <option value="skills-v2">skills-v2</option>
            <option value="skills-v1">skills-v1</option>
          </select>
        </Field>
      </div>
      {(draft.kind === 'racial' || draft.raceId) && (
        <Field id="tree-race" label="Race">
          <TextInput
            id="tree-race"
            value={draft.raceId ?? ''}
            disabled={readOnly}
            onCommit={(v) => set({ raceId: v.trim() || null })}
          />
        </Field>
      )}
      {(draft.kind === 'condition' || draft.conditionId) && (
        <Field id="tree-condition" label="Condition">
          <TextInput
            id="tree-condition"
            value={draft.conditionId ?? ''}
            disabled={readOnly}
            onCommit={(v) => set({ conditionId: v.trim() || null })}
          />
        </Field>
      )}
      {(draft.kind === 'ascendant' || draft.achievement) && (
        <div className="st-grid">
          <Field id="tree-achievement" label="Achievement">
            <TextInput
              id="tree-achievement"
              value={draft.achievement?.id ?? ''}
              disabled={readOnly}
              onCommit={(v) =>
                set({
                  achievement: v.trim()
                    ? { id: v.trim(), mode: draft.achievement?.mode ?? 'continuing' }
                    : null,
                })
              }
            />
          </Field>
          <Field id="tree-achievement-mode" label="Achievement mode">
            <select
              id="tree-achievement-mode"
              value={draft.achievement?.mode ?? 'continuing'}
              disabled={readOnly || !draft.achievement}
              onChange={(e) =>
                draft.achievement &&
                set({
                  achievement: {
                    ...draft.achievement,
                    mode: e.target.value as 'continuing' | 'purchase-only',
                  },
                })
              }
            >
              <option>continuing</option>
              <option>purchase-only</option>
            </select>
          </Field>
        </div>
      )}
      {(draft.kind === 'divine' || draft.domains.length > 0) && (
        <Field id="tree-domains" label="Domains (comma-separated)">
          <TextInput
            id="tree-domains"
            value={draft.domains.join(', ')}
            disabled={readOnly}
            onCommit={(v) =>
              set({
                domains: v
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </Field>
      )}
      <h3>Regions</h3>
      <ul className="st-regions" role="list">
        {draft.regions.map((r, i) => (
          <li key={r.id} className="st-region">
            <div className="row">
              <input
                type="color"
                aria-label={`Colour of ${r.id}`}
                value={r.colour}
                disabled={readOnly}
                onChange={(e) =>
                  set({
                    regions: draft.regions.map((x, j) => (j === i ? { ...x, colour: e.target.value } : x)),
                  })
                }
              />
              <span className="mono">{r.id}</span>
              <TextInput
                id={`region-label-${r.id}`}
                value={r.label}
                disabled={readOnly}
                onCommit={(label) =>
                  set({ regions: draft.regions.map((x, j) => (j === i ? { ...x, label } : x)) })
                }
              />
              {!readOnly && (
                <button
                  type="button"
                  className="small"
                  aria-label={`Remove region ${r.id}`}
                  onClick={() => set({ regions: draft.regions.filter((_, j) => j !== i) })}
                >
                  Remove
                </button>
              )}
            </div>
            <TextInput
              id={`region-note-${r.id}`}
              label={`Note on ${r.id} for agents`}
              value={r.note ?? ''}
              disabled={readOnly}
              multiline
              onCommit={(note) =>
                set({ regions: draft.regions.map((x, j) => (j === i ? { ...x, note } : x)) })
              }
            />
          </li>
        ))}
      </ul>
      {!readOnly && <AddRegion draft={draft} onAdd={(r) => set({ regions: [...draft.regions, r] })} />}
    </section>
  );
}

function AddRegion({ draft, onAdd }: { draft: Draft; onAdd: (r: Draft['regions'][number]) => void }) {
  const [id, setId] = useState('');
  const taken = draft.regions.some((r) => r.id === id.trim());
  return (
    <div className="row">
      <input
        aria-label="New region id"
        placeholder="Region id"
        value={id}
        onChange={(e) => setId(e.target.value)}
      />
      <button
        type="button"
        className="small"
        disabled={!id.trim() || taken}
        onClick={() => {
          onAdd({ id: id.trim(), label: id.trim(), colour: '#7f8c8d', note: '' });
          setId('');
        }}
      >
        Add region
      </button>
      {taken && <span className="st-invalid">That region exists.</span>}
    </div>
  );
}

function NodeInspector({
  draft,
  node,
  readOnly,
  act,
}: {
  draft: Draft;
  node: DraftNode;
  readOnly: boolean;
  act: InspectorActions;
}) {
  const ids = new Set([node.nodeId]);
  const fixed = node.category === 'mastery' || node.category === 'system';
  const saved = statOf(node);
  const stat = saved ?? statFor(node.region);
  const layout = draft.layout.nodes[node.nodeId];
  return (
    <section aria-label="Node">
      <h3>
        {CATEGORY_LABEL[node.category]}{' '}
        <span className={`st-status st-status-${node.status}`}>{node.status}</span>
      </h3>
      <Field id="node-id" label="Id">
        <TextInput
          id="node-id"
          value={node.nodeId}
          disabled={readOnly}
          validate={idProblem(draft, node.nodeId)}
          onCommit={(v) => act.rename(node.nodeId, v.trim())}
        />
      </Field>
      <Field id="node-label" label="Label (layout only)">
        <TextInput
          id="node-label"
          value={layout?.label ?? ''}
          disabled={readOnly}
          onCommit={(v) => act.setLabel(node.nodeId, v)}
        />
      </Field>
      <div className="st-grid">
        <Field id="node-category" label="Category">
          <select
            id="node-category"
            value={node.category}
            disabled={readOnly}
            onChange={(e) => {
              const category = e.target.value as NodeCategory;
              act.setNodes(ids, (n) => ({
                ...n,
                category,
                ...(category === 'mastery' || category === 'system' ? { transit: false } : {}),
                ...(category === 'mastery' ? { price: '1' } : {}),
              }));
            }}
          >
            {NODE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="node-region" label="Region">
          <RegionSelect
            id="node-region"
            draft={draft}
            value={node.region}
            disabled={readOnly}
            onChange={(r) => act.setRegion(ids, r)}
          />
        </Field>
        {node.category !== 'minor' && (
          <Field id="node-price" label="Price">
            <TextInput
              id="node-price"
              value={node.price}
              disabled={readOnly || node.category === 'mastery'}
              validate={(v) =>
                /^[1-9]\d{0,8}$/.test(v.trim()) ? null : 'A whole number of points, 1 or more.'
              }
              onCommit={(v) => act.setNodes(ids, (n) => ({ ...n, price: v.trim() }))}
            />
          </Field>
        )}
      </div>
      <PlacementFields draft={draft} id={node.nodeId} readOnly={readOnly} act={act} />
      <label className="inline">
        <input
          type="checkbox"
          checked={node.transit}
          disabled={readOnly || fixed}
          onChange={(e) => act.setNodes(ids, (n) => ({ ...n, transit: e.target.checked }))}
        />{' '}
        Transit (a path continues through it)
      </label>
      <label className="inline">
        <input
          type="checkbox"
          checked={node.hiddenOffer}
          disabled={readOnly}
          onChange={(e) => act.setNodes(ids, (n) => ({ ...n, hiddenOffer: e.target.checked }))}
        />{' '}
        Hidden offer
      </label>
      {node.category === 'minor' &&
        !readOnly &&
        (hasOtherEffects(node) ? (
          <p className="muted small-note">
            This node has effects the stat form cannot show (such as one on an ability), so it leaves them as
            they are. Clear the content to configure the node here.
          </p>
        ) : (
          <StatForm
            initial={stat}
            scope={node.nodeId}
            unconfigured={!saved}
            applyLabel="Use this stat"
            onChange={(c) => act.applyStat(ids, c, true)}
            onApply={(c) => act.applyStat(ids, c)}
          />
        ))}
      <Field id="node-intent" label="Intent (your note for whoever fills it)">
        <TextInput
          id="node-intent"
          value={node.intent}
          multiline
          disabled={readOnly}
          onCommit={(v) => act.setNodes(ids, (n) => ({ ...n, intent: v }))}
        />
      </Field>
      <h3>Content</h3>
      {node.content ? (
        <>
          <p className="muted small-note">
            {node.author ? `Written by ${node.author}` : 'Author not recorded'}
            {node.contentAt ? ` on ${new Date(node.contentAt).toLocaleString('en-GB')}` : ''}
            {node.status === 'approved' && node.approvedBy ? `; approved by ${node.approvedBy}` : ''}.
          </p>
          {typeof node.content.name === 'string' && <p>{node.content.name}</p>}
          <details>
            <summary>The content as stored</summary>
            <pre className="st-json">{JSON.stringify(node.content, null, 2)}</pre>
          </details>
        </>
      ) : (
        <p className="muted small-note">
          {node.category === 'minor'
            ? 'No stat configured yet.'
            : 'A typed blank: an agent will fill it later, for you to approve.'}
        </p>
      )}
      {!readOnly && (
        <div className="row">
          {node.status === 'drafted' && (
            <button type="button" className="primary small" onClick={() => act.approve(ids)}>
              Approve
            </button>
          )}
          {node.content && (
            <button type="button" className="small" onClick={() => act.clear(ids)}>
              Clear content
            </button>
          )}
          <button type="button" className="danger small" onClick={() => act.remove(ids)}>
            Delete node
          </button>
        </div>
      )}
    </section>
  );
}

function qualificationFor(type: RootType, q: Qualification): Qualification {
  const old = q as Record<string, unknown>;
  const s = (k: string, d: string) => (typeof old[k] === 'string' ? old[k] : d);
  switch (type) {
    case 'class':
      return { type, classId: s('classId', 'class-id') };
    case 'mirror':
      return { type, classId: s('classId', 'class-id'), vocation: s('vocation', 'vocation-id') };
    case 'centre':
      return {
        type,
        adeptClass: s('adeptClass', 'adept-class'),
        firstPillar: s('firstPillar', 'first-pillar'),
      };
    case 'fact':
      return { type, fact: q.type === 'fact' ? q.fact : { kind: 'vocation', id: 'fact-id' } };
    default:
      return { type: 'tree' };
  }
}

function RootInspector({
  draft,
  root,
  readOnly,
  act,
}: {
  draft: Draft;
  root: DraftRoot;
  readOnly: boolean;
  act: InspectorActions;
}) {
  const q = root.qualification;
  const setQ = (next: Qualification) => act.setRoot(root.rootId, (r) => ({ ...r, qualification: next }));
  const text = (key: string, label: string, value: string, make: (v: string) => Qualification) => (
    <Field id={`root-${key}`} label={label}>
      <TextInput
        id={`root-${key}`}
        value={value}
        disabled={readOnly}
        validate={(v) => (v.trim() ? null : 'Needed.')}
        onCommit={(v) => setQ(make(v.trim()))}
      />
    </Field>
  );
  const layout = draft.layout.nodes[root.rootId];
  return (
    <section aria-label="Root">
      <h3>{ROOT_LABEL[q.type]}</h3>
      <Field id="root-id" label="Id">
        <TextInput
          id="root-id"
          value={root.rootId}
          disabled={readOnly}
          validate={idProblem(draft, root.rootId)}
          onCommit={(v) => act.rename(root.rootId, v.trim())}
        />
      </Field>
      <Field id="root-label" label="Label (layout only)">
        <TextInput
          id="root-label"
          value={layout?.label ?? ''}
          disabled={readOnly}
          onCommit={(v) => act.setLabel(root.rootId, v)}
        />
      </Field>
      <div className="st-grid">
        <Field id="root-type" label="Qualification">
          <select
            id="root-type"
            value={q.type}
            disabled={readOnly}
            onChange={(e) => setQ(qualificationFor(e.target.value as RootType, q))}
          >
            {ROOT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Field>
        <Field id="root-mode" label="Mode">
          <select
            id="root-mode"
            value={root.mode}
            disabled={readOnly}
            onChange={(e) =>
              act.setRoot(root.rootId, (r) => ({ ...r, mode: e.target.value as DraftRoot['mode'] }))
            }
          >
            <option>continuing</option>
            <option>purchase-only</option>
          </select>
        </Field>
        <Field id="root-region" label="Region">
          <RegionSelect
            id="root-region"
            draft={draft}
            value={root.region}
            disabled={readOnly}
            onChange={(r) => act.setRegion(new Set([root.rootId]), r)}
          />
        </Field>
      </div>
      <PlacementFields draft={draft} id={root.rootId} readOnly={readOnly} act={act} />
      {q.type === 'class' && text('class', 'Class', q.classId, (classId) => ({ ...q, classId }))}
      {q.type === 'mirror' && (
        <>
          {text('class', 'Class', q.classId, (classId) => ({ ...q, classId }))}
          {text('vocation', 'Vocation (in the other tree)', q.vocation, (vocation) => ({ ...q, vocation }))}
        </>
      )}
      {q.type === 'centre' && (
        <>
          {text('adept', 'Adept class', q.adeptClass, (adeptClass) => ({ ...q, adeptClass }))}
          {text('pillar', 'First pillar', q.firstPillar, (firstPillar) => ({ ...q, firstPillar }))}
        </>
      )}
      {q.type === 'fact' && (
        <div className="st-grid">
          <Field id="root-fact-kind" label="Fact kind">
            <select
              id="root-fact-kind"
              value={q.fact.kind}
              disabled={readOnly}
              onChange={(e) => setQ({ ...q, fact: { ...q.fact, kind: e.target.value } })}
            >
              {FACT_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </Field>
          {text('fact-id', 'Fact id', q.fact.id, (id) => ({ ...q, fact: { ...q.fact, id } }))}
        </div>
      )}
      {!readOnly && (
        <button type="button" className="danger small" onClick={() => act.remove(new Set([root.rootId]))}>
          Delete root
        </button>
      )}
    </section>
  );
}

function SelectionInspector({
  draft,
  selection,
  readOnly,
  act,
}: {
  draft: Draft;
  selection: ReadonlySet<string>;
  readOnly: boolean;
  act: InspectorActions;
}) {
  const nodes = draft.nodes.filter((n) => selection.has(n.nodeId));
  const roots = draft.roots.filter((r) => selection.has(r.rootId));
  const minors = nodes.filter((n) => n.category === 'minor' && !hasOtherEffects(n));
  const counts = new Map<string, number>();
  for (const n of nodes)
    counts.set(CATEGORY_LABEL[n.category], (counts.get(CATEGORY_LABEL[n.category]) ?? 0) + 1);
  if (roots.length) counts.set('Root', roots.length);
  const first = minors[0];
  return (
    <section aria-label="Selection">
      <h3>{selection.size} selected</h3>
      <p className="small-note">{[...counts].map(([k, n]) => `${n} × ${k}`).join(', ')}</p>
      {!readOnly && (
        <>
          <Field id="sel-region" label="Region of all of them">
            <RegionSelect
              id="sel-region"
              draft={draft}
              value={null}
              onChange={(r) => act.setRegion(selection, r)}
            />
          </Field>
          {minors.length > 0 && (
            <StatForm
              initial={(first && statOf(first)) ?? statFor(first?.region ?? null)}
              scope={[...selection].sort().join('\u0000')}
              applyLabel={`Apply to ${minors.length} stat node${minors.length === 1 ? '' : 's'}`}
              onApply={(c) => act.applyStat(selection, c)}
            />
          )}
          {nodes.some((n) => n.status === 'drafted') && (
            <button type="button" className="primary small" onClick={() => act.approve(selection)}>
              Approve the drafted ones
            </button>
          )}
          <button type="button" className="danger small" onClick={() => act.remove(selection)}>
            Delete {selection.size}
          </button>
        </>
      )}
    </section>
  );
}

function GroupInspector({
  draft,
  group,
  readOnly,
  act,
}: {
  draft: Draft;
  group: Group;
  readOnly: boolean;
  act: InspectorActions;
}) {
  const members = Object.values(draft.layout.nodes).filter((l) => l.group === group.id).length;
  const holder = centreHolder(draft, group.id);
  const setOrbit = (i: number, patch: Partial<Orbit>) =>
    act.setOrbits(
      group.id,
      group.orbits.map((o, j) => (j === i ? { ...o, ...patch } : o)),
    );
  return (
    <section aria-label="Group">
      <h3>Group {group.id}</h3>
      <p className="muted small-note">
        {members} placed in it
        {holder ? `, ${holder} at its centre (drag that to move the whole group)` : ''}. Drag its centre to
        move the whole cluster.
      </p>
      <Field id="group-label" label="Label">
        <TextInput
          id="group-label"
          value={group.label}
          disabled={readOnly}
          onCommit={(label) => act.updateGroup(group.id, { label })}
        />
      </Field>
      <h3>Orbits</h3>
      <table className="st-orbits">
        <thead>
          <tr>
            <th>Orbit</th>
            <th>Radius</th>
            <th>Slots</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {group.orbits.map((o, i) => (
            <tr key={i}>
              <td>{i}</td>
              <td>
                <input
                  aria-label={`Radius of orbit ${i}`}
                  type="number"
                  min={5}
                  value={o.radius}
                  disabled={readOnly}
                  onChange={(e) =>
                    Number(e.target.value) > 0 && setOrbit(i, { radius: Number(e.target.value) })
                  }
                />
              </td>
              <td>
                <input
                  aria-label={`Slots on orbit ${i}`}
                  type="number"
                  min={1}
                  max={360}
                  value={o.slots}
                  disabled={readOnly}
                  onChange={(e) => {
                    const n = Math.round(Number(e.target.value));
                    if (n >= 1 && n <= 360) setOrbit(i, { slots: n });
                  }}
                />
              </td>
              <td>
                {!readOnly && (
                  <button
                    type="button"
                    className="small"
                    aria-label={`Remove orbit ${i}`}
                    onClick={() =>
                      act.setOrbits(
                        group.id,
                        group.orbits.filter((_, j) => j !== i),
                      )
                    }
                  >
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!readOnly && (
        <>
          <button
            type="button"
            className="small"
            disabled={group.orbits.length >= 16}
            onClick={() =>
              act.setOrbits(group.id, [
                ...group.orbits,
                { radius: (group.orbits.at(-1)?.radius ?? 0) + 70, slots: 16 },
              ])
            }
          >
            Add an orbit
          </button>
          <StampForm draft={draft} group={group} act={act} />
          <button type="button" className="small" onClick={() => act.duplicateGroup(group.id)}>
            Duplicate group (with what is in it)
          </button>
          <button type="button" className="danger small" onClick={() => act.deleteGroup(group.id)}>
            Delete group (keeps its nodes)
          </button>
        </>
      )}
    </section>
  );
}

function StampForm({ draft, group, act }: { draft: Draft; group: Group; act: InspectorActions }) {
  const [count, setCount] = useState('6');
  const [category, setCategory] = useState<NodeCategory>('minor');
  const [orbit, setOrbit] = useState(String(Math.max(0, group.orbits.length - 1)));
  const [start, setStart] = useState('0');
  const [step, setStep] = useState('1');
  const [links, setLinks] = useState<Stamp['links']>('chain');
  const [region, setRegion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stat, setStat] = useState<StatConfig>(statFor(null));
  return (
    <fieldset className="st-stamp">
      <legend>Stamp nodes onto an orbit</legend>
      <div className="st-grid">
        <Field id="stamp-count" label="How many">
          <input
            id="stamp-count"
            type="number"
            min={1}
            max={360}
            value={count}
            onChange={(e) => setCount(e.target.value)}
          />
        </Field>
        <Field id="stamp-category" label="Category">
          <select
            id="stamp-category"
            value={category}
            onChange={(e) => setCategory(e.target.value as NodeCategory)}
          >
            {NODE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="stamp-orbit" label="Orbit">
          <select id="stamp-orbit" value={orbit} onChange={(e) => setOrbit(e.target.value)}>
            {group.orbits.map((o, i) => (
              <option key={i} value={i}>
                {i} (radius {o.radius}, {o.slots} slots)
              </option>
            ))}
          </select>
        </Field>
        <Field id="stamp-start" label="First slot">
          <input
            id="stamp-start"
            type="number"
            min={0}
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </Field>
        <Field id="stamp-step" label="Every n slots">
          <input
            id="stamp-step"
            type="number"
            min={1}
            value={step}
            onChange={(e) => setStep(e.target.value)}
          />
        </Field>
        <Field id="stamp-links" label="Links">
          <select id="stamp-links" value={links} onChange={(e) => setLinks(e.target.value as Stamp['links'])}>
            <option value="chain">Each to the next</option>
            <option value="ring">A closed ring</option>
            <option value="none">None</option>
          </select>
        </Field>
        <Field id="stamp-region" label="Region">
          <RegionSelect
            id="stamp-region"
            draft={draft}
            value={region}
            onChange={(r) => {
              setRegion(r);
              setStat(statFor(r));
            }}
          />
        </Field>
      </div>
      {category === 'minor' && (
        <StatForm
          initial={stat}
          scope={`stamp:${region ?? ''}`}
          applyLabel="Use this stat"
          onApply={setStat}
        />
      )}
      {category === 'minor' && (
        <p className="small-note">
          Each will be {statLabel(stat)}, price {stat.price}.
        </p>
      )}
      {error && (
        <p className="st-invalid" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        className="primary small"
        onClick={() =>
          setError(
            act.stamp({
              count: Math.round(Number(count)),
              category,
              stat,
              region,
              group: group.id,
              orbit: Number(orbit),
              startSlot: Math.max(0, Math.round(Number(start))),
              step: Math.max(1, Math.round(Number(step))),
              links,
            }),
          )
        }
      >
        Stamp {count}
      </button>
    </fieldset>
  );
}

// ------------------------------------------------------------------------------------------------ problems

const SEVERITY_LABEL = { error: 'Errors', warning: 'Warnings', incomplete: 'Incomplete' } as const;

export function ProblemsPanel({
  check,
  onPick,
}: {
  check: CheckResult | null;
  onPick: (p: Problem) => void;
}) {
  if (!check) return <p className="muted">Checking…</p>;
  if (!check.problems.length)
    return (
      <p className="st-complete" role="status">
        Complete: every rule holds and nothing is blank. Digest{' '}
        <span className="mono">{check.digest?.slice(0, 16)}…</span>
      </p>
    );
  return (
    <div className="st-problems">
      {(['error', 'warning', 'incomplete'] as const).map((sev) => {
        const list = check.problems.filter((p) => p.severity === sev);
        if (!list.length) return null;
        return (
          <section key={sev} aria-label={SEVERITY_LABEL[sev]}>
            <h3>
              {SEVERITY_LABEL[sev]}{' '}
              <span
                className={`badge badge-${sev === 'error' ? 'bad' : sev === 'warning' ? 'warn' : 'info'}`}
              >
                {list.length}
              </span>
            </h3>
            <ul role="list">
              {list.slice(0, 300).map((p, i) => (
                <li key={i}>
                  <button type="button" className="link st-problem" onClick={() => onPick(p)}>
                    {p.elements.length > 0 && <span className="mono">{p.elements.join(' — ')}: </span>}
                    {p.message}
                  </button>
                </li>
              ))}
            </ul>
            {list.length > 300 && <p className="muted small-note">And {list.length - 300} more.</p>}
          </section>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- totals

export function TotalsPanel({
  draft,
  check,
  selectedNode,
  paths,
  pathsNote,
}: {
  draft: Draft;
  check: CheckResult | null;
  selectedNode: string | null;
  paths: { rootId: string; cost: string; path: string[] }[] | null;
  pathsNote: string | null;
}) {
  const t = check?.totals;
  const regions = [
    ...draft.regions.map((r) => ({ id: r.id, label: r.label })),
    { id: '', label: 'No region' },
  ];
  return (
    <div className="st-totals">
      {t && (
        <>
          <p className="small-note">
            {t.nodes} nodes, {t.roots} roots, {t.edges} links. {t.byStatus.approved ?? 0} approved,{' '}
            {t.byStatus.drafted ?? 0} drafted, {t.byStatus.blank ?? 0} blank.
          </p>
          <table aria-label="Nodes by region and status">
            <thead>
              <tr>
                <th>Region</th>
                <th>Nodes</th>
                <th>Approved</th>
                <th>Drafted</th>
                <th>Blank</th>
              </tr>
            </thead>
            <tbody>
              {regions
                .filter((r) => (t.byRegion[r.id]?.total ?? 0) > 0 || r.id !== '')
                .map((r) => {
                  const x = t.byRegion[r.id] ?? { total: 0, approved: 0, drafted: 0, blank: 0 };
                  return (
                    <tr key={r.id}>
                      <td>{r.label}</td>
                      <td>{x.total}</td>
                      <td>{x.approved}</td>
                      <td>{x.drafted}</td>
                      <td>{x.blank}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
          <p className="small-note">
            {Object.entries(t.byCategory)
              .map(([c, n]) => `${n} × ${CATEGORY_LABEL[c as NodeCategory] ?? c}`)
              .join(', ')}
          </p>
        </>
      )}
      <h3>Cheapest path to the selected node</h3>
      {!selectedNode ? (
        <p className="muted small-note">Select one node to see what it costs from each root.</p>
      ) : pathsNote ? (
        <p className="muted small-note">{pathsNote}</p>
      ) : !paths ? (
        <p className="muted small-note">Working it out…</p>
      ) : !paths.length ? (
        <p className="small-note">No root reaches {selectedNode}.</p>
      ) : (
        <table aria-label="Path costs">
          <thead>
            <tr>
              <th>From</th>
              <th>Points</th>
              <th>Nodes on the way</th>
            </tr>
          </thead>
          <tbody>
            {paths.map((p) => (
              <tr key={p.rootId}>
                <td className="mono">{p.rootId}</td>
                <td>{p.cost}</td>
                <td>{p.path.length - 1}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- history

export interface HistoryEntry {
  id: number;
  revision: number;
  reason: string;
  note: string;
  at: number;
  by: string;
  nodes: number;
  edges: number;
  digest: string | null;
}
const REASON: Record<string, string> = {
  created: 'Created',
  autosave: 'Autosave',
  checkpoint: 'Checkpoint',
  import: 'Imported',
  before_restore: 'Before a restore or import',
  restore: 'Restored',
};

export function HistoryPanel({
  entries,
  readOnly,
  onCheckpoint,
  onRestore,
}: {
  entries: HistoryEntry[] | undefined;
  readOnly: boolean;
  onCheckpoint: (note: string) => void;
  onRestore: (e: HistoryEntry) => void;
}) {
  const [note, setNote] = useState('');
  return (
    <div className="st-history">
      {!readOnly && (
        <div className="row">
          <input
            aria-label="Checkpoint note"
            placeholder="Note (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="button"
            className="small"
            onClick={() => {
              onCheckpoint(note);
              setNote('');
            }}
          >
            Save a checkpoint
          </button>
        </div>
      )}
      {!entries ? (
        <p className="muted">Loading…</p>
      ) : (
        <table aria-label="Saved states">
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Nodes</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id}>
                <td>{new Date(e.at).toLocaleString('en-GB')}</td>
                <td>
                  {REASON[e.reason] ?? e.reason}
                  {e.note ? `: ${e.note}` : ''}
                </td>
                <td>{e.nodes}</td>
                <td>
                  {!readOnly && (
                    <button type="button" className="small" onClick={() => onRestore(e)}>
                      Go back to this
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------ import preview

export interface ImportPreviewResult {
  tree: {
    graphId: string;
    version: string;
    title: string;
    kind: string;
    roots: number;
    nodes: number;
    edges: number;
  };
  check: CheckResult;
}

const SHOWN = 8;

/**
 * Before a file replaces this tree: what the file holds and what the bridge's check says of it (its errors and
 * warnings, its blanks still to fill), with Replace and Cancel. Nothing is changed until Replace.
 */
export function ImportPreview({
  fileName,
  preview,
  current,
  busy,
  onReplace,
  onCancel,
}: {
  fileName: string;
  preview: ImportPreviewResult;
  current: Pick<Draft, 'graphId' | 'version'>;
  busy: boolean;
  onReplace: () => void;
  onCancel: () => void;
}) {
  const { tree, check } = preview;
  const errors = check.problems.filter((p) => p.severity === 'error');
  const warnings = check.problems.filter((p) => p.severity === 'warning');
  const s = check.totals.byStatus;
  const other = tree.graphId !== current.graphId || tree.version !== current.version;
  const list = (title: string, items: Problem[]) =>
    items.length > 0 && (
      <section aria-label={title}>
        <h3>{title}</h3>
        <ul className="st-preview-list">
          {items.slice(0, SHOWN).map((p, i) => (
            <li key={i}>
              {p.elements.length > 0 && <span className="mono">{p.elements.join(' — ')}: </span>}
              {p.message}
            </li>
          ))}
        </ul>
        {items.length > SHOWN && <p className="muted small-note">And {items.length - SHOWN} more.</p>}
      </section>
    );
  return (
    <div className="overlay" onKeyDown={(e) => e.key === 'Escape' && onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="import-preview-title">
        <h2 id="import-preview-title">Replace this tree with the file?</h2>
        <div className="dialog-body">
          <p>
            <span className="mono">{fileName}</span> holds <strong>{tree.title || tree.graphId}</strong>{' '}
            <span className="mono">
              {tree.graphId}@{tree.version}
            </span>{' '}
            ({tree.kind}): {tree.roots} roots, {tree.nodes} nodes, {tree.edges} links.
          </p>
          {other && (
            <p className="st-invalid">
              It is a different tree or version from this one (
              <span className="mono">
                {current.graphId}@{current.version}
              </span>
              ): replacing takes its id and version too.
            </p>
          )}
          <p role="status" className="row">
            <span className={`badge ${errors.length ? 'badge-bad' : 'badge-ok'}`}>
              {check.counts.errors} errors
            </span>
            <span className={`badge ${warnings.length ? 'badge-warn' : ''}`}>
              {check.counts.warnings} warnings
            </span>
            <span className="badge badge-info">{check.counts.incomplete} incomplete</span>
          </p>
          <p className="small-note">
            {s.approved ?? 0} approved, {s.drafted ?? 0} drafted, {s.blank ?? 0} blank.{' '}
            {check.complete ? 'Complete: every rule holds and nothing is blank.' : ''}
          </p>
          {list('Errors in the file', errors)}
          {list('Warnings in the file', warnings)}
          <p className="muted small-note">
            What this tree is now is kept in its history first, so you can go back to it.
          </p>
        </div>
        <div className="actions">
          <button type="button" autoFocus onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={busy} onClick={onReplace}>
            Replace
          </button>
        </div>
      </div>
    </div>
  );
}
