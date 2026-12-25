/**
 * DASH-8 (#330): a type change names the type's version it was made from, and an image note's change the note's.
 *
 * - The Types page and `wiki_guide` topic types (and a type's enrichment page) give each type's version.
 * - A change naming an older version is refused (`CONFLICT`), saying what the type holds now and its version; one
 *   naming the current version applies; an agent's change without one behaves as before. Two changes of one revision
 *   name the same version. `wiki_type` takes it the same way, and convert_field too.
 * - A note's change naming an older version is refused, saying what it says now; without one, as before.
 * Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { imagePage, saveImageNote } from '../../src/wiki/gallery-page.js';
import { enrichmentTopic, typesTopic } from '../../src/wiki/schema-guide.js';
import type { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { typesPage } from '../../src/wiki/type-changes.js';
import { imageWorld, WIKI as IMAGE_WIKI } from './w5a-world.js';
import { importTypedWiki, WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
  toolsVersion: { version: { id: 'f00dcafe', tools: 40, build: '1.0.2+abc1234' }, listed: null },
} as never;

async function wikiType(svc: WikiService, args: Record<string, unknown>) {
  const tool = new Map<string, McpToolProvider>(
    wikiWriteTools(deps, () => svc, { mode: 'primary', sweepCap: () => 50 }).map((x) => [x.name, x]),
  ).get('wiki_type')!;
  const r = await tool.handler(tool.inputSchema.parse({ ownerWords: 'Please.', ...args }), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { text, isError: r.isError === true };
}

const refusal = (f: () => unknown): WikiError => {
  try {
    f();
  } catch (e) {
    if (e instanceof WikiError) return e;
    throw e;
  }
  throw new Error('not refused');
};

const owner = { author: 'owner', summary: 'Type change' };

describe('DASH-8 a type’s version', () => {
  it('is given on the Types page, in topic types and on a type’s enrichment page', () => {
    const w = importTypedWiki();
    const id = w.wiki(WIKI).id;
    const v = w.store.typeVersion(id, 'character')!;
    expect(typesPage(w.store, id, () => false).find((t) => t.key === 'character')!.version).toBe(v);
    expect(typesTopic(w.store, id, 'character')).toMatchObject({
      types: [{ type: 'character', version: v }],
    });
    expect(enrichmentTopic(w.store, id, 'character').version).toBe(v);
    w.edit(WIKI, owner, [{ op: 'change_type', type: 'character', checklist: '- Names.' }]);
    expect(w.store.typeVersion(id, 'character')).toBe(v + 1);
  });

  it('refuses a change made from an older version, saying what the type holds now', () => {
    const w = importTypedWiki();
    const id = w.wiki(WIKI).id;
    const v = w.store.typeVersion(id, 'character')!;
    w.edit(WIKI, { author: 'agent:test' }, [
      { op: 'change_type', type: 'character', checklist: '- Theirs.' },
    ]);
    const e = refusal(() =>
      w.edit(WIKI, owner, [{ op: 'change_type', type: 'character', checklist: '- Mine.', version: v }]),
    );
    expect(e.code).toBe('CONFLICT');
    expect(e.message).toMatch(/has changed since version/);
    expect(e.details).toMatchObject({ type: 'character', version: v + 1, checklist: '- Theirs.' });
    expect(w.store.typeDef(id, 'character')!.checklist).toBe('- Theirs.');
    // Named at the version it is now, it applies; with none (an agent's call as before), too.
    w.edit(WIKI, owner, [{ op: 'change_type', type: 'character', checklist: '- Mine.', version: v + 1 }]);
    expect(w.store.typeDef(id, 'character')!.checklist).toBe('- Mine.');
    w.edit(WIKI, { author: 'agent:test' }, [{ op: 'change_type', type: 'character', checklist: '- Again.' }]);
    expect(w.store.typeDef(id, 'character')!.checklist).toBe('- Again.');
  });

  it('lets two changes of one revision name the same version', () => {
    const w = importTypedWiki();
    const id = w.wiki(WIKI).id;
    const v = w.store.typeVersion(id, 'character')!;
    w.edit(WIKI, owner, [
      { op: 'change_type', type: 'character', checklist: '- One.', version: v },
      { op: 'change_type', type: 'character', about: 'A person of the world.', version: v },
    ]);
    expect(w.store.typeDef(id, 'character')).toMatchObject({
      checklist: '- One.',
      about: 'A person of the world.',
    });
  });

  it('is taken by wiki_type: an older one refused, the current one applied', async () => {
    const w = importTypedWiki();
    const id = w.wiki(WIKI).id;
    const v = w.store.typeVersion(id, 'character')!;
    w.edit(WIKI, owner, [{ op: 'change_type', type: 'character', checklist: '- Owner’s.' }]);
    const old = await wikiType(w, {
      change: { op: 'change_type', type: 'character', checklist: '- X.', version: v },
    });
    expect(old.isError).toBe(true);
    expect(old.text).toMatch(/CONFLICT/);
    expect(w.store.typeDef(id, 'character')!.checklist).toBe('- Owner’s.');
    const now = await wikiType(w, {
      change: { op: 'change_type', type: 'character', checklist: '- X.', version: v + 1 },
    });
    expect(now.isError).toBe(false);
    expect(w.store.typeDef(id, 'character')!.checklist).toBe('- X.');
  });

  it('refuses the other type changes made from an older version too', () => {
    const w = importTypedWiki();
    const id = w.wiki(WIKI).id;
    const v = w.store.typeVersion(id, 'place')!;
    w.edit(WIKI, owner, [{ op: 'change_type', type: 'place', about: 'Somewhere.' }]);
    const field = { key: 'wharf', label: 'Wharf', value: 'text', about: 'Its wharf.' } as const;
    for (const op of [
      { op: 'add_field', type: 'place', field, version: v },
      { op: 'change_type', type: 'place', label: 'Locale', version: v },
      { op: 'convert_field', type: 'place', field: 'wharf', types: ['place'], version: v },
    ] as const)
      expect(refusal(() => w.edit(WIKI, owner, [op as never])).code, op.op).toBe('CONFLICT');
  });
});

describe('DASH-8 an image note’s version', () => {
  it('refuses a change made from an older version, saying what the note says now', async () => {
    const x = await imageWorld();
    try {
      const art = x.imageOf('as_art1');
      saveImageNote(x.svc, IMAGE_WIKI, {
        image: art,
        region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        text: 'A clasp',
      });
      const n = imagePage(x.svc, IMAGE_WIKI, art, null).notes[0]!;
      saveImageNote(x.svc, IMAGE_WIKI, { image: art, note: n.uid, canon: true });
      const e = refusal(() =>
        saveImageNote(x.svc, IMAGE_WIKI, {
          image: art,
          note: n.uid,
          text: 'A gold clasp',
          version: n.version,
        }),
      );
      expect(e.code).toBe('CONFLICT');
      expect(e.message).toMatch(/It now reads “A clasp” \(what it shows is canon\)/);
      const now = imagePage(x.svc, IMAGE_WIKI, art, null).notes[0]!;
      expect(now.version).not.toBe(n.version);
      expect(e.details).toMatchObject({ note: n.uid, version: now.version, text: 'A clasp', canon: true });
      saveImageNote(x.svc, IMAGE_WIKI, {
        image: art,
        note: n.uid,
        text: 'A gold clasp',
        version: now.version,
      });
      expect(imagePage(x.svc, IMAGE_WIKI, art, null).notes[0]).toMatchObject({
        text: 'A gold clasp',
        canon: true,
      });
      // Without a version, as before.
      saveImageNote(x.svc, IMAGE_WIKI, { image: art, note: n.uid, text: 'A clasp of gold' });
      expect(imagePage(x.svc, IMAGE_WIKI, art, null).notes[0]!.text).toBe('A clasp of gold');
    } finally {
      x.close();
    }
  });

  it('DASH-8 moving a note changed by someone else is refused', async () => {
    const x = await imageWorld();
    try {
      const art = x.imageOf('as_art1');
      saveImageNote(x.svc, IMAGE_WIKI, {
        image: art,
        region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        text: 'A clasp',
      });
      const n = imagePage(x.svc, IMAGE_WIKI, art, null).notes[0]!;
      // Moved meanwhile (an agent, or another tab).
      const theirs = { kind: 'rect', x: 0.5, y: 0.5, w: 0.2, h: 0.2 } as const;
      saveImageNote(x.svc, IMAGE_WIKI, { image: art, note: n.uid, region: theirs });
      const e = refusal(() =>
        saveImageNote(x.svc, IMAGE_WIKI, {
          image: art,
          note: n.uid,
          region: { kind: 'rect', x: 0.3, y: 0.3, w: 0.2, h: 0.2 },
          version: n.version,
        }),
      );
      expect(e.code).toBe('CONFLICT');
      expect(imagePage(x.svc, IMAGE_WIKI, art, null).notes[0]!.region).toEqual(theirs);
    } finally {
      x.close();
    }
  });
});
