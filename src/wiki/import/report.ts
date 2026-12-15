/**
 * W2a (ADR 0105): the import report. Everything the import did not bring into the wiki is here with its reason (the
 * wiki's version of "never drop unsupported blocks"), and everything it did is counted.
 */
import type { ImagesReport } from './images.js';
import { dispositionTable, summarisePlan, type PlanSummary } from './plan.js';

export interface ImportReport {
  wiki: string;
  project: string;
  kind: 'full' | 'change' | 'check';
  startedAt: string;
  finishedAt: string;
  ms: number;
  createdWiki: boolean;
  snapshot: { base: string; newest: string; changes: number; takenAt: string } | null;
  pages: { total: number; byDisposition: Record<string, number> };
  /** Pages not imported, by disposition, each listed by name. */
  notImported: { disposition: string; reason: string; count: number; pages: string[] }[];
  /** Pages whose type could not be determined (imported under the holding type `unclassified`). */
  unclassified: { page: string; why: string }[];
  /** Reference Types the mapping does not know, with how many pages use each. */
  unknownReferenceTypes: Map<string, number>;
  /** Cases for the owner's enrichment (several lives in one person, a relationship's missing side…). */
  enrichment: { subject: string; why: string }[];
  types: string[];
  entities: {
    created: number;
    written: number;
    updated: number;
    unchanged: number;
    byType: Record<string, number>;
  };
  documents: { total: number; deleted: number };
  blocks: { total: number; written: number; reborn: number };
  /** Typed links written (all relations). */
  links: number;
  /**
   * W3b amendment (ADR 0114): places contained in another place by where their page sat in LegendKeeper (under its
   * index, or its "… Regions" or "… Settlements & Locations" folder): `contained_in`, undated. Never control or
   * sovereignty. `given`: places whose own sidebar already said, left as they were.
   */
  containment?: { derived: number; given: number; examples: string[] };
  /**
   * W2a.2 (ADR 0107): the sidebar's link collections (Dependencies, Related Sources) as typed links, with every item
   * that did not become one and why, and the collection titles the mapping does not know (listed, never guessed).
   */
  typedLinks: {
    collections: number;
    items: number;
    byRel: Record<string, number>;
    /** Links that name a document (an entity's, or a wiki-level one). */
    toDocuments: number;
    /** W2b (part 4 item 3): links to the generated Universal Chronology, now to the wiki's chronology view. */
    toView: number;
    unknownTitles: Map<string, { collections: number; items: number; pages: string[] }>;
    unresolved: { page: string; collection: string; target: string; why: string }[];
    /** Items naming the page's own entity (no link to itself). */
    self: number;
    /** Items repeating a link already made. */
    duplicates: number;
  };
  /** W2a.2 (ADR 0107): each page's tags, read from the tree, by what became of them. */
  tags: {
    /** Where the tags were read: the repository tree, else the snapshot's copy of the page. */
    source: { tree: number; snapshot: number };
    /** Tags by group (lifecycle, placeholder, race, culture, type: dropped; free: imported), each with its counts. */
    groups: Record<string, Record<string, number>>;
    /** Free tags written, and on how many entities. */
    imported: number;
    entities: number;
    /** Race or culture tags dropped as generated, but no fact of the entity gives that value yet (for enrichment). */
    notBackedByFact: { subject: string; tag: string; group: string }[];
    /** Type tags naming a category whose type differs from the entity's. */
    typeDisagrees: { subject: string; tag: string; type: string }[];
    /** Tags on pages not imported as an entity's (working, wiki-level and the like): not read. */
    skippedPages: number;
  };
  /** W2a.2: body collections converted to lists of mentions, and those dropped as navigation (by evidence). */
  collections: { converted: number; items: number; navigation: Record<string, number> };
  /** W2a.2: wiki-level documents (governance, guide, narrative) with the page or tab each came from. */
  wikiDocuments: { kind: string; name: string; folder: string; page: string; tab: string | null }[];
  /** W2a.2: the root's tabs the pack does not name as governance (imported as guides unless plainly narrative). */
  unlistedTabs: { name: string; kind: string }[];
  /** W2a.2: event pages and timeline events that are likely the same event (never merged; for enrichment). */
  eventPairs: { eventPage: string; timelineEvent: string; why: string }[];
  governance: string[];
  working: { page: string; subject: string | null }[];
  drafts: number;
  content: {
    notImported: { page: string; kind: string; reason: string; count: number }[];
    droppedMarks: Record<string, number>;
    flattened: Record<string, number>;
    mergedCells: number;
    images: number;
    links: number;
    pageLinks: number;
    /** W2b (part 4 item 3): mentions and page links to the generated Universal Chronology, now to its view. */
    viewLinks: number;
    /** W2b.1: LegendKeeper image addresses in the words, rewritten to the wiki's own image (held locally). */
    proseAddresses: number;
  };
  sidebarImages: { page: string; asset: string | null; local: boolean }[];
  images: { inDocuments: number; inSidebars: number; library: number };
  /** W2b (ADR 0108): the owner's identity rulings obeyed, and other characters with the same pattern (candidates). */
  identity: {
    rulings: {
      ruling: string;
      person: string;
      applied: boolean;
      why: string;
      incarnations: { name: string; pages: string[] }[];
      person_pages?: string[];
      merged: string[];
      unmatched: string[];
    }[];
    candidates: { subject: string; why: string; pages: string[] }[];
    /** Rulings this run recorded in the wiki (new, or a new version). */
    recorded?: string[];
  };
  /**
   * W2b (part 4, item 6; amendment A): pages W2a.2's whole-string Subject comparison split from their index and the
   * resolved Subject joined again, and the standing list of likely splits (never merged).
   */
  grouping: {
    rejoined: { page: string; subject: string; joined: string; how: string }[];
    likelySplits: { type: string; names: [string, string]; why: string }[];
    /**
     * W2b.2 (ADR 0110): the generic grouping rules' joins (G1 the same Subject and type in the same place, G2 a Subject
     * naming exactly one entity of the page's type, G3 the entity's name with more words inside its subtree), each page
     * with the entity it joined; the candidates the rules declined (for enrichment); the owner's grouping rulings; and
     * each Reference Type's classification (defines an entity of its own, or is an entity's document), and why.
     */
    joins: { rule: 'G1' | 'G2' | 'G3'; page: string; entity: string; type: string; how: string }[];
    declined: { rule: 'G1' | 'G2' | 'G3'; page: string; why: string }[];
    rulings: {
      ruling: string;
      entity: string;
      type: string;
      applied: boolean;
      how: string;
      pages: string[];
      unmatched: string[];
    }[];
    types: { referenceType: string; defines: boolean; source: 'pack' | 'import'; why: string }[];
  };
  /**
   * W2b.2 (ADR 0110): every relationship still short of two participants, with the parts of its Subject (and page name)
   * that resolved to no entity, or to several.
   */
  relationships: {
    short: { relationship: string; page: string; found: number; unresolved: string[] }[];
  };
  /**
   * W4b.1 (ADR 0120): the import's own questions for the owner (a mononym's surname), each about its point. Before
   * W4c.6 this also counted the "Unresolved Material" items, by page (`pages` stays, empty).
   */
  questions: { created: number; pages: { page: string; count: number }[] };
  /** W2b (amendment D), W4c.6 (ADR 0127): unresolved points: each "Unresolved Material" item, by page, and each fact's. */
  points: { created: number; pages: { page: string; count: number }[] };
  /** W2b: the image pass (absent when it did not run). */
  imagePass?: ImagesReport;
  mentions: {
    total: number;
    resolved: number;
    /** Each with why: `not imported (<disposition>)` for a page the import did not bring in, or `missing`. */
    unresolved: { page: string; words: string; target: string; why: string }[];
  };
  facts: {
    mapped: number;
    written: number;
    structure: number;
    unestablished: number;
    dropped: Map<string, number>;
    unknownFields: Map<string, { count: number; pages: string[] }>;
    unmapped: { page: string; key: string; value: string; why: string }[];
    /**
     * W2b (ADR 0108, part 4 item 2): a relationship page's copies of its participants' identity (Naming Culture, Family /
     * Surname, Personal / Given Name), dropped as duplicates; listed where the copy is none of its participants' own.
     */
    identityCopies: {
      dropped: number;
      /** W2b.1: copies that are placeholders (“Not applicable …”, “jointly owned”), agreeing with everyone. */
      placeholders: number;
      /** W3b (ADR 0114): copies that defer (“unknown”, “separately owned”), agreeing with anything. */
      deferrals?: number;
      /** W3b: the disagreements as open findings on their participants (raised now, open in all, resolved now). */
      findings?: { raised: number; open: number; resolved: number };
      disagree: {
        page: string;
        key: string;
        value: string;
        participants: { participant: string; values: string[] }[];
        /** W2b.2: the participants it disagrees with (a part naming a participant counts only for them). */
        disagreeing?: string[];
      }[];
      /**
       * W2b.2 (ADR 0110): copies that could not be compared (a relationship with no resolved participant, or none with a
       * value of their own): not disagreements, listed apart.
       */
      notCompared?: {
        page: string;
        key: string;
        value: string;
        why: string;
        participants: { participant: string; values: string[] }[];
      }[];
      /**
       * W3b.1 (ADR 0116): the findings, one per participant and field: the vocabulary terms the pages give them that
       * are not theirs (with “(earlier)” or “(adopted)” where the copy marks them), their own values, and every page
       * behind it (`support`: a page that says the term of nobody in particular).
       */
      grouped?: {
        participant: string;
        key: string;
        property: string;
        terms: string[];
        own: string[];
        pages: { page: string; value: string; support?: boolean }[];
        text: string;
      }[];
      /** W3b.1: earlier or adopted values the pages name that the participant's facts don't record: for enrichment. */
      enrichment?: {
        participant: string;
        key: string;
        property: string;
        value: string;
        kind: 'earlier' | 'adopted';
        pages: string[];
        text: string;
      }[];
    };
  };
  lifeDates: {
    imported: number;
    conflicting: { subject: string; kind: string; values: string[] }[];
    unreadable: { subject: string; kind: string; value: string }[];
    /** Legacy era dates (1E–4E) converted through LEGACY_ERA_MAP, to the year. */
    legacy: { subject: string; kind: string; converted: string }[];
    /** The consistency check's notes of a missing date ("born: unestablished"): not readings, counted. */
    gaps: number;
    other: { kind: string; count: number }[];
  };
  names: {
    former: number;
    /**
     * W3b.2: placeholders in name fields (“None established” as an alias, a former name, a surname or a given name):
     * no fact was made of them. Values, the entities they were on, and a few examples.
     */
    placeholders?: { values: number; entities: number; examples: string[] };
    /**
     * W4a (ADR 0119, L2): surnames saying the person has none because their name is a mononym: each made an established
     * fact, “no surname (mononym)” (a settled absence, not an unknown). The entities and a few examples.
     */
    mononyms?: { entities: number; examples: string[] };
    /**
     * W4b.1 (ADR 0120): the owner's mononym ruling (14 December 2026). Surnames saying the surname is not established
     * (“None established (mononym)”): each an unresolved surname, its words the note, with an open question for
     * enrichment to settle. Surnames saying it is settled stay in `mononyms` (an established absence).
     */
    unresolvedSurnames?: { entities: number; examples: string[] };
  };
  /**
   * W4b.1 (ADR 0120): the narrative pages as structured narrative documents: stories, acts, plans, chapters and life
   * maps; the narrative documents left unstructured (not a story's page); plans' Question Gates as imported; sidebar
   * dates the calendar could not read.
   */
  narrative?: {
    stories: number;
    acts: number;
    plans: number;
    chapters: number;
    lifeMaps: number;
    unstructured: string[];
    gates?: { open: number; closed: number };
    unreadableDates?: number;
  };
  /** W4b.1: LegendKeeper-era guides marked superseded, with the old tools each names. */
  supersededGuides?: { name: string; tools: string[] }[];
  events: {
    total: number;
    dated: number;
    undated: { event: string; why: string }[];
    /** W2a.1: chronology table rows with no timeline event, imported as events of their own. */
    fromTableRows: number;
    /** W2a.1: timeline placeholders, which are not events (skipped). */
    placeholders: number;
    /**
     * W2b.2 (ADR 0110): the chronology tables' rows (those with an event cell), how many the chronology check's own
     * pairing gives a timeline event, and how each pair was made.
     */
    tableRows?: { rows: number; paired: number; pairedBy: Record<string, number> };
  };
  rulings: { imported: number; skipped: { item: string; why: string }[] };
  retired: number;
  revisions: number;
  /** A subject that could not be written; `pages` (W2b.1): the pages it leaves out of the wiki, after a second try. */
  failures: { subject: string; why: string; pages?: string[] }[];
  /** W2b.1: subjects that failed at first and were written on the second try (what they referred to came later). */
  retried: string[];
  /** W2b.1: references to a subject merged away (by an identity ruling) sent to the entity it was merged into. */
  redirected: number;
  /** The drift check: subjects whose pages changed since the import. */
  drift: { subject: string; why: string }[];
  warnings: string[];
  /** W2a.1 (ADR 0106): the plan (every page's disposition and type, before anything is written). */
  plan: PlanSummary | null;
  /** W2a.1: why the sanity guard refused to write (empty: it did not). */
  refused: string[];
}

export function emptyReport(wiki: string, kind: ImportReport['kind']): ImportReport {
  return {
    wiki,
    project: '',
    kind,
    startedAt: new Date().toISOString(),
    finishedAt: '',
    ms: 0,
    createdWiki: false,
    snapshot: null,
    pages: { total: 0, byDisposition: {} },
    notImported: [],
    unclassified: [],
    unknownReferenceTypes: new Map(),
    enrichment: [],
    types: [],
    entities: { created: 0, written: 0, updated: 0, unchanged: 0, byType: {} },
    documents: { total: 0, deleted: 0 },
    blocks: { total: 0, written: 0, reborn: 0 },
    links: 0,
    typedLinks: {
      collections: 0,
      items: 0,
      byRel: {},
      toDocuments: 0,
      toView: 0,
      unknownTitles: new Map(),
      unresolved: [],
      self: 0,
      duplicates: 0,
    },
    tags: {
      source: { tree: 0, snapshot: 0 },
      groups: {},
      imported: 0,
      entities: 0,
      notBackedByFact: [],
      typeDisagrees: [],
      skippedPages: 0,
    },
    collections: { converted: 0, items: 0, navigation: {} },
    wikiDocuments: [],
    unlistedTabs: [],
    eventPairs: [],
    governance: [],
    working: [],
    drafts: 0,
    content: {
      notImported: [],
      droppedMarks: {},
      flattened: {},
      mergedCells: 0,
      images: 0,
      links: 0,
      pageLinks: 0,
      viewLinks: 0,
      proseAddresses: 0,
    },
    sidebarImages: [],
    images: { inDocuments: 0, inSidebars: 0, library: 0 },
    identity: { rulings: [], candidates: [] },
    grouping: { rejoined: [], likelySplits: [], joins: [], declined: [], rulings: [], types: [] },
    relationships: { short: [] },
    questions: { created: 0, pages: [] },
    points: { created: 0, pages: [] },
    mentions: { total: 0, resolved: 0, unresolved: [] },
    facts: {
      mapped: 0,
      written: 0,
      structure: 0,
      unestablished: 0,
      dropped: new Map(),
      unknownFields: new Map(),
      unmapped: [],
      identityCopies: { dropped: 0, placeholders: 0, deferrals: 0, disagree: [], notCompared: [] },
    },
    lifeDates: { imported: 0, conflicting: [], unreadable: [], legacy: [], gaps: 0, other: [] },
    names: { former: 0 },
    events: { total: 0, dated: 0, undated: [], fromTableRows: 0, placeholders: 0 },
    rulings: { imported: 0, skipped: [] },
    retired: 0,
    revisions: 0,
    failures: [],
    retried: [],
    redirected: 0,
    drift: [],
    warnings: [],
    plan: null,
    refused: [],
  };
}

export function finishReport(r: ImportReport, ms: number): void {
  r.finishedAt = new Date().toISOString();
  r.ms = ms;
}

/** The report as plain JSON (maps as objects). */
export function reportJson(r: ImportReport): unknown {
  return JSON.parse(
    JSON.stringify(r, (_k, v: unknown) =>
      v instanceof Map ? Object.fromEntries(v as Map<string, unknown>) : v,
    ),
  );
}

/** The content not imported, grouped by block kind and reason (most first). */
export function contentByKind(
  r: Pick<ImportReport, 'content'>,
): { kind: string; reason: string; count: number; pages: number }[] {
  const by = new Map<string, { kind: string; reason: string; count: number; pages: Set<string> }>();
  for (const x of r.content.notImported) {
    const k = `${x.kind}\u0000${x.reason}`;
    const g = by.get(k) ?? { kind: x.kind, reason: x.reason, count: 0, pages: new Set<string>() };
    g.count += x.count;
    g.pages.add(x.page);
    by.set(k, g);
  }
  return [...by.values()]
    .map((g) => ({ kind: g.kind, reason: g.reason, count: g.count, pages: g.pages.size }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.reason.localeCompare(b.reason));
}

const count = <T>(xs: readonly T[], key: (x: T) => string): [string, number][] => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};
const top = (o: Record<string, number>, k = 8): string =>
  Object.entries(o)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, k)
    .map(([t, c]) => `${t} ${c.toLocaleString('en-GB')}`)
    .join(', ');

/**
 * W2a.2 (ADR 0107): what the first real import's summary did not name: the unknown sidebar fields, the unmapped facts
 * by field, the unresolved mentions by reason, the typed links, the free tags, the collections, the wiki-level documents
 * and the event pairs.
 */
/** W2b (part 4 item 5): the mentions and typed links whose target page is not in the snapshots. */
export function missingTargets(r: ImportReport): {
  mentions: { page: string; words: string; target: string }[];
  links: { page: string; collection: string; target: string }[];
} {
  return {
    mentions: r.mentions.unresolved
      .filter((u) => u.why === 'target missing (not in the snapshots)')
      .map((u) => ({
        page: u.page,
        words: u.words,
        target: u.target.replace(/ \(not in the snapshot\)$/, ''),
      })),
    links: r.typedLinks.unresolved
      .filter((u) => u.why === 'missing: the page is not in the snapshots')
      .map((u) => ({ page: u.page, collection: u.collection, target: u.target })),
  };
}

export function detailLines(r: ImportReport): string[] {
  const n = (x: number) => x.toLocaleString('en-GB');
  const lines: string[] = [];
  if (r.facts.unknownFields.size) {
    lines.push(
      `Unknown sidebar fields (${r.facts.unknownFields.size}; not imported, listed for the mapping):`,
    );
    for (const [k, v] of [...r.facts.unknownFields.entries()].sort((a, b) => b[1].count - a[1].count))
      lines.push(`  - “${k}”: ${n(v.count)} rows (e.g. ${v.pages.slice(0, 3).join('; ')})`);
  }
  if (r.facts.unmapped.length) {
    lines.push(`Unmapped facts (${n(r.facts.unmapped.length)}), by field:`);
    const byKey = new Map<string, Map<string, number>>();
    for (const u of r.facts.unmapped) {
      const m = byKey.get(u.key) ?? new Map<string, number>();
      m.set(u.why, (m.get(u.why) ?? 0) + 1);
      byKey.set(u.key, m);
    }
    for (const [k, m] of [...byKey.entries()].sort(
      (a, b) => [...b[1].values()].reduce((x, y) => x + y, 0) - [...a[1].values()].reduce((x, y) => x + y, 0),
    ))
      lines.push(
        `  - ${k}: ${n([...m.values()].reduce((x, y) => x + y, 0))} (${[...m.entries()].map(([w, c]) => `${n(c)} ${w}`).join('; ')})`,
      );
  }
  const ic = r.facts.identityCopies;
  if (ic.dropped) {
    const grouped = ic.grouped ?? [];
    const notes = ic.enrichment ?? [];
    lines.push(
      `Identity copies on relationship pages (${n(ic.dropped)}; Naming Culture, Family / Surname, Personal / Given Name): dropped as duplicates of the participants' own facts; ${n(ic.placeholders ?? 0)} placeholders; ${n(ic.deferrals ?? 0)} deferrals; ${n(ic.notCompared?.length ?? 0)} not compared (no participant to compare with); ${n(ic.disagree.length)} give a participant a term of the field's vocabulary that is not theirs, as ${n(grouped.length)} findings, one per participant and field${ic.findings ? ` (open findings on the participants: ${n(ic.findings.open)}, ${n(ic.findings.raised)} raised and ${n(ic.findings.resolved)} resolved by this run)` : ''}${grouped.length ? ':' : '.'}`,
    );
    for (const g of grouped)
      lines.push(
        `  - ${g.participant}, ${g.key}: ${g.terms.map((t) => `“${t}”`).join(', ')} against ${g.own.length ? g.own.map((v) => `“${v}”`).join(', ') : 'none'}, on ${g.pages.length === 1 ? '' : `${n(g.pages.length)} pages: `}${g.pages.map((p) => `${p.page} (“${p.value}”${p.support ? ', of nobody in particular' : ''})`).join('; ')}`,
      );
    if (notes.length) {
      lines.push(
        `  Enrichment notes (${n(notes.length)}; earlier or adopted values the pages name that the participants' facts don't record; not findings):`,
      );
      for (const x of notes) lines.push(`  - ${x.text}`);
    }
    if (ic.notCompared?.length) {
      lines.push(`  Not compared (${n(ic.notCompared.length)}; not disagreements):`);
      for (const d of ic.notCompared) lines.push(`  - ${d.page}: ${d.key} “${d.value}” (${d.why})`);
    }
  }
  // W2b (part 4 item 6; amendment A): pages rejoined to their subject, and the likely splits left (never merged).
  if (r.grouping.rejoined.length) {
    lines.push(
      `Pages rejoined to their subject by resolving the Subject (${n(r.grouping.rejoined.length)}; W2a.2's literal Subject check had made each its own entity):`,
    );
    for (const g of r.grouping.rejoined)
      lines.push(`  - ${g.page} → ${g.joined} (Subject “${g.subject}”: ${g.how})`);
  }
  // W2b.2 (ADR 0110): the grouping rules' joins (each page and its entity in the JSON), what they declined, the owner's
  // grouping rulings and the Reference Types' classification.
  const gr = r.grouping;
  if (gr.joins?.length || gr.declined?.length) {
    const by = (rule: string) => gr.joins.filter((j) => j.rule === rule).length;
    lines.push(
      `Grouping rules: ${n(gr.joins.length)} pages joined their entity (G1 the same Subject and type in the same place ${n(by('G1'))}; G2 a Subject naming one entity of its type ${n(by('G2'))}; G3 the entity's name with more words, inside its subtree ${n(by('G3'))}); ${n(gr.declined.length)} candidates declined (listed for enrichment; each in the JSON).`,
    );
    for (const j of gr.joins.slice(0, 40)) lines.push(`  - ${j.rule}: ${j.page} → ${j.entity} (${j.how})`);
    if (gr.joins.length > 40) lines.push(`  … and ${n(gr.joins.length - 40)} more joins (in the JSON).`);
    for (const d of gr.declined.slice(0, 40)) lines.push(`  - ${d.rule} declined: ${d.page}: ${d.why}`);
    if (gr.declined.length > 40)
      lines.push(`  … and ${n(gr.declined.length - 40)} more declined (in the JSON).`);
  }
  for (const x of gr.rulings ?? [])
    lines.push(
      `Grouping ruling “${x.ruling}”: ${x.applied ? 'applied' : 'NOT applied'}: ${x.entity} (${x.type}) from ${x.how}, ${n(x.pages.length)} pages${x.unmatched.length ? `; names matching nothing: ${x.unmatched.join(', ')}` : ''}.`,
    );
  if (gr.types?.length) {
    const docs = gr.types.filter((t) => !t.defines);
    const derived = gr.types.filter((t) => t.source === 'import');
    lines.push(
      `Reference Types: ${n(gr.types.length - docs.length)} define an entity of their own, ${n(docs.length)} are an entity's documents (G2 joins through a dropped descriptor only these); ${n(derived.length)} decided from the import, as the pack does not say${derived.length ? ':' : '.'}`,
    );
    for (const t of derived)
      lines.push(`  - ${t.referenceType}: ${t.defines ? 'defines' : 'document'} (${t.why})`);
  }
  if (r.grouping.likelySplits.length) {
    lines.push(`Likely splits (${n(r.grouping.likelySplits.length)}; never merged, for the owner):`);
    for (const g of r.grouping.likelySplits)
      lines.push(`  - ${g.type}: ${g.names[0]} / ${g.names[1]} (${g.why})`);
  }
  if (r.relationships?.short.length) {
    lines.push(
      `Relationships short of two participants (${n(r.relationships.short.length)}; for enrichment):`,
    );
    for (const x of r.relationships.short)
      lines.push(
        `  - ${x.page}: ${x.found} found${x.unresolved.length ? `; not resolved: ${x.unresolved.join('; ')}` : ''}`,
      );
  }
  // W2b (amendment B): the owner's identity rulings, and characters that look alike (candidates, never inferred).
  for (const x of r.identity.rulings)
    lines.push(
      `Identity ruling “${x.ruling}”: ${x.applied ? 'applied' : 'NOT applied'} to ${x.person}${x.why ? ` (${x.why})` : ''}; incarnations ${x.incarnations.map((i) => `${i.name} (${i.pages.length} pages)`).join(', ') || 'none'}${x.unmatched.length ? `; names matching no page: ${x.unmatched.join(', ')}` : ''}.`,
    );
  if (r.identity.candidates.length) {
    lines.push(
      `Characters that may be one person in several lives (${n(r.identity.candidates.length)}; candidates for an owner's ruling, never inferred):`,
    );
    for (const c of r.identity.candidates) lines.push(`  - ${c.subject}: ${c.why}`);
  }
  if (r.points.created)
    lines.push(
      `Unresolved points: ${n(r.points.created)}, ${n(r.points.pages.reduce((a, p) => a + p.count, 0))} from “Unresolved Material” on ${n(r.points.pages.length)} pages.`,
    );
  if (r.questions.created) lines.push(`Questions for the owner: ${n(r.questions.created)}.`);
  // W2b (ADR 0108, part 4 item 5): every mention and typed link whose target is not in the snapshots, with its page.
  const gone = missingTargets(r);
  if (gone.mentions.length || gone.links.length) {
    lines.push(
      `Targets not in the snapshots (${n(gone.mentions.length)} mentions, ${n(gone.links.length)} typed links; the words are kept as text):`,
    );
    for (const m of gone.mentions) lines.push(`  - mention on ${m.page}: “${m.words}” → ${m.target}`);
    for (const l of gone.links) lines.push(`  - link on ${l.page} (${l.collection}) → ${l.target}`);
  }
  if (r.mentions.unresolved.length) {
    lines.push(
      `Unresolved mentions (${n(r.mentions.unresolved.length)}), by reason (their words are kept as text):`,
    );
    for (const [why, c] of count(r.mentions.unresolved, (u) => u.why)) lines.push(`  - ${why}: ${n(c)}`);
  }
  if (r.containment)
    lines.push(
      `Containment from the LegendKeeper hierarchy: ${n(r.containment.derived)} places contained_in the place whose index (or Regions or Settlements & Locations folder) they sat under, undated; ${n(r.containment.given)} already said by their own sidebar.${r.containment.examples.length ? ` E.g. ${r.containment.examples.join('; ')}.` : ''}`,
    );
  const tl = r.typedLinks;
  lines.push(
    `Typed links: ${n(r.links)} written from ${n(tl.collections)} sidebar link collections (${n(tl.items)} items): ${
      Object.entries(tl.byRel)
        .sort()
        .map(([k, v]) => `${k} ${n(v)}`)
        .join(', ') || 'none'
    }; ${n(tl.toDocuments)} name a document; ${n(tl.toView)} point at the generated chronology view (wiki:view/chronology); ${n(tl.self)} items naming the page's own entity and ${n(tl.duplicates)} repeats skipped; ${n(tl.unresolved.length)} items not linked.`,
  );
  if (tl.unresolved.length)
    for (const [why, c] of count(tl.unresolved, (u) => u.why)) lines.push(`  - not linked, ${why}: ${n(c)}`);
  if (tl.unknownTitles.size) {
    lines.push(
      `Sidebar link collections with a title the mapping does not know (not imported, never guessed):`,
    );
    for (const [k, v] of tl.unknownTitles)
      lines.push(
        `  - “${k}”: ${n(v.collections)} collections, ${n(v.items)} items (e.g. ${v.pages.slice(0, 3).join('; ')})`,
      );
  }
  const tg = r.tags;
  const groupTotal = (g: string) => Object.values(tg.groups[g] ?? {}).reduce((a, b) => a + b, 0);
  lines.push(
    `Tags (read from the tree for ${n(tg.source.tree)} pages, from the snapshot for ${n(tg.source.snapshot)}): ${n(tg.imported)} free tags imported on ${n(tg.entities)} entities${groupTotal('free') ? ` (${top(tg.groups.free ?? {})})` : ''}.`,
  );
  for (const [g, why] of [
    ['lifecycle', 'lifecycle and continuity tags'],
    ['placeholder', 'never-tags (placeholders)'],
    ['race', 'race tags (generated from the species fact)'],
    ['culture', 'naming culture tags (generated from the naming culture fact)'],
    ['type', 'type tags (generated from the type)'],
  ] as const)
    if (groupTotal(g)) lines.push(`  - dropped, ${why}: ${n(groupTotal(g))} (${top(tg.groups[g] ?? {})})`);
  if (tg.notBackedByFact.length)
    lines.push(
      `  - of those, ${n(tg.notBackedByFact.length)} race or culture tags no fact of the entity gives yet (listed in the JSON, for enrichment)`,
    );
  if (tg.typeDisagrees.length)
    lines.push(
      `  - ${n(tg.typeDisagrees.length)} type tags name another type than the entity's (in the JSON)`,
    );
  if (tg.skippedPages)
    lines.push(`  - tags of ${n(tg.skippedPages)} pages not imported as an entity's were not read`);
  const nav = Object.values(r.collections.navigation).reduce((a, b) => a + b, 0);
  if (r.collections.converted || nav) {
    lines.push(
      `Body collections: ${n(r.collections.converted)} converted to lists of mentions (${n(r.collections.items)} items); ${n(nav)} dropped as navigation:`,
    );
    for (const [why, c] of Object.entries(r.collections.navigation)) lines.push(`  - ${why}: ${n(c)}`);
  }
  if (r.wikiDocuments.length) {
    const kinds = count(r.wikiDocuments, (d) => d.kind);
    lines.push(
      `Wiki-level documents: ${kinds.map(([k, c]) => `${k} ${n(c)}`).join(', ')} (no entities, no facts).`,
    );
    for (const d of r.wikiDocuments.filter((x) => x.kind !== 'governance'))
      lines.push(`  - ${d.kind}: ${d.folder ? `${d.folder} › ` : ''}${d.name}`);
  }
  if (r.unlistedTabs.length)
    lines.push(
      `The root's tabs the pack does not name (${r.unlistedTabs.length}): ${r.unlistedTabs.map((t) => `${t.name} (${t.kind})`).join('; ')}.`,
    );
  if (r.eventPairs.length) {
    lines.push(
      `Event pages and timeline events likely the same event (${n(r.eventPairs.length)}; never merged, for enrichment):`,
    );
    for (const p of r.eventPairs.slice(0, 30))
      lines.push(`  - ${p.eventPage} ↔ ${p.timelineEvent} (${p.why})`);
    if (r.eventPairs.length > 30) lines.push(`  … and ${n(r.eventPairs.length - 30)} more (in the JSON).`);
  }
  return lines;
}

/** A short summary in words (the command's output; the JSON has everything). */
export function summarise(r: ImportReport): string {
  const lines: string[] = [];
  const n = (x: number) => x.toLocaleString('en-GB');
  if (r.refused.length) {
    lines.push(
      `REFUSED: the import of ${r.project} into the wiki “${r.wiki}” wrote nothing, because its plan is implausible:`,
      ...r.refused.map((x) => `  - ${x}`),
      'Run it with --plan to see every page’s disposition and what claimed it; the thresholds are settings (WIKI_IMPORT_*).',
      '',
    );
    if (r.plan) lines.push(summarisePlan(r.plan));
    return lines.join('\n');
  }
  lines.push(
    `${r.kind === 'check' ? 'Drift check' : 'Import'} of ${r.project} into the wiki “${r.wiki}”${r.snapshot ? ` from snapshot ${r.snapshot.newest} (base ${r.snapshot.base}, ${r.snapshot.changes} change snapshots)` : ''}: ${(r.ms / 1000).toFixed(1)} s.`,
  );
  lines.push(
    `Pages: ${n(r.pages.total)} (${Object.entries(r.pages.byDisposition)
      .sort()
      .map(([k, v]) => `${k} ${n(v)}`)
      .join(', ')}).`,
  );
  // W2a.2: an entity is first created (a batch revision makes every new one), then written with its documents and
  // facts; "updated" counts only entities whose pages changed since an earlier import.
  lines.push(
    `Entities: ${n(r.entities.created)} new (created in batches, then filled with their documents and facts); ${n(r.entities.written)} written for the first time, ${n(r.entities.updated)} changed since an earlier import, ${n(r.entities.unchanged)} unchanged. Revisions: ${n(r.revisions)}.`,
  );
  lines.push(
    `Documents: ${n(r.documents.total)}; blocks ${n(r.blocks.total)} (${n(r.blocks.written)} written); governance documents ${r.governance.length}; Working pages ${r.working.length} (${r.drafts} drafts written).`,
  );
  if (r.narrative)
    lines.push(
      `Narratives: ${r.narrative.stories} ${r.narrative.stories === 1 ? 'story' : 'stories'}, ${r.narrative.acts} acts, ${r.narrative.plans} chapter plans, ${r.narrative.chapters} chapters, ${r.narrative.lifeMaps} life maps, as structured narrative documents${r.narrative.gates ? ` (Question Gates: ${r.narrative.gates.open} open, ${r.narrative.gates.closed} closed)` : ''}${r.narrative.unstructured.length ? `; unstructured: ${r.narrative.unstructured.slice(0, 5).join('; ')}` : ''}${r.narrative.unreadableDates ? `; ${r.narrative.unreadableDates} sidebar dates unreadable` : ''}.${r.supersededGuides?.length ? ` Guides marked superseded: ${r.supersededGuides.map((g) => g.name).join('; ')}.` : ''}`,
    );
  lines.push(
    `Mentions: ${n(r.mentions.total)}, ${n(r.mentions.resolved)} resolved, ${n(r.mentions.unresolved.length)} unresolved. Facts: ${n(r.facts.mapped)} mapped, ${n(r.facts.unmapped.length)} unmapped, ${r.facts.unknownFields.size} unknown sidebar fields.`,
  );
  lines.push(
    `Events: ${n(r.events.total)} (${n(r.events.dated)} dated; ${n(r.events.fromTableRows)} from chronology table rows with no timeline event; ${n(r.events.placeholders)} timeline placeholders skipped)${r.events.tableRows ? `; chronology table rows ${n(r.events.tableRows.rows)}, ${n(r.events.tableRows.paired)} paired with their timeline event by the chronology check's pairing` : ''}. Life dates: ${r.lifeDates.imported} imported, ${r.lifeDates.conflicting.length} conflicting, ${r.lifeDates.unreadable.length} unreadable, ${r.lifeDates.gaps} gaps. Former names: ${r.names.former}.${r.names.placeholders ? ` Placeholder names (no fact made): ${n(r.names.placeholders.values)} on ${n(r.names.placeholders.entities)} entities (${r.names.placeholders.examples.slice(0, 3).join('; ')}).` : ''}${r.names.mononyms ? ` Mononyms, settled (no surname, an established absence): ${n(r.names.mononyms.entities)} (${r.names.mononyms.examples.slice(0, 3).join('; ')}).` : ''}${r.names.unresolvedSurnames ? ` Surnames not established (unresolved, each with a question for enrichment): ${n(r.names.unresolvedSurnames.entities)} (${r.names.unresolvedSurnames.examples.slice(0, 3).join('; ')}).` : ''} Rulings: ${r.rulings.imported}. Retired descriptions: ${r.retired}.`,
  );
  const ip = r.imagePass;
  if (r.content.proseAddresses)
    lines.push(
      `LegendKeeper image addresses in the words rewritten to the wiki's own image: ${n(r.content.proseAddresses)} (any left, for images not held, are counted by the completeness report).`,
    );
  if (!ip)
    lines.push(
      `Images: ${n(r.images.inDocuments)} in documents, ${n(r.images.inSidebars)} in sidebars, ${n(r.images.library)} library assets; no image pass ran (they stay awaiting download).`,
    );
  else {
    // W2b (ADR 0108): the image pass, plainly.
    lines.push(
      `Images: ${n(ip.listed.total)} listed (library ${n(ip.listed.library)}, documents ${n(ip.listed.document)}, maps ${n(ip.listed.map)}, sidebars ${n(ip.listed.sidebar)}, page entries only ${n(ip.listed.page)}); ${n(ip.local)} local, ${n(ip.missing.length)} missing, ${n(ip.refused.length)} refused. Bytes: ${n(ip.bytes.fromSnapshots)} from the snapshots, ${n(ip.bytes.fetched)} fetched through the governor, ${n(ip.bytes.reused)} already held. Files: ${n(ip.files.written)} written (${n(ip.files.converted)} converted to WebP, ${n(ip.files.webpPassthrough)} WebP kept byte for byte), ${n(ip.files.total)} in all, ${n(ip.files.shared)} shared by several assets. ${(ip.ms.total / 1000).toFixed(1)} s.`,
      `Image entities: ${n(ip.entities.total)} (${n(ip.entities.created)} new, ${n(ip.entities.updated)} changed, ${n(ip.entities.unchanged)} unchanged); depicting someone ${n(ip.depicts.images)}, nobody yet ${n(ip.depicts.none)}; authority: ${n(ip.authority.unreviewed)} Unreviewed, ${n(ip.authority.ruled)} ruled by the owner${ip.authority.rulingsUsed.length ? ` (${ip.authority.rulingsUsed.join(', ')})` : ' (no approval record exists)'}; period: ${n(ip.period.images)} with one, ${n(ip.period.dated)} dated.`,
    );
    // W2b.1 (ADR 0109): the images each ruling covers.
    for (const b of ip.authority.byRuling ?? [])
      lines.push(
        `  - ruling ${b.key} (${b.form === 'page_type' ? `page type, ${n(b.pages ?? 0)} pages` : 'one entity'}): covers ${n(b.covers)} images, decides ${n(b.decides)}${b.covers > b.decides ? ` (${n(b.covers - b.decides)} decided by another ruling)` : ''}.`,
      );
    for (const m of ip.missing.slice(0, 20))
      lines.push(
        `  - missing: ${m.asset ?? m.ref} on ${m.pages.slice(0, 2).join('; ') || 'the library'}: ${m.why}`,
      );
    if (ip.missing.length > 20)
      lines.push(`  … and ${n(ip.missing.length - 20)} more missing (in the JSON).`);
    for (const m of ip.refused.slice(0, 20))
      lines.push(
        `  - refused: ${m.asset ?? m.ref} on ${m.pages.slice(0, 2).join('; ') || 'the library'}: ${m.why}`,
      );
    for (const u of ip.period.undated.slice(0, 20))
      lines.push(`  - period kept undated: ${u.page}: “${u.text}”`);
  }
  lines.push(...detailLines(r));
  for (const x of r.notImported)
    lines.push(`Not imported — ${x.disposition}: ${n(x.count)} pages (${x.reason}).`);
  if (r.unclassified.length)
    lines.push(`Unclassified: ${r.unclassified.length} pages (holding type “unclassified”).`);
  if (r.content.notImported.length) {
    lines.push(
      `Content not imported: ${n(r.content.notImported.reduce((a, x) => a + x.count, 0))} blocks or pieces on ${n(new Set(r.content.notImported.map((x) => x.page)).size)} pages (each page in the JSON), by kind and reason:`,
    );
    for (const g of contentByKind(r))
      lines.push(`  - ${g.kind}: ${n(g.count)} on ${n(g.pages)} pages (${g.reason}).`);
  }
  if (r.plan) {
    const table = dispositionTable(r.plan);
    if (table.length) lines.push('Pages by type and disposition:', ...table.map((l) => `  ${l}`));
  }
  if (r.drift.length) lines.push(`Drift: ${r.drift.length} subjects differ from the wiki.`);
  for (const f of r.failures)
    lines.push(
      `FAILED: ${f.subject}: ${f.why}${f.pages?.length ? ` Not in the wiki: its ${f.pages.length} page${f.pages.length === 1 ? '' : 's'} (${f.pages.join('; ')}).` : ''}`,
    );
  if (r.retried.length) lines.push(`Written on a second try (${r.retried.length}): ${r.retried.join('; ')}.`);
  if (r.redirected) lines.push(`References to merged subjects redirected: ${r.redirected}.`);
  for (const w of r.warnings) lines.push(`Warning: ${w}`);
  return lines.join('\n');
}
