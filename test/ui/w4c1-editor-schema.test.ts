// @vitest-environment jsdom
/**
 * W4c.1 (ADR 0122): the editor's schema is the wiki's, exactly. Every node and mark of `src/wiki/schema.ts` has an
 * extension, no extension names anything the schema lacks, and the schema the editor runs on has the same types in the
 * same order with the same content expressions, groups, attributes (and defaults) and flags, so the editor can produce
 * nothing the schema lacks.
 */
import { Editor, Node } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import { afterEach, describe, expect, it } from 'vitest';
import { wikiSchema } from '../../src/wiki/schema.js';
import { createWikiEditor, type EditorHooks } from '../../ui/src/editor/behaviour.js';
import { schemaExtensions } from '../../ui/src/editor/extensions.js';

export const HOOKS: EditorHooks = {
  save: () => undefined,
  notice: () => undefined,
  images: () => new Set(),
  entity: () => undefined,
  fact: () => undefined,
};

const editors: Editor[] = [];
afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
});

const NODE_FIELDS = [
  'content',
  'marks',
  'group',
  'inline',
  'atom',
  'selectable',
  'draggable',
  'code',
  'whitespace',
  'definingAsContext',
  'definingForContent',
  'defining',
  'isolating',
  'linebreakReplacement',
] as const;
const MARK_FIELDS = ['inclusive', 'excludes', 'group', 'spanning', 'code'] as const;

/** What a type's structure is, as the schema compiled it (its attributes with their defaults). */
function structure(s: Schema) {
  const nodes: Record<string, unknown>[] = [];
  for (const [name, t] of Object.entries(s.nodes)) {
    nodes.push({
      name,
      ...Object.fromEntries(NODE_FIELDS.map((f) => [f, (t.spec as Record<string, unknown>)[f]])),
      attrs: Object.fromEntries(
        Object.entries(t.spec.attrs ?? {}).map(([k, a]) => [
          k,
          { default: a.default as unknown, validate: a.validate },
        ]),
      ),
      contentMatch: t.spec.content ?? '',
      inlineContent: t.inlineContent,
      isBlock: t.isBlock,
      markSet: t.markSet?.map((m) => m.name) ?? null,
    });
  }
  const marks: Record<string, unknown>[] = [];
  for (const [name, t] of Object.entries(s.marks)) {
    marks.push({
      name,
      ...Object.fromEntries(MARK_FIELDS.map((f) => [f, (t.spec as Record<string, unknown>)[f]])),
      attrs: Object.fromEntries(
        Object.entries(t.spec.attrs ?? {}).map(([k, a]) => [k, a.default as unknown]),
      ),
      excludes: Object.values(s.marks)
        .filter((m) => t.excludes(m))
        .map((m) => m.name),
    });
  }
  return { top: s.topNodeType.name, nodes, marks };
}

describe('the editor’s schema', () => {
  it('is the wiki’s, type for type, in the same order, with the same structure and attributes', () => {
    const editor = createWikiEditor({
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
      hooks: HOOKS,
    });
    editors.push(editor);
    const mine = structure(editor.schema);
    const theirs = structure(wikiSchema);
    expect(mine.top).toBe('doc');
    expect(mine.nodes.map((n) => n.name)).toEqual(Object.keys(wikiSchema.nodes));
    expect(mine.marks.map((m) => m.name)).toEqual(Object.keys(wikiSchema.marks));
    expect(mine).toEqual(theirs);
  });

  it('has one extension for every node and mark, and none for anything else', () => {
    const names = schemaExtensions().map((e) => e.name);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual(
      [...Object.keys(wikiSchema.nodes), ...Object.keys(wikiSchema.marks)].sort(),
    );
  });

  it('refuses to start with an extension missing, or with one the schema lacks', () => {
    const without = schemaExtensions().filter((e) => e.name !== 'fact');
    expect(
      () =>
        new Editor({
          schemaSpec: wikiSchema.spec,
          extensions: without,
          injectCSS: false,
          enableCoreExtensions: false,
        }),
    ).toThrow(/requires a local node extension named 'fact'/);
    const extra = [...schemaExtensions(), Node.create({ name: 'iframe', group: 'block', atom: true })];
    expect(
      () =>
        new Editor({
          schemaSpec: wikiSchema.spec,
          extensions: extra,
          injectCSS: false,
          enableCoreExtensions: false,
        }),
    ).toThrow(/'iframe' is not in schemaSpec/);
  });

  it('takes no node or mark from Tiptap’s own extensions (only behaviour)', () => {
    const editor = createWikiEditor({
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
      hooks: HOOKS,
    });
    editors.push(editor);
    const types = editor.extensionManager.extensions.filter((e) => e.type !== 'extension').map((e) => e.name);
    expect([...types].sort()).toEqual(
      [...Object.keys(wikiSchema.nodes), ...Object.keys(wikiSchema.marks)].sort(),
    );
  });
});
