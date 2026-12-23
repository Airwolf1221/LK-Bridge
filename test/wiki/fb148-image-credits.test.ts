/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- tool bodies */
/**
 * FB-148 (the owner's decision of 22 December 2026): an image's credits say who made it, and a title never holds the
 * artist. On the imported fixture world with images (test/wiki/w5a-world.ts); fixtures only, nothing live. Artists and
 * titles are invented.
 *
 * - Credits: artist (many), source (one; a link with a sign-in, token or signature refused), credit note (one), all
 *   undated; kept and shown on the image's page, its tile and under a placed image; the Gallery's filter by artist.
 * - A title holding the artist is refused in words, by an agent or by the owner, and “Move it to the credits” does
 *   both; “Portrait by Moonlight” and a depicted person sharing an artist's name are titles.
 * - A file's name is sorted out, never refused: “drawn by <artist> <32 hex>” becomes the artist.
 * - An artist is never an entity: not offered or flagged by the names check, and search finds the image by it.
 * - The once-only pass moves the artists in titles to the credits, from evidence only (a to d), numbering titles that
 *   would be the same, shortening only a caption's own artist; nothing becomes due, no finding is raised, Revert works.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { bulkChange, galleryList, imagePage } from '../../src/wiki/gallery-page.js';
import { ArtImports, DEFAULT_ART_LIMITS } from '../../src/wiki/images/art-import.js';
import { ARTISTS_PASS_AUTHOR, IMAGE_ARTISTS_FROM_TITLES } from '../../src/wiki/images/artists-pass.js';
import { artistInTitle, sortFileTitle, sourceProblem, splitCredit } from '../../src/wiki/images/credits.js';
import { Thumbnails } from '../../src/wiki/images/thumbs.js';
import { renameEntity } from '../../src/wiki/owner-facts.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiError } from '../../src/wiki/store.js';
import { IMAGE_TITLES_UNDATED, OUTFITS, runUpgrades } from '../../src/wiki/upgrades.js';
import { AGENT, IMPORT, OWNER } from './w5a-tools.js';
import { imageWorld, png, WIKI, type ImageWorld } from './w5a-world.js';

let x: ImageWorld;
let art1: string;
let art2: string;
let couple: string;
let core: string;
let emblem: string;
let tarek: string;

const AGENT_CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
  tool: 'wiki_image',
} as never;

beforeEach(async () => {
  x = await imageWorld();
  runUpgrades(x.svc, [OUTFITS, IMAGE_TITLES_UNDATED]);
  art1 = x.imageOf('as_art1');
  art2 = x.imageOf('as_art2');
  couple = x.imageOf('as_couple');
  core = x.imageOf('as_mehrana');
  emblem = x.svc.db
    .prepare<[], { uid: string }>(
      "SELECT uid FROM entities WHERE type_key = 'image' AND display_name = 'Unused emblem'",
    )
    .get()!.uid;
  tarek = x.uidOf('Tarek Voss');
});
afterEach(() => x.close());

/** The image type's credits, as the once-only pass gives an existing wiki (nothing in this world's titles moves). */
const withCredits = () => runUpgrades(x.svc, [IMAGE_ARTISTS_FROM_TITLES]);

const factsOf = (image: string, property: string) =>
  x.svc.db
    .prepare<[string, string], { t: string | null; start: string | null }>(
      `SELECT f.value_text AS t, f.start_date AS start FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(image, property)
    .map((r) => r.t);
const titleOf = (uid: string) => x.svc.store.entity(uid).display_name;
const refusal = (f: () => unknown): WikiError => {
  try {
    f();
  } catch (e) {
    if (e instanceof WikiError) return e;
    throw e;
  }
  throw new Error('not refused');
};
const newImage = (name: string, more: Record<string, unknown>[] = [], who = AGENT) =>
  x.svc.edit(WIKI, who, [
    { op: 'create_entity', ref: '$i', type: 'image', name, distinct: true },
    { op: 'set_fact', subject: '$i', property: 'authority', value: { enum: 'unreviewed' } },
    ...more,
  ]);

describe('credits', () => {
  it('FB-148 an image’s artist, source and note are kept and shown with it', () => {
    withCredits();
    const r = bulkChange(x.svc, WIKI, {
      images: [art1],
      artist: { add: ['Tam (pixiv12345678)'] },
      source: 'https://www.pixiv.net/artworks/12345678',
      creditNote: 'Commissioned',
    });
    expect(r.revision).toMatch(/^r_/);
    expect(factsOf(art1, 'artist')).toEqual(['Tam (pixiv12345678)']);
    const page = imagePage(x.svc, WIKI, art1, null);
    expect(page).toMatchObject({
      artists: ['Tam (pixiv12345678)'],
      source: 'https://www.pixiv.net/artworks/12345678',
      creditNote: 'Commissioned',
    });
    // The same artist in another case or spacing is the same artist; “Artist unknown” and a named artist never stand
    // together.
    bulkChange(x.svc, WIKI, { images: [art1], artist: { add: ['tam (PIXIV12345678)'] } });
    expect(factsOf(art1, 'artist')).toEqual(['Tam (pixiv12345678)']);
    bulkChange(x.svc, WIKI, { images: [art2], artist: { add: ['Unknown'] } });
    bulkChange(x.svc, WIKI, { images: [art2], artist: { add: ['Orrin'] } });
    expect(factsOf(art2, 'artist')).toEqual(['Orrin']);

    // The Gallery page: a filter by artist (case and punctuation set aside), and “No artist recorded”.
    const list = (f: Record<string, unknown>) =>
      galleryList(x.svc, WIKI, f, { limit: 50 }, null).images.map((i) => i.uid);
    expect(list({ artist: 'TAM (pixiv 12345678)' })).toEqual([art1]);
    expect(list({ noArtist: true }).sort()).toEqual([core, couple, emblem].sort());
    expect(galleryList(x.svc, WIKI, {}, { limit: 50 }, null).artists).toEqual([
      { name: 'Orrin', count: 1 },
      { name: 'Tam (pixiv12345678)', count: 1 },
    ]);

    // A source holding a sign-in, a token or a signature is refused, by the owner too; credits are undated.
    expect(
      refusal(() =>
        bulkChange(x.svc, WIKI, {
          images: [art2],
          source: 'https://cdn.example.test/a.png?X-Amz-Signature=abc&X-Amz-Expires=60',
        }),
      ).message,
    ).toMatch(/holds a sign-in, a token or a signature/);
    expect(
      refusal(() =>
        x.svc.edit(WIKI, OWNER, [
          {
            op: 'set_fact',
            subject: art2,
            property: 'artist',
            value: { text: 'Orrin' },
            start: { kind: 'year', year: 300 },
          },
        ]),
      ).message,
    ).toMatch(/undated/);
    expect(sourceProblem('https://user:pw@example.test/work')).toMatch(/sign-in/);
    expect(sourceProblem('From the artist’s shop')).toBeNull();

    // Under a placed image, small and muted; only when an artist is recorded.
    const doc = x.svc.db
      .prepare<[string], { uid: string }>(
        'SELECT d.uid FROM blocks b JOIN documents d ON d.id = b.document_id WHERE instr(b.content, ?) > 0',
      )
      .get(`"image":"${art1}"`)!.uid;
    const html = renderDocument(x.svc, WIKI, doc).html;
    expect(html).toContain('<small class="wiki-image-credit">Art by Tam (pixiv12345678)</small>');
    expect(html).toContain('<small class="wiki-image-credit">Art by Orrin</small>');
    expect(html.match(/wiki-image-credit/g)).toHaveLength(2);
  });

  it('FB-148 a title that holds the artist is refused in words', () => {
    withCredits();
    bulkChange(x.svc, WIKI, { images: [art1], artist: { add: ['Tam (pixiv12345678)'] } });
    // By an agent: each form, refused in words saying what to do.
    const r = refusal(() => newImage('Mira Solenne - Base - Bust Portrait - Tam (pixiv12345678)'));
    expect(r.code).toBe('ARTIST_IN_TITLE');
    expect(r.message).toContain(
      '“Tam (pixiv12345678)” is the artist. Leave it out of the title and give artist: "Tam (pixiv12345678)".',
    );
    expect(r.details).toMatchObject({
      suggestedTitle: 'Mira Solenne - Base - Bust Portrait',
      kind: 'artist',
    });
    const cases: [string, Record<string, unknown>[], string][] = [
      ['Court Dress - TAM (PIXIV 12345678)', [], 'artist'],
      [
        'Court Dress - Orrin',
        [{ op: 'set_fact', subject: '$i', property: 'artist', value: { text: 'Orrin' } }],
        'artist',
      ],
      ['Court Dress drawn by lintree', [], 'credit_words'],
      ['Court Dress - art by Orrin', [], 'credit_words'],
      ['Illustrated by Orrin - Court Dress', [], 'credit_words'],
      ['Artist: Orrin - Court Dress', [], 'credit_words'],
      ['Court Dress - @lintree', [], 'handle'],
      ['Court Dress - Nadi (pixiv7654321)', [], 'handle'],
      ['Court Dress d0a5be41c0f5e7d8a9b0c1d2e3f4a5b6', [], 'fingerprint'],
      ['Mira Solenne - Court Dress (d0a5be41)', [], 'fingerprint'],
    ];
    for (const [title, more, kind] of cases) {
      const e = refusal(() => newImage(title, more));
      expect(e.code, title).toBe('ARTIST_IN_TITLE');
      expect(e.details, title).toMatchObject({ kind });
    }
    // Retitling (an agent's set_fact on its name, or rename_entity) is checked too, through a draft as well.
    expect(
      refusal(() =>
        x.svc.edit(WIKI, AGENT, [{ op: 'rename_entity', entity: art2, name: 'Travelling - @lintree' }]),
      ).code,
    ).toBe('ARTIST_IN_TITLE');

    // Titles that are not artists: a bare “by”, a depicted person who shares an artist's name, a number.
    expect(newImage('Portrait by Moonlight').revision).toMatch(/^r_/);
    bulkChange(x.svc, WIKI, { images: [art2], artist: { add: ['Tarek Voss'] } });
    expect(
      newImage('Tarek Voss - At Court', [
        { op: 'set_fact', subject: '$i', property: 'depicts', value: { entity: tarek } },
      ]).revision,
    ).toMatch(/^r_/);
    expect(refusal(() => newImage('Someone Else - Tarek Voss')).code).toBe('ARTIST_IN_TITLE');
    expect(newImage('Mira Solenne - Court Dress - Illustration 09').revision).toMatch(/^r_/);

    // By the owner: the same refusal, then “Move it to the credits” does both in one revision.
    const owner = refusal(() =>
      renameEntity(x.svc, WIKI, { entity: core, name: 'Mehrana in court dress - Nadi (pixiv7654321)' }),
    );
    expect(owner.code).toBe('ARTIST_IN_TITLE');
    const d = owner.details as { suggestedTitle: string; artist: string };
    expect(d).toMatchObject({ suggestedTitle: 'Mehrana in court dress', artist: 'Nadi (pixiv7654321)' });
    const moved = renameEntity(x.svc, WIKI, { entity: core, name: d.suggestedTitle, artist: d.artist });
    expect(moved.revision).toMatch(/^r_/);
    expect(titleOf(core)).toBe('Mehrana in court dress');
    expect(factsOf(core, 'artist')).toEqual(['Nadi (pixiv7654321)']);
  });
});

describe('imports', () => {
  let up: string;
  let jobs: Promise<unknown>[];
  let art: ArtImports;
  let tools: Map<string, McpToolProvider>;
  beforeEach(() => {
    withCredits();
    up = mkdtempSync(join(tmpdir(), 'lkb-fb148-up-'));
    jobs = [];
    const thumbs = new Thumbnails({ dir: x.dir, concurrency: () => 2 });
    art = new ArtImports({
      uploadDir: up,
      imageDir: x.dir,
      concurrency: () => 2,
      limits: () => DEFAULT_ART_LIMITS,
      thumbs,
      track: (_l, p) => jobs.push(p),
    });
    const deps = {
      selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
      projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
      settings: {
        upload: { maxBytes: 10 * 1024 * 1024, allowUrlSource: false, fetchTimeoutMs: 5000 },
        images: { maxPixels: 100_000_000, convertTimeoutMs: 60_000 },
        wikiArtImportMaxImages: 20,
        wikiArtImportMaxBytes: 64 * 1024 * 1024,
      },
    } as unknown as ToolDeps;
    tools = new Map(
      [
        ...wikiTools(deps, () => x.svc, {
          mode: 'primary',
          imageDir: () => x.dir,
          art: () => art,
          thumbs: () => thumbs,
        }),
        ...wikiWriteTools(deps, () => x.svc, { mode: 'primary', sweepCap: () => 50 }),
      ].map((t) => [t.name, t]),
    );
  });
  afterEach(() => rmSync(up, { recursive: true, force: true }));

  const call = async (name: string, args: Record<string, unknown>) => {
    const tool = tools.get(name)!;
    const r = await tool.handler(tool.inputSchema.parse(args), AGENT_CTX);
    const text = (r.content[0] as { text: string }).text;
    return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true };
  };
  const ownerImport = async (files: [string, Buffer][], choices: Record<string, unknown> = {}) => {
    let u: string | undefined;
    for (const [name, bytes] of files) u = (await art.receive(u, name, Readable.from([bytes]))).upload;
    const { batch } = await art.start(x.svc, WIKI, u!, choices);
    await Promise.all(jobs);
    jobs.length = 0;
    return art.status(x.svc, WIKI, batch).report!;
  };
  const HEX = 'd0a5be41c0f5e7d8a9b0c1d2e3f4a5b6';

  it('FB-148 a file name’s artist goes to the credits and the title is what is left', async () => {
    const r = await ownerImport([
      [`mira_solenne_court_dress_drawn_by_lintree_${HEX}.png`, await png(141, 142, 143)],
      [`mira_solenne_travelling_drawn_by_lintree_${HEX.replace('d0', 'e1')}.png`, await png(151, 152, 153)],
    ]);
    expect(r.created.map((c) => [c.name, c.artists, c.artistFromFileName])).toEqual([
      ['Mira solenne court dress', ['lintree'], 'lintree'],
      ['Mira solenne travelling', ['lintree'], 'lintree'],
    ]);
    expect(factsOf(r.created[0]!.image, 'artist')).toEqual(['lintree']);
    // An artist given in the call wins over the file name's; the title is still what is left.
    const given = await ownerImport(
      [[`mira_solenne_portrait_drawn_by_lintree_${HEX.replace('d0', 'f2')}.png`, await png(171, 172, 173)]],
      { artist: ['Orrin'], source: 'From the artist’s shop' },
    );
    expect(given.created[0]).toMatchObject({ name: 'Mira solenne portrait', artists: ['Orrin'] });
    expect(given.created[0]!.artistFromFileName).toBeUndefined();
    expect(factsOf(given.created[0]!.image, 'source')).toEqual(['From the artist’s shop']);
    // A file the wiki already holds keeps its credits unless alsoHeld is given.
    const again = await ownerImport([[`copy.png`, await png(171, 172, 173)]], { artist: ['Nadi'] });
    expect(again.held).toHaveLength(1);
    expect(factsOf(given.created[0]!.image, 'artist')).toEqual(['Orrin']);
    await ownerImport([[`copy.png`, await png(171, 172, 173)]], { artist: ['Nadi'], alsoHeld: true });
    expect(factsOf(given.created[0]!.image, 'artist')).toEqual(['Orrin', 'Nadi']);
    expect(sortFileTitle(`Court dress drawn by lintree ${HEX} sample`)).toMatchObject({
      title: 'Court dress',
      artist: 'lintree',
    });
  });

  it('FB-148 an agent’s import takes artist, source and creditNote, refuses a name holding the artist, and wiki_image gives the credits', async () => {
    const b64 = async (n: number) => (await png(n, n, n)).toString('base64');
    const before = x.svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get();
    const refused = await call('wiki_image', {
      import: { images: [{ base64: await b64(20), name: 'Court dress - Orrin', artist: 'Orrin' }] },
    });
    expect(refused.isError).toBe(true);
    expect(refused.body.error).toMatchObject({ code: 'ARTIST_IN_TITLE' });
    expect(refused.body.error.message).toContain('Leave it out of the title and give artist: "Orrin"');
    expect(x.svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get()).toEqual(before);

    const r = await call('wiki_image', {
      import: {
        images: [
          {
            base64: await b64(21),
            name: 'Court dress',
            artist: ['Orrin'],
            source: 'https://example.test/work/1',
          },
          { base64: await b64(22), name: 'Travelling', credit: 'Tam (pixiv12345678)' },
          { base64: await b64(23), name: 'At the gate', credit: 'Commissioned from Orrin' },
        ],
        creditNote: 'Recoloured from the original',
      },
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    const [a, b, c] = (r.body.images as { image: string }[]).map((i) => i.image);
    expect([factsOf(a!, 'artist'), factsOf(a!, 'source'), factsOf(a!, 'credit_note')]).toEqual([
      ['Orrin'],
      ['https://example.test/work/1'],
      ['Recoloured from the original'],
    ]);
    // W5a.3's credit still works: a name or handle is the artist, anything more the note.
    expect(factsOf(b!, 'artist')).toEqual(['Tam (pixiv12345678)']);
    expect([factsOf(c!, 'artist'), factsOf(c!, 'credit_note')]).toEqual([[], ['Commissioned from Orrin']]);
    expect(splitCredit('@lintree')).toEqual({ artist: '@lintree' });

    const read = await call('wiki_image', { entity: a });
    const shown = read.body.images?.[0] ?? read.body;
    expect(shown.credits).toMatchObject({ artists: ['Orrin'], source: 'https://example.test/work/1' });
    const none = await call('wiki_image', { entity: c });
    expect((none.body.images?.[0] ?? none.body).credits).toMatchObject({
      artists: [],
      none: expect.any(String),
    });
  });

  it('FB-148 an artist is never an entity: not offered by the names check, and found by search', async () => {
    const doc = x.svc.db
      .prepare<[string], { uid: string; last: string }>(
        `SELECT d.uid, (SELECT b2.uid FROM blocks b2 WHERE b2.document_id = d.id AND b2.deleted = 0 ORDER BY b2.position DESC LIMIT 1) AS last
           FROM blocks b JOIN documents d ON d.id = b.document_id WHERE instr(b.content, ?) > 0`,
      )
      .get(`"image":"${art1}"`)!;
    const prose = 'The court dress was painted by Lintree in a single winter.';
    // Before the artist is recorded, the word is a name the agent must settle.
    const unsettled = await call('wiki_edit', { document: doc.uid, after: doc.last, markdown: prose });
    expect(unsettled.isError).toBe(true);
    expect(JSON.stringify(unsettled.body)).toContain('Lintree');
    bulkChange(x.svc, WIKI, { images: [art1], artist: { add: ['lintree'] } });
    const settled = await call('wiki_edit', { document: doc.uid, after: doc.last, markdown: prose });
    expect(settled.isError, JSON.stringify(settled.body)).toBe(false);
    expect(JSON.stringify(settled.body)).not.toMatch(/Lintree.*(stub|link)/i);
    // Search finds the image by its artist.
    const found = x.svc.search(WIKI, 'lintree');
    expect(JSON.stringify(found)).toContain(art1);
    // Never listed among characters.
    expect(
      x.svc.db.prepare("SELECT COUNT(*) AS n FROM entities WHERE display_name LIKE '%lintree%'").get(),
    ).toEqual({ n: 0 });
  });
});

describe('the once-only pass', () => {
  const TRAVELLING = 'e_fb148trave000000';
  const HEX = 'd0a5be41c0f5e7d8a9b0c1d2e3f4a5b6';
  /** The titles as the live wiki has them: artists, handles and fingerprints in titles; a file name as an alias. */
  const stage = () => {
    // The image type as the live wiki has it before the pass: without its credits.
    const w0 = x.svc.wiki(WIKI).id;
    const def = x.svc.store.typeDef(w0, 'image')!;
    x.svc.store.defineType(
      w0,
      'image',
      { ...def, fields: def.fields.filter((f) => !['artist', 'source', 'credit_note'].includes(f.key)) },
      true,
    );
    x.svc.edit(WIKI, IMPORT, [
      { op: 'rename_entity', entity: art1, name: 'Mira Solenne - Court Dress - lintree (d0a5be41)' },
      {
        op: 'set_fact',
        subject: art1,
        property: 'alias',
        value: { text: `Mira solenne court dress drawn by lintree ${HEX}` },
      },
      {
        op: 'rename_entity',
        entity: art2,
        name: 'Mira Solenne - Base - Bust Portrait - Tam (pixiv12345678)',
      },
      { op: 'rename_entity', entity: couple, name: 'Mira Solenne - Court Dress - Lintree' },
      { op: 'rename_entity', entity: core, name: 'Mehrana - Consort Attire' },
      // c. again: a handle's name on its own.
      {
        op: 'create_entity',
        ref: '$t',
        type: 'image',
        name: 'Mira Solenne - Travelling - Tam',
        uid: TRAVELLING,
        distinct: true,
      },
    ]);
    const w = x.svc.wiki(WIKI).id;
    const b = x.svc.db
      .prepare(
        "INSERT INTO image_batches (uid, wiki_id, name, source, created_at) VALUES ('ib_fb148fb148fb1481', ?, 'old', 'upload', 1)",
      )
      .run(w).lastInsertRowid;
    x.svc.db
      .prepare(
        'INSERT INTO image_batch_items (batch_id, image_id, file_name, held, credit) VALUES (?, ?, ?, 0, ?)',
      )
      .run(b, x.svc.store.entity(emblem).id, 'emblem.png', 'Orrin');
    // Captions: art1's names its own artist; art2's names someone else.
    const block = (img: string) =>
      x.svc.db
        .prepare<[string], { uid: string; content: string }>(
          'SELECT uid, content FROM blocks WHERE instr(content, ?) > 0',
        )
        .get(`"image":"${img}"`)!;
    const cap = (img: string, alt: string) => {
      const b = block(img);
      x.svc.edit(WIKI, IMPORT, [
        { op: 'edit_block', block: b.uid, content: { ...JSON.parse(b.content), alt } },
      ]);
    };
    cap(art1, 'Court dress - lintree');
    cap(art2, 'Travelling - Orrin');
    return { block };
  };
  const findings = () =>
    x.svc.db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM findings WHERE state = 'open'").get()!.n;

  it('FB-148 the pass moves artists out of titles from evidence only', async () => {
    stage();
    const aliasesBefore = factsOf(art1, 'alias');
    const oldSlug = x.svc.store.entity(art1).slug;
    const open = findings();
    // Nothing becomes due for enrichment: the whole due index is the same after the pass.
    const due = async () => {
      await dueIndex(x.svc).drain();
      return x.svc.db.prepare('SELECT uid, state, reasons FROM enrichment_due ORDER BY uid').all();
    };
    await dueIndex(x.svc).rebuild();
    const dueBefore = await due();
    expect(dueBefore.length).toBeGreaterThan(0);

    const [report] = runUpgrades(x.svc, [IMAGE_ARTISTS_FROM_TITLES]);
    expect(report!.counts).toMatchObject({
      examined: 6,
      byAlias: 1,
      byHandle: 1,
      byOtherImage: 2,
      byBatchCredit: 1,
      noArtist: 1,
      titlesShortened: 4,
      titlesNumbered: 2,
      captionsShortened: 1,
      fieldsAdded: 3,
    });
    expect(report!.counts.revisions).toHaveLength(1);
    // a. from the file name alias, in the title's spelling; c. established by a. on another image; b. a handle.
    // The two that would both be “Mira Solenne - Court Dress” are numbered in their present order (the Gallery's,
    // oldest first: the couple's image is the older).
    expect(x.svc.store.entity(couple).id).toBeLessThan(x.svc.store.entity(art1).id);
    expect([titleOf(art1), factsOf(art1, 'artist')]).toEqual([
      'Mira Solenne - Court Dress - 02',
      ['lintree'],
    ]);
    expect([titleOf(couple), factsOf(couple, 'artist')]).toEqual([
      'Mira Solenne - Court Dress - 01',
      ['Lintree'],
    ]);
    expect([titleOf(art2), factsOf(art2, 'artist')]).toEqual([
      'Mira Solenne - Base - Bust Portrait',
      ['Tam (pixiv12345678)'],
    ]);
    expect([titleOf(TRAVELLING), factsOf(TRAVELLING, 'artist')]).toEqual([
      'Mira Solenne - Travelling',
      ['Tam (pixiv12345678)'],
    ]);
    // d. the batch's credit; a last part that is not an artist is left alone.
    expect([titleOf(emblem), factsOf(emblem, 'artist')]).toEqual(['Unused emblem', ['Orrin']]);
    expect([titleOf(core), factsOf(core, 'artist')]).toEqual(['Mehrana - Consort Attire', []]);
    // No alias for a title shortened only by its artist and fingerprint; the file's name stays one; old addresses lead
    // to the image.
    expect(factsOf(art1, 'alias')).toEqual(aliasesBefore);
    expect(x.svc.store.entityByAddress(x.svc.wiki(WIKI).id, oldSlug)?.uid).toBe(art1);
    // One revision by the bridge: nothing due, no finding raised.
    const rev = x.svc.db
      .prepare<[], { author: string }>('SELECT author FROM revisions ORDER BY id DESC LIMIT 1')
      .get()!;
    expect(rev.author).toBe(ARTISTS_PASS_AUTHOR);
    expect(await due()).toEqual(dueBefore);
    expect(findings()).toBe(open);

    // Running it again changes nothing.
    const again = IMAGE_ARTISTS_FROM_TITLES.run(x.svc, {});
    expect(again).toMatchObject({ titlesShortened: 0, fieldsAdded: 0, revisions: [] });

    // Revert puts every title back and takes the artists away.
    x.svc.revert(WIKI, (report!.counts.revisions as readonly string[])[0]!, OWNER);
    expect(titleOf(art1)).toBe('Mira Solenne - Court Dress - lintree (d0a5be41)');
    expect(titleOf(couple)).toBe('Mira Solenne - Court Dress - Lintree');
    expect(factsOf(art2, 'artist')).toEqual([]);
  });

  it('FB-148 a caption loses only its own image’s artist', () => {
    const { block } = stage();
    runUpgrades(x.svc, [IMAGE_ARTISTS_FROM_TITLES]);
    expect(JSON.parse(block(art1).content).alt).toBe('Court dress');
    expect(JSON.parse(block(art2).content).alt).toBe('Travelling - Orrin');
  });

  it('FB-148 the pass leaves a wiki alone whose image type already has a credit field of another shape', () => {
    stage();
    const w = x.svc.wiki(WIKI).id;
    const withArtist = (artist: Record<string, unknown>) => {
      const def = x.svc.store.typeDef(w, 'image')!;
      x.svc.store.defineType(
        w,
        'image',
        { ...def, fields: [...def.fields.filter((f) => f.key !== 'artist'), artist] },
        true,
      );
    };
    // An entity-valued `artist` of the owner's: start-up does not throw, nothing changes, the clash is reported.
    withArtist({ key: 'artist', label: 'Artist', value: 'entity' });
    const titles = () => [art1, art2, couple, core, emblem, TRAVELLING].map(titleOf);
    const before = titles();
    const revs = () => x.svc.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM revisions').get()!.n;
    const revsBefore = revs();
    let report: ReturnType<typeof runUpgrades>;
    expect(() => (report = runUpgrades(x.svc, [IMAGE_ARTISTS_FROM_TITLES]))).not.toThrow();
    expect(report![0]!.counts).toMatchObject({
      fieldClash: 1,
      fieldClashes: ['arkona: image.artist is entity-valued'],
      fieldsAdded: 0,
      titlesShortened: 0,
      captionsShortened: 0,
      revisions: [],
    });
    expect(titles()).toEqual(before);
    expect(revs()).toBe(revsBefore);
    const keys = () => x.svc.store.typeDef(w, 'image')!.fields.map((f) => f.key);
    expect(keys()).not.toContain('source');
    expect(keys()).not.toContain('credit_note');
    expect(x.svc.store.typeDef(w, 'image')!.fields.find((f) => f.key === 'artist')!.value).toBe('entity');

    // A text, undated, many-valued `artist` of the owner's is used as is: the other two are added, nothing else.
    withArtist({ key: 'artist', label: 'Artist (owner)', value: 'text' });
    const again = IMAGE_ARTISTS_FROM_TITLES.run(x.svc, {});
    expect(again).toMatchObject({ fieldClash: 0, fieldClashes: [], fieldsAdded: 2, byHandle: 1 });
    expect(x.svc.store.typeDef(w, 'image')!.fields.find((f) => f.key === 'artist')).toEqual({
      key: 'artist',
      label: 'Artist (owner)',
      value: 'text',
    });
    expect([titleOf(art2), factsOf(art2, 'artist')]).toEqual([
      'Mira Solenne - Base - Bust Portrait',
      ['Tam (pixiv12345678)'],
    ]);
  });

  it('FB-148 the pass never takes a depicted name for an artist', () => {
    stage();
    // A character called Tam, depicted by “Court Dress - Tam”; “Tam (pixiv12345678)” is established on art2.
    const r = x.svc.edit(WIKI, IMPORT, [
      {
        op: 'create_entity',
        ref: '$c',
        type: x.svc.store.entity(tarek).type_key,
        name: 'Tam',
        distinct: true,
      },
      { op: 'create_entity', ref: '$i', type: 'image', name: 'Court Dress - Tam', distinct: true },
      { op: 'set_fact', subject: '$i', property: 'depicts', value: { entity: '$c' } },
    ]);
    const tamImage = x.svc.db
      .prepare<[], { uid: string }>(
        "SELECT uid FROM entities WHERE type_key = 'image' AND display_name = 'Court Dress - Tam'",
      )
      .get()!.uid;
    expect(r.revision).toBeTruthy();
    const [report] = runUpgrades(x.svc, [IMAGE_ARTISTS_FROM_TITLES]);
    expect([titleOf(tamImage), factsOf(tamImage, 'artist')]).toEqual(['Court Dress - Tam', []]);
    // Counted with those left alone; the other images are as before (TRAVELLING's bare “Tam” depicts no Tam).
    expect(report!.counts).toMatchObject({ examined: 7, noArtist: 2, byOtherImage: 2 });
    expect([titleOf(TRAVELLING), factsOf(TRAVELLING, 'artist')]).toEqual([
      'Mira Solenne - Travelling',
      ['Tam (pixiv12345678)'],
    ]);

    // The depicted name stops only c. and d.'s trim: the batch's credit is evidence of its own, and still gives the
    // artist, with the title as it was.
    const LINTREE = 'e_fb148tamcd000000';
    const BY_TAM = 'e_fb148tamcr000000';
    const tam = x.svc.db
      .prepare<[], { uid: string }>(
        "SELECT uid FROM entities WHERE type_key <> 'image' AND display_name = 'Tam'",
      )
      .get()!.uid;
    x.svc.edit(WIKI, IMPORT, [
      {
        op: 'create_entity',
        ref: '$l',
        type: 'image',
        name: 'Court Dress - Tam',
        uid: LINTREE,
        distinct: true,
      },
      { op: 'set_fact', subject: '$l', property: 'depicts', value: { entity: tam } },
      {
        op: 'create_entity',
        ref: '$t',
        type: 'image',
        name: 'Riding Dress - Tam',
        uid: BY_TAM,
        distinct: true,
      },
      { op: 'set_fact', subject: '$t', property: 'depicts', value: { entity: tam } },
    ]);
    const batch = x.svc.db
      .prepare<[], { id: number }>("SELECT id FROM image_batches WHERE uid = 'ib_fb148fb148fb1481'")
      .get()!.id;
    const item = x.svc.db.prepare(
      'INSERT INTO image_batch_items (batch_id, image_id, file_name, held, credit) VALUES (?, ?, ?, 0, ?)',
    );
    item.run(batch, x.svc.store.entity(LINTREE).id, 'court-dress-tam.png', 'lintree');
    item.run(batch, x.svc.store.entity(BY_TAM).id, 'riding-dress-tam.png', 'Tam');
    const later = IMAGE_ARTISTS_FROM_TITLES.run(x.svc, {});
    expect(later).toMatchObject({ byBatchCredit: 2, titlesShortened: 0 });
    expect([titleOf(LINTREE), factsOf(LINTREE, 'artist')]).toEqual(['Court Dress - Tam', ['lintree']]);
    expect([titleOf(BY_TAM), factsOf(BY_TAM, 'artist')]).toEqual(['Riding Dress - Tam', ['Tam']]);
    expect([titleOf(tamImage), factsOf(tamImage, 'artist')]).toEqual(['Court Dress - Tam', []]);
  });

  it('FB-148 the title rule compares whole parts, never a bare “by”', () => {
    expect(artistInTitle('Portrait by Moonlight')).toBeNull();
    expect(artistInTitle('Tam at the Gate', { wiki: ['Tam'] })).toBeNull();
    expect(artistInTitle('Court Dress - Tam', { wiki: ['tam'] })).toMatchObject({
      kind: 'artist',
      title: 'Court Dress',
    });
    expect(
      artistInTitle('Tarek Voss - Court', { wiki: ['Tarek Voss'], depicted: ['Tarek Voss'] }),
    ).toBeNull();
  });
});
