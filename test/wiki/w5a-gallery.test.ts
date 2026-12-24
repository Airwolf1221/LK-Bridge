/* eslint-disable @typescript-eslint/no-unsafe-assignment -- expect.objectContaining and friends */
/**
 * W5a.2 parts 4 to 6 (ADR 0134): the gallery's data, the owner's edits from it, thumbnails and the art import, on the
 * imported fixture world (test/wiki/w5a-world.ts). Fixtures only: nothing live is touched.
 *
 * - An entity's gallery: approved references, then alternatives, then mood, grouped by outfit and period; a person's
 *   includes its lives' images, labelled by life; couple art in each depicted entity's gallery (one image, not copied);
 *   unreviewed collapsed with a count; retired only when asked; as of a date.
 * - An image's page: what it depicts, its notes, links and sequences in order, the documents embedding it, its batches.
 * - The Gallery page's list: the Unreviewed queue by default, its filters.
 * - Each owner edit is one revision, revertible; a bulk change to many images is one; nothing to change makes none.
 * - Thumbnails: WebP at 320 and 1,280 px, made once; the stored file is never altered.
 * - The art import: files and a ZIP, converted and fingerprinted; a file held already makes no image (listed with the
 *   image it is); the choices apply to held images only when asked; non-images skipped and listed; one owner revision
 *   per batch; the same batch again creates nothing; the ZIP's limits; a batch a stopped bridge left is settled.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import sharp from 'sharp';
import yauzl from 'yauzl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bulkChange,
  changeImageLink,
  entityGallery,
  galleryList,
  imagePage,
  makeMainPortrait,
  periodFact,
  saveImageNote,
} from '../../src/wiki/gallery-page.js';
import {
  ArtImports,
  DEFAULT_ART_LIMITS,
  tidyName,
  type ArtImportLimits,
} from '../../src/wiki/images/art-import.js';
import { relativePathOf } from '../../src/wiki/images/store.js';
import { thumbPathOf, Thumbnails } from '../../src/wiki/images/thumbs.js';
import { readDate } from '../../src/wiki/reader.js';
import { OUTFITS, runUpgrades } from '../../src/wiki/upgrades.js';
import { zip } from '../f7c/zip.js';
import { call, OWNER, toolsOf } from './w5a-tools.js';
import { imageWorld, png, WIKI, type ImageWorld } from './w5a-world.js';

let x: ImageWorld;
let art1: string;
let art2: string;
let couple: string;
let core: string;
let mehrana: string;
let tarek: string;
beforeEach(async () => {
  x = await imageWorld();
  runUpgrades(x.svc, [OUTFITS]);
  art1 = x.imageOf('as_art1');
  art2 = x.imageOf('as_art2');
  couple = x.imageOf('as_couple');
  core = x.imageOf('as_mehrana');
  mehrana = x.uidOf('Mehrana al-Khalid');
  tarek = x.uidOf('Tarek Voss');
});
afterEach(() => x.close());

const revisions = () => x.svc.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM revisions').get()!.n;
const lastRevision = () =>
  x.svc.db
    .prepare<[], { uid: string; author: string; summary: string }>(
      'SELECT uid, author, summary FROM revisions ORDER BY id DESC LIMIT 1',
    )
    .get()!;
const at = (text: string) => x.svc.asOfRange(WIKI, readDate(x.svc, WIKI, text).spec);
const set = (image: string, property: string, value: unknown) =>
  x.svc.edit(WIKI, OWNER, [{ op: 'set_fact', subject: image, property, value }]);
const outfit = (name: string) =>
  x.svc.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$o', type: 'outfit', name }]).refs.$o!;

describe('an entity’s gallery', () => {
  // UI-4 (the owner's decision of 24 December 2026): grouped by outfit first, its heading the outfit's name.
  it('orders approved, alternative and mood, groups by outfit, and keeps unreviewed and retired apart', () => {
    const dress = outfit('The jade court dress');
    set(art1, 'authority', { enum: 'approved_reference' });
    set(art1, 'outfit', { entity: dress });
    set(art2, 'authority', { enum: 'mood' });
    set(couple, 'authority', { enum: 'alternative' });
    let g = entityGallery(x.svc, WIKI, mehrana, null);
    expect(g.sections.map((s) => [s.authority, s.count])).toEqual([
      ['approved_reference', 1],
      ['alternative', 1],
      ['mood', 1],
    ]);
    expect(g.sections[0]!.groups[0]).toMatchObject({ label: 'The jade court dress' });
    expect(g.sections[0]!.groups[0]!.images[0]).toMatchObject({
      uid: art1,
      outfits: [{ uid: dress, name: 'The jade court dress' }],
      thumb: expect.stringMatching(/^\/wiki-images\/thumbs\/320\//),
      large: expect.stringMatching(/^\/wiki-images\/thumbs\/1280\//),
    });
    expect(g.unreviewed.count).toBe(0);

    set(art2, 'authority', { enum: 'retired' });
    g = entityGallery(x.svc, WIKI, mehrana, null);
    expect(g.sections.map((s) => s.authority)).not.toContain('mood');
    expect(g.retired).toEqual({ count: 1, images: null });
    g = entityGallery(x.svc, WIKI, mehrana, null, { retired: true });
    expect(g.retired.images?.map((i) => i.uid)).toEqual([art2]);
  });

  it('shows couple art in each depicted entity’s gallery, the one image, not a copy', () => {
    const mine = entityGallery(x.svc, WIKI, mehrana, null).unreviewed.images.map((i) => i.uid);
    const his = entityGallery(x.svc, WIKI, tarek, null).unreviewed.images.map((i) => i.uid);
    expect(mine).toContain(couple);
    expect(his).toEqual([couple]);
    expect(
      x.svc.db
        .prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM entities WHERE type_key = 'image'")
        .get()!.n,
    ).toBe(5);
  });

  it('includes a person’s lives’ images, labelled by life', () => {
    const life = x.svc.edit(WIKI, OWNER, [
      {
        op: 'create_entity',
        ref: '$l',
        type: 'character',
        name: 'Mehrana of the second life',
        person: mehrana,
      },
    ]).refs.$l!;
    x.svc.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: core, property: 'depicts', value: { entity: life } },
      { op: 'set_fact', subject: core, property: 'authority', value: { enum: 'approved_reference' } },
    ]);
    const g = entityGallery(x.svc, WIKI, mehrana, null);
    const tile = g.sections.flatMap((s) => s.groups.flatMap((gr) => gr.images)).find((i) => i.uid === core);
    expect(tile?.life).toEqual({ uid: life, name: 'Mehrana of the second life' });
  });

  it('follows the as-of date: an image dated to a period is shown only within it', () => {
    set(art1, 'authority', { enum: 'approved_reference' });
    expect(entityGallery(x.svc, WIKI, mehrana, at('4A 300')).sections[0]?.count).toBe(1);
    const later = entityGallery(x.svc, WIKI, mehrana, at('4A 900'));
    expect(later.sections.length).toBe(0);
    expect(later.otherPeriods).toBeGreaterThan(0);
  });
});

// UI-4 (ADR 0134 amendment): one heading per outfit; a period splits it only when it is dated or a short form.
describe('UI-4 the Gallery tab groups by outfit first', () => {
  const wikiId = () => x.svc.wiki(WIKI).id;
  const clearPeriods = (image: string) => {
    const facts = x.svc.db
      .prepare<[string], { uid: string }>(
        "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'period' AND f.deleted = 0",
      )
      .all(image);
    if (facts.length)
      x.svc.edit(
        WIKI,
        OWNER,
        facts.map((f) => ({ op: 'retract_fact', fact: f.uid })),
      );
  };
  const period = (image: string, text: string, dates: { start?: string; end?: string } = {}) =>
    x.svc.edit(WIKI, OWNER, [
      {
        op: 'set_fact',
        subject: image,
        property: 'period',
        value: { text },
        ...(dates.start ? { start: periodFact(x.svc, wikiId(), dates.start).start } : {}),
        ...(dates.end ? { end: periodFact(x.svc, wikiId(), dates.end).end } : {}),
      },
    ]);
  const approve = (...images: string[]) => {
    for (const i of images) {
      clearPeriods(i);
      set(i, 'authority', { enum: 'approved_reference' });
    }
  };
  const approved = () => entityGallery(x.svc, WIKI, mehrana, null).sections[0]!;
  const shape = () =>
    approved().groups.map((g) => [g.label, g.parts.map((p) => [p.label, p.images.map((i) => i.uid)])]);

  it('UI-4 one outfit has one heading, whatever its pictures’ undated sentences say', () => {
    const dress = outfit('The jade court dress');
    approve(art1, art2, couple);
    for (const i of [art1, art2, couple]) set(i, 'outfit', { entity: dress });
    period(art1, 'Undated wardrobe illustration; no particular occasion follows from the artwork');
    period(art2, 'An undated study of the dress, showing no particular event');
    const s = approved();
    expect(s.groups).toHaveLength(1);
    expect(s.groups[0]!.label).toBe('The jade court dress');
    expect(s.groups[0]!.parts).toHaveLength(1);
    expect(s.groups[0]!.parts[0]!.label).toBeNull();
    expect(s.groups[0]!.images.map((i) => i.uid).sort()).toEqual([art1, art2, couple].sort());
  });

  it('UI-4 a dated period splits its outfit by dates, not by words', () => {
    const dress = outfit('The jade court dress');
    approve(art1, art2, couple);
    for (const i of [art1, art2, couple]) set(i, 'outfit', { entity: dress });
    period(art1, 'Her coronation, in the great hall', { start: '4A 524' });
    period(art2, 'The coronation feast', { start: '4A 524' });
    period(couple, 'Her youth', { start: '4A 300', end: '4A 310' });
    const groups = approved().groups;
    expect(groups.map((g) => g.label)).toEqual(['The jade court dress']);
    const parts = groups[0]!.parts;
    // Earliest first; the same dates together, whatever their words; the heading is the dates, never the text.
    expect(parts.map((p) => p.label)).toEqual(['4A 300 to 4A 310', 'From 4A 524']);
    expect(parts[1]!.images.map((i) => i.uid).sort()).toEqual([art1, art2].sort());
    expect(parts.map((p) => p.label).join(' ')).not.toMatch(/coronation|youth/i);
  });

  it('UI-4 a short form splits its outfit', () => {
    const dress = outfit('The jade court dress');
    approve(art1, art2, couple);
    for (const i of [art1, art2, couple]) set(i, 'outfit', { entity: dress });
    period(art1, 'Vampiric');
    period(art2, '  vampiric ');
    const parts = approved().groups[0]!.parts;
    // The pictures with neither a date nor a form come first, with no smaller heading.
    expect(parts.map((p) => [p.label, p.images.map((i) => i.uid).sort()])).toEqual([
      [null, [couple]],
      ['Vampiric', [art1, art2].sort()],
    ]);
  });

  it('UI-4 two outfits with the same name stay apart', () => {
    const one = outfit('Riding habit');
    const other = x.svc.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$o', type: 'outfit', name: 'Riding habit', distinct: true },
    ]).refs.$o!;
    approve(art1, art2, couple);
    set(art1, 'outfit', { entity: one });
    set(art2, 'outfit', { entity: other });
    const groups = approved().groups;
    expect(groups.map((g) => g.label)).toEqual(['Riding habit', 'Riding habit', 'No outfit given']);
    expect(groups.map((g) => g.images.map((i) => i.uid))).toEqual(
      expect.arrayContaining([[art1], [art2], [couple]]),
    );
    expect(shape().at(-1)).toEqual(['No outfit given', [[null, [couple]]]]);
  });

  it('UI-4 a long undated period is saved, with a note in the answer', async () => {
    const tools = toolsOf(x.svc);
    const sentence = 'Undated wardrobe illustration; no particular occasion follows from the artwork';
    const long = await call(tools, 'wiki_set_facts', {
      entity: art1,
      facts: [{ property: 'period', value: sentence }],
    });
    expect(long.isError).toBe(false);
    expect((long.body as { applied: boolean }).applied).toBe(true);
    expect((long.body as { periodNote?: string }).periodNote).toMatch(
      /never groups pictures.*leave the period out/,
    );
    expect(imagePage(x.svc, WIKI, art1, null).periods.map((p) => p.text)).toContain(sentence);
    // A form, or a dated period of any length, is not nudged.
    const form = await call(tools, 'wiki_set_facts', {
      entity: art2,
      facts: [{ property: 'period', value: 'Vampiric' }],
    });
    expect((form.body as { periodNote?: string }).periodNote).toBeUndefined();
    const dated = await call(tools, 'wiki_set_facts', {
      entity: art2,
      facts: [{ property: 'period', value: sentence, start: '4A 524' }],
    });
    expect(dated.isError).toBe(false);
    expect((dated.body as { periodNote?: string }).periodNote).toBeUndefined();
  });
});

describe('an image’s page', () => {
  it('has what it depicts, its notes, links and sequences in order, the documents embedding it, and its batches', () => {
    x.svc.edit(WIKI, OWNER, [
      {
        op: 'add_image_note',
        image: art1,
        region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        text: 'Clasp',
      },
      { op: 'link_images', from: art1, rel: 'sequence', to: couple, position: 2 },
      { op: 'link_images', from: art1, rel: 'sequence', to: art2, position: 1 },
      { op: 'link_images', from: art1, rel: 'variant', to: core },
    ]);
    const p = imagePage(x.svc, WIKI, art1, null);
    expect(p.depicts.map((d) => d.uid)).toEqual([mehrana]);
    expect(p.notes).toEqual([
      expect.objectContaining({ text: 'Clasp', region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }),
    ]);
    expect(p.sequences).toEqual([
      expect.objectContaining({
        head: expect.objectContaining({ uid: art1 }),
        images: [expect.objectContaining({ uid: art2 }), expect.objectContaining({ uid: couple })],
      }),
    ]);
    expect(p.links.map((l) => [l.rel, l.direction, l.image.uid])).toEqual(
      expect.arrayContaining([['variant', 'outgoing', core]]),
    );
    expect(p.documents.map((d) => d.name)).toEqual(['Character Art']);
    expect(p.batches.map((b) => b.name)).toEqual(['LegendKeeper import']);
    // The sequence seen from one of its images: the same order.
    expect(imagePage(x.svc, WIKI, couple, null).sequences[0]?.images.map((i) => i.uid)).toEqual([
      art2,
      couple,
    ]);
  });
});

describe('the Gallery page’s list', () => {
  it('opens on the Unreviewed queue, with its count, and filters by authority, depicts, period and unidentified', () => {
    set(art1, 'authority', { enum: 'approved_reference' });
    const q = galleryList(x.svc, WIKI, {}, { limit: 50 }, null);
    expect(q.unreviewed).toBe(4);
    expect(q.images.map((i) => i.uid)).not.toContain(art1);
    expect(q.images.every((i) => i.authority === 'unreviewed')).toBe(true);
    expect(
      galleryList(x.svc, WIKI, { authority: 'approved_reference' }, { limit: 50 }, null).images.map(
        (i) => i.uid,
      ),
    ).toEqual([art1]);
    expect(
      galleryList(x.svc, WIKI, { depicts: tarek }, { limit: 50 }, null).images.map((i) => i.uid),
    ).toEqual([couple]);
    expect(
      galleryList(x.svc, WIKI, { period: '4A 300', authority: 'all' }, { limit: 50 }, null)
        .images.map((i) => i.uid)
        .sort(),
    ).toEqual([art1, art2].sort());
    const unidentified = galleryList(x.svc, WIKI, { unidentified: true }, { limit: 50 }, null);
    expect(unidentified.images.map((i) => i.name)).toContain('Unused emblem');
    expect(unidentified.images.map((i) => i.uid)).not.toContain(art1);
  });

  it('pages, a page at a time', () => {
    const one = galleryList(x.svc, WIKI, { authority: 'all' }, { limit: 2 }, null);
    expect(one.images.length).toBe(2);
    expect(one.next).not.toBeNull();
    const two = galleryList(x.svc, WIKI, { authority: 'all' }, { after: one.next!, limit: 2 }, null);
    expect(two.images.map((i) => i.uid)).not.toEqual(expect.arrayContaining(one.images.map((i) => i.uid)));
  });
});

describe('the owner’s edits from the gallery', () => {
  it('a note is added, moved, reworded and deleted: one revision each, by the owner, revertible', () => {
    const before = revisions();
    saveImageNote(x.svc, WIKI, {
      image: art1,
      region: {
        kind: 'polygon',
        points: [
          [0.1, 0.1],
          [0.5, 0.1],
          [0.3, 0.4],
        ],
      },
      text: 'The jade clasp',
      canon: true,
    });
    expect(revisions()).toBe(before + 1);
    expect(lastRevision()).toMatchObject({
      author: 'owner',
      summary: expect.stringMatching(/^Added a note/),
    });
    const note = imagePage(x.svc, WIKI, art1, null).notes[0]!;
    expect(note).toMatchObject({ canon: true });
    saveImageNote(x.svc, WIKI, {
      image: art1,
      note: note.uid,
      region: {
        kind: 'polygon',
        points: [
          [0.2, 0.2],
          [0.6, 0.2],
          [0.4, 0.5],
        ],
      },
    });
    expect(lastRevision().summary).toMatch(/^Moved a note/);
    saveImageNote(x.svc, WIKI, { image: art1, note: note.uid, text: 'The jade clasp, gold-set' });
    const r = lastRevision();
    expect(imagePage(x.svc, WIKI, art1, null).notes[0]).toMatchObject({
      text: 'The jade clasp, gold-set',
      region: {
        kind: 'polygon',
        points: [
          [0.2, 0.2],
          [0.6, 0.2],
          [0.4, 0.5],
        ],
      },
    });
    x.svc.revert(WIKI, r.uid, OWNER);
    expect(imagePage(x.svc, WIKI, art1, null).notes[0]?.text).toBe('The jade clasp');
    saveImageNote(x.svc, WIKI, { image: art1, note: note.uid, delete: true });
    expect(imagePage(x.svc, WIKI, art1, null).notes).toEqual([]);
    expect(revisions()).toBe(before + 5);
  });

  it('links and unlinks images, a sequence’s place kept', () => {
    changeImageLink(x.svc, WIKI, { from: art1, rel: 'sequence', to: art2, position: 3 });
    expect(imagePage(x.svc, WIKI, art1, null).links).toEqual([
      expect.objectContaining({ rel: 'sequence', position: 3, direction: 'outgoing' }),
    ]);
    changeImageLink(x.svc, WIKI, { from: art1, rel: 'sequence', to: art2, remove: true });
    expect(imagePage(x.svc, WIKI, art1, null).links).toEqual([]);
  });

  it('makes a main portrait (approving it in the same revision), with optional dates; an undated choice replaces the last', () => {
    const before = revisions();
    makeMainPortrait(x.svc, WIKI, { image: art1, entity: mehrana });
    expect(revisions()).toBe(before + 1);
    expect(imagePage(x.svc, WIKI, art1, null)).toMatchObject({ authority: 'approved_reference' });
    makeMainPortrait(x.svc, WIKI, { image: art2, entity: mehrana });
    const undated = x.svc.db
      .prepare<[string], { n: number }>(
        "SELECT COUNT(*) AS n FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'main_portrait' AND f.deleted = 0",
      )
      .get(mehrana)!.n;
    expect(undated).toBe(1);
    makeMainPortrait(x.svc, WIKI, {
      image: art1,
      entity: mehrana,
      start: { kind: 'point', text: '4A 300' },
      end: { kind: 'point', text: '4A 310' },
    });
    expect(imagePage(x.svc, WIKI, art1, null).depicts[0]?.mainPortrait.length).toBe(1);
  });

  it('a bulk change to many images is one revision; nothing to change makes none', () => {
    const dress = outfit('Travelling cloak');
    const before = revisions();
    const r = bulkChange(x.svc, WIKI, {
      images: [art1, art2, couple],
      authority: 'alternative',
      depicts: { add: [tarek] },
      outfit: { add: [dress] },
      period: { add: 'her youth' },
    });
    expect(r.revision).not.toBeNull();
    expect(revisions()).toBe(before + 1);
    for (const i of [art1, art2, couple]) {
      const p = imagePage(x.svc, WIKI, i, null);
      expect(p.authority).toBe('alternative');
      expect(p.depicts.map((d) => d.uid)).toContain(tarek);
      expect(p.outfits.map((o) => o.uid)).toEqual([dress]);
      expect(p.periods.map((d) => d.text)).toContain('her youth');
    }
    // Couple art depicted Tarek already: not twice.
    expect(imagePage(x.svc, WIKI, couple, null).depicts.filter((d) => d.uid === tarek).length).toBe(1);
    const again = bulkChange(x.svc, WIKI, { images: [art1, art2, couple], authority: 'alternative' });
    expect(again).toMatchObject({ revision: null, changes: 0 });
    expect(revisions()).toBe(before + 1);
    // Revert as one.
    x.svc.revert(WIKI, r.revision!, OWNER);
    expect(imagePage(x.svc, WIKI, art1, null).authority).toBe('unreviewed');
    bulkChange(x.svc, WIKI, { images: [art1], depicts: { remove: [mehrana] } });
    expect(imagePage(x.svc, WIKI, art1, null).depicts).toEqual([]);
  });
});

describe('thumbnails', () => {
  it('are WebP at 320 and 1,280 px, made once, and the stored file is never altered', async () => {
    const sha = x.svc.db
      .prepare<[string], { s: string }>(
        'SELECT i.file_sha256 AS s FROM images i JOIN entities e ON e.id = i.entity_id WHERE e.uid = ?',
      )
      .get(art1)!.s;
    // A larger stored image stands in for this one, as if it were 2,000 px wide.
    const big = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#335' } })
      .webp({ quality: 90 })
      .toBuffer();
    const bigSha = createHash('sha256').update(big).digest('hex');
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const src = join(x.dir, relativePathOf(bigSha));
    mkdirSync(join(src, '..'), { recursive: true });
    writeFileSync(src, big);
    const t = new Thumbnails({ dir: x.dir, concurrency: () => 2 });
    expect(await t.ensure(bigSha, 320)).toBe(true);
    expect(await t.ensure(bigSha, 1280)).toBe(true);
    const small = await sharp(readFileSync(join(x.dir, thumbPathOf(bigSha, 320)))).metadata();
    const large = await sharp(readFileSync(join(x.dir, thumbPathOf(bigSha, 1280)))).metadata();
    expect([small.format, small.width, small.height]).toEqual(['webp', 320, 160]);
    expect([large.format, large.width]).toEqual(['webp', 1280]);
    expect(createHash('sha256').update(readFileSync(src)).digest('hex')).toBe(bigSha);
    // Never enlarged: an 8 px image's thumbnail stays 8 px.
    expect(await t.ensure(sha, 320)).toBe(true);
    expect((await sharp(readFileSync(join(x.dir, thumbPathOf(sha, 320)))).metadata()).width).toBe(8);
    // Made once: the same file afterwards.
    const first = readFileSync(join(x.dir, thumbPathOf(bigSha, 320)));
    expect(await t.ensure(bigSha, 320)).toBe(true);
    expect(readFileSync(join(x.dir, thumbPathOf(bigSha, 320))).equals(first)).toBe(true);
    // Not on disk: nothing made.
    expect(await t.ensure('0'.repeat(64), 320)).toBe(false);
  });
});

describe('the art import', () => {
  let up: string;
  let jobs: Promise<unknown>[];
  let art: ArtImports;
  const limits: { v: ArtImportLimits } = { v: DEFAULT_ART_LIMITS };
  beforeEach(() => {
    up = mkdtempSync(join(tmpdir(), 'lkb-w5a-up-'));
    jobs = [];
    limits.v = DEFAULT_ART_LIMITS;
    art = new ArtImports({
      uploadDir: up,
      imageDir: x.dir,
      concurrency: () => 2,
      limits: () => limits.v,
      thumbs: new Thumbnails({ dir: x.dir, concurrency: () => 2 }),
      track: (_l, p) => jobs.push(p),
    });
  });
  afterEach(() => rmSync(up, { recursive: true, force: true }));

  const send = async (files: [string, Buffer][], upload?: string) => {
    let u = upload;
    for (const [name, bytes] of files) u = (await art.receive(u, name, Readable.from([bytes]))).upload;
    return u!;
  };
  const importing = async (files: [string, Buffer][], choices: Record<string, unknown> = {}) => {
    const upload = await send(files);
    const { batch } = await art.start(x.svc, WIKI, upload, choices);
    await Promise.all(jobs);
    jobs.length = 0;
    return art.status(x.svc, WIKI, batch);
  };
  const imageCount = () =>
    x.svc.db
      .prepare<[], { n: number }>(
        "SELECT COUNT(*) AS n FROM entities WHERE type_key = 'image' AND deleted = 0",
      )
      .get()!.n;

  it('E-12 serialises overlapping receives, cleans up failed writes and reserves just one batch', async () => {
    const data = await png(5, 5, 5);
    const id = await send([['initial.png', data]]);
    const a = new PassThrough(),
      b = new PassThrough();
    const first = art.receive(id, 'a.png', a);
    const second = art.receive(id, 'b.png', b);
    await new Promise((resolve) => setTimeout(resolve, 20));
    a.end(data);
    b.end(data);
    expect((await Promise.all([first, second])).map((r) => r.file.seq)).toEqual([1, 2]);
    const dir = join(up, id);
    expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))).toHaveLength(3);
    const bad = Readable.from(
      (function* () {
        yield data;
        throw new Error('stream failed');
      })(),
    );
    await expect(art.receive(id, 'bad', bad)).rejects.toThrow('stream failed');
    expect(readdirSync(dir).sort()).toEqual(['0.bin', '1.bin', '2.bin', 'manifest.json']);
    const starts = await Promise.allSettled([art.start(x.svc, WIKI, id, {}), art.start(x.svc, WIKI, id, {})]);
    expect(starts.map((s) => s.status)).toEqual(['fulfilled', 'rejected']);
    expect(x.svc.db.prepare("SELECT count(*) n FROM image_batches WHERE state='running'").get()).toEqual({
      n: 1,
    });
    await Promise.all(jobs);
  });

  it('E-26 reads a real ZIP concurrently in one bounded directory pass and rejects altered entries', async () => {
    const { archiveReader, listArchive } = await import('../../src/images/archive-zip.js');
    const bytes = zip(
      await Promise.all([1, 2, 3].map(async (i) => ({ name: i + '.png', data: await png(i, i, i) }))),
    );
    const path = join(up, await send([['art.zip', bytes]]), '0.bin');
    const listing = await listArchive(path, bytes.length, {
      maxEntries: 3,
      maxUncompressedBytes: 1000000,
      maxEntryBytes: 100000,
      maxPixels: 100000,
      maxFrames: 10,
    });
    const opens = vi.spyOn(yauzl, 'open');
    const reader = archiveReader(path, 3);
    try {
      const entries = listing.entries.map((e) => ({ ...e, sha256: e.sha256! }));
      expect(await Promise.all(entries.map((e) => reader.read(e, 100000)))).toHaveLength(3);
      expect(opens).toHaveBeenCalledTimes(1);
      await expect(reader.read({ ...entries[0]!, sha256: 'wrong' }, 100000)).rejects.toThrow(/bytes/);
      await expect(reader.read({ ...entries[0]!, path: 'other' }, 100000)).rejects.toThrow(/listed/);
    } finally {
      reader.close();
      opens.mockRestore();
    }
  });

  it('names images from tidied file names', () => {
    expect(tidyName('jade_court-dress.v2.PNG')).toBe('Jade court dress v2');
    expect(tidyName('folder/sub/x.webp')).toBe('X');
    expect(tidyName('.png')).toBe('Image');
  });

  it('imports files and a ZIP in one revision of the owner’s, skips and lists what is not an image, and dedupes', async () => {
    const a = await png(10, 20, 30, 12, 9);
    const b = await png(40, 50, 60, 12, 9);
    const c = await png(70, 80, 90, 12, 9);
    const archive = zip([
      { name: 'set/b_one.png', data: b, method: 'deflate' },
      { name: 'set/notes.txt', data: Buffer.from('not an image') },
      { name: 'set/c-two.png', data: c },
      { name: 'set/copy.png', data: b },
      { name: '../escape.png', data: c },
    ]);
    const before = revisions();
    const s = await importing(
      [
        ['first—light.png', a],
        ['set.zip', archive],
        ['readme.md', Buffer.from('# hello')],
      ],
      { depicts: [mehrana], period: '4A 300', authority: 'mood' },
    );
    expect(s.state).toBe('done');
    const r = s.report!;
    expect(r.created.map((c2) => c2.name).sort()).toEqual(['B one', 'C two', 'First - light']);
    expect(r.duplicates.map((d) => d.file)).toEqual(expect.arrayContaining(['set.zip › set/copy.png']));
    expect(r.skipped.map((k) => k.file)).toEqual(
      expect.arrayContaining(['readme.md', 'set.zip › set/notes.txt']),
    );
    expect(revisions()).toBe(before + 1);
    expect(lastRevision()).toMatchObject({ author: 'owner', summary: expect.stringMatching(/^Art import/) });
    for (const c2 of r.created) {
      const p = imagePage(x.svc, WIKI, c2.image, null);
      expect(p).toMatchObject({ authority: 'mood', periods: [{ text: '4A 300', dated: true }] });
      expect(p.depicts.map((d) => d.uid)).toEqual([mehrana]);
      expect(p.batches[0]).toMatchObject({ uid: s.uid, held: false });
    }
    // Each stored as WebP, its grid thumbnail made; no entry name was used as a path.
    for (const c2 of r.created) {
      const sha = x.svc.db
        .prepare<[string], { s: string }>(
          'SELECT i.file_sha256 AS s FROM images i JOIN entities e ON e.id = i.entity_id WHERE e.uid = ?',
        )
        .get(c2.image)!.s;
      expect(existsSync(join(x.dir, relativePathOf(sha)))).toBe(true);
      expect(existsSync(join(x.dir, thumbPathOf(sha, 320)))).toBe(true);
    }
    expect(existsSync(join(x.dir, '..', 'escape.png'))).toBe(false);
    // The upload is gone once imported.
    await Promise.resolve();
    expect(galleryList(x.svc, WIKI, { batch: s.uid }, { limit: 50 }, null).images.length).toBe(3);
  });

  it('lists a file already held with the image it is, and applies the choices to it only when asked', async () => {
    const art1Bytes = await png(30, 200, 30);
    const before = imageCount();
    const s = await importing([['again.png', art1Bytes]], { authority: 'alternative', depicts: [tarek] });
    expect(imageCount()).toBe(before);
    expect(s.report!.created).toEqual([]);
    expect(s.report!.held).toEqual([
      { file: 'again.png', image: art1, name: 'Court dress', applied: false, sha: expect.any(String) },
    ]);
    expect(s.report!.revision).toBeNull();
    expect(imagePage(x.svc, WIKI, art1, null).authority).toBe('unreviewed');

    const t = await importing([['again.png', art1Bytes]], {
      authority: 'alternative',
      depicts: [tarek],
      alsoHeld: true,
    });
    expect(t.report!.held[0]).toMatchObject({ image: art1, applied: true });
    expect(t.report!.revision).not.toBeNull();
    const p = imagePage(x.svc, WIKI, art1, null);
    expect(p.authority).toBe('alternative');
    expect(p.depicts.map((d) => d.uid)).toEqual(expect.arrayContaining([mehrana, tarek]));
    expect(p.batches.map((b) => b.held)).toEqual([false, true, true]);
  });

  it('numbered files and a name repeated in different folders are different images, not near-duplicate names', async () => {
    const archive = zip([
      { name: 'court/portrait.png', data: await png(200, 120, 10, 9, 9) },
      { name: 'travel/portrait.png', data: await png(10, 120, 200, 9, 9) },
    ]);
    const s = await importing([
      ['elsa_01.png', await png(120, 10, 200, 9, 9)],
      ['elsa_02.png', await png(120, 200, 10, 9, 9)],
      ['portraits.zip', archive],
    ]);
    expect(s.state).toBe('done');
    expect(s.report!.created.map((c2) => c2.name).sort()).toEqual([
      'Elsa 01',
      'Elsa 02',
      'Portrait',
      'Portrait',
    ]);
  });

  it('importing the same batch again creates nothing', async () => {
    const files: [string, Buffer][] = [
      ['one.png', await png(220, 10, 10, 9, 9)],
      ['two.png', await png(10, 10, 220, 9, 9)],
    ];
    await importing(files);
    const n = imageCount();
    const r = revisions();
    const s = await importing(files);
    expect(imageCount()).toBe(n);
    expect(revisions()).toBe(r);
    expect(s.report!.held.length).toBe(2);
    expect(s.report!.created).toEqual([]);
  });

  it('keeps to the limits: files in a batch, a file’s bytes, a ZIP’s entries', async () => {
    limits.v = { ...DEFAULT_ART_LIMITS, maxEntries: 2, maxFileBytes: 4000 };
    const small = await png(5, 5, 5);
    const u = await send([
      ['a.png', small],
      ['b.png', small],
    ]);
    await expect(art.receive(u, 'c.png', Readable.from([small]))).rejects.toMatchObject({
      code: 'TOO_MANY_FILES',
    });
    await expect(
      art.receive(undefined, 'big.png', Readable.from([Buffer.alloc(5000, 1)])),
    ).rejects.toMatchObject({
      code: 'TOO_LARGE',
    });
    await art.discard(u);
    const many = zip([1, 2, 3].map((i) => ({ name: `x${i}.png`, data: small })));
    const s = await importing([['many.zip', many]]);
    expect(s.report!.created).toEqual([]);
    expect(s.report!.skipped).toEqual([{ file: 'many.zip', reason: expect.stringMatching(/2/) }]);
  });

  it('settles a batch a stopped bridge left running, failed in words', () => {
    const w = x.svc.wiki(WIKI).id;
    x.svc.db
      .prepare(
        "INSERT INTO image_batches (uid, wiki_id, name, source, choices, state, job_id, created_at) VALUES ('ib_0000000000000001', ?, 'left', 'upload', '{}', 'running', 'wiki-art:x', 1)",
      )
      .run(w);
    const s = art.status(x.svc, WIKI, 'ib_0000000000000001');
    expect(s.state).toBe('failed');
    expect(s.report?.error).toMatch(/Import the files again/);
  });
});
