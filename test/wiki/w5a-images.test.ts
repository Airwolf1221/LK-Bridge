/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- tool JSON */
/**
 * W5a.1 parts 2 and 3 (ADR 0133): images in the model, and agents identifying art. On the imported fixture world:
 *
 * - Notes pinned to a region (a rectangle or a polygon) and links between images (variant, same outfit, an ordered
 *   sequence) are revision operations: recorded, reverted exactly, and a later edit of the same note or link makes the
 *   revert ask rather than overwrite.
 * - An agent needs the owner's cited ruling to set an image's authority to anything but unreviewed, or to mark a note
 *   canon or not canon; refused in words without one. Plain notes and the owner's own edits need none.
 * - The main portrait: the owner's dated choice of an approved reference, on the depicted entity; as of a date the
 *   header shows the choice holding then, else the first approved reference applying then. A dated period makes an
 *   image apply only within it, in the header, the gallery's data and wiki_image.
 * - wiki_image's queues (unidentified, unreviewed), by batch, paged, oldest first; the sweep hands out no images.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { imagesDepicting, selfAndLives } from '../../src/wiki/gallery.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { Sweeps } from '../../src/wiki/sweep.js';
import { OUTFITS, runUpgrades } from '../../src/wiki/upgrades.js';
import { AGENT, call, OWNER, toolsOf } from './w5a-tools.js';
import { imageWorld, WIKI, type ImageWorld } from './w5a-world.js';

let x: ImageWorld;
let art1: string;
let art2: string;
let couple: string;
let mehrana: string;
beforeEach(async () => {
  x = await imageWorld();
  runUpgrades(x.svc, [OUTFITS]);
  art1 = x.imageOf('as_art1');
  art2 = x.imageOf('as_art2');
  couple = x.imageOf('as_couple');
  mehrana = x.uidOf('Mehrana al-Khalid');
});
afterEach(() => x.close());

const RECT = { kind: 'rect', x: 0.1, y: 0.2, w: 0.3, h: 0.3 } as const;
const d = (text: string) => cleanTextDate(x.svc.calendar(WIKI), text)!;
const notes = (image: string) =>
  x.svc.db
    .prepare<[string], { uid: string; text: string; canon: number | null; deleted: number; region: string }>(
      `SELECT n.uid, n.text, n.canon, n.deleted, n.region FROM image_notes n JOIN entities e ON e.id = n.image_id
        WHERE e.uid = ? ORDER BY n.id`,
    )
    .all(image);
const links = () =>
  x.svc.db
    .prepare<[], { from: string; rel: string; to: string; position: number | null }>(
      `SELECT a.uid AS "from", l.rel, b.uid AS "to", l.position FROM image_links l
         JOIN entities a ON a.id = l.from_image JOIN entities b ON b.id = l.to_image ORDER BY l.rel, l.position, a.id`,
    )
    .all();
/** A ruling of the owner's; W5a.2 (ADR 0134): about the image it is cited for (its scope), by default art1. */
const ruling = (scope: string[] = [art1], summary = 'Art ruling') =>
  x.svc.edit(WIKI, AGENT, [
    {
      op: 'create_ruling',
      ref: '$r',
      summary,
      words: 'The owner: “that court dress is canon, approve it.”',
      decidedOn: '2026-12-15',
      scope,
    },
  ]).refs.$r!;
const authority = (value: string, by = AGENT, rulings?: string[]) =>
  x.svc.edit(WIKI, by, [
    {
      op: 'set_fact',
      subject: art1,
      property: 'authority',
      value: { enum: value },
      ...(rulings ? { rulings } : {}),
    },
  ]);
const approve = (image: string) =>
  x.svc.edit(WIKI, OWNER, [
    { op: 'set_fact', subject: image, property: 'authority', value: { enum: 'approved_reference' } },
  ]);

describe('notes pinned to a region', () => {
  it('are added, edited and deleted as revisions, rectangles and polygons, and reverted exactly', () => {
    const add = x.svc.edit(WIKI, AGENT, [
      { op: 'add_image_note', ref: '$n', image: art1, region: RECT, text: 'A jade clasp.' },
      {
        op: 'add_image_note',
        image: art1,
        region: {
          kind: 'polygon',
          points: [
            [0.5, 0.5],
            [0.7, 0.5],
            [0.6, 0.8],
          ],
        },
        text: 'The hem.',
      },
    ]);
    const note = add.refs.$n!;
    expect(note).toMatch(/^in_/);
    expect(notes(art1).map((n) => n.text)).toEqual(['A jade clasp.', 'The hem.']);
    const edit = x.svc.edit(WIKI, AGENT, [{ op: 'edit_image_note', note, text: 'A jade clasp, carved.' }]);
    x.svc.edit(WIKI, AGENT, [{ op: 'delete_image_note', note }]);
    expect(notes(art1).find((n) => n.uid === note)!.deleted).toBe(1);
    // The delete reverted: the note is back as the edit left it.
    const del = x.svc.db
      .prepare<[], { uid: string }>('SELECT uid FROM revisions ORDER BY id DESC LIMIT 1')
      .get()!.uid;
    x.svc.revert(WIKI, del, OWNER);
    expect(notes(art1).find((n) => n.uid === note)).toMatchObject({
      deleted: 0,
      text: 'A jade clasp, carved.',
    });
    // The edit reverted: its words as before.
    x.svc.revert(WIKI, edit.revision, OWNER);
    expect(notes(art1).find((n) => n.uid === note)!.text).toBe('A jade clasp.');
  });

  it('a revert after a later edit of the same note asks rather than overwrites', () => {
    const add = x.svc.edit(WIKI, AGENT, [
      { op: 'add_image_note', ref: '$n', image: art1, region: RECT, text: 'A jade clasp.' },
    ]);
    x.svc.edit(WIKI, OWNER, [
      { op: 'edit_image_note', note: add.refs.$n!, text: 'A jade clasp, the owner says.' },
    ]);
    const r = x.svc.revert(WIKI, add.revision, OWNER);
    expect(notes(art1)[0]).toMatchObject({ deleted: 0, text: 'A jade clasp, the owner says.' });
    expect(r.revert?.questions?.length ?? 0).toBeGreaterThan(0);
    expect(x.svc.openQuestions(WIKI).some((q) => q.kind === 'revert_overlap')).toBe(true);
  });

  it('a region outside the image is refused', () => {
    expect(() =>
      x.svc.edit(WIKI, AGENT, [
        {
          op: 'add_image_note',
          image: art1,
          region: { kind: 'rect', x: 0.9, y: 0, w: 0.5, h: 0.1 },
          text: 'Off.',
        },
      ]),
    ).toThrow();
  });
});

describe('links between images', () => {
  it('variants go both ways; a sequence is ordered; unlinking and reverting are exact', () => {
    x.svc.edit(WIKI, AGENT, [{ op: 'link_images', from: art1, rel: 'variant', to: art2 }]);
    // The same link named the other way round is the same link.
    x.svc.edit(WIKI, AGENT, [{ op: 'link_images', from: art2, rel: 'variant', to: art1 }]);
    expect(links().filter((l) => l.rel === 'variant')).toHaveLength(1);
    const seq = x.svc.edit(WIKI, AGENT, [
      { op: 'link_images', from: art1, rel: 'sequence', to: art2 },
      { op: 'link_images', from: art1, rel: 'sequence', to: couple },
    ]);
    expect(
      links()
        .filter((l) => l.rel === 'sequence')
        .map((l) => [l.to, l.position]),
    ).toEqual([
      [art2, 0],
      [couple, 1],
    ]);
    const un = x.svc.edit(WIKI, AGENT, [{ op: 'unlink_images', from: art2, rel: 'variant', to: art1 }]);
    expect(links().filter((l) => l.rel === 'variant')).toEqual([]);
    x.svc.revert(WIKI, un.revision, OWNER);
    expect(links().filter((l) => l.rel === 'variant')).toHaveLength(1);
    x.svc.revert(WIKI, seq.revision, OWNER);
    expect(links().filter((l) => l.rel === 'sequence')).toEqual([]);
  });

  it('an image is not linked to itself, and only images are linked', () => {
    expect(() =>
      x.svc.edit(WIKI, AGENT, [{ op: 'link_images', from: art1, rel: 'variant', to: art1 }]),
    ).toThrow(/not linked to itself/);
    expect(() =>
      x.svc.edit(WIKI, AGENT, [{ op: 'link_images', from: art1, rel: 'variant', to: mehrana }]),
    ).toThrow(/not an image/);
  });
});

describe('authority and canon need the owner’s ruling from an agent', () => {
  it('an agent’s authority other than unreviewed is refused without a ruling, applied with one', () => {
    expect(() => authority('approved_reference')).toThrow(/is the owner’s to rule on.*wiki_ruling/);
    authority('unreviewed');
    authority('approved_reference', AGENT, [ruling()]);
    expect(
      x.svc.db
        .prepare<[string], { v: string }>(
          "SELECT f.value_text AS v FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'authority' AND f.deleted = 0 ORDER BY f.id DESC",
        )
        .get(art1)!.v,
    ).toBe('approved_reference');
  });

  it('W5a.2: a cited ruling is about the image or what it depicts; an unrelated one is refused, named', () => {
    const qadir = x.svc.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$q', type: 'place', name: 'Qadir' }])
      .refs.$q!;
    const unrelated = ruling([qadir], 'Qadir’s harbour is walled');
    expect(() => authority('approved_reference', AGENT, [unrelated])).toThrow(
      new RegExp(`RULING_REQUIRED|the ruling ${unrelated} \\(“Qadir’s harbour is walled”\\) is not about`),
    );
    try {
      authority('approved_reference', AGENT, [unrelated]);
    } catch (e) {
      expect((e as { code?: string }).code).toBe('RULING_REQUIRED');
      expect((e as Error).message).toMatch(
        new RegExp(
          `the ruling ${unrelated} \\(“Qadir’s harbour is walled”\\) is not about .*its scope names Qadir`,
        ),
      );
    }
    const scopeless = ruling([], 'Approve the art');
    expect(() => authority('alternative', AGENT, [scopeless])).toThrow(/its scope names nothing/);
    expect(() =>
      x.svc.edit(WIKI, AGENT, [
        {
          op: 'add_image_note',
          image: art1,
          region: RECT,
          text: 'Canon.',
          canon: true,
          rulings: [unrelated],
        },
      ]),
    ).toThrow(/is not about/);
    // One about an entity it depicts serves; so does one about the image itself.
    authority('alternative', AGENT, [ruling([mehrana])]);
    authority('approved_reference', AGENT, [ruling([art1])]);
    // The owner's own edit cites none and is not checked.
    expect(() => authority('mood', OWNER, [unrelated])).not.toThrow();
  });

  it('the owner’s own edit needs none', () => {
    expect(() => authority('mood', OWNER)).not.toThrow();
  });

  it('a canon note is refused without a ruling; a plain note needs none', () => {
    expect(() =>
      x.svc.edit(WIKI, AGENT, [
        { op: 'add_image_note', image: art1, region: RECT, text: 'Canon.', canon: true },
      ]),
    ).toThrow(/rulings/);
    const n = x.svc.edit(WIKI, AGENT, [
      { op: 'add_image_note', ref: '$n', image: art1, region: RECT, text: 'Plain.' },
    ]).refs.$n!;
    expect(() => x.svc.edit(WIKI, AGENT, [{ op: 'edit_image_note', note: n, canon: false }])).toThrow(
      /rulings/,
    );
    x.svc.edit(WIKI, AGENT, [{ op: 'edit_image_note', note: n, canon: false, rulings: [ruling()] }]);
    expect(notes(art1)[0]!.canon).toBe(0);
    x.svc.edit(WIKI, OWNER, [
      { op: 'add_image_note', image: art1, region: RECT, text: 'Owner canon.', canon: true },
    ]);
    expect(notes(art1)[1]!.canon).toBe(1);
  });
});

describe('as of a date: periods and the main portrait', () => {
  const portrait = (date: string) => entityPage(x.svc, WIKI, mehrana, readDate(x.svc, WIKI, date)).portrait;

  it('a dated period applies only within it, in the header and the gallery’s data', () => {
    approve(art1);
    // Art1's period is 4A 300 (the Character Art page's Visual State / Period).
    expect(portrait('4A 300')?.uid).toBe(art1);
    expect(portrait('5A 931')).toBeNull();
    const m = x.svc.store.entity(mehrana);
    const at = (date: string) =>
      imagesDepicting(x.svc, m.wiki_id, selfAndLives(x.svc.db, m.id), x.svc.asOfRange(WIKI, d(date)))
        .filter((i) => i.applies)
        .map((i) => i.uid);
    expect(at('4A 300')).toContain(art1);
    expect(at('5A 931')).not.toContain(art1);
    // The couple art has no period: it applies always.
    expect(at('5A 931')).toContain(couple);
  });

  it('the owner’s main portrait, dated, follows the date; without it the first approved reference', () => {
    approve(art1);
    approve(art2);
    expect(portrait('4A 300')).toMatchObject({ uid: art1 });
    expect(portrait('4A 300')?.chosen).toBeUndefined();
    x.svc.edit(WIKI, OWNER, [
      {
        op: 'set_fact',
        subject: mehrana,
        property: 'main_portrait',
        value: { entity: art2 },
        start: d('4A 300'),
        end: d('4A 300'),
      },
    ]);
    expect(portrait('4A 300')).toMatchObject({ uid: art2, chosen: true });
    approve(couple);
    // Outside its dates: the first approved reference applying then (art is 4A 300's; the couple art is undated).
    expect(portrait('5A 931')).toMatchObject({ uid: couple });
    expect(portrait('5A 931')?.chosen).toBeUndefined();
  });

  it('a main portrait must be an approved reference depicting the entity', () => {
    const set = (image: string) =>
      x.svc.edit(WIKI, OWNER, [
        { op: 'set_fact', subject: mehrana, property: 'main_portrait', value: { entity: image } },
      ]);
    expect(() => set(art1)).toThrow(/not an approved reference/);
    approve(art1);
    expect(() => set(art1)).not.toThrow();
    const lib = x.imageOf('as_lib1');
    approve(lib);
    expect(() => set(lib)).toThrow(/does not depict them/);
  });

  it('wiki_image follows asOf: art of another period is left out, and counted', async () => {
    approve(art1);
    approve(couple);
    const tools = toolsOf(x.svc);
    const then = await call(tools, 'wiki_image', { entity: mehrana, asOf: '4A 300', limit: 6 });
    expect(then.isError, then.text).toBe(false);
    expect(then.body.images.map((i: { image: string }) => i.image)).toContain(art1);
    const now = await call(tools, 'wiki_image', { entity: mehrana, asOf: '5A 931', limit: 6 });
    expect(now.body.images.map((i: { image: string }) => i.image)).not.toContain(art1);
    expect(now.body.notShown.otherPeriods).toBeGreaterThan(0);
    const one = await call(tools, 'wiki_image', { entity: art1, asOf: '5A 931' });
    expect(one.body.images[0]).toMatchObject({ image: art1, appliesThen: false });
  });
});

describe('the queues agents work through', () => {
  it('unidentified and unreviewed, oldest first, paged, narrowed to a batch, with batch and file', async () => {
    const tools = toolsOf(x.svc);
    const un = await call(tools, 'wiki_image', { queue: 'unidentified', limit: 6 });
    expect(un.isError, un.text).toBe(false);
    const unidentified = un.body.images.map((i: { image: string }) => i.image);
    expect(unidentified).toContain(x.imageOf('as_lib1'));
    expect(unidentified).not.toContain(art1);
    expect(
      un.content.filter((c) => c.type === 'image').length +
        un.content.filter((c) => /cannot be shown/.test(c.text ?? '')).length,
    ).toBe(unidentified.length);
    const all = await call(tools, 'wiki_image', { queue: 'unreviewed', limit: 6 });
    const total = all.body.total as number;
    expect(total).toBeGreaterThan(3);
    // Paged, oldest first.
    const first = await call(tools, 'wiki_image', { queue: 'unreviewed', limit: 2 });
    const second = await call(tools, 'wiki_image', {
      queue: 'unreviewed',
      limit: 2,
      cursor: first.body.nextCursor,
    });
    const order = [...first.body.images, ...second.body.images].map((i: { image: string }) => i.image);
    expect(order).toEqual(all.body.images.slice(0, 4).map((i: { image: string }) => i.image));
    // A batch: the LegendKeeper import holds them all.
    const batch = all.body.images[0].batches[0].batch as string;
    expect(all.body.images[0].batches[0].name).toBe('LegendKeeper import');
    const inBatch = await call(tools, 'wiki_image', { queue: 'unreviewed', batch, limit: 1 });
    expect(inBatch.body).toMatchObject({ total, batch: { uid: batch, name: 'LegendKeeper import' } });
    // An image ruled on leaves the unreviewed queue.
    approve(art1);
    expect((await call(tools, 'wiki_image', { queue: 'unreviewed' })).body.total).toBe(total - 1);
    // Entity and queue together are refused.
    expect((await call(tools, 'wiki_image', { queue: 'unreviewed', entity: mehrana })).isError).toBe(true);
  });

  it('the sweep hands out no images', () => {
    const s = new Sweeps(x.svc, WIKI);
    const handed = s.next({ limit: 20, cap: 500 }).entities.map((e) => e.type);
    expect(handed.length).toBeGreaterThan(0);
    expect(handed).not.toContain('image');
  });

  it('wiki_guide has the gallery topic, and the types topic lists outfit', async () => {
    const tools = toolsOf(x.svc);
    const g = await call(tools, 'wiki_guide', { topic: 'gallery' });
    expect(g.body.guide).toMatch(/approved_reference/);
    expect(g.body.guide.length).toBeLessThan(1600);
    const types = await call(tools, 'wiki_guide', { topic: 'types' });
    const outfit = (types.body.types as { type: string; fields: { field: string }[] }[]).find(
      (t) => t.type === 'outfit',
    );
    expect(outfit?.fields.map((f) => f.field)).toEqual(expect.arrayContaining(['worn_by', 'alias']));
  });
});
