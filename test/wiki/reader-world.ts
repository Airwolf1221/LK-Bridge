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
import { textDate } from '../../src/wiki/written-dates.js';
import { IMPORT_TYPES } from '../../src/wiki/types.js';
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

export interface ManyDocuments {
  /** Mehrana's documents by name, the LegendKeeper index included. */
  readonly documents: readonly { uid: string; name: string; scope: string[] }[];
  readonly index: string;
  readonly order: string;
}

/**
 * W4a.1: the owner's first look at the live wiki, in miniature: Mehrana with about twenty documents (long names, long
 * scopes, one named "Index" made first of the extras, from a LegendKeeper [INDEX] page as the import records it), and
 * facts imported without dates, as the import writes them: an unknown start "by the present" and the note "imported
 * without dates". Added on top of `buildReaderWorld`, so the cases that world serves are unchanged.
 */
export function addManyDocuments(svc: WikiService, slug: string, x: ReaderWorld): ManyDocuments {
  const cal = svc.calendar(slug);
  const author = { author: 'importer' };
  const present = svc.present(slug)!.date;
  const undated = { start: { kind: 'unknown', by: present } as DateSpec, note: 'imported without dates' };
  const d = (text: string): DateSpec => {
    const r = textDate(cal, text);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
  void d;
  const topics = [
    'Childhood in Ashar City',
    'The crossing of the Salahad',
    'Rivalry with Tarek Voss',
    'Court of the Kingdom of Ashar',
    'The first death',
    'The second birth',
    'Habits and manners',
    'Clothing and aesthetics',
    'Magic and its price',
    'Friends and rivals',
    'The Battle of Red Ford',
    'Letters and testimony',
    'Rumours and misattributions',
    'Appearance across both lives',
    'Voice and speech',
    'Household and servants',
    'Later years',
  ];
  const scopeOf = (i: number) => [
    i % 2
      ? 'Both lives, drawn from the Chronicle of the Salahad, the court records of Ashar and three later retellings'
      : 'Her second life only, as the court of the Kingdom of Ashar remembered it after the Twice-Born settlement',
  ];
  const ops: unknown[] = [
    { op: 'create_entity', ref: '$order', type: 'polity', name: 'Order of the Veil' },
    { op: 'create_document', ref: '$index', entity: x.mehrana, name: 'Index', scope: [] },
    ...topics.map((t, i) => ({
      op: 'create_document',
      ref: `$d${i}`,
      entity: x.mehrana,
      name: `Mehrana al-Khalid: ${t}`,
      scope: scopeOf(i),
    })),
    { op: 'set_fact', subject: x.life2, property: 'member_of', value: { entity: '$order' }, ...undated },
    {
      op: 'set_fact',
      subject: x.relationship,
      property: 'phase',
      value: { text: 'Reconciled' },
      ...undated,
    },
  ];
  const a = svc.edit(slug, author, ops).refs;
  svc.edit(slug, author, [
    {
      op: 'insert_block',
      document: a.$index!,
      content: p(t('Routing for the old repository: Biography, Personality and the rest.')),
    },
    ...topics.map((topic, i) => ({
      op: 'insert_block' as const,
      document: a[`$d${i}`]!,
      content: p(t(`${topic}: one paragraph, so the tab is not empty.`)),
    })),
  ] as Parameters<WikiService['edit']>[2]);
  // The import's record of the page a document came from: an [INDEX] page's document is routing.
  const w = svc.wiki(slug);
  svc.db
    .prepare(
      'INSERT INTO import_documents (wiki_id, document_uid, page_id, routing) VALUES (?, ?, ?, 1) ON CONFLICT DO UPDATE SET routing = 1',
    )
    .run(w.id, a.$index!, 'page-index-mehrana');
  for (const doc of [x.biography, x.personality, ...topics.map((_, i) => a[`$d${i}`]!)])
    svc.db
      .prepare(
        'INSERT INTO import_documents (wiki_id, document_uid, page_id, routing) VALUES (?, ?, ?, 0) ON CONFLICT DO NOTHING',
      )
      .run(w.id, doc, `page-${doc}`);
  return {
    documents: svc.entity(slug, x.mehrana).documents.map((e) => ({
      uid: e.uid,
      name: e.name,
      scope: [...e.scope],
    })),
    index: a.$index!,
    order: a.$order!,
  };
}

export interface LongDocument {
  readonly document: string;
  readonly name: string;
  /** Its passages in order (headings included), and the last passage of all. */
  readonly blocks: readonly string[];
  readonly last: string;
}

/**
 * W4c.4 (ADR 0125): the world's largest document, for the editor's panels deep in a long page: “A history of Arka”,
 * eight sections (h2), each with a subsection (h3), 112 passages in all, every one long enough to wrap.
 */
export function addLongDocument(svc: WikiService, slug: string, x: ReaderWorld): LongDocument {
  const author = { author: 'importer' };
  const name = 'A history of Arka';
  const made = svc.edit(slug, author, [
    {
      op: 'create_document',
      ref: '$doc',
      entity: x.arka,
      name,
      scope: ['The whole of Arka, from the first settlements'],
    },
  ]).refs;
  const document = made.$doc!;
  const eras = [
    'The first settlements',
    'The river kingdoms',
    'The coming of the desert',
    'The founding of Ashar',
    'The years of rivalry',
    'The Battle of Red Ford',
    'The Twice-Born settlement',
    'Arka in the present',
  ];
  const ops: unknown[] = [];
  let prev: string | null = null;
  let n = 0;
  const add = (content: BlockContent) => {
    const ref = `$b${n++}`;
    ops.push({ op: 'insert_block', ref, document, ...(prev ? { after: prev } : {}), content });
    prev = ref;
  };
  eras.forEach((era, i) => {
    add({ type: 'heading', level: 2, content: [t(era)] });
    for (let k = 0; k < 6; k++)
      add(
        p(
          t(
            `${era}, passage ${k + 1}. The chroniclers of the Salahad wrote at length of this age, and the court of Ashar kept its own account of the same years, which agrees with theirs in the main and differs in the names it gives to the towns along the river.`,
          ),
        ),
      );
    add({ type: 'heading', level: 3, content: [t(`What the later retellings add (${i + 1})`)] });
    for (let k = 0; k < 6; k++)
      add(
        p(
          t(
            `A later retelling, passage ${k + 1}: it adds a festival, a quarrel over water rights and a marriage between two houses, none of which the older chronicles mention, and it moves the whole story a generation earlier.`,
          ),
        ),
      );
  });
  const refs = svc.edit(slug, author, ops).refs;
  const blocks = Array.from({ length: n }, (_, i) => refs[`$b${i}`]!);
  return { document, name, blocks, last: blocks[blocks.length - 1]! };
}

/**
 * R1.1 (ADR 0151): a document the size of Arkona's largest (about 150,000 characters of text), for the reader's cached
 * switch budget and its contents: “The annals of Arka”, parts (h2), each with three chapters (h3) and, in its first
 * chapter, a note (h4: the contents' third level), every passage about 650 characters. Each part's heading is “Part n:
 * …”.
 */
export function addLargeDocument(
  svc: WikiService,
  slug: string,
  x: ReaderWorld,
  chars = 150_000,
): LongDocument & { chars: number } {
  const author = { author: 'importer' };
  const name = 'The annals of Arka';
  const document = svc.edit(slug, author, [
    { op: 'create_document', ref: '$doc', entity: x.arka, name, scope: ['Arka year by year'] },
  ]).refs.$doc!;
  const passage = (part: number, chapter: number, k: number) =>
    `Part ${part}, chapter ${chapter}, passage ${k}. The annalists of Arka set down each year in the same order: the ` +
    'flood and the harvest first, then the deaths of those who held office, then the embassies that came up the ' +
    'river and what they asked for, and last the portents, which they recorded without comment. Where two annals ' +
    'disagree, the later copyist wrote both readings in the margin and chose neither, so that a reader of the ' +
    'whole has to weigh them as the copyist would not. This passage is one such year, told at the length the ' +
    'annalists thought it deserved, with the names of the towns as they were then.';
  const ops: unknown[] = [];
  let prev: string | null = null;
  let n = 0;
  let total = 0;
  const add = (content: BlockContent, text: string) => {
    const ref = `$b${n++}`;
    ops.push({ op: 'insert_block', ref, document, ...(prev ? { after: prev } : {}), content });
    prev = ref;
    total += text.length;
  };
  for (let part = 1; total < chars; part++) {
    const h = `Part ${part}: the years of the ${['river', 'desert', 'court', 'harbour'][part % 4]!}`;
    add({ type: 'heading', level: 2, content: [t(h)] }, h);
    for (let chapter = 1; chapter <= 3 && total < chars; chapter++) {
      const c = `Chapter ${part}.${chapter}`;
      add({ type: 'heading', level: 3, content: [t(c)] }, c);
      for (let k = 1; k <= 6 && total < chars; k++) {
        if (chapter === 1 && k === 4) {
          const note = `A note on part ${part}`;
          add({ type: 'heading', level: 4, content: [t(note)] }, note);
        }
        const text = passage(part, chapter, k);
        add(p(t(text)), text);
      }
    }
  }
  const refs = svc.edit(slug, author, ops).refs;
  const blocks = Array.from({ length: n }, (_, i) => refs[`$b${i}`]!);
  return { document, name, blocks, last: blocks[blocks.length - 1]!, chars: total };
}

/**
 * W4g.2 (ADR 0138): Yue Bailu (e_w3zwka8sn643g8s6 on Arkona) as the live wiki holds her, added to a reader world: a
 * person with two lives, Tamamo-no-Mae and Yue Bailu, whose names are held several times over (by the person, by each
 * life, in two cases), so the reader's “Also, at this date” once listed each copy. Returns the person's uid.
 */
export function buildYueBailu(svc: WikiService, slug: string): string {
  const cal = (text: string): DateSpec => {
    const r = textDate(svc.calendar(slug), text);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
  const r = svc.edit(slug, { author: 'importer' }, [
    { op: 'create_entity', ref: '$p', type: 'character', name: 'Yue Bailu', firstLife: '$fox' },
    { op: 'create_entity', ref: '$yue', type: 'incarnation', person: '$p', name: 'Yue Bailu' },
    { op: 'set_fact', subject: '$p', property: 'name', value: { text: 'Tamamo-no-Mae' }, end: cal('5A 700') },
    { op: 'set_fact', subject: '$p', property: 'name', value: { text: 'Tamamo-no-Mae' } },
    { op: 'set_fact', subject: '$fox', property: 'name', value: { text: 'Tamamo-no-Mae' } },
    { op: 'set_fact', subject: '$fox', property: 'name', value: { text: 'tamamo-no-mae' } },
    { op: 'set_fact', subject: '$yue', property: 'name', value: { text: 'Yue Bailu' } },
    { op: 'set_fact', subject: '$yue', property: 'name', value: { text: 'Lady Bailu' } },
    { op: 'set_fact', subject: '$fox', property: 'name', value: { text: 'Lady Bailu' } },
    { op: 'set_fact', subject: '$p', property: 'alias', value: { text: 'Tamamo-no-Mae' } },
    { op: 'set_fact', subject: '$p', property: 'alias', value: { text: 'The Nine-Tailed' } },
  ]).refs;
  return r.$p!;
}

/**
 * R2.2 (ADR 0152): Ahd al-Shuala, a ceremony as the owner found it (the brief's screenshot): a stub with no document,
 * no fact but its name, no image, no relationship, no point or question, and named in no passage. Before R2.2 its page
 * said it was a stub and showed five empty tabs and “+ New document”; now it shows its header alone, with “Add a
 * description” for the owner, and Add carries “An image” and “A document”. Added on top of `buildReaderWorld`.
 */
export function addAhdAlShuala(svc: WikiService, slug: string): string {
  const r = svc.edit(slug, { author: 'importer' }, [
    { op: 'create_entity', ref: '$ahd', type: 'event', name: 'Ahd al-Shuala' },
  ]);
  return r.refs.$ahd!;
}
