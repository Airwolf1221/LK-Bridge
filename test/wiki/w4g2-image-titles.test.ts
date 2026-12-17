/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * W4g.2 (ADR 0137, FB-055): an image's name is a catalogue title. wiki_rename on an image needs no date and makes no
 * dated name history (the old title becomes an undated alias); the once-only pass takes the dates out of image name
 * facts already stored (revision r_s9kpzq1dr21bt7qa gave thirteen of Yue Bailu's images titles “from 5A 931”).
 */
import { describe, expect, it } from 'vitest';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import type { WikiService } from '../../src/wiki/service.js';
import { IMAGE_TITLES_UNDATED, runUpgrades } from '../../src/wiki/upgrades.js';
import { IMAGE } from '../../src/wiki/import/mapping.js';
import { freshWiki, importTypedWiki, WIKI } from './helpers.js';

const AGENT = { author: 'mcp:claude-desktop/writer' };
const OWNER = { author: 'owner' };
const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

const namesOf = (w: WikiService, uid: string, property = 'name') =>
  w.db
    .prepare<[string, string], { text: string; start: string | null; end: string | null }>(
      `SELECT f.value_text AS text, f.start_date AS start, f.end_date AS end FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(uid, property);

function image(w: WikiService, name: string): string {
  return w.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$i', type: 'image', name }]).refs.$i!;
}

describe('FB-055: an image’s title is undated', () => {
  it('wiki_rename retitles an image without a date; the old title is an alias; revert restores it', async () => {
    const w = importTypedWiki(1, { liveChecks: false });
    const img = image(w, 'Yue Bailu - Portrait');
    const t = new Map(wikiWriteTools(deps, () => w, { mode: 'primary' }).map((x) => [x.name, x])).get(
      'wiki_rename',
    )!;
    const r = await t.handler(t.inputSchema.parse({ entity: img, name: 'Yue Bailu - Court Portrait' }), CTX);
    expect(r.isError).not.toBe(true);
    const rev = JSON.parse((r.content[0] as { text: string }).text.split('\n')[0]!).revision as string;
    expect(namesOf(w, img)).toEqual([{ text: 'Yue Bailu - Court Portrait', start: null, end: null }]);
    expect(namesOf(w, img, 'alias').map((n) => n.text)).toEqual(['Yue Bailu - Portrait']);
    expect(w.store.entity(img).display_name).toBe('Yue Bailu - Court Portrait');
    expect(w.operationsInWords(rev).join(' ')).toMatch(
      /retitles .* “Yue Bailu - Court Portrait” \(an image’s title/,
    );

    w.revert(WIKI, rev, OWNER);
    expect(namesOf(w, img)).toEqual([{ text: 'Yue Bailu - Portrait', start: null, end: null }]);
    expect(namesOf(w, img, 'alias')).toEqual([]);
    expect(w.store.entity(img).display_name).toBe('Yue Bailu - Portrait');

    // Any other entity still needs its date.
    const place = w.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$p', type: 'place', name: 'Haiwan' }])
      .refs.$p!;
    const bad = await t.handler(t.inputSchema.parse({ entity: place, name: 'New Haiwan' }), CTX);
    expect((bad.content[0] as { text: string }).text).toMatch(/needs from/);
  });

  it('the pass undates image titles given dates, once; reverting it restores the dated titles', () => {
    const w = importTypedWiki(1, { liveChecks: false });
    const imgs = [image(w, 'Yue Bailu - Portrait'), image(w, 'Yue Bailu - Robes')];
    const other = image(w, 'Shenxia - Map');
    // As r_s9kpzq1dr21bt7qa left them: the old title ended, a new one “from 5A 931”.
    for (const [i, img] of imgs.entries()) {
      const old = w.db
        .prepare<[string], { uid: string }>(
          "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'name'",
        )
        .get(img)!.uid;
      w.edit(WIKI, AGENT, [
        { op: 'set_fact', fact: old, end: { kind: 'year', year: 931 } },
        {
          op: 'set_fact',
          subject: img,
          property: 'name',
          value: { text: `Yue Bailu, study ${i + 1}` },
          start: { kind: 'year', year: 931 },
        },
      ]);
    }
    const before = imgs.map((i) => namesOf(w, i));
    expect(before[0]!.map((n) => n.start !== null || n.end !== null)).toEqual([true, true]);

    w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(IMAGE_TITLES_UNDATED.name);
    expect(runUpgrades(w, [IMAGE_TITLES_UNDATED])[0]!.counts).toEqual({
      wikis: 1,
      aliasField: 0,
      images: 2,
      revisions: 1,
    });
    for (const [i, img] of imgs.entries()) {
      expect(namesOf(w, img)).toEqual([{ text: `Yue Bailu, study ${i + 1}`, start: null, end: null }]);
      expect(namesOf(w, img, 'alias').map((n) => n.text)).toEqual([
        i === 0 ? 'Yue Bailu - Portrait' : 'Yue Bailu - Robes',
      ]);
    }
    expect(namesOf(w, other)).toEqual([{ text: 'Shenxia - Map', start: null, end: null }]);
    // Twice: recorded once; run again it finds nothing.
    expect(runUpgrades(w, [IMAGE_TITLES_UNDATED])).toEqual([]);
    w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(IMAGE_TITLES_UNDATED.name);
    expect(runUpgrades(w, [IMAGE_TITLES_UNDATED])[0]!.counts).toEqual({
      wikis: 1,
      aliasField: 0,
      images: 0,
      revisions: 0,
    });

    const rev = w.db
      .prepare<[], { uid: string }>("SELECT uid FROM revisions WHERE summary LIKE 'Image titles undated%'")
      .get()!.uid;
    w.revert(WIKI, rev, OWNER);
    expect(imgs.map((i) => namesOf(w, i))).toEqual(before);
  });

  it('gives an image type made before aliases its alias field first', () => {
    const w = freshWiki();
    w.defineType(
      WIKI,
      'image',
      { ...IMAGE, fields: IMAGE.fields.filter((f) => f.key !== 'alias') },
      { approved: true },
    );
    image(w, 'Yue Bailu - Portrait');
    w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(IMAGE_TITLES_UNDATED.name);
    expect(runUpgrades(w, [IMAGE_TITLES_UNDATED])[0]!.counts).toEqual({
      wikis: 1,
      aliasField: 1,
      images: 0,
      revisions: 0,
    });
    expect(w.store.typeDef(w.wiki(WIKI).id, 'image')!.fields.some((f) => f.key === 'alias')).toBe(true);
  });
});
