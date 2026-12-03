/**
 * T1 (ADR 0091): the Skill Tree Builder. `/skill-trees` lists the project's trees (new, import, export, delete);
 * `/skill-trees/<id>` is the builder: a canvas to lay the tree out on, a palette of every node category and root type,
 * an inspector, the live check (problems on the canvas and in a list), totals, the cheapest path to a node, and the
 * history of saved states. `?mode=view` opens the same tree read-only (the future viewer). Every change is saved by
 * itself shortly after it is made; nothing here reaches LegendKeeper (publishing a tree is T3).
 *
 * T2 (ADR 0092): agents' suggestions and questions are polled (never touching the draft or unsaved work), marked on the
 * canvas, counted in the toolbar and reviewed in the Review tab; `?node=<id>` opens the builder on a node's review.
 * The trees page lists what is open across the project's trees, by tree, region and agent.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { ApiError } from '../api';
import { Empty, ErrorNote, Loading, PageHeader, useAction, useConfirm, useToast } from '../components';
import { useProject, useProjectApi, useScopedApi } from '../project';
import { Link, useRoute } from '../router';
import {
  CATEGORY_LABEL,
  TREE_KINDS,
  addGroup,
  addNode,
  addRoot,
  anchorToCentre,
  applySuggestion,
  applyStat,
  approve,
  centreOf,
  clearContent,
  connect,
  copy,
  deleteElements,
  deleteGroup,
  detach,
  disconnect,
  duplicateGroup,
  elementIds,
  membersOf,
  moveElements,
  moveGroup,
  nearestAnchor,
  paste,
  placeElement,
  placeOnSlot,
  renameElement,
  search,
  setOrbits,
  setRegion,
  stamp,
  updateGroup,
  updateNodes,
  updateRoot,
  type Anchor,
  type CheckResult,
  type Clip,
  type Draft,
  type NodeContent,
  type Problem,
  type Suggestion,
  type TreeKind,
} from '../skilltree/model';
import { ReviewPanel, type ReviewActions } from '../skilltree/review';
import {
  buildScene,
  draw,
  drawMinimap,
  elementsIn,
  fitView,
  hitEdge,
  hitElement,
  hitGroup,
  toWorld,
  zoomAt,
  type Colours,
  type DrawStats,
  type Point,
  type View,
} from '../skilltree/render';
import {
  HistoryPanel,
  ImportPreview,
  Inspector,
  Palette,
  ProblemsPanel,
  TotalsPanel,
  type Armed,
  type HistoryEntry,
  type ImportPreviewResult,
  type InspectorActions,
} from '../skilltree/panels';

interface TreeSummary {
  id: string;
  graphId: string;
  version: string;
  title: string;
  kind: TreeKind;
  revision: number;
  updatedAt: number;
  updatedBy: string;
  nodes: number;
  edges: number;
  digest: string | null;
  /** T2: agents' open suggestions and questions on the tree. */
  open?: { suggestions: number; questions: number };
}

/** T2: how often the builder looks for agents' new suggestions and questions. */
export const REVIEW_POLL_MS = 10_000;

/** How long after the last change the draft is saved by itself. */
export const AUTOSAVE_MS = 800;
/** Edits to one stat form this close together are one undo step. */
const COALESCE_MS = 2000;
/** How many steps undo remembers. */
const UNDO_DEPTH = 200;

export function SkillTreesPage() {
  const { path } = useRoute();
  const id = path.startsWith('/skill-trees/') ? decodeURIComponent(path.slice('/skill-trees/'.length)) : null;
  return id ? <Builder id={id} /> : <TreeList />;
}

// --------------------------------------------------------------------------------------------------- list

function download(name: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportTree(api: ReturnType<typeof useProjectApi>, id: string) {
  const doc = await api.get<{ definition: { graphId: string; version: string } }>(
    `/skill-trees/${encodeURIComponent(id)}/export`,
  );
  download(
    `${doc.definition.graphId}-${doc.definition.version}.skill-tree.json`.replace(/[^A-Za-z0-9._-]/g, '_'),
    doc,
  );
}

function TreeList() {
  const { selected } = useProject();
  const list = useScopedApi<{ trees: TreeSummary[] }>('/skill-trees');
  const api = useProjectApi();
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const { navigate } = useRoute();
  const [graphId, setGraphId] = useState('');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<TreeKind>('combat');

  const create = async () => {
    const made = await run(() =>
      api.post<{ id: string }>('/skill-trees', { graphId: graphId.trim(), title, kind }),
    );
    if (made) navigate(`/skill-trees/${made.id}`);
  };
  const importFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const made = await run(
      () => api.post<{ id: string }>('/skill-trees/import', { document: text }),
      'Imported.',
    );
    if (made) navigate(`/skill-trees/${made.id}`);
  };
  const remove = async (t: TreeSummary) => {
    const ok = await confirm({
      title: `Delete ${t.title || t.graphId}?`,
      message: 'The draft, its layout and its whole history go. Export it first if you may want it again.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok && (await run(() => api.post(`/skill-trees/${t.id}/delete`, { confirm: true }), 'Deleted.')))
      list.reload();
  };

  return (
    <>
      <PageHeader title="Skill Trees" project={selected}>
        <label className="button">
          Import a file…
          <input
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => void importFile(e)}
            disabled={busy}
          />
        </label>
      </PageHeader>
      <p className="muted">
        Draft skill trees on a canvas: lay out the nodes, configure stat nodes on the spot, leave typed blanks
        for later, and see every rule checked as you go. Drafts stay on the bridge; nothing is sent to
        LegendKeeper.
      </p>
      <section className="card" aria-label="New tree">
        <h2>New tree</h2>
        <div className="row">
          <label>
            Graph id{' '}
            <input value={graphId} onChange={(e) => setGraphId(e.target.value)} placeholder="e.g. combat" />
          </label>
          <label>
            Title <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            Kind{' '}
            <select value={kind} onChange={(e) => setKind(e.target.value as TreeKind)}>
              {TREE_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="primary"
            disabled={busy || !graphId.trim()}
            onClick={() => void create()}
          >
            Create
          </button>
        </div>
        <p className="muted small-text">
          A combat or profession tree starts with the five attribute regions (STR, AGI, END, INT, MND) around
          a centre root.
        </p>
      </section>
      <section className="card" aria-label="Trees">
        <h2>Trees</h2>
        {list.error ? (
          <ErrorNote error={list.error} onRetry={list.reload} />
        ) : !list.data ? (
          <Loading />
        ) : !list.data.trees.length ? (
          <Empty>No skill trees yet.</Empty>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Tree</th>
                <th>Kind</th>
                <th>Nodes</th>
                <th>Links</th>
                <th>For review</th>
                <th>Last saved</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.trees.map((t) => (
                <tr key={t.id}>
                  <td>
                    <Link to={`/skill-trees/${t.id}`}>{t.title || t.graphId}</Link>{' '}
                    <span className="mono muted">
                      {t.graphId}@{t.version}
                    </span>
                  </td>
                  <td>{t.kind}</td>
                  <td>{t.nodes}</td>
                  <td>{t.edges}</td>
                  <td>
                    {t.open && t.open.suggestions + t.open.questions > 0 ? (
                      <span className="badge badge-info">
                        {t.open.suggestions} suggestions, {t.open.questions} questions
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>{new Date(t.updatedAt).toLocaleString('en-GB')}</td>
                  <td className="row">
                    <Link to={`/skill-trees/${t.id}?mode=view`}>View</Link>
                    <button
                      type="button"
                      className="small"
                      onClick={() => void run(() => exportTree(api, t.id))}
                    >
                      Export
                    </button>
                    <button type="button" className="small danger" onClick={() => void remove(t)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {list.data && list.data.trees.length > 0 && <ProjectReview trees={list.data.trees} />}
    </>
  );
}

interface ReviewItem extends Suggestion {
  tree: { id: string; title: string; graphId: string };
  region: string | null;
  nodeCategory: string;
  nodeStatus: string;
}

/** T2: agents' open suggestions and questions across the project's trees, filtered by tree, region and agent. */
function ProjectReview({ trees }: { trees: TreeSummary[] }) {
  const [tree, setTree] = useState('');
  const [region, setRegion] = useState('');
  const [agent, setAgent] = useState('');
  const params = new URLSearchParams();
  if (tree) params.set('tree', tree);
  if (region) params.set('region', region === '-' ? '' : region);
  if (agent) params.set('agent', agent);
  const query = params.toString();
  const review = useScopedApi<{ items: ReviewItem[]; agents: { id: string; label: string }[] }>(
    `/skill-trees/review${query ? `?${query}` : ''}`,
  );
  const regions = ['STR', 'AGI', 'END', 'INT', 'MND'];
  return (
    <section className="card" aria-label="Agents’ suggestions">
      <h2>Agents’ suggestions and questions</h2>
      <p className="muted small-text">
        What agents have submitted for the trees’ blanks, waiting for you. Open one to review it in the
        builder: nothing changes a tree until you approve it there.
      </p>
      <div className="row">
        <label className="inline small-text">
          Tree{' '}
          <select aria-label="Review: tree" value={tree} onChange={(e) => setTree(e.target.value)}>
            <option value="">All</option>
            {trees.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title || t.graphId}
              </option>
            ))}
          </select>
        </label>
        <label className="inline small-text">
          Region{' '}
          <select aria-label="Review: region" value={region} onChange={(e) => setRegion(e.target.value)}>
            <option value="">All</option>
            {regions.map((r) => (
              <option key={r}>{r}</option>
            ))}
            <option value="-">No region</option>
          </select>
        </label>
        <label className="inline small-text">
          Agent{' '}
          <select aria-label="Review: agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">All</option>
            {(review.data?.agents ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {review.error ? (
        <ErrorNote error={review.error} onRetry={review.reload} />
      ) : !review.data ? (
        <Loading />
      ) : !review.data.items.length ? (
        <Empty>Nothing is waiting for review.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Tree</th>
              <th>Node</th>
              <th>Region</th>
              <th>What</th>
              <th>Agent</th>
              <th>When</th>
            </tr>
          </thead>
          <tbody>
            {review.data.items.map((s) => (
              <tr key={s.id}>
                <td>{s.tree.title || s.tree.graphId}</td>
                <td>
                  <Link to={`/skill-trees/${s.tree.id}?node=${encodeURIComponent(s.nodeId)}`}>
                    <span className="mono">{s.nodeId}</span>
                  </Link>{' '}
                  <span className="muted small-text">{s.nodeCategory}</span>
                </td>
                <td>{s.region ?? '—'}</td>
                <td>
                  {s.kind === 'question' ? (
                    <span className="badge badge-warn">Question</span>
                  ) : (
                    <span className="badge badge-info">{s.revision ? 'Revision' : 'Suggestion'}</span>
                  )}
                </td>
                <td>{s.agent.label}</td>
                <td>{new Date(s.createdAt).toLocaleString('en-GB')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ builder

type SaveState = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'error';

interface Loaded {
  id: string;
  revision: number;
  draft: Draft;
  check: CheckResult;
}

function Builder({ id }: { id: string }) {
  const { query } = useRoute();
  const readOnly = query.get('mode') === 'view';
  const tree = useScopedApi<Loaded>(`/skill-trees/${encodeURIComponent(id)}`);
  // The editor works on the tree as first loaded; a later load (the live stream starting afresh) is ignored unless the
  // editor asked for it (after a restore, an import, or to resolve a conflict), so unsaved work and undo are never lost.
  const [shown, setShown] = useState<{ loaded: Loaded; epoch: number } | null>(null);
  const wanted = useRef(true);
  useEffect(() => {
    if (!tree.data || !wanted.current) return;
    wanted.current = false;
    const loaded = tree.data;
    setShown((s) => ({ loaded, epoch: (s?.epoch ?? 0) + 1 }));
  }, [tree.data]);
  const reload = useCallback(() => {
    wanted.current = true;
    tree.reload();
  }, [tree]);
  if (tree.error && !shown) return <ErrorNote error={tree.error} onRetry={tree.reload} />;
  if (!shown) return <Loading what="Loading the tree…" />;
  return (
    <Editor
      key={shown.epoch}
      loaded={shown.loaded}
      readOnly={readOnly}
      reload={reload}
      focus={query.get('node')}
    />
  );
}

const cssColour = (name: string, fallback: string) =>
  (typeof window !== 'undefined' &&
    getComputedStyle(document.documentElement).getPropertyValue(name).trim()) ||
  fallback;
const readColours = (): Colours => ({
  bg: cssColour('--panel-2', '#faf9f6'),
  panel: cssColour('--panel', '#ffffff'),
  ink: cssColour('--ink', '#1d1d1b'),
  muted: cssColour('--muted', '#5d5b55'),
  line: cssColour('--line', '#dedbd3'),
  accent: cssColour('--accent', '#2f5d50'),
  bad: cssColour('--bad', '#a52a2a'),
  warn: cssColour('--warn', '#8a5a00'),
  info: cssColour('--info', '#1f5f99'),
});

type Gesture =
  | { kind: 'pan'; start: Point; view: View; moved: boolean }
  | { kind: 'drag'; start: Point; ids: Set<string>; moved: boolean }
  | { kind: 'group'; start: Point; group: string; ids: Set<string>; moved: boolean }
  | { kind: 'link'; from: string }
  | { kind: 'marquee'; a: Point; add: boolean }
  | { kind: 'minimap' };

interface Overlay {
  drag: { ids: ReadonlySet<string>; dx: number; dy: number } | null;
  dragGroup: string | null;
  link: { from: string; to: Point } | null;
  marquee: { a: Point; b: Point } | null;
  ghost: Point | null;
  snap: Point | null;
  hover: string | null;
}
const NO_OVERLAY: Overlay = {
  drag: null,
  dragGroup: null,
  link: null,
  marquee: null,
  ghost: null,
  snap: null,
  hover: null,
};

/** World-unit reach for snapping onto an orbit slot. */
const SNAP_REACH = 36;
/** What placing an element on an anchor sets in its layout. */
const anchorPlace = (a: Anchor) => ({ group: a.group, orbit: a.orbit, slot: a.slot, centre: a.centre });

function Editor({
  loaded,
  readOnly,
  reload,
  focus,
}: {
  loaded: Loaded;
  readOnly: boolean;
  reload: () => void;
  /** T2: a node to open on, in the Review tab (`?node=`). */
  focus?: string | null;
}) {
  const api = useProjectApi();
  const toast = useToast();
  const confirm = useConfirm();
  const { run } = useAction();
  const base = `/skill-trees/${encodeURIComponent(loaded.id)}`;

  // ---- the draft, undo and redo
  const [draft, setDraft] = useState<Draft>(loaded.draft);
  const past = useRef<Draft[]>([]);
  const future = useRef<Draft[]>([]);
  const [, setUndoTick] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [check, setCheck] = useState<CheckResult | null>(loaded.check);
  const revision = useRef(loaded.revision);
  const [shownRevision, setShownRevision] = useState(loaded.revision);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // Edits made as the owner types in a form (`coalesce`) share one undo step while they follow each other closely.
  const lastEdit = useRef<{ key: string; at: number } | null>(null);
  const commit = useCallback(
    (next: Draft, coalesce?: string) => {
      if (readOnly || next === draftRef.current) return;
      const at = Date.now();
      const merge =
        coalesce !== undefined &&
        past.current.length > 0 &&
        lastEdit.current?.key === coalesce &&
        at - lastEdit.current.at < COALESCE_MS;
      lastEdit.current = coalesce === undefined ? null : { key: coalesce, at };
      if (!merge) {
        past.current.push(draftRef.current);
        if (past.current.length > UNDO_DEPTH) past.current.shift();
      }
      future.current = [];
      setDraft(next);
      setSaveState((s) => (s === 'conflict' ? s : 'unsaved'));
      setUndoTick((t) => t + 1);
    },
    [readOnly],
  );
  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    lastEdit.current = null;
    future.current.push(draftRef.current);
    setDraft(prev);
    setSaveState((s) => (s === 'conflict' ? s : 'unsaved'));
    setUndoTick((t) => t + 1);
  }, []);
  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    lastEdit.current = null;
    past.current.push(draftRef.current);
    setDraft(next);
    setSaveState((s) => (s === 'conflict' ? s : 'unsaved'));
    setUndoTick((t) => t + 1);
  }, []);

  // ---- autosave: one save in flight at a time; a change while saving is saved straight after.
  const saving = useRef(false);
  const save = useCallback(async () => {
    if (readOnly || saving.current) return;
    saving.current = true;
    const sent = draftRef.current;
    setSaveState('saving');
    try {
      const r = await api.put<{ revision: number; check: CheckResult }>(base, {
        baseRevision: revision.current,
        draft: sent,
      });
      revision.current = r.revision;
      setShownRevision(r.revision);
      setCheck(r.check);
      setSaveState(draftRef.current === sent ? 'saved' : 'unsaved');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'REVISION_CONFLICT') setSaveState('conflict');
      else {
        setSaveState('error');
        toast('error', e instanceof Error ? e.message : String(e));
      }
    } finally {
      saving.current = false;
    }
  }, [api, base, readOnly, toast]);
  useEffect(() => {
    if (saveState !== 'unsaved') return;
    const t = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [draft, saveState, save]);
  // Leaving with a change not saved yet: the browser asks first.
  useEffect(() => {
    const on = (e: BeforeUnloadEvent) => {
      if (saveState === 'unsaved' || saveState === 'saving' || saveState === 'conflict') e.preventDefault();
    };
    window.addEventListener('beforeunload', on);
    return () => window.removeEventListener('beforeunload', on);
  }, [saveState]);
  const overwrite = async () => {
    const ok = await confirm({
      title: 'Keep your version?',
      message:
        'The tree was changed elsewhere since you loaded it. Saving yours replaces that change (it stays in the history).',
      confirmLabel: 'Save mine',
      danger: true,
    });
    if (!ok) return;
    const latest = await run(() => api.get<Loaded>(base));
    if (!latest) return;
    revision.current = latest.revision;
    setSaveState('unsaved');
  };

  // ---- selection and tools
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [selectedEdge, setSelectedEdge] = useState<readonly [string, string] | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [armed, setArmed] = useState<Armed | null>(null);
  const [tool, setTool] = useState<'select' | 'link'>('select');
  const [snap, setSnap] = useState(true);
  const [region, setCurrentRegion] = useState<string | null>(null);
  const [tab, setTab] = useState<'inspector' | 'review' | 'problems' | 'totals' | 'history'>(
    focus ? 'review' : 'inspector',
  );
  const clip = useRef<Clip | null>(null);
  const selectOnly = useCallback((ids: Iterable<string>) => {
    setSelection(new Set(ids));
    setSelectedEdge(null);
    setSelectedGroup(null);
  }, []);
  // Elements gone from the draft (undo, delete) leave the selection.
  useEffect(() => {
    const ids = new Set(elementIds(draft));
    setSelection((s) => ([...s].every((x) => ids.has(x)) ? s : new Set([...s].filter((x) => ids.has(x)))));
    if (selectedGroup && !draft.layout.groups.some((g) => g.id === selectedGroup)) setSelectedGroup(null);
    if (selectedEdge && !draft.edges.some(([a, b]) => a === selectedEdge[0] && b === selectedEdge[1]))
      setSelectedEdge(null);
  }, [draft, selectedGroup, selectedEdge]);

  // ---- the canvas
  const scene = useMemo(() => buildScene(draft), [draft]);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const mini = useRef<HTMLCanvasElement>(null);
  const size = useRef({ w: 800, h: 600, dpr: 1 });
  const view = useRef<View>(fitView(scene, 800, 600));
  const overlay = useRef<Overlay>(NO_OVERLAY);
  const colours = useRef<Colours>(readColours());
  const miniMap = useRef<((sx: number, sy: number) => Point) | null>(null);
  const [stats, setStats] = useState<DrawStats | null>(null);
  const frame = useRef(0);
  const marks = useMemo(() => {
    const m = new Map<string, 'error' | 'warning' | 'incomplete'>();
    const rank = { error: 3, warning: 2, incomplete: 1 } as const;
    const edges = new Set<string>();
    for (const p of check?.problems ?? []) {
      for (const el of p.elements) {
        const had = m.get(el);
        if (!had || rank[had] < rank[p.severity]) m.set(el, p.severity);
      }
      if (p.edge) {
        edges.add(`${p.edge[0]}\u0000${p.edge[1]}`);
        edges.add(`${p.edge[1]}\u0000${p.edge[0]}`);
      }
    }
    return { m, edges };
  }, [check]);
  const [pathIds, setPathIds] = useState<ReadonlySet<string>>(new Set());

  // ---- T2: agents' open suggestions and questions, polled. Only this list changes: never the draft or unsaved work.
  const [openItems, setOpenItems] = useState<Suggestion[] | undefined>(undefined);
  const loadOpen = useCallback(() => {
    api
      .get<{ suggestions: Suggestion[] }>(`${base}/suggestions?status=open`)
      .then((r) => setOpenItems(r.suggestions))
      .catch(() => setOpenItems((s) => s ?? []));
  }, [api, base]);
  useEffect(() => {
    loadOpen();
    const t = setInterval(loadOpen, REVIEW_POLL_MS);
    return () => clearInterval(t);
  }, [loadOpen]);
  // What is open now: a suggestion a node has taken up (approved here, not yet saved or recorded) is no longer open,
  // and one on a node that is gone is not shown.
  const open = useMemo(() => {
    if (!openItems) return undefined;
    const taken = new Set(draft.nodes.map((n) => n.suggestion).filter((x): x is string => !!x));
    const nodes = new Set(draft.nodes.map((n) => n.nodeId));
    return openItems.filter((s) => nodes.has(s.nodeId) && !taken.has(s.id));
  }, [openItems, draft]);
  const flags = useMemo(() => {
    const m = new Map<string, 'suggestion' | 'question'>();
    for (const s of open ?? [])
      if (s.kind === 'question' || !m.has(s.nodeId))
        m.set(s.nodeId, s.kind === 'question' ? 'question' : 'suggestion');
    return m;
  }, [open]);

  const live = useRef({ selection, selectedEdge, selectedGroup, marks, pathIds, flags });
  live.current = { selection, selectedEdge, selectedGroup, marks, pathIds, flags };

  const paint = useCallback(() => {
    frame.current = 0;
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const { w, h, dpr } = size.current;
    const o = overlay.current;
    const l = live.current;
    const s = draw(ctx, sceneRef.current, {
      view: view.current,
      width: w,
      height: h,
      dpr,
      colours: colours.current,
      selection: l.selection,
      selectedEdge: l.selectedEdge,
      selectedGroup: l.selectedGroup,
      hover: o.hover,
      marks: l.marks.m,
      edgeMarks: l.marks.edges,
      drag: o.drag,
      dragGroup: o.dragGroup,
      link: o.link,
      marquee: o.marquee,
      ghost: o.ghost,
      snap: o.snap,
      path: l.pathIds,
      flags: l.flags,
    });
    c.dataset.flagged = String(l.flags.size);
    c.dataset.drawMs = s.ms.toFixed(2);
    c.dataset.drawnNodes = String(s.nodes);
    c.dataset.drawnEdges = String(s.edges);
    const m = mini.current;
    const mctx = m?.getContext('2d');
    if (m && mctx)
      miniMap.current = drawMinimap(
        mctx,
        sceneRef.current,
        view.current,
        w,
        h,
        200,
        140,
        dpr,
        colours.current,
      );
    setStats((prev) => (prev && Math.abs(prev.ms - s.ms) < 0.5 && prev.nodes === s.nodes ? prev : s));
  }, []);
  const repaint = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(paint);
  }, [paint]);
  useEffect(repaint, [scene, selection, selectedEdge, selectedGroup, marks, pathIds, flags, repaint]);

  // The canvas follows its box's size (and the screen's pixel ratio).
  useEffect(() => {
    const el = wrap.current;
    const c = canvas.current;
    if (!el || !c) return;
    let first = true;
    const fit = () => {
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(200, Math.round(r.width));
      const h = Math.max(200, Math.round(r.height));
      size.current = { w, h, dpr };
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
      const m = mini.current;
      if (m) {
        m.width = 200 * dpr;
        m.height = 140 * dpr;
      }
      if (first) {
        view.current = fitView(sceneRef.current, w, h);
        first = false;
      }
      paint();
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [paint]);
  // A change of theme recolours it.
  useEffect(() => {
    const mo = new MutationObserver(() => {
      colours.current = readColours();
      repaint();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, [repaint]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const centreOn = useCallback(
    (ids: string[]) => {
      const points = ids.map((x) => sceneRef.current.positions.get(x)).filter((p): p is Point => !!p);
      if (!points.length) return;
      const x = points.reduce((a, p) => a + p.x, 0) / points.length;
      const y = points.reduce((a, p) => a + p.y, 0) / points.length;
      view.current = { x, y, scale: Math.max(view.current.scale, 0.7) };
      repaint();
    },
    [repaint],
  );

  // ---- editing helpers
  const now = () => Date.now();
  const placeAt = (p: Point) => {
    const d = draftRef.current;
    const anchor = snap ? nearestAnchor(d, p.x, p.y, SNAP_REACH) : null;
    return { x: anchor?.x ?? p.x, y: anchor?.y ?? p.y, anchor };
  };
  const place = (a: Armed, p: Point) => {
    const d = draftRef.current;
    if (a.kind === 'group') {
      const made = addGroup(d, p.x, p.y, region);
      commit(made.draft);
      setSelection(new Set());
      setSelectedGroup(made.id);
      return;
    }
    const at = placeAt(p);
    const made =
      a.kind === 'node'
        ? addNode(d, {
            category: a.category,
            x: at.x,
            y: at.y,
            region,
            now: now(),
            ...(at.anchor ? { place: anchorPlace(at.anchor) } : {}),
          })
        : addRoot(d, { type: a.type, x: at.x, y: at.y, region });
    const next =
      at.anchor && a.kind === 'root' ? placeElement(made.draft, made.id, anchorPlace(at.anchor)) : made.draft;
    commit(next);
    selectOnly([made.id]);
  };
  const removeSelected = useCallback(() => {
    const d = draftRef.current;
    if (selectedEdge) commit(disconnect(d, selectedEdge[0], selectedEdge[1]));
    else if (selectedGroup) commit(deleteGroup(d, selectedGroup));
    else if (selection.size) commit(deleteElements(d, selection));
  }, [commit, selection, selectedEdge, selectedGroup]);
  const pasteClip = useCallback(
    (c: Clip, dx = 60, dy = 60) => {
      const made = paste(draftRef.current, c, dx, dy);
      commit(made.draft);
      selectOnly(made.ids);
    },
    [commit, selectOnly],
  );

  const act: InspectorActions = {
    change: (next, failure) => {
      const d = next(draftRef.current);
      if (d) commit(d);
      else if (failure) toast('error', failure);
    },
    rename: (from, to) => {
      const d = renameElement(draftRef.current, from, to);
      if (!d) return 'That id cannot be used.';
      commit(d);
      setSelection((s) => (s.has(from) ? new Set([...s].map((x) => (x === from ? to : x))) : s));
      return null;
    },
    applyStat: (ids, c, live) =>
      commit(
        applyStat(draftRef.current, ids, c, now()),
        live ? `stat:${[...ids].sort().join(',')}` : undefined,
      ),
    setRegion: (ids, r) => commit(setRegion(draftRef.current, ids, r)),
    setNodes: (ids, patch) => commit(updateNodes(draftRef.current, ids, patch)),
    setRoot: (rid, patch) => commit(updateRoot(draftRef.current, rid, patch)),
    approve: (ids) => commit(approve(draftRef.current, ids, now())),
    clear: (ids) => commit(clearContent(draftRef.current, ids)),
    remove: (ids) => commit(deleteElements(draftRef.current, ids)),
    removeEdge: (e) => commit(disconnect(draftRef.current, e[0], e[1])),
    setOrbits: (g, orbits) => commit(setOrbits(draftRef.current, g, orbits)),
    updateGroup: (g, patch) => commit(updateGroup(draftRef.current, g, patch)),
    deleteGroup: (g) => commit(deleteGroup(draftRef.current, g)),
    stamp: (s) => {
      const made = stamp(draftRef.current, s, now());
      if ('error' in made) return made.error;
      commit(made.draft);
      setSelection(new Set(made.ids));
      return null;
    },
    anchor: (id, group) => {
      const made = anchorToCentre(draftRef.current, id, group);
      if ('error' in made) return made.error;
      commit(made.draft);
      return null;
    },
    placeOnSlot: (id, group, orbit, slot) => {
      const made = placeOnSlot(draftRef.current, id, group, orbit, slot);
      if ('error' in made) return made.error;
      commit(made.draft);
      return null;
    },
    detach: (ids) => commit(detach(draftRef.current, ids)),
    selectGroup: (group) => {
      setSelection(new Set());
      setSelectedEdge(null);
      setSelectedGroup(group);
    },
    duplicateGroup: (group) => {
      const made = duplicateGroup(draftRef.current, group, 60, 60);
      if (!made) return;
      commit(made.draft);
      setSelection(new Set(made.ids));
      setSelectedGroup(made.group);
    },
    setLabel: (eid, label) =>
      commit({
        ...draftRef.current,
        layout: {
          ...draftRef.current.layout,
          nodes: {
            ...draftRef.current.layout.nodes,
            [eid]: { ...draftRef.current.layout.nodes[eid]!, label },
          },
        },
      }),
  };

  // ---- pointer gestures on the canvas
  const gesture = useRef<Gesture | null>(null);
  const local = (e: { clientX: number; clientY: number }): Point => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const world = (sp: Point): Point => toWorld(view.current, size.current.w, size.current.h, sp.x, sp.y);
  const reach = () => 6 / view.current.scale;

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    canvas.current?.focus();
    canvas.current?.setPointerCapture?.(e.pointerId);
    const sp = local(e);
    const p = world(sp);
    const s = sceneRef.current;
    if (e.button === 1) {
      gesture.current = { kind: 'pan', start: sp, view: view.current, moved: true };
      return;
    }
    if (armed && !readOnly) {
      place(armed, p);
      if (!e.shiftKey) setArmed(null);
      overlay.current = { ...overlay.current, ghost: null, snap: null };
      return;
    }
    const hit = hitElement(s, p, reach());
    if (hit && !readOnly && (tool === 'link' || e.altKey)) {
      gesture.current = { kind: 'link', from: hit };
      overlay.current = { ...overlay.current, link: { from: hit, to: p } };
      repaint();
      return;
    }
    if (hit) {
      let ids: Set<string>;
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        ids = new Set(selection);
        if (ids.has(hit)) ids.delete(hit);
        else ids.add(hit);
      } else ids = selection.has(hit) ? new Set(selection) : new Set([hit]);
      selectOnly(ids);
      if (!readOnly && ids.has(hit)) {
        // A node anchored to a group's centre is the group's handle: dragging it alone moves the whole group.
        const held = ids.size === 1 ? centreOf(draftRef.current, hit) : null;
        gesture.current = held
          ? {
              kind: 'group',
              start: p,
              group: held,
              ids: new Set(membersOf(draftRef.current, held)),
              moved: false,
            }
          : { kind: 'drag', start: p, ids, moved: false };
      }
      return;
    }
    const g = hitGroup(s, p, 12 / view.current.scale);
    if (g) {
      setSelection(new Set());
      setSelectedEdge(null);
      setSelectedGroup(g);
      if (!readOnly) {
        const ids = new Set(
          Object.entries(draftRef.current.layout.nodes)
            .filter(([, l]) => l.group === g)
            .map(([k]) => k),
        );
        gesture.current = { kind: 'group', start: p, group: g, ids, moved: false };
      }
      return;
    }
    const edge = hitEdge(s, p, reach());
    if (edge) {
      setSelection(new Set());
      setSelectedGroup(null);
      setSelectedEdge(edge);
      return;
    }
    if (e.shiftKey) {
      gesture.current = { kind: 'marquee', a: p, add: true };
      return;
    }
    gesture.current = { kind: 'pan', start: sp, view: view.current, moved: false };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sp = local(e);
    const p = world(sp);
    const g = gesture.current;
    const o = overlay.current;
    if (!g) {
      if (armed && !readOnly) {
        const at = armed.kind === 'group' ? { x: p.x, y: p.y, anchor: null } : placeAt(p);
        overlay.current = {
          ...o,
          ghost: { x: at.x, y: at.y },
          snap: at.anchor ? { x: at.x, y: at.y } : null,
          hover: null,
        };
      } else {
        const hover = hitElement(sceneRef.current, p, reach());
        if (hover === o.hover) return;
        overlay.current = { ...o, hover, ghost: null, snap: null };
      }
      repaint();
      return;
    }
    switch (g.kind) {
      case 'pan': {
        const dx = sp.x - g.start.x,
          dy = sp.y - g.start.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) g.moved = true;
        view.current = { ...g.view, x: g.view.x - dx / g.view.scale, y: g.view.y - dy / g.view.scale };
        break;
      }
      case 'drag':
      case 'group': {
        const dx = p.x - g.start.x,
          dy = p.y - g.start.y;
        if (Math.hypot(dx, dy) * view.current.scale > 3) g.moved = true;
        if (!g.moved) return;
        let snapAt: Point | null = null;
        if (g.kind === 'drag' && snap && g.ids.size === 1) {
          const only = [...g.ids][0]!;
          const from = sceneRef.current.positions.get(only)!;
          const anchor = nearestAnchor(draftRef.current, from.x + dx, from.y + dy, SNAP_REACH, g.ids);
          if (anchor) snapAt = { x: anchor.x, y: anchor.y };
        }
        overlay.current = {
          ...o,
          drag: { ids: g.ids, dx, dy },
          dragGroup: g.kind === 'group' ? g.group : null,
          snap: snapAt,
        };
        break;
      }
      case 'link': {
        const to = hitElement(sceneRef.current, p, reach());
        overlay.current = { ...o, link: { from: g.from, to: p }, hover: to };
        break;
      }
      case 'marquee':
        overlay.current = { ...o, marquee: { a: g.a, b: p } };
        break;
      case 'minimap':
        break;
    }
    repaint();
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const g = gesture.current;
    gesture.current = null;
    const p = world(local(e));
    const d = draftRef.current;
    if (g?.kind === 'pan' && !g.moved) {
      setSelection(new Set());
      setSelectedEdge(null);
      setSelectedGroup(null);
    } else if (g?.kind === 'drag' && g.moved) {
      const dx = p.x - g.start.x,
        dy = p.y - g.start.y;
      const only = g.ids.size === 1 ? [...g.ids][0]! : null;
      const from = only ? sceneRef.current.positions.get(only) : undefined;
      const anchor =
        only && from && snap ? nearestAnchor(d, from.x + dx, from.y + dy, SNAP_REACH, g.ids) : null;
      if (only && anchor) commit(placeElement(d, only, { x: anchor.x, y: anchor.y, ...anchorPlace(anchor) }));
      else commit(moveElements(d, g.ids, dx, dy));
    } else if (g?.kind === 'group' && g.moved) {
      commit(moveGroup(d, g.group, p.x - g.start.x, p.y - g.start.y));
    } else if (g?.kind === 'link') {
      const to = hitElement(sceneRef.current, p, reach());
      if (to && to !== g.from) {
        if (d.edges.some(([a, b]) => (a === g.from && b === to) || (a === to && b === g.from)))
          toast('error', 'Those two are already linked.');
        else commit(connect(d, g.from, to));
      }
    } else if (g?.kind === 'marquee') {
      const inside = elementsIn(sceneRef.current, g.a, p);
      selectOnly(g.add ? new Set([...selection, ...inside]) : inside);
    }
    overlay.current = {
      ...overlay.current,
      drag: null,
      dragGroup: null,
      link: null,
      marquee: null,
      snap: null,
    };
    repaint();
  };

  // Wheel zoom: a native listener, as React's is passive and cannot stop the page scrolling.
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const on = (e: WheelEvent) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
      view.current = zoomAt(
        view.current,
        size.current.w,
        size.current.h,
        e.clientX - r.left,
        e.clientY - r.top,
        factor,
      );
      repaint();
    };
    c.addEventListener('wheel', on, { passive: false });
    return () => c.removeEventListener('wheel', on);
  }, [repaint]);

  const onMinimap = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.type === 'pointermove' && e.buttons !== 1) return;
    const r = e.currentTarget.getBoundingClientRect();
    const to = miniMap.current?.(e.clientX - r.left, e.clientY - r.top);
    if (!to) return;
    view.current = { ...view.current, x: to.x, y: to.y };
    repaint();
  };

  // ---- keyboard
  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (key === 'escape') {
      setArmed(null);
      setTool('select');
      selectOnly([]);
      overlay.current = NO_OVERLAY;
      repaint();
    } else if (key === 'f' && !mod) {
      view.current = fitView(sceneRef.current, size.current.w, size.current.h);
      repaint();
    } else if (mod && key === 'a') selectOnly(elementIds(draftRef.current));
    else if (readOnly) return;
    else if (key === 'delete' || key === 'backspace') removeSelected();
    else if (mod && key === 'z' && !e.shiftKey) undo();
    else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) redo();
    else if (mod && key === 'c' && selection.size) clip.current = copy(draftRef.current, selection);
    else if (mod && key === 'x' && selection.size) {
      clip.current = copy(draftRef.current, selection);
      removeSelected();
    } else if (mod && key === 'v' && clip.current) pasteClip(clip.current);
    else if (mod && key === 'd' && selection.size) pasteClip(copy(draftRef.current, selection));
    else if (!mod && key === 'l') setTool((t) => (t === 'link' ? 'select' : 'link'));
    else if (!mod && key === 'v') setTool('select');
    else if (!mod && key === 's') setSnap((x) => !x);
    else return;
    e.preventDefault();
  };

  // ---- search
  const [query, setQuery] = useState('');
  const found = useMemo(() => search(draft, query, 30), [draft, query]);
  const pick = (ids: string[]) => {
    selectOnly(ids);
    centreOn(ids);
    setTab('inspector');
  };

  // ---- the cheapest path to the one selected node (worked out on the saved draft)
  const selectedNode = selection.size === 1 ? [...selection][0]! : null;
  const isNode = selectedNode !== null && draft.nodes.some((n) => n.nodeId === selectedNode);
  const [paths, setPaths] = useState<{ rootId: string; cost: string; path: string[] }[] | null>(null);
  const [pathsNote, setPathsNote] = useState<string | null>(null);
  useEffect(() => {
    setPaths(null);
    setPathIds(new Set());
    if (!isNode || !selectedNode) return setPathsNote(null);
    if (saveState !== 'saved') return setPathsNote('Shown once the latest change is saved.');
    setPathsNote(null);
    let live = true;
    api
      .post<{ paths: { rootId: string; cost: string; path: string[] }[] }>(`${base}/paths`, {
        node: selectedNode,
      })
      .then((r) => {
        if (!live) return;
        setPaths(r.paths);
        setPathIds(new Set(r.paths[0]?.path ?? []));
      })
      .catch((e: unknown) => live && setPathsNote(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [api, base, isNode, selectedNode, saveState, shownRevision]);

  // ---- T2: reviewing agents' suggestions and questions
  const [nodeHistory, setNodeHistory] = useState<Suggestion[] | undefined>(undefined);
  const reviewNode = isNode ? selectedNode : null;
  const loadNodeHistory = useCallback(() => {
    if (!reviewNode) return setNodeHistory(undefined);
    api
      .get<{ suggestions: Suggestion[] }>(`${base}/suggestions?node=${encodeURIComponent(reviewNode)}`)
      .then((r) => setNodeHistory(r.suggestions))
      .catch(() => setNodeHistory([]));
  }, [api, base, reviewNode]);
  useEffect(() => {
    setNodeHistory(undefined);
    if (tab === 'review') loadNodeHistory();
  }, [tab, loadNodeHistory, openItems, shownRevision]);
  // Opened on a node (`?node=`): select it and show it, once the canvas is laid out.
  const focused = useRef(false);
  useEffect(() => {
    if (focused.current || !focus || !draftRef.current.nodes.some((n) => n.nodeId === focus)) return;
    focused.current = true;
    selectOnly([focus]);
    centreOn([focus]);
  }, [focus, selectOnly, centreOn]);
  const decided = (msg: string) => {
    loadOpen();
    loadNodeHistory();
    toast('ok', msg);
    return true;
  };
  const review: ReviewActions = {
    pick: (id) => {
      selectOnly([id]);
      centreOn([id]);
    },
    approve: (s: Suggestion, content?: NodeContent) => {
      if (readOnly) return;
      if (!draftRef.current.nodes.some((n) => n.nodeId === s.nodeId))
        return toast('error', 'That node is no longer in the tree.');
      commit(applySuggestion(draftRef.current, s, Date.now(), content ?? s.content));
      toast(
        'ok',
        content ? 'Approved with your edits (Undo takes it back).' : 'Approved (Undo takes it back).',
      );
    },
    reject: async (s, note) =>
      !!(await run(() => api.post(`${base}/suggestions/${s.id}/reject`, { note }))) &&
      decided('Rejected; the agent will read your note.'),
    answer: async (s, answer) =>
      !!(await run(() => api.post(`${base}/suggestions/${s.id}/answer`, { note: answer }))) &&
      decided('Answered.'),
    reopen: async (s) =>
      !!(await run(() => api.post(`${base}/suggestions/${s.id}/reopen`, {}))) && decided('Reopened.'),
  };
  const openHere = reviewNode ? (open ?? []).filter((s) => s.nodeId === reviewNode).length : 0;

  // ---- history
  const [history, setHistory] = useState<HistoryEntry[] | undefined>(undefined);
  const loadHistory = useCallback(() => {
    api
      .get<{ history: HistoryEntry[] }>(`${base}/history`)
      .then((r) => setHistory(r.history))
      .catch(() => setHistory([]));
  }, [api, base]);
  useEffect(() => {
    if (tab === 'history') loadHistory();
  }, [tab, loadHistory, shownRevision]);
  const checkpoint = async (note: string) => {
    if (saveState !== 'saved') await save();
    if (await run(() => api.post(`${base}/checkpoint`, { note }), 'Checkpoint saved.')) loadHistory();
  };
  const restore = async (h: HistoryEntry) => {
    const ok = await confirm({
      title: 'Go back to this saved state?',
      message: `The tree becomes what it was on ${new Date(h.at).toLocaleString('en-GB')}. What it is now is kept in the history first, so you can come back to it.`,
      confirmLabel: 'Go back',
    });
    if (
      ok &&
      (await run(() => api.post(`${base}/restore`, { revisionId: h.id, confirm: true }), 'Restored.'))
    )
      reload();
  };

  // ---- import into this tree, export
  // Import over this tree: the file is checked first and shown (ImportPreview); only Replace changes the tree.
  const [pendingImport, setPendingImport] = useState<{
    name: string;
    text: string;
    preview: ImportPreviewResult;
  } | null>(null);
  const [replacing, setReplacing] = useState(false);
  const importInto = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const preview = await run(() =>
      api.post<ImportPreviewResult>('/skill-trees/import/preview', { document: text }),
    );
    if (preview) setPendingImport({ name: file.name, text, preview });
  };
  const replaceWithImport = async () => {
    if (!pendingImport) return;
    setReplacing(true);
    try {
      // Changes not saved yet are saved first, so the history keeps them too.
      if (saveState === 'unsaved') await save();
      const done = await run(
        () =>
          api.post('/skill-trees/import', { document: pendingImport.text, into: loaded.id, confirm: true }),
        'Imported.',
      );
      if (done) {
        setPendingImport(null);
        reload();
      }
    } finally {
      setReplacing(false);
    }
  };

  const counts = check?.counts;
  const saveLabel: Record<SaveState, string> = {
    saved: 'All changes saved',
    unsaved: 'Unsaved changes…',
    saving: 'Saving…',
    conflict: 'Not saved: changed elsewhere',
    error: 'Not saved',
  };

  return (
    <div className="st-builder" data-readonly={readOnly || undefined}>
      {pendingImport && (
        <ImportPreview
          fileName={pendingImport.name}
          preview={pendingImport.preview}
          current={draft}
          busy={replacing}
          onReplace={() => void replaceWithImport()}
          onCancel={() => setPendingImport(null)}
        />
      )}
      <header className="st-top">
        <div className="st-title">
          <Link to="/skill-trees">Skill Trees</Link> › <strong>{draft.title || draft.graphId}</strong>{' '}
          <span className="mono muted">
            {draft.graphId}@{draft.version}
          </span>{' '}
          <span className="badge">{draft.kind}</span> <span className="badge">{draft.ruleVersion}</span>
          {readOnly && <span className="badge badge-info">Read-only</span>}
        </div>
        <div className="st-status-line" role="status">
          {counts && (
            <span>
              <span className={`badge ${counts.errors ? 'badge-bad' : 'badge-ok'}`}>
                {counts.errors} errors
              </span>{' '}
              <span className={`badge ${counts.warnings ? 'badge-warn' : ''}`}>
                {counts.warnings} warnings
              </span>{' '}
              <span className="badge badge-info">{counts.incomplete} incomplete</span>
            </span>
          )}
          {!readOnly && <span className={`st-save st-save-${saveState}`}>{saveLabel[saveState]}</span>}
        </div>
      </header>
      {saveState === 'conflict' && (
        <div className="card card-alert" role="alert">
          <p>
            This tree was changed elsewhere (another tab, an import or a restore) after you loaded it, so your
            latest changes are not saved.
          </p>
          <div className="row">
            <button type="button" className="primary small" onClick={reload}>
              Load the saved tree (drops your unsaved changes)
            </button>
            <button type="button" className="small" onClick={() => void overwrite()}>
              Keep mine…
            </button>
          </div>
        </div>
      )}
      <div className="st-toolbar" role="toolbar" aria-label="Builder tools">
        {!readOnly && (
          <>
            <button
              type="button"
              className="small"
              aria-pressed={tool === 'select'}
              title="Select and move (V)"
              onClick={() => setTool('select')}
            >
              Select
            </button>
            <button
              type="button"
              className="small"
              aria-pressed={tool === 'link'}
              title="Link by dragging from one to another (L, or hold Alt)"
              onClick={() => setTool('link')}
            >
              Link
            </button>
            <span className="st-sep" />
            <button
              type="button"
              className="small"
              disabled={!past.current.length}
              title="Undo (Ctrl+Z)"
              onClick={undo}
            >
              Undo
            </button>
            <button
              type="button"
              className="small"
              disabled={!future.current.length}
              title="Redo (Ctrl+Shift+Z)"
              onClick={redo}
            >
              Redo
            </button>
            <span className="st-sep" />
            <button
              type="button"
              className="small"
              disabled={!selection.size}
              title="Copy (Ctrl+C)"
              onClick={() => (clip.current = copy(draftRef.current, selection))}
            >
              Copy
            </button>
            <button
              type="button"
              className="small"
              title="Paste (Ctrl+V)"
              onClick={() => clip.current && pasteClip(clip.current)}
            >
              Paste
            </button>
            <button
              type="button"
              className="small"
              disabled={!selection.size}
              title="Duplicate (Ctrl+D)"
              onClick={() => pasteClip(copy(draftRef.current, selection))}
            >
              Duplicate
            </button>
            <button
              type="button"
              className="small danger"
              disabled={!selection.size && !selectedEdge && !selectedGroup}
              title="Delete (Delete)"
              onClick={removeSelected}
            >
              Delete
            </button>
            <span className="st-sep" />
            <label
              className="inline small-text"
              title="Snap new and moved nodes to the nearest orbit slot or group centre (S)"
            >
              <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> Snap to
              orbits and centres
            </label>
            <label className="inline small-text">
              Region for new nodes{' '}
              <select
                aria-label="Region for new nodes"
                value={region ?? ''}
                onChange={(e) => setCurrentRegion(e.target.value || null)}
              >
                <option value="">None</option>
                {draft.regions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <span className="st-sep" />
        <button
          type="button"
          className="small"
          title="Show everything (F)"
          onClick={() => {
            view.current = fitView(sceneRef.current, size.current.w, size.current.h);
            repaint();
          }}
        >
          Fit
        </button>
        <div className="st-search">
          <input
            type="search"
            aria-label="Find a node by id or label"
            placeholder="Find by id or label"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && found.length) pick(e.shiftKey ? found : [found[0]!]);
            }}
          />
          {query.trim() && (
            <ul className="st-found" aria-label="Matches">
              {found.length ? (
                found.map((f) => (
                  <li key={f}>
                    <button type="button" className="link" onClick={() => pick([f])}>
                      <span className="mono">{f}</span> {draft.layout.nodes[f]?.label}
                    </button>
                  </li>
                ))
              ) : (
                <li className="muted">No match.</li>
              )}
            </ul>
          )}
        </div>
        <span className="st-sep" />
        <button
          type="button"
          className="small"
          aria-pressed={tab === 'review'}
          title="Agents’ open suggestions and questions on this tree"
          onClick={() => setTab('review')}
        >
          Review{' '}
          <span className={`badge ${open?.length ? 'badge-info' : ''}`} data-testid="review-count">
            {open?.length ?? '…'}
          </span>
        </button>
        <span className="st-sep" />
        <button type="button" className="small" onClick={() => void run(() => exportTree(api, loaded.id))}>
          Export
        </button>
        {!readOnly && (
          <label className="button small">
            Import…
            <input type="file" accept=".json,application/json" hidden onChange={(e) => void importInto(e)} />
          </label>
        )}
        <Link
          className="small-text"
          to={readOnly ? `/skill-trees/${loaded.id}` : `/skill-trees/${loaded.id}?mode=view`}
        >
          {readOnly ? 'Edit' : 'Read-only view'}
        </Link>
      </div>
      <div className="st-main">
        {!readOnly && (
          <Palette
            armed={armed}
            onArm={(a) => {
              setArmed(a);
              if (a) setTool('select');
            }}
          />
        )}
        <div className="st-canvas" ref={wrap}>
          <canvas
            ref={canvas}
            tabIndex={0}
            role="img"
            aria-label={`The tree's canvas: ${draft.nodes.length} nodes, ${draft.roots.length} roots, ${draft.edges.length} links`}
            data-testid="skill-tree-canvas"
            className={armed ? 'placing' : tool === 'link' ? 'linking' : ''}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={() => {
              if (gesture.current) return;
              overlay.current = { ...overlay.current, hover: null, ghost: null, snap: null };
              repaint();
            }}
            onKeyDown={onKeyDown}
            onContextMenu={(e) => e.preventDefault()}
          />
          <canvas
            ref={mini}
            className="st-minimap"
            aria-label="Minimap: click or drag to move the view"
            style={{ width: 200, height: 140 }}
            onPointerDown={onMinimap}
            onPointerMove={onMinimap}
          />
          <div className="st-hint small-text muted">
            {armed
              ? `Click to place ${armed.kind === 'node' ? CATEGORY_LABEL[armed.category] : armed.kind === 'root' ? 'a root' : 'a group'} (Shift to place more, Esc to stop).`
              : tool === 'link'
                ? 'Drag from one element to another to link them.'
                : 'Drag to pan, wheel to zoom, Shift-drag to select an area, Alt-drag to link.'}
            {stats && (
              <span className="st-perf">
                {' '}
                · drawn {stats.nodes} nodes, {stats.edges} links in {stats.ms.toFixed(1)} ms
              </span>
            )}
          </div>
        </div>
        <aside className="st-side">
          <div className="st-tabs" role="tablist">
            {(
              [
                ['inspector', 'Inspector'],
                ['review', `Review${open?.length ? ` (${open.length})` : ''}`],
                [
                  'problems',
                  `Problems${counts ? ` (${counts.errors + counts.warnings + counts.incomplete})` : ''}`,
                ],
                ['totals', 'Totals'],
                ['history', 'History'],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
                {label}
              </button>
            ))}
          </div>
          <div className="st-panel">
            {tab !== 'review' && openHere > 0 && (
              <p className="st-review-hint small-text" role="status">
                Agents have {openHere} open {openHere === 1 ? 'item' : 'items'} on this node.{' '}
                <button type="button" className="link" onClick={() => setTab('review')}>
                  Review
                </button>
              </p>
            )}
            {tab === 'review' && (
              <ReviewPanel
                draft={draft}
                open={open}
                selectedNode={reviewNode}
                nodeHistory={nodeHistory}
                readOnly={readOnly}
                act={review}
              />
            )}
            {tab === 'inspector' && (
              <Inspector
                draft={draft}
                selection={selection}
                selectedEdge={selectedEdge}
                selectedGroup={selectedGroup}
                readOnly={readOnly}
                act={act}
              />
            )}
            {tab === 'problems' && (
              <ProblemsPanel
                check={check}
                onPick={(p: Problem) => {
                  if (p.edge) {
                    setSelection(new Set());
                    setSelectedGroup(null);
                    setSelectedEdge(p.edge);
                    centreOn([...p.edge]);
                  } else if (p.elements.length) pick(p.elements.filter((x) => scene.positions.has(x)));
                }}
              />
            )}
            {tab === 'totals' && (
              <TotalsPanel
                draft={draft}
                check={check}
                selectedNode={isNode ? selectedNode : null}
                paths={paths}
                pathsNote={pathsNote}
              />
            )}
            {tab === 'history' && (
              <HistoryPanel
                entries={history}
                readOnly={readOnly}
                onCheckpoint={(n) => void checkpoint(n)}
                onRestore={(h) => void restore(h)}
              />
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
