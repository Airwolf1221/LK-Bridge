/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * E1 (ADR 0146): enrichment checklists in the bridge. Each type carries the owner's checklist (up to 1,200 characters),
 * changed by `wiki_type` `change_type` `checklist` only with the owner's words, or on the Types page, each change a
 * revision with Revert. `wiki_guide` topic `enrichment` with a type gives the checklist, then the type's definition in
 * lines (each field, its levels and its lifecycle stages), so the generated part never falls behind the schema; without
 * a type, the topic keeps the order of work and points to the type's page. A once-only pass seeds the checklists from
 * the owner's prompt, once. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { WIKI_GUIDE, wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { SEED_CHECKLISTS } from '../../src/wiki/checklists.js';
import { ENRICHMENT_PAGE_CHARS, enrichmentTopic } from '../../src/wiki/schema-guide.js';
import type { WikiService } from '../../src/wiki/service.js';
import { CHECKLIST_MAX } from '../../src/wiki/types.js';
import { CHECKLISTS_AUTHOR, CHECKLISTS_SEEDED, runUpgrades } from '../../src/wiki/upgrades.js';
import { importTypedWiki, WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
  toolsVersion: { version: { id: 'f00dcafe', tools: 40, build: '1.0.2+abc1234' }, listed: null },
} as never;
const OWNER = { author: 'owner' };
const WORDS = 'Give vessels a checklist: their class, crew and voyages.';
const VESSEL_LIST = '- Class and crew, dated.\n- Every voyage, as an event.';

async function call(svc: WikiService, name: string, args: Record<string, unknown>) {
  const tool = new Map<string, McpToolProvider>(
    wikiWriteTools(deps, () => svc, { mode: 'primary', sweepCap: () => 50 }).map((x) => [x.name, x]),
  ).get(name)!;
  const r = await tool.handler(tool.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}

const checklistOf = (w: WikiService, type: string) => w.store.typeDef(w.wiki(WIKI).id, type)?.checklist;
const revisions = (w: WikiService) =>
  w.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM revisions').get()!.n;

describe('a type’s checklist, changed only on the owner’s ask', () => {
  it('is refused without the owner’s words, and nothing changes', async () => {
    const w = importTypedWiki();
    const before = revisions(w);
    const r = await call(w, 'wiki_type', {
      change: { op: 'change_type', type: 'vessel', checklist: VESSEL_LIST },
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/OWNER_WORDS_REQUIRED/);
    expect(revisions(w)).toBe(before);
    expect(checklistOf(w, 'vessel')).toBeUndefined();
  });

  it('is set and changed with them, each a revision whose summary carries the words, and each reverts', async () => {
    const w = importTypedWiki();
    const set = await call(w, 'wiki_type', {
      change: { op: 'change_type', type: 'vessel', checklist: `  ${VESSEL_LIST}\r\n` },
      ownerWords: WORDS,
    });
    expect(set.isError).toBe(false);
    expect(checklistOf(w, 'vessel')).toBe(VESSEL_LIST);
    const rev = w.revisionOf(WIKI, set.body.revision);
    expect(rev.summary).toContain('changes the type vessel: its enrichment checklist');
    expect(rev.summary).toContain(`the owner asked: “${WORDS}”`);

    const changed = await call(w, 'wiki_type', {
      change: { op: 'change_type', type: 'vessel', checklist: `${VESSEL_LIST}\n- Its wrecks.` },
      ownerWords: 'Add its wrecks to the vessel checklist.',
    });
    expect(changed.isError).toBe(false);
    expect(checklistOf(w, 'vessel')).toBe(`${VESSEL_LIST}\n- Its wrecks.`);
    // The label and everything else stay as they were.
    expect(w.store.typeDef(w.wiki(WIKI).id, 'vessel')!.label).toBe('Vessel');

    w.revert(WIKI, changed.body.revision, OWNER);
    expect(checklistOf(w, 'vessel')).toBe(VESSEL_LIST);
    w.revert(WIKI, set.body.revision, OWNER);
    expect(checklistOf(w, 'vessel')).toBeUndefined();
  });

  it('takes no more than 1,200 characters, and empty takes it away', async () => {
    const w = importTypedWiki();
    const long = await call(w, 'wiki_type', {
      change: { op: 'change_type', type: 'vessel', checklist: 'x'.repeat(CHECKLIST_MAX + 1) },
      ownerWords: WORDS,
    }).catch((e: unknown) => ({ isError: true, text: String(e), body: null }));
    expect(long.isError).toBe(true);
    expect(long.text).toMatch(/at most 1,200 characters/);
    expect(checklistOf(w, 'vessel')).toBeUndefined();

    w.edit(WIKI, OWNER, [{ op: 'change_type', type: 'vessel', checklist: 'x'.repeat(CHECKLIST_MAX) }]);
    expect(checklistOf(w, 'vessel')).toHaveLength(CHECKLIST_MAX);
    w.edit(WIKI, OWNER, [{ op: 'change_type', type: 'vessel', checklist: '  ' }]);
    expect(checklistOf(w, 'vessel')).toBeUndefined();
  });
});

describe('wiki_guide topic enrichment', () => {
  it('without a type keeps the order of work, points to the type’s page, and stays under 1,600 characters', async () => {
    const t = WIKI_GUIDE.enrichment!;
    expect(t).toContain('For a subject’s own checklist, call this topic with its type.');
    expect(t).toMatch(/Mehrana and Yue Bailu.*stubs.*backlog/s);
    expect(t.length).toBeLessThan(1600);
    const w = importTypedWiki();
    const r = await call(w, 'wiki_guide', { topic: 'enrichment' });
    expect(r.body.guide).toBe(t);
  });

  it('with a type gives its checklist, then every field, its levels and its stages, from the definition', async () => {
    const w = importTypedWiki();
    w.edit(WIKI, OWNER, [{ op: 'change_type', type: 'character', checklist: SEED_CHECKLISTS.character! }]);
    const r = await call(w, 'wiki_guide', { topic: 'enrichment', type: 'character' });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ topic: 'enrichment', type: 'character', label: 'Character', page: 1 });
    const g = r.body.guide as string;
    // The checklist first, whole.
    expect(g.indexOf(SEED_CHECKLISTS.character!)).toBeGreaterThan(0);
    expect(g.indexOf(SEED_CHECKLISTS.character!)).toBeLessThan(g.indexOf('Fields ('));
    // Levels, for a type with lives.
    expect(g).toMatch(/Levels: a Character is a person with lives/);
    // Each field: its label, what it holds, one at a time or many, whose, lifelong, its line for agents.
    expect(g).toContain('- Race (species): text; one at a time; of one life; lifelong.');
    expect(g).toContain('- Soul (soul): text; one at a time; of the person; lifelong.');
    expect(g).toContain('- Name (name): text; one at a time; of the person or one life.');
    expect(g).toMatch(
      /- Pronouns \(pronouns\): one of a vocabulary: she\/her, he\/him, they\/them, it\/its; one at a time; of one life\. The pronouns of this life, dated\./,
    );
    expect(g).toContain('- Residence (residence): an entity; many; of one life.');
    // Every field of the type is listed (over the pages, if more than one).
    const all = [g];
    for (let p = 2; p <= (r.body.pages as number); p++)
      all.push((await call(w, 'wiki_guide', { topic: 'enrichment', type: 'character', page: p })).body.guide);
    const def = w.store.typeDef(w.wiki(WIKI).id, 'character')!;
    for (const f of def.fields) expect(all.join('\n')).toContain(`(${f.key}): `);
  });

  it('gives a type’s lifecycle stages, and a type without a checklist its generated part alone', async () => {
    const w = importTypedWiki();
    const r = await call(w, 'wiki_guide', { topic: 'enrichment', type: 'polity' });
    const g = r.body.guide as string;
    expect(g).toContain('The owner has given this type no checklist: the fields below are the list.');
    expect(g).toContain('Lifecycle stages: conceived, planned, founded, reformed, dissolved.');
    expect(g).not.toContain('Levels:');
    expect(g).toContain('- Capital (capital): an entity (place); one at a time.');
    const v = (await call(w, 'wiki_guide', { topic: 'enrichment', type: 'vessel' })).body.guide as string;
    expect(v).toContain('Lifecycle stages: none defined.');
    expect(v).toMatch(/- Service status \(service_status\): one of a vocabulary: building, in service/);
  });

  it('refuses a type the wiki does not have, naming its types', async () => {
    const w = importTypedWiki();
    const r = await call(w, 'wiki_guide', { topic: 'enrichment', type: 'starship' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/There is no type starship\. The types: .*character/);
  });

  it('shows a new field with no other change', async () => {
    const w = importTypedWiki();
    const before = (await call(w, 'wiki_guide', { topic: 'enrichment', type: 'vessel' })).body
      .guide as string;
    expect(before).not.toContain('figurehead');
    w.edit(WIKI, OWNER, [
      {
        op: 'add_field',
        type: 'vessel',
        field: {
          key: 'figurehead',
          label: 'Figurehead',
          value: 'text',
          single: true,
          about: 'What it bears.',
        },
      },
    ]);
    const after = (await call(w, 'wiki_guide', { topic: 'enrichment', type: 'vessel' })).body.guide as string;
    expect(after).toContain('- Figurehead (figurehead): text; one at a time. What it bears.');
    expect(after.replace(/\n- Figurehead \(figurehead\)[^\n]*/, '')).toBe(before);
  });

  it('keeps each page within its cap, going on to further pages for a type with many fields', async () => {
    const w = importTypedWiki();
    const wikiId = w.wiki(WIKI).id;
    // Every type of the world, with the seeded checklists, fits a page.
    runUpgrades(w, [CHECKLISTS_SEEDED]);
    for (const type of w.store.typeKeys(wikiId)) {
      const p = enrichmentTopic(w.store, wikiId, type);
      expect(p.guide.length, type).toBeLessThanOrEqual(ENRICHMENT_PAGE_CHARS);
      expect(p.pages, type).toBe(1);
    }
    // Forty fields with long lines for agents: more than a page holds.
    w.edit(
      WIKI,
      OWNER,
      Array.from({ length: 40 }, (_, i) => ({
        op: 'add_field' as const,
        type: 'vessel',
        field: { key: `part_${i}`, label: `Part ${i}`, value: 'text' as const, about: 'y'.repeat(290) },
      })),
    );
    const first = (await call(w, 'wiki_guide', { topic: 'enrichment', type: 'vessel' })).body;
    expect(first.pages).toBeGreaterThan(1);
    expect(first.next).toBe('More fields: wiki_guide topic enrichment, type vessel, page 2.');
    const seen: string[] = [first.guide];
    for (let p = 2; p <= first.pages; p++) {
      const page = (await call(w, 'wiki_guide', { topic: 'enrichment', type: 'vessel', page: p })).body;
      expect(page.guide.length).toBeLessThanOrEqual(ENRICHMENT_PAGE_CHARS);
      expect(page.guide).toMatch(/^Vessel \(vessel\), fields continued:/);
      seen.push(page.guide);
    }
    expect(first.guide.length).toBeLessThanOrEqual(ENRICHMENT_PAGE_CHARS);
    for (let i = 0; i < 40; i++) expect(seen.join('\n')).toContain(`(part_${i}): `);
    const past = await call(w, 'wiki_guide', { topic: 'enrichment', type: 'vessel', page: first.pages + 1 });
    expect(past.isError).toBe(true);
  });
});

describe('e1-checklists-seeded: the checklists seeded once from the owner’s prompt', () => {
  it('writes each checklist once, in one revision by the bridge that reverts, and a second run does nothing', () => {
    const w = importTypedWiki();
    const wikiId = w.wiki(WIKI).id;
    // The owner's own checklist for a type is kept.
    w.edit(WIKI, OWNER, [{ op: 'change_type', type: 'vessel', checklist: VESSEL_LIST }]);
    const before = revisions(w);
    const [run] = runUpgrades(w, [CHECKLISTS_SEEDED]);
    const seeded = Object.keys(SEED_CHECKLISTS).filter((t) => t !== 'vessel');
    expect(run?.counts).toMatchObject({ wikis: 1, seeded: seeded.length, kept: 1, absent: [] });
    expect(revisions(w)).toBe(before + 1);
    for (const t of seeded) expect(w.store.typeDef(wikiId, t)!.checklist, t).toBe(SEED_CHECKLISTS[t]);
    expect(checklistOf(w, 'vessel')).toBe(VESSEL_LIST);
    // Every seed fits the limit.
    for (const [t, text] of Object.entries(SEED_CHECKLISTS))
      expect(text.length, t).toBeLessThanOrEqual(CHECKLIST_MAX);

    const revision = (run!.counts.revisions as string[])[0]!;
    const rev = w.revisionOf(WIKI, revision);
    expect(rev.author).toBe(CHECKLISTS_AUTHOR);
    expect(rev.summary).toMatch(
      /^Enrichment checklists seeded from the owner’s enrichment prompt \(E1, ADR 0146\): character, polity/,
    );

    // Run twice: recorded, so nothing more; and the pass itself would seed nothing now.
    expect(runUpgrades(w, [CHECKLISTS_SEEDED])).toEqual([]);
    expect(revisions(w)).toBe(before + 1);
    expect(CHECKLISTS_SEEDED.run(w, {})).toMatchObject({ seeded: 0, revisions: [] });
    expect(revisions(w)).toBe(before + 1);

    // Revertible: the seeded checklists go, the owner's stays.
    w.revert(WIKI, revision, OWNER);
    for (const t of seeded) expect(w.store.typeDef(wikiId, t)!.checklist, t).toBeUndefined();
    expect(checklistOf(w, 'vessel')).toBe(VESSEL_LIST);
  });

  it('lists a type the wiki does not have, and seeds the rest', () => {
    const w = importTypedWiki();
    w.db.prepare("DELETE FROM types WHERE key = 'magic'").run();
    const [run] = runUpgrades(w, [CHECKLISTS_SEEDED]);
    expect(run?.counts).toMatchObject({ absent: ['magic'], seeded: Object.keys(SEED_CHECKLISTS).length - 1 });
  });
});
