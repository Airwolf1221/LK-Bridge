/**
 * W4c.1 (ADR 0122): what the editor does beyond the schema: keys, undo and redo, block uids from the moment a block is
 * made, the block commands (split, join, add, delete, reorder, change type), tables, paste and drop, the `@` and `[[`
 * trigger for mentions, and how mentions and fact references are drawn while editing.
 */
import { Editor, Extension, type AnyExtension } from '@tiptap/core';
import { baseKeymap, chainCommands, toggleMark } from '@tiptap/pm/commands';
import { history, redo, undo } from '@tiptap/pm/history';
import { keymap } from '@tiptap/pm/keymap';
import {
  DOMSerializer,
  Fragment,
  Slice,
  type DOMOutputSpec,
  type Mark,
  type Node as PMNode,
  type ResolvedPos,
  type Schema,
} from '@tiptap/pm/model';
import { liftListItem, sinkListItem, splitListItem } from '@tiptap/pm/schema-list';
import type { EditorState } from '@tiptap/pm/state';
import {
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type Command,
  type Transaction,
} from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';
import type { EditorView, NodeView } from '@tiptap/pm/view';
import { schemaExtensions, wikiSchema } from './extensions';
import { cleanPastedHtml, holdsImages, IMAGE_ONLY_REFUSED, IMAGE_REFUSED } from './paste';

// --------------------------------------------------------------------------------------------------- block uids

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';

/** A new block's permanent uid (`b_` and 16 Crockford base-32 characters, as the store makes them). */
export function newBlockUid(
  random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n)),
): string {
  const bytes = random(16);
  let out = '';
  for (let i = 0; i < 16; i++) out += CROCKFORD[bytes[i]! & 31];
  return `b_${out}`;
}

/** The containers whose children are the document's blocks (the blocks themselves carry a uid). */
const CONTAINERS = new Set(['doc', 'frame', 'layout', 'column']);

/** Every block of a document (at any depth of frames and columns), with its position. */
export function eachBlock(doc: PMNode, f: (node: PMNode, pos: number) => void): void {
  const walk = (parent: PMNode, offset: number) => {
    parent.forEach((child, at) => {
      const pos = offset + at;
      if (CONTAINERS.has(child.type.name)) walk(child, pos + 1);
      else if ('uid' in (child.type.spec.attrs ?? {})) f(child, pos);
    });
  };
  walk(doc, 0);
}

export const uidKey = new PluginKey('wiki-uids');

/**
 * Every block has its permanent uid from the moment it is made: a block without one (split off, typed, pasted) gets a
 * new one at once; of two blocks with the same uid (a split copies its attributes, a pasted copy too) the one that was
 * there keeps it and the other gets a new one.
 */
export function uidPlugin(make: () => string = newBlockUid): Plugin {
  return new Plugin({
    key: uidKey,
    appendTransaction(trs, oldState, newState) {
      if (!trs.some((tr) => tr.docChanged)) return null;
      const was = new Map<string, number>();
      eachBlock(oldState.doc, (n, pos) => {
        if (n.attrs.uid) was.set(String(n.attrs.uid), pos);
      });
      const mapping = new Mapping();
      for (const tr of trs) mapping.appendMapping(tr.mapping);
      const at = new Map<string, number[]>();
      const missing: number[] = [];
      eachBlock(newState.doc, (n, pos) => {
        const uid = n.attrs.uid as string | null;
        if (!uid) missing.push(pos);
        else at.set(uid, [...(at.get(uid) ?? []), pos]);
      });
      for (const [uid, list] of at) {
        if (list.length < 2) continue;
        const old = was.get(uid);
        const keep = old !== undefined && list.includes(mapping.map(old, 1)) ? mapping.map(old, 1) : list[0]!;
        for (const pos of list) if (pos !== keep) missing.push(pos);
      }
      if (!missing.length) return null;
      const tr = newState.tr;
      for (const pos of missing) tr.setNodeAttribute(pos, 'uid', make());
      return tr;
    },
  });
}

// ------------------------------------------------------------------------------------------------- where we are

/** The top-level block (a child of the document, a frame or a column) the selection is in, and its position. */
export function blockAt($pos: ResolvedPos): { node: PMNode; pos: number; depth: number } | null {
  for (let d = $pos.depth; d > 0; d--) {
    const parent = $pos.node(d - 1);
    if (CONTAINERS.has(parent.type.name) && !CONTAINERS.has($pos.node(d).type.name))
      return { node: $pos.node(d), pos: $pos.before(d), depth: d };
  }
  // A selected block (an image, a rule).
  const after = $pos.nodeAfter;
  if (after && 'uid' in (after.type.spec.attrs ?? {}))
    return { node: after, pos: $pos.pos, depth: $pos.depth + 1 };
  return null;
}

const inType = ($pos: ResolvedPos, name: string): number | null => {
  for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type.name === name) return d;
  return null;
};

// --------------------------------------------------------------------------------------------------- commands

/** Leaves a list from an empty item: the item becomes a paragraph after the list. */
const exitEmptyItem: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type.name !== 'list_text' || $from.parent.content.size > 0) return false;
  const itemDepth = $from.depth - 1;
  const item = $from.node(itemDepth);
  if (item.childCount > 1) return false;
  const listDepth = itemDepth - 1;
  // Only from the outermost list: a nested empty item lifts one level instead.
  if (
    inType($from.node(listDepth - 1) ? state.doc.resolve($from.before(listDepth)) : $from, 'list_item') !==
    null
  )
    return liftListItem(state.schema.nodes.list_item!)(state, dispatch);
  const list = $from.node(listDepth);
  if (dispatch) {
    const tr = state.tr;
    const listPos = $from.before(listDepth);
    const after = listPos + list.nodeSize;
    tr.insert(after, state.schema.nodes.paragraph!.create());
    if (list.childCount === 1) tr.delete(listPos, after);
    else tr.delete($from.before(itemDepth), $from.after(itemDepth));
    const p = tr.mapping.map(after) - (list.childCount === 1 ? 0 : 0);
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(p + 1, tr.doc.content.size))));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

const inListText: Command = (state) => state.selection.$from.parent.type.name === 'list_text';
const hardBreak: Command = (state, dispatch) => {
  if (state.selection.$from.parent.type.spec.code) return false;
  if (dispatch)
    dispatch(state.tr.replaceSelectionWith(state.schema.nodes.hard_break!.create()).scrollIntoView());
  return true;
};

/** In a table cell, Enter is a line break (a cell holds words only). */
const enterInCell: Command = (state, dispatch) => {
  const n = state.selection.$from.parent.type.name;
  if (n !== 'table_cell' && n !== 'table_header') return false;
  return hardBreak(state, dispatch);
};

/** Moves the block the selection is in up or down among its neighbours. */
export function moveBlock(dir: -1 | 1): Command {
  return (state, dispatch) => {
    const b = blockAt(state.selection.$from);
    if (!b) return false;
    const $b = state.doc.resolve(b.pos);
    const parent = $b.parent;
    const index = $b.index();
    const other = index + dir;
    if (other < 0 || other >= parent.childCount) return false;
    if (dispatch) {
      const neighbour = parent.child(other);
      const tr = state.tr;
      const offset = state.selection.from - b.pos;
      if (dir === -1) {
        const start = b.pos - neighbour.nodeSize;
        tr.replaceWith(start, b.pos + b.node.nodeSize, [b.node, neighbour]);
        tr.setSelection(selectionAt(tr.doc, start, offset, b.node));
      } else {
        const end = b.pos + b.node.nodeSize + neighbour.nodeSize;
        tr.replaceWith(b.pos, end, [neighbour, b.node]);
        tr.setSelection(selectionAt(tr.doc, b.pos + neighbour.nodeSize, offset, b.node));
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

const selectionAt = (doc: PMNode, blockPos: number, offset: number, node: PMNode) =>
  node.isAtom || node.isLeaf
    ? NodeSelection.create(doc, blockPos)
    : TextSelection.near(doc.resolve(Math.min(blockPos + Math.max(1, offset), doc.content.size)));

/** Deletes the block the selection is in. */
export const deleteBlock: Command = (state, dispatch) => {
  const b = blockAt(state.selection.$from);
  if (!b) return false;
  if (dispatch) {
    const tr = state.tr.delete(b.pos, b.pos + b.node.nodeSize);
    // A container left empty goes too.
    if (tr.doc.content.size === 0) tr.insert(0, state.schema.nodes.paragraph!.create());
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(b.pos, tr.doc.content.size))));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/** Adds an empty paragraph after the block the selection is in. */
export const addBlockAfter: Command = (state, dispatch) => {
  const b = blockAt(state.selection.$from);
  const at = b ? b.pos + b.node.nodeSize : state.doc.content.size;
  if (dispatch) {
    const tr = state.tr.insert(at, state.schema.nodes.paragraph!.create());
    tr.setSelection(TextSelection.create(tr.doc, at + 1));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

export type BlockKind = 'paragraph' | 'h1' | 'h2' | 'h3' | 'h4' | 'quote' | 'bullets' | 'numbers' | 'code';

/** The inline content of a textblock or a list's items (joined by line breaks), for changing a block's type. */
function inlineOf(node: PMNode): Fragment {
  const S = node.type.schema;
  if (node.isTextblock) return node.content;
  const parts: PMNode[] = [];
  node.descendants((n) => {
    if (n.type.name === 'list_text' || n.type.name === 'table_cell' || n.type.name === 'table_header') {
      if (parts.length) parts.push(S.nodes.hard_break!.create());
      n.content.forEach((c) => parts.push(c));
      return false;
    }
    return true;
  });
  return Fragment.from(parts);
}

/** What kind of block the selection is in, as the type menu names it. */
export function kindOf(state: EditorState): BlockKind | 'other' {
  const b = blockAt(state.selection.$from);
  if (!b) return 'other';
  const n = b.node;
  switch (n.type.name) {
    case 'paragraph':
      return 'paragraph';
    case 'heading':
      return `h${Math.min(4, Math.max(1, Number(n.attrs.level)))}` as BlockKind;
    case 'quote':
      return 'quote';
    case 'list':
      return n.attrs.ordered ? 'numbers' : 'bullets';
    case 'code_block':
      return 'code';
    default:
      return 'other';
  }
}

/** Changes the block the selection is in to another kind, keeping its words and its uid. */
export function setKind(kind: BlockKind): Command {
  return (state, dispatch) => {
    const b = blockAt(state.selection.$from);
    if (!b) return false;
    const n = b.node;
    if (!['paragraph', 'heading', 'quote', 'list', 'code_block'].includes(n.type.name)) return false;
    const uid = n.attrs.uid as string | null;
    const inline =
      n.type.name === 'code_block'
        ? Fragment.from(n.textContent ? state.schema.text(n.textContent) : [])
        : inlineOf(n);
    let next: PMNode;
    switch (kind) {
      case 'paragraph':
        next = state.schema.nodes.paragraph!.create({ uid }, inline);
        break;
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
        next = state.schema.nodes.heading!.create({ uid, level: Number(kind.slice(1)) }, inline);
        break;
      case 'quote':
        next = state.schema.nodes.quote!.create({ uid }, inline);
        break;
      case 'code':
        next = state.schema.nodes.code_block!.create(
          { uid },
          n.textContent ? state.schema.text(n.textContent) : null,
        );
        break;
      case 'bullets':
      case 'numbers': {
        const ordered = kind === 'numbers';
        if (n.type.name === 'list') {
          next = state.schema.nodes.list!.create(
            { ...n.attrs, ordered, start: ordered ? (n.attrs.start as number | null) : null },
            n.content,
          );
          break;
        }
        // Each line of the block becomes an item.
        const lines: PMNode[][] = [[]];
        inline.forEach((c) =>
          c.type.name === 'hard_break' ? lines.push([]) : lines[lines.length - 1]!.push(c),
        );
        next = state.schema.nodes.list!.create(
          { uid, ordered },
          lines.map((l) =>
            state.schema.nodes.list_item!.create(null, state.schema.nodes.list_text!.create(null, l)),
          ),
        );
        break;
      }
    }
    if (dispatch) {
      const tr = state.tr.replaceWith(b.pos, b.pos + n.nodeSize, next);
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(b.pos + 2, tr.doc.content.size))));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

// ------------------------------------------------------------------------------------------------------ tables

function cellAt(state: EditorState): { table: PMNode; tablePos: number; row: number; col: number } | null {
  const $p = state.selection.$from;
  const td = inType($p, 'table_cell') ?? inType($p, 'table_header');
  const t = inType($p, 'table');
  if (td === null || t === null) return null;
  return { table: $p.node(t), tablePos: $p.before(t), row: $p.index(t), col: $p.index(td - 1) };
}

function rebuildTable(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  f: (
    rows: PMNode[][],
    at: { row: number; col: number },
  ) => { rows: PMNode[][]; row: number; col: number } | null,
): boolean {
  const c = cellAt(state);
  if (!c) return false;
  const rows: PMNode[][] = [];
  c.table.forEach((r) => {
    const cells: PMNode[] = [];
    r.forEach((cell) => cells.push(cell));
    rows.push(cells);
  });
  const next = f(rows, { row: c.row, col: c.col });
  if (!next || !next.rows.length || !next.rows[0]!.length) return false;
  if (dispatch) {
    const header = c.table.attrs.headerRow as boolean;
    const table = state.schema.nodes.table!.create(
      c.table.attrs,
      next.rows.map((r, i) =>
        state.schema.nodes.table_row!.create(
          null,
          r.map((cell) =>
            (i === 0 && header ? state.schema.nodes.table_header! : state.schema.nodes.table_cell!).create(
              null,
              cell.content,
            ),
          ),
        ),
      ),
    );
    const tr = state.tr.replaceWith(c.tablePos, c.tablePos + c.table.nodeSize, table);
    let pos = c.tablePos + 1;
    table.forEach((r, _o, i) => {
      if (i < next.row) pos += r.nodeSize;
    });
    const row = table.child(Math.min(next.row, table.childCount - 1));
    pos += 1;
    row.forEach((cell, _o, j) => {
      if (j < next.col) pos += cell.nodeSize;
    });
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)));
    dispatch(tr.scrollIntoView());
  }
  return true;
}

const emptyCell = (schema: Schema) => schema.nodes.table_cell!.create();
export const tableCommands = {
  addRow: ((state, dispatch) =>
    rebuildTable(state, dispatch, (rows, at) => {
      const width = rows[0]!.length;
      rows.splice(
        at.row + 1,
        0,
        Array.from({ length: width }, () => emptyCell(state.schema)),
      );
      return { rows, row: at.row + 1, col: at.col };
    })) as Command,
  deleteRow: ((state, dispatch) =>
    rebuildTable(state, dispatch, (rows, at) => {
      if (rows.length < 2) return null;
      rows.splice(at.row, 1);
      return { rows, row: Math.min(at.row, rows.length - 1), col: at.col };
    })) as Command,
  addColumn: ((state, dispatch) =>
    rebuildTable(state, dispatch, (rows, at) => ({
      rows: rows.map((r) => [...r.slice(0, at.col + 1), emptyCell(state.schema), ...r.slice(at.col + 1)]),
      row: at.row,
      col: at.col + 1,
    }))) as Command,
  deleteColumn: ((state, dispatch) =>
    rebuildTable(state, dispatch, (rows, at) => {
      if (rows[0]!.length < 2) return null;
      return {
        rows: rows.map((r) => r.filter((_c, j) => j !== at.col)),
        row: at.row,
        col: Math.max(0, at.col - 1),
      };
    })) as Command,
};

/** Moves to the next (or previous) table cell. */
function goCell(dir: 1 | -1): Command {
  return (state, dispatch) => {
    const c = cellAt(state);
    if (!c) return false;
    const width = c.table.child(c.row).childCount;
    let row = c.row;
    let col = c.col + dir;
    if (col >= width) {
      row++;
      col = 0;
    } else if (col < 0) {
      row--;
      col = row >= 0 ? c.table.child(row).childCount - 1 : 0;
    }
    if (row < 0) return true;
    if (row >= c.table.childCount) return tableCommands.addRow(state, dispatch);
    if (dispatch) {
      let pos = c.tablePos + 1;
      for (let i = 0; i < row; i++) pos += c.table.child(i).nodeSize;
      pos += 1;
      for (let j = 0; j < col; j++) pos += c.table.child(row).child(j).nodeSize;
      dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(pos + 1))));
    }
    return true;
  };
}

/** A new table of two columns and two rows (a header row), after the block the selection is in. */
export const insertTable: Command = (state, dispatch) => {
  const b = blockAt(state.selection.$from);
  const at = b ? b.pos + b.node.nodeSize : state.doc.content.size;
  if (dispatch) {
    const row = (head: boolean) =>
      state.schema.nodes.table_row!.create(
        null,
        [0, 1].map(() => (head ? state.schema.nodes.table_header! : state.schema.nodes.table_cell!).create()),
      );
    const tr = state.tr.insert(
      at,
      state.schema.nodes.table!.create({ headerRow: true }, [row(true), row(false)]),
    );
    tr.setSelection(TextSelection.near(tr.doc.resolve(at + 4)));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/**
 * W5b.2 (ADR 0141): a timeline block (a saved timeline, or its own lanes) after the block the selection is in, selected.
 * Its words and range are read and checked by the server when the document is saved.
 */
export function insertTimeline(attrs: {
  timeline?: string;
  lanes?: readonly unknown[];
  caption?: string;
}): Command {
  return (state, dispatch) => {
    const b = blockAt(state.selection.$from);
    const at = b ? b.pos + b.node.nodeSize : state.doc.content.size;
    if (dispatch) {
      const node = state.schema.nodes.timeline!.create({
        timeline: attrs.timeline ?? null,
        lanes: attrs.lanes ?? null,
        caption: attrs.caption?.trim() ? attrs.caption.trim() : null,
      });
      const tr = state.tr.insert(at, node);
      tr.setSelection(NodeSelection.create(tr.doc, at));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/** W5c.2 (ADR 0143): a map after the passage the caret is in (read-only in the document; "Open map" in the reader). */
export const insertMap =
  (attrs: { map: string; caption: string | null; date: string | null }): Command =>
  (state, dispatch) => {
    const b = blockAt(state.selection.$from);
    const at = b ? b.pos + b.node.nodeSize : state.doc.content.size;
    if (dispatch) {
      const tr = state.tr.insert(at, state.schema.nodes.map!.create(attrs));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };

// ---------------------------------------------------------------------------------------------------- the keys

/** A mark toggled on the selection (the editor's own mark type, by name). */
const markCommand =
  (name: string): Command =>
  (state, dispatch) =>
    toggleMark(state.schema.marks[name]!)(state, dispatch);
export const marksCommands = {
  bold: markCommand('bold'),
  italic: markCommand('italic'),
  underline: markCommand('underline'),
  strike: markCommand('strike'),
  code: markCommand('code'),
  sub: markCommand('sub'),
  sup: markCommand('sup'),
};

/** Sets or removes the link on the selection; refuses addresses the wiki will not show (the caller says so). */
export function setLink(href: string | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (empty) return false;
    if (dispatch) {
      const tr = state.tr.removeMark(from, to, state.schema.marks.link);
      if (href) tr.addMark(from, to, state.schema.marks.link!.create({ href }));
      dispatch(tr);
    }
    return true;
  };
}

function wikiKeymap(save: () => void): Plugin {
  const item = (state: EditorState) => state.schema.nodes.list_item!;
  return keymap({
    Enter: chainCommands(enterInCell, exitEmptyItem, (s, d) =>
      inListText(s) ? splitListItem(item(s))(s, d) : false,
    ),
    'Shift-Enter': hardBreak,
    'Mod-Enter': hardBreak,
    Tab: chainCommands(goCell(1), (s, d) => (inListText(s) ? sinkListItem(item(s))(s, d) : false)),
    'Shift-Tab': chainCommands(goCell(-1), (s, d) => (inListText(s) ? liftListItem(item(s))(s, d) : false)),
    'Mod-b': marksCommands.bold,
    'Mod-i': marksCommands.italic,
    'Mod-u': marksCommands.underline,
    'Mod-Shift-s': marksCommands.strike,
    'Mod-e': marksCommands.code,
    'Mod-z': undo,
    'Shift-Mod-z': redo,
    'Mod-y': redo,
    'Alt-Shift-ArrowUp': moveBlock(-1),
    'Alt-Shift-ArrowDown': moveBlock(1),
    'Mod-s': () => {
      save();
      return true;
    },
  });
}

// -------------------------------------------------------------------------------------- paste, drop and images

export interface EditorHooks {
  /** Ctrl/⌘+S. */
  save: () => void;
  /** A line to show the owner (a refused image). */
  notice: (text: string) => void;
  /** The image blocks the document had when the editor opened it: only these may be moved (cut and pasted). */
  images: () => ReadonlySet<string>;
  /** What a mention and a fact reference show now (the editor draws them from it). */
  entity: (uid: string) => { name: string; typeLabel: string; formerly?: string[]; gone?: true } | undefined;
  fact: (uid: string) => { value: string; status: string; title: string; gone?: string } | undefined;
  /** A mention was clicked (to change its "follow current name" switch). */
  mentionClicked?: (pos: number) => void;
  /** A fact reference was clicked. */
  factClicked?: (pos: number) => void;
  /** Keys before the editor's own (the mention picker's arrows, Enter and Escape): true when taken. */
  keyHook?: (event: KeyboardEvent) => boolean;
  /** The mentions and fact references drawn now: redrawn when what they show arrives or changes. */
  views?: Set<{ redraw(): void }>;
}

/** Takes out of a pasted slice the images that are not existing ones being moved (cut here and pasted). */
function keepMovedImages(slice: Slice, view: EditorView, hooks: EditorHooks): Slice {
  const inDoc = new Set<string>();
  eachBlock(view.state.doc, (n) => {
    if (n.type.name === 'image' && n.attrs.uid) inDoc.add(String(n.attrs.uid));
  });
  const allowed = hooks.images();
  let refused = false;
  const filter = (f: Fragment): Fragment => {
    const out: PMNode[] = [];
    f.forEach((n) => {
      if (n.type.name === 'image') {
        const uid = n.attrs.uid as string | null;
        if (!uid || !allowed.has(uid) || inDoc.has(uid)) {
          refused = true;
          return;
        }
        out.push(n);
        return;
      }
      out.push(n.isLeaf ? n : n.copy(filter(n.content)));
    });
    return Fragment.from(out);
  };
  const content = filter(slice.content);
  if (refused) hooks.notice(IMAGE_REFUSED);
  return refused ? new Slice(content, slice.openStart, slice.openEnd) : slice;
}

function pastePlugin(hooks: EditorHooks): Plugin {
  return new Plugin({
    key: new PluginKey('wiki-paste'),
    props: {
      transformPastedHTML: (html) => {
        if (holdsImages(html, [])) hooks.notice(IMAGE_REFUSED);
        return cleanPastedHtml(html, document);
      },
      transformPasted: (slice, view) =>
        (view as { dragging?: { move?: boolean } | null }).dragging?.move
          ? slice
          : keepMovedImages(slice, view, hooks),
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        const html = event.clipboardData?.getData('text/html') ?? '';
        const text = event.clipboardData?.getData('text/plain') ?? '';
        if (files.some((f) => f.type.startsWith('image/')) && !html && !text) {
          hooks.notice(IMAGE_ONLY_REFUSED);
          return true;
        }
        return false;
      },
      handleDrop: (_view, event, _slice, moved) => {
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (files.length) {
          hooks.notice(IMAGE_ONLY_REFUSED);
          return true;
        }
        return false;
      },
    },
  });
}

/**
 * The editor's own copies: as the editor draws them, except a line break, which is wrapped in a marked span, because
 * ProseMirror's paste drops a `<br>` that ends a block (a block's last line break would be lost on cut and paste).
 */
function clipboardPlugin(schema: Schema): Plugin {
  const base = DOMSerializer.fromSchema(schema);
  const nodes = {
    ...base.nodes,
    hard_break: () => ['span', { 'data-wiki-node': 'hard_break' }, ['br']] as DOMOutputSpec,
  };
  return new Plugin({
    key: new PluginKey('wiki-clipboard'),
    props: { clipboardSerializer: new DOMSerializer(nodes, base.marks) },
  });
}

// ------------------------------------------------------------------------------------- mentions and fact refs

/** A mention as the editor draws it: the words written, its entity's type and current name on hover. */
class MentionView implements NodeView {
  dom: HTMLElement;
  constructor(
    private node: PMNode,
    private hooks: EditorHooks,
    getPos: () => number | undefined,
  ) {
    this.dom = document.createElement('span');
    this.dom.setAttribute('contenteditable', 'false');
    this.dom.addEventListener('click', () => {
      const p = getPos();
      if (p !== undefined) hooks.mentionClicked?.(p);
    });
    this.draw();
    hooks.views?.add(this);
  }
  redraw() {
    this.draw();
  }
  destroy() {
    this.hooks.views?.delete(this);
  }
  private draw() {
    const e = this.hooks.entity(String(this.node.attrs.entity));
    const follow = this.node.attrs.follow === true;
    this.dom.className = `wiki-mention editor-mention${e?.gone ? ' wiki-mention-gone' : ''}${follow ? ' editor-follow' : ''}`;
    this.dom.textContent = follow && e && !e.gone ? e.name : String(this.node.attrs.words);
    this.dom.title = e
      ? `${e.typeLabel ? `${e.typeLabel} · ` : ''}${e.name}${follow ? ' (follows its current name)' : ''}${e.gone ? ' (no longer in the wiki)' : ''}`
      : '';
  }
  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.draw();
    return true;
  }
  ignoreMutation() {
    return true;
  }
}

/** A fact reference as the editor draws it: the fact's value with its precision, as it stands. */
class FactView implements NodeView {
  dom: HTMLElement;
  constructor(
    private node: PMNode,
    private hooks: EditorHooks,
    getPos: () => number | undefined,
  ) {
    this.dom = document.createElement('span');
    this.dom.setAttribute('contenteditable', 'false');
    this.dom.addEventListener('click', () => {
      const p = getPos();
      if (p !== undefined) hooks.factClicked?.(p);
    });
    this.draw();
    hooks.views?.add(this);
  }
  redraw() {
    this.draw();
  }
  destroy() {
    this.hooks.views?.delete(this);
  }
  private draw() {
    const f = this.hooks.fact(String(this.node.attrs.fact));
    this.dom.className = `wiki-fact editor-fact${f?.gone ? ' wiki-fact-gone' : f?.status ? ` wiki-fact-${f.status.split(' ')[0]}` : ''}`;
    this.dom.textContent = f ? f.value : 'a fact';
    if (f?.status) {
      const s = document.createElement('span');
      s.className = 'wiki-fact-status';
      s.textContent = f.status;
      this.dom.appendChild(s);
    }
    this.dom.title = f?.title ?? '';
  }
  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.draw();
    return true;
  }
  ignoreMutation() {
    return true;
  }
}

// ------------------------------------------------------------------------------------- the mention trigger

/** The `@` or `[[` being typed just before the cursor, and what follows it. */
export interface Trigger {
  readonly from: number;
  readonly to: number;
  readonly query: string;
  readonly kind: '@' | '[[';
}

export function triggerAt(state: EditorState): Trigger | null {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  const start = Math.max(0, $from.parentOffset - 60);
  const before = $from.parent.textBetween(start, $from.parentOffset, undefined, '￼');
  const at = /(?:^|[\s(“"‘'])@([^\s@￼][^@￼]{0,40})$/u.exec(before) ?? /(?:^|[\s(“"‘'])@()$/u.exec(before);
  if (at) {
    const query = at[1]!;
    if (/\s{2}|[.,;:!?]\s/.test(query)) return null;
    return { from: $from.pos - query.length - 1, to: $from.pos, query, kind: '@' };
  }
  const br = /\[\[([^\]￼]{0,60})$/u.exec(before);
  if (br) return { from: $from.pos - br[1]!.length - 2, to: $from.pos, query: br[1]!, kind: '[[' };
  return null;
}

/** The marks a mention takes from the words around it: all but link (a mention is a link of its own) and code. */
function mentionMarks(marks: readonly Mark[]): readonly Mark[] {
  return marks.filter((m) => m.type.name !== 'link' && m.type.name !== 'code');
}

/** Replaces a trigger's words with a mention of an entity (the words written: the name chosen). */
export function insertMention(t: Trigger, entity: string, words: string): Command {
  return (state, dispatch) => {
    if (dispatch) {
      // W4h.2 (FB-064): an @ or [[ typed inside a bold or italic run gives a mention with the marks active at the
      // trigger (stored marks, or those at the cursor), and the space after it continues the run.
      const marks = mentionMarks(state.storedMarks ?? state.selection.$from.marks());
      const node = state.schema.nodes.mention!.create({ entity, words, follow: false }, null, marks);
      const tr = state.tr.replaceWith(t.from, t.to, [node, state.schema.text(' ', marks)]);
      tr.setSelection(TextSelection.create(tr.doc, t.from + node.nodeSize + 1));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/** Inserts a fact reference at the cursor. */
export function insertFact(fact: string): Command {
  return (state, dispatch) => {
    if (!state.selection.$from.parent.inlineContent) return false;
    if (dispatch)
      dispatch(state.tr.replaceSelectionWith(state.schema.nodes.fact!.create({ fact })).scrollIntoView());
    return true;
  };
}

/**
 * Links a name's plain words to an entity in the given blocks: each place the name is written (not already a mention)
 * becomes a mention with the words as written. Returns how many it linked.
 */
export function linkName(
  state: EditorState,
  blocks: ReadonlySet<string>,
  name: string,
  entity: string,
): Transaction | null {
  const tr = state.tr;
  const found: { from: number; to: number; words: string; marks: readonly Mark[] }[] = [];
  eachBlock(state.doc, (block, pos) => {
    if (!blocks.has(String(block.attrs.uid))) return;
    block.descendants((n, at) => {
      if (!n.isText || n.marks.some((m) => m.type.name === 'link')) return;
      const text = n.text ?? '';
      let i = text.indexOf(name);
      while (i >= 0) {
        const before = i === 0 ? '' : text[i - 1]!;
        const after = text[i + name.length] ?? '';
        if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after))
          found.push({
            from: pos + 1 + at + i,
            to: pos + 1 + at + i + name.length,
            words: name,
            marks: mentionMarks(n.marks),
          });
        i = text.indexOf(name, i + name.length);
      }
    });
  });
  if (!found.length) return null;
  for (const f of found.reverse())
    tr.replaceWith(
      f.from,
      f.to,
      // W4h.2 (FB-064): the mention keeps the marks of the words it replaces (a bold name linked stays bold).
      state.schema.nodes.mention!.create({ entity, words: f.words, follow: false }, null, f.marks),
    );
  return tr;
}

// ----------------------------------------------------------------------------------------------- the editor

/** The editor's own behaviour, as one Tiptap extension. */
function behaviour(hooks: EditorHooks): AnyExtension {
  return Extension.create({
    name: 'wikiBehaviour',
    priority: 1000,
    addProseMirrorPlugins() {
      return [
        history(),
        wikiKeymap(hooks.save),
        keymap(baseKeymap),
        uidPlugin(),
        pastePlugin(hooks),
        new Plugin({
          key: new PluginKey('wiki-views'),
          props: {
            nodeViews: {
              mention: (node, _view, getPos) => new MentionView(node, hooks, getPos),
              fact: (node, _view, getPos) => new FactView(node, hooks, getPos),
            },
          },
        }),
        clipboardPlugin(this.editor.schema),
      ];
    },
  });
}

/** The editor, on the wiki's schema: `schemaSpec` makes the schema's structure the editor's. */
export function createWikiEditor(o: {
  element?: HTMLElement;
  content: Record<string, unknown>;
  hooks: EditorHooks;
  editable?: boolean;
  onUpdate?: (e: Editor, tr: Transaction) => void;
  onSelection?: (e: Editor) => void;
}): Editor {
  const editor = new Editor({
    ...(o.element ? { element: o.element } : {}),
    schemaSpec: wikiSchema.spec,
    extensions: [...schemaExtensions(), behaviour(o.hooks)],
    content: o.content,
    injectCSS: false,
    editable: o.editable ?? true,
    enableInputRules: false,
    enablePasteRules: false,
    // Tiptap's own keymap (Enter, Backspace and the like) gives way to the wiki's, which knows its schema.
    enableCoreExtensions: { keymap: false },
    editorProps: {
      // The suggestions' keys (arrows, Enter, Tab, Escape) before any keymap: Enter picks, it doesn't split.
      handleKeyDown: (_view, event) => o.hooks.keyHook?.(event) ?? false,
      attributes: {
        class: 'wiki-prose editor-prose',
        'aria-label': 'Document text',
        role: 'textbox',
        'aria-multiline': 'true',
      },
    },
    ...(o.onUpdate ? { onUpdate: ({ editor, transaction }) => o.onUpdate!(editor, transaction) } : {}),
    ...(o.onSelection ? { onSelectionUpdate: ({ editor }) => o.onSelection!(editor) } : {}),
  });
  // The editor, reachable from its element (the browser tests drive it the way input would).
  if (o.element) Object.defineProperty(editor.view.dom, 'wikiEditor', { value: editor, configurable: true });
  return editor;
}

/** The editor whose element this is (for the browser tests). */
export function editorOf(el: Element | null): Editor | undefined {
  const held = el as unknown as { wikiEditor?: Editor } | null;
  return held?.wikiEditor;
}
