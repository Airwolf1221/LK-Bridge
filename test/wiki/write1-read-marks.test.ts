/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- tool JSON */
/**
 * WRITE-1 (ADR 0164): an agent's edit never puts older words back over newer ones. What `wiki_read` prints carries the
 * moment of the read (`<!-- b_… @48213 -->`, `f_…@48213`); an edit is compared with what its author read, so a passage
 * sent as read is left as it is now, one changed is applied only if nobody has changed it since, and both changed
 * refuses the whole edit, showing the passage as it stands with its new mark. All through the real MCP tools.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { BlockContent } from '../../src/wiki/content.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { blocksToMarkdown } from '../../src/wiki/markdown.js';
import { readAnchor } from '../../src/wiki/mdparse.js';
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

/** Two connections, as the server binds them: a writer (two chats share it) and another agent. */
const CHAT = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;
const OTHER = { principal: { principalId: 'grant_2', profile: 'writer', label: 'Claude Code' } } as never;

function world() {
  let t = Date.UTC(2026, 11, 12);
  const clock = { advance: (ms: number) => (t += ms) };
  const w = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(7),
    liveChecks: false,
  });
  w.createWiki(WIKI, 'Arkona', ARKONA_CALENDAR);
  w.setPresent(WIKI, day(5931, 'jan', 1));
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
    { op: 'create_document', ref: '$d', entity: '$m', name: 'Biography' },
    { op: 'insert_block', ref: '$h', document: '$d', content: heading('Early life') },
    { op: 'insert_block', ref: '$p1', document: '$d', content: para('She was born in Al-Qudah.') },
    { op: 'insert_block', ref: '$p2', document: '$d', content: para('She rode norht to the sea.') },
    { op: 'set_fact', ref: '$title', subject: '$m1', property: 'title', value: { text: 'Sultana' } },
  ]).refs as Record<string, string>;
  const tools = toolsOf(w);
  const as = async (ctx: never, name: string, args: Record<string, unknown>): Promise<Called> => {
    const tool: McpToolProvider = tools.get(name)!;
    const res = await tool.handler(tool.inputSchema.parse(args), ctx);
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
  const call = (name: string, args: Record<string, unknown>) => as(CHAT, name, args);
  const read = async (args: Record<string, unknown> = { document: r.$d }) => {
    const x = await call('wiki_read', args);
    expect(x.isError, x.text).toBe(false);
    return x.body.markdown as string;
  };
  const texts = () => w.document(r.$d!).blocks.map((b) => b.text);
  /** The owner changes the first passage and adds a third (the owner's editor writes revisions with its own bases). */
  const ownerEdits = () =>
    w.edit(WIKI, OWNER, [
      { op: 'edit_block', block: r.$p1, content: para('She was born in Al-Qudah, by the river.') },
      { op: 'insert_block', document: r.$d, after: r.$p2, content: para('She came home in 5A 912.') },
    ]);
  return { w, r, call, as, read, texts, ownerEdits, clock };
}

/** The Markdown with one passage's word corrected. */
const fixTypo = (md: string) => md.replace('norht', 'north');

describe('WRITE-1 what an agent reads carries a mark of when', () => {
  it('every anchor wiki_read prints carries the moment of the read; facts and points carry it too', async () => {
    const x = world();
    const md = await x.read();
    const anchors = md
      .split('\n')
      .map(readAnchor)
      .filter((a) => a !== null);
    const mark = x.w.readMark();
    expect(anchors).toHaveLength(3);
    for (const a of anchors) expect(a?.mark).toBe(mark);
    expect(md).toContain(`<!-- ${x.r.$p1} @${mark} -->`);
    const e = await x.call('wiki_entity', { entity: x.r.$m });
    expect(e.body.lives[0].facts.find((f: { property: string }) => f.property === 'title').fact).toBe(
      `${x.r.$title}@${mark}`,
    );
    // The write tools and the read tools take a uid with or without its mark.
    const why = await x.call('wiki_why', { fact: `${x.r.$title}@${mark}` });
    expect(why.isError, why.text).toBe(false);
  });

  it('the marks never reach stored text, exports, search or the reader’s Markdown', async () => {
    const x = world();
    await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: fixTypo(await x.read()) });
    const stored = x.w.db
      .prepare<[], { content: string; text: string }>('SELECT content, text FROM blocks')
      .all();
    for (const b of stored) expect(`${b.content} ${b.text}`).not.toMatch(/@\d/);
    const fts = x.w.db.prepare<[], { text: string }>('SELECT text FROM blocks_fts').all();
    for (const b of fts) expect(b.text).not.toMatch(/@\d/);
    // The service's Markdown (the reader's copy, exports) carries none.
    const plain = blocksToMarkdown(x.w.document(x.r.$d!).blocks, x.w.markdownContext());
    expect(plain).toContain(`<!-- ${x.r.$p1} -->`);
    expect(plain).not.toMatch(/ @\d+ -->/);
  });
});

describe('WRITE-1 an agent’s write-back never overwrites a newer edit', () => {
  const shapes = [
    ['the whole document', (x: ReturnType<typeof world>, md: string) => ({ section: x.r.$d, markdown: md })],
    ['a section', (x: ReturnType<typeof world>, md: string) => ({ section: x.r.$h, markdown: md })],
    [
      'a run of passages',
      (x: ReturnType<typeof world>, md: string) => ({
        markdown: md.slice(md.indexOf(`<!-- ${x.r.$p1}`)),
      }),
    ],
    [
      'one passage',
      (x: ReturnType<typeof world>, md: string) => ({ markdown: md.slice(md.indexOf(`<!-- ${x.r.$p2}`)) }),
    ],
  ] as const;
  const newer = [
    ['the owner', (x: ReturnType<typeof world>) => x.ownerEdits()],
    [
      'another agent',
      async (x: ReturnType<typeof world>) => {
        const md = await x.read();
        const r = await x.as(OTHER, 'wiki_edit', {
          document: x.r.$d,
          markdown: md
            .slice(md.indexOf(`<!-- ${x.r.$p1}`), md.indexOf(`<!-- ${x.r.$p2}`))
            .replace('Al-Qudah.', 'Al-Qudah, by the river.'),
        });
        expect(r.isError, r.text).toBe(false);
        const add = await x.as(OTHER, 'wiki_edit', {
          document: x.r.$d,
          after: x.r.$p2,
          markdown: 'She came home in 5A 912.',
        });
        expect(add.isError, add.text).toBe(false);
      },
    ],
    [
      'another chat of the same connection',
      async (x: ReturnType<typeof world>) => {
        const md = await x.read();
        const r = await x.call('wiki_edit', {
          document: x.r.$d,
          markdown: md
            .slice(md.indexOf(`<!-- ${x.r.$p1}`), md.indexOf(`<!-- ${x.r.$p2}`))
            .replace('Al-Qudah.', 'Al-Qudah, by the river.'),
        });
        expect(r.isError, r.text).toBe(false);
        const add = await x.call('wiki_edit', {
          document: x.r.$d,
          after: x.r.$p2,
          markdown: 'She came home in 5A 912.',
        });
        expect(add.isError, add.text).toBe(false);
      },
    ],
  ] as const;

  for (const [shape, args] of shapes)
    for (const [who, edits] of newer)
      it(`${shape}, the newer edit by ${who}`, async () => {
        const x = world();
        const md = await x.read();
        await edits(x);
        const r = await x.call('wiki_edit', { document: x.r.$d, ...args(x, fixTypo(md)) });
        expect(r.isError, r.text).toBe(false);
        // The passage the agent corrected is corrected; the newer words stand; the passage added since is kept.
        expect(x.texts()).toEqual([
          'Early life',
          'She was born in Al-Qudah, by the river.',
          'She rode north to the sea.',
          'She came home in 5A 912.',
        ]);
        expect(r.body.planned).toMatchObject({ edited: 1, deleted: 0, inserted: 0, moved: 0 });
      });
});

describe('WRITE-1 a passage added since the read is kept, and one changed since the read is never deleted', () => {
  it('a section edit leaving out a passage added since keeps it', async () => {
    const x = world();
    const md = await x.read();
    x.ownerEdits();
    // The agent drops its own second passage on purpose: that one it read, so it goes; the third was never read.
    const without = md.slice(0, md.indexOf(`<!-- ${x.r.$p2}`)).trimEnd();
    const r = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: without });
    expect(r.isError, r.text).toBe(false);
    expect(x.texts()).toEqual([
      'Early life',
      'She was born in Al-Qudah, by the river.',
      'She came home in 5A 912.',
    ]);
  });

  it('a section edit leaving out a passage changed since refuses the edit, nothing applied', async () => {
    const x = world();
    const md = await x.read();
    x.w.edit(WIKI, OWNER, [
      { op: 'edit_block', block: x.r.$p2, content: para('She rode north to the sea.') },
    ]);
    const without = md.slice(0, md.indexOf(`<!-- ${x.r.$p2}`)).trimEnd();
    const before = x.texts();
    const r = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: without });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('CONFLICT');
    expect(r.text).toContain(x.r.$p2);
    expect(r.text).toMatch(/leaves it out/);
    expect(x.texts()).toEqual(before);
  });
});

describe('WRITE-1 both changed the same passage', () => {
  it('is refused, nothing applied, the present text and its mark shown; sending the edit again with them works', async () => {
    const x = world();
    const md = await x.read();
    x.ownerEdits();
    x.w.edit(WIKI, OWNER, [
      { op: 'edit_block', block: x.r.$p2, content: para('She rode norht to the shore.') },
    ]);
    const before = x.texts();
    // The agent corrects the typo in passage 2 and adds a word to passage 1: both changed passage 2 (and passage 1).
    const sent = fixTypo(md).replace('Al-Qudah.', 'Al-Qudah, in the Sultanate.');
    const r = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: sent });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('CONFLICT');
    expect(x.texts()).toEqual(before);
    const mark = x.w.readMark();
    expect(r.text).toContain(x.r.$p1);
    expect(r.text).toContain(x.r.$p2);
    expect(r.text).toContain(`<!-- ${x.r.$p2} @${mark} -->`);
    expect(r.text).toContain('She rode norht to the shore.');
    // Redone on what it says now, with the marks shown: applied.
    const again = (await x.read({ block: x.r.$p2 })).replace('norht', 'north');
    expect(again).toContain(`@${mark}`);
    const ok = await x.call('wiki_edit', { document: x.r.$d, markdown: again });
    expect(ok.isError, ok.text).toBe(false);
    expect(x.texts()[2]).toBe('She rode north to the shore.');
  });

  it('a passage deleted since and sent changed is refused; sent as read it stays deleted', async () => {
    const x = world();
    const md = await x.read();
    x.w.edit(WIKI, OWNER, [{ op: 'delete_block', block: x.r.$p2 }]);
    const refused = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: fixTypo(md) });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/was deleted by another edit/);
    const same = await x.call('wiki_edit', {
      document: x.r.$d,
      section: x.r.$d,
      markdown: md.replace('Al-Qudah.', 'Al-Qudah, by the river.'),
    });
    expect(same.isError, same.text).toBe(false);
    expect(x.texts()).toEqual(['Early life', 'She was born in Al-Qudah, by the river.']);
  });

  it('the order read is the one compared: another edit’s move is kept, the author’s own is made', async () => {
    const x = world();
    const md = await x.read();
    // The owner moves passage 2 before passage 1.
    x.w.edit(WIKI, OWNER, [{ op: 'move_block', block: x.r.$p2, after: x.r.$h }]);
    const r = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: fixTypo(md) });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.planned).toMatchObject({ edited: 1, moved: 0 });
    expect(x.texts()).toEqual(['Early life', 'She rode north to the sea.', 'She was born in Al-Qudah.']);
  });
});

describe('WRITE-1 facts and points', () => {
  it('changing or retracting a fact changed since the mark is refused; with the new mark it works', async () => {
    const x = world();
    const e = await x.call('wiki_entity', { entity: x.r.$m });
    const fact = e.body.lives[0].facts.find((f: { property: string }) => f.property === 'title')
      .fact as string;
    expect(fact).toMatch(/@\d+$/);
    x.w.edit(WIKI, OWNER, [{ op: 'set_fact', fact: x.r.$title, value: { text: 'Sultana of the West' } }]);
    for (const change of [
      { fact, value: 'Queen' },
      { fact, retract: true },
    ]) {
      const r = await x.call('wiki_set_facts', { entity: x.r.$m1, facts: [change] });
      expect(r.isError).toBe(true);
      expect(r.body.error.code).toBe('CONFLICT');
      expect(r.text).toContain('Sultana of the West');
      expect(r.text).toContain(`${x.r.$title}@${x.w.readMark()}`);
    }
    expect(x.w.store.factState(x.w.store.fact(x.r.$title!)).value).toEqual({
      kind: 'text',
      text: 'Sultana of the West',
    });
    // Unchanged since its mark (a fresh read), or without a mark: applied.
    const ok = await x.call('wiki_set_facts', {
      entity: x.r.$m1,
      facts: [{ fact: `${x.r.$title}@${x.w.readMark()}`, value: 'Queen' }],
    });
    expect(ok.isError, ok.text).toBe(false);
  });

  it('editing or settling a point changed since the mark is refused', async () => {
    const x = world();
    const made = x.w.edit(WIKI, OWNER, [
      { op: 'record_point', ref: '$u', entity: x.r.$m, text: 'Where she was born is not established.' },
    ]);
    const e = await x.call('wiki_entity', { entity: x.r.$m });
    const point = e.body.unresolvedPoints[0].point as string;
    expect(point).toBe(`${made.refs.$u}@${x.w.readMark()}`);
    x.w.edit(WIKI, OWNER, [
      { op: 'edit_point', point: made.refs.$u, text: 'Whether she was born in Al-Qudah is not established.' },
    ]);
    const r = await x.call('wiki_revision', { action: 'open' });
    const rev = r.body.revision as string;
    const add = await x.call('wiki_revision', {
      action: 'add',
      revision: rev,
      operations: [{ op: 'edit_point', point, text: 'Her birthplace is not established.' }],
    });
    expect(add.isError, add.text).toBe(false);
    const applied = await x.call('wiki_revision', { action: 'apply', revision: rev });
    expect(applied.isError).toBe(true);
    expect(applied.body.error.code).toBe('CONFLICT');
    expect(applied.text).toContain('Whether she was born in Al-Qudah is not established.');
    expect(x.w.store.point(made.refs.$u!).text).toBe('Whether she was born in Al-Qudah is not established.');
  });

  it('two open drafts: the second to apply, of a fact or a point both change, is refused (the first no longer wins untold)', async () => {
    const x = world();
    const made = x.w.edit(WIKI, OWNER, [
      { op: 'record_point', ref: '$u', entity: x.r.$m, text: 'Where she was born is not established.' },
    ]);
    const u = made.refs.$u!;
    const draft = async (title: string, text: string) => {
      const r = (await x.call('wiki_revision', { action: 'open' })).body.revision as string;
      const add = await x.call('wiki_revision', {
        action: 'add',
        revision: r,
        operations: [
          { op: 'set_fact', fact: x.r.$title, value: title },
          { op: 'edit_point', point: u, text },
        ],
      });
      expect(add.isError, add.text).toBe(false);
      return r;
    };
    const a = await draft('Queen', 'Her birthplace is not established.');
    const b = await draft('Empress', 'Her birth is not established.');
    expect((await x.call('wiki_revision', { action: 'apply', revision: a })).isError).toBe(false);
    const second = await x.call('wiki_revision', { action: 'apply', revision: b });
    expect(second.isError).toBe(true);
    expect(second.body.error.code).toBe('CONFLICT');
    expect(second.text).toContain(`fact ${x.r.$title}`);
    expect(second.text).toContain(`point ${u}`);
    expect(x.w.store.point(u).text).toBe('Her birthplace is not established.');
  });

  it('a draft retiring a document, or deleting an entity, conflicts if either gained passages or facts since', async () => {
    const x = world();
    const made = x.w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'polity', name: 'Ayullid Sultanate' },
      { op: 'create_entity', ref: '$q', type: 'place', name: 'Al-Qudah' },
    ]).refs;
    const polity = made.$p!;
    const open = async (op: Record<string, unknown>) => {
      const r = (await x.call('wiki_revision', { action: 'open' })).body.revision as string;
      const add = await x.call('wiki_revision', { action: 'add', revision: r, operations: [op] });
      expect(add.isError, add.text).toBe(false);
      return r;
    };
    const retire = await open({ op: 'retire_document', document: x.r.$d });
    const remove = await open({ op: 'delete_entity', entity: polity });
    x.w.edit(WIKI, OWNER, [
      { op: 'insert_block', document: x.r.$d, after: x.r.$p2, content: para('She came home in 5A 912.') },
      { op: 'set_fact', subject: polity, property: 'capital', value: { entity: made.$q } },
    ]);
    for (const [r, gained] of [
      [retire, 'passages'],
      [remove, 'facts'],
    ] as const) {
      const applied = await x.call('wiki_revision', { action: 'apply', revision: r });
      expect(applied.isError).toBe(true);
      expect(applied.body.error.code).toBe('CONFLICT');
      expect(applied.text).toContain(`has gained ${gained}`);
    }
    expect(x.w.store.document(x.r.$d!).deleted).toBe(0);
    expect(x.w.store.entity(polity).deleted).toBe(0);
  });
});

describe('WRITE-1 two edits running from one read', () => {
  it('the same agent edits a passage twice from one read, using the first answer’s marks', async () => {
    const x = world();
    const md = await x.read();
    const p2 = md.slice(md.indexOf(`<!-- ${x.r.$p2}`));
    const first = await x.call('wiki_edit', { document: x.r.$d, markdown: fixTypo(p2) });
    expect(first.isError, first.text).toBe(false);
    const marks = first.body.marks as string[];
    const mine = marks.find((m) => m.startsWith(x.r.$p2!))!;
    expect(mine).toMatch(/@\d+$/);
    // From the same read, with the old mark, a further change to the same passage would be refused …
    const old = await x.call('wiki_edit', {
      document: x.r.$d,
      markdown: fixTypo(p2).replace('the sea', 'the open sea'),
    });
    expect(old.isError).toBe(true);
    // … with the answer's mark it is compared with what it says now, and applied.
    const at = mine.split('@')[1];
    const second = await x.call('wiki_edit', {
      document: x.r.$d,
      markdown: fixTypo(p2)
        .replace(/^<!-- (b_\w+) @\d+ -->/, `<!-- $1 @${at} -->`)
        .replace('the sea', 'the open sea'),
    });
    expect(second.isError, second.text).toBe(false);
    expect(x.texts()[2]).toBe('She rode north to the open sea.');
    // Another passage of the same read, unchanged since, is still edited with its old mark.
    const p1 = md.slice(md.indexOf(`<!-- ${x.r.$p1}`), md.indexOf(`<!-- ${x.r.$p2}`));
    const third = await x.call('wiki_edit', {
      document: x.r.$d,
      markdown: p1.replace('Al-Qudah', 'Al-Qudah town'),
    });
    expect(third.isError, third.text).toBe(false);
    expect(x.texts()[1]).toBe('She was born in Al-Qudah town.');
  });

  it('sending again what the first edit already wrote changes nothing and is not refused', async () => {
    const x = world();
    const md = fixTypo(await x.read());
    expect((await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: md })).isError).toBe(
      false,
    );
    const again = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: md });
    expect(again.isError, again.text).toBe(false);
    expect(again.body.applied).toBe(false);
  });
});

describe('WRITE-1 text without a mark', () => {
  const unmarked = (md: string) => md.replace(/ @\d+ -->/g, ' -->');

  it('older than a day: accepted, as before', async () => {
    const x = world();
    const md = unmarked(await x.read());
    x.clock.advance(25 * 60 * 60 * 1000);
    const r = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: fixTypo(md) });
    expect(r.isError, r.text).toBe(false);
    expect(x.texts()[2]).toBe('She rode north to the sea.');
  });

  it('within a day: refused with “read it again”, showing the passage; a section edit never deletes a passage added in it', async () => {
    const x = world();
    const md = unmarked(await x.read());
    const r = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: fixTypo(md) });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('CONFLICT');
    expect(r.text).toMatch(/Read it again/);
    expect(r.text).toMatch(/carries no mark/);
    expect(r.text).toContain(`<!-- ${x.r.$p2} @${x.w.readMark()} -->`);
    expect(x.texts()[2]).toBe('She rode norht to the sea.');
    // A day later the passages are old enough; one added since is not deleted by a section edit without a mark.
    x.clock.advance(25 * 60 * 60 * 1000);
    x.w.edit(WIKI, OWNER, [
      { op: 'insert_block', document: x.r.$d, after: x.r.$p2, content: para('She came home in 5A 912.') },
    ]);
    const ok = await x.call('wiki_edit', { document: x.r.$d, section: x.r.$d, markdown: fixTypo(md) });
    expect(ok.isError, ok.text).toBe(false);
    expect(x.texts()).toEqual([
      'Early life',
      'She was born in Al-Qudah.',
      'She rode north to the sea.',
      'She came home in 5A 912.',
    ]);
  });

  it('a one-block edit by block uid takes the mark given with it', async () => {
    const x = world();
    const mark = x.w.readMark();
    x.ownerEdits();
    const r = await x.call('wiki_edit', {
      document: x.r.$d,
      block: `${x.r.$p2}@${mark}`,
      markdown: 'She rode north to the sea.',
    });
    expect(r.isError, r.text).toBe(false);
    const refused = await x.call('wiki_edit', {
      document: x.r.$d,
      block: `${x.r.$p1}@${mark}`,
      markdown: 'She was born in Al-Qudah, they say.',
    });
    expect(refused.isError).toBe(true);
    expect(refused.body.error.code).toBe('CONFLICT');
  });
});
