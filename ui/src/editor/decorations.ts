/**
 * W4c.4 (ADR 0125): two decorations of the editor, kept out of the editor's content (nothing here is ever saved).
 *
 * - **At a passage**: an element after a passage (by uid), for what concerns that passage alone, a conflict's
 *   side-by-side or their version kept for merging by hand. It moves with the passage as the owner edits, and its
 *   events are its own (buttons work; the editor ignores them).
 * - **Highlights**: words shown highlighted (a new name chosen in the list), mapped through the owner's edits until
 *   other words are highlighted or none.
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { eachBlock } from './behaviour';

export const atPassageKey = new PluginKey<{ uids: string[]; set: DecorationSet }>('wiki-at-passage');

/** The elements after passages: `elementFor(uid)` gives the same element each time (React renders into it). */
export function atPassagePlugin(elementFor: (uid: string) => HTMLElement): Plugin {
  const build = (doc: PMNode, uids: readonly string[]) => {
    const decos: Decoration[] = [];
    if (uids.length)
      eachBlock(doc, (node, pos) => {
        const uid = String(node.attrs.uid ?? '');
        if (uid && uids.includes(uid))
          decos.push(
            Decoration.widget(pos + node.nodeSize, () => elementFor(uid), {
              key: `at-${uid}`,
              side: -1,
              ignoreSelection: true,
              stopEvent: () => true,
            }),
          );
      });
    return DecorationSet.create(doc, decos);
  };
  return new Plugin({
    key: atPassageKey,
    state: {
      init: () => ({ uids: [] as string[], set: DecorationSet.empty }),
      apply(tr, was) {
        const uids = tr.getMeta(atPassageKey) as string[] | undefined;
        if (uids === undefined && !tr.docChanged) return was;
        const next = uids ?? was.uids;
        return { uids: next, set: build(tr.doc, next) };
      },
    },
    props: { decorations: (state) => atPassageKey.getState(state)?.set ?? null },
  });
}

export const highlightKey = new PluginKey<DecorationSet>('wiki-highlight');

export function highlightPlugin(): Plugin {
  return new Plugin({
    key: highlightKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        const ranges = tr.getMeta(highlightKey) as { from: number; to: number }[] | undefined;
        if (ranges)
          return DecorationSet.create(
            tr.doc,
            ranges.map((r) => Decoration.inline(r.from, r.to, { class: 'name-highlight' })),
          );
        return set.map(tr.mapping, tr.doc);
      },
    },
    props: { decorations: (state) => highlightKey.getState(state) ?? null },
  });
}

/** Where `words` are written as plain text in the passages `uids` (each run of text searched on its own). */
export function wordsIn(
  doc: PMNode,
  uids: ReadonlySet<string>,
  words: string,
): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  if (!words) return out;
  eachBlock(doc, (node, pos) => {
    if (!uids.has(String(node.attrs.uid ?? ''))) return;
    node.descendants((n, at) => {
      if (!n.isText || !n.text) return;
      if (n.marks.some((m) => m.type.name === 'link')) return;
      let i = n.text.indexOf(words);
      while (i >= 0) {
        const from = pos + 1 + at + i;
        out.push({ from, to: from + words.length });
        i = n.text.indexOf(words, i + words.length);
      }
    });
  });
  return out;
}
