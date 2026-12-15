/**
 * W4c.1 (ADR 0122): what an editing session knows apart from the editor itself, kept free of React so it is tested on
 * its own: the save it would send, the local draft, and how changes made by others meanwhile are brought in.
 *
 * - **The save**: the document's blocks in their new order (new blocks with the uids the editor gave them when they were
 *   made), the blocks whose content differs from what the editor opened with, and the versions the editor holds, so
 *   the bridge can tell which blocks someone else changed meanwhile.
 * - **The draft**: an unsaved edit survives a reload or a lost connection: kept in the browser's storage (each access
 *   in try/catch: a private window or a full store loses the draft, never the page), dropped on save or discard.
 * - **Others' changes**: a block the owner has not touched is brought in where it stands; one the owner changed is a
 *   conflict, shown with both versions side by side, for the owner to choose (never overwritten silently).
 */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import type { BlockContent } from '../../../src/wiki/content';
import { blockNode, docToBlocks } from '../../../src/wiki/schema';
import { eachBlock } from './behaviour';

/** JSON with its keys in order: two contents are the same when these are equal. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v as Record<string, unknown>)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

export interface Block {
  uid: string;
  content: BlockContent;
}

/** The document's blocks as the editor holds them, in order (every block has its uid: the uid plugin sees to it). */
export function editorBlocks(doc: PMNode): Block[] {
  return docToBlocks(doc).map((b) => ({ uid: b.uid ?? '', content: b.content }));
}

export interface SavePayload {
  document: string;
  order: string[];
  blocks: { uid: string; content: BlockContent }[];
  base: Record<string, number>;
  names?: { name: string; stub?: { type: string }; notEntity?: string }[];
  summary?: string;
  /** W4c.4: a section's save, placed against its neighbours (the bridge touches nothing outside it). */
  section?: { after: string | null; before: string | null };
}

export { passagesInPage, passagesOf, sectionOf, type Passage, type SectionInfo } from './sections';
import type { SectionInfo } from './sections';

/**
 * What a save sends, and whether there is anything to save. `original` is each block's content as the editor opened
 * it (stable JSON, by uid); `base` the versions it holds.
 */
export function savePayload(
  document: string,
  blocks: readonly Block[],
  original: ReadonlyMap<string, string>,
  base: Readonly<Record<string, number>>,
  section?: SectionInfo | null,
): { payload: SavePayload; dirty: boolean; changed: Block[] } {
  const order = blocks.map((b) => b.uid);
  const changed = blocks.filter((b) => original.get(b.uid) !== stableJson(b.content));
  const was = [...original.keys()];
  const reordered = was.length !== order.length || was.some((u, i) => order[i] !== u);
  return {
    payload: {
      document,
      order,
      blocks: changed,
      base: { ...base },
      ...(section ? { section: { after: section.after, before: section.before } } : {}),
    },
    dirty: changed.length > 0 || reordered,
    changed,
  };
}

export { draftKey, draftsOf, dropDraft, readDraft, writeDraft, type Draft } from './drafts';

// -------------------------------------------------------------------------------------------- others' changes

/** A block as it stands after someone else's change (null content: they deleted it). */
export interface Theirs {
  uid: string;
  version: number | null;
  content: BlockContent | null;
  revision: string | null;
  author: string | null;
  summary: string | null;
}

/** Where a block is in the editor's document (null when it is not there). */
export function findBlock(doc: PMNode, uid: string): { node: PMNode; pos: number } | null {
  let found: { node: PMNode; pos: number } | null = null;
  eachBlock(doc, (node, pos) => {
    if (!found && node.attrs.uid === uid) found = { node, pos };
  });
  return found;
}

/** Puts their version of a block in the editor in place of the owner's (or takes it out, when they deleted it). */
export function takeTheirs(editor: Editor, t: Theirs): void {
  const at = findBlock(editor.state.doc, t.uid);
  const tr = editor.state.tr.setMeta('addToHistory', false);
  if (!at) {
    if (!t.content) return;
    tr.insert(editor.state.doc.content.size, nodeOf(editor, t.uid, t.content));
  } else if (!t.content) {
    tr.delete(at.pos, at.pos + at.node.nodeSize);
    if (tr.doc.childCount === 0) tr.insert(0, editor.schema.nodes.paragraph!.create());
  } else tr.replaceWith(at.pos, at.pos + at.node.nodeSize, nodeOf(editor, t.uid, t.content));
  editor.view.dispatch(tr);
}

/** A block added by someone else, put after the block it follows (or first). */
export function addTheirs(editor: Editor, t: Theirs & { after: string | null }): void {
  if (!t.content || findBlock(editor.state.doc, t.uid)) return;
  const after = t.after ? findBlock(editor.state.doc, t.after) : null;
  const pos = after ? after.pos + after.node.nodeSize : 0;
  editor.view.dispatch(
    editor.state.tr.setMeta('addToHistory', false).insert(pos, nodeOf(editor, t.uid, t.content)),
  );
}

/** A stored block as a node of the editor's schema (its frames are not drawn here: a frame is kept as the block's). */
function nodeOf(editor: Editor, uid: string, content: BlockContent): PMNode {
  const { frames: _frames, ...rest } = content;
  void _frames;
  return editor.schema.nodeFromJSON(blockNode(uid, rest).toJSON());
}

/** Places the caret in a block (at its start), for opening the editor where the owner clicked. */
export function caretInBlock(editor: Editor, uid: string): boolean {
  const at = findBlock(editor.state.doc, uid);
  if (!at) return false;
  const $pos = editor.state.doc.resolve(Math.min(at.pos + 1, editor.state.doc.content.size));
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near($pos)));
  return true;
}

/** The entity and fact uids a set of blocks refers to (what the editor must know to draw them). */
export function referencesOf(blocks: readonly (BlockContent | null)[]): {
  entities: string[];
  facts: string[];
} {
  const entities = new Set<string>();
  const facts = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.type === 'mention' && typeof o.entity === 'string') entities.add(o.entity);
      if (o.type === 'fact' && typeof o.fact === 'string') facts.add(o.fact);
      Object.values(o).forEach(walk);
    }
  };
  blocks.forEach(walk);
  return { entities: [...entities], facts: [...facts] };
}
