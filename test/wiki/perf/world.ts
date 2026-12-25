/**
 * W1 (ADR 0104): a deterministic fixture world for the wiki's performance budgets. Seeded: the same size and seed give
 * the same world, uid for uid. Its shapes follow Arkona's (docs/PLAN-v4.md, "Sizes"): long biographies with a heavy
 * tail, one chronology document thousands of blocks long, many relationships with dated phases, a dense chronology of
 * events with imprecise dates, facts anchored to events, renames, incarnations, contests, open questions and
 * deductions. Everything goes in through the service's revisions, as W2's import will.
 *
 * Sizes: {@link PROVISIONAL} is the estimate until the owner's measurement (`npm run wiki:measure` on the server)
 * replaces it; the budgets run at {@link BUDGET_SCALE} times it.
 */
import { seededRandom } from '../../../src/wiki/ids.js';
import type { BlockContent, Inline } from '../../../src/wiki/content.js';
import type { DateSpec } from '../../../src/wiki/dates.js';
import { WikiService } from '../../../src/wiki/service.js';
import { ARKONA_CALENDAR, WIKI } from '../helpers.js';

export interface WorldSize {
  /** Entities with pages: characters, places, polities, institutions, offices, artefacts, relationships. */
  readonly pages: number;
  /** Documents across those pages (every page has one; the rest go to a heavy tail). */
  readonly documents: number;
  /** Blocks across all documents. */
  readonly blocks: number;
  /** Mean characters per block (lengths are heavy-tailed around it). */
  readonly meanBlockChars: number;
  /** Chronology events (entities of type event, most without a page of their own). */
  readonly events: number;
  /** Blocks of the one long chronology document (Arkona's chronology age: 5,209). */
  readonly chronologyBlocks: number;
}

/**
 * The provisional estimate of Arkona (from the bridge's own records: about 1,500 pages, 3,514 documents, a chronology
 * age of 5,209 blocks and 822,822 characters), until the measurement script replaces it.
 */
export const PROVISIONAL: WorldSize = {
  pages: 1_500,
  documents: 3_500,
  blocks: 60_000,
  meanBlockChars: 250,
  events: 3_000,
  chronologyBlocks: 5_200,
};

/** The budgets run at three times the estimate (W1 brief: headroom for growth). */
export const BUDGET_SCALE = 3;

export function scaled(size: WorldSize, k: number): WorldSize {
  return {
    pages: Math.round(size.pages * k),
    documents: Math.round(size.documents * k),
    blocks: Math.round(size.blocks * k),
    meanBlockChars: size.meanBlockChars,
    events: Math.round(size.events * k),
    chronologyBlocks: Math.round(size.chronologyBlocks * k),
  };
}

export interface World {
  readonly w: WikiService;
  readonly size: WorldSize;
  readonly characters: readonly string[];
  readonly places: readonly string[];
  readonly polities: readonly string[];
  readonly events: readonly string[];
  /** Event `date` facts that other facts are anchored to. */
  readonly anchorDates: readonly string[];
  readonly relationships: readonly string[];
  readonly documents: readonly string[];
  readonly blocks: readonly string[];
  /** Words that occur in the text, for searches. */
  readonly words: readonly string[];
  readonly counts: Readonly<Record<string, number>>;
  readonly ms: number;
}

const Y = 1_250_918; // 4A 611, "now" in Arkona
const MONTHS = (ARKONA_CALENDAR.months as { id: string; length: number }[]).map((m) => ({
  id: m.id,
  length: m.length,
}));
/**
 * Words are built from a syllable inventory (onset, vowel, coda: about 1,500 syllables), so that, as in real prose, a
 * three-letter prefix is shared by a few words rather than by most of them. Function words are the commonest, as in
 * English; content words follow a Zipf-like curve.
 */
const ONSETS = [
  '',
  'b',
  'd',
  'f',
  'g',
  'h',
  'k',
  'l',
  'm',
  'n',
  'p',
  'q',
  'r',
  's',
  't',
  'v',
  'z',
  'sh',
  'kh',
  'th',
  'dh',
  'gh',
];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ai', 'au', 'ei'];
const CODAS = ['', 'n', 'r', 's', 'l', 'd', 'm', 'sht', 'kh'];
const SYLLABLES = ONSETS.flatMap((o) => VOWELS.flatMap((v) => CODAS.map((c) => `${o}${v}${c}`)));
const FUNCTION_WORDS = [
  'the',
  'the',
  'of',
  'and',
  'in',
  'to',
  'a',
  'was',
  'her',
  'his',
  'she',
  'he',
  'with',
  'by',
  'at',
  'for',
  'from',
  'as',
  'that',
  'on',
  'which',
  'were',
  'their',
  'after',
];

/** A seeded uniform [0, 1) generator (xorshift32), independent of the uid source. */
export function uniform(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4_294_967_296;
  };
}

/**
 * W5b.3 fix (ADR 0144, amendment 1): a history after the content, as a wiki in use has: revisions spread through time
 * (most a small edit, a fact's note), questions opened and answered among them, and later revisions citing some of the
 * answers (in a summary, a fact's note or a point's settlement), a few of those reverted. The first start after W5b.3's
 * deploy blocked on a pass whose fixture had one answer and a handful of revisions.
 */
export interface HistorySize {
  /** Revisions in the history (at least: an answer, a citation or a revert is one too). */
  readonly revisions: number;
  /** Questions opened and answered by the owner during it. */
  readonly answered: number;
  /** Of those, the answers a later revision cites. */
  readonly cited: number;
}

/**
 * Arkona's history, estimated: 377 answered questions (17 December 2026), about 16,700 revisions. The budgets run at
 * {@link BUDGET_SCALE} times it: 50,000 revisions and 1,200 answers (several hundred cited).
 */
export const PROVISIONAL_HISTORY: HistorySize = { revisions: 16_700, answered: 400, cited: 150 };

export function scaledHistory(h: HistorySize, k: number): HistorySize {
  return {
    revisions: Math.round(h.revisions * k),
    answered: Math.round(h.answered * k),
    cited: Math.round(h.cited * k),
  };
}

export interface GenerateOptions {
  readonly seed?: number;
  /** A history after the content (none by default). */
  readonly history?: HistorySize;
  /** A file to build the world in (default in memory). */
  readonly path?: string;
  /** Called after each batch, for progress. */
  readonly progress?: (what: string, done: number, of: number) => void;
}

/** Builds a world of the given size. */
export function generateWorld(size: WorldSize, o: GenerateOptions = {}): World {
  const t0 = performance.now();
  const rnd = uniform(o.seed ?? 611);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const chance = (p: number) => rnd() < p;
  /** Pareto-like: most small, a few very large. */
  const heavy = (mean: number, cap: number) =>
    Math.min(cap, Math.max(1, Math.round(mean * 0.3 * (1 / Math.max(1e-3, rnd())) ** 0.75)));

  let clock = Date.UTC(2026, 11, 12);
  const w = WikiService.open(o.path ?? ':memory:', {
    // W3b (ADR 0114): a generated world stands for imported content, written unchecked (the names in its prose unlinked).
    liveChecks: false,
    now: () => (clock += 1000),
    random: seededRandom((o.seed ?? 611) + 1),
  });
  w.createWiki(WIKI, 'Arkona (fixture)', ARKONA_CALENDAR);

  const word = () => {
    let s = '';
    for (let i = int(1, 3); i > 0; i--) s += pick(SYLLABLES);
    return s;
  };
  const vocabulary = [...new Set(Array.from({ length: 9_000 }, word))].slice(0, 8_000);
  const name = () => {
    const n = `${word()} ${word()}`;
    return n.replace(/\b\w/g, (c) => c.toUpperCase());
  };
  const point = (year: number): DateSpec => {
    const m = pick(MONTHS);
    return { kind: 'exact', year, month: m.id, day: int(1, m.length) };
  };
  /** A date of the mix Arkona has: exact, month, year, approximate, or unknown. */
  const date = (year: number): DateSpec => {
    const r = rnd();
    if (r < 0.4) return point(year);
    if (r < 0.55) return { kind: 'month', year, month: pick(MONTHS).id };
    if (r < 0.8) return { kind: 'year', year };
    if (r < 0.95) return { kind: 'approximate', year, tolerance: { amount: int(1, 20), unit: 'years' } };
    return { kind: 'unknown' };
  };
  const counts: Record<string, number> = {};
  const count = (k: string, n = 1) => (counts[k] = (counts[k] ?? 0) + n);

  type Op = Record<string, unknown>;
  const run = (ops: Op[], what: string): Record<string, string> => {
    if (ops.length === 0) return {};
    count('revisions');
    count('operations', ops.length);
    const r = w.edit(WIKI, { author: 'fixture', summary: what }, ops);
    return r.refs;
  };

  // --------------------------------------------------------------------------- the frame: polities, places, offices
  const p = size.pages;
  const nPolities = Math.max(4, Math.round(p * 0.04));
  const nPlaces = Math.max(8, Math.round(p * 0.27));
  const nInstitutions = Math.max(2, Math.round(p * 0.04));
  const nOffices = Math.max(2, Math.round(p * 0.05));
  const nArtefacts = Math.max(1, Math.round(p * 0.03));
  const nRelationships = Math.max(2, Math.round(p * 0.14));
  const nCharacters = Math.max(
    10,
    p - nPolities - nPlaces - nInstitutions - nOffices - nArtefacts - nRelationships,
  );

  const polities: string[] = [];
  {
    const ops: Op[] = [];
    for (let i = 0; i < nPolities; i++) {
      ops.push({
        op: 'create_entity',
        ref: `$p${i}`,
        type: 'polity',
        name: name(),
        nameStart: date(Y - int(200, 3000)),
      });
      if (chance(0.3))
        ops.push({ op: 'rename_entity', entity: `$p${i}`, name: name(), start: point(Y - int(10, 190)) });
    }
    const refs = run(ops, 'polities');
    for (let i = 0; i < nPolities; i++) polities.push(refs[`$p${i}`]!);
    count('polities', nPolities);
  }
  const places: string[] = [];
  for (let start = 0; start < nPlaces; start += 200) {
    const ops: Op[] = [];
    const end = Math.min(nPlaces, start + 200);
    for (let i = start; i < end; i++) {
      ops.push({ op: 'create_entity', ref: `$c${i}`, type: 'place', name: name() });
      const parent = places.length > 0 && chance(0.8) ? pick(places) : null;
      if (parent) ops.push({ op: 'link', from: `$c${i}`, property: 'contained_in', to: parent });
      // Control changes hands over the centuries: one to four dated phases.
      let y = Y - int(300, 2000);
      for (let k = int(1, 4); k > 0; k--) {
        const next = k === 1 ? null : y + int(20, 300);
        ops.push({
          op: 'link',
          ref: `$ctl${i}_${k}`,
          from: `$c${i}`,
          property: 'controlled_by',
          to: pick(polities),
          start: date(y),
          ...(next !== null ? { end: date(next) } : {}),
        });
        y = next ?? y;
      }
      ops.push({
        op: 'link',
        from: `$c${i}`,
        property: 'sovereign',
        to: pick(polities),
        start: { kind: 'year', year: Y - int(100, 900) },
      });
      if (chance(0.03)) {
        ops.push({
          op: 'link',
          ref: `$claim${i}`,
          from: `$c${i}`,
          property: 'controlled_by',
          to: pick(polities),
          start: { kind: 'year', year: Y - 5 },
        });
        ops.push({
          op: 'open_contest',
          subject: `$c${i}`,
          property: 'controlled_by',
          facts: [`$ctl${i}_1`, `$claim${i}`],
          description: 'Two claims to the same city.',
        });
        count('contests');
      }
    }
    const refs = run(ops, 'places');
    for (let i = start; i < end; i++) places.push(refs[`$c${i}`]!);
    o.progress?.('places', end, nPlaces);
  }
  count('places', nPlaces);
  const institutions: string[] = [];
  const offices: string[] = [];
  {
    const ops: Op[] = [];
    for (let i = 0; i < nInstitutions; i++) {
      ops.push({ op: 'create_entity', ref: `$i${i}`, type: 'institution', name: name() });
      ops.push({ op: 'link', from: `$i${i}`, property: 'seat', to: pick(places) });
    }
    for (let i = 0; i < nOffices; i++) {
      ops.push({
        op: 'create_entity',
        ref: `$o${i}`,
        type: 'office',
        name: `${pick(['Vizier', 'Satrap', 'Archon', 'Shahbanu', 'Marshal'])} of ${name()}`,
      });
      ops.push({ op: 'link', from: `$o${i}`, property: 'of', to: pick(polities) });
    }
    for (let i = 0; i < nArtefacts; i++)
      ops.push({ op: 'create_entity', ref: `$a${i}`, type: 'artefact', name: name() });
    const refs = run(ops, 'institutions, offices, artefacts');
    for (let i = 0; i < nInstitutions; i++) institutions.push(refs[`$i${i}`]!);
    for (let i = 0; i < nOffices; i++) offices.push(refs[`$o${i}`]!);
    count('institutions', nInstitutions);
    count('offices', nOffices);
    count('artefacts', nArtefacts);
  }

  // --------------------------------------------------------------------------- characters, with their lives
  const characters: string[] = [];
  const lives: string[] = [];
  const bornYear = new Map<string, number>();
  for (let start = 0; start < nCharacters; start += 100) {
    const ops: Op[] = [];
    const end = Math.min(nCharacters, start + 100);
    const yearsOf: number[] = [];
    for (let i = start; i < end; i++) {
      const born = Y - int(15, 1500);
      yearsOf.push(born);
      ops.push({
        op: 'create_entity',
        ref: `$h${i}`,
        type: 'character',
        name: name(),
        nameStart: date(born),
        firstLife: `$h${i}l1`,
      });
      if (chance(0.1)) {
        ops.push({
          op: 'rename_entity',
          entity: `$h${i}`,
          name: name(),
          start: point(Math.min(Y - 1, born + int(15, 40))),
        });
        count('renames');
      }
      const lifeCount = chance(0.05) ? int(2, 4) : 1;
      for (let l = 1; l <= lifeCount; l++) {
        const life = `$h${i}l${l}`;
        const b = l === 1 ? born : born - 300 * (l - 1);
        if (l > 1) {
          ops.push({
            op: 'create_entity',
            ref: life,
            type: 'incarnation',
            person: `$h${i}`,
            name: name(),
            nameStart: date(b),
          });
          count('incarnations');
        }
        const bd = date(b);
        ops.push({ op: 'set_fact', subject: life, property: 'born', value: { date: bd }, start: bd });
        const alive = Y - b < 90 && l === 1 && chance(0.5);
        const dd = alive ? null : date(Math.min(Y, b + int(20, 90)));
        if (dd) ops.push({ op: 'set_fact', subject: life, property: 'died', value: { date: dd }, start: dd });
        ops.push({
          op: 'set_fact',
          subject: life,
          property: 'living',
          value: { enum: 'alive' },
          start: bd,
          ...(dd ? { end: dd } : {}),
        });
        ops.push({
          op: 'set_fact',
          ref: `${life}sp`,
          subject: life,
          property: 'species',
          value: { text: pick(['human', 'elf', 'dwarf', 'djinn']) },
        });
        ops.push({
          op: 'set_fact',
          subject: life,
          property: 'culture',
          value: { text: pick(['Ayullid', 'Sasanid', 'Kumikan', 'Selaphine']) },
        });
        let y = b + int(0, 20);
        for (let k = int(1, 3); k > 0; k--) {
          const next = k === 1 ? null : y + int(5, 30);
          ops.push({
            op: 'link',
            from: life,
            property: 'residence',
            to: pick(places),
            start: date(y),
            ...(next !== null ? { end: date(next) } : {}),
          });
          y = next ?? y;
        }
        ops.push({
          op: 'link',
          from: life,
          property: 'allegiance',
          to: pick(polities),
          start: date(b + int(15, 30)),
        });
        for (let k = int(0, 3); k > 0; k--) {
          const s = b + int(15, 50);
          ops.push({
            op: 'set_fact',
            subject: life,
            property: 'title',
            value: { text: pick(['Emir', 'Shahbanu', 'Lady', 'Vizier', 'Sultana', 'Satrap']) },
            start: date(s),
            end: date(s + int(1, 30)),
          });
        }
        if (chance(0.2))
          ops.push({
            op: 'link',
            from: life,
            property: 'office',
            to: pick(offices),
            start: date(b + int(20, 50)),
            end: date(b + int(51, 70)),
          });
        if (chance(0.3))
          ops.push({
            op: 'link',
            from: life,
            property: 'member_of',
            to: pick(institutions),
            start: date(b + int(15, 40)),
          });
        if (chance(0.03)) {
          ops.push({ op: 'open_question', ref: `${life}q`, text: 'What became of them?' });
          ops.push({
            op: 'set_fact',
            subject: life,
            property: 'fate',
            value: { text: 'unknown' },
            status: 'unresolved',
            question: `${life}q`,
          });
          count('questions');
        }
        if (chance(0.05)) {
          ops.push({
            op: 'set_fact',
            subject: life,
            property: 'nationality',
            value: { entity: pick(polities) },
            status: 'deduction',
            sources: [`${life}sp`],
          });
          count('deductions');
        }
      }
      if (chance(0.02))
        ops.push({ op: 'set_fact', subject: `$h${i}`, property: 'soul', value: { text: 'an old soul' } });
    }
    const refs = run(ops, 'characters');
    for (let i = start; i < end; i++) {
      characters.push(refs[`$h${i}`]!);
      lives.push(refs[`$h${i}l1`]!);
      bornYear.set(refs[`$h${i}`]!, yearsOf[i - start]!);
    }
    o.progress?.('characters', end, nCharacters);
  }
  count('characters', nCharacters);

  // --------------------------------------------------------------------------- the chronology: dense, imprecise, anchored
  const events: string[] = [];
  const anchorDates: string[] = [];
  for (let start = 0; start < size.events; start += 250) {
    const ops: Op[] = [];
    const end = Math.min(size.events, start + 250);
    for (let i = start; i < end; i++) {
      ops.push({
        op: 'create_entity',
        ref: `$e${i}`,
        type: 'event',
        name: `${pick(['Siege', 'Wedding', 'Battle', 'Treaty', 'Coronation', 'Founding', 'Fall'])} of ${name()}`,
      });
      const prior = events.length > 0 ? pick(events) : null;
      // A few events are dated by others: at, or after, an earlier one.
      const d: DateSpec =
        prior && chance(0.04)
          ? chance(0.5)
            ? { kind: 'event', event: prior }
            : { kind: 'relative', after: [prior] }
          : date(Y - int(0, 2000));
      ops.push({ op: 'set_fact', ref: `$e${i}d`, subject: `$e${i}`, property: 'date', value: { date: d } });
      // FB-152: a person is in an event once. The same draws are made as before (the world is otherwise unchanged);
      // a character drawn twice for one event is left out the second time.
      const chosen = new Set<string>();
      for (let k = int(1, 5); k > 0; k--) {
        const to = pick(characters);
        const role = pick(['bride', 'groom', 'victor', 'witness', 'envoy']);
        if (chosen.has(to)) continue;
        chosen.add(to);
        ops.push({ op: 'link', from: `$e${i}`, property: 'participant', to, role });
      }
      ops.push({ op: 'link', from: `$e${i}`, property: 'place', to: pick(places) });
      if (chance(0.03) && institutions.length > 0)
        ops.push({
          op: 'link',
          from: `$e${i}`,
          property: 'participant',
          to: pick(institutions),
          role: pick(['established', 'reformed', 'relocated']),
        });
    }
    const refs = run(ops, 'chronology');
    for (let i = start; i < end; i++) {
      events.push(refs[`$e${i}`]!);
      anchorDates.push(refs[`$e${i}d`]!);
    }
    o.progress?.('events', end, size.events);
  }
  count('events', size.events);

  // --------------------------------------------------------------------------- relationships with phases, many anchored
  const relationships: string[] = [];
  for (let start = 0; start < nRelationships; start += 100) {
    const ops: Op[] = [];
    const end = Math.min(nRelationships, start + 100);
    for (let i = start; i < end; i++) {
      const a = pick(characters);
      const b = pick(characters);
      ops.push({ op: 'create_entity', ref: `$r${i}`, type: 'relationship', name: `${name()} and ${name()}` });
      ops.push({ op: 'link', from: `$r${i}`, property: 'participant', to: a, role: 'spouse' });
      ops.push({ op: 'link', from: `$r${i}`, property: 'participant', to: b, role: 'spouse' });
      const base = bornYear.get(a) ?? Y - 100;
      // The wedding is an event of the chronology; the phases turn on it.
      const wedding = `$w${i}`;
      ops.push({ op: 'create_entity', ref: wedding, type: 'event', name: `Wedding of ${name()}` });
      ops.push({
        op: 'set_fact',
        ref: `$w${i}d`,
        subject: wedding,
        property: 'date',
        value: { date: point(base + int(16, 40)) },
      });
      ops.push({ op: 'link', from: wedding, property: 'participant', to: a, role: 'spouse' });
      if (b !== a) ops.push({ op: 'link', from: wedding, property: 'participant', to: b, role: 'spouse' });
      const phases = int(1, 4);
      ops.push({
        op: 'set_fact',
        subject: `$r${i}`,
        property: 'phase',
        value: { text: 'friends' },
        start: date(base + 15),
        end: { kind: 'event', event: wedding },
      });
      if (phases > 1)
        ops.push({
          op: 'set_fact',
          subject: `$r${i}`,
          property: 'phase',
          value: { text: 'married' },
          start: { kind: 'event', event: wedding },
          ...(phases > 2 ? { end: date(base + int(40, 60)) } : {}),
        });
      if (phases > 2)
        ops.push({
          op: 'set_fact',
          subject: `$r${i}`,
          property: 'phase',
          value: { text: 'estranged' },
          start: date(base + int(61, 70)),
        });
      count('anchored facts', phases > 1 ? 2 : 1);
    }
    const refs = run(ops, 'relationships');
    for (let i = start; i < end; i++) {
      relationships.push(refs[`$r${i}`]!);
      events.push(refs[`$w${i}`]!);
      anchorDates.push(refs[`$w${i}d`]!);
    }
  }
  count('relationships', nRelationships);
  // Titles that end at a coronation: anchored facts on characters too.
  {
    const ops: Op[] = [];
    for (let i = 0; i < Math.round(nCharacters * 0.2); i++) {
      const life = pick(lives);
      const ev = pick(events);
      ops.push({
        op: 'set_fact',
        subject: life,
        property: 'title',
        value: { text: 'Heir' },
        end: { kind: 'event', event: ev },
      });
      ops.push({
        op: 'set_fact',
        subject: life,
        property: 'title',
        value: { text: 'Sovereign' },
        start: { kind: 'event', event: ev },
      });
    }
    for (let s = 0; s < ops.length; s += 400) run(ops.slice(s, s + 400), 'anchored titles');
    count('anchored facts', ops.length);
  }

  // --------------------------------------------------------------------------- documents and their blocks
  const withPages = [...characters, ...places, ...polities, ...institutions, ...offices, ...relationships];
  const docOwners: string[] = [...withPages];
  while (docOwners.length < size.documents)
    docOwners.push(pick(characters.slice(0, Math.max(1, Math.round(characters.length * 0.25)))));
  const mentionable = [...characters, ...places, ...polities, ...events];
  const sentence = () => {
    const n = int(6, 20);
    const ws: string[] = [];
    for (let i = 0; i < n; i++)
      ws.push(
        chance(0.45) ? pick(FUNCTION_WORDS) : vocabulary[Math.floor(vocabulary.length * rnd() ** 2.5)]!,
      );
    ws[0] = ws[0]!.charAt(0).toUpperCase() + ws[0]!.slice(1);
    return `${ws.join(' ')}.`;
  };
  const runs = (chars: number): Inline[] => {
    const out: Inline[] = [];
    let len = 0;
    while (len < chars) {
      const s = sentence();
      out.push({ type: 'text', text: `${s} ` });
      len += s.length + 1;
      if (chance(0.25)) {
        out.push({ type: 'mention', entity: pick(mentionable), words: name() });
        out.push({ type: 'text', text: ' ' });
        count('mentions');
      }
    }
    return out;
  };
  const block = (): BlockContent => {
    const r = rnd();
    const chars = heavy(size.meanBlockChars, 6_000);
    if (r < 0.1) return { type: 'heading', level: int(2, 3), content: [{ type: 'text', text: name() }] };
    if (r < 0.15)
      return {
        type: 'list',
        ordered: false,
        items: Array.from({ length: int(2, 6) }, () => ({ content: runs(Math.round(chars / 4)) })),
      };
    if (r < 0.17) return { type: 'quote', content: runs(chars) };
    return { type: 'paragraph', content: runs(chars) };
  };
  const nChrono = Math.min(size.chronologyBlocks, size.blocks);
  const rest = size.blocks - nChrono;
  // Blocks per document: heavy-tailed, the total matching `blocks`.
  const weights = docOwners.map(() => heavy(1, 400));
  const wsum = weights.reduce((a, b) => a + b, 0);
  const perDoc = weights.map((x) => Math.max(1, Math.round((x / wsum) * rest)));
  const documents: string[] = [];
  const blocks: string[] = [];
  const docNames = [
    'Biography',
    'Early life',
    'Reign',
    'Later life',
    'Notes',
    'Description',
    'History',
    'Culture',
  ];
  const usedNames = new Map<string, number>();
  let batch: Op[] = [];
  let pendingBlocks = 0;
  const flushDocs = () => {
    const refs = run(batch, 'documents');
    for (const [k, v] of Object.entries(refs)) {
      if (k.startsWith('$d')) documents.push(v);
      else if (k.startsWith('$b')) blocks.push(v);
    }
    batch = [];
    pendingBlocks = 0;
  };
  const addDocument = (owner: string, docName: string, n: number, kind: 'prose' | 'chronology') => {
    const d = `$d${documents.length}_${batch.length}`;
    batch.push({ op: 'create_document', ref: d, entity: owner, name: docName });
    for (let k = 0; k < n; k++) {
      const content: BlockContent =
        kind === 'chronology'
          ? {
              type: 'table',
              rows: [
                [
                  [{ type: 'text', text: `${int(1, 716)} ${pick(['4A', '3A'])} ${int(1, 900)}` }],
                  runs(heavy(160, 800)),
                ],
              ],
            }
          : block();
      batch.push({
        op: 'insert_block',
        ...(k % 50 === 0 ? { ref: `$b${documents.length}_${batch.length}` } : {}),
        document: d,
        content,
      });
      pendingBlocks++;
      if (pendingBlocks >= 2_000 && k < n - 1) {
        // A very long document continues in the next batch, by its uid.
        flushDocs();
        const uid = documents[documents.length - 1]!;
        for (let j = k + 1; j < n; j++) {
          const c: BlockContent =
            kind === 'chronology'
              ? { type: 'table', rows: [[[{ type: 'text', text: `${int(1, 716)}` }], runs(heavy(160, 800))]] }
              : block();
          batch.push({ op: 'insert_block', document: uid, content: c });
          pendingBlocks++;
          if (pendingBlocks >= 2_000) flushDocs();
        }
        return;
      }
    }
    if (pendingBlocks >= 2_000) flushDocs();
  };
  // --------------------------------------------------------------------------- the history (W5b.3 fix)
  function addHistory(h: HistorySize): void {
    // The places with one name: a history edit sets the name again with a new note (the world's names stay as they are).
    const named = w.db
      .prepare<[], { uid: string; fact: string; name: string }>(
        `SELECT e.uid, MIN(f.uid) AS fact, MIN(f.value_text) AS name FROM entities e
           JOIN facts f ON f.subject_id = e.id AND f.property = 'name' AND f.deleted = 0
          WHERE e.type_key = 'place' AND e.deleted = 0 GROUP BY e.id HAVING COUNT(*) = 1 ORDER BY e.id`,
      )
      .all();
    const T = h.revisions;
    type Act = () => void;
    const at = new Map<number, Act[]>();
    const plan = (step: number, a: Act) => {
      const s = Math.min(T - 1, Math.max(0, step));
      const list = at.get(s);
      if (list) list.push(a);
      else at.set(s, [a]);
    };
    const revise = (summary: string, ops: Op[], author = 'mcp:Claude desktop/writer'): string => {
      count('history revisions');
      return w.edit(WIKI, { author, summary }, ops).revision;
    };
    // The same name, a new note: the fact changes in place (a new version), as an agent's correction does.
    const note = (p: { fact: string; name: string }, text: string): Op => ({
      op: 'set_fact',
      fact: p.fact,
      value: { text: p.name },
      note: text,
    });
    const qs: { uid?: string; place: (typeof named)[number]; point?: string }[] = [];
    for (let k = 0; k < h.answered; k++) {
      const q: (typeof qs)[number] = { place: pick(named) };
      qs.push(q);
      const opened = int(0, Math.round(T * 0.7));
      const answered = Math.min(T - 2, opened + int(5, Math.round(T * 0.2)));
      const how = k < h.cited ? k % 3 : -1;
      plan(opened, () => {
        const ops: Op[] = [
          { op: 'open_question', ref: '$q', text: `What of ${q.place.name} (${k})?`, items: [q.place.uid] },
        ];
        if (how === 2)
          ops.push({ op: 'record_point', ref: '$p', entity: q.place.uid, text: `Unsettled (${k}).` });
        count('history revisions');
        const refs = w.edit(WIKI, { author: 'mcp:Claude desktop/writer' }, ops).refs;
        q.uid = refs.$q!;
        if (how === 2) q.point = refs.$p!;
      });
      plan(answered, () => {
        count('history revisions');
        count('answered questions');
        w.answerQuestion(WIKI, q.uid!, { answer: `As the owner says (${k}).` });
      });
      if (how < 0) continue;
      count('cited answers');
      const cite = int(answered + 1, T - 1);
      plan(cite, () => {
        const r =
          how === 0
            ? revise(`Carried out ${q.uid!}: as the owner answered`, [note(q.place, `checked ${k}`)])
            : how === 1
              ? revise('As the owner answered', [note(q.place, `As answered (${q.uid!}).`)])
              : revise('Settled', [
                  { op: 'settle_point', point: q.point!, settlement: `The owner answered ${q.uid!}.` },
                  note(q.place, `settled ${k}`),
                ]);
        // One citation in ten is reverted later (it cites nothing then); one in five is cited again.
        if (chance(0.1))
          plan(cite + int(1, 50), () => {
            try {
              w.revert(WIKI, r, { author: 'owner' });
              count('history revisions');
              count('reverted citations');
            } catch {
              // Refused: a later edit changed the same fact (the citation stands).
            }
          });
        else if (chance(0.2))
          plan(int(cite + 1, T), () => revise(`Again, ${q.uid!}`, [note(q.place, `again ${k}`)]));
      });
      // A revision naming the question that touches another place cites nothing.
      if (chance(0.2))
        plan(int(answered + 1, T - 1), () => revise(`See ${q.uid!}`, [note(pick(named), 'aside')]));
    }
    for (let s = 0; s < T; s++) {
      const acts = at.get(s);
      if (acts) for (const a of acts) a();
      else
        revise(
          chance(0.02) ? `Tidied (q_${s} is no question)` : `Tidied ${s}`,
          [...new Set(Array.from({ length: int(1, 2) }, () => pick(named)))].map((p) =>
            note(p, `checked at ${s}`),
          ),
        );
      if (s % 5_000 === 0) o.progress?.('history', s, T);
    }
  }

  // The chronology age: one very long table-heavy document.
  addDocument(polities[0]!, 'Chronology of the Fourth Age', nChrono, 'chronology');
  flushDocs();
  for (let i = 0; i < docOwners.length; i++) {
    const owner = docOwners[i]!;
    const used = usedNames.get(owner) ?? 0;
    usedNames.set(owner, used + 1);
    addDocument(owner, used < docNames.length ? docNames[used]! : `Part ${used}`, perDoc[i]!, 'prose');
    o.progress?.('documents', i + 1, docOwners.length);
  }
  flushDocs();
  if (o.history) addHistory(o.history);
  const c = w.db
    .prepare<[], { entities: number; facts: number; blocks: number; documents: number; text: number }>(
      `SELECT (SELECT COUNT(*) FROM entities) AS entities, (SELECT COUNT(*) FROM facts) AS facts,
              (SELECT COUNT(*) FROM blocks) AS blocks, (SELECT COUNT(*) FROM documents) AS documents,
              (SELECT SUM(LENGTH(text)) FROM blocks) AS text`,
    )
    .get()!;
  Object.assign(counts, {
    'entities (rows)': c.entities,
    'facts (rows)': c.facts,
    'blocks (rows)': c.blocks,
    'documents (rows)': c.documents,
    'text characters': c.text,
  });
  return {
    w,
    size,
    characters,
    places,
    polities,
    events,
    anchorDates,
    relationships,
    documents,
    blocks,
    words: vocabulary,
    counts,
    ms: performance.now() - t0,
  };
}
