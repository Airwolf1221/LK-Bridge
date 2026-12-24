/**
 * W4c.1 (ADR 0122; design 5C, 5E): the owner's editor, in place in the reader. There is no edit mode: clicking a
 * passage of a document opens the document for editing where it stands, with the caret where the owner clicked.
 *
 * - Saving (the Save button, or Ctrl/⌘+S) makes one revision by the owner, straight away, on Wiki review with Revert.
 * - Unsaved work is kept as a local draft (a reload or a lost connection loses nothing) and leaving asks first.
 * - Changes others make meanwhile (an agent, the nightly sweep) are noticed: a passage the owner has not touched is
 *   brought in; one the owner changed is shown beside the owner's version, to keep mine, take theirs or merge by hand.
 * - New proper names are noticed and offered for linking (likely matches first), a stub, or "not an entity"; none is
 *   required, and names left unlinked are listed for enrichment after the save.
 * - A check that refuses the save says why in words, with the edit still open; the checks' findings are shown briefly
 *   after a save, never stopping it.
 */
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, DROPPED_CHANGE, maybeSaved } from '../api';
import { useProjectApi } from '../project';
import { useUnsaved } from '../unsaved';
import { blocksToDoc, docToHtml } from '../../../src/wiki/schema';
import type { BlockContent } from '../../../src/wiki/content';
import {
  addBlockAfter,
  createWikiEditor,
  deleteBlock,
  insertFact,
  insertMap,
  insertMention,
  insertTable,
  insertTimeline,
  kindOf,
  linkName,
  marksCommands,
  moveBlock,
  newBlockUid,
  setKind,
  setLink,
  tableCommands,
  triggerAt,
  type BlockKind,
  type EditorHooks,
  type Trigger,
} from './behaviour';
import { storedHref } from './extensions';
import { atPassageKey, atPassagePlugin, highlightKey, highlightPlugin, wordsIn } from './decorations';
import { anchorOf, Floating, type Anchor } from './floating';
import { NewEntityForm } from '../reader/facts';
import {
  addTheirs,
  caretInBlock,
  draftKey,
  dropDraft,
  editorBlocks,
  findBlock,
  passagesOf,
  readDraft,
  referencesOf,
  savePayload,
  sectionOf,
  stableJson,
  takeTheirs,
  writeDraft,
  type Draft,
  type SavePayload,
  type SectionInfo,
  type Theirs,
} from './session';
import { undo, redo } from '@tiptap/pm/history';
import type { Command } from '@tiptap/pm/state';

interface Refs {
  entities: Record<
    string,
    { name: string; type: string; typeLabel: string; href: string; gone?: true; formerly?: string[] }
  >;
  facts: Record<string, { value: string; status: string; title: string; gone?: string }>;
}
interface OpenedDocument {
  wiki: string;
  document: {
    uid: string;
    name: string;
    kind: string;
    scope: string[];
    entity: { uid: string; name: string; type: string } | null;
  };
  blocks: { uid: string; version: number; content: BlockContent }[];
  refs: Refs;
  writable: boolean;
}
interface Choice {
  uid: string;
  name: string;
  type: string;
  typeLabel: string;
  matched: string;
  formerly: boolean;
  stub: boolean;
}
interface OfferedName {
  name: string;
  blocks: string[];
  sentence: string;
  candidates: { uid: string; name: string; type: string; why?: string }[];
}
interface Conflict {
  uid: string;
  mine: 'edited' | 'deleted';
  theirs: Theirs;
}
type NameChoice = { name: string; stub?: { type: string }; notEntity?: string };
/** DASH-1: a save as sent: its passages in order, the base it named and the name choices it carried. */
interface SentSave {
  blocks: { uid: string; content: BlockContent }[];
  base: Record<string, number>;
  names?: NameChoice[];
}

/** How often others' changes are looked for while the editor is open (and whenever the window comes back). */
const CHANGES_EVERY_MS = 30_000;

const KINDS: [BlockKind, string][] = [
  ['paragraph', 'Paragraph'],
  ['h1', 'Heading 1'],
  ['h2', 'Heading 2'],
  ['h3', 'Heading 3'],
  ['h4', 'Heading 4'],
  ['quote', 'Quote'],
  ['bullets', 'Bulleted list'],
  ['numbers', 'Numbered list'],
  ['code', 'Code'],
];

const who = (author: string | null) =>
  !author
    ? 'someone'
    : author === 'owner'
      ? 'you, elsewhere'
      : author.startsWith('mcp:')
        ? 'an agent'
        : author;

/** A stored block drawn as the reader draws it (for the side-by-side view of a conflict). */
function BlockPreview({ content, refs }: { content: BlockContent | null; refs: Refs }) {
  const box = useRef<HTMLDivElement>(null);
  const html = useMemo(() => {
    if (!content) return '';
    const { frames: _f, ...rest } = content;
    void _f;
    return docToHtml(blocksToDoc([{ uid: 'b_preview', content: rest }]));
  }, [content]);
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    for (const f of root.querySelectorAll<HTMLElement>('.wiki-fact[data-fact]')) {
      const r = refs.facts[f.dataset.fact ?? ''];
      if (r) f.textContent = r.value;
    }
  }, [html, refs]);
  if (!content) return <p className="muted">Deleted.</p>;
  // docToHtml escapes every text and shows only safe links (the reader's own HTML).
  return <div ref={box} className="wiki-prose editor-preview" dangerouslySetInnerHTML={{ __html: html }} />;
}

export function DocumentEditor({
  uid,
  types,
  startAt,
  section,
  keepAt,
  onSection,
  onWhole,
  onRevision,
  onSaving,
  onClose,
}: {
  uid: string;
  types: { key: string; label: string }[];
  /** Where the owner clicked: the block, and the point (the caret goes there). */
  startAt: { block: string | null; x: number; y: number } | null;
  /**
   * W4c.4 (ADR 0125): edit one section, not the whole document: the section the clicked passage opens, or (going back
   * to a draft) the section as it was opened. Absent: the whole document.
   */
  section?: { clicked: string } | { info: SectionInfo } | null;
  /** W4c.4: the clicked passage's place on the screen when clicked: the page is scrolled so it stays there. */
  keepAt?: { uid: string; top: number } | null;
  /** W4c.4: the section the editor holds, once it has opened the document (or null: the whole document). */
  onSection?: (s: SectionInfo | null) => void;
  /** W4c.4: "Edit the whole document" from a section. */
  onWhole?: () => void;
  onRevision?: (revision: string) => void;
  /** DASH-1: a save is on its way (true) or its reply has been dealt with (false): live changes wait meanwhile. */
  onSaving?: (saving: boolean) => void;
  onClose: (saved: boolean) => void;
}) {
  const api = useProjectApi();
  const path = useCallback((p: string) => `/wiki/edit/${p}`, []);
  // The draft's key: the document's, or (W4c.4) its section's, once the section is known.
  const keyRef = useRef(draftKey(uid));
  /** The section held (null: the whole document). */
  const sectionRef = useRef<SectionInfo | null>(null);
  // Whether a section is open, for drawing: known from the first render (the effect below can still find the
  // passage gone and open the whole document), so "Edit the whole document" never waits on a later render.
  const [inSection, setInSection] = useState(section != null);

  const mount = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const [opened, setOpened] = useState<OpenedDocument | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const refs = useRef<Refs>({ entities: {}, facts: {} });
  const views = useRef(new Set<{ redraw(): void }>());
  const base = useRef<Record<string, number>>({});
  const original = useRef(new Map<string, string>());
  const images = useRef(new Set<string>());
  const names = useRef(new Map<string, NameChoice>());

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  /** DASH-1: a save is on its way (read by the look for others' changes, which waits for it). */
  const savingRef = useRef(false);
  const lookAfterSave = useRef(false);
  const [savedOnce, setSavedOnce] = useState(false);
  const [status, setStatus] = useState<{
    text: string;
    tone: 'ok' | 'bad' | 'info';
    lines?: string[];
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [pinned, setPinned] = useState<Theirs[]>([]);
  const [kind, setKindState] = useState<BlockKind | 'other'>('other');
  const [inTable, setInTable] = useState(false);
  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [active, setActive] = useState(0);
  const [offered, setOffered] = useState<OfferedName[]>([]);
  const [nameChoices, setNameChoices] = useState<Record<string, NameChoice>>({});
  const [mentionAt, setMentionAt] = useState<number | null>(null);
  const [mapPicker, setMapPicker] = useState(false);
  const [factPicker, setFactPicker] = useState(false);
  const [timelinePicker, setTimelinePicker] = useState(false);
  const [linkAsk, setLinkAsk] = useState<string | null>(null);
  // W4c.4: panels follow the caret; the new names open from the toolbar.
  const [caretTick, setCaretTick] = useState(0);
  const [namesOpen, setNamesOpen] = useState(false);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const namesButton = useRef<HTMLButtonElement>(null);
  const atPassage = useRef(new Map<string, HTMLElement>());
  const elementAt = useCallback((u: string) => {
    let el = atPassage.current.get(u);
    if (!el) {
      el = document.createElement('div');
      el.className = 'editor-at-passage';
      el.contentEditable = 'false';
      atPassage.current.set(u, el);
    }
    return el;
  }, []);

  useUnsaved(
    dirty
      ? `You have unsaved changes to this ${section ? 'section' : 'document'}. Leave anyway? (They are kept as a draft.)`
      : null,
  );

  /** Learns what new references show (mentions and fact references the editor has not drawn yet). */
  const learn = useCallback(
    async (blocks: readonly (BlockContent | null)[]) => {
      const want = referencesOf(blocks);
      const entities = want.entities.filter((e) => !refs.current.entities[e]);
      const facts = want.facts.filter((f) => !refs.current.facts[f]);
      if (!entities.length && !facts.length) return;
      try {
        const r = await api.post<Refs>(path('refs'), { entities, facts });
        refs.current = {
          entities: { ...refs.current.entities, ...r.entities },
          facts: { ...refs.current.facts, ...r.facts },
        };
        for (const v of views.current) v.redraw();
      } catch {
        // Drawn with their stored words until the next try.
      }
    },
    [api, path],
  );

  // ----------------------------------------------------------------------------------------------- opening

  useEffect(() => {
    let gone = false;
    api
      .get<OpenedDocument>(path(`document?uid=${encodeURIComponent(uid)}`))
      .then((d) => {
        if (!gone) setOpened(d);
      })
      .catch((e: unknown) => {
        if (!gone)
          setLoadError(e instanceof ApiError ? e.message : 'The document could not be opened for editing.');
      });
    return () => {
      gone = true;
    };
  }, [api, path, uid]);

  const recompute = useRef<() => void>(() => undefined);
  const draftTimer = useRef<number | null>(null);
  const namesTimer = useRef<number | null>(null);

  const onKeyHook = useRef<(e: KeyboardEvent) => boolean>(() => false);
  const lookRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const saveRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!opened || !mount.current) return;
    refs.current = opened.refs;
    // W4c.4: the section the click opens (a draft of a section keeps the section it was opened as).
    let sec: SectionInfo | null = null;
    if (section) {
      if ('info' in section) sec = section.info;
      else {
        sec = sectionOf(passagesOf(opened.blocks), section.clicked);
        const kept = sec ? readDraft(draftKey(uid, sec.start)) : null;
        if (kept?.section) sec = kept.section;
        if (!sec)
          setNotice(
            'That passage is no longer in the document (someone changed it meanwhile): the whole document is open.',
          );
      }
    }
    sectionRef.current = sec;
    setInSection(sec !== null);
    keyRef.current = draftKey(uid, sec?.start);
    onSection?.(sec);
    const held = sec ? opened.blocks.filter((b) => sec.uids.includes(b.uid)) : opened.blocks;
    base.current = Object.fromEntries(held.map((b) => [b.uid, b.version]));
    images.current = new Set(held.filter((b) => b.content.type === 'image').map((b) => b.uid));
    const hooks: EditorHooks = {
      save: () => saveRef.current(),
      notice: (t) => setNotice(t),
      images: () => images.current,
      entity: (u) => refs.current.entities[u],
      fact: (u) => refs.current.facts[u],
      mentionClicked: (pos) => {
        setMentionAt(pos);
        setCaretTick((t) => t + 1);
      },
      keyHook: (e) => onKeyHook.current(e),
      views: views.current,
    };
    const fresh = held.length
      ? (blocksToDoc(held).toJSON() as Record<string, unknown>)
      : { type: 'doc', content: [{ type: 'paragraph' }] };
    const editor = createWikiEditor({
      element: mount.current,
      content: fresh,
      hooks,
      onUpdate: () => {
        recompute.current();
        setCaretTick((t) => t + 1);
      },
      onSelection: (e) => {
        setCaretTick((t) => t + 1);
        setKindState(kindOf(e.state));
        const $p = e.state.selection.$from;
        let t = false;
        for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === 'table') t = true;
        setInTable(t);
        setTrigger(triggerAt(e.state));
      },
    });
    editorRef.current = editor;
    editor.registerPlugin(atPassagePlugin(elementAt));
    editor.registerPlugin(highlightPlugin());
    // What each block was as opened, in the editor's own form (so a block never touched is never "changed").
    original.current = new Map(editorBlocks(editor.state.doc).map((b) => [b.uid, stableJson(b.content)]));

    // A draft from before (a reload, a lost connection): brought back, saying so.
    const draft = readDraft(keyRef.current);
    if (draft) {
      try {
        editor.commands.setContent(draft.doc, { emitUpdate: false });
        base.current = draft.base;
        original.current = new Map(draft.original);
        names.current = new Map(draft.names);
        setNameChoices(Object.fromEntries(draft.names));
        setDraftNote(
          `Your unsaved edit from ${new Date(draft.at).toLocaleString()} is back. Save it, or discard it to start again from the document as it is.`,
        );
        void learn(editorBlocks(editor.state.doc).map((b) => b.content));
        void lookRef.current();
      } catch {
        dropDraft(keyRef.current);
      }
    }
    // W4c.4: the page doesn't jump: the clicked passage stays where it was on the screen.
    if (keepAt) {
      const at = findBlock(editor.state.doc, keepAt.uid);
      const dom = at ? (editor.view.nodeDOM(at.pos) as HTMLElement | null) : null;
      const top = dom?.getBoundingClientRect?.().top;
      if (top !== undefined && top !== 0 && Math.abs(top - keepAt.top) > 1)
        window.scrollBy(0, top - keepAt.top);
    }
    // The caret where the owner clicked.
    let at: { pos: number } | null;
    try {
      at = startAt && startAt.x >= 0 ? editor.view.posAtCoords({ left: startAt.x, top: startAt.y }) : null;
    } catch {
      at = null; // no layout to place it by (the caret goes to the block's start)
    }
    if (at)
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(at.pos))),
      );
    else if (startAt?.block) caretInBlock(editor, startAt.block);
    editor.view.focus();
    recompute.current();
    return () => {
      editor.destroy();
      editorRef.current = null;
    };
    // The editor is made once for the opened document.
  }, [opened]);

  // ----------------------------------------------------------------------------------------- what changed

  const current = useCallback(() => {
    const e = editorRef.current;
    if (!e) return null;
    return savePayload(uid, editorBlocks(e.state.doc), original.current, base.current, sectionRef.current);
  }, [uid]);

  recompute.current = () => {
    if (draftTimer.current !== null) window.clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(() => {
      const e = editorRef.current;
      const c = current();
      if (!e || !c) return;
      setDirty(c.dirty);
      if (c.dirty) {
        const d: Draft = {
          v: 1,
          at: Date.now(),
          doc: e.getJSON() as Record<string, unknown>,
          base: base.current,
          original: [...original.current],
          names: [...names.current],
          ...(sectionRef.current ? { section: sectionRef.current } : {}),
        };
        if (!writeDraft(keyRef.current, d))
          setNotice('This browser would not keep a draft: save before you leave.');
      } else dropDraft(keyRef.current);
      // New proper names in the changed blocks, after a pause in the typing.
      if (namesTimer.current !== null) window.clearTimeout(namesTimer.current);
      namesTimer.current = window.setTimeout(() => {
        const blocks = c.changed.slice(0, 400);
        if (!blocks.length) {
          setOffered([]);
          return;
        }
        api
          .post<{ names: OfferedName[] }>(path('names'), { document: uid, blocks })
          .then((r) => setOffered(r.names))
          .catch(() => undefined);
      }, 1200);
    }, 300);
  };

  // -------------------------------------------------------------------------------------- others' changes

  const touched = useCallback((u: string): 'edited' | 'deleted' | null => {
    const e = editorRef.current;
    if (!e) return null;
    const at = findBlock(e.state.doc, u);
    if (!at) return original.current.has(u) ? 'deleted' : null;
    const b = editorBlocks(e.state.doc).find((x) => x.uid === u);
    return b && original.current.get(u) !== stableJson(b.content) ? 'edited' : null;
  }, []);

  const bringIn = useCallback(
    (r: { changed: Theirs[]; added: (Theirs & { after: string | null })[]; refs: Refs }) => {
      const e = editorRef.current;
      if (!e) return;
      refs.current = {
        entities: { ...refs.current.entities, ...r.refs.entities },
        facts: { ...refs.current.facts, ...r.refs.facts },
      };
      const clash: Conflict[] = [];
      let quiet = 0;
      for (const t of r.changed) {
        const mine = touched(t.uid);
        if (mine) {
          clash.push({ uid: t.uid, mine, theirs: t });
          continue;
        }
        takeTheirs(e, t);
        if (t.version === null) {
          delete base.current[t.uid];
          original.current.delete(t.uid);
        } else {
          base.current[t.uid] = t.version;
          const now = editorBlocks(e.state.doc).find((b) => b.uid === t.uid);
          if (now) original.current.set(t.uid, stableJson(now.content));
        }
        quiet++;
      }
      for (const t of r.added) {
        addTheirs(e, t);
        if (t.version !== null) base.current[t.uid] = t.version;
        const now = editorBlocks(e.state.doc).find((b) => b.uid === t.uid);
        if (now) original.current.set(t.uid, stableJson(now.content));
        quiet++;
      }
      for (const v of views.current) v.redraw();
      if (quiet) {
        const by = [...new Set([...r.changed, ...r.added].map((t) => who(t.author)))].join(' and ');
        setNotice(
          `${quiet === 1 ? 'A passage was' : `${quiet} passages were`} changed by ${by} while you were editing: brought in where you had not changed it.`,
        );
      }
      if (clash.length)
        setConflicts((was) => [...was.filter((c) => !clash.some((x) => x.uid === c.uid)), ...clash]);
      recompute.current();
    },
    [touched],
  );

  const lookForChanges = useCallback(async () => {
    if (!editorRef.current) return;
    // DASH-1: while a save is on its way, others' changes wait for its reply (the owner's own would look like theirs).
    if (savingRef.current) {
      lookAfterSave.current = true;
      return;
    }
    try {
      const r = await api.post<{
        changed: Theirs[];
        added: (Theirs & { after: string | null })[];
        refs: Refs;
      }>(path('changes'), { document: uid, base: base.current, section: sectionRef.current !== null });
      // A save began while this was asked: its answer is against the old base, so it is asked again after the reply.
      if (savingRef.current) {
        lookAfterSave.current = true;
        return;
      }
      if (r.changed.length || r.added.length) bringIn(r);
    } catch {
      // Looked for again later, and at the latest when saving.
    }
  }, [api, path, uid, bringIn]);

  lookRef.current = lookForChanges;
  useEffect(() => {
    if (!opened) return;
    const t = window.setInterval(() => void lookForChanges(), CHANGES_EVERY_MS);
    const on = () => void lookForChanges();
    window.addEventListener('focus', on);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('focus', on);
    };
  }, [opened, lookForChanges]);

  const resolve = (c: Conflict, how: 'mine' | 'theirs' | 'merge') => {
    const e = editorRef.current;
    if (!e) return;
    if (how === 'theirs') {
      takeTheirs(e, c.theirs);
      if (c.theirs.version === null) {
        delete base.current[c.uid];
        original.current.delete(c.uid);
      } else {
        base.current[c.uid] = c.theirs.version;
        const now = editorBlocks(e.state.doc).find((b) => b.uid === c.uid);
        if (now) original.current.set(c.uid, stableJson(now.content));
      }
    } else if (c.theirs.version === null) {
      // They deleted it and you keep yours: it comes back as a new passage.
      const at = findBlock(e.state.doc, c.uid);
      if (at) e.view.dispatch(e.state.tr.setNodeAttribute(at.pos, 'uid', newBlockUid()));
      delete base.current[c.uid];
      original.current.delete(c.uid);
    } else {
      base.current[c.uid] = c.theirs.version;
      if (c.mine === 'deleted') original.current.set(c.uid, stableJson(c.theirs.content));
      if (how === 'merge') setPinned((p) => [...p.filter((x) => x.uid !== c.uid), c.theirs]);
      if (how === 'merge') caretInBlock(e, c.uid);
    }
    setConflicts((was) => was.filter((x) => x.uid !== c.uid));
    recompute.current();
    if (how === 'merge') e.view.focus();
  };

  // ----------------------------------------------------------------------------------------------- saving

  /**
   * DASH-1: what a save settles, worked out from what was SENT (never from the document as it is when the reply comes,
   * which may hold words typed meanwhile). `stored` gives each sent passage's version as it now stands; a passage the
   * owner deleted is settled when it is absent from `stored`. Passages not settled keep the base and original they had,
   * so they stay unsaved. Then whether anything is still unsaved is worked out again, and the draft kept if so.
   */
  const settle = useCallback(
    (
      sent: SentSave,
      stored: ReadonlyMap<string, { version: number; same: boolean }>,
      deletedNow: (u: string) => boolean,
    ): { all: boolean; dirty: boolean } => {
      const was = original.current;
      const nextOriginal = new Map<string, string>();
      const nextBase: Record<string, number> = {};
      let all = true;
      for (const b of sent.blocks) {
        const s = stored.get(b.uid);
        if (s?.same) {
          nextOriginal.set(b.uid, stableJson(b.content));
          nextBase[b.uid] = s.version;
        } else {
          all = false;
          const o = was.get(b.uid);
          if (o !== undefined) nextOriginal.set(b.uid, o);
          if (base.current[b.uid] !== undefined) nextBase[b.uid] = base.current[b.uid]!;
        }
      }
      // A passage the owner deleted in the save: settled once it is gone; otherwise still to delete.
      const order = new Set(sent.blocks.map((b) => b.uid));
      for (const [u, o] of was)
        if (!order.has(u) && sent.base[u] !== undefined) {
          if (deletedNow(u)) continue;
          all = false;
          nextOriginal.set(u, o);
          nextBase[u] = base.current[u]!;
        }
      original.current = nextOriginal;
      base.current = nextBase;
      // Name choices and offers are cleared only for the names that were sent.
      const sentNames = new Set((sent.names ?? []).map((n) => n.name.toLowerCase()));
      if (all) for (const k of sentNames) names.current.delete(k);
      setNameChoices(Object.fromEntries(names.current));
      setOffered((o) => (all ? o.filter((n) => !sentNames.has(n.name.toLowerCase())) : o));
      const c = current();
      const dirtyNow = c?.dirty ?? false;
      if (!dirtyNow) {
        setPinned([]);
        dropDraft(keyRef.current);
        setDraftNote(null);
      }
      setDirty(dirtyNow);
      recompute.current();
      return { all, dirty: dirtyNow };
    },
    [current],
  );

  /**
   * DASH-1: the reply to a save was lost: the passages are read again. One that now reads exactly as sent counts as
   * saved (no conflict, no error, no second copy of a new passage); only what really differs stays unsaved.
   */
  const recheck = useCallback(
    async (sent: SentSave): Promise<{ all: boolean; dirty: boolean } | null> => {
      const e = editorRef.current;
      if (!e) return null;
      let d: OpenedDocument;
      try {
        d = await api.get<OpenedDocument>(path(`document?uid=${encodeURIComponent(uid)}`));
      } catch {
        return null;
      }
      // Each stored passage in the editor's own form, so a block saved as sent compares equal.
      let normal: Map<string, string>;
      try {
        const node = e.schema.nodeFromJSON(blocksToDoc(d.blocks).toJSON());
        normal = new Map(editorBlocks(node).map((b) => [b.uid, stableJson(b.content)]));
      } catch {
        return null;
      }
      const versions = new Map(d.blocks.map((b) => [b.uid, b.version]));
      const stored = new Map<string, { version: number; same: boolean }>();
      for (const b of sent.blocks) {
        const v = versions.get(b.uid);
        if (v !== undefined)
          stored.set(b.uid, { version: v, same: normal.get(b.uid) === stableJson(b.content) });
      }
      return settle(sent, stored, (u) => !versions.has(u));
    },
    [api, path, uid, settle],
  );

  const save = useCallback(async () => {
    const e = editorRef.current;
    const c = current();
    if (!e || !c || savingRef.current) return;
    if (conflicts.length) {
      setStatus({ text: 'Choose what to keep for each passage below before saving.', tone: 'bad' });
      return;
    }
    if (!c.dirty) {
      setStatus({ text: 'Nothing to save: the document is as it was.', tone: 'info' });
      return;
    }
    const payload: SavePayload = { ...c.payload };
    const present = new Set(offered.map((n) => n.name.toLowerCase()));
    const chosen = Object.values(nameChoices).filter((n) => present.has(n.name.toLowerCase()));
    if (chosen.length) payload.names = chosen;
    // DASH-1: the passages as sent, in order: what the reply settles (typing goes on meanwhile).
    const sent: SentSave = {
      blocks: editorBlocks(e.state.doc),
      base: { ...base.current },
      ...(chosen.length ? { names: chosen } : {}),
    };
    savingRef.current = true;
    onSaving?.(true);
    setSaving(true);
    setStatus(null);
    const finished = (
      r: { revision: string | null; message: string },
      dirtyNow: boolean,
      found: string[],
    ) => {
      setSavedOnce(true);
      setStatus({
        text: dirtyNow
          ? `${r.revision ? `Saved as ${r.revision}.` : 'Saved.'} What you've typed since isn't saved yet.`
          : r.message,
        tone: dirtyNow ? 'info' : 'ok',
        ...(found.length ? { lines: found.slice(0, 5) } : {}),
      });
      // The checks' findings are shown briefly, never stopping anything.
      if (!dirtyNow) window.setTimeout(() => setStatus((s) => (s?.tone === 'ok' ? null : s)), 15_000);
      // Chosen stubs now exist: their mentions can be drawn.
      void learn(editorBlocks(e.state.doc).map((b) => b.content));
    };
    try {
      const r = await api.post<{
        revision: string | null;
        versions: Record<string, number>;
        unlinked: { name: string; blocks: string[] }[];
        message: string;
        result: { findings?: { kind: string; text: string }[] } | null;
      }>(path('save'), payload);
      if (r.revision) onRevision?.(r.revision);
      // The new base: the versions of the passages SENT, and no others (a passage someone added meanwhile is brought in
      // by the next look, never taken for one the owner deleted; one the owner added since is still new).
      const stored = new Map(
        sent.blocks
          .filter((b) => r.versions[b.uid] !== undefined)
          .map((b) => [b.uid, { version: r.versions[b.uid]!, same: true }]),
      );
      const { dirty: dirtyNow } = settle(sent, stored, () => true);
      const found = (r.result?.findings ?? []).filter((f) => f.kind !== 'unlinked_name').map((f) => f.text);
      finished(r, dirtyNow, found);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EDIT_CONFLICT') {
        const x = err.extra as { conflicts?: Conflict[]; refs?: Refs };
        if (x.refs)
          refs.current = {
            entities: { ...refs.current.entities, ...x.refs.entities },
            facts: { ...refs.current.facts, ...x.refs.facts },
          };
        setConflicts(x.conflicts ?? []);
        setStatus({ text: err.message, tone: 'bad' });
        // Everything else others changed meanwhile, brought in too.
        lookAfterSave.current = true;
      } else if (maybeSaved(err)) {
        // DASH-1: the reply was lost: look before saying anything.
        const looked = await recheck(sent);
        if (looked?.all) finished({ revision: null, message: 'Saved.' }, looked.dirty, []);
        else
          setStatus({
            text: looked
              ? 'Not saved: the connection dropped before the change was made. Your edit is still open and kept as a draft: save again.'
              : `${DROPPED_CHANGE} Your edit is still open and kept as a draft: the bridge could not be read to check, so save again when it can be reached.`,
            tone: 'bad',
          });
      } else
        setStatus({
          text: `Not saved: ${err instanceof Error ? err.message : 'the bridge could not be reached.'} Your edit is still open${err instanceof ApiError ? '' : ' and kept as a draft'}.`,
          tone: 'bad',
        });
    } finally {
      savingRef.current = false;
      setSaving(false);
      onSaving?.(false);
      // DASH-1: others' changes waited for the reply; looked for now, against the settled base.
      if (lookAfterSave.current) {
        lookAfterSave.current = false;
        void lookRef.current();
      }
    }
  }, [
    api,
    path,
    current,
    conflicts.length,
    offered,
    nameChoices,
    learn,
    settle,
    recheck,
    onRevision,
    onSaving,
  ]);
  saveRef.current = () => void save();

  // Ctrl/⌘+S anywhere on the page while the editor is open (the toolbar, a panel).
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [save]);

  const whole = () => {
    if (
      dirty &&
      !window.confirm(
        'Your edit of this section is kept as a draft (go back to it from the document). Open the whole document?',
      )
    )
      return;
    onWhole?.();
  };

  const done = () => {
    if (
      dirty &&
      !window.confirm('You have unsaved changes. Close the editor anyway? (They are kept as a draft.)')
    )
      return;
    onClose(savedOnce);
  };

  const discard = () => {
    if (!window.confirm('Discard your unsaved edit and go back to the document as it is?')) return;
    dropDraft(keyRef.current);
    setDirty(false);
    onClose(savedOnce);
  };

  // ------------------------------------------------------------------------------------------- mentions

  useEffect(() => {
    if (!trigger || !trigger.query.trim()) {
      setChoices([]);
      return;
    }
    let gone = false;
    const t = window.setTimeout(() => {
      api
        .get<{ choices: Choice[] }>(path(`mentions?q=${encodeURIComponent(trigger.query.trim())}`))
        .then((r) => {
          if (gone) return;
          setChoices(r.choices);
          setActive(0);
        })
        .catch(() => undefined);
    }, 150);
    return () => {
      gone = true;
      window.clearTimeout(t);
    };
  }, [api, path, trigger]);

  const pick = useCallback(
    (c: Choice) => {
      const e = editorRef.current;
      if (!e || !trigger) return;
      refs.current.entities[c.uid] = {
        name: c.name,
        type: c.type,
        typeLabel: c.typeLabel,
        href: `/ui/w/${c.uid}`,
        ...(c.formerly ? { formerly: [c.matched] } : {}),
      };
      insertMention(trigger, c.uid, c.formerly ? c.matched : c.name)(e.state, e.view.dispatch);
      setTrigger(null);
      setChoices([]);
      e.view.focus();
    },
    [trigger],
  );

  onKeyHook.current = (ev) => {
    if (!trigger || !choices.length) return false;
    if (ev.key === 'ArrowDown') {
      setActive((a) => (a + 1) % choices.length);
      return true;
    }
    if (ev.key === 'ArrowUp') {
      setActive((a) => (a - 1 + choices.length) % choices.length);
      return true;
    }
    if (ev.key === 'Enter' || ev.key === 'Tab') {
      pick(choices[active] ?? choices[0]!);
      return true;
    }
    if (ev.key === 'Escape') {
      setChoices([]);
      setTrigger(null);
      return true;
    }
    return false;
  };

  // --------------------------------------------------------------------------------------------- the toolbar

  const run = (cmd: Command) => {
    const e = editorRef.current;
    if (!e) return;
    cmd(e.state, e.view.dispatch, e.view);
    e.view.focus();
  };

  const askLink = () => {
    const e = editorRef.current;
    if (!e) return;
    if (e.state.selection.empty) {
      setNotice('Select the words to link first.');
      return;
    }
    setLinkAsk('');
  };
  const applyLink = (raw: string) => {
    const href = raw.trim() ? storedHref(raw) : null;
    if (raw.trim() && !href) {
      setNotice(
        'That address can’t be a link: use one starting http://, https:// or mailto:, or a page of the wiki.',
      );
      return;
    }
    run(setLink(href));
    setLinkAsk(null);
  };

  const mention = mentionAt !== null ? editorRef.current?.state.doc.nodeAt(mentionAt) : null;

  const nameChoose = (n: OfferedName, c: NameChoice | null) => {
    const k = n.name.toLowerCase();
    if (c) names.current.set(k, c);
    else names.current.delete(k);
    setNameChoices(Object.fromEntries(names.current));
    recompute.current();
  };

  const linkTo = (n: OfferedName, entity: { uid: string; name: string; type: string }) => {
    const e = editorRef.current;
    if (!e) return;
    const tr = linkName(e.state, new Set(n.blocks), n.name, entity.uid);
    if (!tr) {
      setNotice(`“${n.name}” is no longer written as plain words here.`);
      return;
    }
    refs.current.entities[entity.uid] ??= {
      name: entity.name,
      type: entity.type,
      typeLabel: entity.type,
      href: `/ui/w/${entity.uid}`,
    };
    e.view.dispatch(tr);
    void learn([...editorBlocks(e.state.doc).map((b) => b.content)]);
    nameChoose(n, null);
    setOffered((o) => o.filter((x) => x.name !== n.name));
  };

  // ------------------------------------------------------------------------------- where the panels go (W4c.4)

  /** A position of the editor's document on the screen (the caret by default), or null with no layout to go by. */
  const caretAt = useCallback((pos?: number): Anchor | null => {
    const e = editorRef.current;
    if (!e) return null;
    try {
      const at = pos ?? e.state.selection.head;
      const c = e.view.coordsAtPos(Math.max(0, Math.min(at, e.state.doc.content.size)));
      return anchorOf(c);
    } catch {
      return null;
    }
  }, []);
  const belowNamesButton = useCallback(
    (): Anchor | null => anchorOf(namesButton.current?.getBoundingClientRect() ?? null),
    [],
  );

  // A conflict's side-by-side (and their version kept for merging) sits after its passage.
  const editorNow = editorRef.current;
  const inEditor = (u: string) => (editorNow ? findBlock(editorNow.state.doc, u) !== null : false);
  const placedConflicts = conflicts.filter((c) => inEditor(c.uid));
  const looseConflicts = conflicts.filter((c) => !inEditor(c.uid));
  const atUids = [...new Set([...placedConflicts.map((c) => c.uid), ...pinned.map((t) => t.uid)])].sort();
  const atKey = atUids.join(' ');
  useEffect(() => {
    const e = editorRef.current;
    if (!e) return;
    e.view.dispatch(
      e.state.tr.setMeta(atPassageKey, atKey ? atKey.split(' ') : []).setMeta('addToHistory', false),
    );
    const first = atKey.split(' ')[0];
    if (first) atPassage.current.get(first)?.scrollIntoView?.({ block: 'nearest' });
  }, [atKey]);

  /** A new name chosen in the list: its words scrolled to and highlighted. */
  const showName = (n: OfferedName) => {
    const e = editorRef.current;
    if (!e) return;
    const ranges = wordsIn(e.state.doc, new Set(n.blocks), n.name);
    e.view.dispatch(e.state.tr.setMeta(highlightKey, ranges).setMeta('addToHistory', false));
    setHighlighted(n.name);
    const first = ranges[0];
    if (!first) {
      setNotice(`“${n.name}” is no longer written as plain words here.`);
      return;
    }
    try {
      const { node } = e.view.domAtPos(first.from);
      const el = node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
      el?.scrollIntoView?.({ block: 'center' });
    } catch {
      // No layout: nothing to scroll.
    }
  };
  useEffect(() => {
    if (namesOpen && offered.length === 0) setNamesOpen(false);
  }, [namesOpen, offered.length]);
  useEffect(() => {
    if (namesOpen) return;
    const e = editorRef.current;
    if (e && highlighted) {
      e.view.dispatch(e.state.tr.setMeta(highlightKey, []).setMeta('addToHistory', false));
      setHighlighted(null);
    }
  }, [namesOpen, highlighted]);

  const conflictCard = (c: Conflict) => (
    <section key={c.uid} className="editor-conflict" aria-label="A passage changed by someone else">
      <p>
        <strong>
          This passage was {c.theirs.version === null ? 'deleted' : 'changed'} by {who(c.theirs.author)}
        </strong>
        {c.theirs.summary ? ` (“${c.theirs.summary}”)` : ''} while you{' '}
        {c.mine === 'deleted' ? 'deleted it' : 'were changing it'}.
      </p>
      <div className="editor-sides">
        <div>
          <h3>Yours</h3>
          {c.mine === 'deleted' ? (
            <p className="muted">You deleted it.</p>
          ) : (
            <MineNow editor={editorRef.current} uid={c.uid} refs={refs.current} />
          )}
        </div>
        <div>
          <h3>Theirs</h3>
          <BlockPreview content={c.theirs.content} refs={refs.current} />
        </div>
      </div>
      <p className="editor-actions">
        <button type="button" onClick={() => resolve(c, 'mine')}>
          Keep mine
        </button>
        <button type="button" onClick={() => resolve(c, 'theirs')}>
          Take theirs
        </button>
        {c.mine === 'edited' && c.theirs.content && (
          <button type="button" onClick={() => resolve(c, 'merge')}>
            Merge by hand
          </button>
        )}
      </p>
    </section>
  );
  const pinnedCard = (t: Theirs) => (
    <aside key={t.uid} className="editor-pinned" aria-label="Their version, for merging">
      <p className="small-text muted">
        Their version, for merging by hand into yours (it stays here until you save).{' '}
        <button
          type="button"
          className="link-button"
          onClick={() => setPinned((p) => p.filter((x) => x.uid !== t.uid))}
        >
          Hide
        </button>
      </p>
      <BlockPreview content={t.content} refs={refs.current} />
    </aside>
  );

  if (loadError)
    return (
      <p className="note note-bad" role="alert">
        {loadError}{' '}
        <button type="button" className="link-button" onClick={() => onClose(false)}>
          Back to reading
        </button>
      </p>
    );

  return (
    <div className="doc-editor" data-testid="doc-editor">
      <div className="editor-toolbar" role="toolbar" aria-label="Editing">
        <div className="editor-tools">
          <select
            aria-label="Kind of passage"
            value={kind === 'other' ? '' : kind}
            onChange={(e) => e.target.value && run(setKind(e.target.value as BlockKind))}
          >
            <option value="" disabled>
              Passage…
            </option>
            {KINDS.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <Tool label="Bold (Ctrl+B)" onClick={() => run(marksCommands.bold)}>
            <strong>B</strong>
          </Tool>
          <Tool label="Italic (Ctrl+I)" onClick={() => run(marksCommands.italic)}>
            <em>I</em>
          </Tool>
          <Tool label="Underline (Ctrl+U)" onClick={() => run(marksCommands.underline)}>
            <u>U</u>
          </Tool>
          <Tool label="Strike through" onClick={() => run(marksCommands.strike)}>
            <s>S</s>
          </Tool>
          <Tool label="Link" onClick={askLink}>
            Link
          </Tool>
          <Tool
            label="Mention an entity (or type @ or [[)"
            onClick={() => {
              const e = editorRef.current;
              if (!e) return;
              e.view.dispatch(e.state.tr.insertText(' @'));
              e.view.focus();
            }}
          >
            @
          </Tool>
          <Tool label="Insert a fact" onClick={() => setFactPicker(true)}>
            Fact
          </Tool>
          <Tool label="Insert a table" onClick={() => run(insertTable)}>
            Table
          </Tool>
          <Tool label="Insert a timeline" onClick={() => setTimelinePicker(true)}>
            Timeline
          </Tool>
          <Tool label="Insert a map" onClick={() => setMapPicker(true)}>
            Map
          </Tool>
          {inTable && (
            <>
              <Tool label="Add a row" onClick={() => run(tableCommands.addRow)}>
                +Row
              </Tool>
              <Tool label="Add a column" onClick={() => run(tableCommands.addColumn)}>
                +Col
              </Tool>
              <Tool label="Delete the row" onClick={() => run(tableCommands.deleteRow)}>
                −Row
              </Tool>
              <Tool label="Delete the column" onClick={() => run(tableCommands.deleteColumn)}>
                −Col
              </Tool>
            </>
          )}
          <Tool label="New passage after this one" onClick={() => run(addBlockAfter)}>
            +¶
          </Tool>
          <Tool label="Move this passage up (Alt+Shift+↑)" onClick={() => run(moveBlock(-1))}>
            ↑
          </Tool>
          <Tool label="Move this passage down (Alt+Shift+↓)" onClick={() => run(moveBlock(1))}>
            ↓
          </Tool>
          <Tool label="Delete this passage" onClick={() => run(deleteBlock)}>
            Delete
          </Tool>
          <Tool label="Undo (Ctrl+Z)" onClick={() => run(undo)}>
            ↶
          </Tool>
          <Tool label="Redo (Ctrl+Y)" onClick={() => run(redo)}>
            ↷
          </Tool>
        </div>
        <span className="editor-toolbar-end">
          {offered.length > 0 && (
            <button
              ref={namesButton}
              type="button"
              className="small names-count"
              aria-expanded={namesOpen}
              aria-haspopup="dialog"
              onClick={() => setNamesOpen((o) => !o)}
            >
              {offered.length} new {offered.length === 1 ? 'name' : 'names'}
            </button>
          )}
          {inSection && onWhole && (
            <button type="button" className="small link-button" onClick={whole}>
              Edit the whole document
            </button>
          )}
          <span className="muted small-text" aria-live="polite">
            {saving ? 'Saving…' : dirty ? 'Unsaved changes' : savedOnce ? 'Saved' : ''}
          </span>
          <button type="button" className="primary" onClick={() => void save()} disabled={saving}>
            Save
          </button>
          <button type="button" onClick={done}>
            Done
          </button>
        </span>
      </div>

      {linkAsk !== null && (
        <Floating
          anchor={() => caretAt(editorRef.current?.state.selection.from)}
          follow={caretTick}
          testId="link-panel"
        >
          <form
            className="editor-panel"
            aria-label="The link"
            onSubmit={(e) => {
              e.preventDefault();
              applyLink(linkAsk);
            }}
          >
            <label>
              Link address{' '}
              <input
                autoFocus
                value={linkAsk}
                placeholder="https://… (empty to remove the link)"
                onChange={(e) => setLinkAsk(e.target.value)}
              />
            </label>{' '}
            <button type="submit">Set</button>{' '}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setLinkAsk(null);
                editorRef.current?.view.focus();
              }}
            >
              Cancel
            </button>
          </form>
        </Floating>
      )}

      {draftNote && (
        <p className="note editor-note" role="status">
          {draftNote}{' '}
          <button type="button" className="link-button" onClick={discard}>
            Discard it
          </button>
        </p>
      )}
      {notice && (
        <p className="note editor-note" role="status">
          {notice}{' '}
          <button type="button" className="link-button" onClick={() => setNotice(null)}>
            OK
          </button>
        </p>
      )}
      {status && (
        <div
          className={`note editor-note ${status.tone === 'bad' ? 'note-bad' : ''}`}
          role={status.tone === 'bad' ? 'alert' : 'status'}
        >
          {status.text}
          {status.lines && (
            <ul className="plain-list small-text">
              {status.lines.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* A conflict whose passage is no longer in your edit (you deleted it) is shown here; the rest at their passage. */}
      {looseConflicts.map(conflictCard)}
      {placedConflicts.map((c) => createPortal(conflictCard(c), elementAt(c.uid), `c-${c.uid}`))}
      {pinned.map((t) =>
        inEditor(t.uid) ? createPortal(pinnedCard(t), elementAt(t.uid), `p-${t.uid}`) : pinnedCard(t),
      )}

      {trigger && choices.length > 0 && (
        <Floating anchor={() => caretAt()} follow={caretTick} testId="mention-suggest">
          <ul className="editor-suggest" role="listbox" aria-label="Entities to mention">
            {choices.map((c, i) => (
              <li
                key={c.uid}
                role="option"
                aria-selected={i === active}
                className={i === active ? 'on' : ''}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(c);
                }}
              >
                <span>{c.name}</span>{' '}
                {c.formerly && <span className="muted small-text">formerly {c.matched}</span>}{' '}
                <span className="muted small-text">
                  {c.typeLabel}
                  {c.stub ? ' · stub' : ''}
                </span>
              </li>
            ))}
          </ul>
        </Floating>
      )}

      {mention && mention.type.name === 'mention' && mentionAt !== null && (
        <Floating
          anchor={() => caretAt(mentionAt)}
          follow={`${caretTick}:${mentionAt}`}
          testId="mention-panel"
        >
          <MentionPanel
            node={{
              entity: String(mention.attrs.entity),
              words: String(mention.attrs.words),
              follow: mention.attrs.follow === true,
            }}
            entity={refs.current.entities[String(mention.attrs.entity)]}
            onChange={(attrs) => {
              const e = editorRef.current;
              if (!e) return;
              let tr = e.state.tr;
              for (const [k, v] of Object.entries(attrs)) tr = tr.setNodeAttribute(mentionAt, k, v);
              e.view.dispatch(tr);
            }}
            onUnlink={() => {
              const e = editorRef.current;
              if (!e) return;
              e.view.dispatch(
                e.state.tr.replaceWith(mentionAt, mentionAt + 1, e.schema.text(String(mention.attrs.words))),
              );
              setMentionAt(null);
            }}
            onClose={() => {
              setMentionAt(null);
              editorRef.current?.view.focus();
            }}
          />
        </Floating>
      )}

      {factPicker && opened && (
        <Floating anchor={() => caretAt()} follow={caretTick} testId="fact-picker">
          <FactPicker
            path={path}
            entity={opened.document.entity}
            onPick={(f) => {
              refs.current.facts[f.fact] = { value: f.value, status: f.status, title: f.title };
              run(insertFact(f.fact));
              setFactPicker(false);
            }}
            onClose={() => {
              setFactPicker(false);
              editorRef.current?.view.focus();
            }}
          />
        </Floating>
      )}

      {timelinePicker && opened && (
        <Floating anchor={() => caretAt()} follow={caretTick} testId="timeline-picker">
          <TimelinePicker
            entity={opened.document.entity}
            onPick={(t) => {
              run(insertTimeline(t));
              setTimelinePicker(false);
            }}
            onClose={() => {
              setTimelinePicker(false);
              editorRef.current?.view.focus();
            }}
          />
        </Floating>
      )}

      {mapPicker && (
        <Floating anchor={() => caretAt()} follow={caretTick} testId="map-picker">
          <MapPicker
            onPick={(m) => {
              run(insertMap(m));
              setMapPicker(false);
            }}
            onClose={() => {
              setMapPicker(false);
              editorRef.current?.view.focus();
            }}
          />
        </Floating>
      )}

      <div ref={mount} className="editor-surface" />

      {offered.length > 0 && namesOpen && (
        <Floating anchor={belowNamesButton} follow={`${caretTick}:${offered.length}`} testId="names-panel">
          <section className="editor-names" role="dialog" aria-label="New names">
            <h3>
              New names in your words{' '}
              <button type="button" className="link-button" onClick={() => setNamesOpen(false)}>
                Close
              </button>
            </h3>
            <p className="muted small-text">
              Link each to its entity, make a stub, or mark it not an entity. None is needed to save: a name
              left as it is is listed for enrichment.
            </p>
            <ul className="plain-list">
              {offered.map((n) => (
                <NameRow
                  key={n.name}
                  name={n}
                  choice={nameChoices[n.name.toLowerCase()] ?? null}
                  types={types}
                  onLink={(e) => linkTo(n, e)}
                  onChoose={(c) => nameChoose(n, c)}
                  onShow={() => showName(n)}
                  shown={highlighted === n.name}
                />
              ))}
            </ul>
          </section>
        </Floating>
      )}
    </div>
  );
}

function Tool({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="tool"
      aria-label={label}
      title={label}
      // Keeps the selection in the editor while the button is pressed.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** The owner's current version of a block, as the reader would draw it. */
function MineNow({ editor, uid, refs }: { editor: Editor | null; uid: string; refs: Refs }) {
  const b = editor ? editorBlocks(editor.state.doc).find((x) => x.uid === uid) : undefined;
  return <BlockPreview content={b?.content ?? null} refs={refs} />;
}

function MentionPanel({
  node,
  entity,
  onChange,
  onUnlink,
  onClose,
}: {
  node: { entity: string; words: string; follow: boolean };
  entity: Refs['entities'][string] | undefined;
  onChange: (attrs: Record<string, unknown>) => void;
  onUnlink: () => void;
  onClose: () => void;
}) {
  const [words, setWords] = useState(node.words);
  return (
    <div className="editor-panel" role="dialog" aria-label="The mention">
      <p>
        Mentions <strong>{entity?.name ?? node.entity}</strong>
        {entity?.typeLabel ? <span className="muted small-text"> · {entity.typeLabel}</span> : null}
        {entity?.gone ? <span className="muted small-text"> · no longer in the wiki</span> : null}
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={node.follow}
          onChange={(e) => onChange({ follow: e.target.checked })}
        />{' '}
        Follow its current name (show “{entity?.name ?? '…'}” however it is renamed, instead of the words
        written)
      </label>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (words.trim()) onChange({ words: words.trim() });
        }}
      >
        <label>
          Words written <input value={words} onChange={(e) => setWords(e.target.value)} />
        </label>{' '}
        <button type="submit">Change</button>
      </form>
      <p className="editor-actions">
        <button type="button" onClick={onUnlink}>
          Remove the link (keep the words)
        </button>
        <button type="button" className="link-button" onClick={onClose}>
          Close
        </button>
      </p>
    </div>
  );
}

interface PickedFact {
  fact: string;
  label: string;
  value: string;
  status: string;
  title: string;
}

interface MapChoice {
  readonly uid: string;
  readonly name: string;
  readonly maps: MapChoice[];
}

/** W5c.2 (ADR 0143): the owner chooses a map to show in the document, with its caption and, if wanted, its date. */
function MapPicker({
  onPick,
  onClose,
}: {
  onPick: (m: { map: string; caption: string | null; date: string | null }) => void;
  onClose: () => void;
}) {
  const api = useProjectApi();
  const [maps, setMaps] = useState<{ uid: string; name: string; depth: number }[] | null>(null);
  const [map, setMap] = useState('');
  const [caption, setCaption] = useState('');
  const [date, setDate] = useState('');
  useEffect(() => {
    api
      .get<{ maps: MapChoice[] }>('/wiki/read/maps')
      .then((r) => {
        const out: { uid: string; name: string; depth: number }[] = [];
        const walk = (xs: readonly MapChoice[], depth: number) => {
          for (const m of xs) {
            out.push({ uid: m.uid, name: m.name, depth });
            walk(m.maps, depth + 1);
          }
        };
        walk(r.maps, 0);
        setMaps(out);
        if (out[0]) setMap(out[0].uid);
      })
      .catch(() => setMaps([]));
  }, [api]);
  return (
    <form
      className="editor-panel"
      role="dialog"
      aria-label="Insert a map"
      onSubmit={(e) => {
        e.preventDefault();
        if (map) onPick({ map, caption: caption.trim() || null, date: date.trim() || null });
      }}
    >
      {maps === null ? (
        <p className="muted">Loading the maps…</p>
      ) : maps.length === 0 ? (
        <p className="muted">The wiki has no maps yet.</p>
      ) : (
        <>
          <label>
            Map{' '}
            <select value={map} onChange={(e) => setMap(e.target.value)} autoFocus>
              {maps.map((m) => (
                <option key={m.uid} value={m.uid}>
                  {`${'\u2003'.repeat(m.depth)}${m.name}`}
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            Caption <input value={caption} onChange={(e) => setCaption(e.target.value)} />
          </label>{' '}
          <label>
            As of{' '}
            <input
              value={date}
              onChange={(e) => setDate(e.target.value)}
              placeholder="A date (empty: the reader’s)"
            />
          </label>{' '}
          <button type="submit">Insert</button>{' '}
        </>
      )}
      <button type="button" className="link-button" onClick={onClose}>
        Cancel
      </button>
    </form>
  );
}

function FactPicker({
  path,
  entity,
  onPick,
  onClose,
}: {
  path: (p: string) => string;
  entity: { uid: string; name: string } | null;
  onPick: (f: PickedFact) => void;
  onClose: () => void;
}) {
  const api = useProjectApi();
  const [of, setOf] = useState(entity);
  const [facts, setFacts] = useState<PickedFact[] | null>(null);
  const [find, setFind] = useState('');
  const [found, setFound] = useState<Choice[]>([]);
  useEffect(() => {
    if (!of) return;
    setFacts(null);
    api
      .get<{ facts: PickedFact[] }>(path(`facts?entity=${encodeURIComponent(of.uid)}`))
      .then((r) => setFacts(r.facts))
      .catch(() => setFacts([]));
  }, [api, path, of]);
  useEffect(() => {
    if (!find.trim()) {
      setFound([]);
      return;
    }
    const t = window.setTimeout(() => {
      api
        .get<{ choices: Choice[] }>(path(`mentions?q=${encodeURIComponent(find.trim())}`))
        .then((r) => setFound(r.choices))
        .catch(() => undefined);
    }, 200);
    return () => window.clearTimeout(t);
  }, [api, path, find]);
  return (
    <div className="editor-panel" role="dialog" aria-label="Insert a fact">
      <p>
        Facts of <strong>{of?.name ?? '…'}</strong>{' '}
        <button type="button" className="link-button" onClick={onClose}>
          Close
        </button>
      </p>
      <label>
        Another entity{' '}
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Any of its names" />
      </label>
      {found.length > 0 && (
        <ul className="plain-list">
          {found.map((c) => (
            <li key={c.uid}>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setOf({ uid: c.uid, name: c.name });
                  setFind('');
                }}
              >
                {c.name}
              </button>{' '}
              <span className="muted small-text">{c.typeLabel}</span>
            </li>
          ))}
        </ul>
      )}
      {facts === null ? (
        <p className="muted">Loading its facts…</p>
      ) : facts.length === 0 ? (
        <p className="muted">No facts to insert.</p>
      ) : (
        <ul className="plain-list editor-facts">
          {facts.map((f) => (
            <li key={f.fact}>
              <button type="button" className="link-button" onClick={() => onPick(f)}>
                <span className="muted small-text">{f.label}:</span> {f.value}
                {f.status ? <span className="muted small-text"> ({f.status})</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * W5b.2 (ADR 0141): the timeline to insert: one of the saved timelines, or the page's own entity as a lane; a caption
 * either way. The block is drawn read-only where it stands; its lanes and range change in Timelines (or in Markdown).
 */
function TimelinePicker({
  entity,
  onPick,
  onClose,
}: {
  entity: { uid: string; name: string } | null;
  onPick: (t: { timeline?: string; lanes?: unknown[]; caption?: string }) => void;
  onClose: () => void;
}) {
  const api = useProjectApi();
  const [saved, setSaved] = useState<{ uid: string; title: string; words: string }[] | null>(null);
  const [caption, setCaption] = useState('');
  useEffect(() => {
    api
      .get<{ timelines: { uid: string; title: string; words: string }[] }>('/wiki/read/timelines')
      .then((r) => setSaved(r.timelines))
      .catch(() => setSaved([]));
  }, [api]);
  const withCaption = caption.trim() ? { caption: caption.trim() } : {};
  return (
    <div className="editor-panel" role="dialog" aria-label="Insert a timeline">
      <p>
        Insert a timeline{' '}
        <button type="button" className="link-button" onClick={onClose}>
          Close
        </button>
      </p>
      <label>
        Caption <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Optional" />
      </label>
      {entity && (
        <p>
          <button
            type="button"
            className="link-button"
            onClick={() => onPick({ lanes: [{ kind: 'entity', entity: entity.uid }], ...withCaption })}
          >
            {entity.name}’s own timeline
          </button>
        </p>
      )}
      {saved === null ? (
        <p className="muted">Loading the saved timelines…</p>
      ) : saved.length === 0 ? (
        <p className="muted">No saved timelines yet: build one on the Timelines page.</p>
      ) : (
        <ul className="plain-list">
          {saved.map((t) => (
            <li key={t.uid}>
              <button
                type="button"
                className="link-button"
                onClick={() => onPick({ timeline: t.uid, ...withCaption })}
              >
                {t.title}
              </button>{' '}
              <span className="muted small-text">{t.words}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NameRow({
  name,
  choice,
  types,
  onLink,
  onChoose,
  onShow,
  shown,
}: {
  name: OfferedName;
  choice: NameChoice | null;
  types: { key: string; label: string }[];
  onLink: (e: { uid: string; name: string; type: string }) => void;
  onChoose: (c: NameChoice | null) => void;
  /** W4c.4: scroll to its words and highlight them. */
  onShow: () => void;
  shown: boolean;
}) {
  const [stubType, setStubType] = useState(types.find((t) => t.key === 'person')?.key ?? types[0]?.key ?? '');
  // W4c.2: "More…" makes the entity now, with its identity facts (close names asked about first), and links to it.
  const [more, setMore] = useState(false);
  if (more)
    return (
      <li className="editor-name">
        <p>
          <strong>“{name.name}”</strong> <span className="muted small-text">in “{name.sentence}”</span>
        </p>
        <NewEntityForm
          compact
          name={name.name}
          {...(stubType ? { type: stubType } : {})}
          onMade={(e) => {
            setMore(false);
            onLink({ uid: e.uid, name: e.name, type: e.type });
          }}
          onCancel={() => setMore(false)}
        />
      </li>
    );
  return (
    <li className={`editor-name${shown ? ' editor-name-shown' : ''}`}>
      <p>
        <button
          type="button"
          className="link-button name-show"
          onClick={onShow}
          aria-label={`Show “${name.name}” in the text`}
        >
          <strong>“{name.name}”</strong>
        </button>{' '}
        <span className="muted small-text">in “{name.sentence}”</span>
      </p>
      {choice ? (
        <p>
          {choice.stub
            ? `Will be a new stub (${types.find((t) => t.key === choice.stub!.type)?.label ?? choice.stub.type}) when you save.`
            : 'Will be marked not an entity when you save.'}{' '}
          <button type="button" className="link-button" onClick={() => onChoose(null)}>
            Undo
          </button>
        </p>
      ) : (
        <p className="editor-actions">
          {name.candidates.map((c) => (
            <button key={c.uid} type="button" onClick={() => onLink(c)}>
              Link to {c.name}{' '}
              <span className="muted small-text">
                ({c.type}
                {c.why ? `, ${c.why}` : ''})
              </span>
            </button>
          ))}
          <span className="editor-stub">
            <select
              aria-label={`Type of the stub for ${name.name}`}
              value={stubType}
              onChange={(e) => setStubType(e.target.value)}
            >
              {types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => stubType && onChoose({ name: name.name, stub: { type: stubType } })}
            >
              Make a stub
            </button>
            <button type="button" onClick={() => setMore(true)} title="Make it now, with its identity facts">
              More…
            </button>
          </span>
          <button
            type="button"
            onClick={() =>
              onChoose({ name: name.name, notEntity: 'Marked not an entity by the owner in the editor.' })
            }
          >
            Not an entity
          </button>
        </p>
      )}
    </li>
  );
}
