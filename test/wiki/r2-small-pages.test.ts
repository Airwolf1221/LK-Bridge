/**
 * R2.2 (ADR 0152, parts 6 and 7) on the server: small pages and what lists and previews show.
 *
 * - Each generated tab shows only when it holds something: Gallery (an image depicts it), Relationships (one holds at
 *   the date), Lived timeline (an event it took part in, or a birth, death or date), Unresolved (a point or an open
 *   question about it), Mentioned in (a passage elsewhere names it). Ahd al-Shuala, a stub with nothing, has none.
 * - The page's descriptions: the person's, with the open life's after it; each there without words (to add one).
 * - An entity with a description is no longer a stub (a life's own counts too).
 * - The reader's search, Browse, a collection's members and a type's list carry the description, short; a
 *   description's passage found by search opens its entity's page.
 * - A link's preview: name, type, span (one life's: DASH-7), portrait thumbnail and description (a life without one: its person's).
 * - The owner's “Add a description”: made once as a revision (Revert undoes it), then found again, never twice.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { newDescription } from '../../src/wiki/owner-pages.js';
import { browse, entityPage, headerAt, linkPreview, readDate, search } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { addAhdAlShuala, buildReaderWorld, type ReaderWorld } from './reader-world.js';

const W = 'arkona';
const OWNER = { author: 'owner' };
const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });

let svc: WikiService;
let x: ReaderWorld;
let ahd: string;
beforeEach(() => {
  let now = Date.UTC(2026, 11, 18);
  svc = WikiService.open(':memory:', {
    now: () => (now += 1000),
    random: seededRandom(22),
    liveChecks: true,
  });
  x = buildReaderWorld(svc, W);
  ahd = addAhdAlShuala(svc, W);
});

const present = () => readDate(svc, W, undefined);
const page = (ref: string) => entityPage(svc, W, ref, present(), { onPerson: true });
const tabs = (ref: string) => page(ref).generated.map((g) => g.label);
const describe1 = (entity: string, text: string) =>
  svc.edit(W, OWNER, [
    { op: 'create_document', ref: '$d', entity, name: 'Description', description: true },
    { op: 'insert_block', document: '$d', content: p(t(text)) },
  ]);

describe('the generated tabs', () => {
  it('none for Ahd al-Shuala, a stub with nothing', () => {
    const pg = page(ahd);
    expect(pg.generated).toEqual([]);
    expect(pg.documents).toEqual([]);
    expect(pg.stub).toBe(true);
  });

  it('each shows once it holds something', () => {
    // Gallery: an image depicts it.
    svc.edit(W, OWNER, [
      { op: 'create_entity', ref: '$i', type: 'image', name: 'Ahd al-Shuala - Torches' },
      { op: 'link', from: '$i', property: 'depicts', to: ahd },
    ]);
    expect(tabs(ahd)).toEqual(['Gallery']);
    svc.edit(W, OWNER, [{ op: 'link', from: ahd, property: 'participant', to: x.tarek, role: 'celebrant' }]);
    // Tarek takes part in it: his Lived timeline holds it (he had one already, from the battle).
    expect(tabs(x.tarek)).toContain('Lived timeline');
    // Unresolved: a point about it.
    svc.edit(W, OWNER, [{ op: 'record_point', entity: ahd, text: 'Which spring it is renewed in.' }]);
    expect(tabs(ahd)).toContain('Unresolved');
    // Mentioned in: a passage elsewhere names it.
    svc.edit(W, OWNER, [
      {
        op: 'insert_block',
        document: x.personality,
        content: p(t('She keeps '), { type: 'mention', entity: ahd, words: 'Ahd al-Shuala' }, t('.')),
      },
    ]);
    expect(tabs(ahd)).toEqual(['Gallery', 'Unresolved', 'Mentioned in']);
  });

  it('Lived timeline for an event it took part in; Relationships only when one holds at the date', () => {
    expect(tabs(x.tarek)).toEqual(expect.arrayContaining(['Relationships', 'Lived timeline']));
    expect(tabs(x.ashar)).not.toContain('Lived timeline');
    expect(tabs(x.ashar)).not.toContain('Relationships');
  });
});

describe('descriptions on the page', () => {
  it('the person’s, then the open life’s; each there without words; a description ends a stub', () => {
    const pg = page(x.mehrana);
    expect(pg.descriptions.map((d) => [d.entity, Boolean(d.life), d.document, d.text])).toEqual([
      [x.mehrana, false, null, ''],
      [pg.openLife!.uid, true, null, ''],
    ]);
    describe1(x.mehrana, 'A sovereign of Ashar who lived twice.');
    describe1(pg.openLife!.uid, 'Her second life, as a djinn.');
    const again = page(x.mehrana);
    expect(again.descriptions.map((d) => d.text)).toEqual([
      'A sovereign of Ashar who lived twice.',
      'Her second life, as a djinn.',
    ]);
    expect(again.descriptions[0]!.document).toMatch(/^d_/);

    expect(page(ahd).stub).toBe(true);
    describe1(ahd, 'A covenant renewed each spring with torches.');
    expect(page(ahd).stub).toBe(false);
  });

  it('the owner’s “Add a description” makes one once, as a revision, then finds it', () => {
    const made = newDescription(svc, W, { entity: ahd });
    expect(made.made).toBe(true);
    expect(made.message).toMatch(/Revert on Wiki review undoes it/);
    const found = newDescription(svc, W, { entity: ahd });
    expect(found).toEqual({ document: made.document, made: false });
    expect(page(ahd).descriptions[0]!.document).toBe(made.document);
    // Empty, it is still a stub and the page has no words to show.
    expect(page(ahd).stub).toBe(true);
    expect(page(ahd).descriptions[0]!.text).toBe('');
    svc.revert(W, made.revision!, OWNER);
    expect(page(ahd).descriptions[0]!.document).toBeNull();
  });
});

describe('description lines and the preview', () => {
  beforeEach(() => {
    describe1(
      x.tarek,
      'Tarek Voss is a duellist of the Ashari court. He fought Mehrana at Red Ford and lived to tell of it. In later years he taught the sword at the palace, where his pupils numbered in the dozens and his temper was remembered longer than his lessons.',
    );
  });

  it('search, Browse, a collection’s member and a type’s list carry it, short', () => {
    const s = search(svc, W, 'Tarek');
    expect(s.names.find((n) => n.uid === x.tarek)).toMatchObject({
      description:
        'Tarek Voss is a duellist of the Ashari court. He fought Mehrana at Red Ford and lived to tell of it.',
    });
    const b = browse(svc, W, present(), { type: 'character' });
    expect(b.entities.find((e) => e.uid === x.tarek)?.description).toMatch(/^Tarek Voss is a duellist/);
    expect(b.entities.find((e) => e.uid === x.mehrana)).not.toHaveProperty('description');
    expect(headerAt(svc, W, x.tarek, present()).description).toMatch(/^Tarek Voss is a duellist/);
    expect(svc.listOfType(W, 'character').entities.find((e) => e.uid === x.tarek)?.description).toMatch(
      /lived to tell of it\.$/,
    );
  });

  it('a description’s passage found by search opens its entity’s page', () => {
    const s = search(svc, W, 'duellist');
    const hit = s.passages.find((h) => h.entity === x.tarek);
    expect(hit?.href).toMatch(new RegExp(`^/ui/w/tarek-voss#b_`));
  });

  it('a link’s preview: name, type, span (the open life’s, DASH-7), portrait and description', () => {
    const t1 = linkPreview(svc, W, x.tarek, present());
    expect(t1).toMatchObject({ uid: x.tarek, name: 'Tarek Voss', type: 'character', portrait: null });
    expect(t1.description).toMatch(/^Tarek Voss is a duellist/);
    const m = linkPreview(svc, W, x.mehrana, present());
    // DASH-7: the life open at the date (her second), not her first birth and death across both lives.
    expect(m.span).toBe('second life, born 5A 906');
    expect(m.portrait?.src).toMatch(/^\/wiki-images\/.*320/);
    expect(m.description).toBeNull();
    const cor = linkPreview(svc, W, x.coronation, present());
    expect(cor.span).toBe('5A 890');
  });
});
