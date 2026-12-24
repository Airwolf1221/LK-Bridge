/**
 * W4a (ADR 0119): the reading view's data, as of a date (design topic 4 D). Every answer is assembled from the service's
 * own read methods (`entity`, `asOf`, `search`, `matches`, `whereabouts`, `links`, `tags`, `chronologyView`,
 * `wikiDocuments`) and a few read-only queries of its tables; nothing here writes.
 *
 * - `readDate`: the reader's one date, read in the world's calendar and said back as understood ("Isar 5A 910").
 * - `resolve`: what an address means: an entity by its address, a former address, a name it has had, or its uid; a
 *   folded, merged or deleted uid lands on its target, saying what happened.
 * - `entityPage`: the page's header, tabs and sidebar as of the date (its lives, the one the date falls in first). R1.1
 *   (ADR 0151): one page per person: with `onPerson`, a life's address opens its person's page on that life, and
 *   `life` chooses the open life (its documents, identity facts and sidebar entries).
 * - The generated tabs (`relationshipsTab`, `timelineTab`, `questionsTab`, `mentionsTab`), `search`, `browse`,
 *   `geography`.
 */
import { LifeSpans } from './checks/live.js';
import { junctions, lifeHasRelationship, relationshipDates } from './life-relationships.js';
import { hasLifeLines } from './life-tab.js';
import type { NameKind } from './name-kind.js';
import { OPEN_QUESTION } from './question-state.js';
import { eventSequence } from './sequence.js';
import { pronounForms, type PronounForms } from './pronouns.js';
import { describer, distinctNames, judge } from './asof.js';
import type { BlockContent } from './content.js';
import { runsOf } from './content.js';
import { isSpan, IMPORTED_WITHOUT_DATES, type DateSpec, type Range } from './dates.js';
import { portraitAt, type Moment } from './gallery.js';
import { slugify } from './ids.js';
import { imageUrlOf } from './images/store.js';
import { thumbUrlOf } from './images/thumbs.js';
import { writtenDateSpec } from './written-dates.js';
import { mapRow } from './maps/model.js';
import { readerHref, factStatus } from './render.js';
import { nameStanding, shortDescription, type FactAt, type WikiService } from './service.js';
import { DESCRIPTION_KIND, WikiError, type EntityRow, type FactRow } from './store.js';

// ------------------------------------------------------------------------------------------------ the date

export interface ReaderDate {
  /** What the reader understood, in the world's calendar ("Isar 5A 910"). */
  readonly text: string;
  readonly spec: DateSpec;
  /** It is the world's present (no date was asked for). */
  readonly present: boolean;
  /** The world's present, for the date control's default. */
  readonly presentText: string | null;
}

/** The reader's date: the one asked for, read in the world's calendar, or the world's present. */
export function readDate(svc: WikiService, slug: string, asked: string | undefined | null): ReaderDate {
  const present = svc.present(slug);
  const text = asked?.trim();
  if (!text) {
    if (!present)
      throw new WikiError('INVALID', 'This wiki has no present date set: name a date to read it as of.');
    return { text: present.text, spec: present.date, present: true, presentText: present.text };
  }
  // W4g (ADR 0136, FB-050): every form the wiki shows a date in reads back here too.
  const r = writtenDateSpec(svc.calendar(slug), text, null, { world: svc.wiki(slug).name });
  if ('why' in r)
    throw new WikiError(
      'INVALID',
      `I can’t read “${text}” as a date. Try a year such as “5A 910”, a month such as “Isar 5A 910”, or a day such as “Isar 3rd, 5A 910”. (${r.why})`,
    );
  const w = svc.wiki(slug);
  return {
    text: describer(svc.store, w.id).date(r.date),
    spec: r.date,
    present: false,
    presentText: present?.text ?? null,
  };
}

// ------------------------------------------------------------------------------------------------ addresses

export interface Arrival {
  readonly uid: string;
  /** R1.1 (ADR 0151): the address named this life of the person's page (the reader puts `?life=` in the address). */
  readonly life?: string;
  /** How the address reached it, when it was not its current address or uid. */
  readonly via?:
    | { readonly kind: 'former'; readonly words: string; readonly formerly: string }
    /** DASH-11: an old address no name it has had was made from (a corrected spelling): not a former name. */
    | { readonly kind: 'address'; readonly words: string; readonly from: string }
    | { readonly kind: 'folded' | 'merged' | 'deleted'; readonly words: string; readonly from: string };
}

/** Several entities a name means: the reader lists them to choose from. */
export class Ambiguous extends Error {
  constructor(
    readonly ref: string,
    readonly choices: readonly { uid: string; name: string; type: string; address: string; how: string }[],
  ) {
    super(`“${ref}” names ${choices.length} entities.`);
  }
}

const norm = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** What an address means. Throws NOT_FOUND (with what became of it, for a deleted uid) or `Ambiguous`. */
export function resolve(svc: WikiService, slug: string, ref: string): Arrival {
  const w = svc.wiki(slug);
  const r = ref.trim();
  if (/^e_[0-9a-z]{16}$/.test(r)) {
    let e: EntityRow;
    try {
      e = svc.store.entity(r);
    } catch {
      throw new WikiError('NOT_FOUND', `No entity ${r}.`);
    }
    if (e.wiki_id !== w.id) throw new WikiError('NOT_FOUND', `No entity ${r}.`);
    if (!e.deleted) return { uid: e.uid };
    const where = svc.whereabouts(slug, e.uid);
    if (where?.into)
      return { uid: where.into.uid, via: { kind: where.how, words: where.words, from: where.name } };
    throw new WikiError('NOT_FOUND', where?.words ?? `${e.display_name} (${e.uid}) has been deleted.`);
  }
  const at = svc.store.entityByAddress(w.id, r);
  if (at) {
    if (at.deleted) return resolve(svc, slug, at.uid);
    if (at.slug === r) return { uid: at.uid };
    const name = formerNameOf(svc, at, r);
    // DASH-11: after a correction (wiki_rename correction: true) the old words are no name it has had, so the old
    // address is only an address: say so, never “formerly”.
    if (name === null) return { uid: at.uid, via: { kind: 'address', words: ADDRESS_CHANGED, from: r } };
    return {
      uid: at.uid,
      via: { kind: 'former', formerly: name, words: `${at.display_name} was formerly ${name}.` },
    };
  }
  const found = svc.matches(slug, r).filter((m) => m.how !== 'also' && m.how !== 'qualified');
  const choices = found.length ? found : svc.matches(slug, r);
  if (choices.length === 0) throw new WikiError('NOT_FOUND', `No entity is or was called “${r}”.`);
  if (choices.length > 1) throw new Ambiguous(r, choices);
  const m = choices[0]!;
  if (m.how === 'former' && norm(m.name) !== norm(r)) {
    // W5a (ADR 0133, FB-001): a retrospective name was never lived under: “later known as”, never “formerly”.
    const e = svc.store.entity(m.uid);
    const standing = nameStanding(svc.db, e.id, r, e.display_name)?.standing;
    if (standing === 'retrospective')
      return { uid: m.uid, via: { kind: 'former', formerly: r, words: `${m.name} is later known as ${r}.` } };
    // W4f (ADR 0135, FB-028): a name with neither a date nor a place in the order of names.
    if (standing === 'aka')
      return { uid: m.uid, via: { kind: 'former', formerly: r, words: `${m.name} is also known as ${r}.` } };
    return { uid: m.uid, via: { kind: 'former', formerly: r, words: `${m.name} was formerly ${r}.` } };
  }
  return { uid: m.uid };
}

export const ADDRESS_CHANGED = 'This page’s address has changed.';

/** The name a former address was made from, or null when no name it has had (current or former) makes it. */
function formerNameOf(svc: WikiService, e: EntityRow, address: string): string | null {
  const names = svc.db
    .prepare<[number], { value_text: string | null }>(
      "SELECT value_text FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 ORDER BY start_lo",
    )
    .all(e.id)
    .map((f) => f.value_text ?? '');
  const base = address.replace(/-\d+$/, '');
  return names.find((n) => slugify(n) === address || slugify(n) === base) ?? null;
}

// ------------------------------------------------------------------------------------------------ facts in words

export interface ReaderFact {
  readonly fact: string;
  readonly property: string;
  readonly label: string;
  readonly value: string;
  /** An entity value's page. */
  readonly entity?: { readonly uid: string; readonly href: string; readonly type: string };
  readonly truth: string;
  readonly reason?: string;
  /** Its standing when not plain established canon: deduction, unresolved, contested, sources changed. */
  readonly status?: string;
  /** Its dates as the reader says them: only those it has (never "unknown"), each with the precision it was given. */
  readonly start: string | null;
  readonly end: string | null;
  /** Its note, less the import's "imported without dates" (which `importedUndated` says once for a list). */
  readonly note?: string;
  /** Imported without dates: the list it stands in says so once. */
  readonly importedUndated?: true;
}

/**
 * W4a.1: a date the reader shows. "unknown" and "unknown (by 5A 931)" are not dates: a fact that began at an unknown
 * time has no start to show. What is left is the calendar's own phrase, which carries its precision ("5A 910", "Isar
 * 5A 910", "c. 5A 910 (± 2 years)") and so is never wrapped in brackets of its own.
 */
export function shownDate(d: string | null | undefined): string | null {
  if (d === null || d === undefined) return null;
  const t = d.trim();
  return t === '' || /^unknown\b(?! after )/i.test(t) ? null : t;
}

/** A fact's note with the import's "imported without dates" taken out (alone, beside others, or in brackets). */
export function noteWithoutImport(note: string | null | undefined): {
  note?: string;
  importedUndated: boolean;
} {
  if (!note) return { importedUndated: false };
  const had = note.includes(IMPORTED_WITHOUT_DATES);
  if (!had) return { note, importedUndated: false };
  const rest = note
    .split(`(${IMPORTED_WITHOUT_DATES})`)
    .join('')
    .split(IMPORTED_WITHOUT_DATES)
    .join('')
    .replace(/^[\s;,]+|[\s;,]+$/g, '')
    .replace(/\s*;\s*;\s*/g, '; ')
    .trim();
  return { ...(rest ? { note: rest } : {}), importedUndated: true };
}

/** How a document made from a LegendKeeper [INDEX] page is named in the reader (W4a.1). */
export const ROUTING_LABEL = 'LegendKeeper index';

/** Field labels the reader uses where the type's own label is less clear. */
export const LABELS: Record<string, string> = {
  species: 'Race',
  culture: 'Cultural belonging',
  naming_culture: 'Naming culture',
  life_state: 'Life state',
  living: 'Living',
  surname: 'Surname',
  given_name: 'Given name',
  member_of: 'Member of',
  office: 'Office held',
};

/** Identity facts, in the header's order. */
export const IDENTITY = [
  'given_name',
  'surname',
  'species',
  'culture',
  'naming_culture',
  'life_state',
  'living',
  'fate',
  'born',
  'died',
];
/** The sidebar's memberships and offices. */
const BELONGING = ['member_of', 'office', 'title', 'allegiance', 'nationality'];
/** Shown elsewhere on the page (or structural). */
const ELSEWHERE = new Set([
  'name',
  'alias',
  'participant',
  'phase',
  'contained_in',
  'depicts',
  'authority',
  'main_portrait',
]);

function factWords(svc: WikiService, wikiId: number, f: FactAt): ReaderFact {
  const def = svc.store.typeDef(wikiId, svc.store.entity(f.subject).type_key);
  const label =
    LABELS[f.property] ??
    def?.fields.find((x) => x.key === f.property)?.label ??
    f.property.replace(/_/g, ' ');
  let value: string;
  let entity: ReaderFact['entity'];
  const v = f.value;
  if (typeof v === 'string' || typeof v === 'number') value = String(v);
  else if ('entity' in v) {
    const e = svc.store.follow(svc.store.entity(v.entity));
    value = e.display_name;
    entity = { uid: e.uid, href: readerHref(e.slug), type: e.type_key };
  } else value = v.text;
  // W4d.3 (ADR 0130): a death with an end was undone: “Camue 33rd, 4A 950 (resuscitated …)”.
  const resuscitated = f.property === 'died' && f.end !== null;
  if (resuscitated) value = `${value} (resuscitated ${shownDate(f.end) ?? 'at an unknown date'})`;
  const status = factStatus(f);
  const n = noteWithoutImport(f.note);
  return {
    fact: f.fact,
    property: f.property,
    label,
    value,
    ...(entity ? { entity } : {}),
    truth: f.truth,
    ...(f.reason ? { reason: f.reason } : {}),
    ...(status ? { status } : {}),
    start: shownDate(f.start),
    end: resuscitated ? null : shownDate(f.end),
    ...(n.note ? { note: n.note } : {}),
    ...(n.importedUndated ? { importedUndated: true as const } : {}),
  };
}

const byIdentityOrder = (keys: readonly string[]) => (a: ReaderFact, b: ReaderFact) =>
  keys.indexOf(a.property) - keys.indexOf(b.property);

// ------------------------------------------------------------------------------------------------ the entity page

export interface ReaderLife {
  readonly uid: string;
  readonly ordinal: number;
  readonly name: string;
  readonly href: string;
  /** R1.1 (ADR 0151): its own address (the person's page names it in `?life=`). */
  readonly address: string;
  /** R1.1: its dates in words for the life switcher ("Isar 5A 910 – 5A 931", "from 5A 910"), or null. */
  readonly dates: string | null;
  /** The date falls within this life. */
  readonly current: boolean;
  readonly history: EntityPage['names'];
  readonly names: readonly { name: string; truth: string; reason?: string }[];
  readonly facts: readonly ReaderFact[];
}

export interface EntityPage {
  readonly slug: string;
  readonly date: ReaderDate;
  readonly arrival: Arrival;
  readonly uid: string;
  readonly address: string;
  readonly href: string;
  readonly type: string;
  readonly typeLabel: string;
  /**
   * W4f (ADR 0135): the pronouns its page speaks of it with, as of the date: a person's recorded ones (of the life the
   * date falls in), else "they/their"; anything else "it/its".
   */
  readonly pronouns: PronounForms;
  /** Its name as of the date, and how true that is. */
  readonly name: { readonly name: string; readonly truth: string; readonly reason?: string };
  /** The fact and owning record for the heading, even if several lives share the same words. */
  readonly nameSource?: { fact: string; record: string; start: string | null; end: string | null };
  readonly presentName: string | null;
  readonly otherNames: readonly { name: string; truth: string; reason?: string }[];
  /** Every name it has had, with its dates (W4c.2: and its name fact, to edit). */
  readonly names: readonly {
    name: string;
    start: string | null;
    end: string | null;
    current: boolean;
    fact?: string;
    truth: string;
    reason?: string;
    mismatch?: string;
    nameKind?: NameKind;
    /** W4d.3 (ADR 0130): a name given later, shown as “later known as”. */
    retrospective?: true;
  }[];
  readonly person: { readonly uid: string; readonly name: string; readonly href: string } | null;
  readonly identity: readonly ReaderFact[];
  readonly lives: readonly ReaderLife[];
  /**
   * R1.1 (ADR 0151): the open life of a person with lives (the one `life` chose, else the one the date falls in, else the
   * first): its uid and address, whether it was chosen, and its names (to list and edit with the person's).
   */
  readonly openLife: {
    readonly uid: string;
    readonly address: string;
    readonly name: string;
    readonly chosen: boolean;
    readonly names: EntityPage['names'];
  } | null;
  readonly missingMap?: true;
  /** W5a: `chosen` when the owner chose it as the main portrait (else the first approved reference applying then). */
  readonly portrait: {
    readonly uid: string;
    readonly name: string;
    /** The full-size file, as uploaded (R2.1, ADR 0152: the header's portrait links to it). */
    readonly src: string;
    /** R2.1: the large version, shown in the header; and the image's own page. */
    readonly large: string;
    readonly href: string;
    readonly chosen?: true;
  } | null;
  readonly stub: boolean;
  /**
   * Its documents, a LegendKeeper [INDEX] page's last and named "LegendKeeper index" (`routing`); `slug` is made from
   * the stored name, so an address stays the same.
   */
  readonly documents: readonly {
    uid: string;
    name: string;
    slug: string;
    scope: readonly string[];
    routing: boolean;
    /** R1.1 (ADR 0151): the open life's own document (the person's come after them). */
    life?: true;
    /** R1.1: its text's length in characters (the reader prefetches only documents below a limit). */
    chars: number;
    /** R2.1 (ADR 0152): the version it was read at (the owner's rename, order and delete are made with it). */
    version: number;
    /** R2.1: the entity it belongs to (the open life's, or the page's own). */
    entity: string;
    /** R2.1: the addresses of its earlier names, so an old link still opens it after a rename. */
    formerSlugs: readonly string[];
  }[];
  /**
   * R2.1 (ADR 0152, part 3): each document-holding entity's order (the page's own, and the open life's): automatic (a
   * Core document first, then A–Z) or the owner's (manual, with Sort A–Z offered).
   */
  readonly documentOrder: Readonly<Record<string, 'automatic' | 'manual'>>;
  /**
   * R2.2 (ADR 0152, part 6): the descriptions shown at the top: the page entity's, then the open life's. Each is there
   * even without words (so the owner can add one); readers see only those with words.
   */
  readonly descriptions: readonly PageDescription[];
  readonly generated: readonly {
    key:
      | 'life'
      | 'relationships'
      | 'timeline'
      | 'questions'
      | 'mentions'
      | 'holders'
      | 'gallery'
      | 'dress'
      | 'image';
    label: string;
  }[];
  readonly sidebar: {
    readonly belongs: readonly ReaderFact[];
    readonly containedIn: readonly {
      uid: string;
      name: string;
      href: string;
      truth: string;
      status?: string;
      /** W4c.2: its own containment fact (the first step of the chain only), to edit. */
      fact?: string;
    }[];
    readonly links: readonly {
      rel: string;
      direction: 'outgoing' | 'incoming';
      name: string;
      href: string;
      type?: string;
      document?: string;
      /** W4c.2: an outgoing link's own key, to remove it (`set_link`). */
      link?: { rel: 'depends_on' | 'related'; to?: string; document?: string };
    }[];
    readonly tags: readonly string[];
    readonly workstreams: readonly { uid: string; title: string }[];
    /**
     * W4g.2 (ADR 0138, FB-017): an event's or a relationship's participants as of the date, grouped by side (each side
     * words or an entity; those with no side last, `side` null), each with its role.
     */
    readonly participants: readonly ParticipantSide[];
    /** Its remaining facts as of the date (so nothing is hidden), for a stub its whole content. */
    readonly facts: readonly ReaderFact[];
  };
}

/**
 * W4g.2 (the owner, 17 December 2026): the names beside the heading, “Also, at this date”: each distinct name once
 * (case ignored), never the heading's own name nor the present name already shown. A name several facts hold (the
 * person's, a life's, an alias) keeps its strongest truth, with that one's reason.
 */
export function otherNamesOf(
  names: readonly { name: string; truth: string; reason?: string }[],
  shown: readonly string[],
): { name: string; truth: string; reason?: string }[] {
  const key = (s: string) => s.normalize('NFC').trim().toLocaleLowerCase();
  const skip = new Set(shown.map(key));
  return distinctNames(names)
    .filter((n) => !skip.has(key(n.name)))
    .map((n) => ({ name: n.name, truth: n.truth, ...(n.reason ? { reason: n.reason } : {}) }));
}

/** W4f (ADR 0135): an entity's name as of the reader's date, as its page heads it (the browser tab names it so). */
export function entityNameAsOf(svc: WikiService, slug: string, uid: string, date: ReaderDate): string {
  const at = svc.asOf(slug, uid, date.spec);
  const names = at.names.filter((n) => n.truth !== 'false');
  // W4f (ADR 0135, FB-028): never a name placed only by the order of names (it has no date).
  return (
    (names.find((n) => n.truth === 'true') ?? names.find((n) => !('orderOnly' in n)))?.name ??
    svc.store.entity(uid).display_name
  );
}

/**
 * R1.1 (ADR 0151): how the reader opens a page. `onPerson`: a life's address opens its person's page on that life
 * (`arrival.life` names it); `life`: the open life of a person's page (an address, name or uid of one of its lives;
 * anything else is ignored and the default kept).
 */
export interface PageOptions {
  readonly onPerson?: boolean;
  readonly life?: string | null;
}

export function entityPage(
  svc: WikiService,
  slug: string,
  ref: string,
  date: ReaderDate,
  opts: PageOptions = {},
): EntityPage {
  const w = svc.wiki(slug);
  let arrival: Arrival = resolve(svc, slug, ref);
  let lifeRef: string | null = opts.life?.trim() || null;
  if (opts.onPerson) {
    const reached = svc.store.entity(arrival.uid);
    if (reached.person_id !== null) {
      const person = svc.store.entity(reached.person_id);
      if (!person.deleted) {
        arrival = { ...arrival, uid: person.uid, life: reached.uid };
        lifeRef = reached.uid;
      }
    }
  }
  const view = svc.entity(slug, arrival.uid);
  const e = svc.store.entity(view.uid);
  const at = svc.asOf(slug, view.uid, date.spec, { includeFalse: true });
  const judgement = new Map(
    [...at.facts, ...at.incarnations.flatMap((l) => l.facts)].map((f) => [f.fact, f]),
  );
  const mismatch = svc.db.prepare<[string], { text: string }>(
    `SELECT text FROM findings WHERE item_kind='fact' AND item_id=(SELECT id FROM facts WHERE uid=?) AND kind='name' AND state='open'`,
  );
  const history = (rows: typeof view.names) =>
    rows.map((n) => {
      const f = judgement.get(n.fact);
      const flag = mismatch.get(n.fact);
      return {
        ...n,
        start: shownDate(n.start),
        end: shownDate(n.end),
        truth: f?.truth ?? 'false',
        ...(f?.reason ? { reason: f.reason } : {}),
        ...(flag ? { mismatch: flag.text } : {}),
      };
    });
  const ownNames = history(view.names);
  const q = { lo: at.date.lo, hi: at.date.hi };
  const typeLabel = svc.store.typeDef(w.id, e.type_key)?.label ?? e.type_key;

  const names = at.names.filter((n) => n.truth !== 'false');
  const trueName = names.find((n) => n.truth === 'true');
  // W4f (ADR 0135, FB-028): a name placed only by the order of names is never claimed for the date: the page is headed
  // by its present name, possibly.
  const orderOnly = (n: (typeof names)[number]) => 'orderOnly' in n;
  const fallback =
    trueName ??
    names.find((n) => !orderOnly(n)) ??
    (names.length
      ? { name: e.display_name, truth: 'possibly', reason: 'the order of its names gives no date' }
      : { name: e.display_name, truth: 'true' });

  // Lives: the one the date falls in first, then in order.
  const lifeRange = svc.db.prepare<[number], { property: string; lo: number | null; hi: number | null }>(
    "SELECT property, value_lo AS lo, value_hi AS hi FROM facts WHERE subject_id = ? AND property IN ('born', 'died') AND deleted = 0 AND NOT (property = 'died' AND end_date IS NOT NULL)",
  );
  const spans = new LifeSpans(svc.store, w.id);
  const lives: ReaderLife[] = at.incarnations
    .map((l) => {
      const row = svc.store.entity(l.uid);
      const rs = lifeRange.all(row.id);
      const born = rs.find((x) => x.property === 'born');
      const died = rs.find((x) => x.property === 'died');
      const current =
        (born?.lo === undefined || born.lo === null || born.lo <= q.hi) &&
        (died?.hi === undefined || died.hi === null || died.hi >= q.lo) &&
        (born !== undefined || died !== undefined);
      const facts = l.facts.filter((f) => f.truth !== 'false').map((f) => factWords(svc, w.id, f));
      return {
        uid: l.uid,
        ordinal: l.ordinal,
        name: l.name,
        href: readerHref(row.slug),
        address: row.slug,
        dates: lifeDates(lifeSpan(svc, spans, row.id)),
        current,
        history: history(svc.namesOf(row)),
        names: l.facts
          .filter((f) => f.property === 'name' && f.truth !== 'false')
          .map((f) => ({
            name: typeof f.value === 'string' ? f.value : '',
            truth: f.truth,
            ...(f.reason ? { reason: f.reason } : {}),
          })),
        facts: facts.filter((f) => f.property !== 'name').sort(byIdentityOrder(IDENTITY)),
      };
    })
    .sort((a, b) => Number(b.current) - Number(a.current) || a.ordinal - b.ordinal);

  const own = at.facts.filter((f) => f.truth !== 'false').map((f) => factWords(svc, w.id, f));
  // R1.1 (ADR 0151): the open life: the one asked for, else the one the date falls in (first in the list), else the first.
  const asked = lifeRef ? lifeOf(svc, slug, lifeRef, lives) : undefined;
  const first = asked ?? lives[0];
  // A dated name the open life actually held takes precedence over
  // the cross-life label. An undated or retrospective label cannot displace it.
  const lived = first?.history.find(
    (n) =>
      n.start && n.truth === 'true' && !n.retrospective && n.fact && judgement.get(n.fact)?.role !== 'alias',
  );
  const name = lived ?? fallback;
  // Preserve the as-of rule. If two records give exactly the same answer
  // prefer the open life. Never bind Edit by the displayed words alone.
  const records = [
    ...(first ? [{ names: first.history, record: first.name + '’s life record' }] : []),
    {
      names: ownNames,
      record: view.name + (first ? '’s person record' : view.person ? '’s life record' : '’s record'),
    },
    ...lives.filter((l) => l !== first).map((l) => ({ names: l.history, record: l.name + '’s life record' })),
  ];
  const matches = records.flatMap((r) =>
    r.names.filter((n) => !n.retrospective && n.name === name.name).map((n) => ({ ...n, record: r.record })),
  );
  const source = lived
    ? { ...lived, record: first!.name + '’s life record' }
    : (matches.find((n) => n.truth === name.truth) ?? matches.find((n) => n.current) ?? matches[0]);
  const pool = [...own, ...(first ? first.facts : [])];
  const identity = pool.filter((f) => IDENTITY.includes(f.property)).sort(byIdentityOrder(IDENTITY));
  // The open life's memberships and offices first, then the person's own.
  const belongs = [...(first ? first.facts : []), ...own].filter((f) => BELONGING.includes(f.property));
  const shown = new Set([...identity, ...belongs].map((f) => f.fact));
  const rest = [...(first ? first.facts : []), ...own].filter(
    (f) => !shown.has(f.fact) && !ELSEWHERE.has(f.property),
  );

  const links = svc.links(slug, view.uid);
  const person = view.person ? svc.store.entity(view.person.uid) : null;
  // R1.1: a person's page shows the open life's documents, then its own; a life read on its own (without `onPerson`)
  // keeps its own documents, else its person's.
  const lifeView = first ? svc.entity(slug, first.uid) : null;
  const lifeDocs = lifeView ? lifeView.documents.map((d) => ({ ...d, life: true as const })) : [];
  const personView = !first && !view.documents.length && person ? svc.entity(slug, person.uid) : null;
  const docsOf = first
    ? [...lifeDocs, ...view.documents]
    : personView
      ? personView.documents
      : view.documents;
  const chars = documentChars(
    svc,
    docsOf.map((d) => d.uid),
  );
  // R2.1 (ADR 0152): whose order each group of tabs follows.
  const documentOrder: Record<string, 'automatic' | 'manual'> = personView
    ? { [personView.uid]: personView.documentOrder }
    : { [view.uid]: view.documentOrder, ...(lifeView ? { [lifeView.uid]: lifeView.documentOrder } : {}) };
  const stub = svc.isStub(e.id);

  return {
    slug,
    date,
    arrival,
    uid: view.uid,
    address: view.address,
    href: readerHref(view.address),
    type: e.type_key,
    typeLabel,
    // W4h (ADR 0147, FB-063): the same rule as wiki_entity (a person whose lives have all ended: the last one's).
    pronouns: pronounForms(
      svc.pronounsAsOf(at, asked ? asked.uid : lives[0]?.current ? lives[0].uid : undefined).value,
      svc.store.typeDef(w.id, e.type_key)?.incarnations === true || e.person_id !== null,
    ),
    name: { name: name.name, truth: name.truth, ...(name.reason ? { reason: name.reason } : {}) },
    // W4d.1 (ADR 0128, item 6): the name it lived under at the date heads the page; its present name stands beside it.
    presentName: name.name !== e.display_name ? e.display_name : null,
    otherNames: otherNamesOf(names, [name.name, e.display_name]),
    ...(source?.fact
      ? { nameSource: { fact: source.fact, record: source.record, start: source.start, end: source.end } }
      : {}),
    names: ownNames,
    person: person ? { uid: person.uid, name: person.display_name, href: readerHref(person.slug) } : null,
    identity,
    lives,
    openLife: first
      ? {
          uid: first.uid,
          address: first.address,
          name: first.name,
          chosen: asked !== undefined,
          names: first.history,
        }
      : null,
    ...(e.type_key === 'map' && (mapRow(svc.store, e.id)?.deleted ?? true)
      ? { missingMap: true as const }
      : {}),
    // W5a (ADR 0133): the owner's main portrait holding at the date, else the first approved reference applying then.
    portrait: portraitOf(svc, [e.id, ...lives.map((l) => svc.store.entity(l.uid).id)], q),
    stub,
    documents: docsOf.map((d) => ({
      uid: d.uid,
      name: d.routing ? ROUTING_LABEL : d.name,
      slug: slugify(d.name),
      scope: d.scope,
      routing: d.routing,
      ...('life' in d && d.life ? { life: true as const } : {}),
      chars: chars.get(d.uid)?.chars ?? 0,
      version: chars.get(d.uid)?.version ?? 1,
      entity: chars.get(d.uid)?.entity ?? view.uid,
      formerSlugs: chars.get(d.uid)?.formerSlugs ?? [],
    })),
    documentOrder,
    generated: generatedTabs(
      svc,
      w.id,
      e,
      at.relationships.length > 0 || (!!first && lifeHasRelationship(svc, first.uid, q)),
    ),
    descriptions: [describedAs(svc, view.uid, false), ...(first ? [describedAs(svc, first.uid, true)] : [])],
    sidebar: {
      belongs,
      containedIn: containedIn(svc, w.id, e.id, q),
      links: [
        ...(view.followedBy ?? []).map((l) => ({
          rel: 'Followed by',
          direction: 'incoming' as const,
          name: l.name,
          href: readerHref(svc.store.entity(l.uid).slug),
        })),
        ...links.outgoing.map((l) => ({
          ...linkWords(svc, l),
          direction: 'outgoing' as const,
          ...(l.view
            ? {}
            : {
                link: {
                  rel: l.rel,
                  ...(l.uid ? { to: l.uid } : {}),
                  ...(l.document ? { document: l.document.uid } : {}),
                },
              }),
        })),
        ...links.incoming.map((l) => ({ ...linkWords(svc, l), direction: 'incoming' as const })),
      ],
      tags: svc.tags(slug, view.uid),
      workstreams: workstreamsOn(svc, e.id),
      participants: participantsBySide(svc, w.id, e.id, q),
      facts: rest,
    },
  };
}

/**
 * R2.2 (ADR 0152, part 7): the generated tabs that hold something, each worked out with one indexed look (`EXISTS`),
 * so a small page shows no empty tab. An image's own page always shows; Gallery when an image depicts it (or a life);
 * Relationships when one holds at the date; Lived timeline when it (or a life) took part in an event; Unresolved when a point or an open question is about it; Mentioned in when a passage elsewhere names
 * it; FB-135: Holders and members when a fact of a field with a reverse label names it (or a life).
 */
export function generatedTabs(
  svc: WikiService,
  wikiId: number,
  e: EntityRow,
  hasRelationships: boolean,
): EntityPage['generated'] {
  const ids = selfAndLives(svc, e.id);
  const m = ids.map(() => '?').join(', ');
  const any = (sql: string, ...params: (number | string)[]) =>
    svc.db
      .prepare<(number | string)[], { x: number }>(`SELECT 1 AS x WHERE EXISTS (${sql})`)
      .get(...params) !== undefined;
  const gallery = any(
    `SELECT 1 FROM facts d JOIN entities i ON i.id = d.subject_id
      WHERE d.property = 'depicts' AND d.deleted = 0 AND d.value_entity IN (${m}) AND i.deleted = 0`,
    ...ids,
  );
  const timeline = any(
    `SELECT 1 FROM facts p JOIN entities ev ON ev.id = p.subject_id
        WHERE p.property = 'participant' AND p.deleted = 0 AND p.value_entity IN (${m})
          AND ev.type_key = 'event' AND ev.deleted = 0`,
    ...ids,
  );
  const questions =
    any(`SELECT 1 FROM points WHERE entity_id IN (${m})`, ...ids) ||
    any(
      `SELECT 1 FROM questions q
        WHERE q.wiki_id = ? AND ${OPEN_QUESTION} AND (
              q.id IN (SELECT question_id FROM question_items WHERE item_kind = 'entity' AND item_id IN (${m}))
           OR q.id IN (SELECT qi.question_id FROM question_items qi JOIN facts f ON f.id = qi.item_id
                        WHERE qi.item_kind = 'fact' AND f.subject_id IN (${m}))
           OR q.id IN (SELECT qi.question_id FROM question_items qi JOIN blocks b ON b.id = qi.item_id
                         JOIN documents d ON d.id = b.document_id WHERE qi.item_kind = 'block' AND d.entity_id IN (${m})))`,
      wikiId,
      ...ids,
      ...ids,
      ...ids,
    );
  const mentions = any(
    `SELECT 1 FROM refs r JOIN blocks b ON b.id = r.from_id JOIN documents d ON d.id = b.document_id
      WHERE r.from_kind = 'block' AND r.to_kind = 'entity' AND r.rel = 'mention' AND r.to_id IN (${m})
        AND b.deleted = 0 AND d.deleted = 0 AND (d.entity_id IS NULL OR d.entity_id NOT IN (${m}))`,
    ...ids,
    ...ids,
  );
  const holders = hasHolders(svc, wikiId, ids);
  // FB-147: a person's life told in chapters, when it has at least two dated lines to show.
  const life =
    (svc.store.typeDef(wikiId, e.type_key)?.incarnations === true || e.person_id !== null) &&
    e.type_key !== 'image' &&
    hasLifeLines(svc, e.person_id !== null ? selfAndLives(svc, e.person_id) : ids);
  return [
    // W5a.2 (ADR 0134): an image's own page first (its facts, notes and links).
    ...(e.type_key === 'image' ? [{ key: 'image' as const, label: 'Image' }] : []),
    ...(e.type_key === 'culture' ? [{ key: 'dress' as const, label: 'Dress and adornment' }] : []),
    ...(life ? [{ key: 'life' as const, label: 'Life' }] : []),
    ...(gallery ? [{ key: 'gallery' as const, label: 'Gallery' }] : []),
    ...(e.type_key !== 'relationship' && hasRelationships
      ? [{ key: 'relationships' as const, label: 'Relationships' }]
      : []),
    ...(timeline ? [{ key: 'timeline' as const, label: 'Lived timeline' }] : []),
    ...(questions ? [{ key: 'questions' as const, label: 'Unresolved' }] : []),
    ...(holders ? [{ key: 'holders' as const, label: HOLDERS_LABEL }] : []),
    ...(mentions ? [{ key: 'mentions' as const, label: 'Mentioned in' }] : []),
  ];
}

/** R2.2 (ADR 0152, part 6): an entity's description as the page shows it (its document, even empty, to edit). */
export interface PageDescription {
  /** Whose: the page's entity, or the open life (`life`). */
  readonly entity: string;
  readonly name: string;
  readonly life?: true;
  /** Its document (null before one is made), with the version read. */
  readonly document: string | null;
  readonly version: number;
  /** Its words (empty when it has none). */
  readonly text: string;
}

function describedAs(svc: WikiService, uid: string, life: boolean): PageDescription {
  const e = svc.store.entity(uid);
  const doc = svc.db
    .prepare<[number], { uid: string; version: number }>(
      `SELECT uid, version FROM documents WHERE entity_id = ? AND kind = '${DESCRIPTION_KIND}' AND deleted = 0`,
    )
    .get(e.id);
  const d = svc.descriptionOf(e.id);
  return {
    entity: uid,
    name: e.display_name,
    ...(life ? { life: true as const } : {}),
    document: doc?.uid ?? null,
    version: doc?.version ?? 0,
    text: d?.text ?? '',
  };
}

/**
 * DASH-7: a life's birth and its end, in words, and their ranges where known. A death with an end (a resuscitation) is
 * not the end of the life: it ends at its last death without one (W4d.3, ADR 0130), the rule the lifespan checks follow,
 * so this asks them. A birth or death whose date the checks cannot place is still worded.
 */
interface LifeSpan {
  readonly born: string | null;
  readonly died: string | null;
  readonly begin: Range | null;
  readonly end: Range | null;
}

function lifeSpan(svc: WikiService, spans: LifeSpans, entityId: number): LifeSpan {
  const ex = spans.existence(entityId);
  const say = (fact: FactRow | undefined) => {
    if (!fact?.value_date) return null;
    try {
      return describer(svc.store, svc.store.entity(entityId).wiki_id).date(
        JSON.parse(fact.value_date) as DateSpec,
      );
    } catch {
      return null;
    }
  };
  const rows = svc.db
    .prepare<[number], FactRow>(
      "SELECT * FROM facts WHERE subject_id = ? AND property IN ('born', 'died') AND deleted = 0 AND value_date IS NOT NULL ORDER BY value_lo, id",
    )
    .all(entityId);
  const born = ex?.begin?.date ?? say(rows.find((f) => f.property === 'born'));
  const died = ex?.end?.date ?? say(rows.findLast((f) => f.property === 'died' && f.end_date === null));
  return { born, died, begin: ex?.begin?.range ?? null, end: ex?.end?.range ?? null };
}

/** R1.1 (ADR 0151): a life's dates for the switcher, from its birth and end (DASH-7: never a death undone). */
function lifeDates(s: LifeSpan): string | null {
  if (s.born && s.died) return `${s.born} – ${s.died}`;
  if (s.born) return `from ${s.born}`;
  if (s.died) return `until ${s.died}`;
  return null;
}

const ORDINALS = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
];
const lifeWords = (i: number) => (ORDINALS[i] ? `${ORDINALS[i]} life` : `life ${i + 1}`);

/**
 * DASH-7: a person's span for a link's preview: one life's dates, never the first birth and last death across lives.
 * The life open at the date, else the latest begun by then, else the first. For someone alive then, “born …” with no
 * death. For a person with several lives, which one: “second life, born 5A 906”.
 */
function personSpan(svc: WikiService, spans: LifeSpans, entityId: number, q: Moment | null): string | null {
  const lifeIds = svc.db
    .prepare<[number], { id: number }>(
      'SELECT id FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
    )
    .all(entityId)
    .map((r) => r.id);
  const ids = lifeIds.length ? lifeIds : [entityId];
  const all = ids.map((id) => lifeSpan(svc, spans, id));
  let i: number;
  if (q) {
    const dated = (s: LifeSpan) => s.begin !== null || s.end !== null;
    const begun = (s: LifeSpan) => (s.begin ? s.begin.lo <= q.hi : s.end !== null && s.end.hi < q.lo);
    const open = (s: LifeSpan) =>
      dated(s) && (s.begin === null || s.begin.lo <= q.hi) && (s.end === null || s.end.hi >= q.lo);
    i = all.findIndex(open);
    if (i < 0) i = all.findLastIndex(begun);
    if (i < 0) i = 0;
  } else i = all.length - 1;
  const s = all[i]!;
  // Alive then: born by the date, and no end, or an end certainly after it.
  const alive = q !== null && s.begin !== null && s.begin.lo <= q.hi && (s.end === null || s.end.lo > q.hi);
  const died = alive ? null : s.died;
  const span =
    s.born && died ? `${s.born} – ${died}` : s.born ? `born ${s.born}` : died ? `died ${died}` : null;
  return span && ids.length > 1 ? `${lifeWords(i)}, ${span}` : span;
}

/** R1.1: the life of the page's person that `ref` names (an address, a name or a uid), if it is one of `lives`. */
function lifeOf(
  svc: WikiService,
  slug: string,
  ref: string,
  lives: readonly ReaderLife[],
): ReaderLife | undefined {
  const direct = lives.find((l) => l.uid === ref || l.address === ref);
  if (direct) return direct;
  try {
    const uid = resolve(svc, slug, ref).uid;
    return lives.find((l) => l.uid === uid);
  } catch {
    return undefined;
  }
}

/**
 * R1.1: each document's text length in characters (blocks not deleted). R2.1 (ADR 0152): with its version, the entity
 * it belongs to, and the addresses of the names it had before (from its history), so an old link still finds it.
 */
function documentChars(
  svc: WikiService,
  uids: readonly string[],
): Map<string, { chars: number; version: number; entity: string; formerSlugs: string[] }> {
  const out = new Map<string, { chars: number; version: number; entity: string; formerSlugs: string[] }>();
  if (!uids.length) return out;
  const rows = svc.db
    .prepare<
      string[],
      {
        uid: string;
        chars: number | null;
        version: number;
        entity: string;
        name: string;
        names: string | null;
      }
    >(
      `SELECT d.uid, d.version, d.name, e.uid AS entity,
              (SELECT SUM(length(b.text)) FROM blocks b WHERE b.document_id = d.id AND b.deleted = 0) AS chars,
              (SELECT json_group_array(DISTINCT json_extract(c.before, '$.name')) FROM changes c
                WHERE c.item_kind = 'document' AND c.item_id = d.id AND c.before IS NOT NULL) AS names
         FROM documents d JOIN entities e ON e.id = d.entity_id WHERE d.uid IN (${uids.map(() => '?').join(', ')})`,
    )
    .all(...uids);
  for (const r of rows) {
    const now = slugify(r.name);
    const former = (r.names ? (JSON.parse(r.names) as (string | null)[]) : [])
      .filter((n): n is string => typeof n === 'string')
      .map(slugify)
      .filter((x) => x && x !== now);
    out.set(r.uid, {
      chars: r.chars ?? 0,
      version: r.version,
      entity: r.entity,
      formerSlugs: [...new Set(former)],
    });
  }
  return out;
}

export interface ParticipantSide {
  readonly side: { readonly name: string; readonly href?: string } | null;
  readonly participants: readonly {
    fact: string;
    uid: string;
    name: string;
    href: string;
    role: string | null;
    truth: string;
    reason?: string;
  }[];
}

/** W4g.2 (ADR 0138): an entity's participant facts at the date, grouped by side in the order sides first appear. */
export function participantsBySide(
  svc: WikiService,
  wikiId: number,
  entityId: number,
  q: { lo: number; hi: number },
): ParticipantSide[] {
  const rows = svc.db
    .prepare<[number], { id: number }>(
      "SELECT id FROM facts WHERE subject_id = ? AND property = 'participant' AND deleted = 0 AND value_entity IS NOT NULL ORDER BY id",
    )
    .all(entityId);
  if (!rows.length) return [];
  const say = describer(svc.store, wikiId);
  const ctx = svc.undatedContext(wikiId);
  const groups = new Map<
    string,
    { side: ParticipantSide['side']; participants: ParticipantSide['participants'][number][] }
  >();
  for (const { id } of rows) {
    const f = svc.store.fact(id);
    const j = svc.asOfFact(f, q, say, ctx);
    if (j.truth === 'false') continue;
    const s = svc.store.factState(f).side;
    let key = '';
    let side: ParticipantSide['side'] = null;
    if (s && 'entity' in s) {
      const e = svc.store.follow(svc.store.entity(s.entity));
      key = `e:${e.uid}`;
      side = { name: e.display_name, href: readerHref(e.slug) };
    } else if (s) {
      key = `t:${s.text.toLowerCase()}`;
      side = { name: s.text };
    }
    const p = svc.store.follow(svc.store.entity(f.value_entity!));
    const g = groups.get(key) ?? { side, participants: [] };
    g.participants.push({
      fact: f.uid,
      uid: p.uid,
      name: p.display_name,
      href: readerHref(p.slug),
      role: f.role,
      truth: j.truth,
      ...(j.reason ? { reason: j.reason } : {}),
    });
    groups.set(key, g);
  }
  const all = [...groups.entries()];
  return [...all.filter(([k]) => k !== ''), ...all.filter(([k]) => k === '')].map(([, g]) => g);
}

function linkWords(
  svc: WikiService,
  l: ReturnType<WikiService['links']>['outgoing'][number],
): { rel: string; name: string; href: string; type?: string; document?: string } {
  const rel = l.rel === 'depends_on' ? 'Depends on' : 'Related';
  if (l.view)
    return {
      rel,
      name: l.view.name === 'chronology' ? 'The chronology' : l.view.name,
      href: '/ui/w/chronology',
    };
  if (l.uid) {
    const e = svc.store.entity(l.uid);
    return {
      rel,
      name: l.name ?? e.display_name,
      href: readerHref(e.slug) + (l.document ? `/${l.document.uid}` : ''),
      ...(l.type ? { type: l.type } : {}),
      ...(l.document ? { document: l.document.name } : {}),
    };
  }
  return {
    rel,
    name: l.document?.name ?? '',
    href: `/ui/w/doc/${l.document?.uid ?? ''}`,
    ...(l.document ? { document: l.document.name } : {}),
  };
}

/** The approved reference image that depicts it (or one of its lives), if any. */
function portraitOf(svc: WikiService, ids: readonly number[], q: Moment): EntityPage['portrait'] {
  const r = portraitAt(svc, ids, q);
  if (!r) return null;
  return {
    uid: r.uid,
    name: r.name,
    src: imageUrlOf(r.sha),
    large: thumbUrlOf(r.sha, 1280),
    href: readerHref(svc.store.entity(r.id).slug),
    ...(r.chosen ? { chosen: true } : {}),
  };
}

/** What a place is within as of the date, nearest first, up the chain. */
function containedIn(
  svc: WikiService,
  wikiId: number,
  entityId: number,
  q: { lo: number; hi: number },
): EntityPage['sidebar']['containedIn'] {
  const say = describer(svc.store, wikiId);
  const ctx = svc.undatedContext(wikiId);
  const stmt = svc.db.prepare<[number, number, number], { id: number }>(
    "SELECT id FROM facts WHERE subject_id = ? AND property = 'contained_in' AND deleted = 0 AND start_lo < ? AND end_hi > ? ORDER BY id",
  );
  const out: { uid: string; name: string; href: string; truth: string; status?: string }[] = [];
  const seen = new Set<number>([entityId]);
  let level = [entityId];
  for (let depth = 0; depth < 12 && level.length; depth++) {
    const next: number[] = [];
    for (const id of level)
      for (const { id: fid } of stmt.all(id, q.hi, q.lo)) {
        const row = svc.store.fact(fid);
        const at = svc.asOfFact(row, q, say, ctx);
        if (at.truth === 'false' || row.value_entity === null) continue;
        const p = svc.store.follow(svc.store.entity(row.value_entity));
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        next.push(p.id);
        const status = factStatus(at);
        out.push({
          uid: p.uid,
          name: p.display_name,
          href: readerHref(p.slug),
          truth: at.truth,
          ...(status ? { status } : {}),
          ...(depth === 0 ? { fact: row.uid } : {}),
        });
      }
    level = next;
  }
  return out;
}

/** Active workstreams whose revisions changed it, its facts, documents or blocks. */
function workstreamsOn(svc: WikiService, entityId: number): { uid: string; title: string }[] {
  return svc.db
    .prepare<[number, number, number, number], { uid: string; title: string }>(
      `SELECT DISTINCT ws.uid, ws.title FROM workstreams ws
         JOIN revisions r ON r.workstream_id = ws.id JOIN changes c ON c.revision_id = r.id
        WHERE ws.state = 'active' AND (
              (c.item_kind = 'entity' AND c.item_id = ?)
           OR (c.item_kind = 'fact' AND c.item_id IN (SELECT id FROM facts WHERE subject_id = ?))
           OR (c.item_kind = 'document' AND c.item_id IN (SELECT id FROM documents WHERE entity_id = ?))
           OR (c.item_kind = 'block' AND c.item_id IN
                 (SELECT b.id FROM blocks b JOIN documents d ON d.id = b.document_id WHERE d.entity_id = ?)))
        ORDER BY ws.title`,
    )
    .all(entityId, entityId, entityId, entityId);
}

// ------------------------------------------------------------------------------------------------ generated tabs

const PRECISION: Record<DateSpec['kind'], string> = {
  exact: 'day',
  month: 'month',
  year: 'year',
  approximate: 'approximate',
  bounded: 'between two dates',
  ongoing: 'ongoing duration',
  span: 'lasting from one date to another',
  event: 'at an event',
  relative: 'relative to an event',
  unknown: 'unknown',
};

/** The ids of an entity and its lives. */
function selfAndLives(svc: WikiService, entityId: number): number[] {
  return [
    entityId,
    ...svc.db
      .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
      .all(entityId)
      .map((r) => r.id),
  ];
}

/** Relationships as of the date: each with its participants and phases, and their dates. */
export function relationshipsTab(
  svc: WikiService,
  slug: string,
  ref: string,
  date: ReaderDate,
  life?: string,
) {
  const w = svc.wiki(slug);
  const { uid } = resolve(svc, slug, ref);
  const root = svc.store.entity(uid);
  const records = [root];
  if (life) {
    const row = svc.store.entity(resolve(svc, slug, life).uid);
    if (row.person_id !== root.id) throw new WikiError('INVALID', 'Choose a life of this person.');
    records.push(row);
  }
  const q = svc.asOfRange(slug, date.spec);
  const say = describer(svc.store, w.id);
  const ctx = svc.undatedContext(w.id);
  const rank = ['true', 'possibly', 'contested', 'unresolved'];
  const relationships = junctions(
    svc,
    records.map((r) => r.id),
    q,
  ).flatMap((group) => {
    const participants = group.participants.flatMap((f) => {
      const j = judge(svc.store, f, q, say, ctx);
      if (j.truth === 'false') return [];
      const { start, end } = relationshipDates(f, say);
      return [
        {
          fact: f.uid,
          uid: f.participant,
          name: f.participant_name,
          href: readerHref(f.participant_slug),
          role: f.role,
          type: f.participant_type,
          ordinal: f.ordinal,
          ...j,
          status: factStatus({ canon: f.status, ...(f.stale ? { stale: true as const } : {}) }),
          start: shownDate(start),
          end: shownDate(end),
        },
      ];
    });
    // FB-034: one junction even when several participations hold. Keep every role on its own record.
    const own = participants
      .filter((p) => records.some((r) => r.uid === p.uid))
      .sort((a, b) => rank.indexOf(a.truth) - rank.indexOf(b.truth))[0];
    if (!own) return [];
    const phases = group.phases.flatMap((f) => {
      const p = svc.asOfFact(f, q, say, ctx);
      if (p.truth === 'false') return [];
      return [
        {
          fact: p.fact,
          phase: typeof p.value === 'string' ? p.value : '',
          truth: p.truth,
          reason: p.reason,
          ...(factStatus(p) ? { status: factStatus(p) } : {}),
          start: shownDate(p.start),
          end: shownDate(p.end),
          ...(noteWithoutImport(p.note).importedUndated ? { importedUndated: true as const } : {}),
        },
      ];
    });
    return [
      {
        uid: group.uid,
        name: group.name,
        href: group.href,
        role: own.role,
        participation: own.truth,
        participants,
        phases,
      },
    ];
  });
  return { date, relationships };
}

/** The lived timeline: every event it or one of its lives took part in, in calendar order, with its precision. */
export function timelineTab(svc: WikiService, slug: string, ref: string) {
  const w = svc.wiki(slug);
  const { uid } = resolve(svc, slug, ref);
  const e = svc.store.entity(uid);
  const ids = selfAndLives(svc, e.id);
  const say = describer(svc.store, w.id);
  const marks = ids.map(() => '?').join(', ');
  const rows = svc.db
    .prepare<
      number[],
      {
        uid: string;
        display_name: string;
        slug: string;
        role: string | null;
        via: number;
        value_date: string | null;
        date_fact: string | null;
        lo: number | null;
      }
    >(
      `SELECT ev.uid, ev.display_name, ev.slug, p.role, p.value_entity AS via,
              (SELECT d.uid FROM facts d WHERE d.subject_id = ev.id AND d.property = 'date' AND d.deleted = 0 LIMIT 1) AS date_fact,
              (SELECT d.value_date FROM facts d WHERE d.subject_id = ev.id AND d.property = 'date' AND d.deleted = 0 LIMIT 1) AS value_date,
              (SELECT d.value_lo FROM facts d WHERE d.subject_id = ev.id AND d.property = 'date' AND d.deleted = 0 LIMIT 1) AS lo
         FROM facts p JOIN entities ev ON ev.id = p.subject_id
        WHERE p.property = 'participant' AND p.deleted = 0 AND p.value_entity IN (${marks})
          AND ev.type_key = 'event' AND ev.deleted = 0
        ORDER BY lo IS NULL, lo, ev.id`,
    )
    .all(...ids);
  const sequence = eventSequence(svc.store, w.id);
  const events = rows
    .map((r) => ({ ...r, ...sequence.info(r.uid) }))
    .sort(
      (a, b) =>
        (a.sequencePos ?? a.lo ?? Infinity) - (b.sequencePos ?? b.lo ?? Infinity) || a.sequence - b.sequence,
    )
    .map((r) => {
      const spec = r.value_date ? (JSON.parse(r.value_date) as DateSpec) : null;
      return {
        uid: r.uid,
        name: r.display_name,
        href: readerHref(r.slug),
        role: r.role,
        date: spec ? say.date(spec) : null,
        precision: spec ? PRECISION[spec.kind] : 'undated',
        ...(isSpan(spec) ? { lasts: true as const } : {}),
        ...(r.date_fact ? { dateFact: r.date_fact } : {}),
        ...(r.via !== e.id ? { life: svc.store.entity(r.via).display_name } : {}),
      };
    });
  return { events };
}

/**
 * The Unresolved tab (W4c.6, ADR 0127): its unresolved points and its lives' (open, then settled), and apart from them
 * the open questions for the owner about it, its lives, facts, passages or points (read only).
 */
export function questionsTab(svc: WikiService, slug: string, ref: string) {
  const w = svc.wiki(slug);
  const { uid } = resolve(svc, slug, ref);
  const ids = selfAndLives(svc, svc.store.entity(uid).id);
  const m = ids.map(() => '?').join(', ');
  const points = svc.points(slug, {
    state: 'all',
    entities: ids.map((id) => svc.store.uidOf('entity', id)),
  }).points;
  const rows = svc.db
    .prepare<
      (number | string)[],
      { uid: string; kind: string; text: string; created_at: number; point: string | null }
    >(
      `SELECT DISTINCT q.uid, q.kind, q.text, q.created_at, p.uid AS point FROM questions q
         LEFT JOIN points p ON p.id = q.point_id
        WHERE q.wiki_id = ? AND ${OPEN_QUESTION} AND (
              q.id IN (SELECT question_id FROM question_items WHERE item_kind = 'entity' AND item_id IN (${m}))
           OR q.id IN (SELECT qi.question_id FROM question_items qi JOIN facts f ON f.id = qi.item_id
                        WHERE qi.item_kind = 'fact' AND f.subject_id IN (${m}))
           OR q.id IN (SELECT qi.question_id FROM question_items qi JOIN blocks b ON b.id = qi.item_id
                         JOIN documents d ON d.id = b.document_id WHERE qi.item_kind = 'block' AND d.entity_id IN (${m}))
           OR q.point_id IN (SELECT id FROM points WHERE entity_id IN (${m})))
        ORDER BY q.created_at, q.uid`,
    )
    .all(w.id, ...ids, ...ids, ...ids, ...ids);
  // W4e (ADR 0132): a question citing a passage of a retired document keeps it, shown as in a retired document.
  const inRetired = svc.db.prepare<[string], { n: number }>(
    `SELECT 1 AS n FROM questions q JOIN question_items qi ON qi.question_id = q.id JOIN blocks b ON b.id = qi.item_id
       JOIN documents d ON d.id = b.document_id WHERE q.uid = ? AND qi.item_kind = 'block' AND d.deleted = 1 LIMIT 1`,
  );
  return {
    points,
    questions: rows.map((r) => ({
      question: r.uid,
      kind: r.kind,
      text: r.text,
      ...(r.point ? { point: r.point } : {}),
      ...(inRetired.get(r.uid) ? { retired: true } : {}),
    })),
  };
}

/** Every passage elsewhere that mentions it (or one of its lives), with the words written and a link to the block. */
export function mentionsTab(
  svc: WikiService,
  slug: string,
  ref: string,
  o: { offset?: number; limit?: number } = {},
) {
  const { uid } = resolve(svc, slug, ref);
  const e = svc.store.entity(uid);
  const ids = selfAndLives(svc, e.id);
  const uids = new Set(ids.map((id) => svc.store.uidOf('entity', id)));
  const m = ids.map(() => '?').join(', ');
  const base = `FROM refs r JOIN blocks b ON b.id = r.from_id JOIN documents d ON d.id = b.document_id
     LEFT JOIN entities o ON o.id = d.entity_id
    WHERE r.from_kind = 'block' AND r.to_kind = 'entity' AND r.rel = 'mention' AND r.to_id IN (${m})
      AND b.deleted = 0 AND d.deleted = 0 AND (d.entity_id IS NULL OR d.entity_id NOT IN (${m}))`;
  const total = svc.db
    .prepare<number[], { n: number }>(`SELECT COUNT(DISTINCT b.id) AS n ${base}`)
    .get(...ids, ...ids)!.n;
  const offset = Math.max(0, o.offset ?? 0);
  const limit = Math.min(200, Math.max(1, o.limit ?? 50));
  const rows = svc.db
    .prepare<
      number[],
      {
        buid: string;
        content: string;
        text: string;
        duid: string;
        dname: string;
        ouid: string | null;
        oname: string | null;
        oslug: string | null;
      }
    >(
      `SELECT DISTINCT b.uid AS buid, b.content, b.text, d.uid AS duid, d.name AS dname, o.uid AS ouid,
              o.display_name AS oname, o.slug AS oslug ${base}
        ORDER BY o.display_name COLLATE NOCASE, d.name, b.position LIMIT ? OFFSET ?`,
    )
    .all(...ids, ...ids, limit, offset);
  return {
    total,
    offset,
    mentions: rows.map((r) => {
      const words = wordsFor(JSON.parse(r.content) as BlockContent, uids);
      return {
        block: r.buid,
        document: r.duid,
        documentName: r.dname,
        entity: r.ouid,
        entityName: r.oname,
        words,
        passage: passage(r.text, words[0] ?? ''),
        href: r.oslug ? `${readerHref(r.oslug)}/${r.duid}#${r.buid}` : `/ui/w/doc/${r.duid}#${r.buid}`,
      };
    }),
  };
}

// ------------------------------------------------------------------------------------------------ holders and members

/** FB-135: the generated tab listing the reverse of other pages' facts. */
export const HOLDERS_LABEL = 'Holders and members';
/** FB-135 (the owner's decision 6): entries a section shows at a time. */
export const HOLDERS_PAGE = 50;

/** FB-135: a section of the tab: one reverse label, from each (subject type, field) that has it. */
interface InverseSection {
  readonly key: string;
  readonly label: string;
  readonly pairs: readonly (readonly [type: string, property: string])[];
  /** It lists offices (the office type's `of`): each with its holders nested. */
  readonly offices: boolean;
}

/**
 * FB-135: the wiki's reverse labels as sections, in field order: the types with lives first (a person's nationality,
 * residence, allegiance, office and memberships), then the rest by key; a label two types share (a character's and a
 * life's allegiance) is one section.
 */
function inverseSections(svc: WikiService, wikiId: number): InverseSection[] {
  const keys = svc.store.typeKeys(wikiId);
  const defs = keys.flatMap((k) => {
    const d = svc.store.typeDef(wikiId, k);
    return d ? [{ k, d, person: d.incarnations === true || k === 'incarnation' }] : [];
  });
  const ordered = [...defs.filter((x) => x.person), ...defs.filter((x) => !x.person)];
  const out = new Map<string, { label: string; pairs: [string, string][]; offices: boolean }>();
  for (const { k, d } of ordered)
    for (const f of d.fields) {
      if (f.value !== 'entity' || !f.inverse) continue;
      const key = slugify(f.inverse) || f.key;
      const s = out.get(key) ?? { label: f.inverse, pairs: [], offices: false };
      s.pairs.push([k, f.key]);
      if (k === 'office' && f.key === 'of') s.offices = true;
      out.set(key, s);
    }
  return [...out.entries()].map(([key, s]) => ({ key, ...s }));
}

/** The pairs as SQL: `(type, property) IN (VALUES …)` and its parameters. */
function pairsSql(pairs: readonly (readonly [string, string])[]): { sql: string; params: string[] } {
  return {
    sql: `(s.type_key, f.property) IN (VALUES ${pairs.map(() => '(?, ?)').join(', ')})`,
    params: pairs.flat(),
  };
}

/** FB-135: one indexed look: a fact of a field with a reverse label names it (or one of its lives). */
function hasHolders(svc: WikiService, wikiId: number, ids: readonly number[]): boolean {
  const pairs = inverseSections(svc, wikiId).flatMap((s) => s.pairs);
  if (!pairs.length) return false;
  const p = pairsSql(pairs);
  return (
    svc.db
      .prepare<(number | string)[], { x: number }>(
        `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM facts f JOIN entities s ON s.id = f.subject_id
          WHERE f.value_entity IN (${ids.map(() => '?').join(', ')}) AND f.deleted = 0 AND s.deleted = 0
            AND ${p.sql})`,
      )
      .get(...ids, ...p.params) !== undefined
  );
}

/**
 * FB-135: whether a fact holds at the date, as the sidebar judges it, in SQL (so a section pages in one query): its
 * interval holds, and an undated one (no start, or only “unknown”) never after its subject's death (`HOLDS`: the
 * date's hi, lo, lo). A fact not begun by the date, or an undated one of a life not yet born, is not listed at all
 * (`LISTED`: hi, hi).
 */
const UNDATED = `(f.start_date IS NULL OR json_extract(f.start_date, '$.kind') = 'unknown')`;
const HOLDS = `(f.start_lo < ? AND f.end_hi > ? AND NOT (${UNDATED} AND COALESCE((SELECT MAX(d.value_hi) FROM facts d
    WHERE d.subject_id = f.subject_id AND d.property = 'died' AND d.deleted = 0 AND d.value_kind = 'date'
      AND d.end_date IS NULL) <= ?, 0)))`;
const LISTED = `f.start_lo < ? AND NOT (${UNDATED} AND COALESCE((SELECT MIN(b.value_lo) FROM facts b
    WHERE b.subject_id = f.subject_id AND b.property = 'born' AND b.deleted = 0 AND b.value_kind = 'date') >= ?, 0))`;

type HolderRow = FactRow & {
  s_uid: string;
  s_slug: string;
  s_name: string;
  s_type: string;
  p_uid: string | null;
  p_name: string | null;
  p_type: string | null;
  sec: number;
  cur: number;
  rn: number;
  total: number;
  now: number;
};

/** One entry: the subject (a life shown as its person, the life named), linked, with the fact's interval. */
export interface HolderEntry {
  readonly fact: string;
  readonly uid: string;
  readonly name: string;
  readonly href: string;
  readonly type: string;
  /** A life's fact: the life, named. */
  readonly life?: { readonly uid: string; readonly name: string };
  /** It holds at the reader's date (else it is Former). */
  readonly current: boolean;
  readonly truth: string;
  readonly reason?: string;
  readonly status?: string;
  readonly start: string | null;
  readonly end: string | null;
  /** An office in the Offices section: its holders, current then former. */
  readonly holders?: { readonly current: readonly HolderEntry[]; readonly former: readonly HolderEntry[] };
}

export interface HolderSection {
  readonly key: string;
  readonly label: string;
  /** Entries in all, and how many hold at the date (the rest are Former). */
  readonly total: number;
  readonly currentTotal: number;
  readonly offset: number;
  /** This page's entries: the current ones first, then the former, each by its start date. */
  readonly entries: readonly HolderEntry[];
}

/**
 * FB-135 (the owner's decisions of 22 December 2026): Holders and members, the reverse of other pages' facts. One
 * section per reverse label, only those with entries, each paged (50 at a time) in one query: those holding at the
 * reader's date first, then everyone earlier (Former), by start date. Allegiance is direct, never followed along a
 * chain. On a page offices are `of`, each office carries its holders (one more query for the page's offices).
 * `section` asks for one section's page alone (the “more” link).
 */
export function holdersTab(
  svc: WikiService,
  slug: string,
  ref: string,
  date: ReaderDate,
  o: { section?: string; offset?: number; limit?: number } = {},
): { date: ReaderDate; sections: HolderSection[] } {
  const w = svc.wiki(slug);
  const { uid } = resolve(svc, slug, ref);
  const e = svc.store.entity(uid);
  const ids = selfAndLives(svc, e.id);
  const q = svc.asOfRange(slug, date.spec);
  const say = describer(svc.store, w.id);
  const ctx = svc.undatedContext(w.id);
  const offset = Math.max(0, o.section ? (o.offset ?? 0) : 0);
  const limit = Math.min(1000, Math.max(1, o.limit ?? HOLDERS_PAGE));
  const all = inverseSections(svc, w.id);
  const wanted = o.section ? all.filter((s) => s.key === o.section) : all;
  if (o.section && !wanted.length) throw new WikiError('INVALID', `There is no section “${o.section}”.`);

  /**
   * Every section's page in one query: each fact's section by its (subject type, field), numbered within its section
   * (current first, then by start date), and the rows within `[from, to)` kept; with no window, every row.
   */
  const rows = (
    targets: readonly number[],
    sections: readonly InverseSection[],
    window?: { from: number; to: number },
  ) => {
    const pairs = sections.flatMap((s, i) => s.pairs.map(([t, p]) => [t, p, i] as const));
    const which = `CASE ${pairs.map(() => 'WHEN s.type_key = ? AND f.property = ? THEN ?').join(' ')} END`;
    const p = pairsSql(pairs.map(([t, f]) => [t, f] as const));
    // Only the keys are numbered and sorted; the facts' rows are read for the page alone.
    return svc.db
      .prepare<(number | string)[], HolderRow>(
        `SELECT f.*, s.uid AS s_uid, s.slug AS s_slug, s.display_name AS s_name, s.type_key AS s_type,
                pe.uid AS p_uid, pe.display_name AS p_name, pe.type_key AS p_type, y.sec, y.cur, y.rn, y.total, y.now
           FROM (
             SELECT id, sec, cur,
                    ROW_NUMBER() OVER (PARTITION BY sec ORDER BY cur DESC, start_lo, end_lo, nm COLLATE NOCASE, id) AS rn,
                    COUNT(*) OVER (PARTITION BY sec) AS total, SUM(cur) OVER (PARTITION BY sec) AS now
               FROM (
                 SELECT f.id, f.start_lo, f.end_lo, COALESCE(pe.display_name, s.display_name) AS nm,
                        ${which} AS sec, CASE WHEN ${HOLDS} THEN 1 ELSE 0 END AS cur
                   FROM facts f JOIN entities s ON s.id = f.subject_id
                   LEFT JOIN entities pe ON pe.id = s.person_id AND pe.deleted = 0
                  WHERE f.value_entity IN (${targets.map(() => '?').join(', ')}) AND f.deleted = 0
                    AND s.deleted = 0 AND ${p.sql} AND ${LISTED})) y
           JOIN facts f ON f.id = y.id JOIN entities s ON s.id = f.subject_id
           LEFT JOIN entities pe ON pe.id = s.person_id AND pe.deleted = 0
          ${window ? 'WHERE y.rn > ? AND y.rn <= ?' : ''}
          ORDER BY y.sec, y.rn`,
      )
      .all(
        ...pairs.flat(),
        q.hi,
        q.lo,
        q.lo,
        ...targets,
        ...p.params,
        q.hi,
        q.hi,
        ...(window ? [window.from, window.to] : []),
      );
  };
  const entry = (r: HolderRow): HolderEntry => {
    const j = judge(svc.store, r, q, say, ctx);
    const current = r.cur === 1 && j.truth !== 'false';
    const words = (d: string | null) => (d ? shownDate(say.date(JSON.parse(d) as DateSpec)) : null);
    const status = factStatus({ canon: r.status, ...(r.stale ? { stale: true as const } : {}) });
    const life = r.p_uid !== null;
    return {
      fact: r.uid,
      uid: life ? r.p_uid! : r.s_uid,
      name: life ? r.p_name! : r.s_name,
      href: readerHref(r.s_slug),
      type: life ? r.p_type! : r.s_type,
      ...(life ? { life: { uid: r.s_uid, name: r.s_name } } : {}),
      current,
      truth: current ? j.truth : 'false',
      ...(current && j.reason ? { reason: j.reason } : {}),
      ...(status ? { status } : {}),
      start: words(r.start_date),
      end: words(r.end_date),
    };
  };

  const found = rows(ids, wanted, { from: offset, to: offset + limit });
  const offices = new Set(wanted.flatMap((s, i) => (s.offices ? [i] : [])));
  // The offices' holders, in one query for every office on the page.
  const officeIds = found.filter((r) => offices.has(r.sec)).map((r) => r.subject_id);
  const holderSections = all.filter((s) => s.pairs.some(([, p]) => p === 'office'));
  const nested = new Map<number, HolderEntry[]>();
  if (officeIds.length && holderSections.length)
    for (const r of rows(
      officeIds,
      holderSections.map((s) => ({ ...s, pairs: s.pairs.filter(([, p]) => p === 'office') })),
    ))
      nested.set(r.value_entity!, [...(nested.get(r.value_entity!) ?? []), entry(r)]);
  const sections = wanted.flatMap((s, i): HolderSection[] => {
    const page = found.filter((r) => r.sec === i);
    if (!page.length) return [];
    return [
      {
        key: s.key,
        label: s.label,
        total: page[0]!.total,
        currentTotal: page[0]!.now,
        offset,
        entries: page.map((r) => {
          const x = entry(r);
          if (!s.offices) return x;
          const h = nested.get(r.subject_id) ?? [];
          return {
            ...x,
            holders: { current: h.filter((y) => y.current), former: h.filter((y) => !y.current) },
          };
        }),
      },
    ];
  });
  return { date, sections };
}

function wordsFor(c: BlockContent, uids: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const run of runsOf(c))
    for (const i of run) if (i.type === 'mention' && uids.has(i.entity)) out.add(i.words);
  return [...out];
}

/** About 240 characters of a block's text around the words. */
function passage(text: string, words: string): string {
  if (text.length <= 240) return text;
  const at = Math.max(0, words ? text.indexOf(words) : 0);
  const from = Math.max(0, at - 100);
  const to = Math.min(text.length, from + 240);
  return `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
}

// ------------------------------------------------------------------------------------------------ search

/**
 * Search (design 4E): every name an entity has had (exact names first, W3b.2's rule; earlier names labelled
 * "formerly"), passages with their documents and blocks, and facts; filtered by type on request.
 */
export function search(
  svc: WikiService,
  slug: string,
  text: string,
  o: { type?: string; limit?: number } = {},
) {
  const limit = Math.min(50, Math.max(1, o.limit ?? 20));
  const typeOk = (t: string | null | undefined) => !o.type || t === o.type;
  const hit = svc.search(slug, text, { limit: o.type ? limit * 4 : limit });
  const names = new Map<
    string,
    {
      uid: string;
      name: string;
      type: string;
      href: string;
      matched: string;
      formerly: boolean;
      /** W4f (ADR 0135, FB-028): matched a name with neither a date nor a place in the order (“also known as”). */
      alsoKnownAs?: true;
      /** W5a (ADR 0133, FB-001): matched a name given later (“later known as”), in use from `since`. */
      retrospective?: true;
      since?: string;
      how: string;
      stub: boolean;
    }
  >();
  const say = describer(svc.store, svc.wiki(slug).id);
  const add = (uid: string, matched: string, formerly: boolean, how: string) => {
    if (names.has(uid)) return;
    const e = svc.store.follow(svc.store.entity(uid));
    if (e.deleted || !typeOk(e.type_key)) return;
    const standing = how === 'alias' ? null : nameStanding(svc.db, e.id, matched, e.display_name);
    const retro = standing?.standing === 'retrospective';
    const aka = standing?.standing === 'aka';
    names.set(e.uid, {
      uid: e.uid,
      name: e.display_name,
      type: e.type_key,
      href: readerHref(e.slug),
      matched,
      formerly: formerly && !retro && !aka,
      ...(aka ? { alsoKnownAs: true as const } : {}),
      ...(retro
        ? {
            retrospective: true as const,
            ...(standing.start ? { since: say.date(JSON.parse(standing.start) as DateSpec) } : {}),
          }
        : {}),
      how,
      stub: svc.isStub(e.id),
    });
  };
  for (const m of svc.matches(slug, text)) add(m.uid, text, m.how === 'former', m.how);
  for (const f of hit.facts)
    if (f.property === 'name' || f.property === 'alias')
      add(
        f.subject,
        typeof f.value === 'string' ? f.value : '',
        f.formerly,
        f.property === 'alias' ? 'alias' : 'name',
      );
  const passages = hit.blocks
    .filter((b) => !o.type || (b.entity !== null && typeOk(svc.store.entity(b.entity).type_key)))
    .slice(0, limit)
    .map((b) => {
      const owner = b.entity ? svc.store.entity(b.entity) : null;
      // R2.2 (ADR 0152): a description's passage opens its entity's page, where the description stands at the top.
      const described = owner !== null && svc.store.document(b.document).kind === DESCRIPTION_KIND;
      return {
        ...b,
        href: owner
          ? described
            ? `${readerHref(owner.slug)}#${b.block}`
            : `${readerHref(owner.slug)}/${b.document}#${b.block}`
          : `/ui/w/doc/${b.document}#${b.block}`,
      };
    });
  const facts = hit.facts
    .filter((f) => f.property !== 'name' && f.property !== 'alias')
    .filter((f) => typeOk(svc.store.entity(f.subject).type_key))
    .slice(0, limit)
    .map((f) => {
      const s = svc.store.entity(f.subject);
      const v = f.value;
      return {
        fact: f.fact,
        entity: s.uid,
        entityName: s.display_name,
        href: readerHref(s.slug),
        property: f.property,
        value: typeof v === 'string' || typeof v === 'number' ? String(v) : 'entity' in v ? v.name : v.text,
        status: factStatus(f) || undefined,
      };
    });
  // W5c.1 (ADR 0142): map features by name, each opening its map at the feature.
  const features = o.type
    ? []
    : (hit.mapFeatures ?? []).map((f) => ({
        ...f,
        href: `/ui/w/map/${f.map}?feature=${f.feature}`,
      }));
  // R2.2 (ADR 0152, part 6): each name's description, short, as a muted line.
  const listed = [...names.values()].slice(0, limit);
  const ids = new Map(listed.map((n) => [n.uid, svc.store.entity(n.uid).id]));
  const short = svc.shortDescriptions([...ids.values()]);
  return {
    names: listed.map((n) => {
      const d = short.get(ids.get(n.uid)!);
      return d ? { ...n, description: d } : n;
    }),
    passages,
    facts,
    ...(features.length ? { features } : {}),
  };
}

// ------------------------------------------------------------------------------------------------ browse

// The current page of results can change order or stop matching while
// someone is reading it. Return only labels for the ids they still see.
export function resultLabels(svc: WikiService, slug: string, ids: string[]) {
  if (ids.length > 150 || ids.some((id) => !/^e_[a-z0-9]{16}$/.test(id)))
    throw new WikiError('INVALID', 'Name up to 150 entities.');
  const rows = svc.db
    .prepare(
      `SELECT id,uid,slug,display_name FROM entities
    WHERE wiki_id=? AND deleted=0 AND uid IN (SELECT value FROM json_each(?))`,
    )
    .all(svc.wiki(slug).id, JSON.stringify(ids)) as {
    id: number;
    uid: string;
    slug: string;
    display_name: string;
  }[];
  const descriptions = svc.shortDescriptions(rows.map((r) => r.id));
  return rows.map((r) => ({
    uid: r.uid,
    href: readerHref(r.slug),
    name: r.display_name,
    description: descriptions.get(r.id) ?? null,
  }));
}

export interface BrowseFilter {
  readonly type?: string;
  readonly species?: string;
  readonly culture?: string;
  readonly lifeState?: string;
  /** A polity (or any entity) its members belong to, by uid. */
  readonly memberOf?: string;
  readonly hideStubs?: boolean;
  /** W4c.3 (ADR 0124): words in a name, any it has had (every word, anywhere in the name; a collection's saved query). */
  readonly text?: string;
  /** W4c.3: only these entities (by uid). */
  readonly uids?: readonly string[];
  readonly offset?: number;
  readonly limit?: number;
}

/** Entities by type, with filters on identity facts holding at the date, and the values there are to filter by. */
export function browse(svc: WikiService, slug: string, date: ReaderDate, f: BrowseFilter) {
  const w = svc.wiki(slug);
  const q = svc.asOfRange(slug, date.spec);
  const types = svc.db
    .prepare<[number], { type: string; n: number }>(
      `SELECT type_key AS type, COUNT(*) AS n FROM entities WHERE wiki_id = ? AND deleted = 0 AND person_id IS NULL
        GROUP BY type_key ORDER BY type_key`,
    )
    .all(w.id)
    .map((t) => ({ ...t, label: svc.store.typeDef(w.id, t.type)?.label ?? t.type }));
  // A fact of the entity or one of its lives that holds (or may) at the date.
  const holds = (property: string, value: 'text' | 'entity') =>
    `EXISTS (SELECT 1 FROM facts x WHERE x.subject_id IN (SELECT e.id UNION SELECT id FROM entities WHERE person_id = e.id)
       AND x.property = '${property}' AND x.deleted = 0 AND x.start_lo < @hi AND x.end_hi > @lo
       AND ${value === 'text' ? 'x.value_text = @' + property + ' COLLATE NOCASE' : 'x.value_entity = @' + property})`;
  const where = ['e.wiki_id = @wiki', 'e.deleted = 0', 'e.person_id IS NULL'];
  const params: Record<string, string | number> = { wiki: w.id, lo: q.lo, hi: q.hi };
  if (f.type) {
    where.push('e.type_key = @type');
    params.type = f.type;
  }
  if (f.species) {
    where.push(holds('species', 'text'));
    params.species = f.species;
  }
  if (f.culture) {
    where.push(holds('culture', 'text'));
    params.culture = f.culture;
  }
  if (f.lifeState) {
    where.push(holds('life_state', 'text'));
    params.life_state = f.lifeState;
  }
  if (f.memberOf) {
    const m = svc.store.entity(f.memberOf);
    where.push(holds('member_of', 'entity'));
    params.member_of = m.id;
  }
  // W4c.3: every word of the text in one of its names (the display name, or a name or alias of it or a life, any date).
  const words = (f.text ?? '').split(/\s+/).filter(Boolean).slice(0, 8);
  words.forEach((word, i) => {
    where.push(`(e.display_name LIKE @w${i} ESCAPE '\\' OR EXISTS (SELECT 1 FROM facts n
       WHERE n.subject_id IN (SELECT e.id UNION SELECT id FROM entities WHERE person_id = e.id)
         AND n.property IN ('name', 'alias') AND n.deleted = 0 AND n.value_text LIKE @w${i} ESCAPE '\\'))`);
    params[`w${i}`] = `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  });
  if (f.uids) {
    where.push('e.uid IN (SELECT value FROM json_each(@uids))');
    params.uids = JSON.stringify(f.uids);
  }
  // R2.2 (ADR 0152): an empty description (made, not yet written) leaves it a stub.
  const stubSql = `NOT EXISTS (SELECT 1 FROM documents d JOIN blocks b ON b.document_id = d.id
                     WHERE d.entity_id = e.id AND d.deleted = 0 AND b.deleted = 0
                       AND (d.kind <> 'description' OR b.text <> ''))`;
  if (f.hideStubs) where.push(`NOT ${stubSql}`);
  const sql = `FROM entities e WHERE ${where.join(' AND ')}`;
  const total = svc.db.prepare(`SELECT COUNT(*) AS n ${sql}`).get(params) as { n: number };
  const offset = Math.max(0, f.offset ?? 0);
  const limit = Math.min(500, Math.max(1, f.limit ?? 100));
  const rows = svc.db
    .prepare(
      `SELECT e.id, e.uid, e.display_name AS name, e.type_key AS type, e.slug, ${stubSql} AS stub ${sql}
        ORDER BY e.display_name COLLATE NOCASE LIMIT ${limit} OFFSET ${offset}`,
    )
    .all(params) as { id: number; uid: string; name: string; type: string; slug: string; stub: number }[];
  // R2.2 (ADR 0152, part 6): each one's description, short, as a muted line.
  const short = svc.shortDescriptions(rows.map((r) => r.id));
  // The values there are to filter by (for the type chosen, or every type).
  const facet = (property: string) =>
    svc.db
      .prepare(
        `SELECT x.value_text AS value, COUNT(DISTINCT COALESCE(s.person_id, s.id)) AS n
           FROM facts x JOIN entities s ON s.id = x.subject_id
           LEFT JOIN entities p ON p.id = s.person_id
          WHERE x.wiki_id = @wiki AND x.property = '${property}' AND x.deleted = 0 AND s.deleted = 0
            AND x.value_text IS NOT NULL AND (@type IS NULL OR COALESCE(p.type_key, s.type_key) = @type)
          GROUP BY x.value_text COLLATE NOCASE ORDER BY n DESC, value LIMIT 60`,
      )
      .all({ wiki: w.id, type: f.type ?? null }) as { value: string; n: number }[];
  const polities = svc.db
    .prepare(
      `SELECT m.uid, m.display_name AS name, COUNT(DISTINCT COALESCE(s.person_id, s.id)) AS n
         FROM facts x JOIN entities s ON s.id = x.subject_id JOIN entities m ON m.id = x.value_entity
         LEFT JOIN entities p ON p.id = s.person_id
        WHERE x.wiki_id = @wiki AND x.property = 'member_of' AND x.deleted = 0 AND s.deleted = 0 AND m.deleted = 0
          AND (@type IS NULL OR COALESCE(p.type_key, s.type_key) = @type)
        GROUP BY m.id ORDER BY n DESC, m.display_name LIMIT 60`,
    )
    .all({ wiki: w.id, type: f.type ?? null }) as { uid: string; name: string; n: number }[];
  return {
    date,
    types,
    total: total.n,
    offset,
    entities: rows.map((r) => ({
      uid: r.uid,
      name: r.name,
      type: r.type,
      href: readerHref(r.slug),
      stub: r.stub === 1,
      ...(short.has(r.id) ? { description: short.get(r.id)! } : {}),
    })),
    facets: {
      species: facet('species'),
      culture: facet('culture'),
      lifeState: facet('life_state'),
      memberOf: polities,
    },
  };
}

/**
 * W4c.3 (ADR 0124): an entity's header as of the date, for a collection's members: its name, type and identity facts
 * (its own, then the life the date falls in, else its first), as the entity page's header shows them.
 */
export function headerAt(svc: WikiService, slug: string, uid: string, date: ReaderDate) {
  const w = svc.wiki(slug);
  const e = svc.store.follow(svc.store.entity(uid));
  const at = svc.asOf(slug, e.uid, date.spec);
  const names = at.names.filter((n) => n.truth !== 'false');
  // W4f (ADR 0135, FB-028): never a name placed only by the order of names (it has no date).
  const name = names.find((n) => n.truth === 'true') ?? names.find((n) => !('orderOnly' in n));
  const lifeRange = svc.db.prepare<[number], { property: string; lo: number | null; hi: number | null }>(
    "SELECT property, value_lo AS lo, value_hi AS hi FROM facts WHERE subject_id = ? AND property IN ('born', 'died') AND deleted = 0 AND NOT (property = 'died' AND end_date IS NOT NULL)",
  );
  const inLife = (lifeUid: string) => {
    const rs = lifeRange.all(svc.store.entity(lifeUid).id);
    const born = rs.find((x) => x.property === 'born');
    const died = rs.find((x) => x.property === 'died');
    return (
      (born !== undefined || died !== undefined) &&
      (born?.lo == null || born.lo <= at.date.hi) &&
      (died?.hi == null || died.hi >= at.date.lo)
    );
  };
  const lives = [...at.incarnations].sort((a, b) => a.ordinal - b.ordinal);
  const life = lives.find((l) => inLife(l.uid)) ?? lives[0];
  const pool = [...at.facts, ...(life ? life.facts : [])].map((f) => factWords(svc, w.id, f));
  return {
    uid: e.uid,
    name: name?.name ?? e.display_name,
    type: e.type_key,
    typeLabel: svc.store.typeDef(w.id, e.type_key)?.label ?? e.type_key,
    href: readerHref(e.slug),
    stub: svc.isStub(e.id),
    identity: pool.filter((f) => IDENTITY.includes(f.property)).sort(byIdentityOrder(IDENTITY)),
    // R2.2 (ADR 0152, part 6): its description, short, as a muted line.
    description: svc.shortDescriptions([e.id]).get(e.id) ?? null,
  };
}

// ------------------------------------------------------------------------------------------------ geography

/** The geography tree from `contained_in` facts holding at the date: the children of a place (the roots when none). */
export function geography(svc: WikiService, slug: string, date: ReaderDate, parent?: string) {
  const w = svc.wiki(slug);
  const q = svc.asOfRange(slug, date.spec);
  const pid = parent ? svc.store.entity(resolve(svc, slug, parent).uid).id : null;
  const within = `SELECT f.subject_id AS child, f.value_entity AS parent FROM facts f JOIN entities c ON c.id = f.subject_id
     WHERE f.wiki_id = @wiki AND f.property = 'contained_in' AND f.deleted = 0 AND c.deleted = 0
       AND f.value_entity IS NOT NULL AND f.start_lo < @hi AND f.end_hi > @lo`;
  const params = { wiki: w.id, lo: q.lo, hi: q.hi, parent: pid };
  const rows = (
    pid === null
      ? svc.db
          .prepare(
            `SELECT DISTINCT e.id, e.uid, e.display_name AS name, e.type_key AS type, e.slug FROM entities e
              WHERE e.id IN (SELECT parent FROM (${within})) AND e.deleted = 0
                AND e.id NOT IN (SELECT child FROM (${within}))
              ORDER BY e.display_name COLLATE NOCASE`,
          )
          .all(params)
      : svc.db
          .prepare(
            `SELECT DISTINCT e.id, e.uid, e.display_name AS name, e.type_key AS type, e.slug FROM entities e
              WHERE e.id IN (SELECT child FROM (${within}) WHERE parent = @parent) AND e.deleted = 0
              ORDER BY e.display_name COLLATE NOCASE`,
          )
          .all(params)
  ) as { id: number; uid: string; name: string; type: string; slug: string }[];
  const kids = svc.db.prepare(`SELECT COUNT(DISTINCT child) AS n FROM (${within}) WHERE parent = @parent`);
  return {
    date,
    parent:
      pid === null ? null : { uid: svc.store.uidOf('entity', pid), name: svc.store.entity(pid).display_name },
    places: rows.map((r) => ({
      uid: r.uid,
      name: r.name,
      type: r.type,
      href: readerHref(r.slug),
      children: (kids.get({ ...params, parent: r.id }) as { n: number }).n,
    })),
  };
}

/**
 * R2.2 (ADR 0152, part 6): what a link's preview card shows: its name, type, span (a birth and death, or an event's
 * date), portrait thumbnail at the date and its description, short (a life without one: its person's).
 */
export interface LinkPreview {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
  readonly typeLabel: string;
  readonly span: string | null;
  readonly portrait: { readonly src: string; readonly name: string } | null;
  readonly description: string | null;
}

export function linkPreview(svc: WikiService, slug: string, ref: string, date: ReaderDate): LinkPreview {
  const w = svc.wiki(slug);
  const e = svc.store.follow(svc.store.entity(resolve(svc, slug, ref).uid));
  if (e.deleted) throw new WikiError('NOT_FOUND', 'That entity is no longer in the wiki.');
  const ids = selfAndLives(svc, e.id);
  const say = describer(svc.store, w.id);
  const marks = ids.map(() => '?').join(', ');
  const dates = svc.db
    .prepare<number[], { property: string; value_date: string; lo: number | null; hi: number | null }>(
      `SELECT property, value_date, value_lo AS lo, value_hi AS hi FROM facts
        WHERE subject_id IN (${marks}) AND property IN ('born', 'died', 'date') AND deleted = 0
          AND value_date IS NOT NULL ORDER BY value_lo`,
    )
    .all(...ids);
  const words = (r: (typeof dates)[number] | undefined) => {
    if (!r) return null;
    try {
      return say.date(JSON.parse(r.value_date) as DateSpec);
    } catch {
      return null;
    }
  };
  let q: Moment | null;
  try {
    q = svc.asOfRange(slug, date.spec);
  } catch {
    q = null;
  }
  const when = words(dates.find((d) => d.property === 'date'));
  const span = dates.some((d) => d.property === 'born' || d.property === 'died')
    ? personSpan(svc, new LifeSpans(svc.store, w.id), e.id, q)
    : (when ?? null);
  const p = q ? portraitAt(svc, ids, q) : null;
  const text =
    svc.descriptionOf(e.id)?.text ?? (e.person_id !== null ? svc.descriptionOf(e.person_id)?.text : null);
  return {
    uid: e.uid,
    name: e.display_name,
    type: e.type_key,
    typeLabel: svc.store.typeDef(w.id, e.type_key)?.label ?? e.type_key,
    span,
    portrait: p ? { src: thumbUrlOf(p.sha, 320), name: p.name } : null,
    description: text ? shortDescription(text, 300) : null,
  };
}
