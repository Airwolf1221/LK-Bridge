/**
 * W4a (ADR 0119): a small world for the reading view's tests (unit, contract and e2e), written by hand so every case
 * the reader shows is in it:
 *
 * - Mehrana al-Khalid, a person with two lives: the first (born 5A 880, died 5A 905, human, Mehrani, surname al-Khalid),
 *   the second (born 5A 906, living, a djinn by deduction, a mononym, member of the Kingdom of Ashar from 5A 912).
 *   Renamed “Mehrana the Twice-Born” from 5A 920, so a reader at 5A 910 sees her earlier name. Two documents, one with
 *   every kind of passage the reader must show (a mention of Tarek, a fact reference, a table, an image).
 * - Tarek Voss, a stub (no documents), mentioned in Mehrana's biography.
 * - Places: Ashar City within the Salahad Desert within Arka. A duplicate, “Salahad Wastes”, merged into the desert.
 * - A relationship of Mehrana and Tarek with two phases (rivals 5A 900 to 5A 915, then allies).
 * - Events: the Coronation of Ashar (5A 890, Mehrana's first life) and the Battle of Red Ford (Isar 5A 910, her second).
 * - An open question about Mehrana; a free tag; a typed link; an approved reference portrait; a wiki-level guide.
 *
 * The present is 5A 931. Nothing here touches a live system.
 */
import { textDate } from '../../src/wiki/import/dates.js';
import { IMPORT_TYPES } from '../../src/wiki/import/mapping.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import type { WikiService } from '../../src/wiki/service.js';
import { ARKONA_CALENDAR } from './helpers.js';

export const PORTRAIT_SHA = '5e'.repeat(32);

export interface ReaderWorld {
  readonly mehrana: string;
  readonly life1: string;
  readonly life2: string;
  readonly tarek: string;
  readonly ashar: string;
  readonly city: string;
  readonly desert: string;
  readonly arka: string;
  readonly wastes: string;
  readonly relationship: string;
  readonly battle: string;
  readonly coronation: string;
  readonly biography: string;
  readonly personality: string;
  readonly guide: string;
  readonly species2: string;
  readonly question: string;
  readonly portrait: string;
  /** Blocks of the biography: the paragraph that mentions Tarek, and the one with the fact. */
  readonly mentionBlock: string;
  readonly factBlock: string;
}

const t = (text: string, extra: { marks?: ('bold' | 'italic')[]; href?: string } = {}): Inline => ({
  type: 'text',
  text,
  ...extra,
});
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });

export function buildReaderWorld(
  svc: WikiService,
  slug: string,
  o: { create?: boolean; portraitSha?: string } = {},
): ReaderWorld {
  const sha = o.portraitSha ?? PORTRAIT_SHA;
  if (o.create !== false) svc.createWiki(slug, 'Arkona', ARKONA_CALENDAR);
  for (const [key, def] of Object.entries(IMPORT_TYPES)) svc.defineType(slug, key, def, { approved: true });
  const cal = svc.calendar(slug);
  const d = (text: string): DateSpec => {
    const r = textDate(cal, text);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
  svc.setPresent(slug, d('5A 931') as Parameters<WikiService['setPresent']>[1]);
  const author = { author: 'importer' };

  const a = svc.edit(slug, author, [
    { op: 'create_entity', ref: '$arka', type: 'place', name: 'Arka' },
    { op: 'create_entity', ref: '$desert', type: 'place', name: 'Salahad Desert' },
    { op: 'create_entity', ref: '$wastes', type: 'place', name: 'Salahad Wastes' },
    { op: 'create_entity', ref: '$city', type: 'place', name: 'Ashar City' },
    { op: 'link', from: '$desert', property: 'contained_in', to: '$arka' },
    { op: 'link', from: '$city', property: 'contained_in', to: '$desert' },
    { op: 'create_entity', ref: '$ashar', type: 'polity', name: 'Kingdom of Ashar' },
    {
      op: 'create_entity',
      ref: '$m',
      type: 'character',
      name: 'Mehrana al-Khalid',
      firstLife: '$m1',
    },
    { op: 'create_entity', ref: '$m2', type: 'incarnation', person: '$m', name: 'Mehrana' },
    { op: 'set_fact', subject: '$m1', property: 'born', value: { date: d('5A 880') } },
    { op: 'set_fact', subject: '$m1', property: 'died', value: { date: d('5A 905') } },
    { op: 'set_fact', ref: '$sp1', subject: '$m1', property: 'species', value: { text: 'Human' } },
    { op: 'set_fact', subject: '$m1', property: 'culture', value: { text: 'Mehrani' } },
    { op: 'set_fact', subject: '$m1', property: 'surname', value: { text: 'al-Khalid' } },
    { op: 'set_fact', subject: '$m2', property: 'born', value: { date: d('5A 906') } },
    { op: 'set_fact', subject: '$m2', property: 'culture', value: { text: 'Mehrani' } },
    {
      op: 'set_fact',
      subject: '$m2',
      property: 'surname',
      value: { text: 'no surname (mononym)' },
      note: 'Known by one name (imported)',
    },
    {
      op: 'set_fact',
      ref: '$sp2',
      subject: '$m2',
      property: 'species',
      value: { text: 'Djinn' },
      status: 'deduction',
      sources: ['$sp1'],
    },
    { op: 'link', from: '$m2', property: 'member_of', to: '$ashar', start: d('5A 912') },
    { op: 'create_entity', ref: '$tarek', type: 'character', name: 'Tarek Voss', firstLife: '$t1' },
    { op: 'set_fact', subject: '$t1', property: 'species', value: { text: 'Human' } },
    { op: 'create_entity', ref: '$rel', type: 'relationship', name: 'Mehrana al-Khalid & Tarek Voss' },
    { op: 'link', from: '$rel', property: 'participant', to: '$m', role: 'rival' },
    { op: 'link', from: '$rel', property: 'participant', to: '$tarek', role: 'rival' },
    {
      op: 'set_fact',
      subject: '$rel',
      property: 'phase',
      value: { text: 'Rivals' },
      start: d('5A 900'),
      end: d('5A 915'),
    },
    { op: 'set_fact', subject: '$rel', property: 'phase', value: { text: 'Allies' }, start: d('5A 915') },
    { op: 'create_entity', ref: '$cor', type: 'event', name: 'Coronation of Ashar' },
    { op: 'set_fact', subject: '$cor', property: 'date', value: { date: d('5A 890') } },
    { op: 'link', from: '$cor', property: 'participant', to: '$m1', role: 'witness' },
    { op: 'create_entity', ref: '$battle', type: 'event', name: 'Battle of Red Ford' },
    { op: 'set_fact', subject: '$battle', property: 'date', value: { date: d('Isar 5A 910') } },
    { op: 'link', from: '$battle', property: 'participant', to: '$m2', role: 'commander' },
    { op: 'link', from: '$battle', property: 'participant', to: '$tarek', role: 'duellist' },
    { op: 'create_entity', ref: '$img', type: 'image', name: 'Mehrana - Portrait' },
    { op: 'link', from: '$img', property: 'depicts', to: '$m' },
    { op: 'set_fact', subject: '$img', property: 'authority', value: { enum: 'approved_reference' } },
    { op: 'create_document', ref: '$bio', entity: '$m', name: 'Biography', scope: ['Both lives'] },
    { op: 'create_document', ref: '$pers', entity: '$m', name: 'Personality', scope: ['Second life'] },
    { op: 'create_document', ref: '$guide', kind: 'guide', name: 'Reading Guide', folder: 'Guides' },
    { op: 'open_question', ref: '$q', text: 'Was Mehrana’s second life a djinn from birth?', items: ['$m'] },
  ]).refs;

  const b = svc.edit(slug, author, [
    {
      op: 'insert_block',
      document: a.$bio!,
      content: { type: 'heading', level: 2, content: [t('Early life')] },
    },
    {
      op: 'insert_block',
      ref: '$mention',
      document: a.$bio!,
      content: p(
        t('Mehrana was born in '),
        { type: 'mention', entity: a.$city!, words: 'Ashar City' },
        t(' and crossed the '),
        { type: 'mention', entity: a.$wastes!, words: 'Salahad Wastes' },
        t(' to duel '),
        { type: 'mention', entity: a.$tarek!, words: 'Tarek' },
        t('.'),
      ),
    },
    {
      op: 'insert_block',
      ref: '$fact',
      document: a.$bio!,
      content: p(t('In her second life she is '), { type: 'fact', fact: a.$sp2! }, t(', by most accounts.')),
    },
    {
      op: 'insert_block',
      document: a.$bio!,
      content: {
        type: 'table',
        headerRow: true,
        rows: [
          [[t('Life')], [t('Born')], [t('Died')], [t('Where')], [t('Notes')]],
          [[t('First')], [t('5A 880')], [t('5A 905')], [t('Ashar City')], [t('A long note '.repeat(8))]],
          [[t('Second')], [t('5A 906')], [t('—')], [t('The Salahad')], [t('Living')]],
        ],
      },
    },
    {
      op: 'insert_block',
      document: a.$bio!,
      content: {
        type: 'image',
        state: 'local',
        file: sha,
        image: a.$img!,
        title: 'Mehrana, as she is',
      },
    },
    {
      op: 'insert_block',
      document: a.$bio!,
      content: p(
        t('See the '),
        t('reading guide', { href: `wiki:document/${a.$guide!}` }),
        t(' and '),
        t('an outside page', { href: 'https://example.com/arkona' }),
        t('.'),
      ),
    },
    {
      op: 'insert_block',
      document: a.$pers!,
      content: p(t('She hums when thinking, '), t('always', { marks: ['italic'] }), t('.')),
    },
    { op: 'insert_block', document: a.$guide!, content: p(t('How to read the wiki.')) },
  ]).refs;

  // The merge and the rename come after the prose, as they would in life.
  svc.edit(slug, { author: 'owner' }, [{ op: 'merge_entities', from: a.$wastes!, into: a.$desert! }]);
  svc.edit(slug, { author: 'owner' }, [
    { op: 'rename_entity', entity: a.$m!, name: 'Mehrana the Twice-Born', start: d('5A 920') },
  ]);

  // Structure the import writes (no operation for them yet): a free tag, a typed link, the portrait's file.
  const w = svc.wiki(slug);
  const id = (uid: string) => svc.store.entity(uid).id;
  svc.db
    .prepare('INSERT INTO tags (wiki_id, entity_id, tag) VALUES (?, ?, ?)')
    .run(w.id, id(a.$m!), 'reincarnation');
  svc.db
    .prepare("INSERT INTO links (wiki_id, from_entity, rel, to_entity) VALUES (?, ?, 'related', ?)")
    .run(w.id, id(a.$m!), id(a.$ashar!));
  svc.db
    .prepare(
      "INSERT OR IGNORE INTO image_files (sha256, bytes, width, height, mode, created_at) VALUES (?, 100, 64, 64, 'converted', 0)",
    )
    .run(sha);
  svc.db
    .prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)')
    .run(id(a.$img!), w.id, sha);

  return {
    mehrana: a.$m!,
    life1: a.$m1!,
    life2: a.$m2!,
    tarek: a.$tarek!,
    ashar: a.$ashar!,
    city: a.$city!,
    desert: a.$desert!,
    arka: a.$arka!,
    wastes: a.$wastes!,
    relationship: a.$rel!,
    battle: a.$battle!,
    coronation: a.$cor!,
    biography: a.$bio!,
    personality: a.$pers!,
    guide: a.$guide!,
    species2: a.$sp2!,
    question: a.$q!,
    portrait: a.$img!,
    mentionBlock: b.$mention!,
    factBlock: b.$fact!,
  };
}
