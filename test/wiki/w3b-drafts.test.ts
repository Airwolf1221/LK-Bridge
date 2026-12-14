/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * W3b amendment (ADR 0114; the owner's trial of W3a, 14 December): drafts that work for agents, through the tools.
 *
 * - An operation is checked when it is added (a field the type lacks is refused then, not first at preview), and can
 *   be removed or replaced.
 * - The high-level tools in a draft return the $ref of what they create; later calls name it by that ref or its name
 *   (wiki_rehome finds the "Salahad Desert" wiki_create added); a name created twice is refused.
 * - show lists a draft's operations in words; a preview's uids are the ones apply makes; a preview says what depends
 *   on the change; housekeeping is in every result; a conflict reads the same in preview and apply.
 * - A fold's preview says it folds; a revert says what it restored; a revert with a later revision in the way names it,
 *   and together reverts both.
 * - wiki_merge as documents, wiki_delete with a redirect, wiki_rename of a document.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import type { WikiService } from '../../src/wiki/service.js';
import { PROJECT } from './import/fixture.js';
import { freshWiki, WIKI as LIVE } from './helpers.js';

/** The trial's slug (the tools write the trial while the live wiki is a shadow). */
const WIKI = `${LIVE}-trial`;

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: LIVE, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: LIVE }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });

let w: WikiService;
let r: Record<string, string>;
let tools: Map<string, McpToolProvider>;

beforeEach(() => {
  w = freshWiki();
  w.db.prepare('UPDATE wikis SET slug = ? WHERE slug = ?').run(WIKI, LIVE);
  r = w.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', ref: '$s', type: 'polity', name: 'Salahad' },
    { op: 'create_document', ref: '$ov', entity: '$s', name: 'Overview' },
    { op: 'insert_block', ref: '$b', document: '$ov', content: p(t('A land of salt.')) },
    { op: 'create_document', ref: '$de', entity: '$s', name: 'The Desert' },
    { op: 'insert_block', ref: '$db', document: '$de', content: p(t('Sand and salt flats.')) },
    { op: 'create_entity', ref: '$e', type: 'polity', name: 'Devlet-i Aliyye-i Mehraniye' },
    { op: 'create_document', ref: '$main', entity: '$e', name: 'Polity' },
    {
      op: 'create_entity',
      ref: '$g',
      type: 'polity',
      name: 'Devlet-i Aliyye-i Mehraniye Census and Territorial Records',
    },
    { op: 'create_document', ref: '$gd', entity: '$g', name: 'Polity' },
    { op: 'insert_block', ref: '$m', document: '$ov', content: p(t('See '), m('$g', 'the census'), t('.')) },
    { op: 'open_question', ref: '$q', text: 'Who keeps the census?', items: ['$g'] },
  ]).refs;
  tools = new Map(
    [
      ...wikiTools(
        deps,
        () => null,
        () => w,
      ),
      ...wikiWriteTools(
        deps,
        () => null,
        () => w,
      ),
    ].map((x) => [x.name, x]),
  );
});

async function call(
  name: string,
  args: Record<string, unknown>,
): Promise<{ body: any; isError: boolean; text: string }> {
  const tool = tools.get(name)!;
  const res = await tool.handler(tool.inputSchema.parse(args), CTX);
  const text = (res.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: res.isError === true, text };
}
const open = async () =>
  (await call('wiki_revision', { action: 'open', summary: 'test' })).body.revision as string;

describe('a draft, checked as it is built', () => {
  it('refuses a field the type lacks when it is added, and the draft keeps nothing of it', async () => {
    const rev = await open();
    const bad = await call('wiki_revision', {
      action: 'add',
      revision: rev,
      operations: [{ op: 'set_fact', subject: r.$s, property: 'contained in', value: { entity: r.$e } }],
    });
    expect(bad.isError).toBe(true);
    expect(bad.body.error.message).toMatch(
      /^Operation 1 \(set_fact\) would fail: .*“contained in” is not a field.*Nothing was added\./,
    );
    expect((await call('wiki_revision', { action: 'show', revision: rev })).body.operations).toEqual([]);
  });

  it('removes and replaces an operation; show lists them in words, numbered', async () => {
    const rev = await open();
    await call('wiki_rename', { document: r.$de, name: 'Desert Notes', revision: rev });
    // A capital must be a place: refused as it is added.
    const refused = await call('wiki_set_facts', {
      entity: 'Salahad',
      facts: [{ property: 'capital', value: { entity: 'Salahad' } }],
      revision: rev,
    });
    expect(refused.body.error.message).toMatch(/^Operation 2 \(set_fact\) would fail: “capital”/);
    await call('wiki_set_facts', {
      entity: 'Salahad',
      facts: [{ property: 'controlled_by', value: { entity: 'Devlet-i Aliyye-i Mehraniye' } }],
      revision: rev,
    });
    let show = (await call('wiki_revision', { action: 'show', revision: rev })).body;
    expect(show.operations).toEqual([
      '1. renames document “The Desert” of Salahad “Desert Notes”',
      '2. sets “Salahad”’s controlled_by: “Devlet-i Aliyye-i Mehraniye”',
    ]);
    const removed = await call('wiki_revision', { action: 'remove', revision: rev, index: 2 });
    expect(removed.body.now).toEqual(['1. renames document “The Desert” of Salahad “Desert Notes”']);
    await call('wiki_revision', {
      action: 'replace',
      revision: rev,
      index: 1,
      operations: [{ op: 'update_document', document: r.$de, name: 'Salt Flats' }],
    });
    show = (await call('wiki_revision', { action: 'show', revision: rev })).body;
    expect(show.operations).toEqual(['1. renames document “The Desert” of Salahad “Salt Flats”']);
    const out = await call('wiki_revision', { action: 'remove', revision: rev, index: 3 });
    expect(out.body.error.message).toMatch(/has 1 operation: give an index from 1 to 1/);
  });

  it('lets later calls name what an earlier call created, by ref or by name; a name created twice is refused', async () => {
    const rev = await open();
    const made = await call('wiki_create', { type: 'place', name: 'Salahad Desert', revision: rev });
    expect(made.body.refs).toEqual({ '$salahad-desert': 'place “Salahad Desert”' });
    const moved = await call('wiki_rehome', { document: r.$de, to: 'Salahad Desert', revision: rev });
    expect(moved.isError, moved.text).toBe(false);
    // wiki_rehome's {type, name} for a name the draft already creates is that entity, not a second one.
    const again = await call('wiki_rehome', {
      document: r.$ov,
      to: { type: 'place', name: 'Salahad Desert' },
      revision: rev,
    });
    expect(again.body.refs).toBeUndefined();
    const twice = await call('wiki_create', { type: 'place', name: 'Salahad desert', revision: rev });
    expect(twice.body.error.code).toBe('NEAR_DUPLICATE');
    expect(twice.body.error.message).toMatch(
      /already created earlier in this draft \(\$salahad-desert\): name it by that ref/,
    );
    await call('wiki_set_facts', {
      entity: '$salahad-desert',
      facts: [{ property: 'contained_in', value: { entity: 'Salahad Desert' } }],
      revision: rev,
    });
    await call('wiki_revision', { action: 'remove', revision: rev, index: 4 });

    const preview = (await call('wiki_revision', { action: 'preview', revision: rev })).body;
    expect(preview.housekeeping).toBe(false);
    expect(preview.operations[0]).toMatch(/^1\. creates place “Salahad Desert” as \$salahad-desert \(e_/);
    const shownUid = preview.created['$salahad-desert'];
    const applied = (await call('wiki_revision', { action: 'apply', revision: rev })).body;
    expect(applied.created['$salahad-desert']).toBe(shownUid);
    expect(applied.housekeeping).toBe(false);
    expect(w.document(r.$de!).entity).toBe(shownUid);
  });

  it('a local ref outside a draft is refused plainly', async () => {
    const out = await call('wiki_rehome', { document: r.$de, to: '$salahad-desert' });
    expect(out.body.error.message).toMatch(/local ref: it means something only inside the draft/);
  });
});

describe('previews, conflicts and reverts in words', () => {
  it('a fold’s preview says it folds and what depends on it; apply folds it in with its distinguishing title', async () => {
    const rev = await open();
    await call('wiki_merge', {
      from: r.$g,
      into: 'Devlet-i Aliyye-i Mehraniye',
      as: 'documents',
      revision: rev,
    });
    const preview = (await call('wiki_revision', { action: 'preview', revision: rev })).body;
    expect(preview.operations).toEqual([
      '1. folds “Devlet-i Aliyye-i Mehraniye Census and Territorial Records” into “Devlet-i Aliyye-i Mehraniye” as documents (its names are not added); “Devlet-i Aliyye-i Mehraniye Census and Territorial Records”’s uid will redirect to “Devlet-i Aliyye-i Mehraniye”',
    ]);
    expect(preview.wouldChange.join('\n')).toMatch(
      /goes into Devlet-i Aliyye-i Mehraniye: its uid and addresses will redirect/,
    );
    expect(preview.wouldChange.join('\n')).not.toMatch(/deletes polity/);
    expect(preview.dependsOnIt.length).toBeGreaterThan(0);
    expect(preview.dependsOnIt[0].item).toMatch(
      /^Devlet-i Aliyye-i Mehraniye Census and Territorial Records \(e_/,
    );
    const applied = (await call('wiki_revision', { action: 'apply', revision: rev })).body;
    expect(
      w
        .entity(WIKI, r.$e!)
        .documents.map((d) => d.name)
        .sort(),
    ).toEqual(['Census and Territorial Records', 'Polity']);

    const back = (await call('wiki_revert', { revision: applied.revision })).body;
    expect(back.restored).toBe(
      `Reverting ${applied.revision}: restored the entity “Devlet-i Aliyye-i Mehraniye Census and Territorial Records” with its 1 document and 1 open question; removed its redirect to Devlet-i Aliyye-i Mehraniye; put back 1 block, 1 document as they were.`,
    );
    expect(back.housekeeping).toBe(false);
  });

  it('a conflict reads the same in preview and apply, with the block as it stands now', async () => {
    const rev = await open();
    const md = (await call('wiki_read', { document: r.$ov, wiki: 'trial' })).body.markdown as string;
    const anchor = md.split('\n').find((l: string) => l.includes(r.$b!))!;
    await call('wiki_edit', {
      document: r.$ov,
      markdown: `${anchor}\nA land of salt and wind.`,
      revision: rev,
    });
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'edit_block', block: r.$b, content: p(t('A land of salt and sun.')) },
    ]);
    const preview = await call('wiki_revision', { action: 'preview', revision: rev });
    const apply = await call('wiki_revision', { action: 'apply', revision: rev });
    expect(preview.body.error.code).toBe('CONFLICT');
    expect(preview.body.error.message).toBe(apply.body.error.message);
    expect(apply.body.error.message).toMatch(
      /nothing was applied\. block b_\w+ now reads:\n<!-- b_\w+ -->\nA land of salt and sun\./,
    );
  });

  it('names the later revision in a revert’s way, and together reverts both', async () => {
    const made = (await call('wiki_create', { type: 'place', name: 'Salahad Desert' })).body;
    const later = (
      await call('wiki_set_facts', {
        entity: 'Salahad',
        facts: [{ property: 'contained_in', value: { entity: 'Salahad Desert' } }],
      })
    ).body;
    const blocked = (await call('wiki_revert', { revision: made.revision })).body;
    expect(blocked.questions[0].later).toEqual([later.revision]);
    expect(blocked.restored).toMatch(new RegExp(`left 1 question .*\\(in the way: ${later.revision}\\)`));
    const q = w.db
      .prepare("SELECT text FROM questions WHERE kind = 'revert_overlap' ORDER BY id DESC LIMIT 1")
      .get() as { text: string };
    expect(q.text).toMatch(
      new RegExp(
        `${later.revision} is in the way: revert it first, or revert it together with ${made.revision}`,
      ),
    );

    const both = (await call('wiki_revert', { revision: made.revision, together: [later.revision] })).body;
    // W4a (ADR 0119, L3): one revision for both.
    expect(both.revertedTogether).toEqual([later.revision, made.revision]);
    expect(both.revision).toMatch(/^r_/);
    expect(w.store.entity(made.created['$salahad-desert']).deleted).toBe(1);
  });
});

describe('the new tools', () => {
  it('wiki_delete refuses a shell still referred to, deletes it with a redirect; wiki_rename retitles a document', async () => {
    await call('wiki_rehome', { document: r.$gd, to: 'Devlet-i Aliyye-i Mehraniye' });
    const refused = await call('wiki_delete', { entity: r.$g });
    expect(refused.body.error.code).toBe('IN_USE');
    expect(refused.body.error.message).toMatch(
      /still referred to \(1 mentions and facts, 1 questions\): give a redirect/,
    );
    const del = await call('wiki_delete', { entity: r.$g, redirect: 'Devlet-i Aliyye-i Mehraniye' });
    expect(del.isError, del.text).toBe(false);
    expect(w.entity(WIKI, r.$g!).uid).toBe(r.$e);
    const renamed = await call('wiki_rename', { document: r.$gd, name: 'Census and Territorial Records' });
    expect(renamed.body.changes.join('\n')).toMatch(
      /renames document “Polity \(from .*\)” of Devlet-i Aliyye-i Mehraniye to “Census and Territorial Records”/,
    );
    const bad = await call('wiki_rename', { entity: 'Salahad', name: 'X' });
    expect(bad.body.error.message).toMatch(/needs from/);
  });
});
