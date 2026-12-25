/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- tool JSON */
/**
 * WRITE-6 (issue #304): an agent's edit that swaps a heading for a paragraph, or a paragraph for a heading, by mistake
 * (its text under the anchor one passage out) is refused, nothing of it applied, naming the passage and its likely
 * intended neighbour. The same words in a new style are fine; allowTypeChange lets a real change through; the owner's
 * editor, a revert and a start-up pass are never checked. All through the real MCP tools.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { BlockContent } from '../../src/wiki/content.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { editorDocument, saveDocument } from '../../src/wiki/owner-edit.js';
import { WikiService } from '../../src/wiki/service.js';
import { ARKONA_CALENDAR, day, WIKI } from './helpers.js';
import { toolsOf, type Called } from './w5a-tools.js';

const para = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const heading = (text: string): BlockContent => ({
  type: 'heading',
  level: 2,
  content: [{ type: 'text', text }],
});
const OWNER = { author: 'owner' };
const CHAT = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

const LEDGER = 'Owns the complete ledger of the treasury and its seals.';

function world() {
  let t = Date.UTC(2026, 11, 12);
  const w = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(7),
    liveChecks: false,
  });
  w.createWiki(WIKI, 'Arkona', ARKONA_CALENDAR);
  w.setPresent(WIKI, day(5931, 'jan', 1));
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$e', type: 'institution', name: 'The Treasury' },
    { op: 'create_document', ref: '$d', entity: '$e', name: 'Overview' },
    { op: 'insert_block', ref: '$p0', document: '$d', content: para('An office of the crown.') },
    { op: 'insert_block', ref: '$h1', document: '$d', after: '$p0', content: heading('Purpose') },
    { op: 'insert_block', ref: '$p1', document: '$d', after: '$h1', content: para(LEDGER) },
    { op: 'insert_block', ref: '$h2', document: '$d', after: '$p1', content: heading('History') },
    { op: 'insert_block', ref: '$p2', document: '$d', after: '$h2', content: para('Founded in 5A 800.') },
    { op: 'insert_block', ref: '$h3', document: '$d', after: '$p2', content: heading('Notes') },
  ]).refs as Record<string, string>;
  const tools = toolsOf(w);
  const call = async (name: string, args: Record<string, unknown>): Promise<Called> => {
    const tool: McpToolProvider = tools.get(name)!;
    const res = await tool.handler(tool.inputSchema.parse(args), CHAT);
    const text = (res.content[0] as { text: string }).text;
    let body: unknown;
    try {
      body = JSON.parse(text.split('\n')[0]!);
    } catch {
      body = null;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tool JSON
    return { body: body as any, text, isError: res.isError === true, content: res.content };
  };
  const read = async () => {
    const x = await call('wiki_read', { document: r.$d });
    expect(x.isError, x.text).toBe(false);
    return x.body.markdown as string;
  };
  const stored = () => w.document(r.$d!).blocks.map((b) => [b.content.type, b.text]);
  const revisions = () =>
    w.db.prepare<[], { n: number }>("SELECT count(*) AS n FROM revisions WHERE state = 'applied'").get()!.n;
  const open = async () => {
    const o = await call('wiki_revision', { action: 'open', summary: 'A test draft' });
    expect(o.isError, o.text).toBe(false);
    return o.body.revision as string;
  };
  return { w, r, call, read, stored, revisions, open };
}
type World = ReturnType<typeof world>;

/** The Markdown with the passage under `uid`'s anchor written as `line` instead. */
function swap(md: string, uid: string, line: string): string {
  const lines = md.split('\n');
  const at = lines.findIndex((l) => l.startsWith(`<!-- ${uid}`));
  expect(at, `anchor of ${uid}`).toBeGreaterThanOrEqual(0);
  lines[at + 1] = line;
  return lines.join('\n');
}

/** The anchor and passage of `uid` alone, from Markdown (up to the next anchor). */
function passage(md: string, uid: string): string {
  const from = md.indexOf(`<!-- ${uid}`);
  const next = md.indexOf('<!-- b_', from + 5);
  return (next < 0 ? md.slice(from) : md.slice(from, next)).trim();
}

/** The run from `uid`'s anchor to the end. */
const runFrom = (md: string, uid: string) => md.slice(md.indexOf(`<!-- ${uid}`));

/** The section of heading `h1` (it and the passage under it), sent whole. */
const sectionOf = (x: World, md: string) => {
  const from = md.indexOf(`<!-- ${x.r.$h1}`);
  return md.slice(from, md.indexOf(`<!-- ${x.r.$h2}`)).trim();
};

/** Every way an agent's Markdown edit comes in: `mutated` is the whole read with one passage changed. */
const WAYS = [
  [
    'wiki_edit, one passage',
    (x: World, mutated: string, uid: string, extra: object) =>
      x.call('wiki_edit', { document: x.r.$d, markdown: passage(mutated, uid), ...extra }),
  ],
  [
    'wiki_edit, a run',
    (x: World, mutated: string, uid: string, extra: object) =>
      x.call('wiki_edit', { document: x.r.$d, markdown: runFrom(mutated, uid), ...extra }),
  ],
  [
    'wiki_edit, a section',
    (x: World, mutated: string, _uid: string, extra: object) =>
      x.call('wiki_edit', {
        document: x.r.$d,
        section: x.r.$h1,
        markdown: sectionOf(x, mutated),
        ...extra,
      }),
  ],
  [
    'wiki_edit, the whole document',
    (x: World, mutated: string, _uid: string, extra: object) =>
      x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: mutated, ...extra }),
  ],
  [
    'wiki_edit in a draft',
    async (x: World, mutated: string, uid: string, extra: object) =>
      x.call('wiki_edit', {
        document: x.r.$d,
        markdown: passage(mutated, uid),
        revision: await x.open(),
        ...extra,
      }),
  ],
  [
    'wiki_revision add with Markdown',
    async (x: World, mutated: string, uid: string, extra: object) =>
      x.call('wiki_revision', {
        action: 'add',
        revision: await x.open(),
        markdown: [{ document: x.r.$d, markdown: passage(mutated, uid), ...extra }],
      }),
  ],
] as const;

describe('WRITE-6 a paragraph sent for a heading is refused', () => {
  for (const [way, send] of WAYS)
    it(`by ${way}: nothing applied, and the passage below the heading named`, async () => {
      const x = world();
      const before = x.stored();
      const applied = x.revisions();
      const md = swap(await x.read(), x.r.$h1!, 'Owns the whole ledger of the treasury.');
      const res = await send(x, md, x.r.$h1!, {});
      expect(res.isError, res.text).toBe(true);
      expect(res.text).toContain('TYPE_CHANGE');
      expect(res.text).toContain(
        `${x.r.$h1} is the heading “Purpose”, and this edit would replace it with a paragraph (“Owns the whole ledger of the…”).`,
      );
      expect(res.text).toContain(
        `Did you mean the passage below it, ${x.r.$p1} (“Owns the complete ledger of the…”)? Send it under that anchor.`,
      );
      expect(res.text).toContain('allowTypeChange: true');
      expect(x.stored()).toEqual(before);
      expect(x.revisions()).toBe(applied);
    });

  it('by an edit_block operation given directly, added to a draft', async () => {
    const x = world();
    const rev = await x.open();
    const res = await x.call('wiki_revision', {
      action: 'add',
      revision: rev,
      operations: [{ op: 'edit_block', block: x.r.$h1, content: para('Owns the whole ledger.') }],
    });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toContain(`${x.r.$h1} is the heading “Purpose”`);
    expect(res.text).toContain(`Did you mean the passage below it, ${x.r.$p1}`);
    expect(res.text).toContain('Nothing was added.');
    const show = await x.call('wiki_revision', { action: 'show', revision: rev });
    expect(JSON.stringify(show.body)).not.toContain('Owns the whole ledger.');
  });

  it('by an edit_block operation put in another’s place in a draft', async () => {
    const x = world();
    const rev = await x.open();
    const ok = await x.call('wiki_revision', {
      action: 'add',
      revision: rev,
      operations: [{ op: 'edit_block', block: x.r.$p2, content: para('Founded in 5A 801.') }],
    });
    expect(ok.isError, ok.text).toBe(false);
    const res = await x.call('wiki_revision', {
      action: 'replace',
      revision: rev,
      index: 1,
      operations: [{ op: 'edit_block', block: x.r.$h2, content: para('Founded in 5A 801.') }],
    });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toContain(`${x.r.$h2} is the heading “History”`);
    expect(res.text).toContain(`Did you mean the passage below it, ${x.r.$p2}`);
  });

  it('compared with the passage as the draft has it so far', async () => {
    const x = world();
    const rev = await x.open();
    // The draft already makes p2 a heading (on purpose); a paragraph sent for it now is a swap.
    const first = await x.call('wiki_revision', {
      action: 'add',
      revision: rev,
      operations: [{ op: 'edit_block', block: x.r.$p2, content: heading('Founding'), allowTypeChange: true }],
    });
    expect(first.isError, first.text).toBe(false);
    const res = await x.call('wiki_revision', {
      action: 'add',
      revision: rev,
      operations: [{ op: 'edit_block', block: x.r.$p2, content: para('Founded in 5A 802.') }],
    });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toContain(`${x.r.$p2} is the heading “Founding”`);
    expect(res.text).toContain(`Did you mean the passage below it, ${x.r.$h3}`);
  });
});

describe('WRITE-6 a heading sent for a paragraph is refused', () => {
  for (const [way, send] of WAYS)
    it(`by ${way}: nothing applied, and the heading above it named`, async () => {
      const x = world();
      const before = x.stored();
      const md = swap(await x.read(), x.r.$p1!, '## Purpose of the office');
      const res = await send(x, md, x.r.$p1!, {});
      expect(res.isError, res.text).toBe(true);
      expect(res.text).toContain(
        `${x.r.$p1} is a paragraph (“Owns the complete ledger of the…”), and this edit would replace it with the heading “Purpose of the office”.`,
      );
      expect(res.text).toContain(
        `Did you mean the heading above it, ${x.r.$h1} (“Purpose”)? Send it under that anchor.`,
      );
      expect(x.stored()).toEqual(before);
    });

  it('by an edit_block operation given directly', async () => {
    const x = world();
    const res = await x.call('wiki_revision', {
      action: 'add',
      revision: await x.open(),
      operations: [{ op: 'edit_block', block: x.r.$p2, content: heading('Its founding') }],
    });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toContain(`Did you mean the heading above it, ${x.r.$h2} (“History”)?`);
  });
});

describe('WRITE-6 the same words in a new style are accepted', () => {
  it('a bold line made a heading, and a heading made a paragraph, with bold and with a link', async () => {
    const x = world();
    let md = await x.read();
    md = swap(md, x.r.$p0!, '## An office of the *crown*');
    md = swap(md, x.r.$h1!, '**Purpose:**');
    md = swap(md, x.r.$p2!, '### Founded in [5A 800](https://example.org/years).');
    const res = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: md });
    expect(res.isError, res.text).toBe(false);
    expect(x.stored().map((s) => s[0])).toEqual([
      'heading',
      'paragraph',
      'paragraph',
      'heading',
      'heading',
      'heading',
    ]);
  });

  it('a change of level, or new words in a heading that stays a heading', async () => {
    const x = world();
    let md = await x.read();
    md = swap(md, x.r.$h1!, '### Its purpose');
    md = swap(md, x.r.$h2!, '# A history');
    const res = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: md });
    expect(res.isError, res.text).toBe(false);
  });
});

describe('WRITE-6 allowTypeChange lets it through', () => {
  for (const [way, send] of WAYS)
    it(`by ${way}`, async () => {
      const x = world();
      const md = swap(await x.read(), x.r.$h1!, 'Owns the whole ledger of the treasury.');
      const res = await send(x, md, x.r.$h1!, { allowTypeChange: true });
      expect(res.isError, res.text).toBe(false);
    });

  it('on an edit_block operation', async () => {
    const x = world();
    const res = await x.call('wiki_revision', {
      action: 'add',
      revision: await x.open(),
      operations: [
        { op: 'edit_block', block: x.r.$h1, content: para('Owns the whole ledger.'), allowTypeChange: true },
      ],
    });
    expect(res.isError, res.text).toBe(false);
  });

  it('applied, it makes the change', async () => {
    const x = world();
    const md = swap(await x.read(), x.r.$h1!, 'Owns the whole ledger of the treasury.');
    const res = await x.call('wiki_edit', {
      document: x.r.$d,
      markdown: passage(md, x.r.$h1!),
      allowTypeChange: true,
    });
    expect(res.isError, res.text).toBe(false);
    expect(x.stored()[1]).toEqual(['paragraph', 'Owns the whole ledger of the treasury.']);
  });
});

describe('WRITE-6 a heading at the end of a document', () => {
  it('a paragraph sent for it is refused, with no neighbour suggested', async () => {
    const x = world();
    const md = swap(await x.read(), x.r.$h3!, 'Nothing more is known.');
    const res = await x.call('wiki_edit', { document: x.r.$d, markdown: passage(md, x.r.$h3!) });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toContain(`${x.r.$h3} is the heading “Notes”`);
    expect(res.text).not.toContain('Did you mean');
  });

  it('a heading sent for a paragraph with no heading before it is refused, with no neighbour suggested', async () => {
    const x = world();
    const md = swap(await x.read(), x.r.$p0!, '## The crown’s office');
    const res = await x.call('wiki_edit', { document: x.r.$d, markdown: passage(md, x.r.$p0!) });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toContain(`${x.r.$p0} is a paragraph (“An office of the crown.”)`);
    expect(res.text).not.toContain('Did you mean');
  });
});

describe('WRITE-6 two mistakes in one edit', () => {
  it('are both named, at once', async () => {
    const x = world();
    let md = await x.read();
    md = swap(md, x.r.$h1!, 'Owns the whole ledger of the treasury.');
    md = swap(md, x.r.$p2!, '## Its founding');
    const before = x.stored();
    const res = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: md });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toContain(`${x.r.$h1} is the heading “Purpose”`);
    expect(res.text).toContain(`${x.r.$p2} is a paragraph (“Founded in 5A 800.”)`);
    expect(res.text).toContain('change them between heading and passage');
    expect(x.stored()).toEqual(before);
  });
});

describe('WRITE-6 the owner’s editor, a revert and a start-up pass still can', () => {
  it('the owner’s editor', () => {
    const x = world();
    const doc = editorDocument(x.w, WIKI, x.r.$d!);
    const r = saveDocument(x.w, WIKI, {
      document: x.r.$d!,
      order: doc.blocks.map((b) => b.uid),
      blocks: [{ uid: x.r.$h1!, content: para('Owns the whole ledger.') }],
      base: Object.fromEntries(doc.blocks.map((b) => [b.uid, b.version])),
    });
    expect(r.revision).not.toBeNull();
    expect(x.stored()[1]).toEqual(['paragraph', 'Owns the whole ledger.']);
  });

  it('a revert of an agent’s allowed change', async () => {
    const x = world();
    const md = swap(await x.read(), x.r.$h1!, 'Owns the whole ledger of the treasury.');
    const res = await x.call('wiki_edit', {
      document: x.r.$d,
      markdown: passage(md, x.r.$h1!),
      allowTypeChange: true,
    });
    expect(res.isError, res.text).toBe(false);
    x.w.revert(WIKI, res.body.revision as string, OWNER);
    expect(x.stored()[1]).toEqual(['heading', 'Purpose']);
  });

  it('a start-up pass (the service’s own edit)', () => {
    const x = world();
    x.w.edit(WIKI, { author: 'bridge' }, [
      { op: 'edit_block', block: x.r.$p1, content: heading('A heading by the bridge') },
    ]);
    expect(x.stored()[2]).toEqual(['heading', 'A heading by the bridge']);
  });
});
