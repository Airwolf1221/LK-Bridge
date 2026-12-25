/**
 * Revisions (W1, ADR 0104 decision 9; design 3C, 3D, 5C). A revision is a list of operations. Adding an operation
 * records the version of every existing block, fact, entity and document it touches (its bases): agents never handle
 * versions. Applying runs every operation in one transaction (all of it or none) and fails only when another change has
 * touched one of those records since, naming it.
 *
 * A revert is itself a revision: a three-way merge of the reverted revision's before, its after and the current state.
 * A record nothing has touched since goes back; a prose block goes back word by word where the later edits touched other
 * words; any overlap becomes a question for the owner and nothing is overwritten; later work that depends on the
 * reverted change is listed.
 */
import { Dashes, replaceDashes, type Replacement } from './dashes.js';
import type { DashRepair } from './dash-repair.js';
import { tagIndex, tagKey } from './tags.js';
export { REVERTED_BY_SQL } from './reverted.js';
import { SideEffects, type Stmt } from './side-effects.js';
import { NAME_KINDS, type NameKind } from './name-kind.js';
import { refuseRepeat } from './question-repeats.js';
import { OPEN_QUESTION, SET_WITHDRAWAL_REASON } from './question-state.js';
import { insertedBy, listEntriesAddedBy, pageHoldings } from './holdings.js';
import { checkNameParts } from './checks/name-parts.js';
import {
  eventFolds,
  combinedRole,
  datesDisagree,
  joinNotes,
  spanEndFolds,
  type Fold,
} from './event-facts.js';
import {
  pairKey,
  participantRepeats,
  personIntoLifeFolds,
  personOfIn,
  repeatParts,
  unresolvedWords,
  type Repeat,
} from './participant-repeats.js';
import { checkRecurring, readRecurring, recurringSpecSchema } from './recurring.js';
import { describer } from './asof.js';
import {
  AFTER,
  afterOf,
  datedName,
  fieldRows,
  namesGiven,
  orderProblems,
  type NameRow,
} from './name-order.js';
import * as z from 'zod';
import type { Database } from 'better-sqlite3';
import {
  plainText,
  referencesOf,
  anchorTextIn,
  blockContentSchema,
  mapRuns,
  type Inline,
  fromTokens,
  mapReferences,
  normalContent,
  shapeOf,
  toTokens,
  tokenKey,
  type BlockContent,
} from './content.js';
import {
  DateProblem,
  dateSpecSchema,
  describeDate,
  mapAnchors,
  POS_MAX,
  rangeOf,
  type DateSpec,
} from './dates.js';
import { writtenDateSpec } from './written-dates.js';
import { fieldOf, type FieldDef } from './types.js';
import { ARTIST_FIELD, CREDIT_FIELDS, SOURCE_FIELD, artistInTitle, sourceProblem } from './images/credits.js';
import {
  addFieldSchema,
  addTypeSchema,
  applyTypeOp,
  checkTypeVersion,
  changeFieldSchema,
  changeTypeSchema,
  convertFieldSchema,
  removeFieldSchema,
  revertTypes,
  writeType,
} from './type-changes.js';
import { checkTypesExist, convertibleField, factsToConvert } from './convert-field.js';
import {
  cleanQuery,
  collectionItemSchema,
  collectionQuerySchema,
  collectionRow,
  LIST_MAX,
  revertCollections,
  stateOf,
  writeCollection,
  type CollectionRow,
  type CollectionQuery,
} from './collection-store.js';
import {
  freeTimelineSlug,
  laneSpecSchema,
  revertTimelines,
  TIMELINE_LANES_MAX,
  timelineRow,
  timelineStateOf,
  writeTimeline,
  type TimelineRow,
} from './timeline-store.js';
import type { LaneSpec } from './timeline-lanes.js';
import { merge3 } from './merge.js';
import { inDocumentOrder } from './document-order.js';
import {
  CERTAINTIES,
  FEATURE_TYPES,
  featureRow,
  featureStateOf,
  geometrySchema,
  MAP_TYPE,
  mapRow,
  mapStateOf,
  MEANINGS,
  paintedSchema,
  revertMaps,
  roundGeometry,
  scaleSchema,
  shapeFits,
  speedSchema,
  styleSchema,
  writeFeature,
  writeMap,
  type FeatureRow,
  type MapRow,
  type FeatureState,
  type MapState,
} from './maps/model.js';
import {
  IMAGE_LINK_RELS,
  imageLinkState,
  imageNoteState,
  regionSchema,
  writeImageLink,
  writeImageNote,
  type ImageLinkState,
  type ImageNoteState,
} from './images/records.js';
import {
  afterRevert,
  binDaysOf,
  bringsBackDeleted,
  dayWords,
  DELETED_IMAGES_AUTHOR,
  imageUses,
} from './images/bin.js';
import {
  findingsOn,
  linksTo,
  ownedFacts,
  planRetire,
  repointedKey,
  RETIRED_REASON,
  goneWords,
  type LinkRow,
} from './retire.js';
import { narrativeSchema, supersededSchema } from './narrative.js';
import { isHousekeeping } from './wording.js';
import { collecting, wikiChanged } from './events.js';
import { RevisionScope } from './scope.js';
import { fingerprint, ReadHistory, readMarkOf } from './read-marks.js';
import { stillCompeting } from './contests.js';
import { checkMapFeatures, featuresConcerned, missingMaps } from './maps/findings.js';
import { overlapFindings, overlapsOf, type Overlap } from './checks/overlaps.js';
import { eventSequence, orderDay } from './sequence.js';
import { eventsChanged, reconcileSameEvents } from './checks/same-event.js';
import { between, spread } from './order.js';
import { Findings, type FindingRow, type Found } from './checks/findings.js';
import {
  hasLooseEnds,
  LOOSE_END_REVERTED,
  LOOSE_END_WORDS_CHANGED,
  LooseEndFinder,
  looseEndsOfRevision,
  shownLooseEnds,
  type LooseEnds,
} from './loose-ends.js';
import {
  changedBy,
  checkDeductions,
  checkIntegrity,
  checkLifeSpans,
  checkProse,
  LifeSpans,
  linkNames,
  mentionSyntaxFound,
  namesPhase,
  NameRules,
  proseChanged,
  proseRecheck,
  RETROSPECTIVE,
  REVISION_KINDS,
  unlinkedNames,
  unlinkedNameKeys,
  type AlsoUnlinked,
  type Changed,
  type NameChoice,
  type NameLink,
  type UnresolvedName,
} from './checks/live.js';
import { checkCanonDocuments, entitiesOfBlocks, entitiesOfDocuments } from './checks/canon.js';
import { crossesHeading, typeChangeRefusal, typeChangeWords, type Passage } from './type-change.js';
import { bareName, editDistance, NameDictionary, nearLimit, normName } from './checks/names.js';
import {
  addressName,
  canonical,
  hasWikiTable,
  rulingStands,
  kindOfUid,
  newTouched,
  WikiError,
  WIKI_DOCUMENT_KINDS,
  DESCRIPTION_KIND,
  DESCRIPTION_MAX_CHARS,
  DESCRIPTION_NAME,
  type BlockRow,
  type BlockState,
  type DocumentRow,
  type EntityRow,
  type FactRow,
  type EntityState,
  type DocumentState,
  type FactState,
  type FactSide,
  type FactValue,
  type ItemKind,
  type ItemState,
  type Touched,
  type WikiStore,
} from './store.js';

// ------------------------------------------------------------------------------------------------- operations

/** An existing record's uid, or `$name`: a record an earlier operation of the same revision created. */
const ref = z.string().min(1);
const optDate = dateSpecSchema.nullable().optional();

export const valueSchema = z.union([
  z.object({ text: z.string().min(1) }).strict(),
  z.object({ entity: ref }).strict(),
  z.object({ date: dateSpecSchema }).strict(),
  z.object({ number: z.number() }).strict(),
  z.object({ enum: z.string().min(1) }).strict(),
  // W4g.2 (ADR 0138): a recurring date, in words (“every year on Azah 16th”, “every week on Naelia, 08:00–20:00”)
  // or as its parts.
  z.object({ recurring: z.union([z.string().min(1).max(200), recurringSpecSchema]) }).strict(),
]);
export type ValueInput = z.infer<typeof valueSchema>;

const local = z
  .string()
  .regex(/^\$[A-Za-z0-9_.:-]+$/, 'a local reference is $ followed by letters and digits');

/**
 * W2a (ADR 0105): a record's permanent uid chosen by its maker, optional and only for records an operation creates. The
 * structural import derives uids from LegendKeeper's ids (a block's from its stable, unique block id), so the same
 * snapshot gives the same uids and W6's sync can map both ways; anything else lets the store choose.
 */
const uidOf = (kind: string) =>
  z
    .string()
    .regex(
      new RegExp(`^${kind}_[0-9a-hjkmnp-tv-z]{16}$`),
      `a ${kind}_ uid of 16 Crockford base-32 characters`,
    )
    .optional();

export const opSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add_tag'), entity: ref, tag: z.string().trim().min(1) }).strict(),
  z.object({ op: z.literal('remove_tag'), entity: ref, tag: z.string().trim().min(1) }).strict(),
  /**
   * FB-040: a local ref for an entity that already exists, so a draft's later operations can name it by that ref. Put in
   * place of a create_entity (replace) when another writer has made the same entity meanwhile: nothing is changed.
   */
  z.object({ op: z.literal('use_entity'), ref: local, entity: ref }).strict(),
  z
    .object({
      op: z.literal('create_entity'),
      ref: local.optional(),
      type: z.string().min(1),
      name: z.string().min(1),
      nameStart: optDate,
      /** An incarnation's person (design 1E). */
      person: ref.optional(),
      /** For a type with incarnations: the local reference of the first life, created with the person. */
      firstLife: local.optional(),
      /** W2a: chosen uids for the entity, its name fact, and (a type with incarnations) its first life and its name. */
      uid: uidOf('e'),
      nameUid: uidOf('f'),
      firstLifeUid: uidOf('e'),
      firstLifeNameUid: uidOf('f'),
      /** W2a: a note on the name fact (as on any fact), e.g. that it was imported without dates. */
      nameNote: z.string().min(1).optional(),
      /**
       * W3b (ADR 0114): the author confirms it is a different entity from an existing one with the same or a nearly
       * identical name (without it, a near-duplicate is refused, naming the existing entity).
       */
      distinct: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('rename_entity'),
      nameKind: z.enum(NAME_KINDS).optional(),
      entity: ref,
      name: z.string().min(1),
      /** When the new name begins; W4g.2 (FB-055): none for an image, whose name is a catalogue title. */
      start: dateSpecSchema.optional(),
      /**
       * W4d.3 (ADR 0130): a name given later, by others (a posthumous regnal number): dated from when it came into use,
       * never a name the entity lived under; the names in use are not ended by it.
       */
      retrospective: z.literal(true).optional(),
      /**
       * FB-133: corrects the current name in place (a name that was never an in-world name: an imported page title, a
       * typo): the current name fact's value changes, its uid, dates, nameKind and history kept; no new name, no start,
       * not with retrospective; the old words are kept as neither a former name nor an alias.
       */
      correction: z.literal(true).optional(),
    })
    .strict(),
  /**
   * W4f (ADR 0135, FB-028): records the order of an entity's names, earliest first, without dates: each name came after
   * the one before it. A name is given by its words or its fact uid (W4h, ADR 0147, FB-069: a value of a field that holds
   * entities also by the entity's uid). No date is written; an order that contradicts the dates, or goes round, is
   * refused naming both.
   */
  z
    .object({
      op: z.literal('order_names'),
      entity: ref,
      names: z.array(z.string().min(1)).min(2).max(30),
      /**
       * W4g (ADR 0138, the owner's decision 4): any one-at-a-time field (a culture, a sequence of offices), its values
       * given in order as `names`; absent: the names.
       */
      field: z.string().min(1).max(60).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('order_day'),
      events: z.array(ref).min(2),
      ownerWords: z.string().trim().min(1).max(2000).optional(),
    })
    .strict(),
  /**
   * W4g.2 (ADR 0138, FB-056): renumbers a person's lives (their ordinals), earliest first: every live life named once.
   * Nothing else changes (each life's address follows its new number; the old one still leads to it).
   */
  z
    .object({
      op: z.literal('order_lives'),
      person: ref,
      lives: z.array(ref).min(2).max(100),
    })
    .strict(),
  /**
   * R2.1 (ADR 0152, part 3): the order of an entity's documents. `documents` names every live document of the entity
   * once, in the order wanted: the order becomes manual, exactly as given. `automatic` returns it to automatic order (a
   * Core document first, then A–Z): Sort A–Z. One or the other. Each document's position is kept in its history, so
   * Revert undoes it. Agents set an order only on the owner's instruction.
   */
  z
    .object({
      op: z.literal('order_documents'),
      entity: ref,
      documents: z.array(ref).min(1).max(500).optional(),
      automatic: z.literal(true).optional(),
    })
    .strict()
    .refine((o) => (o.documents === undefined) !== (o.automatic === undefined), {
      message: 'give the documents in their order, or automatic: true (Sort A–Z), not both',
    }),
  /**
   * Deletes an entity that has no documents (move or fold them first). Its own facts are retracted. Anything that refers
   * to it (mentions, facts, links, tags, questions, rulings) refuses the deletion, unless `redirect` names an entity:
   * then each is re-pointed there (a mention keeps its words), and the deleted entity's uid and addresses lead there.
   */
  /**
   * R2.1 (ADR 0152, part 4): `plain: true` deletes it although things refer to it, keeping their words: each mention
   * becomes its own words, unlinked; facts naming it (their value, side or dates) are withdrawn; links to it and its
   * collection entries are removed; a timeline lane following it is removed; map features linked to it are unlinked and
   * a map showing it shows no place. Its own unresolved points are withdrawn. Open questions naming it are withdrawn.
   * Rulings still refuse it. Revert restores everything exactly.
   */
  z
    .object({
      op: z.literal('delete_entity'),
      entity: ref,
      redirect: ref.optional(),
      plain: z.literal(true).optional(),
    })
    .strict()
    .refine((o) => !(o.redirect && o.plain), { message: 'redirect or plain, not both' }),
  /**
   * FB-140 (ADR 0162): puts an image in the bin. It is taken off everything that uses it (its image blocks in every
   * document, facts naming it such as a main portrait, links between images, notes pinned to it, painted images of
   * maps, mentions, collections and timeline lanes), its entity is deleted, and a row in `image_bin` waits
   * WIKI_IMAGE_BIN_DAYS before the file is deleted for good. A map's base image is refused, naming the map. An agent
   * gives the owner's own words asking for it (`ownerWords`). Revert puts it all back while it waits; after it was
   * deleted for good, a revert that would bring it back is refused.
   */
  z
    .object({
      op: z.literal('bin_image'),
      image: ref,
      ownerWords: z.string().trim().min(1).max(2000).optional(),
    })
    .strict(),
  /**
   * W4d.3 (ADR 0130): an entity becomes another type (an artefact or equipment that is a ship becomes a vessel). Each of
   * its facts keeps its field where the new type has it, or moves to the field `fields` names ({old: new}); one that fits
   * nowhere refuses the change in words, as does a reference to it the new type no longer suits. Revertible.
   */
  z
    .object({
      op: z.literal('retype'),
      entity: ref,
      type: z.string().min(1),
      fields: z.record(z.string(), z.string().min(1)).optional(),
      /**
       * W4g.2 (ADR 0138, FB-012): into a type with lives, the first life it makes, the person's own name fact, and the
       * local reference of the life (assigned when absent).
       */
      firstLife: local.optional(),
      firstLifeUid: uidOf('e'),
      personNameUid: uidOf('f'),
    })
    .strict(),
  z
    .object({
      op: z.literal('set_fact'),
      nameKind: z.enum(NAME_KINDS).nullable().optional(),
      ref: local.optional(),
      /** An existing fact to change; absent: a new fact (subject, property and value required). */
      fact: ref.optional(),
      subject: ref.optional(),
      property: z.string().min(1).optional(),
      role: z.string().min(1).nullable().optional(),
      value: valueSchema.optional(),
      start: optDate,
      end: optDate,
      status: z.enum(['established', 'deduction', 'unresolved']).optional(),
      /** W4c.6 (ADR 0127): the unresolved point an explicitly unresolved fact cites. */
      point: ref.nullable().optional(),
      /**
       * Before W4c.6 an unresolved fact cited a question: a question that is about a point (or became one) names that
       * point here; any other is refused.
       */
      question: ref.nullable().optional(),
      contest: ref.nullable().optional(),
      document: ref.nullable().optional(),
      sources: z.array(ref).optional(),
      rulings: z.array(ref).optional(),
      /** W2a: why its dates are as they are ("imported without dates"); null removes it. */
      note: z.string().min(1).nullable().optional(),
      uid: uidOf('f'),
      /**
       * W4g (ADR 0136, FB-044): the entity the change is about. An existing fact must belong to it, its person or one of
       * its lives (as must one given with `subject`); otherwise the change is refused, saying whose fact it is.
       */
      of: ref.optional(),
      /**
       * W4g.2 (ADR 0138, FB-017): whose side an entity-valued fact was on (a battle's participant): words, or an entity.
       * null removes it.
       */
      side: z
        .union([z.object({ text: z.string().min(1).max(200) }).strict(), z.object({ entity: ref }).strict()])
        .nullable()
        .optional(),
    })
    .strict(),
  z.object({ op: z.literal('retract_fact'), fact: ref, of: ref.optional() }).strict(),
  /**
   * W4c.2 (ADR 0123): adds or removes a typed link of the sidebar (Dependencies `depends_on`, Related `related`) from an
   * entity to an entity, to one of its documents, or to a wiki-level document. A link has no history of its own: the
   * change is recorded so a revert undoes it.
   */
  z
    .object({
      op: z.literal('set_link'),
      from: ref,
      rel: z.enum(['depends_on', 'related']),
      to: ref.optional(),
      document: ref.optional(),
      remove: z.literal(true).optional(),
    })
    .strict()
    .refine((o) => o.to !== undefined || o.document !== undefined, {
      message: 'a link points at an entity (to), a document, or a document of an entity (both)',
    }),
  /**
   * W4c.3 (ADR 0124): a collection, the owner's: a title, a description, and either a fixed list (`list`, in order, each
   * entry with an optional note) or a saved query over Browse's filters (`query`). Not canon: no canon check runs.
   */
  z
    .object({
      op: z.literal('create_collection'),
      ref: local.optional(),
      uid: uidOf('co').optional(),
      title: z.string().min(1).max(200),
      description: z.string().max(2000).optional(),
      list: z.array(collectionItemSchema).max(LIST_MAX).optional(),
      query: collectionQuerySchema.optional(),
    })
    .strict()
    .refine((o) => (o.list === undefined) !== (o.query === undefined), {
      message: 'a collection is a list or a query: give one of them',
    }),
  /** Changes a collection: what is given replaces what it had (a list's entries are given whole, in order). */
  z
    .object({
      op: z.literal('change_collection'),
      collection: ref,
      /** The version the change was made on: refused if the collection changed since. */
      version: z.number().int().positive().optional(),
      title: z.string().min(1).max(200).optional(),
      description: z.string().max(2000).optional(),
      list: z.array(collectionItemSchema).max(LIST_MAX).optional(),
      query: collectionQuerySchema.optional(),
    })
    .strict()
    .refine((o) => o.list === undefined || o.query === undefined, {
      message: 'a collection is a list or a query, not both',
    }),
  z
    .object({
      op: z.literal('delete_collection'),
      collection: ref,
      version: z.number().int().positive().optional(),
    })
    .strict(),
  /**
   * W5b.1 (ADR 0140): a saved timeline, the owner's: a title, a description, its lanes (each with rows switched on or
   * off) and a range (dates as written; absent: the whole span). Not canon: no canon check runs.
   */
  z
    .object({
      op: z.literal('create_timeline'),
      ref: local.optional(),
      uid: uidOf('tl').optional(),
      title: z.string().min(1).max(200),
      description: z.string().max(2000).optional(),
      lanes: z.array(laneSpecSchema).max(TIMELINE_LANES_MAX),
      from: dateSpecSchema.optional(),
      to: dateSpecSchema.optional(),
    })
    .strict(),
  /**
   * Changes a saved timeline: what is given replaces what it had (lanes given whole, in order; `from` or `to` null: the
   * whole span). Names the version it was made on: refused if the timeline changed since.
   */
  z
    .object({
      op: z.literal('change_timeline'),
      timeline: ref,
      version: z.number().int().positive(),
      title: z.string().min(1).max(200).optional(),
      description: z.string().max(2000).optional(),
      lanes: z.array(laneSpecSchema).max(TIMELINE_LANES_MAX).optional(),
      from: dateSpecSchema.nullable().optional(),
      to: dateSpecSchema.nullable().optional(),
    })
    .strict(),
  /**
   * W5c.1 (ADR 0142): a map's record, on an entity of type `map` (made by create_entity in the same revision or before):
   * its base image (an image entity), the place it depicts, its scale and speeds, and its painted political images. Its
   * whole state is kept with each change (map_changes), so a revert puts back exactly what was there.
   */
  z
    .object({
      op: z.literal('create_map'),
      map: ref,
      image: ref,
      place: ref.nullable().optional(),
      places: z.array(ref).optional(),
      scale: scaleSchema.nullable().optional(),
      speeds: z.array(speedSchema).max(20).optional(),
      painted: z.array(paintedSchema).max(50).optional(),
    })
    .strict(),
  /** Changes a map's record: what is given replaces what it had (speeds and painted images are given whole). */
  z
    .object({
      op: z.literal('change_map'),
      map: ref,
      /** The version the change was made on: refused if the map changed since. */
      version: z.number().int().positive().optional(),
      image: ref.optional(),
      place: ref.nullable().optional(),
      places: z.array(ref).optional(),
      scale: scaleSchema.nullable().optional(),
      speeds: z.array(speedSchema).max(20).optional(),
      painted: z.array(paintedSchema).max(50).optional(),
    })
    .strict(),
  z
    .object({ op: z.literal('delete_map'), map: ref, version: z.number().int().positive().optional() })
    .strict(),
  /**
   * W5c.1 (ADR 0142): a feature of a map: a pin or label (a point), a region (polygons) or a path (a line), in the base
   * image's pixels from its top-left corner; what a region means; its period (`certainty` at_start: certain at its
   * start, "possibly" until its end, the owner's decision 1). Agents link, date and rename; the owner draws.
   */
  z
    .object({
      op: z.literal('add_feature'),
      ref: local.optional(),
      uid: uidOf('mf'),
      map: ref,
      type: z.enum(FEATURE_TYPES),
      name: z.string().max(500).optional(),
      geometry: geometrySchema,
      style: styleSchema.optional(),
      group: z.string().max(300).optional(),
      entity: ref.nullable().optional(),
      meaning: z.enum(MEANINGS).nullable().optional(),
      start: optDate,
      end: optDate,
      certainty: z.enum(CERTAINTIES).optional(),
      hidden: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('change_feature'),
      feature: ref,
      version: z.number().int().positive().optional(),
      name: z.string().max(500).optional(),
      geometry: geometrySchema.optional(),
      style: styleSchema.optional(),
      group: z.string().max(300).optional(),
      entity: ref.nullable().optional(),
      meaning: z.enum(MEANINGS).nullable().optional(),
      start: optDate,
      end: optDate,
      certainty: z.enum(CERTAINTIES).optional(),
      hidden: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('delete_feature'),
      feature: ref,
      version: z.number().int().positive().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('delete_timeline'),
      timeline: ref,
      version: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      op: z.literal('link'),
      ref: local.optional(),
      from: ref,
      property: z.string().min(1),
      to: ref,
      role: z.string().min(1).optional(),
      start: optDate,
      end: optDate,
      uid: uidOf('f'),
    })
    .strict(),
  z
    .object({
      op: z.literal('create_document'),
      ref: local.optional(),
      /** The entity it belongs to; absent for a wiki-level document (W2a governance; W2a.2 guide, narrative). */
      entity: ref.optional(),
      kind: z.enum(WIKI_DOCUMENT_KINDS).optional(),
      name: z.string().min(1),
      scope: z.array(z.string()).optional(),
      /** W2a.2: a wiki-level document's place (the indexes it sat under) and its order. */
      folder: z.string().max(1000).optional(),
      position: z.number().int().optional(),
      /** W4b.1 (ADR 0120): a narrative document's fields (src/wiki/narrative.ts). */
      narrative: narrativeSchema.optional(),
      /** W4b.1: a wiki-level document superseded by the wiki. */
      superseded: supersededSchema.optional(),
      /**
       * R2.2 (ADR 0152): the entity's description (one per entity, at most 1,000 characters, named “Description”
       * whatever `name` says), kept out of the tab bar; its blocks are written with insert_block and edit_block.
       */
      description: z.literal(true).optional(),
      uid: uidOf('d'),
    })
    .strict()
    .refine((o) => (o.kind !== undefined) === (o.entity === undefined), {
      message:
        'a document names its entity, unless it is a governance, guide or narrative document (which belongs to the wiki)',
    })
    .refine(
      (o) =>
        !o.description || (o.position === undefined && !o.narrative && !o.superseded && !o.scope?.length),
      {
        message: 'a description has no position, scope or narrative fields',
      },
    ),
  /** W2a: a document's name or scope changed, or the document deleted (its blocks stay, with their history). */
  z
    .object({
      op: z.literal('update_document'),
      document: ref,
      name: z.string().min(1).optional(),
      scope: z.array(z.string()).optional(),
      /** W2a.2: a wiki-level document's place and order. */
      folder: z.string().max(1000).optional(),
      position: z.number().int().nullable().optional(),
      /** W4b.1 (ADR 0120): a narrative document's fields, whole (null removes them). */
      narrative: narrativeSchema.nullable().optional(),
      /** W4b.1: marks a wiki-level document superseded (null: no longer). */
      superseded: supersededSchema.nullable().optional(),
      deleted: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('insert_block'),
      ref: local.optional(),
      document: ref,
      after: ref.nullable().optional(),
      before: ref.nullable().optional(),
      content: blockContentSchema,
      uid: uidOf('b'),
    })
    .strict(),
  z
    .object({
      op: z.literal('edit_block'),
      block: ref,
      content: blockContentSchema,
      // WRITE-6 (issue #304): an agent's edit may change a heading into a passage, or a passage into a heading.
      allowTypeChange: z.boolean().optional(),
    })
    .strict(),
  z.object({ op: z.literal('delete_block'), block: ref }).strict(),
  z
    .object({
      op: z.literal('move_block'),
      block: ref,
      after: ref.nullable().optional(),
      before: ref.nullable().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('open_question'),
      ref: local.optional(),
      text: z.string().min(1),
      items: z.array(ref).optional(),
      /** W3a (the I1.3 model): the answers it chooses between, and what the owner needs to know to choose. */
      sides: z.array(z.string().min(1).max(80)).max(6).optional(),
      context: z.string().min(1).max(300).optional(),
      /** W2b: a chosen uid (the import's, derived from the page, so a re-run finds it). */
      uid: uidOf('q'),
      /** W4c.6 (ADR 0127): the unresolved point it asks about (its entity is then among the question's items). */
      point: ref.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('answer_question'),
      question: ref,
      answer: z.string().min(1),
      /** W3b (ADR 0114): the ruling the answer became (one this revision creates, or an existing one). */
      ruling: ref.optional(),
      /** W4c.6 (ADR 0127): the answer settles the point the question is about (the answer its settlement). */
      settles: z.boolean().optional(),
    })
    .strict(),
  /**
   * W4c.6 (ADR 0127): unresolved points. A point records what is not established about an entity (never invent past
   * it); a question asks the owner to decide. A point is recorded on its entity, with the facts or blocks it concerns
   * where known; edited (its words); narrowed (the facts or blocks it concerns, and its words if they narrow too); and
   * settled, with what settled it (and the ruling, if one). Each is recorded so a revert undoes it: reverting the
   * revision that recorded a point withdraws it, reverting one that settled it opens it again.
   */
  z
    .object({
      op: z.literal('record_point'),
      ref: local.optional(),
      entity: ref,
      text: z.string().min(1).max(2000),
      items: z.array(ref).optional(),
      uid: uidOf('u'),
    })
    .strict(),
  z.object({ op: z.literal('edit_point'), point: ref, text: z.string().min(1).max(2000) }).strict(),
  z
    .object({
      op: z.literal('narrow_point'),
      point: ref,
      items: z.array(ref),
      text: z.string().min(1).max(2000).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('settle_point'),
      point: ref,
      settlement: z.string().min(1).max(2000),
      ruling: ref.optional(),
    })
    .strict(),
  /**
   * W3b (ADR 0114; the names check): resolves a proper name in this revision's prose. `entity` links it (its plain words
   * become mentions of that entity, or of a stub this revision creates); `notEntity` marks it not an entity, with the
   * reason, remembered for the wiki so it is never asked about again. FB-137 (ADR 0129, amendment 1): `entity` links it
   * whatever was remembered and forgets the decision; `notEntity` on a name an entity holds settles this revision only.
   */
  z
    .object({
      op: z.literal('resolve_name'),
      name: z.string().min(1).max(200),
      entity: ref.optional(),
      notEntity: z.string().min(1).max(300).optional(),
      /**
       * FB-026: blocks whose words already hold the name, linked in place (only those words become a mention; nothing
       * else in the block changes), though the revision does not otherwise edit them.
       */
      blocks: z.array(ref).min(1).max(500).optional(),
    })
    .strict()
    .refine((o) => (o.entity === undefined) !== (o.notEntity === undefined), {
      message:
        'resolve_name takes either entity (link the name to it) or notEntity (why it is not an entity)',
    })
    .refine((o) => o.blocks === undefined || o.entity !== undefined, {
      message: 'resolve_name links the name in blocks only with entity',
    }),
  z
    .object({
      op: z.literal('create_ruling'),
      ref: local.optional(),
      summary: z.string().min(1),
      words: z.string().min(1),
      decidedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      scope: z.array(ref).optional(),
      supersedes: ref.optional(),
      uid: uidOf('ru'),
    })
    .strict(),
  z
    .object({
      op: z.literal('open_contest'),
      ref: local.optional(),
      subject: ref,
      property: z.string().min(1),
      description: z.string().optional(),
      /** The competing facts (each an established claim; none taken as the truth). */
      facts: z.array(ref).min(2),
    })
    .strict(),
  z.object({ op: z.literal('settle_contest'), contest: ref }).strict(),
  /**
   * W3a (ADR 0113): moves a document to another entity; it keeps its uid. `facts`: the facts the document owns move
   * with it (`move`, the default) or stay with the entity they describe and are no longer owned by it (`keep`).
   */
  z
    .object({
      op: z.literal('rehome_document'),
      document: ref,
      to: ref,
      facts: z.enum(['move', 'keep']).optional(),
    })
    .strict(),
  /**
   * W3a (ADR 0113): merges `from` into `into`: documents, facts (duplicates collapsed; a conflicting single value
   * contested), names (as aliases), references, links, tags, depictions, relationship participation, question and
   * ruling scope. `from` becomes a redirect. Entities of different types only with `allowTypeChange`.
   */
  z
    .object({
      op: z.literal('merge_entities'),
      from: ref,
      into: ref,
      allowTypeChange: z.boolean().optional(),
    })
    .strict(),
  /**
   * W3b amendment (ADR 0114): folds `from` into `into` as documents. The owner's ruling that pages such as a polity's
   * government pages are documents of the polity, not other names for it. Its documents move (each named by `from`'s
   * distinguishing title: its name less `into`'s), with the facts they own and its other facts; every reference (its
   * words kept), link, tag, question and ruling scope is re-pointed to `into`; `from` becomes a redirect, so its uid
   * and addresses lead to `into`, but its names are NOT added to `into`'s. Any types; not a person or a life.
   */
  z.object({ op: z.literal('fold_entity'), from: ref, into: ref }).strict(),
  /**
   * W4e (ADR 0132): retires an entity's document, softly: it and its blocks stay in history and leave the entity's tabs,
   * the reader, search and as-of answers; its uid answers "retired, by r_…". Typed links to it are refused unless
   * `redirect` names another document or the entity itself (then each is re-pointed there, by what the link joins). The
   * facts it owns move to `facts.to` (another document of the entity) or to the entity. Points and questions citing its
   * blocks keep the item; open findings on its blocks are resolved ("document retired"). Revertible exactly.
   */
  z
    .object({
      op: z.literal('retire_document'),
      document: ref,
      redirect: ref.optional(),
      facts: z.object({ to: ref }).strict().optional(),
    })
    .strict(),
  /**
   * W5a (ADR 0133; design topic 7): a note pinned to a region of an image (a rectangle or a polygon, in fractions of the
   * image from its top-left corner), saying what in that region is canon (`canon: true`), what is not (`false`), or
   * just a note (null or absent). An agent marks a note canon or not canon only citing the owner's ruling (`rulings`).
   * Each is recorded with its whole state, so a revert puts back exactly what was there.
   */
  z
    .object({
      op: z.literal('add_image_note'),
      ref: local.optional(),
      image: ref,
      region: regionSchema,
      text: z.string().trim().min(1).max(2000),
      canon: z.boolean().nullable().optional(),
      rulings: z.array(ref).optional(),
      uid: uidOf('in'),
    })
    .strict(),
  z
    .object({
      op: z.literal('edit_image_note'),
      note: ref,
      region: regionSchema.optional(),
      text: z.string().trim().min(1).max(2000).optional(),
      canon: z.boolean().nullable().optional(),
      rulings: z.array(ref).optional(),
    })
    .strict(),
  z.object({ op: z.literal('delete_image_note'), note: ref }).strict(),
  /**
   * W5a (ADR 0133): images linked to each other: a variant, the same outfit (from another angle), or a sequence (ordered:
   * `position` is the place of `to` in `from`'s sequence; absent, after the last). Linking again changes the position.
   */
  z
    .object({
      op: z.literal('link_images'),
      from: ref,
      rel: z.enum(IMAGE_LINK_RELS),
      to: ref,
      position: z.number().int().min(0).max(100000).optional(),
    })
    .strict(),
  z.object({ op: z.literal('unlink_images'), from: ref, rel: z.enum(IMAGE_LINK_RELS), to: ref }).strict(),
  /** W4f (ADR 0135): type changes (src/wiki/type-changes.ts), revertible; what facts still use is never taken away. */
  addTypeSchema,
  addFieldSchema,
  changeFieldSchema,
  removeFieldSchema,
  changeTypeSchema,
  convertFieldSchema,
]);
export type Op = z.infer<typeof opSchema>;

/** W5a (FB-018): what a refused value may be, said when a value or a date is what was refused. */
function valueHint(issues: readonly { path: readonly PropertyKey[] }[]): string {
  const at = new Set(issues.map((x) => String(x.path[0] ?? '')));
  if (at.has('value'))
    return ' (a value is {text: "…"}, {number: n}, {entity: "e_… or $ref"}, {enum: "…"} or {date: "a date in words"}; plain text or a number is read as text or a number)';
  if (at.has('start') || at.has('end') || at.has('nameStart'))
    return ' (a date is written in words, such as "Jehet 3rd, 3A 91", "Surion 17th - 27th, 3A 91" or "between 4A 157 and 4A 207")';
  return '';
}

const HOUSEKEEPING_OPS = new Set<Op['op']>(['insert_block', 'edit_block', 'delete_block', 'move_block']);

/**
 * One converted enrichment check the #231 re-derivation pass closes as superseded: the page and neighbour (ids),
 * the application sequence of the check's latest contributing revision (which becomes the pair's new baseline),
 * and the token of the resolved hold that records the closing.
 */
export interface SupersededCheck {
  token: string;
  entity: number;
  neighbour: number;
  seq: number;
}

/** Internal to the F1.2 start-up passes. No agent or dashboard operation accepts these. */
type Repair =
  | DashRepair
  | { folds: Fold[] }
  | { titles: string[] }
  | { names: Found[] }
  | { staleFindings: number[] }
  | { supersededChecks: SupersededCheck[] }
  /** WRITE-4b (issue #423): rulings withdrawn by this revision (their answers were reverted before migration 0056). */
  | { rulings: number[] };
/** The import's revisions are not checked live: it has its own report (and records identity-copy findings itself). */
const UNCHECKED_AUTHOR = 'importer';

/**
 * The owner's revisions (the dashboard, the reader's editor). W4c.1 (ADR 0122): the owner's own new names are
 * suggested, never blocked: the names gate refuses only agents' revisions, and a name the owner leaves unlinked becomes
 * an `unlinked_name` finding for enrichment.
 */
export const OWNER_AUTHOR = 'owner';

/** TOOL-2 (the owner's decision of 24 December 2026): the advice for an event given a second date. */
export const ONE_DATE_ADVICE = 'An event has one date. Retract the wrong one, or change it by its fact id.';

/**
 * W3a: properties that hold one value at a time unless a type says otherwise (`single` on its field): when a merge
 * brings two different values of one of these together over the same time, they are contested, not both taken.
 */
export const SINGLE_VALUED = new Set([
  'born',
  'died',
  'species',
  'culture',
  'living',
  'fate',
  'divinity',
  'soul',
  'date',
  'capital',
  'seat',
  'contained_in',
  'sovereign',
  'controlled_by',
  'nationality',
  'of',
  'held_by',
  // W4i (ADR 0150, the owner's decision of 17 December 2026): a name, a given name and a surname are each one at a
  // time; a new one ends the old the day before. Names used alongside one another are aliases (the role `alias`), and a
  // retrospective name was never lived under: neither is ever two at once (src/wiki/checks/overlaps.ts).
  'name',
  'given_name',
  'surname',
]);

// --------------------------------------------------------------------------------------------- revision rows

export interface RevisionRow {
  readonly id: number;
  readonly uid: string;
  readonly wiki_id: number;
  readonly workstream_id: number | null;
  readonly author: string;
  readonly creator_principal: string | null;
  readonly applying_principal: string | null;
  readonly mixed_authorship: number;
  readonly summary: string;
  readonly state: 'draft' | 'applied' | 'verified' | 'abandoned';
  readonly housekeeping: number;
  readonly reverts: number | null;
  readonly ops: string;
  readonly bases: string;
  readonly result: string | null;
  readonly created_at: number;
  readonly applied_at: number | null;
  /** Application order, assigned by migration 0041's trigger in the apply transaction. */
  readonly application_seq: number | null;
  readonly order_uncertain: number;
  /** W4c.5 (ADR 0126, migration 0016): the tool it was made with (`reader` for the owner, `import`), if recorded. */
  readonly tool: string | null;
  /** W4c.5: 1 when the nightly sweep made it. */
  readonly sweep: number;
  /** W4c.5: when the owner reviewed it, and how. */
  readonly reviewed_at: number | null;
  readonly reviewed_via: 'marked' | 'own' | 'import' | 'revert' | null;
}

/** W4c.5 (ADR 0126): who made a revision and with what, as a write gives it. */
export interface Authorship {
  readonly author: string;
  /** Stable connection identity supplied by the authenticated tool context. */
  readonly principalId?: string | undefined;
  readonly summary?: string;
  readonly workstream?: string;
  readonly housekeeping?: boolean;
  /** The MCP tool an agent's write came from. */
  readonly tool?: string;
}

export interface ApplyResult {
  readonly replacements?: Replacement[];
  readonly newTags?: string[];
  readonly revision: string;
  /** The uids the revision's local `$refs` became. */
  readonly refs: Readonly<Record<string, string>>;
  readonly changes: number;
  /** Facts whose positions followed a moved event. */
  readonly moved: number;
  /** Deductions flagged because a source changed. */
  readonly stale: number;
  readonly revert?: RevertReport;
  /** W3b: whether the live checks ran (not for the import), and the findings they found (raised now or still open). */
  readonly checked?: boolean;
  readonly findings?: readonly { uid: string; kind: string; text: string; again?: boolean }[];
  /** W3b: open findings this revision's changes resolved. */
  readonly resolved?: readonly { uid: string; kind: string; text: string }[];
  /** W3b, a preview only: the proper names still to resolve before it can apply. */
  readonly names?: readonly UnresolvedName[];
  /**
   * W3b.2: names that were already in an edited block's words and are still not linked: information, never refused
   * (link them with resolve_name if they are entities).
   */
  readonly alsoUnlinked?: readonly AlsoUnlinked[];
  /**
   * W4d.1 (ADR 0128, item 5): one-at-a-time facts of one subject this revision left overlapping: a warning, never a
   * refusal.
   */
  readonly overlaps?: readonly Overlap[];
  /**
   * W4h (ADR 0147, FB-060): names linked in place whose words in a block were all inside a longer name of the same call
   * (“Rangawan” within “restored Rangawan Empire”): that link took them; the shorter name linked its other occurrences.
   */
  readonly taken?: readonly { name: string; block: string; by: string }[];
  /**
   * FB-137 (rule 4): names the revision wrote that its block already linked to one entity, linked to it by the bridge
   * (the name, the entity's uid and the block).
   */
  readonly linkedByBridge?: readonly NameLink[];
  /** FB-137 (rule 1): names given an entity that linked nothing (never reported as linked): the name and the entity. */
  readonly notLinked?: readonly NameLink[];
  /**
   * FB-137 (rule 3): names marked “not an entity” that an entity holds: settled for this revision's blocks only, not
   * remembered; the entity that holds each.
   */
  readonly notEntityOnce?: readonly { name: string; holder: { uid: string; name: string; type: string } }[];
  /**
   * WRITE-2: a document or question made on a page merged away since the operation was written (a draft's, say), put
   * on the page it was merged into instead (followed through every merge): what, the page named and the page it went to.
   */
  readonly followed?: readonly Followed[];
  /**
   * FB-146 (issue #271): a correction's loose ends: what still says the old (saysOld, kept as `loose_end` findings) and
   * what depends on it (dependsOn, to read), at most 20 of each, with the count of the rest. Listed, never changed.
   */
  readonly looseEnds?: LooseEnds;
  /**
   * TOOL-3: a rename's other half: the life the person's name was borne in renamed (or the person, a life renamed), or
   * why it was left alone (a name of its own, no life certainly in force, more than one that could be).
   */
  readonly lifeNames?: readonly LifeName[];
  /** MERGE-1: a span's own first or last date folded into it by a merge of events, in words. */
  readonly spanFolds?: readonly string[];
  /** WRITE-5: what cited a retracted fact: moved to its twin, or named to check. */
  readonly retractions?: readonly string[];
}

/** TOOL-3: what a rename did to the life a person's name is borne in (or to a life's person), in words. */
export interface LifeName {
  /** The person. */
  readonly person: string;
  /** The life, when one was concerned. */
  readonly life?: string;
  readonly words: string;
}

/** WRITE-2: a record that followed a merge to the page that survives. */
export interface Followed {
  readonly kind: 'document' | 'question';
  readonly uid: string;
  /** The page the operation named, merged away. */
  readonly from: string;
  /** The page it went on instead. */
  readonly onto: string;
  readonly words: string;
}

/** TOOL-8 (brief #341): the entities that held a document before a revision moved it (rehomed, or its page merged). */
function previousOwners(store: WikiStore, changed: ReturnType<typeof changedBy>): number[] {
  const out = new Set<number>();
  for (const c of changed) {
    if (c.kind !== 'document' || !c.before) continue;
    const was = (c.before as unknown as DocumentState).entity;
    if (!was || was === (c.after as unknown as DocumentState).entity) continue;
    try {
      out.add(store.entity(was).id);
    } catch {
      // A page no longer in the wiki holds nothing to examine.
    }
  }
  return [...out];
}

export interface RevertReport {
  readonly reverted: string;
  /**
   * Records put back as they were before the reverted revision. WRITE-2: `onto`, for a document put back on the page
   * its own was merged into (its name as `name` when it had to change).
   */
  readonly restored: readonly {
    kind: ItemKind;
    uid: string;
    merged?: boolean;
    onto?: string;
    name?: string;
  }[];
  /** Overlaps with later edits: a question each, nothing overwritten. */
  readonly questions: readonly {
    question: string;
    /** W4f (ADR 0135): `type` for a type the revert could not take back (its key in `uid`). */
    kind: ItemKind | 'type' | 'point' | 'question' | 'record';
    uid: string;
    why: string;
    /** W3b amendment: the later revisions in the way (revert them first, or together with this one). */
    later?: readonly string[];
    /** WRITE-3: what a record from an old journal entry is, in words. */
    what?: string;
  }[];
  /** Later work depending on the reverted change (impact analysis), for the owner to look at. */
  readonly dependents: readonly { kind: 'fact' | 'block'; uid: string; rel: string; on: string }[];
  /** W4a (ADR 0119, L3): every revision a revert of several together reverted, newest first (`reverted` is the first). */
  readonly together?: readonly string[];
  /** W5a (ADR 0133): notes and links between images put back (a note's uid, or a link's key). */
  readonly images?: readonly { kind: 'note' | 'link'; item: string }[];
  /** W4h (ADR 0147, FB-062): the open questions the reverted revision asked, withdrawn by this revert. */
  readonly withdrawn?: readonly string[];
  /** W4h (FB-062): questions it asked that the owner has answered: never withdrawn, each with why. */
  readonly notWithdrawn?: readonly { question: string; why: string }[];
  /**
   * WRITE-4 (ADR 0169): the rulings the reverted revision made, withdrawn by this revert (kept, never cited again), each
   * with what still rests on it (facts and image notes citing it), which stays for the owner to look at.
   */
  readonly rulings?: readonly { ruling: string; summary: string; restingOnIt: readonly string[] }[];
  /**
   * WRITE-4b (issue #423): the rulings the reverted revision had withdrawn (a revert, or the start-up pass for answers
   * reverted before migration 0056), standing again.
   */
  readonly standAgain?: readonly { ruling: string; summary: string }[];
  /** WRITE-4 (ADR 0169): contests the revert opened again or settled, each with its state now. */
  readonly contests?: readonly { contest: string; state: 'open' | 'settled' }[];
  /**
   * WRITE-4 (ADR 0169): facts left as they stand because the value the revert would put back no longer fits today's
   * rules, each with a question quoting it. The revert is partial: everything else went back.
   */
  readonly notRestored?: readonly { kind: ItemKind; uid: string; question: string; why: string }[];
}

// ---------------------------------------------------------------------------------------------- the engine

export class Revisions {
  constructor(private readonly store: WikiStore) {}

  /** Whether the database has W5c.1's map tables (only once seen: a migration can add them, never take them away). */
  private mapTables = false;

  private get db() {
    return this.store.db;
  }

  revision(uid: string): RevisionRow {
    const r = this.db.prepare<[string], RevisionRow>('SELECT * FROM revisions WHERE uid = ?').get(uid);
    if (!r) throw new WikiError('NOT_FOUND', `No revision ${uid}.`);
    return r;
  }

  open(wikiId: number, o: Authorship): string {
    const uid = this.store.uid('r');
    const ws =
      o.workstream !== undefined
        ? this.db
            .prepare<[string, number], { id: number; state: string }>(
              'SELECT id, state FROM workstreams WHERE uid = ? AND wiki_id=?',
            )
            .get(o.workstream, wikiId)
        : null;
    if (o.workstream !== undefined && ws === undefined)
      throw new WikiError('NOT_FOUND', `No workstream ${o.workstream}.`);
    // W5a (FB-022): a closed workstream takes no new work until it is reopened on purpose.
    if (ws && ws.state === 'closed')
      throw new WikiError(
        'INVALID',
        `Workstream ${o.workstream} is closed: reopen it (wiki_workstream reopen) to do more of its work, or open a new one.`,
      );
    // W4c.5 (ADR 0126): the owner's own revisions are reviewed when made, and so are the import's (the starting state).
    const now = this.store.now();
    const own = o.author === OWNER_AUTHOR ? 'own' : o.author === UNCHECKED_AUTHOR ? 'import' : null;
    const tool = o.tool ?? (own === 'own' ? 'reader' : own === 'import' ? 'import' : null);
    this.db
      .prepare(
        `INSERT INTO revisions (uid, wiki_id, workstream_id, author, summary, housekeeping, created_at, tool, reviewed_at, reviewed_via${o.principalId ? ', creator_principal' : ''})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?${o.principalId ? ', ?' : ''})`,
      )
      .run(
        uid,
        wikiId,
        ws?.id ?? null,
        o.author,
        o.summary ?? '',
        o.housekeeping ? 1 : 0,
        now,
        tool,
        own ? now : null,
        own,
        ...(o.principalId ? [o.principalId] : []),
      );
    return uid;
  }

  /**
   * Adds operations to a draft, recording the base version of every existing record they touch (the first time it is
   * touched: the revision is checked against what its author read).
   */
  add(
    uid: string,
    ops: readonly unknown[],
    o: { validate?: boolean; principalId?: string | undefined; guardTypes?: boolean } = {},
  ): { operations: number; refs: Record<string, string>; newTags?: string[] } {
    const rev = this.revision(uid);
    if (rev.state !== 'draft')
      throw new WikiError('REVISION_STATE', `Revision ${uid} is ${rev.state}, not a draft.`);
    const before = JSON.parse(rev.ops) as Op[];
    const parsed = ops.map((o, i) => {
      const r = opSchema.safeParse(o);
      if (!r.success)
        throw new WikiError(
          'INVALID',
          `Operation ${i + 1}: ${r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')}${valueHint(r.error.issues)}`,
        );
      return r.data;
    });
    if (rev.housekeeping === 1) {
      const bad = parsed.find((o) => !HOUSEKEEPING_OPS.has(o.op));
      if (bad)
        throw new WikiError(
          'NOT_HOUSEKEEPING',
          `A housekeeping revision changes prose only; “${bad.op}” changes the record.`,
        );
    }
    const bases = JSON.parse(rev.bases) as Record<string, number>;
    this.recordBases(bases, parsed);
    // W3b amendment (ADR 0114): a draft an agent builds up is checked as each operation is added, not first at preview:
    // the records it creates get their uids now (so a preview shows the uids apply makes), a name already created
    // earlier in the draft is refused, and the draft so far is tried (fields, value kinds, local refs; nothing kept).
    const added = o.validate ? parsed.map((op) => this.withUids(rev.wiki_id, op)) : parsed;
    const all = [...before, ...added];
    let newTags: string[] = [];
    if (o.validate) {
      this.refuseDraftDuplicates(before, added);
      // WRITE-6 (issue #304): an agent's operations are checked for a heading swapped by mistake, as now added.
      newTags = this.tryOut(rev, all, before.length, o.guardTypes ? (i) => i > before.length : undefined);
    }
    this.saveDraft(rev, all, bases, o.principalId);
    return { operations: all.length, refs: localRefs(all), ...(newTags.length ? { newTags } : {}) };
  }

  /**
   * The base of every existing record operations touch, the first time it is touched: the version its author read.
   * WRITE-1 (ADR 0164): a uid that came with a read's mark (`f_…@48213`) is based on its version at that mark, so a
   * change made since the read is a conflict however long ago it was read; without a mark, on its version now (the
   * operation is added now: a draft is still checked against what stood when each operation went in). Unresolved
   * points have a base too, and a document retired or an entity deleted is based on what it holds (its passages, its
   * facts), so a draft conflicts if either gained some since.
   */
  private recordBases(bases: Record<string, number>, ops: readonly Op[]): void {
    for (const op of ops)
      for (const [kind, u] of [...touchedBy(op), ...heldBy(op)]) {
        if (u.startsWith('$')) continue;
        const key = `${kind}:${u}`;
        if (key in bases) continue;
        const v = this.baseAt(kind, u, readMarkOf(u));
        if (v === null) throw new WikiError('NOT_FOUND', `No ${kind} ${u}.`);
        bases[key] = v;
      }
  }

  private history?: ReadHistory;
  private get readHistory(): ReadHistory {
    return (this.history ??= new ReadHistory(this.db, () => this.store.now()));
  }

  /** A base: what a record (or what it holds) is now, or at a read's mark (-1: it has changed since). */
  private baseAt(kind: BaseKind, uid: string, mark?: number): number | null {
    if (kind === 'point') {
      const p = this.db.prepare<[string], { id: number }>('SELECT id FROM points WHERE uid = ?').get(uid);
      if (!p) return null;
      if (mark !== undefined && this.readHistory.pointChangedSince(p.id, mark)) return -1;
      return this.pointBase(p.id);
    }
    if (kind === 'passages' || kind === 'facts') {
      const held = this.heldNow(kind, uid);
      if (held === null) return null;
      if (mark !== undefined && held.since(mark)) return -1;
      return held.base;
    }
    if (mark !== undefined) return this.readHistory.versionAt(kind, uid, mark);
    return this.store.versionOf(kind, uid);
  }

  /** WRITE-1: a point's state as a number (points carry no version): its words, state, settlement and items. */
  private pointBase(id: number): number {
    const p = this.db
      .prepare<[number], Record<string, unknown>>(
        'SELECT text, state, settlement, ruling_id, entity_id FROM points WHERE id = ?',
      )
      .get(id);
    const items = this.db
      .prepare<[number], { item_kind: string; item_id: number }>(
        'SELECT item_kind, item_id FROM point_items WHERE point_id = ? ORDER BY item_kind, item_id',
      )
      .all(id);
    return fingerprint([p, items]);
  }

  /**
   * WRITE-1: what a document (or an entity, with its lives' and its documents') holds now: its live passages, or an
   * entity's live facts, as a number; and whether any of them was added since a mark.
   */
  private heldNow(
    kind: 'passages' | 'facts',
    uid: string,
  ): { base: number; since: (mark: number) => boolean } | null {
    const where =
      kind === 'facts'
        ? uid.startsWith('e_')
          ? `FROM facts x WHERE x.deleted = 0 AND x.subject_id IN (SELECT id FROM entities WHERE uid = @uid
               UNION SELECT id FROM entities WHERE person_id = (SELECT id FROM entities WHERE uid = @uid))`
          : null
        : uid.startsWith('d_')
          ? 'FROM blocks x WHERE x.deleted = 0 AND x.document_id = (SELECT id FROM documents WHERE uid = @uid)'
          : uid.startsWith('e_')
            ? `FROM blocks x WHERE x.deleted = 0 AND x.document_id IN (SELECT d.id FROM documents d WHERE d.deleted = 0
                 AND d.entity_id IN (SELECT id FROM entities WHERE uid = @uid
                   UNION SELECT id FROM entities WHERE person_id = (SELECT id FROM entities WHERE uid = @uid)))`
            : null;
    if (where === null) return null;
    const table = kind === 'facts' ? 'entities' : uid.startsWith('d_') ? 'documents' : 'entities';
    if (!this.db.prepare<[string], { x: number }>(`SELECT 1 AS x FROM ${table} WHERE uid = ?`).get(uid))
      return null;
    const row = this.db
      .prepare<{ uid: string }, { n: number; top: number | null }>(
        `SELECT count(*) AS n, max(x.id) AS top ${where}`,
      )
      .get({ uid })!;
    return {
      base: fingerprint([row.n, row.top]),
      since: (mark) =>
        this.db
          .prepare<{ uid: string; mark: number }, { x: number }>(
            `SELECT 1 AS x ${where} AND EXISTS (SELECT 1 FROM changes c JOIN revisions r ON r.id = c.revision_id
               WHERE c.item_kind = '${kind === 'facts' ? 'fact' : 'block'}' AND c.item_id = x.id
                 AND r.application_seq > @mark AND (c.before IS NULL OR json_extract(c.before, '$.deleted') = 1))
             LIMIT 1`,
          )
          .get({ uid, mark }) !== undefined,
    };
  }

  private saveDraft(rev: RevisionRow, ops: Op[], bases: Record<string, number>, principalId?: string) {
    // Shared drafts remain editable. A contribution from another or unknown
    // writer prevents the whole revision being credited as one grant’s work.
    const mixed = rev.creator_principal && rev.creator_principal !== principalId;
    this.db
      .prepare(`UPDATE revisions SET ops=?, bases=?${mixed ? ', mixed_authorship=1' : ''} WHERE id=?`)
      .run(JSON.stringify(ops), JSON.stringify(bases), rev.id);
  }

  /**
   * W3b amendment: takes one operation out of a draft (`index` counts from 1, as `show` lists them), or puts others in
   * its place. What is left is tried as at add; a local ref a later operation still uses cannot go.
   */
  change(
    uid: string,
    index: number,
    replacement: readonly unknown[] | null,
    principalId?: string,
    guardTypes = false,
  ): { operations: number; refs: Record<string, string>; stillFails?: string } {
    const rev = this.revision(uid);
    if (rev.state !== 'draft')
      throw new WikiError('REVISION_STATE', `Revision ${uid} is ${rev.state}, not a draft.`);
    const ops = JSON.parse(rev.ops) as Op[];
    if (!Number.isInteger(index) || index < 1 || index > ops.length)
      throw new WikiError(
        'INVALID',
        `The draft has ${ops.length} operation${ops.length === 1 ? '' : 's'}: give an index from 1 to ${ops.length}.`,
      );
    const parsed = (replacement ?? []).map((o, i) => {
      const r = opSchema.safeParse(o);
      if (!r.success)
        throw new WikiError(
          'INVALID',
          `Replacement ${i + 1}: ${r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')}${valueHint(r.error.issues)}`,
        );
      return this.withUids(rev.wiki_id, r.data);
    });
    const next = [...ops.slice(0, index - 1), ...parsed, ...ops.slice(index)];
    const gone = Object.keys(localRefs([ops[index - 1]!])).filter((r) => !(r in localRefs(next)));
    if (gone.length) {
      const users = next.filter((op) => gone.some((r) => JSON.stringify(op).includes(`"${r}"`)));
      if (users.length)
        throw new WikiError(
          'IN_USE',
          `Operation ${index} makes ${gone.join(', ')}, which ${users.length === 1 ? 'a later operation uses' : `${users.length} later operations use`}: take ${users.length === 1 ? 'it' : 'them'} out first, or replace it with one that makes the same ref (use_entity {ref, entity} names an entity that exists already).`,
        );
    }
    const bases = JSON.parse(rev.bases) as Record<string, number>;
    this.recordBases(bases, parsed);
    this.refuseDraftDuplicates([], next);
    let stillFails: string | undefined;
    try {
      // WRITE-6 (issue #304): an agent's replacement operations are checked for a heading swapped by mistake.
      this.tryOut(rev, next, 0, guardTypes ? (i) => i >= index && i < index + parsed.length : undefined);
    } catch (e) {
      // FB-040: taking an operation out of a draft that already fails (another writer made the same entity meanwhile)
      // is how it is repaired: allowed, saying what still fails, since preview and apply check the whole draft again.
      if (!(e instanceof WikiError) || parsed.length || !this.fails(rev, ops)) throw e;
      stillFails = e.message.replace(/ Nothing was added\.$/, '');
    }
    this.saveDraft(rev, next, bases, principalId);
    return { operations: next.length, refs: localRefs(next), ...(stillFails ? { stillFails } : {}) };
  }

  /** The uids an operation's new records will have, chosen now (only where the author chose none). */
  private withUids(wikiId: number, op: Op): Op {
    const u = (k: Parameters<WikiStore['uid']>[0]) => this.store.uid(k);
    switch (op.op) {
      case 'create_entity': {
        const def = this.store.typeDef(wikiId, op.type);
        return {
          ...op,
          uid: op.uid ?? u('e'),
          nameUid: op.nameUid ?? u('f'),
          ...(def?.incarnations === true
            ? { firstLifeUid: op.firstLifeUid ?? u('e'), firstLifeNameUid: op.firstLifeNameUid ?? u('f') }
            : {}),
        };
      }
      case 'set_fact':
        return op.fact ? op : { ...op, uid: op.uid ?? u('f') };
      case 'retype': {
        const def = this.store.typeDef(wikiId, op.type);
        return def?.incarnations === true
          ? { ...op, firstLifeUid: op.firstLifeUid ?? u('e'), personNameUid: op.personNameUid ?? u('f') }
          : op;
      }
      case 'link':
        return { ...op, uid: op.uid ?? u('f') };
      case 'create_document':
        return { ...op, uid: op.uid ?? u('d') };
      case 'insert_block':
        return { ...op, uid: op.uid ?? u('b') };
      case 'open_question':
        return { ...op, uid: op.uid ?? u('q') };
      case 'record_point':
        return { ...op, uid: op.uid ?? u('u') };
      case 'create_ruling':
        return { ...op, uid: op.uid ?? u('ru') };
      case 'create_collection':
        return { ...op, uid: op.uid ?? u('co') };
      case 'create_timeline':
        return { ...op, uid: op.uid ?? u('tl') };
      case 'add_feature':
        return { ...op, uid: op.uid ?? u('mf') };
      case 'add_image_note':
        return { ...op, uid: op.uid ?? u('in') };
      default:
        return op;
    }
  }

  /** A name created twice in one draft is one entity: the second names the first by its ref (or says distinct). */
  private refuseDraftDuplicates(earlier: readonly Op[], added: readonly Op[]): void {
    const seen = new Map<string, string>();
    const note = (op: Op, i: number) => {
      if (op.op !== 'create_entity' || op.person) return;
      const key = normName(op.name);
      const prior = seen.get(key);
      if (prior !== undefined && op.distinct !== true)
        throw new WikiError(
          'NEAR_DUPLICATE',
          `“${op.name}” is already created earlier in this draft (${prior}): name it by that ref, or say distinct: true if it is a different ${op.type}.`,
          { existing: prior },
        );
      seen.set(key, op.ref ?? `operation ${i + 1}`);
    };
    [...earlier, ...added].forEach(note);
  }

  /** Tries a draft's operations (in a transaction rolled back, without the live checks), naming the one that fails. */
  /** FB-040: whether a draft's operations fail as they stand. */
  private fails(rev: RevisionRow, ops: readonly Op[]): boolean {
    try {
      this.tryOut(rev, ops, 0);
      return false;
    } catch (e) {
      if (e instanceof WikiError) return true;
      throw e;
    }
  }

  /**
   * W4f (ADR 0135): runs `fn` and, when it wrote a type, forgets the cached types afterwards: a transaction rolled back
   * (a try-out, a preview, a refusal) must not leave the cache holding a type that was never kept.
   */
  private typesKept<T>(fn: () => T): T {
    const n = this.store.typeWrites;
    try {
      return fn();
    } finally {
      if (this.store.typeWrites !== n) this.store.forgetTypes();
    }
  }

  /** `guard`: the operations (numbered from 1) checked for a heading swapped by mistake (WRITE-6). */
  private tryOut(
    rev: RevisionRow,
    ops: readonly Op[],
    firstNew: number,
    guard?: (index: number) => boolean,
  ): string[] {
    return this.typesKept(() => this.tryOutIn(rev, ops, firstNew, guard));
  }

  private tryOutIn(
    rev: RevisionRow,
    ops: readonly Op[],
    firstNew: number,
    guard?: (index: number) => boolean,
  ): string[] {
    const rollback = new Error('try');
    const newTags: string[] = [];
    try {
      this.db.transaction(() => {
        const run = new Applier(this.store, rev);
        if (guard) run.guardTypes = guard;
        ops.forEach((op, i) => {
          try {
            const count = run.newTags.length;
            run.op(op);
            if (i >= firstNew) newTags.push(...run.newTags.slice(count));
          } catch (e) {
            if (!(e instanceof WikiError)) throw e;
            const where =
              i >= firstNew
                ? `Operation ${i + 1} (${op.op})`
                : `Operation ${i + 1} (${op.op}), already in the draft,`;
            throw new WikiError(e.code, `${where} would fail: ${e.message} Nothing was added.`, {
              ...(typeof e.details === 'object' && e.details ? e.details : {}),
              operation: i + 1,
            });
          }
        });
        // WRITE-6 (issue #304): every heading swapped by mistake, named at once.
        run.checkTypeChanges('Nothing was added.');
        // FB-148: a title holding the artist is refused, once the call's credits have been recorded.
        try {
          run.checkTitles();
        } catch (e) {
          if (!(e instanceof WikiError)) throw e;
          throw new WikiError(e.code, `${e.message} Nothing was added.`, e.details);
        }
        // W4h (ADR 0147, FB-060): the names linked in place, longest first, once every operation has run.
        try {
          run.linkPending();
        } catch (e) {
          if (!(e instanceof WikiError)) throw e;
          const i = (e.details as { operation?: number } | undefined)?.operation ?? 0;
          const where =
            i > firstNew
              ? `Operation ${i} (resolve_name)`
              : `Operation ${i} (resolve_name), already in the draft,`;
          throw new WikiError(e.code, `${where} would fail: ${e.message} Nothing was added.`, e.details);
        }
        throw rollback;
      })();
    } catch (e) {
      if (e !== rollback) throw e;
    }
    return newTags;
  }

  /** Applies a draft as one transaction. Throws `CONFLICT` naming each record changed since it was read. */
  /** `guardTypes`: an agent's edit applied at once, checked for a heading swapped by mistake (WRITE-6). */
  apply(uid: string, principalId?: string, guardTypes = false): ApplyResult {
    return this.typesKept(() =>
      this.db.transaction(() => this.applyIn(uid, false, undefined, principalId, guardTypes))(),
    );
  }

  /** What applying would change, without keeping any of it (the transaction is rolled back). */
  preview(
    uid: string,
    inside?: (changes: { kind: ItemKind; uid: string; before: unknown; after: unknown }[]) => string[],
  ): {
    changes: { kind: ItemKind; uid: string; before: unknown; after: unknown }[];
    result: ApplyResult;
    /** What `inside` said about the changes, while they were still there (names of records just created included). */
    words?: string[];
  } {
    const rollback = new Error('preview');
    let out: ReturnType<Revisions['preview']> | undefined;
    const n = this.store.typeWrites;
    try {
      this.db.transaction(() => {
        const result = this.applyIn(uid, true);
        const rev = this.revision(uid);
        const rows = this.db
          .prepare<[number], { item_kind: ItemKind; item_id: number; before: string | null; after: string }>(
            'SELECT item_kind, item_id, before, after FROM changes WHERE revision_id = ? ORDER BY id',
          )
          .all(rev.id);
        const changes = rows.map((c) => ({
          kind: c.item_kind,
          uid: this.store.uidOf(c.item_kind, c.item_id),
          before: c.before ? (JSON.parse(c.before) as unknown) : null,
          after: JSON.parse(c.after) as unknown,
        }));
        out = { result, changes, ...(inside ? { words: inside(changes) } : {}) };
        throw rollback;
      })();
    } catch (e) {
      if (e !== rollback) throw e;
    } finally {
      if (this.store.typeWrites !== n) this.store.forgetTypes();
    }
    return out!;
  }

  /** Start-up only. No public operation can mark an arbitrary retraction as housekeeping. */
  repair(wiki: number, name: string, summary: string, repair: Repair): string {
    return this.db.transaction(() => {
      const uid = this.open(wiki, { author: 'bridge (' + name + ')', summary });
      this.applyIn(uid, false, repair);
      return uid;
    })();
  }

  private applyIn(
    uid: string,
    preview = false,
    repair?: Repair,
    principalId?: string,
    guardTypes = false,
  ): ApplyResult {
    const previous = this.store.scope;
    this.store.scope = !preview && collecting() ? new RevisionScope(this.store) : undefined;
    try {
      return this.runApply(uid, preview, repair, principalId, guardTypes);
    } finally {
      this.store.scope = previous;
    }
  }

  private runApply(
    uid: string,
    preview: boolean,
    repair?: Repair,
    principalId?: string,
    guardTypes = false,
  ): ApplyResult {
    const rev = this.revision(uid);
    if (rev.state !== 'draft')
      throw new WikiError('REVISION_STATE', `Revision ${uid} is ${rev.state}, not a draft.`);
    const bases = JSON.parse(rev.bases) as Record<string, number>;
    const conflicts: { kind: string; uid: string; based: number; now: number | null }[] = [];
    for (const [key, v] of Object.entries(bases)) {
      const [kind, u] = key.split(':') as [BaseKind, string];
      const now = this.baseAt(kind, u);
      if (now !== v) conflicts.push({ kind, uid: u, based: v, now });
    }
    if (conflicts.length > 0)
      throw new WikiError(
        'CONFLICT',
        `Another change has touched ${conflicts.map((c) => `${c.kind} ${c.uid}`).join(', ')} since this revision read ${conflicts.length === 1 ? 'it' : 'them'}.`,
        { conflicts },
      );
    const run = new Applier(this.store, rev);
    if (guardTypes) run.guardTypes = () => true;
    for (const op of JSON.parse(rev.ops) as Op[]) run.op(op);
    // WRITE-6 (issue #304): an agent's edit applied at once: every heading swapped by mistake, named at once.
    run.checkTypeChanges('Nothing was applied.');
    // FB-148: a title holding the artist is refused, once the call's credits have been recorded.
    run.checkTitles();
    // TOOL-2: an event has one date, judged at the end of the revision.
    run.checkEventDates();
    // FB-152: a person is in an event once, judged at the end of the revision.
    run.checkParticipants();
    if (repair) {
      if ('dashes' in repair) run.repairDashes(repair);
      else if ('titles' in repair) for (const fact of repair.titles) run.op({ op: 'retract_fact', fact });
      else if ('folds' in repair) run.foldEvents(repair.folds);
    }
    run.linkPending();
    const revert = rev.reverts !== null ? this.revertAll(run, rev) : undefined;
    // W4d.1 (ADR 0128, item 2): a contest one of whose facts this revision retracted, changed or set again is
    // recalculated (a reverting revision's contests were put back by the revert itself).
    if (rev.reverts === null) run.recalculateContests();
    const settled = this.store.settle(rev.wiki_id, rev.id, run.touched);
    // Evaluate after dates have settled, including dates anchored to another event. The hand
    // ranks disappear in the very revision that makes them redundant, so Revert recovers them.
    const sequence = this.sequenceChanges(rev);
    const changes =
      this.db
        .prepare<[number], { n: number }>('SELECT COUNT(*) AS n FROM changes WHERE revision_id = ?')
        .get(rev.id)?.n ?? 0;
    // W3a (ADR 0113): the store decides whether this is housekeeping, from what changed; a claim it does not bear out
    // is refused.
    const housekeeping =
      rev.reverts === null &&
      ((repair && 'titles' in repair) ||
        isHousekeeping(
          this.db
            .prepare<[number], { item_kind: ItemKind; before: string | null; after: string }>(
              'SELECT item_kind, before, after FROM changes WHERE revision_id = ? ORDER BY id',
            )
            .all(rev.id)
            .map((c) => ({
              kind: c.item_kind,
              before: c.before ? (JSON.parse(c.before) as ItemState) : null,
              after: JSON.parse(c.after) as ItemState,
            })),
        ));
    if (rev.housekeeping === 1 && !housekeeping)
      throw new WikiError(
        'NOT_HOUSEKEEPING',
        'This revision is not housekeeping: housekeeping changes only formatting, whitespace, link targets and spelling, never a mention, fact, number, date or name, and adds, deletes or moves no block.',
      );
    // R2.2 (ADR 0152): a description's length, checked on every revision (live checks or not).
    // The repair changes only typography. Charge new descriptions for the author's input.
    if (!(repair && 'dashes' in repair)) this.descriptionsFit(rev.id, run.descriptionPadding);
    // W3b (ADR 0114): the live checks, once per revision, in this transaction.
    const live =
      this.store.liveChecks && rev.author !== UNCHECKED_AUTHOR && !(repair && 'dashes' in repair)
        ? this.check(rev, run, housekeeping, preview, sequence)
        : null;
    // TOOL-8 (brief #341): a name this revision marked not an entity closes the findings asking about it, with that
    // reason, as a side effect (a revert opens them again).
    this.closeDecidedNames(rev, run);
    if (repair && 'staleFindings' in repair) {
      for (const id of repair.staleFindings)
        run.side(
          {
            finding: { id, reopening: false },
            sql: "UPDATE findings SET state='resolved',closed_rev=?,closed_at=?,reason=? WHERE id=? AND state='open'",
            params: [rev.id, this.store.now(), rev.summary, id],
          },
          {
            finding: { id, reopening: true },
            sql: "UPDATE OR IGNORE findings SET state='open',closed_rev=NULL,closed_at=NULL,reason=NULL WHERE id=? AND state='resolved' AND closed_rev=?",
            params: [id, rev.id],
          },
        );
    }
    if (repair && 'rulings' in repair) run.withdrawRulings(repair.rulings);
    if (repair && 'supersededChecks' in repair) {
      // ADR 0160 (#231): a closing is a resolved check hold whose baseline covers exactly the revisions that
      // no longer create the check, so nothing later is suppressed. Its revisions record the outcome as
      // superseded by this revision, never as consistent (an empty list). On Revert the journal deletes
      // only this revision's own rows, so a check the pair later earns or resolves for itself survives.
      for (const c of repair.supersededChecks) {
        const now = this.store.now();
        run.side(
          {
            sql: `INSERT INTO enrichment_check_holds(token,entity_id,neighbour,author,principal_id,expires,application_seq,resolved_at,revisions)
              VALUES(?,?,?,?,NULL,?,?,?,?)`,
            params: [
              c.token,
              c.entity,
              c.neighbour,
              rev.author,
              now,
              c.seq,
              now,
              JSON.stringify({ superseded: rev.uid }),
            ],
          },
          {
            sql: 'DELETE FROM enrichment_check_holds WHERE token=? AND resolved_at IS NOT NULL',
            params: [c.token],
          },
        );
      }
    }
    if (repair && 'names' in repair) {
      const batch = new Findings(this.store).reconcile(
        rev.wiki_id,
        rev.id,
        { kinds: ['name'], items: new Set() },
        repair.names,
      );
      live?.raised.push(...batch.raised);
      // Only withdraw findings still open. A later dismissal or correction
      // belongs to that later revision, and must survive a Revert of this pass.
      const reason = 'Reverted the initial name check';
      for (const f of batch.raised)
        run.side(
          {
            sql: "UPDATE OR IGNORE findings SET state='open',closed_at=NULL,reason=NULL WHERE id=? AND state='resolved' AND reason=?",
            params: [f.id, reason],
          },
          {
            sql: "UPDATE findings SET state='resolved',closed_at=?,reason=? WHERE id=? AND state='open'",
            params: [this.store.now(), reason, f.id],
          },
        );
    }
    const loose = this.looseEnds(rev, preview, repair);
    const changesNow = live
      ? (this.db
          .prepare<[number], { n: number }>('SELECT COUNT(*) AS n FROM changes WHERE revision_id = ?')
          .get(rev.id)?.n ?? changes)
      : changes;
    const overlaps =
      rev.author !== UNCHECKED_AUTHOR && rev.reverts === null
        ? overlapsOf(this.store, rev.wiki_id, run.touched.facts)
        : [];
    const brief = (f: FindingRow, again?: boolean) => ({
      uid: f.uid,
      kind: f.kind,
      text: f.text,
      ...(again ? { again } : {}),
    });
    const replacements = (repair && 'dashes' in repair ? repair.dashes : run.dashes).replacements;
    const result: ApplyResult = {
      ...(replacements.length ? { replacements } : {}),
      revision: uid,
      refs: Object.fromEntries([...run.locals].map(([k, v]) => [k, v.uid])),
      changes: changesNow,
      moved: settled.moved,
      stale: settled.stale,
      ...(revert ? { revert } : {}),
      ...(live
        ? {
            checked: true,
            findings: [...live.raised.map((f) => brief(f)), ...live.again.map((f) => brief(f, true))],
            ...(live.resolved.length ? { resolved: live.resolved.map((f) => brief(f)) } : {}),
            ...(live.names.length ? { names: live.names } : {}),
            ...(live.alsoUnlinked.length ? { alsoUnlinked: live.alsoUnlinked } : {}),
          }
        : {}),
      ...(overlaps.length ? { overlaps } : {}),
      ...(run.newTags.length ? { newTags: run.newTags } : {}),
      ...(run.taken.length ? { taken: run.taken } : {}),
      ...(run.linkedByBridge.length ? { linkedByBridge: run.linkedByBridge } : {}),
      ...(run.notLinked.length ? { notLinked: run.notLinked } : {}),
      ...(run.notEntityOnce.length ? { notEntityOnce: run.notEntityOnce } : {}),
      ...(run.followed.length ? { followed: run.followed } : {}),
      ...(loose.ends ? { looseEnds: loose.ends } : {}),
      ...(run.lifeNames.length ? { lifeNames: run.lifeNames } : {}),
      ...(run.spanFolds.length ? { spanFolds: run.spanFolds } : {}),
      ...(run.retractions.length ? { retractions: run.retractions } : {}),
    };
    const state = live && live.raised.length + live.again.length + loose.kept === 0 ? 'verified' : 'applied';
    this.db
      .prepare(
        `UPDATE revisions SET state=?, applied_at=?, result=?, housekeeping=?${principalId ? ', applying_principal=?' : ''} WHERE id=?`,
      )
      .run(
        state,
        this.store.now(),
        JSON.stringify(result),
        housekeeping ? 1 : 0,
        ...(principalId ? [principalId] : []),
        rev.id,
      );
    if (!preview) {
      // W4c.5 (ADR 0126): what it reverted has been seen (reviewed by the revert), and the dashboard is told.
      if (revert)
        this.db
          .prepare(
            `UPDATE revisions SET reviewed_at = ?, reviewed_via = 'revert' WHERE id IN (${this.targetsOf(rev)
              .map(() => '?')
              .join(', ')}) AND reviewed_at IS NULL`,
          )
          .run(this.store.now(), ...this.targetsOf(rev));
      const scope = this.store.scope;
      if (scope && rev.workstream_id !== null)
        scope.add(
          'workstreams',
          this.db
            .prepare<[number], { uid: string }>('SELECT uid FROM workstreams WHERE id=?')
            .get(rev.workstream_id)?.uid,
        );
      if (scope && live)
        for (const f of [...live.raised, ...live.again, ...live.resolved]) {
          scope.add('findings', f.uid);
          if (f.entity_id !== null)
            scope.tryRead(() => scope.add('entities', this.store.uidOf('entity', f.entity_id!)));
        }
      wikiChanged({
        wiki: this.slugOf(rev.wiki_id),
        change: revert ? 'reverted' : 'applied',
        revision: uid,
        ...(scope ? { scope: scope.result } : {}),
      });
    }
    return result;
  }

  /**
   * FB-146 (issue #271): a correction's loose ends, listed (never changed). List A is kept as `loose_end` findings when
   * the live checks run. A kept one on a passage or fact this revision changed closes when its words no longer say the old
   * value; a revert closes those its targets raised. Not for the import, a repair or a revert's own changes.
   */
  private looseEnds(rev: RevisionRow, preview: boolean, repair?: Repair): { ends?: LooseEnds; kept: number } {
    if (rev.author === UNCHECKED_AUTHOR || repair) return { kept: 0 };
    const findings = new Findings(this.store);
    const changed = changedBy(this.store, rev.id);
    const finder = new LooseEndFinder(this.store, rev.wiki_id);
    // Kept loose ends on what this revision changed close once their words no longer say the old value.
    const onItem = this.db.prepare<[string, number], FindingRow>(
      "SELECT * FROM findings WHERE item_kind = ? AND item_id = ? AND state = 'open' AND kind = 'loose_end'",
    );
    const gone: number[] = [];
    for (const c of changed)
      if (c.kind === 'block' || c.kind === 'fact')
        for (const f of onItem.all(c.kind, c.id)) if (!finder.stillSays(f)) gone.push(f.id);
    if (gone.length) findings.resolveFor(gone, rev.id, LOOSE_END_WORDS_CHANGED);
    if (rev.reverts !== null) {
      // The loose ends the targets raised (findings_revision index), never every open loose end in the wiki.
      const targets = this.targetsOf(rev);
      const raised = this.db
        .prepare<[string], { id: number }>(
          `SELECT id FROM findings WHERE revision_id IN (SELECT value FROM json_each(?))
              AND kind = 'loose_end' AND state = 'open'`,
        )
        .all(JSON.stringify(targets))
        .map((f) => f.id);
      if (raised.length) findings.resolveFor(raised, rev.id, LOOSE_END_REVERTED);
      return { kept: 0 };
    }
    const l = looseEndsOfRevision(this.store, rev, { changed });
    if (!hasLooseEnds(l.ends)) return { kept: 0 };
    let ends = l.ends;
    let kept = 0;
    if (this.store.liveChecks) {
      const rows = l.finder.keep(rev, ends.saysOld, l.corrections);
      kept = rows.length;
      const byKey = new Map(
        rows.map((r) => [
          `${r.item_kind}:${this.store.uidOf(r.item_kind as 'block' | 'fact', r.item_id!)}`,
          r.uid,
        ]),
      );
      ends = {
        ...ends,
        saysOld: ends.saysOld.map((e) => {
          // A preview rolls back: its findings never exist, so it names none.
          const uid = preview ? undefined : byKey.get(`${e.item.kind}:${e.item.uid}`);
          return uid ? { ...e, finding: uid } : e;
        }),
      };
    }
    return { ends: shownLooseEnds(ends), kept };
  }

  /**
   * R2.2 (ADR 0152): a description is one to three sentences, at most {@link DESCRIPTION_MAX_CHARS} characters; a
   * longer one is refused, saying so (nothing is applied).
   */
  private descriptionsFit(revisionId: number, padding: ReadonlyMap<number, number>): void {
    const docs = new Map(
      this.db
        .prepare<[number], { id: number; entity_id: number }>(
          `SELECT DISTINCT d.id, d.entity_id FROM changes c JOIN blocks b ON b.id = c.item_id
             JOIN documents d ON d.id = b.document_id
            WHERE c.revision_id = ? AND c.item_kind = 'block' AND d.kind = 'description' AND d.deleted = 0`,
        )
        .all(revisionId)
        .map((d) => [d.id, d.entity_id]),
    );
    for (const [doc, entity] of docs) {
      const chars = this.db
        .prepare<[number], { id: number; text: string }>(
          'SELECT id,text FROM blocks WHERE document_id = ? AND deleted = 0',
        )
        .all(doc)
        .reduce((n, b) => n + [...b.text].length - (padding.get(b.id) ?? 0), 0);
      if (chars > DESCRIPTION_MAX_CHARS)
        throw new WikiError(
          'INVALID',
          `${this.store.entity(entity).display_name}’s description is ${chars.toLocaleString('en-GB')} characters: a description is one to three sentences, at most ${DESCRIPTION_MAX_CHARS.toLocaleString('en-GB')} characters. Shorten it (nothing was saved).`,
          { chars, max: DESCRIPTION_MAX_CHARS },
        );
    }
  }

  /** A wiki's slug by its key. */
  slugOf(wikiId: number): string {
    return (
      this.db.prepare<[number], { slug: string }>('SELECT slug FROM wikis WHERE id = ?').get(wikiId)?.slug ??
      ''
    );
  }

  private sequenceChanges(rev: RevisionRow) {
    const db = this.db;
    // A quick indexed check keeps ordinary edits (and databases before 0036) off this path.
    if (
      !db.prepare("SELECT 1 FROM sqlite_master WHERE name='event_day_order'").get() ||
      !db
        .prepare(
          `SELECT 1 FROM changes WHERE revision_id=? AND
        ((item_kind='entity' AND (json_extract(after,'$.type')='event' OR json_extract(before,'$.type')='event'))
         OR (item_kind='fact' AND (json_extract(after,'$.property') IN ('after','date') OR json_extract(before,'$.property') IN ('after','date')))) LIMIT 1`,
        )
        .get(rev.id)
    )
      return null;
    if (
      !db
        .prepare(
          `SELECT 1 FROM event_day_order
          UNION ALL SELECT 1 FROM facts WHERE wiki_id=? AND property='after' AND deleted=0
          UNION ALL SELECT 1 FROM findings WHERE wiki_id=? AND kind='sequence' AND state='open' LIMIT 1`,
        )
        .get(rev.wiki_id, rev.wiki_id)
    )
      return null;
    const seq = eventSequence(this.store, rev.wiki_id);
    if (rev.reverts === null)
      for (const x of seq.clear) {
        const e = this.store.entity(x.id);
        const { dayOrder: _old, ...rest } = this.store.entityState(e);
        this.store.writeEntity(rev.wiki_id, rev.id, e.id, rest);
      }
    return seq.found;
  }

  /**
   * W3b (ADR 0114): the names phase (prose added or changed: every proper name linked, made a stub or marked not an
   * entity), then integrity (refuses), then the checks that find (life spans, prose against facts, deductions), whose
   * findings are reconciled with those already open.
   */
  /** TOOL-8: the open `unlinked_name` findings a “not an entity” decision of this revision settles. */
  private closeDecidedNames(rev: RevisionRow, run: Applier): void {
    const decided = this.db
      .prepare<[number, number], { norm: string; reason: string }>(
        'SELECT norm, reason FROM name_decisions WHERE wiki_id = ? AND revision_id = ?',
      )
      .all(rev.wiki_id, rev.id);
    if (!decided.length) return;
    const open = this.db.prepare<[number, string], { id: number; key: string; item_id: number }>(
      `SELECT id, key, item_id FROM findings WHERE wiki_id = ? AND kind = 'unlinked_name' AND state = 'open'
          AND item_kind = 'block' AND json_extract(details, '$.norm') = ?`,
    );
    for (const d of decided)
      for (const f of open.all(rev.wiki_id, d.norm)) {
        if (unlinkedNameKeys(this.store, rev.wiki_id, [f.item_id]).has(f.key)) continue;
        run.side(
          {
            finding: { id: f.id, reopening: false },
            sql: "UPDATE findings SET state='resolved',closed_rev=?,closed_at=?,reason=? WHERE id=? AND state='open'",
            params: [rev.id, this.store.now(), `marked not an entity: ${d.reason}`, f.id],
          },
          {
            finding: { id: f.id, reopening: true },
            sql: "UPDATE OR IGNORE findings SET state='open',closed_rev=NULL,closed_at=NULL,reason=NULL WHERE id=? AND state='resolved' AND closed_rev=?",
            params: [f.id, rev.id],
          },
        );
      }
  }

  private check(
    rev: RevisionRow,
    run: Applier,
    housekeeping: boolean,
    preview: boolean,
    sequence: ReturnType<Revisions['sequenceChanges']>,
  ) {
    const dict = new NameDictionary(this.db, rev.wiki_id);
    let names: UnresolvedName[] = [];
    let alsoUnlinked: AlsoUnlinked[] = [];
    // W4b.1 (ADR 0120): fiction is never canon evidence (design F4c, E2): a narrative document's prose is not held to
    // the names gate or checked against facts. Its names are the chapter check's new-lore candidates, and canon drawn
    // out of it goes through wiki_promote_from_chapter, where the gate applies.
    const inNarrative = this.db.prepare<[number], { n: number }>(
      "SELECT 1 AS n FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.id = ? AND d.kind = 'narrative'",
    );
    const notFiction = (c: { kind: string; id: number }) => c.kind !== 'block' || !inNarrative.get(c.id);
    if (rev.reverts === null && !housekeeping) {
      const phase = namesPhase(
        this.store,
        rev.wiki_id,
        changedBy(this.store, rev.id).filter(notFiction),
        run.nameChoices,
        run.stubNames(),
        (id, content) => run.relink(id, content),
        dict,
      );
      ({ open: names, alsoUnlinked } = phase);
      // FB-137: the links the bridge made (rule 4), and the choices that linked nothing (rule 1).
      run.linkedByBridge.push(...phase.linked);
      run.notLinked.push(...phase.notLinked);
      if (names.length && !preview && rev.author !== OWNER_AUTHOR)
        throw new WikiError(
          'NAMES_UNRESOLVED',
          `Every named thing is its own entity: resolve ${names.length === 1 ? 'this name' : `these ${names.length} names`} in the revision's prose before it applies (nothing was applied). For each, give it in names on the same call (wiki_edit, wiki_create, wiki_revision add: {name, entity} to link it, {name, stub: a type} to make a stub and link it, or {name, notEntity: why}); in raw operations, a resolve_name operation does the same. ${names
            .slice(0, 15)
            .map(
              (n) =>
                `“${n.name}” (${n.blocks.join(', ')}${n.candidates.length ? `; it may be ${n.candidates.map((c) => `${c.name} ${c.uid}, ${c.type}`).join(' or ')}` : ''})`,
            )
            .join(
              '; ',
            )}${names.length > 15 ? `; and ${names.length - 15} more` : ''}.${alsoUnlinked.length ? ` Not asked (already in the words before, still unlinked): ${alsoUnlinkedWords(alsoUnlinked)}.` : ''}`,
          { names, alsoUnlinked },
        );
    }
    const changed = changedBy(this.store, rev.id);
    checkIntegrity(this.store, changed, rev.id);
    // W4e (ADR 0132): a document brought back (a revert of its retirement) has its blocks checked again, as blocks brought
    // back, so the findings its retirement resolved are raised again where they still hold.
    const restored = this.restoredBlocks(changed);
    // W4d.1 (ADR 0128, item 3; BR-020): the open findings citing a fact this revision retracted or changed are examined
    // again, each by the check that raised it, and resolved (never dismissed) when they no longer hold.
    const citing = new Findings(this.store).openCiting(
      rev.wiki_id,
      changed
        .filter((c) => c.kind === 'fact' && c.before !== null)
        .map((c) => this.store.uidOf('fact', c.id)),
    );
    const again = (kind: string, item: 'fact' | 'block') =>
      citing
        .filter((f) => f.kind === kind && f.item_kind === item && f.item_id !== null)
        .map((f) => f.item_id!);
    const blocks = [
      ...new Set([
        ...proseChanged(changed).map((c) => c.id),
        ...restored.map((c) => c.id),
        ...proseRecheck(this.store, changed),
        ...again('prose', 'block'),
        ...again('deduction', 'block'),
      ]),
    ].filter((id) => !inNarrative.get(id));
    const lives = checkLifeSpans(this.store, rev.wiki_id, changed, again('lifespan', 'fact'));
    const deductions = checkDeductions(this.store, rev.wiki_id, changed, [
      ...again('deduction', 'fact'),
      ...citing
        .filter((f) => f.kind === 'deduction')
        .flatMap((f) => {
          const u = (JSON.parse(f.details) as { fact?: string }).fact;
          try {
            return u ? [this.store.fact(u).id] : [];
          } catch {
            return [];
          }
        }),
    ]);
    const prose = checkProse(this.store, rev.wiki_id, blocks, {
      dictionary: dict,
    });
    // W7a.4 (ADR 0145, gaps 3 and 4): dates the calendar cannot read and design history, over every document of each
    // entity whose prose changed (one finding per document, on the entity).
    // FB-136: only blocks whose own prose changed or came back. The passages proseRecheck and again(…) bring back are
    // checked by checkProse alone: both canon checks read only a page's own words, so a fact change cannot alter them,
    // and reading every document of every page mentioning a much-mentioned person blocked the process for seconds.
    const ownProse = [...proseChanged(changed), ...restored]
      .map((c) => c.id)
      .filter((id) => !inNarrative.get(id));
    const movedBlocks = changed.filter(
      (c) => c.kind === 'block' && c.before && c.before.position !== c.after.position,
    );
    const approvedMove =
      movedBlocks.length && hasWikiTable(this.db, 'source_boundary_approvals')
        ? this.db.prepare(
            'SELECT 1 FROM source_boundary_approvals WHERE wiki_id=? AND block_id=? AND revoked_at IS NULL LIMIT 1',
          )
        : undefined;
    const canon = checkCanonDocuments(this.store, rev.wiki_id, [
      // A deleted block has no prose left for proseChanged. Its document still
      // needs checking, including any other passages in a grouped finding.
      ...entitiesOfBlocks(this.store, [
        ...ownProse,
        ...changed.filter((c) => c.kind === 'block' && c.after.deleted).map((c) => c.id),
        ...movedBlocks.filter((c) => approvedMove?.get(rev.wiki_id, c.id)).map((c) => c.id),
      ]),
      ...entitiesOfDocuments(
        this.store,
        changed.filter((c) => c.kind === 'document').map((c) => c.id),
      ),
      // TOOL-8 (brief #341): a document's previous owner is examined again in the same revision.
      ...previousOwners(this.store, changed),
    ]);
    // W4c.1 (ADR 0122): the names the owner left unlinked, and those still unlinked in the blocks changed.
    const unlinked = unlinkedNames(
      this.store,
      rev.wiki_id,
      [...changed, ...restored].filter(notFiction),
      rev.author === OWNER_AUTHOR ? names : [],
      dict,
    );
    // Changed blocks that were deleted are examined too: their open findings resolve.
    // W4g (ADR 0136): mention syntax stored as text in the blocks changed (FB-047), and the one-at-a-time fields holding
    // two values, or one value twice, at once (FB-048).
    const mentions = mentionSyntaxFound(
      this.store,
      changed.filter((c) => c.kind === 'block').map((c) => c.id),
    );
    const overlaps = overlapFindings(
      this.store,
      rev.wiki_id,
      changed.filter((c) => c.kind === 'fact').map((c) => c.id),
    );
    // W5c.2 (ADR 0143): the map features this revision concerns, against the facts at each one's own moment.
    const mapEntities = new Set(changed.filter((c) => c.kind === 'entity').map((c) => c.id));
    const maps = checkMapFeatures(
      this.store,
      rev.wiki_id,
      this.mapFeaturesConcerned(rev.id, changed, mapEntities),
    );
    if (this.mapTables && mapEntities.size) {
      const missing = missingMaps(this.store, rev.wiki_id, [...mapEntities]);
      maps.examined.push(...missing.examined);
      maps.found.push(...missing.found);
    }
    const items = new Set([
      ...lives.examined,
      ...deductions.examined,
      ...prose.examined,
      ...canon.examined,
      ...unlinked.examined,
      ...mentions.examined,
      ...overlaps.examined,
    ]);
    for (const c of [...changed, ...restored])
      if (c.kind === 'block' || c.kind === 'fact') items.add(`${c.kind}:${c.id}`);
    for (const f of citing) if (f.item_kind && f.item_id !== null) items.add(`${f.item_kind}:${f.item_id}`);
    const rec = new Findings(this.store).reconcile(
      rev.wiki_id,
      rev.id,
      { kinds: [...REVISION_KINDS, 'unlinked_name', 'mention', 'overlap'], items },
      [
        ...lives.found,
        ...deductions.found,
        ...prose.found,
        ...canon.found,
        ...unlinked.found,
        ...mentions.found,
        ...overlaps.found,
      ],
    );
    // Entity-level map findings have a different scope from the prose and fact checks.
    if (maps.examined.length) {
      const checked = new Findings(this.store).reconcile(
        rev.wiki_id,
        rev.id,
        { kinds: ['map'], items: new Set(maps.examined) },
        maps.found,
      );
      rec.raised.push(...checked.raised);
      rec.resolved.push(...checked.resolved);
      rec.again.push(...checked.again);
    }
    const inspected = checkNameParts(this.store, rev.wiki_id, changed);
    if (inspected) {
      const parts = new Findings(this.store).reconcile(
        rev.wiki_id,
        rev.id,
        { kinds: ['name'], items: inspected.items },
        inspected.found,
      );
      rec.raised.push(...parts.raised);
      rec.resolved.push(...parts.resolved);
      rec.again.push(...parts.again);
    }
    if (sequence) {
      // A link or date can change the order of other events too. Reconcile new and
      // vanished keys without attributing unrelated, unchanged findings to this edit.
      const open = this.db
        .prepare<[number], { key: string; entity_id: number; text: string }>(
          "SELECT key,entity_id,text FROM findings WHERE wiki_id=? AND kind='sequence' AND state='open'",
        )
        .all(rev.wiki_id);
      const prior = new Map(open.map((f) => [f.key, f.text]));
      const keys = new Set(sequence.map((f) => f.key));
      const items = new Set(open.filter((f) => !keys.has(f.key)).map((f) => 'entity:' + f.entity_id));
      const r = new Findings(this.store).reconcile(
        rev.wiki_id,
        rev.id,
        { kinds: ['sequence'], items },
        sequence.filter((f) => items.has('entity:' + f.entity) || prior.get(f.key) !== f.text),
      );
      rec.raised.push(...r.raised);
      rec.resolved.push(...r.resolved);
    }
    // W5b.2 (ADR 0141): likely duplicate events, among the events whose date, name or participants changed and those
    // their open findings pair them with. Reconciled on its own: its scope is each event examined, whole.
    const events = eventsChanged(this.store, changed);
    if (events.size) {
      // W5b.3 (ADR 0144): the participant-only matches as occasions, one finding each.
      const r = reconcileSameEvents(this.store, rev.wiki_id, rev.id, events);
      return {
        raised: [...rec.raised, ...r.raised],
        again: [...rec.again, ...r.again],
        resolved: [...rec.resolved, ...r.resolved],
        names,
        alsoUnlinked,
      };
    }
    return { ...rec, names, alsoUnlinked };
  }

  /**
   * W5c.2 (ADR 0143): the map features a revision concerns: the features it changed (every feature of a map it made,
   * deleted or brought back), and those linked to an entity whose facts it changed. None on a database migrated only
   * part-way, before W5c.1's map tables (migration 0030), as older migrations' tests leave it: it holds no maps.
   */
  private mapFeaturesConcerned(
    revId: number,
    changed: readonly Changed[],
    mapEntities: Set<number>,
  ): number[] {
    const db = this.db;
    if (!this.mapTables)
      this.mapTables =
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'map_changes'").get() !==
        undefined;
    if (!this.mapTables) return [];
    const rows = db
      .prepare<[number], { kind: 'map' | 'feature'; item_id: number }>(
        'SELECT kind, item_id FROM map_changes WHERE revision_id = ?',
      )
      .all(revId);
    const features = rows.filter((r) => r.kind === 'feature').map((r) => r.item_id);
    const ofMap = db.prepare<[number], { id: number }>('SELECT id FROM map_features WHERE map_id = ?');
    for (const r of rows)
      if (r.kind === 'map') {
        mapEntities.add(r.item_id);
        for (const f of ofMap.all(r.item_id)) features.push(f.id);
      }
    const fact = db.prepare<[number], { subject_id: number; value_entity: number | null }>(
      'SELECT subject_id, value_entity FROM facts WHERE id = ?',
    );
    const entities: number[] = [];
    for (const c of changed) {
      if (c.kind === 'entity') entities.push(c.id);
      if (c.kind !== 'fact') continue;
      const f = fact.get(c.id);
      if (f) entities.push(f.subject_id, ...(f.value_entity !== null ? [f.value_entity] : []));
    }
    return featuresConcerned(this.store, features, entities);
  }

  /** W4e (ADR 0132): the standing blocks of documents this revision brought back, each as a block brought back. */
  private restoredBlocks(changed: readonly Changed[]): Changed[] {
    const out: Changed[] = [];
    const blocks = this.db.prepare<[number], { id: number }>(
      'SELECT id FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position, id',
    );
    for (const c of changed)
      if (c.kind === 'document' && c.before?.deleted === true && c.after.deleted === false)
        for (const b of blocks.all(c.id))
          out.push({ kind: 'block', id: b.id, before: { deleted: true }, after: { deleted: false } });
    return out;
  }

  /** Reverts an applied revision: a new revision, applied at once, that can itself be reverted. */
  revert(wikiId: number, target: string, o: Authorship): ApplyResult {
    return this.revertTogether(wikiId, [target], o);
  }

  /**
   * W4a (ADR 0119, L3): reverts several applied revisions as ONE revision, newest first (so a later revision that depends
   * on an earlier one is undone before it), all or none. It shows once on Review, and reverting it puts them all back.
   */
  revertTogether(wikiId: number, targets: readonly string[], o: Authorship): ApplyResult {
    const rows = [...new Set(targets)].map((target) => {
      const t = this.revision(target);
      if (t.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No revision ${target}.`);
      if (t.state !== 'applied' && t.state !== 'verified')
        throw new WikiError(
          'REVISION_STATE',
          `Revision ${target} is ${t.state}: only an applied revision can be reverted.`,
        );
      return t;
    });
    if (rows.length === 0) throw new WikiError('INVALID', 'Name a revision to revert.');
    rows.sort((a, b) => b.application_seq! - a.application_seq!);
    const names = rows.map((r) => r.uid);
    return this.typesKept(() => this.revertTogetherIn(wikiId, rows, names, o));
  }

  private revertTogetherIn(
    wikiId: number,
    rows: readonly RevisionRow[],
    names: readonly string[],
    o: Authorship,
  ): ApplyResult {
    return this.db.transaction(() => {
      const uid = this.open(wikiId, {
        ...o,
        summary:
          o.summary ??
          (names.length === 1
            ? `Revert ${names[0]}`
            : `Revert ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} together`),
      });
      this.db.prepare('UPDATE revisions SET reverts = ? WHERE uid = ?').run(rows[0]!.id, uid);
      if (rows.length > 1) {
        const id = this.revision(uid).id;
        const add = this.db.prepare(
          'INSERT INTO revert_targets (revision_id, seq, target_id) VALUES (?, ?, ?)',
        );
        rows.forEach((r, i) => add.run(id, i, r.id));
      }
      return this.applyIn(uid, false, undefined, o.principalId);
    })();
  }

  /** A revision row by its integer key. */
  byId(id: number): RevisionRow {
    const r = this.db.prepare<[number], RevisionRow>('SELECT * FROM revisions WHERE id = ?').get(id);
    if (!r) throw new WikiError('NOT_FOUND', `No revision ${id}.`);
    return r;
  }

  /** W4a (ADR 0119, L3): the revisions a revert reverts, newest first (one, or several together). */
  targetsOf(rev: Pick<RevisionRow, 'id' | 'reverts'>): number[] {
    if (rev.reverts === null) return [];
    const listed = this.db
      .prepare<[number], { target_id: number }>(
        'SELECT target_id FROM revert_targets WHERE revision_id = ? ORDER BY seq',
      )
      .all(rev.id)
      .map((r) => r.target_id);
    return listed.length ? listed : [rev.reverts];
  }

  private revertAll(run: Applier, rev: RevisionRow): RevertReport {
    const reports = this.targetsOf(rev).map((t) => run.revert(t));
    if (reports.length === 1) return reports[0]!;
    return {
      reverted: reports[0]!.reverted,
      restored: reports.flatMap((r) => r.restored),
      questions: reports.flatMap((r) => r.questions),
      dependents: reports.flatMap((r) => r.dependents),
      together: reports.map((r) => r.reverted),
      ...(reports.some((r) => r.withdrawn?.length)
        ? { withdrawn: reports.flatMap((r) => r.withdrawn ?? []) }
        : {}),
      ...(reports.some((r) => r.notWithdrawn?.length)
        ? { notWithdrawn: reports.flatMap((r) => r.notWithdrawn ?? []) }
        : {}),
      ...(reports.some((r) => r.rulings?.length) ? { rulings: reports.flatMap((r) => r.rulings ?? []) } : {}),
      ...(reports.some((r) => r.standAgain?.length)
        ? { standAgain: reports.flatMap((r) => r.standAgain ?? []) }
        : {}),
      ...(reports.some((r) => r.contests?.length)
        ? { contests: reports.flatMap((r) => r.contests ?? []) }
        : {}),
      ...(reports.some((r) => r.notRestored?.length)
        ? { notRestored: reports.flatMap((r) => r.notRestored ?? []) }
        : {}),
    };
  }
}

/** WRITE-4: the live facts and image notes citing a ruling (WRITE-4b: also read by its start-up pass). */
export function restingOnRuling(db: Database, id: number, uid: string): string[] {
  const facts = db
    .prepare<[number], { uid: string }>(
      `SELECT f.uid FROM refs x JOIN facts f ON f.id = x.from_id
        WHERE x.from_kind = 'fact' AND x.to_kind = 'ruling' AND x.to_id = ? AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(id)
    .map((f) => f.uid);
  const notes = hasWikiTable(db, 'image_notes')
    ? db
        .prepare<[string, string], { uid: string }>(
          `SELECT n.uid FROM image_notes n WHERE n.deleted = 0 AND n.rulings LIKE ?
             AND EXISTS (SELECT 1 FROM json_each(n.rulings) j WHERE j.value = ?) ORDER BY n.id`,
        )
        .all(`%${uid}%`, uid)
        .map((n) => n.uid)
    : [];
  return [...facts, ...notes];
}

/** W3b.2: “also unlinked in this block” in words, shortly. */
export function alsoUnlinkedWords(list: readonly AlsoUnlinked[], max = 8): string {
  const shown = list.slice(0, max).map(
    (a) =>
      `also unlinked in ${a.block}: ${a.names
        .map((n) => {
          // W4a (ADR 0119, L4): the entity a name already finds, so that linking it is one step.
          const found = (a.entities ?? []).filter((e) => e.name === n);
          return `“${n}”${found.length ? ` (${found.map((e) => `${e.uid}, ${e.type}`).join('; or ')})` : ''}`;
        })
        .join(', ')}`,
  );
  return `${shown.join('; ')}${list.length > max ? `; and ${list.length - max} more blocks` : ''}`;
}

/** The existing records an operation touches (its bases). */
/** WRITE-1 (ADR 0164): what a base is kept of: a versioned record, an unresolved point, or what a record holds. */
type BaseKind = ItemKind | 'point' | 'passages' | 'facts';

/**
 * WRITE-1: the points an operation changes, and what a document retired or an entity deleted holds (a draft doing
 * either conflicts if it gained passages or facts since the operation was added).
 */
function heldBy(op: Op): [BaseKind, string][] {
  switch (op.op) {
    case 'edit_point':
    case 'narrow_point':
    case 'settle_point':
      return [['point', op.point]];
    case 'retire_document':
      return [['passages', op.document]];
    case 'delete_entity':
      return [
        ['passages', op.entity],
        ['facts', op.entity],
      ];
    default:
      return [];
  }
}

function touchedBy(op: Op): [ItemKind, string][] {
  switch (op.op) {
    case 'add_tag':
    case 'remove_tag':
    case 'rename_entity':
    case 'retype':
      return [['entity', op.entity]];
    case 'order_day':
      return op.events.map((e) => ['entity', e]);
    case 'order_lives':
      return [['entity', op.person], ...op.lives.map((l) => ['entity', l] as [ItemKind, string])];
    case 'order_documents':
      return (op.documents ?? []).map((d) => ['document', d] as [ItemKind, string]);
    case 'delete_entity':
      return op.redirect
        ? [
            ['entity', op.entity],
            ['entity', op.redirect],
          ]
        : [['entity', op.entity]];
    case 'bin_image':
      return [['entity', op.image]];
    case 'set_fact':
      return op.fact ? [['fact', op.fact]] : [];
    case 'retract_fact':
      return [['fact', op.fact]];
    case 'edit_block':
    case 'delete_block':
    case 'move_block':
      return [['block', op.block]];
    case 'update_document':
      return [['document', op.document]];
    case 'open_contest':
      return op.facts.map((f) => ['fact', f] as [ItemKind, string]);
    case 'rehome_document':
      return [['document', op.document]];
    case 'retire_document':
      return [
        ['document', op.document],
        ...(op.facts ? [['document', op.facts.to] as [ItemKind, string]] : []),
        ...(op.redirect?.startsWith('d_') ? [['document', op.redirect] as [ItemKind, string]] : []),
      ];
    case 'merge_entities':
    case 'fold_entity':
      return [
        ['entity', op.from],
        ['entity', op.into],
      ];
    default:
      return [];
  }
}

/** W4g.2 (FB-055): the image type's key (the import's image entities, src/wiki/images/records.ts). */
const IMAGE_TYPE = 'image';
const EVENT_TYPE = 'event';
/** FB-144: why an event's title takes no date. */
export const EVENT_TITLE_UNDATED =
  'An event’s title is a catalogue title, given by whoever recorded it, not a name it bore in the world, so it takes no date: retitle it with no from (the old title is kept as an alias). A name the event was known by in the world for a time is a dated alias (wiki_set_facts, property alias, with start and end).';

// ---------------------------------------------------------------------------------------------- the applier

interface Local {
  readonly kind: string;
  readonly uid: string;
}

class Applier {
  readonly dashes = new Dashes();
  readonly descriptionPadding = new Map<number, number>();
  readonly locals = new Map<string, Local>();
  readonly touched: Touched = newTouched();
  /** W3b: the revision's resolve_name choices, by normalised name. */
  readonly nameChoices = new Map<string, NameChoice[]>();

  /** W4g.2 (FB-052): a resolve_name choice kept; one without blocks replaces the name's earlier one without blocks. */
  private choose(norm: string, c: NameChoice): void {
    const list = (this.nameChoices.get(norm) ?? []).filter((x) =>
      c.blocks ? !x.blocks?.some((b) => c.blocks!.includes(b)) : !!x.blocks,
    );
    this.nameChoices.set(norm, [...list, c]);
  }
  private readonly wiki: number;
  private readonly rev: number;
  /** W4h (ADR 0147, FB-060): the operation running (1-based), for a refusal that names an earlier one. */
  private opIndex = 0;
  /** W4h: names to link in place, run longest first once the revision's other operations have run. */
  private readonly pendingLinks: {
    name: string;
    entity: string;
    blocks: readonly string[];
    index: number;
  }[] = [];
  /** W4h: names linked in place in this revision, by block id: the name and its operation. */
  private readonly linkedIn = new Map<number, { name: string; index: number }[]>();
  /** W4h: names whose words in a block a longer name of the same call took. */
  readonly newTags: string[] = [];
  readonly taken: { name: string; block: string; by: string }[] = [];
  /** FB-137: names the bridge linked (rule 4), choices that linked nothing (rule 1), and “not an entity” held (rule 3). */
  readonly linkedByBridge: NameLink[] = [];
  readonly notLinked: NameLink[] = [];
  readonly notEntityOnce: { name: string; holder: { uid: string; name: string; type: string } }[] = [];
  /** FB-137, FB-139: the shared rules for names, made when first needed. */
  private nameRulesCache: NameRules | null = null;
  private get nameRules(): NameRules {
    return (this.nameRulesCache ??= new NameRules(this.store, this.wiki));
  }
  /** Appends to a document's end in this revision: keys spread at once, so long runs keep short keys. */
  private readonly appendKeys = new Map<number, string[]>();
  /** FB-148: the images given a title in this revision, checked once every operation has run ({@link checkTitles}). */
  private readonly titled = new Set<number>();
  /** TOOL-2: date facts this revision made on events, and each event's live dates before this revision touched them. */
  private readonly newEventDates = new Set<number>();
  private readonly eventDatesBefore = new Map<number, number>();
  /**
   * FB-152: each event's repeated participants (pairs of fact ids) before this revision first touched its participants,
   * and the participant entries this revision wrote ({@link checkParticipants}).
   */
  private readonly repeatsBefore = new Map<number, Set<string>>();
  private readonly participantsWritten = new Set<number>();
  /** WRITE-2: documents and questions that followed a merge to the page that survives. */
  readonly followed: Followed[] = [];
  /**
   * WRITE-6 (issue #304): the operations (numbered from 1) that are an agent's, checked for an edit that swaps a heading
   * for a passage or a passage for a heading by mistake; null (the owner's editor, a revert, a start-up pass, a draft
   * applied): none.
   */
  guardTypes: ((index: number) => boolean) | null = null;
  /** WRITE-6: each passage such an edit would have swapped, in words. */
  private readonly typeChanges: string[] = [];
  /** MERGE-1: a span's own first or last date folded into it by a merge of events, in words. */
  readonly spanFolds: string[] = [];

  /**
   * WRITE-2: the page a document or question goes on: the one named, or, when that was merged away since, the page it
   * was merged into (followed through every merge, and said in the answer). A page deleted outright is refused.
   */
  private livePage(ref: string, what: 'document' | 'question'): { page: EntityRow; from: EntityRow | null } {
    const named = this.store.entity(this.u(ref));
    if (named.wiki_id !== this.wiki) throw new WikiError('NOT_FOUND', `No entity ${ref}.`);
    if (!named.deleted) return { page: named, from: null };
    const page = this.store.follow(named);
    if (page.id === named.id || page.deleted)
      throw new WikiError(
        'NOT_FOUND',
        `${named.display_name} (${named.uid}) has been deleted: a ${what} cannot go on it.${page.id !== named.id ? ` It was merged into ${page.display_name} (${page.uid}), which has been deleted too.` : ''}`,
      );
    return { page, from: named };
  }

  private noteFollowed(kind: Followed['kind'], uid: string, from: EntityRow, onto: EntityRow) {
    this.followed.push({
      kind,
      uid,
      from: from.uid,
      onto: onto.uid,
      words: `${from.display_name} (${from.uid}) was merged into ${onto.display_name} (${onto.uid}), so the ${kind} ${uid} is on ${onto.display_name}.`,
    });
  }

  constructor(
    private readonly store: WikiStore,
    private readonly row: RevisionRow,
  ) {
    this.wiki = row.wiki_id;
    this.rev = row.id;
    this.journal = new SideEffects(store, row.id);
    this.planAppends(JSON.parse(row.ops) as Op[]);
  }

  private get db() {
    return this.store.db;
  }

  /** A uid from a reference (`$local` resolved). */
  private u(r: string): string {
    if (!r.startsWith('$')) return r;
    const l = this.locals.get(r);
    if (!l) throw new WikiError('NOT_FOUND', `No earlier operation of this revision created ${r}.`);
    return l.uid;
  }

  private bind(r: string | undefined, kind: string, uid: string) {
    if (r === undefined) return;
    if (this.locals.has(r)) throw new WikiError('INVALID', `${r} is used twice in this revision.`);
    this.locals.set(r, { kind, uid });
  }

  private date(d: DateSpec | null | undefined): DateSpec | null {
    return d ? mapAnchors(d, (x) => this.u(x)) : null;
  }

  /** W4g.2 (ADR 0138): a side as given, its entity resolved. */
  private sideOf(v: { text: string } | { entity: string } | null | undefined): FactSide | null {
    if (!v) return null;
    return 'text' in v ? { text: v.text.trim() } : { entity: this.u(v.entity) };
  }

  private value(v: ValueInput): FactValue {
    if ('text' in v) return { kind: 'text', text: v.text };
    if ('entity' in v) return { kind: 'entity', entity: this.u(v.entity) };
    if ('date' in v) return { kind: 'date', date: this.date(v.date)! };
    if ('number' in v) return { kind: 'number', number: v.number };
    if ('recurring' in v) {
      const cal = this.store.calendar(this.wiki);
      const world = this.db
        .prepare<[number], { name: string }>('SELECT name FROM wikis WHERE id = ?')
        .get(this.wiki)?.name;
      const r = typeof v.recurring === 'string' ? readRecurring(cal, v.recurring, world) : v.recurring;
      checkRecurring(cal, r, world);
      return { kind: 'recurring', recurring: r };
    }
    return { kind: 'enum', value: v.enum };
  }

  private planAppends(ops: Op[]) {
    const counts = new Map<string, number>();
    for (const o of ops)
      if (o.op === 'insert_block' && o.after == null && o.before == null && !o.document.startsWith('$'))
        counts.set(o.document, (counts.get(o.document) ?? 0) + 1);
    // Documents created in this revision are planned when created (their uid is not known yet): see createDocument.
    for (const [doc, n] of counts) {
      const d = this.store.document(doc);
      this.appendKeys.set(d.id, spread(this.lastPosition(d.id, true), null, n));
    }
    this.pendingNewDocAppends = new Map();
    for (const o of ops)
      if (o.op === 'insert_block' && o.after == null && o.before == null && o.document.startsWith('$'))
        this.pendingNewDocAppends.set(o.document, (this.pendingNewDocAppends.get(o.document) ?? 0) + 1);
  }
  private pendingNewDocAppends = new Map<string, number>();

  /**
   * The last position in use in a document. WRITE-5: with `any`, deleted passages count too, so a passage appended
   * after the last one was deleted never takes the deleted one's place (a revert would put both in one place).
   */
  private lastPosition(docId: number, any = false): string | null {
    return (
      this.db
        .prepare<[number], { position: string }>(
          `SELECT position FROM blocks WHERE document_id = ?${any ? '' : ' AND deleted = 0'} ORDER BY position DESC, id DESC LIMIT 1`,
        )
        .get(docId)?.position ?? null
    );
  }

  /**
   * WRITE-5: `pos`, or failing that a position between it and `upper` that no passage of the document holds, deleted or
   * not (a deleted passage keeps its place, for a revert to put it back there).
   */
  private freePosition(docId: number, pos: string, upper: string | null, except?: number): string {
    const taken = this.db.prepare<[number, string, number], { n: number }>(
      'SELECT count(*) AS n FROM blocks WHERE document_id = ? AND position = ? AND id <> ?',
    );
    for (let i = 0; i < 64 && taken.get(docId, pos, except ?? -1)!.n > 0; i++) pos = between(pos, upper);
    return pos;
  }

  /**
   * WRITE-5: a passage a revert puts back, at its own place unless another live passage holds that place now (then
   * just after it, at a free position).
   */
  private restoredPlace(id: number, goal: BlockState): BlockState {
    if (goal.deleted) return goal;
    const docId = this.store.document(goal.document).id;
    const held = this.db
      .prepare<[number, string, number], { n: number }>(
        'SELECT count(*) AS n FROM blocks WHERE document_id = ? AND position = ? AND id <> ? AND deleted = 0',
      )
      .get(docId, goal.position, id)!.n;
    if (!held) return goal;
    const next =
      this.db
        .prepare<[number, string], { position: string }>(
          'SELECT position FROM blocks WHERE document_id = ? AND position > ? ORDER BY position, id LIMIT 1',
        )
        .get(docId, goal.position)?.position ?? null;
    return { ...goal, position: this.freePosition(docId, between(goal.position, next), next, id) };
  }

  private neighbour(docId: number, position: string, dir: 'next' | 'prev'): string | null {
    const sql =
      dir === 'next'
        ? 'SELECT position FROM blocks WHERE document_id = ? AND deleted = 0 AND position > ? ORDER BY position, id LIMIT 1'
        : 'SELECT position FROM blocks WHERE document_id = ? AND deleted = 0 AND position < ? ORDER BY position DESC, id DESC LIMIT 1';
    return (
      this.db.prepare<[number, string], { position: string }>(sql).get(docId, position)?.position ?? null
    );
  }

  /** A position for a block in `docId` after `after` or before `before` (neither: at the end). */
  private place(
    docId: number,
    after: string | null | undefined,
    before: string | null | undefined,
    self?: number,
  ): string {
    if (after != null) {
      const a = this.store.block(this.u(after));
      if (a.document_id !== docId || a.deleted)
        throw new WikiError('INVALID', `Block ${a.uid} is not in that document.`);
      const next = this.neighbourSkipping(docId, a.position, 'next', self);
      return this.freePosition(docId, between(a.position, next), next, self);
    }
    if (before != null) {
      const b = this.store.block(this.u(before));
      if (b.document_id !== docId || b.deleted)
        throw new WikiError('INVALID', `Block ${b.uid} is not in that document.`);
      return this.freePosition(
        docId,
        between(this.neighbourSkipping(docId, b.position, 'prev', self), b.position),
        b.position,
        self,
      );
    }
    const planned = this.appendKeys.get(docId);
    if (planned && planned.length > 0) return this.freePosition(docId, planned.shift()!, null, self);
    return this.freePosition(docId, between(this.lastPosition(docId, true), null), null, self);
  }

  private neighbourSkipping(
    docId: number,
    position: string,
    dir: 'next' | 'prev',
    self?: number,
  ): string | null {
    const n = this.neighbour(docId, position, dir);
    if (n === null || self === undefined) return n;
    const selfPos = this.store.block(self).position;
    return n === selfPos ? this.neighbour(docId, n, dir) : n;
  }

  // ------------------------------------------------------------------------------------------------ operations

  /** W3b: entities this revision created, by their name normalised (a stub resolves its name in the prose). */
  stubNames(): Map<string, string> {
    const out = new Map<string, string>();
    for (const c of this.db
      .prepare<[number], { item_id: number }>(
        "SELECT item_id FROM changes WHERE revision_id = ? AND item_kind = 'entity' AND before IS NULL",
      )
      .all(this.rev)) {
      const e = this.store.entity(c.item_id);
      if (e.deleted || e.person_id !== null) continue;
      out.set(normName(e.display_name), e.uid);
    }
    return out;
  }

  /**
   * FB-148 (the owner's decision of 22 December 2026): a title that holds the artist is refused, in words saying what
   * to do, for every image given a title in this revision (created or retitled), by an agent or by the owner. Checked
   * once every operation has run, so the artist given in the same call counts. The import's own revisions, a revert and
   * the bridge's once-only passes are not checked (they carry titles forward rather than give them).
   */
  checkTitles(): void {
    if (!this.titled.size) return;
    if (
      this.row.author === UNCHECKED_AUTHOR ||
      this.row.reverts !== null ||
      this.row.author.startsWith('bridge (')
    )
      return;
    const texts = this.db.prepare<[number, string], { t: string | null }>(
      'SELECT value_text AS t FROM facts WHERE subject_id = ? AND property = ? AND deleted = 0 ORDER BY id',
    );
    const wikiArtists = this.db
      .prepare<[number], { t: string }>(
        `SELECT DISTINCT f.value_text AS t FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE f.wiki_id = ? AND f.property = 'artist' AND f.deleted = 0 AND e.deleted = 0 AND f.value_text IS NOT NULL`,
      )
      .all(this.wiki)
      .map((r) => r.t);
    const depictedNames = this.db.prepare<[number], { t: string }>(
      `SELECT n.value_text AS t FROM facts d JOIN facts n ON n.subject_id = d.value_entity
        WHERE d.subject_id = ? AND d.property = 'depicts' AND d.deleted = 0
          AND n.property IN ('name', 'alias') AND n.deleted = 0 AND n.value_text IS NOT NULL`,
    );
    for (const id of this.titled) {
      const e = this.store.entity(id);
      if (e.deleted || e.type_key !== IMAGE_TYPE) continue;
      const own = texts
        .all(id, ARTIST_FIELD)
        .map((r) => r.t)
        .filter((t): t is string => t !== null);
      const ctx = { own, wiki: wikiArtists, depicted: depictedNames.all(id).map((r) => r.t) };
      for (const title of texts.all(id, 'name').map((r) => r.t)) {
        if (!title) continue;
        const r = artistInTitle(title, ctx);
        if (r)
          throw new WikiError('ARTIST_IN_TITLE', `Not titled “${title}”: ${r.message}`, {
            image: e.uid,
            title,
            part: r.part,
            kind: r.kind,
            ...(r.artist ? { artist: r.artist } : {}),
            suggestedTitle: r.title,
          });
      }
    }
  }

  /** FB-137 (rule 1): the remembered “not an entity” decisions for a name (with its possessive or without), forgotten. */
  private forgetDecision(name: string): void {
    const rows = this.db
      .prepare<
        [number, string, string],
        { norm: string; name: string; reason: string; revision_id: number | null; created_at: number }
      >(
        'SELECT norm, name, reason, revision_id, created_at FROM name_decisions WHERE wiki_id = ? AND norm IN (?, ?)',
      )
      .all(this.wiki, normName(name), bareName(name));
    for (const r of rows)
      this.side(
        { sql: 'DELETE FROM name_decisions WHERE wiki_id = ? AND norm = ?', params: [this.wiki, r.norm] },
        {
          sql: 'INSERT OR IGNORE INTO name_decisions (wiki_id, norm, name, reason, revision_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          params: [this.wiki, r.norm, r.name, r.reason, r.revision_id, r.created_at],
        },
      );
  }

  /**
   * FB-026: the name's plain words in each block become a mention of the entity, and nothing else changes. A block
   * where nothing would change (the name is not in its plain words, or is a mention already) is named in the refusal.
   *
   * W4h (ADR 0147, FB-060): the names of one revision are linked once its other operations have run, longest first in
   * each block, so “restored Rangawan Empire” takes its words before “Rangawan” links the rest. A name whose words in a
   * block all lie inside a longer name of the same call is reported (`taken`), never refused; a refusal caused by an
   * earlier name of the call names that operation.
   */
  linkPending(): void {
    const order = this.pendingLinks
      .map((p, k) => ({ p, k, n: normName(p.name).length }))
      .sort((x, y) => y.n - x.n || x.k - y.k);
    this.pendingLinks.length = 0;
    for (const { p } of order) this.linkInPlace(p.name, p.entity, p.blocks, p.index);
  }

  private linkInPlace(name: string, entity: string, blocks: readonly string[], index: number): void {
    const unchanged: string[] = [];
    const causes = new Set<string>();
    const inside = new Set<string>();
    const norm = normName(name);
    for (const ref of new Set(blocks)) {
      const b = this.store.block(this.u(ref));
      if (b.deleted || this.store.document(b.document_id).wiki_id !== this.wiki)
        throw new WikiError('NOT_FOUND', `No block ${ref}.`);
      const st = this.store.blockState(b);
      // FB-139 (rule 6): never inside a longer name another entity holds.
      const content = linkNames(st.content, new Map([[name, { entity }]]), {
        inLonger: this.nameRules.inLonger,
        skipped: (_n, longer) => inside.add(`“${longer}”`),
      });
      const earlier = this.linkedIn.get(b.id) ?? [];
      if (canonical(content) === canonical(st.content)) {
        const by = earlier.find((x) => x.name !== name && ` ${normName(x.name)} `.includes(` ${norm} `));
        if (by) this.taken.push({ name, block: b.uid, by: by.name });
        else {
          unchanged.push(b.uid);
          for (const x of earlier) causes.add(`operation ${x.index} (resolve_name “${x.name}”)`);
        }
      } else this.store.writeBlock(this.wiki, this.rev, b.id, { ...st, content: normalContent(content) });
      this.linkedIn.set(b.id, [...earlier, { name, index }]);
    }
    if (unchanged.length)
      throw new WikiError(
        'INVALID',
        `“${name}” is not in the plain words of ${unchanged.join(', ')} (written otherwise, or a mention already)${inside.size ? `; where it is written, it is inside a longer name another entity holds (${[...inside].join(', ')}), which is never linked by its part` : ''}${causes.size ? `; an earlier name of this call linked words there first: ${[...causes].join(', ')}` : ''}: nothing would change there. Read the block${unchanged.length === 1 ? '' : 's'} and name only those that hold it.`,
        { blocks: unchanged, operation: index },
      );
  }

  /** W3b: a block rewritten with names linked (the names phase). */
  relink(blockId: number, content: BlockContent): void {
    const b = this.store.block(blockId);
    this.store.writeBlock(this.wiki, this.rev, b.id, { ...this.store.blockState(b), content });
  }

  repairDashes(repair: DashRepair): void {
    // Documents and blocks are validated in their original form before adding spaces.
    for (const { kind, id, state } of repair.records) {
      if (kind === 'document')
        this.store.writeDocument(this.wiki, this.rev, id, state as DocumentState, undefined, this.dashes);
      else if (kind === 'block')
        this.store.writeBlock(this.wiki, this.rev, id, state as BlockState, undefined, this.dashes);
      else this.store.writeState(this.wiki, this.rev, kind, id, state, this.touched);
    }
    // The plan wrote the display names alongside their facts. Refreshing would move the addresses.
    this.touched.names.clear();
    // Changing punctuation cannot move an event or invalidate a deduction.
    this.touched.events.clear();
    this.touched.facts.clear();
    for (const [change, inverse] of repair.sides) this.side(change, inverse);
    for (const { row, name } of repair.features)
      writeFeature(this.store, this.wiki, this.rev, row.id, { ...featureStateOf(row), name });
    for (const { uid, text } of repair.notes) {
      const cur = imageNoteState(this.store, uid)!;
      const next = { ...cur.state, text };
      writeImageNote(this.store, this.wiki, uid, next, this.row.author);
      this.imageRecord('note', uid, cur.imageId, cur.state, next);
    }
  }

  op(o: Op): void {
    this.opIndex++;
    switch (o.op) {
      case 'create_entity':
        return this.createEntity({
          ...o,
          name: this.dashes.text(o.name, o.type === IMAGE_TYPE ? 'images' : 'names', `name “${o.name}”`),
          ...(o.nameNote ? { nameNote: this.dashes.text(o.nameNote, 'facts', `note on ${o.name}`) } : {}),
        });
      case 'use_entity': {
        const e = this.store.follow(this.store.entity(this.u(o.entity)));
        if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${o.entity}.`);
        this.bind(o.ref, 'entity', e.uid);
        return;
      }
      case 'resolve_name': {
        const name = replaceDashes(o.name).out;
        const norm = normName(name);
        if (!norm) throw new WikiError('INVALID', `“${name}” is not a name.`);
        if (o.entity !== undefined) {
          const e = this.store.entity(this.u(o.entity));
          if (e.wiki_id !== this.wiki || e.deleted)
            throw new WikiError('NOT_FOUND', `No entity ${o.entity}.`);
          const blocks = o.blocks?.map((r) => this.store.block(this.u(r)).uid);
          this.choose(norm, { name, entity: e.uid, ...(blocks ? { blocks } : {}) });
          if (o.blocks)
            this.pendingLinks.push({ name, entity: e.uid, blocks: o.blocks, index: this.opIndex });
          // FB-137 (rule 1): an explicit choice forgets a remembered “not an entity” for the name; a revert restores it.
          this.forgetDecision(name);
          return;
        }
        this.choose(norm, { name, notEntity: o.notEntity! });
        // FB-137 (rule 3): a name an entity holds is settled for this revision's blocks only, and not remembered.
        const holder = this.nameRules.holder(name);
        if (holder) {
          if (!this.notEntityOnce.some((x) => normName(x.name) === norm))
            this.notEntityOnce.push({
              name,
              holder: { uid: holder.uid, name: holder.name, type: holder.type },
            });
          return;
        }
        this.side(
          {
            sql: 'INSERT OR IGNORE INTO name_decisions (wiki_id, norm, name, reason, revision_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            params: [this.wiki, norm, name, o.notEntity!, this.rev, this.store.now()],
          },
          {
            sql: 'DELETE FROM name_decisions WHERE wiki_id = ? AND norm = ? AND revision_id = ?',
            params: [this.wiki, norm, this.rev],
          },
        );
        return;
      }
      case 'rename_entity':
        if (o.correction)
          return this.correctName(o.entity, o.name, o.start, o.retrospective === true, o.nameKind);
        return this.renameEntity(o.entity, o.name, o.start, o.retrospective === true, o.nameKind);
      case 'order_names':
        return this.orderNames(o.entity, o.names, o.field ?? 'name');
      case 'order_day':
        if (this.row.author !== OWNER_AUTHOR && !o.ownerWords)
          throw new WikiError(
            'OWNER_WORDS_REQUIRED',
            'Order a day by hand only on the owner’s instruction. Give ownerWords. Otherwise record after from the prose.',
          );
        return orderDay(
          this.store,
          this.wiki,
          this.rev,
          o.events.map((e) => this.u(e)),
        );
      case 'order_lives':
        return this.orderLives(o.person, o.lives);
      case 'add_tag':
      case 'remove_tag': {
        const e = this.store.entity(this.u(o.entity));
        if (e.deleted || e.wiki_id !== this.wiki)
          throw new WikiError('NOT_FOUND', 'No such entity in this wiki.');
        const group = tagIndex(this.store, this.wiki).get(tagKey(o.tag));
        const existing = group?.members.get(e.id);
        const adding = o.op === 'add_tag';
        if (adding && existing) return;
        if (!adding && !existing)
          throw new WikiError('NOT_FOUND', `${e.display_name} has no tag “${o.tag}”.`);
        if (adding && !group) this.newTags.push(o.tag);
        for (const tag of existing?.raw ?? [group?.tag ?? o.tag]) {
          const params = [this.wiki, e.id, tag];
          const add = {
            sql: 'INSERT OR IGNORE INTO tags(wiki_id,entity_id,tag) VALUES(?,?,?)',
            params,
            tagChange: `tags ${e.display_name} ‘${tag}’`,
          };
          const remove = {
            sql: 'DELETE FROM tags WHERE wiki_id=? AND entity_id=? AND tag=?',
            params,
            tagChange: `removes ‘${tag}’ from ${e.display_name}`,
          };
          if (adding) this.side(add, remove);
          else this.side(remove, add);
        }
        return;
      }
      case 'order_documents':
        return this.orderDocuments(o.entity, o.documents ?? null);
      case 'retype':
        return this.retype(o);
      case 'delete_entity':
        this.refuseImageDelete(o.entity);
        return o.redirect
          ? this.mergeEntities(this.u(o.entity), this.u(o.redirect), true, 'redirect')
          : o.plain
            ? this.deleteEntityPlain(o.entity)
            : this.deleteEntity(o.entity);
      case 'bin_image':
        return this.binImage(o);
      case 'set_fact':
        return this.setFact(o);
      case 'retract_fact': {
        const f = this.store.fact(this.u(o.fact));
        if (o.of !== undefined) this.factOf(f, o.of, 'retract');
        if (f.property === 'date') this.noteEventDates(f.subject_id);
        this.retractCited(f);
        this.store.writeFact(
          this.wiki,
          this.rev,
          f.id,
          { ...this.store.factState(f), deleted: true },
          this.touched,
        );
        return;
      }
      case 'set_link':
        return this.setLink(o);
      case 'create_collection':
      case 'change_collection':
      case 'delete_collection':
        return this.collection(o);
      case 'create_timeline':
      case 'change_timeline':
      case 'delete_timeline':
        return this.timeline(o);
      case 'create_map':
      case 'change_map':
      case 'delete_map':
        return this.map(o);
      case 'add_feature':
      case 'change_feature':
      case 'delete_feature':
        return this.feature(o);
      case 'link':
        return this.setFact({
          op: 'set_fact',
          ...(o.ref ? { ref: o.ref } : {}),
          subject: o.from,
          property: o.property,
          value: { entity: o.to },
          ...(o.role ? { role: o.role } : {}),
          ...(o.start !== undefined ? { start: o.start } : {}),
          ...(o.end !== undefined ? { end: o.end } : {}),
          ...(o.uid ? { uid: o.uid } : {}),
        });
      case 'create_document': {
        // WRITE-2: never on a page merged away (it follows the merge) or deleted (refused).
        const at = o.entity !== undefined ? this.livePage(o.entity, 'document') : null;
        const e = at?.page ?? null;
        if (at?.from && o.description && this.descriptionOf(at.page.id))
          throw new WikiError(
            'CONFLICT',
            `${at.from.display_name} (${at.from.uid}) was merged into ${at.page.display_name} (${at.page.uid}), which has a description of its own: edit that instead.`,
          );
        this.fresh('document', o.uid);
        const d = this.store.writeDocument(
          this.wiki,
          this.rev,
          null,
          {
            entity: e?.uid ?? null,
            ...(o.description ? { kind: DESCRIPTION_KIND } : o.kind !== undefined ? { kind: o.kind } : {}),
            ...(o.folder ? { folder: o.folder } : {}),
            ...(o.description
              ? {}
              : o.position !== undefined
                ? { position: o.position }
                : e
                  ? this.arrivingPosition(e.id)
                  : {}),
            name: o.description ? DESCRIPTION_NAME : o.name,
            scope: o.scope ?? [],
            deleted: false,
            ...(o.narrative ? { narrative: o.narrative } : {}),
            ...(o.superseded ? { superseded: o.superseded } : {}),
          },
          o.uid,
          this.dashes,
        );
        this.bind(o.ref, 'document', d.uid);
        if (at?.from) this.noteFollowed('document', d.uid, at.from, at.page);
        const n = o.ref ? this.pendingNewDocAppends.get(o.ref) : undefined;
        if (n) this.appendKeys.set(d.id, spread(null, null, n));
        return;
      }
      case 'insert_block': {
        const d = this.store.document(this.u(o.document));
        if (d.wiki_id !== this.wiki || d.deleted)
          throw new WikiError('NOT_FOUND', `No document ${o.document}.`);
        this.fresh('block', o.uid);
        const input = this.content(o.content);
        const b = this.store.writeBlock(
          this.wiki,
          this.rev,
          null,
          {
            document: d.uid,
            position: this.place(d.id, o.after, o.before),
            content: input,
            deleted: false,
          },
          o.uid,
          this.dashes,
        );
        if (d.kind === DESCRIPTION_KIND)
          this.descriptionPadding.set(b.id, b.text.length - plainText(input).length);
        this.bind(o.ref, 'block', b.uid);
        return;
      }
      case 'edit_block': {
        // FB-087: finish earlier links on the original text before a later edit
        // replaces that block. Preserve longest-first matching among those links.
        if (this.pendingLinks.some((p) => p.blocks.some((ref) => this.u(ref) === this.u(o.block))))
          this.linkPending();
        const b = this.liveBlock(this.u(o.block));
        if (b.deleted) throw new WikiError('NOT_FOUND', `Block ${b.uid} has been deleted.`);
        const doc = this.store.document(b.document_id);
        const input = this.content(o.content);
        if (o.allowTypeChange !== true && this.guardTypes?.(this.opIndex)) this.noteTypeChange(b, input);
        const written = this.store.writeBlock(
          this.wiki,
          this.rev,
          b.id,
          {
            ...this.store.blockState(b),
            content: input,
          },
          undefined,
          this.dashes,
        );
        if (doc.kind === DESCRIPTION_KIND)
          this.descriptionPadding.set(b.id, written.text.length - plainText(input).length);
        return;
      }
      case 'delete_block': {
        const b = this.liveBlock(this.u(o.block));
        this.store.writeBlock(this.wiki, this.rev, b.id, { ...this.store.blockState(b), deleted: true });
        return;
      }
      case 'move_block': {
        const b = this.liveBlock(this.u(o.block));
        const position = this.place(b.document_id, o.after, o.before, b.id);
        this.store.writeBlock(this.wiki, this.rev, b.id, { ...this.store.blockState(b), position });
        return;
      }
      case 'open_question': {
        const point = o.point !== undefined ? this.store.point(this.u(o.point)) : null;
        if (point && point.wiki_id !== this.wiki)
          throw new WikiError('NOT_FOUND', `No unresolved point ${point.uid}.`);
        // WRITE-2: a page it names that was merged away since is followed to the page that survives; one deleted
        // outright is refused.
        const moved: [EntityRow, EntityRow][] = [];
        const items = (o.items ?? []).map((i) => {
          const u = this.u(i);
          if (kindOfUid(u) !== 'entity') return u;
          const at = this.livePage(u, 'question');
          if (at.from) moved.push([at.from, at.page]);
          return at.page.uid;
        });
        if (point && !items.length) items.push(this.store.uidOf('entity', point.entity_id));
        const q = this.openQuestion(
          'open',
          o.text,
          { ...(o.sides ? { sides: o.sides } : {}), ...(o.context ? { context: o.context } : {}) },
          items,
          o.uid,
          point?.id,
        );
        refuseRepeat(this.db, this.wiki, this.store.question(q).id);
        for (const [from, onto] of moved) this.noteFollowed('question', q, from, onto);
        this.bind(o.ref, 'question', q);
        return;
      }
      case 'record_point': {
        const e = this.store.entity(this.u(o.entity));
        if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${e.uid}.`);
        const p = this.recordPoint(e.id, o.text.trim(), this.pointItems(o.items ?? []), o.uid);
        this.bind(o.ref, 'point', p.uid);
        return;
      }
      case 'edit_point':
      case 'narrow_point': {
        const p = this.openPoint(this.u(o.point), o.op === 'edit_point');
        const text = o.text && this.dashes.text(o.text.trim(), 'points', p.uid);
        if (text !== undefined && text !== p.text)
          this.side(
            { sql: 'UPDATE points SET text = ? WHERE id = ?', params: [text, p.id] },
            { sql: 'UPDATE points SET text = ? WHERE id = ?', params: [p.text, p.id] },
          );
        if (o.op === 'narrow_point') {
          const mark = 'UPDATE points SET narrowed_rev = ? WHERE id = ?';
          this.side({ sql: mark, params: [this.rev, p.id] }, { sql: mark, params: [p.narrowed_rev, p.id] });
          const want = this.pointItems(o.items);
          const key = (k: string, i: number) => `${k}:${i}`;
          const has = this.db
            .prepare<[number], { item_kind: string; item_id: number }>(
              'SELECT item_kind, item_id FROM point_items WHERE point_id = ?',
            )
            .all(p.id);
          const wanted = new Set(want.map(([k, i]) => key(k, i)));
          const held = new Set(has.map((r) => key(r.item_kind, r.item_id)));
          const del = 'DELETE FROM point_items WHERE point_id = ? AND item_kind = ? AND item_id = ?';
          const ins = 'INSERT OR IGNORE INTO point_items (point_id, item_kind, item_id) VALUES (?, ?, ?)';
          for (const r of has)
            if (!wanted.has(key(r.item_kind, r.item_id)))
              this.side(
                { sql: del, params: [p.id, r.item_kind, r.item_id] },
                { sql: ins, params: [p.id, r.item_kind, r.item_id] },
              );
          for (const [k, i] of want)
            if (!held.has(key(k, i)))
              this.side({ sql: ins, params: [p.id, k, i] }, { sql: del, params: [p.id, k, i] });
        }
        return;
      }
      case 'settle_point': {
        const p = this.openPoint(this.u(o.point));
        this.settlePoint(
          p.id,
          o.settlement.trim(),
          o.ruling !== undefined ? this.citedRuling(o.ruling) : null,
        );
        return;
      }
      case 'answer_question': {
        const q = this.store.question(this.u(o.question));
        if (q.became_point !== null)
          throw new WikiError(
            'INVALID',
            `${q.uid} is not a question: it became the unresolved point ${this.store.uidOf('point', q.became_point)} (W4c.6). Settle the point (settle_point), or ask the owner about it (wiki_ask with point).`,
          );
        if (!this.db.prepare(`SELECT 1 FROM questions q WHERE q.id = ? AND ${OPEN_QUESTION}`).get(q.id))
          throw new WikiError('INVALID', `Question ${q.uid} is already answered or withdrawn.`);
        const ruling = o.ruling !== undefined ? this.citedRuling(o.ruling) : null;
        if (o.settles) {
          if (q.point_id === null)
            throw new WikiError(
              'INVALID',
              `Question ${q.uid} is not about an unresolved point: there is none to settle.`,
            );
          const p = this.store.point(q.point_id);
          if (p.state === 'open') this.settlePoint(p.id, o.answer.trim(), ruling);
        }
        // Some migration fixtures write an answer before 0041 is installed.
        const versioned = 'answered_rev' in q;
        this.side(
          {
            sql: `UPDATE questions SET state = 'answered', answer = ?, answered_at = ?, ruling_id = ?${versioned ? ', answered_rev = ?' : ''} WHERE id = ?`,
            params: [o.answer, this.store.now(), ruling, ...(versioned ? [this.rev] : []), q.id],
          },
          {
            sql: `UPDATE questions SET state = 'open', answer = NULL, answered_at = NULL, ruling_id = NULL${versioned ? ', answered_rev = NULL' : ''} WHERE id = ?`,
            params: [q.id],
          },
        );
        return;
      }
      case 'update_document': {
        const d = this.store.document(this.u(o.document));
        const { position: _p, narrative: _n, superseded: _s, ...rest } = this.store.documentState(d);
        const cur = {
          ...rest,
          ...(_p !== undefined && o.position !== null ? { position: _p } : {}),
          ...(_n !== undefined && o.narrative !== null ? { narrative: _n } : {}),
          ...(_s !== undefined && o.superseded !== null ? { superseded: _s } : {}),
        };
        this.store.writeDocument(
          this.wiki,
          this.rev,
          d.id,
          {
            ...cur,
            ...(o.narrative ? { narrative: o.narrative } : {}),
            ...(o.superseded ? { superseded: o.superseded } : {}),
            ...(o.name !== undefined ? { name: o.name } : {}),
            ...(o.scope !== undefined ? { scope: o.scope } : {}),
            ...(o.folder !== undefined ? { folder: o.folder } : {}),
            ...(o.position !== undefined && o.position !== null ? { position: o.position } : {}),
            ...(o.deleted !== undefined ? { deleted: o.deleted } : {}),
          },
          undefined,
          this.dashes,
        );
        return;
      }
      case 'create_ruling': {
        if (o.uid !== undefined && this.db.prepare('SELECT 1 FROM rulings WHERE uid = ?').get(o.uid))
          throw new WikiError('INVALID', `${o.uid} already exists: a uid is never reused.`);
        const uid = o.uid ?? this.store.uid('ru');
        const sup = o.supersedes ? this.store.rulingId(this.u(o.supersedes)) : null;
        const id = Number(
          this.db
            .prepare(
              'INSERT INTO rulings (uid, wiki_id, decided_on, summary, words, supersedes, created_rev, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            )
            .run(uid, this.wiki, o.decidedOn, o.summary, o.words, sup, this.rev, this.store.now())
            .lastInsertRowid,
        );
        for (const s of o.scope ?? []) {
          const x = this.u(s);
          const kind = kindOfUid(x);
          if (kind !== 'entity' && kind !== 'fact')
            throw new WikiError('INVALID', `A ruling's scope is entities and facts, not ${x}.`);
          const itemId = kind === 'entity' ? this.store.entity(x).id : this.store.fact(x).id;
          this.db
            .prepare('INSERT OR IGNORE INTO ruling_scope (ruling_id, item_kind, item_id) VALUES (?, ?, ?)')
            .run(id, kind, itemId);
        }
        this.bind(o.ref, 'ruling', uid);
        return;
      }
      case 'open_contest': {
        const subject = this.store.entity(this.u(o.subject));
        const uid = this.store.uid('c');
        // WRITE-4 (ADR 0169): through the journal, so reverting this revision settles the contest it opened.
        this.openContestRow(uid, subject.id, o.property, o.description ?? '');
        for (const fr of o.facts) {
          const f = this.store.fact(this.u(fr));
          if (f.subject_id !== subject.id || f.property !== o.property)
            throw new WikiError(
              'INVALID',
              `Fact ${f.uid} is not a ${o.property} of ${subject.display_name}.`,
            );
          this.store.writeFact(
            this.wiki,
            this.rev,
            f.id,
            { ...this.store.factState(f), contest: uid },
            this.touched,
          );
        }
        this.bind(o.ref, 'contest', uid);
        return;
      }
      case 'settle_contest': {
        // WRITE-4 (ADR 0169): through the journal, so reverting this revision opens the contest again.
        const id = this.store.contestId(this.u(o.contest));
        this.side(
          { sql: "UPDATE contests SET state = 'settled' WHERE id = ?", params: [id] },
          { sql: "UPDATE contests SET state = 'open' WHERE id = ?", params: [id] },
        );
        return;
      }
      case 'rehome_document':
        return this.rehomeDocument(this.u(o.document), this.u(o.to), o.facts ?? 'move');
      case 'merge_entities':
        return this.mergeEntities(this.u(o.from), this.u(o.into), o.allowTypeChange === true);
      case 'fold_entity':
        return this.mergeEntities(this.u(o.from), this.u(o.into), true, 'fold');
      case 'retire_document':
        return this.retireDocument(o);
      case 'add_image_note':
      case 'edit_image_note':
      case 'delete_image_note':
        return this.imageNote(o);
      case 'link_images':
      case 'unlink_images':
        return this.imageLink(o);
      case 'add_type':
      case 'add_field':
      case 'change_field':
      case 'remove_field':
      case 'change_type':
        return applyTypeOp(this.store, this.wiki, this.rev, o);
      case 'convert_field':
        return this.convertField(o);
    }
  }

  // ------------------------------------------------------------------------------------- W5a: images in the model

  /** W5a (ADR 0133): an image entity of this wiki, live. */
  private liveImage(r: string): EntityRow {
    const e = this.store.follow(this.store.entity(this.u(r)));
    if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${r}.`);
    if (e.type_key !== 'image')
      throw new WikiError('INVALID', `${e.display_name} (${e.uid}) is a ${e.type_key}, not an image.`);
    return e;
  }

  /** W5a (ADR 0133): whether this revision is an agent's (not the owner's own, nor the import's or an upgrade's). */
  private get byAgent(): boolean {
    return this.row.author !== OWNER_AUTHOR && this.row.author !== UNCHECKED_AUTHOR;
  }

  /** W5a: the rulings cited, each one of this wiki's (a `$ref` resolved). */
  private citedRulings(list: readonly string[], had: readonly string[] = []): string[] {
    const out = list.map((r) => {
      const u = this.u(r);
      this.store.rulingId(u);
      return u;
    });
    this.refuseWithdrawnRulings(out, had);
    return out;
  }

  /** WRITE-4 (ADR 0169): one ruling cited (a point's settlement, a question's answer), by id; a withdrawn one refused. */
  private citedRuling(r: string): number {
    const u = this.u(r);
    const id = this.store.rulingId(u);
    this.refuseWithdrawnRulings([u], []);
    return id;
  }

  /**
   * WRITE-4 (ADR 0169): a withdrawn ruling can't be cited again. One a record already cited (`had`) stays: what rests on
   * a ruling when it is withdrawn is left for the owner to look at, never taken away.
   */
  private refuseWithdrawnRulings(cited: readonly string[], had: readonly string[]): void {
    for (const u of cited) {
      if (had.includes(u)) continue;
      const w = this.store.rulingWithdrawal(u);
      if (w)
        throw new WikiError(
          'INVALID',
          `Ruling ${u} was withdrawn by ${w.revision} on ${dayWords(w.at)}, when the revision that made it was reverted: it can't be cited. Ask the owner (wiki_ask) if a ruling is needed.`,
          { ruling: u, withdrawnBy: w.revision },
        );
    }
  }

  /**
   * W5a.2 (ADR 0134; the owner's addition of 15 December 2026): a ruling an agent cites for an image's authority, or to
   * mark a note canon or not canon, is about that image: its scope names the image (or one of its facts), or an entity
   * it depicts (or that entity's person or lives, the same family the gallery reads). Any other ruling is refused,
   * named, with what it is about instead. The owner's own edits and the import cite none, and are not checked.
   */
  private rulingsAboutImage(imageId: number, rulings: readonly string[], what: string): void {
    if (!this.byAgent || !rulings.length) return;
    const depicted = this.db
      .prepare<[number], { id: number }>(
        "SELECT value_entity AS id FROM facts WHERE subject_id = ? AND property = 'depicts' AND deleted = 0 AND value_entity IS NOT NULL",
      )
      .all(imageId)
      .map((r) => this.store.follow(this.store.entity(r.id)));
    const family = new Set<number>([imageId]);
    for (const d of depicted) {
      family.add(d.id);
      if (d.person_id !== null) family.add(d.person_id);
      for (const l of this.db
        .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
        .all(d.person_id ?? d.id))
        family.add(l.id);
    }
    const image = this.store.entity(imageId);
    for (const uid of rulings) {
      const id = this.store.rulingId(uid);
      const scope = this.db
        .prepare<[number], { item_kind: string; item_id: number }>(
          'SELECT item_kind, item_id FROM ruling_scope WHERE ruling_id = ?',
        )
        .all(id);
      const about = scope.some((x) =>
        x.item_kind === 'entity'
          ? family.has(x.item_id)
          : this.db
              .prepare<[number, number], { x: number }>(
                'SELECT 1 AS x FROM facts WHERE id = ? AND subject_id = ?',
              )
              .get(x.item_id, imageId) !== undefined,
      );
      if (about) continue;
      const summary =
        this.db.prepare<[number], { summary: string }>('SELECT summary FROM rulings WHERE id = ?').get(id)
          ?.summary ?? '';
      const names = scope
        .filter((x) => x.item_kind === 'entity')
        .slice(0, 5)
        .map((x) => this.store.entity(x.item_id).display_name);
      throw new WikiError(
        'RULING_REQUIRED',
        `Not changed: the ruling ${uid} (“${summary}”) is not about ${image.display_name} (${image.uid}): its scope ${
          scope.length
            ? `names ${names.length ? names.join(', ') : 'only facts of other entities'}`
            : 'names nothing'
        }, not this image nor anything it depicts${depicted.length ? ` (${depicted.map((d) => d.display_name).join(', ')})` : ''}. ${what} only citing a ruling of the owner’s about this image or what it shows (wiki_ruling with scope naming it); otherwise leave it and point the owner to the gallery’s Unreviewed queue.`,
      );
    }
  }

  /** W5a (ADR 0133): records what a revision did to a note or a link (its whole state before and after). */
  private imageRecord(
    kind: 'note' | 'link',
    item: string,
    imageId: number,
    before: object | null,
    after: object | null,
  ): void {
    this.store.scope?.tryRead(() => this.store.scope?.image(this.store.uidOf('entity', imageId)));
    if (this.imageSeq === 0)
      this.imageSeq =
        this.db
          .prepare<[number], { n: number | null }>(
            'SELECT MAX(seq) AS n FROM image_changes WHERE revision_id = ?',
          )
          .get(this.rev)?.n ?? 0;
    this.db
      .prepare(
        'INSERT INTO image_changes (revision_id, seq, kind, item, image_id, before, after) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        this.rev,
        ++this.imageSeq,
        kind,
        item,
        imageId,
        before ? JSON.stringify(before) : null,
        after ? JSON.stringify(after) : null,
      );
  }
  private imageSeq = 0;

  private imageNote(
    o: Extract<Op, { op: 'add_image_note' | 'edit_image_note' | 'delete_image_note' }>,
  ): void {
    const rulingWords =
      'An agent marks a note canon or not canon only citing the owner’s ruling (wiki_ruling, the owner’s own words in this conversation): rulings: [the ruling’s uid]. A plain note (canon null) needs none.';
    if (o.op === 'add_image_note') {
      const img = this.liveImage(o.image);
      const rulings = this.citedRulings(o.rulings ?? []);
      const canon = o.canon ?? null;
      if (canon !== null && this.byAgent && rulings.length === 0)
        throw new WikiError('RULING_REQUIRED', `Not added: ${rulingWords}`);
      if (canon !== null) this.rulingsAboutImage(img.id, rulings, 'Mark a note canon or not canon');
      const uid = o.uid ?? this.store.uid('in');
      if (this.db.prepare('SELECT 1 FROM image_notes WHERE uid = ?').get(uid))
        throw new WikiError('INVALID', `The note ${uid} already exists.`);
      const state: ImageNoteState = {
        image: img.uid,
        region: o.region,
        text: this.dashes.text(o.text.trim(), 'images', uid),
        canon,
        rulings,
        deleted: false,
      };
      writeImageNote(this.store, this.wiki, uid, state, this.row.author);
      this.imageRecord('note', uid, img.id, null, state);
      this.bind(o.ref, 'note', uid);
      return;
    }
    const uid = this.u(o.note);
    const cur = imageNoteState(this.store, uid);
    if (!cur || cur.state.deleted || cur.wikiId !== this.wiki)
      throw new WikiError('NOT_FOUND', `No note ${uid} on an image.`);
    const next: ImageNoteState =
      o.op === 'delete_image_note'
        ? { ...cur.state, deleted: true }
        : {
            ...cur.state,
            ...(o.region !== undefined ? { region: o.region } : {}),
            ...(o.text !== undefined ? { text: this.dashes.text(o.text.trim(), 'images', uid) } : {}),
            ...(o.canon !== undefined ? { canon: o.canon } : {}),
            ...(o.rulings !== undefined ? { rulings: this.citedRulings(o.rulings, cur.state.rulings) } : {}),
          };
    if (
      o.op === 'edit_image_note' &&
      this.byAgent &&
      next.canon !== cur.state.canon &&
      next.canon !== null &&
      next.rulings.length === 0
    )
      throw new WikiError('RULING_REQUIRED', `Not changed: ${rulingWords}`);
    if (
      o.op === 'edit_image_note' &&
      next.canon !== null &&
      (next.canon !== cur.state.canon || o.rulings !== undefined)
    )
      this.rulingsAboutImage(cur.imageId, next.rulings, 'Mark a note canon or not canon');
    if (canonical(next) === canonical(cur.state)) return;
    writeImageNote(this.store, this.wiki, uid, next, this.row.author);
    this.imageRecord('note', uid, cur.imageId, cur.state, next);
  }

  private imageLink(o: Extract<Op, { op: 'link_images' | 'unlink_images' }>): void {
    const from = this.liveImage(o.from);
    const to = this.liveImage(o.to);
    if (from.id === to.id) throw new WikiError('INVALID', 'An image is not linked to itself.');
    // Variants and the same outfit go both ways: an existing link the other way round is the same link.
    const symmetric = o.rel !== 'sequence';
    const existing = (a: number, b: number) => imageLinkState(this.store, this.wiki, a, o.rel, b);
    let [a, b] = [from, to];
    if (symmetric && !existing(a.id, b.id) && existing(b.id, a.id)) [a, b] = [to, from];
    const cur = existing(a.id, b.id);
    const item = `${a.id}:${o.rel}:${b.id}`;
    if (o.op === 'unlink_images') {
      if (!cur)
        throw new WikiError(
          'NOT_FOUND',
          `${from.display_name} and ${to.display_name} are not linked as ${o.rel.replace('_', ' ')}.`,
        );
      writeImageLink(this.store, this.wiki, a.id, o.rel, b.id, null);
      this.imageRecord('link', item, a.id, cur, null);
      return;
    }
    const position =
      o.rel !== 'sequence'
        ? null
        : (o.position ??
          cur?.position ??
          (this.db
            .prepare<[number, number], { n: number | null }>(
              "SELECT MAX(position) AS n FROM image_links WHERE wiki_id = ? AND from_image = ? AND rel = 'sequence'",
            )
            .get(this.wiki, a.id)?.n ?? -1) + 1);
    const next: ImageLinkState = { from: a.uid, rel: o.rel, to: b.uid, position };
    if (cur && canonical(cur) === canonical(next)) return;
    writeImageLink(this.store, this.wiki, a.id, o.rel, b.id, next);
    this.imageRecord('link', item, a.id, cur, next);
  }

  /**
   * W5a (ADR 0133): the notes and links a reverted revision changed, three ways like a fact: one nothing has changed
   * since goes back; one a later edit changed becomes a question, never overwritten.
   */
  private revertImageRecords(
    targetId: number,
    ask: (imageId: number, why: string, extra: object, later: string[]) => void,
  ): { kind: 'note' | 'link'; item: string }[] {
    const rows = this.db
      .prepare<
        [number],
        { kind: 'note' | 'link'; item: string; image_id: number; before: string | null; after: string | null }
      >('SELECT kind, item, image_id, before, after FROM image_changes WHERE revision_id = ? ORDER BY seq')
      .all(targetId);
    const per = new Map<
      string,
      { kind: 'note' | 'link'; item: string; image: number; before: string | null; after: string | null }
    >();
    for (const r of rows) {
      const k = `${r.kind}|${r.item}`;
      const cur = per.get(k);
      if (cur) cur.after = r.after;
      else per.set(k, { kind: r.kind, item: r.item, image: r.image_id, before: r.before, after: r.after });
    }
    const restored: { kind: 'note' | 'link'; item: string }[] = [];
    for (const it of per.values()) {
      const nowState =
        it.kind === 'note'
          ? (imageNoteState(this.store, it.item)?.state ?? null)
          : (() => {
              const [f, rel, t] = it.item.split(':') as [string, (typeof IMAGE_LINK_RELS)[number], string];
              return imageLinkState(this.store, this.wiki, Number(f), rel, Number(t));
            })();
      const now = nowState === null ? null : canonical(nowState);
      const after = it.after === null ? null : canonical(JSON.parse(it.after));
      const before = it.before === null ? null : canonical(JSON.parse(it.before));
      if (now === before) continue;
      if (now !== after) {
        const later = this.db
          .prepare<[string, string, number, number, number], { uid: string }>(
            `SELECT r.uid FROM image_changes c JOIN revisions r ON r.id = c.revision_id
              WHERE c.kind = ? AND c.item = ? AND r.state IN ('applied', 'verified') AND r.id NOT IN (?, ?)
                AND r.application_seq > (SELECT application_seq FROM revisions WHERE id = ?)
              GROUP BY r.uid ORDER BY MAX(r.application_seq) DESC LIMIT 5`,
          )
          .all(it.kind, it.item, targetId, this.rev, targetId)
          .map((r) => r.uid);
        ask(
          it.image,
          it.kind === 'note' ? 'a later edit changed the same note' : 'a later edit changed the same link',
          {
            [it.kind]: it.item,
            before: it.before ? (JSON.parse(it.before) as unknown) : null,
            after: it.after ? (JSON.parse(it.after) as unknown) : null,
            current: nowState,
          },
          later,
        );
        continue;
      }
      if (it.kind === 'note') {
        const goal = it.before
          ? (JSON.parse(it.before) as ImageNoteState)
          : { ...(JSON.parse(it.after!) as ImageNoteState), deleted: true };
        writeImageNote(this.store, this.wiki, it.item, goal, this.row.author);
        this.imageRecord('note', it.item, it.image, nowState, goal);
      } else {
        const [f, rel, t] = it.item.split(':') as [string, (typeof IMAGE_LINK_RELS)[number], string];
        const goal = it.before ? (JSON.parse(it.before) as ImageLinkState) : null;
        writeImageLink(this.store, this.wiki, Number(f), rel, Number(t), goal);
        this.imageRecord('link', it.item, it.image, nowState, goal);
      }
      restored.push({ kind: it.kind, item: it.item });
    }
    return restored;
  }

  /**
   * W4e (ADR 0132): a document retired (see the operation). Links are re-pointed by their natural key, as merges and
   * `set_link` record them; the facts it owns move by recorded fact changes; its open findings are resolved with the
   * reason. Its blocks are left exactly as they are (not deleted, their history untouched): only the references they
   * hold are lifted, by one side effect whose undo puts the same rows back. The document is marked deleted last, the
   * one recorded change that retires it; every reader of blocks skips a deleted document's.
   */
  private retireDocument(o: Extract<Op, { op: 'retire_document' }>): void {
    const plan = planRetire(this.store, this.wiki, {
      document: this.u(o.document),
      ...(o.redirect !== undefined ? { redirect: this.u(o.redirect) } : {}),
      ...(o.facts ? { factsTo: this.u(o.facts.to) } : {}),
    });
    const { doc, owner } = plan;
    const links = linksTo(this.store, doc.id);
    if (links.length && !plan.redirect)
      throw new WikiError(
        'IN_USE',
        `${links.length} typed link${links.length === 1 ? '' : 's'} point${links.length === 1 ? 's' : ''} at “${doc.name}” (from ${[
          ...new Set(links.map((l) => this.store.entity(l.from_entity).display_name)),
        ]
          .slice(0, 8)
          .join(
            ', ',
          )}): give a redirect (another document, or ${owner.display_name} itself, ${owner.uid}) and they are re-pointed there.`,
        { links: links.length },
      );
    const where =
      'wiki_id = ? AND from_entity = ? AND rel = ? AND to_entity IS ? AND to_document IS ? AND to_view IS ?';
    const key = (l: LinkRow) => [l.wiki_id, l.from_entity, l.rel, l.to_entity, l.to_document, l.to_view];
    const remove = (k: Stmt['params']): Stmt => ({ sql: `DELETE FROM links WHERE ${where}`, params: k });
    const add = (k: Stmt['params']): Stmt => ({
      sql: `INSERT INTO links (wiki_id, from_entity, rel, to_entity, to_document, to_view)
              SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM links WHERE ${where})`,
      params: [...k, ...k],
    });
    const exists = this.db.prepare(`SELECT 1 FROM links WHERE ${where}`);
    for (const l of links) {
      const next = repointedKey(plan, l)!;
      const self = next.to_document === null && next.from_entity === next.to_entity;
      if (!self && exists.get(...key(next)) === undefined) this.side(add(key(next)), remove(key(next)));
      this.side(remove(key(l)), add(key(l)));
    }
    for (const f of ownedFacts(this.store, doc.id))
      this.store.writeFact(
        this.wiki,
        this.rev,
        f.id,
        { ...this.store.factState(f), document: plan.factsTo?.uid ?? null },
        this.touched,
      );
    const open = findingsOn(this.store, doc.id).map((f) => f.id);
    if (open.length) new Findings(this.store).resolveFor(open, this.rev, RETIRED_REASON);
    // Its blocks stay as they are (their history untouched; every reader of blocks skips a deleted document's), but what
    // they mention no longer counts as referred to: their references are lifted, and put back exactly by a revert.
    const ids = this.db
      .prepare<[number], { id: number }>(
        'SELECT id FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY id',
      )
      .all(doc.id)
      .map((b) => b.id);
    const refs = this.db
      .prepare<[number], { from_id: number; to_kind: string; to_id: number; rel: string }>(
        `SELECT from_id, to_kind, to_id, rel FROM refs WHERE from_kind = 'block'
           AND from_id IN (SELECT id FROM blocks WHERE document_id = ? AND deleted = 0) ORDER BY from_id, to_kind, to_id, rel`,
      )
      .all(doc.id);
    if (refs.length)
      this.side(
        {
          sql: "DELETE FROM refs WHERE from_kind = 'block' AND from_id IN (SELECT value FROM json_each(?))",
          params: [JSON.stringify(ids)],
        },
        {
          sql: `INSERT OR IGNORE INTO refs (from_kind, from_id, to_kind, to_id, rel)
                  SELECT 'block', json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
                         json_extract(value, '$[3]') FROM json_each(?)`,
          params: [JSON.stringify(refs.map((r) => [r.from_id, r.to_kind, r.to_id, r.rel]))],
        },
      );
    this.store.writeDocument(this.wiki, this.rev, doc.id, {
      ...this.store.documentState(doc),
      deleted: true,
    });
  }

  /**
   * WRITE-6 (issue #304): an edit that turns a heading into something else, or something else into a heading, with
   * other words, noted with its likely intended neighbour (the passage as the draft has it so far).
   */
  private noteTypeChange(b: BlockRow, now: BlockContent): void {
    const was = JSON.parse(b.content) as BlockContent;
    if (!crossesHeading(was, now)) return;
    const near = (dir: 'before' | 'after'): Passage | null => {
      const row = this.db
        .prepare<[number, string, string, number], { uid: string; content: string }>(
          dir === 'after'
            ? `SELECT uid, content FROM blocks WHERE document_id = ? AND deleted = 0
                AND (position > ? OR (position = ? AND id > ?)) ORDER BY position, id LIMIT 1`
            : `SELECT uid, content FROM blocks WHERE document_id = ? AND deleted = 0
                AND (position < ? OR (position = ? AND id < ?)) ORDER BY position DESC, id DESC LIMIT 1`,
        )
        .get(b.document_id, b.position, b.position, b.id);
      return row ? { uid: row.uid, content: JSON.parse(row.content) as BlockContent } : null;
    };
    this.typeChanges.push(
      typeChangeWords(
        { uid: b.uid, content: was },
        now,
        was.type === 'heading' ? null : near('before'),
        was.type === 'heading' ? near('after') : null,
      ),
    );
  }

  /** WRITE-6: refuses the call, naming every passage it would have swapped. */
  checkTypeChanges(ending: string): void {
    if (!this.typeChanges.length) return;
    throw new WikiError('TYPE_CHANGE', typeChangeRefusal(this.typeChanges, ending), {
      passages: this.typeChanges.length,
    });
  }

  /** W4e (ADR 0132): a block to change, refused in words when its document is retired (or deleted). */
  private liveBlock(uid: string) {
    const b = this.store.block(uid);
    const d = this.store.document(b.document_id);
    if (d.deleted) throw new WikiError('NOT_FOUND', `Block ${b.uid} is in ${goneWords(this.store, d)}`);
    return b;
  }

  /** W4c.3 (ADR 0124): a collection made, changed or deleted, its whole state kept before and after. */
  private collection(
    o: Extract<Op, { op: 'create_collection' | 'change_collection' | 'delete_collection' }>,
  ): void {
    // A list's entities: each one's uid (a `$ref` resolved), followed through merges, and in this wiki.
    const entries = (list: readonly { entity: string; note?: string | undefined }[]) =>
      list.map((i) => {
        const e = this.store.follow(this.store.entity(this.u(i.entity)));
        if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${i.entity}.`);
        const note = i.note?.trim();
        return { entity: e.uid, ...(note ? { note } : {}) };
      });
    const query = (q: CollectionQuery) => {
      const c = cleanQuery(q);
      if (c.memberOf) {
        const m = this.store.follow(this.store.entity(this.u(c.memberOf)));
        if (m.wiki_id !== this.wiki || m.deleted)
          throw new WikiError('NOT_FOUND', `No entity ${c.memberOf}.`);
        return { ...c, memberOf: m.uid };
      }
      return c;
    };
    if (o.op === 'create_collection') {
      if (o.uid !== undefined && this.db.prepare('SELECT 1 FROM collections WHERE uid = ?').get(o.uid))
        throw new WikiError('INVALID', `${o.uid} already exists: a uid is never reused.`);
      const uid = o.uid ?? this.store.uid('co');
      writeCollection(
        this.store,
        this.wiki,
        this.rev,
        null,
        {
          title: o.title,
          description: o.description?.trim() ?? '',
          kind: o.list ? 'list' : 'query',
          items: o.list ? entries(o.list) : [],
          query: o.query ? query(o.query) : null,
          deleted: false,
        },
        uid,
      );
      this.bind(o.ref, 'collection', uid);
      return;
    }
    const row = collectionRow(this.store, this.u(o.collection));
    if (row.wiki_id !== this.wiki || row.deleted)
      throw new WikiError('NOT_FOUND', `No collection ${o.collection}.`);
    if (o.version !== undefined && o.version !== row.version)
      throw new WikiError(
        'CONFLICT',
        `The collection “${row.title}” was changed while you had it open: look at it as it is now, then make your change again.`,
        { collection: row.uid, version: row.version },
      );
    const was = stateOf(row);
    if (o.op === 'delete_collection') {
      writeCollection(this.store, this.wiki, this.rev, row.id, { ...was, deleted: true });
      return;
    }
    writeCollection(this.store, this.wiki, this.rev, row.id, {
      ...was,
      ...(o.title !== undefined ? { title: o.title } : {}),
      ...(o.description !== undefined ? { description: o.description.trim() } : {}),
      ...(o.list !== undefined ? { kind: 'list' as const, items: entries(o.list), query: null } : {}),
      ...(o.query !== undefined ? { kind: 'query' as const, query: query(o.query), items: [] } : {}),
    });
  }

  /**
   * W5b.1 (ADR 0140): a saved timeline made, changed or deleted, its whole state kept before and after. Its lanes'
   * entities and collections are kept by uid (a name or `$ref` resolved, followed through merges); a lane's other
   * filters as given.
   */
  private timeline(o: Extract<Op, { op: 'create_timeline' | 'change_timeline' | 'delete_timeline' }>): void {
    const lanes = (ls: readonly LaneSpec[]) => this.boundLanes(ls);
    if (o.op === 'create_timeline') {
      if (o.uid !== undefined && this.db.prepare('SELECT 1 FROM timelines WHERE uid = ?').get(o.uid))
        throw new WikiError('INVALID', `${o.uid} already exists: a uid is never reused.`);
      const uid = o.uid ?? this.store.uid('tl');
      writeTimeline(
        this.store,
        this.wiki,
        this.rev,
        null,
        {
          title: o.title,
          description: o.description?.trim() ?? '',
          slug: freeTimelineSlug(this.store, this.wiki, o.title, null),
          lanes: lanes(o.lanes),
          from: o.from ?? null,
          to: o.to ?? null,
          deleted: false,
        },
        uid,
      );
      this.bind(o.ref, 'timeline', uid);
      return;
    }
    const row = timelineRow(this.store, this.u(o.timeline), this.wiki);
    if (row.wiki_id !== this.wiki || row.deleted)
      throw new WikiError('NOT_FOUND', `No saved timeline ${o.timeline}.`);
    if (o.version !== row.version)
      throw new WikiError(
        'CONFLICT',
        `The saved timeline “${row.title}” was changed while you had it open (version ${row.version}, not ${o.version}): look at it as it is now, then make your change again.`,
        { timeline: row.uid, version: row.version },
      );
    const was = timelineStateOf(row);
    if (o.op === 'delete_timeline') {
      writeTimeline(this.store, this.wiki, this.rev, row.id, { ...was, deleted: true });
      return;
    }
    const title = o.title ?? was.title;
    writeTimeline(this.store, this.wiki, this.rev, row.id, {
      ...was,
      title,
      slug: title.trim() !== was.title ? freeTimelineSlug(this.store, this.wiki, title, row.id) : was.slug,
      ...(o.description !== undefined ? { description: o.description.trim() } : {}),
      ...(o.lanes !== undefined ? { lanes: lanes(o.lanes) } : {}),
      ...(o.from !== undefined ? { from: o.from } : {}),
      ...(o.to !== undefined ? { to: o.to } : {}),
    });
  }

  // ------------------------------------------------------------------------------------------- W5c.1: maps

  /** W5c.1 (ADR 0142): a live entity of this wiki (a `$ref` resolved, followed through merges), by uid. */
  private liveUid(r: string, what: string): string {
    const e = this.store.follow(this.store.entity(this.u(r)));
    if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No ${what} ${r}.`);
    return e.uid;
  }

  /** W5c.1: a period's dates checked against the calendar (a date it does not have is refused, never moved). */
  private periodOf(
    start: DateSpec | null,
    end: DateSpec | null,
    certainty: 'throughout' | 'at_start',
  ): { start: DateSpec | null; end: DateSpec | null } {
    const cal = this.store.calendar(this.wiki);
    const events = (uid: string) => {
      try {
        return this.store.eventRange(this.store.entity(uid).id);
      } catch {
        return null;
      }
    };
    const range = (d: DateSpec | null) => {
      if (!d) return null;
      try {
        return rangeOf(cal, d, events);
      } catch (e) {
        if (e instanceof DateProblem) throw new WikiError('INVALID', e.message);
        throw e;
      }
    };
    const a = range(start);
    const b = range(end);
    if (a && b && b.hi <= a.lo)
      throw new WikiError(
        'INVALID',
        certainty === 'at_start'
          ? 'A period’s end (the next moment) is before its start.'
          : 'A period’s end is before its start.',
      );
    return { start, end };
  }

  /** W5c.1 (ADR 0142): a map's record made, changed or deleted, its whole state kept before and after. */
  private map(o: Extract<Op, { op: 'create_map' | 'change_map' | 'delete_map' }>): void {
    if (
      this.byAgent &&
      (o.op === 'delete_map' ||
        (o.op === 'change_map' && o.image !== undefined) ||
        o.scale !== undefined ||
        o.speeds !== undefined ||
        o.painted !== undefined)
    )
      throw new WikiError(
        'OWNER_ONLY',
        'Changing a map’s image, scale, speeds or painted images and deleting a map are the owner’s. An agent may set and reorder the places a map depicts, and link, date and rename its features.',
      );
    const e = this.store.entity(this.u(o.map));
    if (e.wiki_id !== this.wiki || (e.deleted && o.op !== 'delete_map'))
      throw new WikiError('NOT_FOUND', `No map ${o.map}.`);
    if (e.type_key !== MAP_TYPE)
      throw new WikiError(
        'INVALID',
        `${e.display_name} is a ${e.type_key}, not a map: make the map's entity with create_entity, type map.`,
      );
    const image = (r: string) => {
      const i = this.store.follow(this.store.entity(this.u(r)));
      if (i.wiki_id !== this.wiki || i.deleted) throw new WikiError('NOT_FOUND', `No image ${r}.`);
      if (i.type_key !== 'image' || !this.db.prepare('SELECT 1 FROM images WHERE entity_id = ?').get(i.id))
        throw new WikiError(
          'INVALID',
          `${i.display_name} is not an image the wiki holds: a map's image is one.`,
        );
      return i.uid;
    };
    const painted = (list: readonly z.infer<typeof paintedSchema>[]) =>
      list.map((p) => {
        const period = this.periodOf(this.date(p.start), this.date(p.end), p.certainty);
        return { image: image(p.image), name: p.name.trim(), ...period, certainty: p.certainty };
      });
    const placesOf = (input: { place?: string | null | undefined; places?: string[] | undefined }) => {
      if (input.place !== undefined && input.places !== undefined)
        throw new WikiError('INVALID', 'Give either place or places.');
      const places = (input.places ?? (input.place ? [input.place] : [])).map((p) =>
        this.liveUid(p, 'place'),
      );
      if (new Set(places).size !== places.length)
        throw new WikiError('INVALID', 'List each place only once.');
      return places;
    };
    if (o.op === 'create_map') {
      const had = mapRow(this.store, e.id);
      if (had && !had.deleted) throw new WikiError('INVALID', `${e.display_name} is already a map.`);
      const base = image(o.image);
      if (this.byAgent) {
        const img = this.store.entity(base);
        if (
          !this.db
            .prepare(
              "SELECT 1 FROM facts WHERE subject_id = ? AND property = 'authority' AND deleted = 0 AND value_text = 'approved_reference'",
            )
            .get(img.id)
        )
          throw new WikiError(
            'INVALID',
            `${img.display_name} is not an approved reference (approved_reference). Ask the owner to review it in the Gallery.`,
          );
        const links = this.db.prepare(
          'SELECT 1 FROM facts WHERE subject_id = ? AND property = ? AND value_entity = ? AND deleted = 0',
        );
        if (!links.get(img.id, 'depicts', e.id) && !links.get(e.id, 'main_portrait', img.id))
          throw new WikiError(
            'INVALID',
            `${img.display_name} must depict ${e.display_name} or be its main portrait.`,
          );
      }
      const state: MapState = {
        image: base,
        places: placesOf(o),
        scale: o.scale ?? null,
        speeds: o.speeds ?? [],
        painted: painted(o.painted ?? []),
        deleted: false,
      };
      writeMap(this.store, this.wiki, this.rev, e.id, state);
      return;
    }
    const row = mapRow(this.store, e.id);
    if (!row || row.wiki_id !== this.wiki || row.deleted)
      throw new WikiError('NOT_FOUND', `${e.display_name} has no map.`);
    if (o.version !== undefined && o.version !== row.version)
      throw new WikiError(
        'CONFLICT',
        `The map “${e.display_name}” was changed while you had it open: look at it as it is now, then make your change again.`,
        { map: e.uid, version: row.version },
      );
    const was = mapStateOf(row);
    if (o.op === 'delete_map') {
      writeMap(this.store, this.wiki, this.rev, e.id, { ...was, deleted: true });
      return;
    }
    const next: MapState = {
      ...was,
      ...(o.image !== undefined ? { image: image(o.image) } : {}),
      places: o.place !== undefined || o.places !== undefined ? placesOf(o) : was.places,
      ...(o.scale !== undefined ? { scale: o.scale } : {}),
      ...(o.speeds !== undefined ? { speeds: o.speeds } : {}),
      ...(o.painted !== undefined ? { painted: painted(o.painted) } : {}),
    };
    if (canonical(next) === canonical(was)) return;
    writeMap(this.store, this.wiki, this.rev, e.id, next);
  }

  /** W5c.1 (ADR 0142): a feature added, changed or deleted, its whole state kept before and after. */
  private feature(o: Extract<Op, { op: 'add_feature' | 'change_feature' | 'delete_feature' }>): void {
    if (
      this.byAgent &&
      (o.op !== 'change_feature' ||
        o.geometry !== undefined ||
        o.style !== undefined ||
        o.hidden !== undefined ||
        o.group !== undefined)
    )
      throw new WikiError(
        'OWNER_ONLY',
        'Drawing is the owner’s: adding, moving, reshaping, restyling, grouping, hiding or deleting a map feature is done in the map’s editor. An agent links a feature to an entity, dates it, sets what a region means and fixes its name.',
      );
    const meaningFits = (type: string, meaning: string | null) => {
      if (meaning !== null && type !== 'region')
        throw new WikiError(
          'INVALID',
          `A ${type} has no meaning: only a region means geography, control, sovereignty or a claim.`,
        );
    };
    if (o.op === 'add_feature') {
      const m = this.store.entity(this.u(o.map));
      const row = mapRow(this.store, m.id);
      if (m.wiki_id !== this.wiki || m.deleted || !row || row.deleted)
        throw new WikiError('NOT_FOUND', `No map ${o.map}.`);
      if (!shapeFits(o.type, o.geometry))
        throw new WikiError(
          'INVALID',
          `A ${o.type}'s geometry is ${o.type === 'region' ? '{polygons: [[[x, y], …]]}' : o.type === 'path' ? '{line: [[x, y], …]}' : '{point: [x, y]}'}, in the base image's pixels.`,
        );
      const meaning = o.meaning ?? null;
      meaningFits(o.type, meaning);
      const certainty = o.certainty ?? 'throughout';
      const uid = o.uid ?? this.store.uid('mf');
      if (this.db.prepare('SELECT 1 FROM map_features WHERE uid = ?').get(uid))
        throw new WikiError('INVALID', `${uid} already exists: a uid is never reused.`);
      const state: FeatureState = {
        map: m.uid,
        type: o.type,
        name: this.dashes.text((o.name ?? '').trim(), 'features', uid),
        geometry: roundGeometry(o.geometry),
        style: o.style ?? {},
        group: (o.group ?? '').trim(),
        entity: o.entity ? this.liveUid(o.entity, 'entity') : null,
        meaning,
        ...this.periodOf(this.date(o.start), this.date(o.end), certainty),
        certainty,
        hidden: o.hidden === true,
        deleted: false,
      };
      writeFeature(this.store, this.wiki, this.rev, null, state, uid);
      this.bind(o.ref, 'feature', uid);
      return;
    }
    const row = featureRow(this.store, this.u(o.feature));
    if (row.wiki_id !== this.wiki || row.deleted)
      throw new WikiError('NOT_FOUND', `No map feature ${o.feature}.`);
    if (o.version !== undefined && o.version !== row.version)
      throw new WikiError(
        'CONFLICT',
        `The map feature “${row.name || row.uid}” was changed while you had it open: look at it as it is now, then make your change again.`,
        { feature: row.uid, version: row.version },
      );
    const was = featureStateOf(row);
    if (o.op === 'delete_feature') {
      writeFeature(this.store, this.wiki, this.rev, row.id, { ...was, deleted: true });
      return;
    }
    if (o.geometry !== undefined && !shapeFits(was.type, o.geometry))
      throw new WikiError('INVALID', `That geometry does not fit a ${was.type}.`);
    const meaning = o.meaning !== undefined ? o.meaning : was.meaning;
    meaningFits(was.type, meaning);
    const certainty = o.certainty ?? was.certainty;
    const period = this.periodOf(
      o.start !== undefined ? this.date(o.start) : was.start,
      o.end !== undefined ? this.date(o.end) : was.end,
      certainty,
    );
    const next: FeatureState = {
      ...was,
      ...(o.name !== undefined ? { name: this.dashes.text(o.name.trim(), 'features', row.uid) } : {}),
      ...(o.geometry !== undefined ? { geometry: roundGeometry(o.geometry) } : {}),
      ...(o.style !== undefined ? { style: o.style } : {}),
      ...(o.group !== undefined ? { group: o.group.trim() } : {}),
      ...(o.entity !== undefined
        ? { entity: o.entity === null ? null : this.liveUid(o.entity, 'entity') }
        : {}),
      ...(o.hidden !== undefined ? { hidden: o.hidden } : {}),
      meaning,
      ...period,
      certainty,
    };
    if (canonical(next) === canonical(was)) return;
    writeFeature(this.store, this.wiki, this.rev, row.id, next);
  }

  /** W4c.2 (ADR 0123): a sidebar link added or removed, recorded as a side effect (a revert undoes it). */
  private setLink(o: Extract<Op, { op: 'set_link' }>): void {
    const from = this.store.entity(this.u(o.from));
    if (from.wiki_id !== this.wiki || from.deleted) throw new WikiError('NOT_FOUND', `No entity ${o.from}.`);
    const to = o.to !== undefined ? this.store.follow(this.store.entity(this.u(o.to))) : null;
    if (to && (to.wiki_id !== this.wiki || to.deleted))
      throw new WikiError('NOT_FOUND', `No entity ${o.to}.`);
    const doc = o.document !== undefined ? this.store.document(this.u(o.document)) : null;
    if (doc && (doc.wiki_id !== this.wiki || doc.deleted))
      throw new WikiError('NOT_FOUND', `No document ${o.document}.`);
    if (to && doc && doc.entity_id !== to.id)
      throw new WikiError('INVALID', `${doc.name} is not a document of ${to.display_name}.`);
    if (to && to.id === from.id)
      throw new WikiError('INVALID', `${from.display_name} cannot link to itself.`);
    // The link's natural key (the table's unique index) is what the change and its undo are recorded by. An id is never
    // recorded: SQLite chooses it, and an id freed by a removal can be taken by a later link, so a revert replaying
    // statements by id could delete the wrong link or collide with it.
    const key = [this.wiki, from.id, o.rel, to?.id ?? null, doc?.id ?? null];
    const where =
      'wiki_id = ? AND from_entity = ? AND rel = ? AND to_entity IS ? AND to_document IS ? AND to_view IS NULL';
    const remove = { sql: `DELETE FROM links WHERE ${where}`, params: key };
    const add = {
      sql: `INSERT INTO links (wiki_id, from_entity, rel, to_entity, to_document, to_view)
              SELECT ?, ?, ?, ?, ?, NULL WHERE NOT EXISTS (SELECT 1 FROM links WHERE ${where})`,
      params: [...key, ...key],
    };
    const there = this.db.prepare(`SELECT 1 FROM links WHERE ${where}`).get(...key) !== undefined;
    if (o.remove) {
      if (!there) throw new WikiError('NOT_FOUND', `${from.display_name} has no such link to remove.`);
      this.side(remove, add);
      return;
    }
    if (there) return; // already there
    this.side(add, remove);
  }

  // ------------------------------------------------------------------------------------------ side effects (W3a)

  private readonly journal: SideEffects;

  /**
   * W4d.1 (ADR 0128, item 2; BR-019): every open contest a fact of this revision belongs to is recalculated: settled when
   * its standing facts no longer compete (src/wiki/contests.ts), as a side effect, so a revert opens it again.
   */
  recalculateContests(): void {
    const ids = new Set<number>();
    const of = this.db.prepare<[number], { contest_id: number | null }>(
      'SELECT contest_id FROM facts WHERE id = ?',
    );
    for (const id of this.touched.facts) {
      const c = of.get(id)?.contest_id;
      if (c !== null && c !== undefined) ids.add(c);
    }
    const state = this.db.prepare<[number], { state: string }>('SELECT state FROM contests WHERE id = ?');
    for (const c of ids)
      if (state.get(c)?.state === 'open' && !stillCompeting(this.db, c))
        this.side(
          { sql: "UPDATE contests SET state = 'settled' WHERE id = ?", params: [c] },
          { sql: "UPDATE contests SET state = 'open' WHERE id = ?", params: [c] },
        );
  }

  /**
   * Runs a statement on a record that has no history of its own (a link, a tag, a question's or ruling's scope, a
   * contest's subject, a knowledge holder, an image record) and records the statement that undoes it, for a revert.
   */
  side(doStmt: Stmt, undoStmt: Stmt): void {
    this.journal.apply(doStmt, undoStmt);
  }

  /** Re-points a keyed row (`table` where `col` = from, matching `where`) at `to`; a row already there absorbs it. */
  private repoint(
    table: string,
    keyCols: readonly string[],
    col: string,
    from: number,
    to: number,
    itemKind?: 'entity' | 'fact',
  ): void {
    // An item table's ids are per kind: only rows of that kind are re-pointed.
    const rows = this.db
      .prepare<[number], Record<string, string | number | null>>(
        `SELECT * FROM ${table} WHERE ${col} = ?${itemKind ? ` AND item_kind = '${itemKind}'` : ''}`,
      )
      .all(from);
    for (const r of rows) {
      const key = keyCols.map((k) => (k === col ? to : r[k]!));
      const clash = this.db
        .prepare(`SELECT 1 FROM ${table} WHERE ${keyCols.map((k) => `${k} = ?`).join(' AND ')}`)
        .get(...key);
      const cols = Object.keys(r);
      const whereOld = keyCols.map((k) => `${k} = ?`).join(' AND ');
      const oldKey = keyCols.map((k) => r[k]!);
      if (clash)
        this.side(
          { sql: `DELETE FROM ${table} WHERE ${whereOld}`, params: oldKey },
          {
            sql: `INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
            params: cols.map((c) => r[c]!),
          },
        );
      else
        this.side(
          { sql: `UPDATE ${table} SET ${col} = ? WHERE ${whereOld}`, params: [to, ...oldKey] },
          {
            sql: `UPDATE ${table} SET ${col} = ? WHERE ${keyCols.map((k) => `${k} = ?`).join(' AND ')}`,
            params: [from, ...key],
          },
        );
    }
  }

  /** A plain column re-pointed on rows with an id of their own. */
  private repointById(table: string, col: string, from: number, to: number, extra = ''): void {
    for (const r of this.db
      .prepare<[number], { id: number }>(`SELECT id FROM ${table} WHERE ${col} = ?${extra}`)
      .all(from))
      this.side(
        { sql: `UPDATE ${table} SET ${col} = ? WHERE id = ?`, params: [to, r.id] },
        { sql: `UPDATE ${table} SET ${col} = ? WHERE id = ?`, params: [from, r.id] },
      );
  }

  // ------------------------------------------------------------------------------------------ rehome and merge (W3a)

  /** A name for a document arriving at an entity that already has one so named: “Name (from Old owner)”. */
  private arrivingName(name: string, entityId: number, fromName: string): string {
    const taken = new Set(
      this.db
        .prepare<[number], { name: string }>(
          "SELECT name FROM documents WHERE entity_id = ? AND deleted = 0 AND kind = 'entity'",
        )
        .all(entityId)
        .map((r) => r.name.toLowerCase()),
    );
    if (!taken.has(name.toLowerCase())) return name;
    let n = `${name} (from ${fromName})`;
    for (let k = 2; taken.has(n.toLowerCase()); k++) n = `${name} (from ${fromName}, ${k})`;
    return n;
  }

  /** The entity a fact of `oldOwner` goes to when its document moves to `target`: a life maps to the life of that place. */
  private mapSubject(subjectId: number, oldOwner: EntityRow, target: EntityRow): string {
    if (subjectId === oldOwner.id) return target.uid;
    const subj = this.store.entity(subjectId);
    if (subj.person_id === oldOwner.id) {
      const life =
        this.db
          .prepare<[number, number], { uid: string }>(
            'SELECT uid FROM entities WHERE person_id = ? AND ordinal = ? AND deleted = 0',
          )
          .get(target.id, subj.ordinal ?? 1) ??
        this.db
          .prepare<[number], { uid: string }>(
            'SELECT uid FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal LIMIT 1',
          )
          .get(target.id);
      return life?.uid ?? target.uid;
    }
    return this.store.uidOf('entity', subjectId);
  }

  private rehomeDocument(docUid: string, toUid: string, facts: 'move' | 'keep'): void {
    const d = this.store.document(docUid);
    if (d.wiki_id !== this.wiki || d.deleted) throw new WikiError('NOT_FOUND', `No document ${docUid}.`);
    const to = this.store.follow(this.store.entity(toUid));
    if (to.wiki_id !== this.wiki || to.deleted) throw new WikiError('NOT_FOUND', `No entity ${toUid}.`);
    if (d.entity_id === to.id)
      throw new WikiError('INVALID', `${d.name} already belongs to ${to.display_name}.`);
    if (d.kind === DESCRIPTION_KIND)
      throw new WikiError(
        'INVALID',
        `A description belongs to its entity: write ${to.display_name}’s own (a description is not moved).`,
      );
    const owner = d.entity_id !== null ? this.store.entity(d.entity_id) : null;
    const state = this.store.documentState(d);
    const { kind: _k, folder: _f, position: _p, ...rest } = state;
    void [_k, _f, _p];
    this.store.writeDocument(this.wiki, this.rev, d.id, {
      ...rest,
      entity: to.uid,
      name: this.arrivingName(d.name, to.id, owner?.display_name ?? 'the wiki'),
      ...this.arrivingPosition(to.id, d.id),
    });
    for (const f of this.db
      .prepare<[number], FactRow>('SELECT * FROM facts WHERE document_id = ? AND deleted = 0')
      .all(d.id)) {
      const fs = this.store.factState(f);
      if (facts === 'keep') {
        this.store.writeFact(this.wiki, this.rev, f.id, { ...fs, document: null }, this.touched);
        continue;
      }
      const subject = owner ? this.mapSubject(f.subject_id, owner, to) : to.uid;
      if (subject !== fs.subject)
        this.store.writeFact(this.wiki, this.rev, f.id, { ...fs, subject }, this.touched);
    }
  }

  /**
   * Merges `from` into `into` (W3a), or (W3b amendment) folds it in as documents (`fold`: its names stay its own, its
   * documents take its distinguishing title), or deletes it with a redirect (`redirect`: it has no documents, and its
   * own facts are retracted rather than moved). In every mode what refers to `from` is re-pointed to `into` and `from`
   * becomes a redirect; each change is recorded, so the revision reverts like any other.
   */
  private mergeEntities(
    fromUid: string,
    intoUid: string,
    allowTypeChange: boolean,
    mode: 'merge' | 'fold' | 'redirect' = 'merge',
  ): void {
    const from = this.store.entity(fromUid);
    const into = this.store.follow(this.store.entity(intoUid));
    const verb = mode === 'merge' ? 'merged' : mode === 'fold' ? 'folded' : 'redirected';
    if (from.wiki_id !== this.wiki || into.wiki_id !== this.wiki)
      throw new WikiError('NOT_FOUND', 'No such entity in this wiki.');
    if (from.deleted)
      throw new WikiError('INVALID', `${from.display_name} (${from.uid}) is deleted or already merged.`);
    if (into.deleted) throw new WikiError('INVALID', `${into.display_name} (${into.uid}) is deleted.`);
    if (from.id === into.id) throw new WikiError('INVALID', `An entity cannot be ${verb} into itself.`);
    if (from.type_key === 'image' || into.type_key === 'image')
      throw new WikiError('INVALID', `Images are one per file (by fingerprint): they are not ${verb}.`);
    if (mode !== 'merge') {
      const lives = this.db
        .prepare<[number], { n: number }>(
          'SELECT COUNT(*) AS n FROM entities WHERE person_id = ? AND deleted = 0',
        )
        .get(from.id)!.n;
      if (from.person_id !== null || lives > 0)
        throw new WikiError(
          'INVALID',
          `${from.display_name} is ${from.person_id !== null ? 'one life of a person' : 'a person with lives'}: merge it instead.`,
        );
    }
    if (mode === 'fold') {
      // A fact moves to into only as one of into's type's fields: any other is named, to be retracted or recast first.
      const def = this.store.typeDef(this.wiki, into.type_key);
      const misfits = this.db
        .prepare<[number], { uid: string; property: string }>(
          "SELECT uid, property FROM facts WHERE subject_id = ? AND deleted = 0 AND property <> 'name' ORDER BY id",
        )
        .all(from.id)
        .filter((f) => !def || !fieldOf(def, f.property));
      if (misfits.length)
        throw new WikiError(
          'NOT_A_FIELD',
          `${from.display_name} has facts that are not fields of a ${into.type_key} (${misfits.map((f) => `${f.property} ${f.uid}`).join(', ')}): retract them, or set them as one of its fields, earlier in the same revision, then fold.`,
          { facts: misfits },
        );
    }
    // R2.2 (ADR 0152): an entity's description. Redirected away, it is retired; merged or folded, it moves to the
    // entity that remains unless that has one of its own (then it is retired: Revert brings it back).
    if (mode === 'redirect' || this.descriptionOf(into.id)) this.retireDescriptionOf(from.id);
    if (mode === 'redirect') {
      const docs = this.db
        .prepare<[number], { name: string }>(
          "SELECT name FROM documents WHERE entity_id = ? AND deleted = 0 AND kind = 'entity' ORDER BY name",
        )
        .all(from.id);
      if (docs.length)
        throw new WikiError(
          'IN_USE',
          `${from.display_name} still has ${docs.length} document${docs.length === 1 ? '' : 's'} (${docs.map((d) => d.name).join(', ')}): rehome or fold them first.`,
        );
    }
    if (from.type_key !== into.type_key && !allowTypeChange)
      throw new WikiError(
        'INVALID',
        `${from.display_name} is a ${from.type_key} and ${into.display_name} a ${into.type_key}: merging would change what it is. Pass allowTypeChange: true if that is meant.`,
      );
    if (from.person_id !== null && into.person_id === null)
      throw new WikiError(
        'INVALID',
        `${from.display_name} is one life of a person: merge it into another life.`,
      );

    // Lives: each of from's lives merges into into's life of the same place; the rest join into's lives.
    const lifeRows = (id: number) =>
      this.db
        .prepare<[number], EntityRow>(
          'SELECT * FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
        )
        .all(id);
    const fromLives = mode === 'merge' ? lifeRows(from.id) : [];
    // FB-030: lives go only to a type that has lives; an artefact or a place would be left holding a character's life.
    if (fromLives.length && this.store.typeDef(this.wiki, into.type_key)?.incarnations !== true)
      throw new WikiError(
        'INVALID',
        `${from.display_name} has ${fromLives.length === 1 ? 'a life' : `${fromLives.length} lives`} (${fromLives.map((l) => `${l.display_name} ${l.uid}`).join(', ')}) and ${/^[aeiou]/.test(into.type_key) ? 'an' : 'a'} ${into.type_key} has none: merged, ${fromLives.length === 1 ? 'it' : 'they'} would be left on ${into.display_name}. Earlier in the same revision, move what a life holds that should stay (its names to ${from.display_name}, say) and delete it (delete_entity), then merge.`,
        { lives: fromLives.map((l) => l.uid) },
      );
    if (fromLives.length) {
      const intoLives = lifeRows(into.id);
      let next = Math.max(0, ...intoLives.map((l) => l.ordinal ?? 0));
      for (const life of fromLives) {
        const match = intoLives.find((l) => l.ordinal === life.ordinal);
        if (match) this.mergeEntities(life.uid, match.uid, true);
        else {
          const cur = this.store.entity(life.id);
          this.store.writeEntity(this.wiki, this.rev, life.id, {
            ...this.store.entityState(cur),
            person: into.uid,
            ordinal: ++next,
          });
        }
      }
    }

    const intoDef = this.store.typeDef(this.wiki, into.type_key);
    const single = (property: string) => {
      const f = intoDef?.fields.find((x) => x.key === property);
      return f?.single ?? SINGLE_VALUED.has(property);
    };
    const factsOf = (id: number) =>
      this.db
        .prepare<[number], FactRow>('SELECT * FROM facts WHERE subject_id = ? AND deleted = 0 ORDER BY id')
        .all(id);
    const intoFacts = factsOf(into.id);
    const sameDates = (a: FactState, b: FactState) =>
      canonical(a.start) === canonical(b.start) && canonical(a.end) === canonical(b.end);
    const overlaps = (a: FactRow, b: FactRow) => a.start_lo <= b.end_hi && b.start_lo <= a.end_hi;
    // WRITE-5: facts that differ in status, point or side stay apart, as event facts do (an established fact never
    // folds into an unresolved one).
    const sameStanding = (a: FactState, b: FactState) =>
      a.status === b.status && a.point === b.point && canonical(a.side ?? null) === canonical(b.side ?? null);

    // 1. Facts about from.
    const retract = (id: number) =>
      this.store.writeFact(
        this.wiki,
        this.rev,
        id,
        { ...this.store.factState(this.store.fact(id)), deleted: true },
        this.touched,
      );
    for (const f of factsOf(from.id)) {
      const fs = this.store.factState(f);
      // Folded in or redirected, its names stay its own: they lead to into only as its old addresses do.
      if (fs.property === 'name' && mode !== 'merge') continue;
      if (mode === 'redirect') {
        retract(f.id);
        continue;
      }
      // A fact that would make into refer to itself (“part of” the entity it is folded into) says nothing any more.
      if (fs.value.kind === 'entity' && (fs.value.entity === into.uid || fs.value.entity === from.uid)) {
        retract(f.id);
        continue;
      }
      if (fs.property === 'name') {
        // FB-036: a name into already has (as its name or an alias) collapses into that fact; only a different name, or
        // the same name at other dates, becomes an alias.
        const same = intoFacts.find((g) => {
          const gs = this.store.factState(g);
          return (
            gs.property === 'name' &&
            canonical(gs.value) === canonical(fs.value) &&
            sameStanding(gs, fs) &&
            (sameDates(gs, fs) ||
              (fs.start === null && fs.end === null) ||
              (gs.start === null && gs.end === null))
          );
        });
        if (same) {
          this.collapseFact(f, same);
          continue;
        }
        this.store.writeFact(
          this.wiki,
          this.rev,
          f.id,
          { ...fs, subject: into.uid, role: 'alias' },
          this.touched,
        );
        this.touched.names.add(into.id);
        continue;
      }
      // Fold event claims together after moving them all, so the result
      // depends on precision and role, never the order of the merge.
      if (
        mode === 'merge' &&
        into.type_key === 'event' &&
        ['date', 'participant', 'place'].includes(fs.property)
      ) {
        this.store.writeFact(this.wiki, this.rev, f.id, { ...fs, subject: into.uid }, this.touched);
        continue;
      }
      const dup = intoFacts.find((g) => {
        const gs = this.store.factState(g);
        return (
          gs.property === fs.property &&
          gs.role === fs.role &&
          canonical(gs.value) === canonical(fs.value) &&
          sameStanding(gs, fs) &&
          (sameDates(gs, fs) || (fs.start === null && fs.end === null))
        );
      });
      if (dup) {
        this.collapseFact(f, dup);
        continue;
      }
      this.store.writeFact(this.wiki, this.rev, f.id, { ...fs, subject: into.uid }, this.touched);
      if (single(fs.property) && fs.status === 'established') {
        const rivals = intoFacts.filter((g) => {
          const gs = this.store.factState(this.store.fact(g.id));
          return (
            gs.property === fs.property &&
            gs.role === fs.role &&
            !gs.deleted &&
            gs.status === 'established' &&
            canonical(gs.value) !== canonical(fs.value) &&
            overlaps(g, f)
          );
        });
        if (rivals.length)
          this.contest(
            into,
            fs.property,
            [this.store.fact(f.id), ...rivals.map((g) => this.store.fact(g.id))],
            `${from.display_name} merged into ${into.display_name}`,
          );
      }
    }

    if (mode === 'merge' && into.type_key === 'event') {
      this.foldEvents(eventFolds(factsOf(into.id)));
      // FB-152: a person's entry joins the one life's entry it repeats (both roles, its notes, sources and rulings).
      this.foldEvents(personIntoLifeFolds(factsOf(into.id), personOfIn(this.db)));
      // MERGE-1: a span's own first or last date (“X begins”) folds into the span and is said, never contested.
      const cal = this.store.calendar(this.wiki);
      for (const fold of spanEndFolds(cal, factsOf(into.id))) {
        const lone = JSON.parse(this.store.fact(fold.drop).value_date!) as DateSpec;
        const unit =
          lone.kind === 'year'
            ? 'year'
            : lone.kind === 'month'
              ? 'month'
              : lone.kind === 'exact' && lone.hour !== undefined
                ? 'moment'
                : 'day';
        this.foldEvents([fold]);
        this.spanFolds.push(
          `${describeDate(cal, lone, (u) => u)} is the span’s ${fold.end} ${unit}: kept once.`,
        );
      }
      const dates = factsOf(into.id).filter((f) => f.property === 'date' && f.status === 'established');
      const rivals = dates.filter((f) =>
        dates.some((g) => g.role === f.role && overlaps(f, g) && datesDisagree(f, g)),
      );
      if (rivals.length)
        this.contest(into, 'date', rivals, `${from.display_name} merged into ${into.display_name}`);
    }
    // 2. What refers to from: facts whose value or dates name it, blocks that mention it (their words kept).
    for (const r of this.db
      .prepare<[number], { from_kind: 'fact' | 'block'; from_id: number }>(
        "SELECT DISTINCT from_kind, from_id FROM refs WHERE to_kind = 'entity' AND to_id = ?",
      )
      .all(from.id)) {
      const swap = (u: string) => (u === from.uid ? into.uid : u);
      if (r.from_kind === 'block') {
        const b = this.store.block(r.from_id);
        if (b.deleted) continue;
        const st = this.store.blockState(b);
        this.store.writeBlock(this.wiki, this.rev, b.id, {
          ...st,
          content: normalContent(mapReferences(st.content, swap, (x) => x)),
        });
      } else {
        const g = this.store.fact(r.from_id);
        if (g.deleted) continue;
        const gs = this.store.factState(g);
        const subject = swap(gs.subject);
        const value: FactValue =
          gs.value.kind === 'entity' ? { kind: 'entity', entity: swap(gs.value.entity) } : gs.value;
        if (mode !== 'merge' && value.kind === 'entity' && value.entity === subject) {
          retract(g.id);
          continue;
        }
        this.store.writeFact(
          this.wiki,
          this.rev,
          g.id,
          {
            ...gs,
            subject,
            value,
            start: gs.start ? mapAnchors(gs.start, swap) : null,
            end: gs.end ? mapAnchors(gs.end, swap) : null,
            ...(gs.side && 'entity' in gs.side ? { side: { entity: swap(gs.side.entity) } } : {}),
          },
          this.touched,
        );
      }
    }
    // Facts of other entities whose value is from (not always indexed as a reference).
    for (const g of this.db
      .prepare<[number], FactRow>(
        "SELECT * FROM facts WHERE value_kind = 'entity' AND value_entity = ? AND deleted = 0",
      )
      .all(from.id)) {
      const gs = this.store.factState(g);
      if (mode !== 'merge' && gs.subject === into.uid) {
        retract(g.id);
        continue;
      }
      this.store.writeFact(
        this.wiki,
        this.rev,
        g.id,
        { ...gs, value: { kind: 'entity', entity: into.uid } },
        this.touched,
      );
    }

    // 3. Documents: they move whole, keeping their uids.
    const docs = this.db
      .prepare<[number], DocumentRow>(
        'SELECT * FROM documents WHERE entity_id = ? AND deleted = 0 ORDER BY id',
      )
      .all(from.id);
    const folded = mode === 'fold' ? this.foldedNames(from, into, docs) : null;
    // R2.1 (ADR 0152): into an entity in manual order they go at its end, in their own order; else no position.
    let next = this.arrivingPosition(into.id).position;
    for (const d of docs) {
      if (d.kind === DESCRIPTION_KIND) {
        this.store.writeDocument(this.wiki, this.rev, d.id, {
          ...this.store.documentState(d),
          entity: into.uid,
        });
        continue;
      }
      const { position: _p, ...st } = this.store.documentState(d);
      void _p;
      this.store.writeDocument(this.wiki, this.rev, d.id, {
        ...st,
        ...(next !== undefined ? { position: next++ } : {}),
        entity: into.uid,
        name: folded?.get(d.id) ?? this.arrivingName(d.name, into.id, from.display_name),
      });
    }

    // 4. Records without history of their own, each change recorded with its undoing.
    this.repoint('tags', ['wiki_id', 'entity_id', 'tag'], 'entity_id', from.id, into.id);
    this.repoint(
      'question_items',
      ['question_id', 'item_kind', 'item_id'],
      'item_id',
      from.id,
      into.id,
      'entity',
    );
    // W4c.6 (ADR 0127): its unresolved points go with it.
    this.repointById('points', 'entity_id', from.id, into.id);
    this.repoint(
      'ruling_scope',
      ['ruling_id', 'item_kind', 'item_id'],
      'item_id',
      from.id,
      into.id,
      'entity',
    );
    this.repointLinks(from.id, into.id);
    this.repointById('contests', 'subject_id', from.id, into.id);
    this.repointById('knowledge', 'holder_id', from.id, into.id);
    for (const r of this.db
      .prepare<[number], { wiki_id: number; lk_ref: string }>(
        'SELECT wiki_id, lk_ref FROM image_lk WHERE entity_id = ?',
      )
      .all(from.id))
      this.side(
        {
          sql: 'UPDATE image_lk SET entity_id = ? WHERE wiki_id = ? AND lk_ref = ?',
          params: [into.id, r.wiki_id, r.lk_ref],
        },
        {
          sql: 'UPDATE image_lk SET entity_id = ? WHERE wiki_id = ? AND lk_ref = ?',
          params: [from.id, r.wiki_id, r.lk_ref],
        },
      );

    this.updateMapPlaces(from, into);
    // 5. From becomes a redirect: its addresses and old names still lead to into.
    const cur = this.store.entity(from.id);
    this.store.writeEntity(this.wiki, this.rev, from.id, {
      ...this.store.entityState(cur),
      deleted: true,
      redirect: into.uid,
    });
  }

  /**
   * W3b amendment: the names a folded entity's documents take: its distinguishing title (its name less into's), or, for
   * several documents, that title and each one's own name. A name into's documents already use falls back to the
   * folded entity's whole name. Each depends only on the two entities, never on what was folded first.
   */
  private foldedNames(from: EntityRow, into: EntityRow, docs: readonly DocumentRow[]): Map<number, string> {
    const intoNames = this.db
      .prepare<[number], { value_text: string | null }>(
        "SELECT value_text FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0",
      )
      .all(into.id)
      .map((r) => r.value_text ?? '')
      .filter(Boolean);
    const title = distinguishingTitle(from.display_name, [into.display_name, ...intoNames]);
    const taken = new Set(
      this.db
        .prepare<[number], { name: string }>(
          "SELECT name FROM documents WHERE entity_id = ? AND deleted = 0 AND kind = 'entity'",
        )
        .all(into.id)
        .map((r) => r.name.toLowerCase()),
    );
    const out = new Map<number, string>();
    for (const d of docs) {
      const named = (t: string) => (docs.length === 1 ? t : `${t}: ${d.name}`);
      let n = named(title);
      if (taken.has(n.toLowerCase())) n = named(from.display_name);
      if (taken.has(n.toLowerCase())) n = this.arrivingName(n, into.id, from.display_name);
      out.set(d.id, n);
    }
    return out;
  }

  foldEvents(pairs: Fold[]) {
    for (const { drop, keep } of pairs) this.collapseFact(this.store.fact(drop), this.store.fact(keep), true);
  }

  /**
   * WRITE-5: before a fact is retracted, what cites it. With a live twin (same subject, property and value) it cites the
   * twin instead, in this revision; otherwise the retraction goes through and the answer names what cites it (an
   * established fact among them gets a finding, as a deduction does).
   */
  private retractCited(f: FactRow): void {
    const citing = this.db
      .prepare<[number], { from_kind: 'fact' | 'block'; from_id: number }>(
        "SELECT DISTINCT from_kind, from_id FROM refs WHERE to_kind = 'fact' AND to_id = ?",
      )
      .all(f.id)
      .filter(
        (r) => !(r.from_kind === 'fact' ? this.store.fact(r.from_id) : this.store.block(r.from_id)).deleted,
      )
      .filter((r) => !(r.from_kind === 'fact' && r.from_id === f.id));
    if (!citing.length) return;
    const fs = this.store.factState(f);
    const twin = this.db
      .prepare<[number, string, number], { id: number }>(
        `SELECT id FROM facts WHERE subject_id = ? AND property = ? AND deleted = 0 AND id <> ?
          ORDER BY status = 'established' DESC, id`,
      )
      .all(f.subject_id, f.property, f.id)
      .map((r) => this.store.fact(r.id))
      .find((g) => canonical(this.store.factState(g).value) === canonical(fs.value));
    const what = `fact ${f.uid} (${this.store.entity(f.subject_id).display_name}: ${f.property})`;
    if (twin) {
      const moved = this.citeInstead(f, twin);
      this.retractions.push(
        `${what} is retracted; ${moved.join(', ')} ${moved.length === 1 ? 'cited it and cites' : 'cited it and cite'} ${twin.uid}, its twin, instead.`,
      );
      return;
    }
    const uids = citing.map((r) => this.store.uidOf(r.from_kind, r.from_id));
    this.retractions.push(
      `${what} is retracted, and nothing else says the same: ${uids.join(', ')} still ${uids.length === 1 ? 'cites' : 'cite'} it. Check ${uids.length === 1 ? 'it' : 'each'} still stands, and cite something else or nothing.`,
    );
  }
  readonly retractions: string[] = [];

  /** What cites `f` (facts' sources, passages' references) cites `keep` instead; the uids of those it changed. */
  private citeInstead(f: FactRow, keep: FactRow): string[] {
    const swap = (u: string) => (u === f.uid ? keep.uid : u);
    const citers: string[] = [];
    for (const r of this.db
      .prepare<[number], { from_kind: 'fact' | 'block'; from_id: number }>(
        "SELECT DISTINCT from_kind, from_id FROM refs WHERE to_kind = 'fact' AND to_id = ?",
      )
      .all(f.id)) {
      if (r.from_kind === 'block') {
        const b = this.store.block(r.from_id);
        if (b.deleted) continue;
        const st = this.store.blockState(b);
        citers.push(b.uid);
        this.store.writeBlock(this.wiki, this.rev, b.id, {
          ...st,
          content: normalContent(mapReferences(st.content, (x) => x, swap)),
        });
      } else {
        const g = this.store.fact(r.from_id);
        if (g.deleted) continue;
        const gs = this.store.factState(g);
        citers.push(g.uid);
        this.store.writeFact(
          this.wiki,
          this.rev,
          g.id,
          { ...gs, sources: [...new Set(gs.sources.map(swap))].filter((u) => u !== g.uid) },
          this.touched,
        );
      }
    }
    return citers;
  }

  /** A duplicate fact folds into the one it repeats: what cited it cites that one. */
  private collapseFact(f: FactRow, keep: FactRow, event = false): void {
    this.citeInstead(f, keep);
    this.repoint('question_items', ['question_id', 'item_kind', 'item_id'], 'item_id', f.id, keep.id, 'fact');
    this.repoint('point_items', ['point_id', 'item_kind', 'item_id'], 'item_id', f.id, keep.id, 'fact');
    this.repointById('knowledge', 'fact_id', f.id, keep.id);
    const fs = this.store.factState(this.store.fact(f.id));
    const ks = this.store.factState(this.store.fact(keep.id));
    // The kept fact gathers the duplicate's sources, rulings and owning document where it had none.
    this.store.writeFact(
      this.wiki,
      this.rev,
      keep.id,
      {
        ...ks,
        ...(event ? { role: combinedRole(ks.role, fs.role) } : {}),
        // WRITE-5: both notes are kept, each line once (the owner's note never vanishes into the kept fact).
        ...(fs.note ? { note: joinNotes(ks.note, fs.note) ?? fs.note } : {}),
        sources: [...new Set([...ks.sources, ...fs.sources])].filter((u) => u !== keep.uid && u !== f.uid),
        rulings: [...new Set([...ks.rulings, ...fs.rulings])],
        document: ks.document ?? fs.document,
      },
      this.touched,
    );
    this.store.writeFact(this.wiki, this.rev, f.id, { ...fs, deleted: true }, this.touched);
  }

  /**
   * Links from or to `from` now from or to `into`; a link into already has is dropped, as is one to itself.
   *
   * Every statement is recorded by the link's natural key (the table's unique index), never its id, as `set_link`'s are:
   * an id freed here can be taken by a later link, and a revert replaying statements by id could then drop a link or
   * change the wrong one. A re-pointed link is added under its new key (SQLite chooses the id) and removed under its
   * old one, so the revert, replayed last-first, puts the old key back before taking the new one away.
   */
  private repointLinks(from: number, into: number): void {
    type L = {
      wiki_id: number;
      from_entity: number;
      rel: string;
      to_entity: number | null;
      to_document: number | null;
      to_view: string | null;
    };
    const where =
      'wiki_id = ? AND from_entity = ? AND rel = ? AND to_entity IS ? AND to_document IS ? AND to_view IS ?';
    const remove = (key: Stmt['params']): Stmt => ({ sql: `DELETE FROM links WHERE ${where}`, params: key });
    const add = (key: Stmt['params']): Stmt => ({
      sql: `INSERT INTO links (wiki_id, from_entity, rel, to_entity, to_document, to_view)
              SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM links WHERE ${where})`,
      params: [...key, ...key],
    });
    const exists = this.db.prepare(`SELECT 1 FROM links WHERE ${where}`);
    for (const l of this.db
      .prepare<[number, number], L>(
        'SELECT wiki_id, from_entity, rel, to_entity, to_document, to_view FROM links WHERE from_entity = ? OR to_entity = ? ORDER BY id',
      )
      .all(from, from)) {
      const old = [l.wiki_id, l.from_entity, l.rel, l.to_entity, l.to_document, l.to_view];
      const nextFrom = l.from_entity === from ? into : l.from_entity;
      const nextTo = l.to_entity === from ? into : l.to_entity;
      const next = [l.wiki_id, nextFrom, l.rel, nextTo, l.to_document, l.to_view];
      // Added under the new key unless that is a link to itself or one into already has (which is left alone).
      if (nextFrom !== nextTo && exists.get(...next) === undefined) this.side(add(next), remove(next));
      this.side(remove(old), add(old));
    }
  }

  /** Opens a contest over competing facts (or adds them to one already open); a revert of this revision settles it. */
  private contest(subject: EntityRow, property: string, facts: FactRow[], why: string): void {
    const existing = facts.map((f) => f.contest_id).find((c) => c !== null) ?? null;
    let uid: string;
    if (existing !== null)
      uid = this.db
        .prepare<[number], { uid: string }>('SELECT uid FROM contests WHERE id = ?')
        .get(existing)!.uid;
    else {
      uid = this.store.uid('c');
      this.openContestRow(uid, subject.id, property, `Conflicting ${property.replace(/_/g, ' ')}: ${why}.`);
    }
    for (const f of facts) {
      const fs = this.store.factState(this.store.fact(f.id));
      if (fs.contest === uid) continue;
      this.store.writeFact(this.wiki, this.rev, f.id, { ...fs, contest: uid }, this.touched);
    }
  }

  /** A new contest, as a side effect: a revert of this revision settles it (the row is kept, with its history). */
  private openContestRow(uid: string, subjectId: number, property: string, description: string): void {
    this.side(
      {
        sql: "INSERT INTO contests (uid, wiki_id, subject_id, property, description, created_rev, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (uid) DO UPDATE SET state = 'open'",
        params: [uid, this.wiki, subjectId, property, description, this.rev, this.store.now()],
      },
      { sql: "UPDATE contests SET state = 'settled' WHERE uid = ?", params: [uid] },
    );
  }

  /** A chosen uid must be new: a uid is never reused (W1, ADR 0104). */
  private fresh(kind: ItemKind, uid: string | undefined): void {
    if (uid !== undefined && this.store.versionOf(kind, uid) !== null)
      throw new WikiError('INVALID', `${uid} already exists: a uid is never reused.`);
  }

  /** Mentions and fact references may name records created earlier in this revision. */
  /** A block's content as stored: references bound, and in its normal form (W3a, ADR 0113). */
  private content(c: BlockContent): BlockContent {
    const out = normalContent(
      mapReferences(
        this.placedMap(this.placedTimeline(this.placedImage(c))),
        (x) => this.u(x),
        (x) => this.u(x),
      ),
    );
    // FB-051: an anchor is never words. One written inside a line (a heading's end, a sentence) is refused.
    const at = anchorTextIn(out);
    if (at !== null)
      throw new WikiError(
        'INVALID',
        `Not stored: a block anchor inside the words, at “${at}”. An anchor (<!-- b_… -->) goes on a line of its own, just before the block it names; it is never part of a heading or a sentence. Put it on its own line, or leave it out.`,
        { at },
      );
    return out;
  }

  /**
   * W5a.3 (ADR 0139): an image placed in a document by naming an image entity of this wiki. Annotated Markdown writes it
   * `![words](e_…)` (the image's uid), or with the address wiki_read shows for an image (`/wiki-images/…/<sha>.webp`):
   * either becomes that image, held locally (its stored file and its entity), as the reader embeds one. Any other address
   * stays an image awaiting download, as before. An image entity with no stored file, or not an image, is refused.
   */
  /** W5b.1, W5b.2: lanes with the entities and collections they name bound to this wiki's (refused when there is none). */
  private boundLanes(ls: readonly LaneSpec[]): LaneSpec[] {
    const entityUid = (r: string) => {
      let e;
      try {
        e = this.store.follow(this.store.entity(this.u(r)));
      } catch {
        throw new WikiError(
          'NOT_FOUND',
          `No entity ${r}: a lane names an entity by its uid, or by a name that finds it alone.`,
        );
      }
      if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${r}.`);
      return e.uid;
    };
    return ls.map((l) => {
      if (l.kind === 'entity') return { ...l, entity: entityUid(l.entity) };
      if (l.kind === 'collection') {
        const c = collectionRow(this.store, this.u(l.collection));
        if (c.wiki_id !== this.wiki || c.deleted)
          throw new WikiError('NOT_FOUND', `No collection ${l.collection}.`);
        return { ...l, collection: c.uid };
      }
      if (l.kind === 'query' && l.query.memberOf)
        return { ...l, query: { ...l.query, memberOf: entityUid(l.query.memberOf) } };
      if (l.kind === 'all' && l.participant) return { ...l, participant: entityUid(l.participant) };
      return l;
    });
  }

  /**
   * W5b.2 (ADR 0141): a timeline block as stored. A saved timeline is named by its uid, and anything that is not one of
   * this wiki's saved timelines is refused (`INVALID`); one deleted since stays named (the reader says it is gone). Its
   * own lanes are bound as a saved timeline's are, and a range still in words is read in the world's calendar.
   */
  private placedTimeline(c: BlockContent): BlockContent {
    if (c.type !== 'timeline') return c;
    if (c.timeline !== undefined) {
      const uid = this.u(c.timeline);
      const row = this.db
        .prepare<[string], { wiki_id: number }>('SELECT wiki_id FROM timelines WHERE uid = ?')
        .get(uid);
      if (!row || row.wiki_id !== this.wiki)
        throw new WikiError(
          'INVALID',
          `${c.timeline} is not a saved timeline of this wiki: a timeline block names one by its uid (tl_…; wiki_timeline lists them), or gives its own lanes.`,
        );
      return { ...c, timeline: uid };
    }
    const cal = this.store.calendar(this.wiki);
    const world = this.db
      .prepare<[number], { name: string }>('SELECT name FROM wikis WHERE id = ?')
      .get(this.wiki)?.name;
    const date = (d: DateSpec | string | undefined) => {
      if (d === undefined) return undefined;
      if (typeof d !== 'string') return this.date(d)!;
      const r = writtenDateSpec(cal, d, null, world !== undefined ? { world } : {});
      if ('why' in r)
        throw new WikiError('INVALID', `A timeline’s range: I can’t read “${d}” as a date (${r.why}).`);
      return r.date;
    };
    const from = date(c.from);
    const to = date(c.to);
    return {
      ...c,
      lanes: this.boundLanes(c.lanes ?? []),
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
    };
  }

  private placedImage(c: BlockContent): BlockContent {
    if (c.type !== 'image' || c.state !== 'awaiting_download' || !c.source) return c;
    const src = c.source.trim();
    const byUid = /^(e_[0-9a-z]{16})$/.exec(src);
    const byFile = /^\/wiki-images\/[0-9a-f]{2}\/[0-9a-f]{2}\/([0-9a-f]{64})\.webp$/.exec(src);
    let image: { uid: string; sha: string } | null = null;
    if (byUid) {
      const e = this.store.follow(this.store.entity(byUid[1]!));
      if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${byUid[1]}.`);
      if (e.type_key !== 'image')
        throw new WikiError(
          'INVALID',
          `![…](${e.uid}) places an image, and ${e.display_name} is a ${e.type_key}: name an image entity (wiki_image finds them).`,
        );
      const f = this.db
        .prepare<[number], { sha: string }>('SELECT file_sha256 AS sha FROM images WHERE entity_id = ?')
        .get(e.id);
      if (!f)
        throw new WikiError('INVALID', `${e.display_name} (${e.uid}) has no stored image file to place.`);
      image = { uid: e.uid, sha: f.sha };
    } else if (byFile) {
      const f = this.db
        .prepare<[number, string], { uid: string }>(
          `SELECT e.uid FROM images i JOIN entities e ON e.id = i.entity_id
            WHERE i.wiki_id = ? AND i.file_sha256 = ? AND e.deleted = 0 ORDER BY e.id LIMIT 1`,
        )
        .get(this.wiki, byFile[1]!);
      if (f) image = { uid: f.uid, sha: byFile[1]! };
    }
    if (!image) return c;
    const { source: _s, state: _st, asset: _a, ...rest } = c;
    void _s;
    void _st;
    void _a;
    return { ...rest, type: 'image', state: 'local', file: image.sha, image: image.uid };
  }

  /**
   * W5c.2 (ADR 0143): a map placed in a document names a map of this wiki (made earlier in the revision or before), and
   * its date reads in the world's calendar. Anything else is refused: a uid that is not a map is INVALID.
   */
  private placedMap(c: BlockContent): BlockContent {
    if (c.type !== 'map') return c;
    const e = this.store.follow(this.store.entity(this.u(c.map)));
    if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${c.map}.`);
    const live = this.db
      .prepare<[number], { n: number }>('SELECT COUNT(*) AS n FROM maps WHERE entity_id = ? AND deleted = 0')
      .get(e.id)!.n;
    if (e.type_key !== 'map' || !live)
      throw new WikiError(
        'INVALID',
        `::map {"map":"${c.map}"} shows a map, and ${e.display_name} is ${e.type_key === 'map' ? 'a map with no drawing (its map was deleted)' : `a ${e.type_key}`}: name a map (wiki_map where finds the maps showing an entity).`,
      );
    if (c.date !== undefined) {
      const r = writtenDateSpec(this.store.calendar(this.wiki), c.date, null, {
        world: this.store.wikiById(this.wiki).name,
      });
      if ('why' in r)
        throw new WikiError(
          'INVALID',
          `A map block’s date “${c.date}” is not a date this calendar reads: ${r.why}.`,
        );
    }
    return { ...c, map: e.uid };
  }

  private createEntity(o: Extract<Op, { op: 'create_entity' }>) {
    const def = this.store.typeDef(this.wiki, o.type);
    if (!def)
      throw new WikiError(
        'INVALID',
        `This wiki has no type “${o.type}” (its types: ${this.store.typeKeys(this.wiki).join(', ')}; wiki_guide topic types gives each one’s fields).`,
      );
    if (!o.person && o.distinct !== true && this.store.liveChecks && this.row.author !== UNCHECKED_AUTHOR)
      this.refuseNearDuplicate(o.name, o.type);
    let person: string | null = null;
    let ordinal: number | null = null;
    if (o.person) {
      const p = this.store.entity(this.u(o.person));
      const pdef = this.store.typeDef(this.wiki, p.type_key);
      if (!pdef?.incarnations)
        throw new WikiError('INVALID', `${p.display_name} is not a ${'person with incarnations'}.`);
      person = p.uid;
      ordinal =
        (this.db
          .prepare<[number], { n: number | null }>(
            'SELECT MAX(ordinal) AS n FROM entities WHERE person_id = ? AND deleted = 0',
          )
          .get(p.id)?.n ?? 0) + 1;
    }
    // FB-144: an event's title is a catalogue title, not a name it bore in the world: it is never dated.
    if (o.type === EVENT_TYPE && o.nameStart !== undefined && this.row.author !== UNCHECKED_AUTHOR)
      throw new WikiError('INVALID', EVENT_TITLE_UNDATED);
    this.fresh('entity', o.uid);
    this.fresh('fact', o.nameUid);
    const e = this.store.writeEntity(
      this.wiki,
      this.rev,
      null,
      {
        type: o.type,
        person,
        ordinal,
        slug: this.store.uniqueSlug(this.wiki, addressName(o.name, ordinal), null, o.type),
        displayName: o.name,
        deleted: false,
      },
      o.uid,
    );
    this.bind(o.ref, 'entity', e.uid);
    if (o.type === IMAGE_TYPE) this.titled.add(e.id);
    this.store.writeFact(
      this.wiki,
      this.rev,
      null,
      {
        ...this.newFact(e.uid, 'name', { kind: 'text', text: o.name }, this.date(o.nameStart)),
        ...(o.nameNote !== undefined ? { note: o.nameNote } : {}),
      },
      this.touched,
      o.nameUid,
    );
    // Design 1E: a person has one or more incarnations from the start.
    if (def.incarnations === true) {
      this.createEntity({
        op: 'create_entity',
        type: 'incarnation',
        name: o.name,
        ...(o.nameStart !== undefined ? { nameStart: o.nameStart } : {}),
        ...(o.nameNote !== undefined ? { nameNote: o.nameNote } : {}),
        person: e.uid,
        ...(o.firstLife ? { ref: o.firstLife } : {}),
        ...(o.firstLifeUid ? { uid: o.firstLifeUid } : {}),
        ...(o.firstLifeNameUid ? { nameUid: o.firstLifeNameUid } : {}),
      });
    }
  }

  private newFact(
    subject: string,
    property: string,
    value: FactValue,
    start: DateSpec | null = null,
  ): FactState {
    return {
      subject,
      property,
      role: null,
      value,
      start,
      end: null,
      status: 'established',
      point: null,
      contest: null,
      document: null,
      sources: [],
      rulings: [],
      deleted: false,
    };
  }

  /** W4d.3 (ADR 0130): see the `retype` operation. Nothing is changed unless every fact and reference fits. */
  private retype(o: Extract<Op, { op: 'retype' }>) {
    const e = this.store.entity(this.u(o.entity));
    const from = this.store.typeDef(this.wiki, e.type_key);
    const to = this.store.typeDef(this.wiki, o.type);
    const said = `${e.display_name} (${e.uid})`;
    if (!to)
      throw new WikiError(
        'NOT_FOUND',
        `This wiki has no type “${o.type}” (its types: ${this.store.typeKeys(this.wiki).join(', ')}).`,
      );
    if (e.type_key === o.type) throw new WikiError('INVALID', `${said} is already a ${to.label}.`);
    if (e.person_id !== null)
      throw new WikiError(
        'INVALID',
        `${said} is a life of ${this.store.entity(e.person_id).display_name}: a life is the type its person's lives are.`,
      );
    // W4g.2 (ADR 0138, FB-012): into a type with lives, it becomes a person with its first life; the other way stays
    // refused (which life would it be?).
    const makesLife = to.incarnations === true && from?.incarnations !== true;
    if (from?.incarnations === true && to.incarnations !== true)
      throw new WikiError(
        'INVALID',
        `${said} cannot become ${anA(to.label)}: ${anA(from.label)} has lives and ${anA(to.label)} does not.`,
      );
    const after = this.store.writeEntity(this.wiki, this.rev, e.id, {
      ...this.store.entityState(e),
      type: o.type,
    });
    // The first life, named as the person is: it takes the names and every life-level fact.
    let life: EntityRow | null = null;
    if (makesLife) {
      this.fresh('entity', o.firstLifeUid);
      life = this.store.writeEntity(
        this.wiki,
        this.rev,
        null,
        {
          type: 'incarnation',
          person: e.uid,
          ordinal: 1,
          slug: this.store.uniqueSlug(this.wiki, addressName(e.display_name, 1), null, 'incarnation'),
          displayName: e.display_name,
          deleted: false,
        },
        o.firstLifeUid,
      );
      this.bind(o.firstLife, 'entity', life.uid);
    }
    const lifeLevel = (property: string) =>
      property === 'name' || property === 'alias' || fieldOf(to, property)?.level === 'incarnation';
    const problems: string[] = [];
    const own = this.store.db
      .prepare<[number], FactRow>('SELECT * FROM facts WHERE subject_id = ? AND deleted = 0 ORDER BY id')
      .all(e.id);
    const moves: { id: number; state: FactState }[] = [];
    for (const f of own) {
      const target = f.property === 'name' ? 'name' : (o.fields?.[f.property] ?? f.property);
      const toLife = life !== null && lifeLevel(target);
      const state = {
        ...this.store.factState(f),
        property: target,
        ...(toLife ? { subject: life!.uid } : {}),
      };
      const why = this.store.fieldProblem(this.wiki, toLife ? life! : after, state);
      if (why) problems.push(`its ${f.property} fact ${f.uid}: ${why}`);
      else if (target !== f.property || toLife) moves.push({ id: f.id, state });
    }
    const incoming = this.store.db
      .prepare<[number], FactRow>('SELECT * FROM facts WHERE value_entity = ? AND deleted = 0 ORDER BY id')
      .all(e.id);
    for (const f of incoming) {
      const subject = this.store.entity(f.subject_id);
      const why = this.store.fieldProblem(this.wiki, subject, this.store.factState(f));
      if (why) problems.push(`${subject.display_name}'s ${f.property} fact ${f.uid} points at it: ${why}`);
    }
    if (problems.length) {
      const fields = to.fields.map((x) => x.key).join(', ');
      throw new WikiError(
        'INVALID',
        `${said} cannot become a ${to.label} as it is: ${problems.slice(0, 8).join('; ')}${problems.length > 8 ? `; and ${problems.length - 8} more` : ''}. Move a fact to another field with fields: {old: new} (a ${to.label}’s fields: name, ${fields}), or retract it first. Nothing was changed.`,
      );
    }
    for (const m of moves) this.store.writeFact(this.wiki, this.rev, m.id, m.state, this.touched);
    // The person keeps one name, the one it is known by now (as a person made with its first life has).
    if (life) {
      this.fresh('fact', o.personNameUid);
      this.store.writeFact(
        this.wiki,
        this.rev,
        null,
        this.newFact(e.uid, 'name', { kind: 'text', text: e.display_name }),
        this.touched,
        o.personNameUid,
      );
    }
  }

  /** W4f (ADR 0135, FB-028): each name came after the one before it; no date is written. */
  private orderNames(entity: string, given: readonly string[], field: string) {
    const e = this.store.entity(this.u(entity));
    const who = `${e.display_name} (${e.uid})`;
    // TOOL-2: an event's dates are never put in an order: it has one.
    if (field === 'date' && e.type_key === EVENT_TYPE)
      throw new WikiError(
        'ONE_DATE',
        `${who}’s dates are not put in an order. ${ONE_DATE_ADVICE} Nothing was changed.`,
      );
    if (field !== 'name') {
      const def = this.store.typeDef(this.wiki, e.type_key);
      const f = def?.fields.find((x) => x.key === field);
      if (!f)
        throw new WikiError(
          'NOT_A_FIELD',
          `“${field}” is not a field of ${who}’s type ${e.type_key}${def?.incarnations ? ' (a life-level field is ordered on the life)' : ''}.`,
        );
      if (!(f.single ?? SINGLE_VALUED.has(field)))
        throw new WikiError(
          'INVALID',
          `${field} holds many values at once: only a one-at-a-time field has an order. Date its facts instead.`,
        );
    }
    const rows = fieldRows(this.db, e.id, field);
    const all = this.db
      .prepare<[number], { uid: string; value_text: string | null; role: string | null }>(
        "SELECT uid, value_text, role FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0",
      )
      .all(e.id);
    const names = namesGiven(rows, all, given, who, field);
    const listed = new Set(names.map((n) => n.uid));
    const role = new Map<number, string | null>();
    // The first keeps what it came after, unless that is one of the names now put after it.
    const firstAfter = afterOf(names[0]!.role);
    if (firstAfter && listed.has(firstAfter)) role.set(names[0]!.id, null);
    names.forEach((n, i) => {
      if (i > 0) role.set(n.id, `${AFTER}${names[i - 1]!.uid}`);
    });
    const next = rows.map((r) => (role.has(r.id) ? { ...r, role: role.get(r.id)! } : r));
    const say = describer(this.store, this.wiki);
    const when = (r: NameRow) => {
      const a = r.start_date ? say.date(JSON.parse(r.start_date) as DateSpec) : null;
      const b = r.end_date ? say.date(JSON.parse(r.end_date) as DateSpec) : null;
      return a && b ? `${a} to ${b}` : a ? `from ${a}` : b ? `until ${b}` : '';
    };
    const problems = orderProblems(next, (r) => (datedName(r) ? when(r) : ''));
    if (problems.length)
      throw new WikiError(
        'ORDER_CONTRADICTS',
        `The order of ${who}’s ${field === 'name' ? 'names' : field} is refused: ${problems.join('; ')}. Give the ${field === 'name' ? 'names' : 'values'} in an order their dates allow, or correct the dates first. Nothing was changed.`,
      );
    for (const r of rows) {
      if (!role.has(r.id) || (r.role ?? null) === role.get(r.id)) continue;
      const f = this.store.fact(r.id);
      this.store.writeFact(
        this.wiki,
        this.rev,
        r.id,
        { ...this.store.factState(f), role: role.get(r.id)! },
        this.touched,
      );
    }
  }

  /** FB-076: date the one existing undated name in place, keeping its sources and incoming references. */
  private undatedName(entity: string, name: string) {
    const same = fieldRows(this.db, this.store.entity(entity).id, 'name').filter(
      (r) => r.value_text === name && !r.end_date && !datedName(r),
    );
    return same.length === 1 ? same[0] : undefined;
  }

  /**
   * FB-133: a name that was never an in-world name (an imported page title, a typo) is corrected where it stands: the
   * current name fact takes the new words, keeping its uid, dates, nameKind (unless one is given), sources and history.
   * Nothing is ended or added, so the old words become neither a former name nor an alias. Revert restores the value.
   */
  private correctName(
    entity: string,
    name: string,
    start: DateSpec | undefined,
    retrospective: boolean,
    nameKind?: NameKind,
  ) {
    const e = this.store.entity(this.u(entity));
    if (e.deleted || e.wiki_id !== this.wiki)
      throw new WikiError('NOT_FOUND', 'No such entity in this wiki.');
    if (start || retrospective)
      throw new WikiError(
        'INVALID',
        'A correction changes the current name in place: it takes no from (start) and is not retrospective. A real change of name is a rename from a date, without correction.',
      );
    if (e.type_key === IMAGE_TYPE)
      throw new WikiError(
        'INVALID',
        'An image’s title is undated already: retitle it without correction (the old title becomes an alias).',
      );
    name = this.dashes.text(name, 'names', `name of ${e.uid}`);
    const current = this.store.currentNameFact(e.id);
    if (!current)
      throw new WikiError(
        'INVALID',
        `${e.display_name} has no name fact to correct: give it a name with wiki_set_facts.`,
      );
    if (current.text === name && !nameKind)
      throw new WikiError(
        'INVALID',
        `${e.display_name}’s current name is already “${name}”: nothing would change.`,
      );
    const f = this.store.fact(current.id);
    this.store.writeFact(
      this.wiki,
      this.rev,
      f.id,
      {
        ...this.store.factState(f),
        value: { kind: 'text', text: name },
        ...(nameKind ? { nameKind } : {}),
      },
      this.touched,
    );
    // TOOL-3: a correction corrects the same words on the person's current life (or a current life's person) too.
    const along = current.text !== name ? this.alongside(e, null) : null;
    if (!along) return;
    const o = along.other;
    const label = along.how === 'life' ? this.lifeLabel(o) : `${o.display_name} (${o.uid})`;
    const person = along.how === 'life' ? e : o;
    const life = along.how === 'life' ? o : e;
    const theirs = this.store.currentNameFact(o.id);
    if (!theirs) return;
    if (theirs.text !== current.text) {
      this.noteLifeName(
        person,
        life,
        `${label} keeps its own name “${theirs.text}”: only ${e.display_name} is corrected.`,
      );
      return;
    }
    const g = this.store.fact(theirs.id);
    this.store.writeFact(
      this.wiki,
      this.rev,
      g.id,
      {
        ...this.store.factState(g),
        value: { kind: 'text', text: name },
        ...(nameKind ? { nameKind } : {}),
      },
      this.touched,
    );
    this.noteLifeName(
      person,
      life,
      `${label} is corrected too: “${current.text}” becomes “${name}” on it as well.`,
    );
  }

  private renameEntity(
    entity: string,
    name: string,
    start: DateSpec | undefined,
    retrospective = false,
    nameKind?: NameKind,
  ) {
    const e = this.store.entity(this.u(entity));
    name = this.dashes.text(name, e.type_key === IMAGE_TYPE ? 'images' : 'names', `name of ${e.uid}`);
    if (e.type_key === IMAGE_TYPE) {
      if (nameKind) throw new WikiError('INVALID', 'An image title has no nameKind.');
      return this.retitleImage(e, name);
    }
    // FB-144: an event's title is retitled in place, undated (a retrospective name keeps its date: it is not a title).
    if (e.type_key === EVENT_TYPE && !retrospective) {
      if (start) throw new WikiError('INVALID', EVENT_TITLE_UNDATED);
      if (nameKind) throw new WikiError('INVALID', 'An event’s title has no nameKind.');
      return this.retitleEvent(e, name);
    }
    const classification = nameKind ? { nameKind } : {};
    if (!start)
      throw new WikiError(
        'INVALID',
        `${e.display_name}’s new name needs start: when it begins, in the world’s calendar.`,
      );
    const when = this.date(start)!;
    if (retrospective) {
      // TOOL-3: a retrospective name goes on the person (or the life) only: it was never a name lived under.
      this.store.writeFact(
        this.wiki,
        this.rev,
        null,
        {
          ...this.newFact(e.uid, 'name', { kind: 'text', text: name }, when),
          ...classification,
          role: RETROSPECTIVE,
        },
        this.touched,
      );
      return;
    }
    const same = this.undatedName(e.uid, name);
    if (same) {
      this.setFact({ op: 'set_fact', fact: same.uid, start: when, ...classification });
      return;
    }
    // TOOL-3: a name it already holds from that very date (the other half of a rename earlier in the same revision,
    // the person and the life each renamed) is not given twice, and ends nothing.
    const q = this.whenRange(when);
    if (
      q &&
      fieldRows(this.db, e.id, 'name').some(
        (r) =>
          r.value_text === name && r.start_lo === q.lo && r.start_hi === q.hi && r.role !== RETROSPECTIVE,
      )
    )
      return;
    const open = this.db
      .prepare<[number, number], { id: number }>(
        `SELECT id FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 AND end_hi = ?
            AND ifnull(role, '') NOT IN ('alias', '${RETROSPECTIVE}')`,
      )
      .all(e.id, POS_MAX);
    const ended = this.endNames(
      open.map((r) => r.id),
      when,
    );
    this.store.writeFact(
      this.wiki,
      this.rev,
      null,
      { ...this.newFact(e.uid, 'name', { kind: 'text', text: name }, when), ...classification },
      this.touched,
    );
    // TOOL-3: the person's name and the name of the life it is borne in change together (and the other way).
    const along = this.alongside(e, when);
    if (along) this.renameAlong(e, along, ended, name, when, classification);
  }

  /**
   * The name in use ends where the new one begins; nothing earlier is rewritten (design 1C). W4i (ADR 0150, the
   * owner's decision of 17 December 2026): a name is one at a time and a period includes its end day, so a new name
   * from an exact day ends the old one the day before (a name begun that same day keeps the new one's start). Returns
   * the words of the names it ended.
   */
  private endNames(ids: readonly number[], when: DateSpec): Set<string> {
    const cal = this.store.calendar(this.wiki);
    const first = when.kind === 'exact' ? cal.dayRange(when.year, when.month, when.day).lo : null;
    const dayBefore = first === null ? null : cal.dayAt(first - 1);
    const dayBeforeEnds = first ?? 0;
    const words = new Set<string>();
    for (const id of ids) {
      const f = this.store.fact(id);
      const end = dayBefore && f.start_hi <= dayBeforeEnds ? dayBefore : when;
      this.store.writeFact(this.wiki, this.rev, id, { ...this.store.factState(f), end }, this.touched);
      if (f.value_text !== null) words.add(f.value_text);
    }
    return words;
  }

  /** TOOL-3: a date's range in the world's calendar, or null when it cannot be placed. */
  private whenRange(when: DateSpec): { lo: number; hi: number } | null {
    try {
      return rangeOf(this.store.calendar(this.wiki), when, (uid) => {
        try {
          return this.store.eventRange(this.store.entity(uid).id);
        } catch {
          return null;
        }
      });
    } catch {
      return null;
    }
  }

  /** TOOL-3: how a life is called in an answer: its person's name and its number, with its uid. */
  private lifeLabel(life: EntityRow): string {
    const person = life.person_id !== null ? this.store.entity(life.person_id) : null;
    return `${person ? `${person.display_name}’s life` : 'the life'}${life.ordinal !== null ? ` ${life.ordinal}` : ''} (${life.uid})`;
  }

  /** TOOL-3: a person's lives, earliest first. */
  private livesOf(person: EntityRow): EntityRow[] {
    return this.db
      .prepare<[number], { id: number }>(
        'SELECT id FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal, id',
      )
      .all(person.id)
      .map((r) => this.store.entity(r.id));
  }

  /**
   * TOOL-3: the entity whose name changes with this one's: for a person, the one life certainly in force at the date
   * (none, said in the answer, when no life certainly is or more than one could be); for a life, its person, when the
   * life is the person's current (latest) one and in force at the date. With no date (a correction), the current life.
   * Null for any other entity.
   */
  private alongside(
    e: EntityRow,
    when: DateSpec | null,
  ): { other: EntityRow; how: 'life' | 'person' } | null {
    if (e.person_id !== null) {
      const person = this.store.entity(e.person_id);
      const lives = this.livesOf(person);
      if (lives[lives.length - 1]?.id !== e.id) {
        this.noteLifeName(
          person,
          e,
          `${this.lifeLabel(e)} is not ${person.display_name}’s current life: ${person.display_name} keeps its name.`,
        );
        return null;
      }
      if (when !== null) {
        const inForce = this.lifeInForce(person, lives, when);
        if (inForce.life?.id !== e.id) {
          this.noteLifeName(
            person,
            e,
            `${this.lifeLabel(e)} is not certainly in force then: ${person.display_name} keeps its name.`,
          );
          return null;
        }
      }
      return { other: person, how: 'person' };
    }
    if (this.store.typeDef(this.wiki, e.type_key)?.incarnations !== true) return null;
    const lives = this.livesOf(e);
    if (!lives.length) return null;
    if (when === null) return { other: lives[lives.length - 1]!, how: 'life' };
    const inForce = this.lifeInForce(e, lives, when);
    if (!inForce.life) {
      this.noteLifeName(e, null, inForce.why);
      return null;
    }
    return { other: inForce.life, how: 'life' };
  }

  /** TOOL-3: the one life of a person certainly in force at a date, or why there is none. */
  private lifeInForce(
    person: EntityRow,
    lives: readonly EntityRow[],
    when: DateSpec,
  ): { life: EntityRow; why?: undefined } | { life?: undefined; why: string } {
    const who = person.display_name;
    const q = this.whenRange(when);
    if (!q) return { why: `The date could not be placed, so only ${who} is renamed.` };
    const spans = new LifeSpans(this.store, this.wiki);
    const could: EntityRow[] = [];
    const certain: EntityRow[] = [];
    lives.forEach((life, i) => {
      const only = lives.length === 1;
      const ex = spans.existence(life.id);
      if (!ex) {
        could.push(life);
        if (only) certain.push(life);
        return;
      }
      const j = LifeSpans.judge(q, ex);
      if (j?.truth === 'false') return;
      could.push(life);
      if (j) return;
      const begun = ex.begin ? ex.begin.range.hi <= q.lo : only;
      const notEnded = ex.end ? q.hi <= ex.end.range.lo : only || i === lives.length - 1;
      if (begun && notEnded) certain.push(life);
    });
    if (could.length > 1)
      return {
        why: `More than one of ${who}’s lives could be in force then (${could.map((l) => this.lifeLabel(l)).join(', ')}), so only ${who} is renamed. Rename the life it was borne in as well, if it bore the name.`,
      };
    if (certain.length !== 1)
      return {
        why: `No life of ${who} is certainly in force then, so only ${who} is renamed. Rename the life it was borne in as well, if it bore the name.`,
      };
    return { life: certain[0]! };
  }

  /**
   * TOOL-3: the other entity's open name follows only where it is the very name that ended on this one: its open names
   * (retrospective ones aside) must be among the names that ended, or already the new name, which is never added twice
   * (an open alias of the new name counts). A name of its own is left alone, and the answer says so.
   */
  private renameAlong(
    e: EntityRow,
    along: { other: EntityRow; how: 'life' | 'person' },
    ended: ReadonlySet<string>,
    name: string,
    when: DateSpec,
    classification: { nameKind?: NameKind },
  ) {
    const o = along.other;
    const label = along.how === 'life' ? this.lifeLabel(o) : `${o.display_name} (${o.uid})`;
    const person = along.how === 'life' ? e : o;
    const life = along.how === 'life' ? o : e;
    const open = this.db
      .prepare<[number, number], { id: number; text: string | null; property: string; role: string | null }>(
        `SELECT id, value_text AS text, property, role FROM facts
          WHERE subject_id = ? AND property IN ('name', 'alias') AND deleted = 0 AND end_hi = ?
            AND (role IS NULL OR role != '${RETROSPECTIVE}')`,
      )
      .all(o.id, POS_MAX);
    // WRITE-5 (ADR 0150): aliases run alongside the name in use, so only the name lived under ends.
    const names = open.filter((r) => r.property === 'name' && r.role !== 'alias');
    if (!ended.size || !names.length) return;
    const own = names.filter((r) => r.text === null || (!ended.has(r.text) && r.text !== name));
    if (own.length) {
      this.noteLifeName(
        person,
        life,
        `${label} keeps its own name ${own.map((r) => `“${r.text ?? ''}”`).join(', ')}: only ${e.display_name} is renamed.`,
      );
      return;
    }
    const toEnd = names.filter((r) => r.text !== name);
    const has = open.some((r) => r.text === name);
    if (!toEnd.length) {
      this.noteLifeName(person, life, `${label} already bears “${name}”: nothing is added to it.`);
      return;
    }
    const was = this.endNames(
      toEnd.map((r) => r.id),
      when,
    );
    if (!has)
      this.store.writeFact(
        this.wiki,
        this.rev,
        null,
        { ...this.newFact(o.uid, 'name', { kind: 'text', text: name }, when), ...classification },
        this.touched,
      );
    this.noteLifeName(
      person,
      life,
      `${label} is renamed too, in the same revision: ${[...was].map((t) => `“${t}”`).join(', ')} ends there${has ? ` and “${name}”, already on it, is not added again` : ` and “${name}” begins`}.`,
    );
  }

  /** TOOL-3: what a rename did, or did not do, to the life a person's name is borne in (or a life's person). */
  readonly lifeNames: LifeName[] = [];

  private noteLifeName(person: EntityRow, life: EntityRow | null, words: string) {
    this.lifeNames.push({ person: person.uid, ...(life ? { life: life.uid } : {}), words });
  }

  /**
   * W4g.2 (ADR 0138, 2g): see `convert_field` (src/wiki/type-changes.ts, src/wiki/convert-field.ts). The type changes
   * first, then every fact of the field takes its entity in place (its uid, dates, status, sources and point kept).
   */
  private convertField(o: Extract<Op, { op: 'convert_field' }>): void {
    // DASH-8 (#330): refused once the type has changed since the version the change names.
    checkTypeVersion(this.store, this.wiki, this.rev, o);
    checkTypesExist(this.store, this.wiki, o.types);
    const f = convertibleField(this.store, this.wiki, o.type, o.field);
    const facts = factsToConvert(this.store, this.wiki, o.type, f);
    const values = [...new Set(facts.map((x) => x.value))];
    const mapped = new Map<string, string>();
    for (const m of o.map ?? []) {
      if (!values.includes(m.value))
        throw new WikiError(
          'INVALID',
          `“${m.value}” is not a value of ${o.type}.${o.field} (its values: ${values.map((v) => `“${v}”`).join(', ') || 'none'}).`,
        );
      if (mapped.has(m.value)) throw new WikiError('INVALID', `“${m.value}” is mapped twice.`);
      if ((m.entity === undefined) === (m.stub === undefined))
        throw new WikiError('INVALID', `“${m.value}”: give exactly one of entity or stub (a type).`);
      if (m.entity !== undefined) {
        const e = this.store.entity(this.u(m.entity));
        if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${m.entity}.`);
        if (!o.types.includes(e.type_key))
          throw new WikiError(
            'INVALID',
            `“${m.value}” → ${e.display_name} (${e.uid}), a ${e.type_key}: the field will name ${o.types.join(' or ')}.`,
          );
        mapped.set(m.value, e.uid);
      } else {
        if (!o.types.includes(m.stub!))
          throw new WikiError(
            'INVALID',
            `“${m.value}”: a stub is a ${o.types.join(' or ')}, not a ${m.stub}.`,
          );
        const uid = this.store.uid('e');
        this.createEntity({
          op: 'create_entity',
          type: m.stub!,
          name: m.name ?? m.value,
          uid,
          ...(m.distinct ? { distinct: true } : {}),
        });
        mapped.set(m.value, uid);
      }
    }
    const unmapped = values.filter((v) => !mapped.has(v));
    if (unmapped.length) {
      const count = (v: string) => facts.filter((x) => x.value === v).length;
      throw new WikiError(
        'INVALID',
        `Not converted: ${unmapped.length} value${unmapped.length === 1 ? '' : 's'} of ${o.type}.${o.field} ${unmapped.length === 1 ? 'is' : 'are'} not mapped: ${unmapped
          .slice(0, 30)
          .map((v) => `“${v}” (${count(v)})`)
          .join(
            ', ',
          )}${unmapped.length > 30 ? ', …' : ''}. Map each to an entity (entity) or to a stub to create (stub: its type); the preview proposes the entity for each value it can match.`,
        { unmapped },
      );
    }
    const def = this.store.typeDef(this.wiki, o.type)!;
    const { values: _v, ...rest } = f;
    const next: FieldDef = { ...rest, value: 'entity', entityTypes: [...o.types] };
    // FB-145: the type's pages are enriched again only when whoever converts it asks.
    const again = o.enrichAgain === true;
    writeType(
      this.store,
      this.wiki,
      this.rev,
      o.type,
      { ...def, fields: def.fields.map((x) => (x.key === f.key ? next : x)) },
      again,
    );
    if (f.level === 'incarnation' && o.type !== 'incarnation') {
      const inc = this.store.typeDef(this.wiki, 'incarnation');
      if (inc?.fields.some((x) => x.key === f.key))
        writeType(
          this.store,
          this.wiki,
          this.rev,
          'incarnation',
          { ...inc, fields: inc.fields.map((x) => (x.key === f.key ? next : x)) },
          again,
        );
    }
    for (const x of facts) {
      const row = this.store.fact(x.id);
      this.store.writeFact(
        this.wiki,
        this.rev,
        x.id,
        { ...this.store.factState(row), value: { kind: 'entity', entity: mapped.get(x.value)! } },
        this.touched,
      );
    }
  }

  /** W4g.2 (ADR 0138, FB-056): see the `order_lives` operation. */
  /** R2.1 (ADR 0152, part 3): an entity's documents in the order given (manual), or back in automatic order. */
  private orderDocuments(entity: string, documents: readonly string[] | null): void {
    const e = this.store.entity(this.u(entity));
    if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${entity}.`);
    const now = this.db
      .prepare<[number], DocumentRow>(
        "SELECT * FROM documents WHERE entity_id = ? AND deleted = 0 AND kind = 'entity' ORDER BY id",
      )
      .all(e.id);
    if (documents === null) {
      const placed = now.filter((d) => d.position !== null);
      if (!placed.length)
        throw new WikiError(
          'INVALID',
          `${e.display_name}’s documents are already in automatic order: nothing would change.`,
        );
      for (const d of placed) {
        const { position: _p, ...rest } = this.store.documentState(d);
        void _p;
        this.store.writeDocument(this.wiki, this.rev, d.id, rest);
      }
      return;
    }
    const listed = inDocumentOrder(now)
      .map((d) => `“${d.name}” ${d.uid}`)
      .join(', ');
    const given = documents.map((r) => this.store.document(this.u(r)));
    const seen = new Set<number>();
    for (const d of given) {
      if (d.entity_id !== e.id || d.deleted)
        throw new WikiError(
          'INVALID',
          `“${d.name}” (${d.uid}) is not a document of ${e.display_name} (its documents: ${listed}).`,
        );
      if (seen.has(d.id)) throw new WikiError('INVALID', `“${d.name}” (${d.uid}) is named twice.`);
      seen.add(d.id);
    }
    if (given.length !== now.length)
      throw new WikiError(
        'INVALID',
        `Name every document of ${e.display_name} once, in the order wanted (${now.length}: ${listed}); ${given.length} given.`,
      );
    if (given.every((d, i) => d.position === i + 1))
      throw new WikiError(
        'INVALID',
        `${e.display_name}’s documents are already in that order: nothing would change.`,
      );
    for (const [i, d] of given.entries()) {
      if (d.position === i + 1) continue;
      this.store.writeDocument(this.wiki, this.rev, d.id, {
        ...this.store.documentState(d),
        position: i + 1,
      });
    }
  }

  /**
   * R2.1 (ADR 0152, part 3): where a document arriving on an entity goes: at the end, when the entity's order is the
   * owner's; with no position (automatic order) otherwise.
   */
  /** R2.2 (ADR 0152): an entity's live description document, if it has one. */
  private descriptionOf(entityId: number): DocumentRow | undefined {
    return this.db
      .prepare<[number], DocumentRow>(
        "SELECT * FROM documents WHERE entity_id = ? AND kind = 'description' AND deleted = 0",
      )
      .get(entityId);
  }

  /** R2.2: retires an entity's description (its references lifted, as any document retired), if it has one. */
  private retireDescriptionOf(entityId: number): void {
    const d = this.descriptionOf(entityId);
    if (d) this.retireDocument({ op: 'retire_document', document: d.uid });
  }

  private arrivingPosition(entityId: number, except = -1): { position?: number } {
    const r = this.db
      .prepare<[number, number], { n: number; top: number | null }>(
        "SELECT COUNT(position) AS n, MAX(position) AS top FROM documents WHERE entity_id = ? AND deleted = 0 AND kind = 'entity' AND id <> ?",
      )
      .get(entityId, except);
    return r && r.n > 0 ? { position: (r.top ?? 0) + 1 } : {};
  }

  /**
   * TOOL-2 (finding T-6): an order of lives that their dates certainly contradict is refused: a life put later that
   * certainly ended before an earlier one began. Uncertain or missing dates refuse nothing (an unresolved birth or
   * death, a death undone later, a date not yet placed).
   */
  private refuseLivesOutOfOrder(p: EntityRow, given: readonly EntityRow[]): void {
    const at = this.db.prepare<[number, string], FactRow>(
      "SELECT * FROM facts WHERE subject_id = ? AND property = ? AND deleted = 0 AND status <> 'unresolved' AND value_kind = 'date' ORDER BY id",
    );
    const say = describer(this.store, this.wiki);
    const words = (f: FactRow) => {
      try {
        return f.value_date ? say.date(JSON.parse(f.value_date) as DateSpec) : 'a date';
      } catch {
        return 'a date';
      }
    };
    const span = given.map((e) => {
      const born = at.all(e.id, 'born');
      const died = at.all(e.id, 'died').filter((f) => f.end_date === null);
      // With more than one birth or death recorded, the earliest birth and the latest death bound the life.
      const began = born.filter((f) => f.value_lo !== null).sort((a, b) => a.value_lo! - b.value_lo!)[0];
      const ended = died.filter((f) => f.value_hi !== null).sort((a, b) => b.value_hi! - a.value_hi!)[0];
      return {
        e,
        began: born.length && born.every((f) => f.value_lo !== null) ? began : undefined,
        ended: died.length && died.every((f) => f.value_hi !== null) ? ended : undefined,
      };
    });
    const problems: string[] = [];
    span.forEach((later, j) => {
      if (!later.ended) return;
      for (const earlier of span.slice(0, j)) {
        // A date is a half-open range of moments: a death ending as the birth begins is certainly before it.
        if (!earlier.began || later.ended.value_hi! > earlier.began.value_lo!) continue;
        problems.push(
          `${later.e.display_name} (${later.e.uid}) is put after ${earlier.e.display_name} (${earlier.e.uid}), but died ${words(later.ended)}, before ${earlier.e.display_name} was born ${words(earlier.began)}`,
        );
      }
    });
    if (problems.length)
      throw new WikiError(
        'ORDER_CONTRADICTS',
        `The order of ${p.display_name}’s lives is refused: ${problems.join('; ')}. Give the lives in an order their dates allow, or correct the dates first. Nothing was changed.`,
      );
  }

  private orderLives(person: string, lives: readonly string[]): void {
    const p = this.store.entity(this.u(person));
    if (p.wiki_id !== this.wiki || p.deleted) throw new WikiError('NOT_FOUND', `No entity ${person}.`);
    if (!this.store.typeDef(this.wiki, p.type_key)?.incarnations)
      throw new WikiError('INVALID', `${p.display_name} is a ${p.type_key}, which has no lives.`);
    const now = this.db
      .prepare<[number], { uid: string; display_name: string; ordinal: number | null }>(
        'SELECT uid, display_name, ordinal FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal, id',
      )
      .all(p.id);
    const listed = now.map((l) => `${l.display_name} ${l.uid} (life ${l.ordinal ?? '?'})`).join(', ');
    const given = lives.map((r) => this.store.entity(this.u(r)));
    const seen = new Set<number>();
    for (const e of given) {
      if (e.person_id !== p.id || e.deleted)
        throw new WikiError(
          'INVALID',
          `${e.display_name} (${e.uid}) is not a life of ${p.display_name} (its lives: ${listed}).`,
        );
      if (seen.has(e.id)) throw new WikiError('INVALID', `${e.display_name} (${e.uid}) is named twice.`);
      seen.add(e.id);
    }
    if (given.length !== now.length)
      throw new WikiError(
        'INVALID',
        `Name every life of ${p.display_name} once, earliest first (${now.length}: ${listed}); ${given.length} given.`,
      );
    if (given.every((e, i) => e.ordinal === i + 1))
      throw new WikiError(
        'INVALID',
        `${p.display_name}’s lives are already in that order: nothing would change.`,
      );
    this.refuseLivesOutOfOrder(p, given);
    for (const [i, e] of given.entries()) {
      const ordinal = i + 1;
      if (e.ordinal === ordinal) continue;
      const slug = this.store.uniqueSlug(this.wiki, addressName(e.display_name, ordinal), e.id, e.type_key);
      this.store.writeEntity(this.wiki, this.rev, e.id, { ...this.store.entityState(e), ordinal, slug });
    }
  }

  /**
   * FB-144: an event's title is a catalogue title, given by whoever recorded it, not a name anyone bore in the world.
   * Its current title fact takes the new words, its dates cleared (its uid, sources and note kept); every other lived
   * name fact (not a retrospective one, not one marked alias) becomes an undated alias in place, keeping its uid, note
   * and sources, unless its words are the title's or an alias's already (then it goes); the old title becomes an alias
   * too. Without an alias field on the type, the other names stay as they are.
   */
  private retitleEvent(e: EntityRow, title: string): void {
    const current = this.store.currentNameFact(e.id);
    const lived = this.db
      .prepare<[number], { id: number }>(
        `SELECT id FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0
            AND ifnull(role, '') NOT IN ('alias', '${RETROSPECTIVE}') ORDER BY id`,
      )
      .all(e.id)
      .map(({ id }) => this.store.fact(id));
    const keep = lived.find((f) => f.id === current?.id) ?? lived[0];
    const oldTitle = keep?.value_text ?? null;
    if (keep)
      this.store.writeFact(
        this.wiki,
        this.rev,
        keep.id,
        { ...this.store.factState(keep), value: { kind: 'text', text: title }, start: null, end: null },
        this.touched,
      );
    else
      this.store.writeFact(
        this.wiki,
        this.rev,
        null,
        this.newFact(e.uid, 'name', { kind: 'text', text: title }),
        this.touched,
      );
    const def = this.store.typeDef(this.wiki, e.type_key);
    if (!def?.fields.some((f) => f.key === 'alias')) return;
    const aliases = new Set(
      this.db
        .prepare<[number], { t: string }>(
          "SELECT value_text AS t FROM facts WHERE subject_id = ? AND property = 'alias' AND deleted = 0",
        )
        .all(e.id)
        .map((r) => r.t),
    );
    aliases.add(title);
    for (const f of lived) {
      if (f.id === keep?.id) continue;
      const words = f.value_text ?? '';
      const { nameKind: _k, ...state } = this.store.factState(f);
      void _k;
      if (!words || aliases.has(words)) {
        this.store.writeFact(this.wiki, this.rev, f.id, { ...state, deleted: true }, this.touched);
        continue;
      }
      aliases.add(words);
      this.store.writeFact(
        this.wiki,
        this.rev,
        f.id,
        { ...state, property: 'alias', role: null, start: null, end: null },
        this.touched,
      );
    }
    if (oldTitle && !aliases.has(oldTitle))
      this.store.writeFact(
        this.wiki,
        this.rev,
        null,
        this.newFact(e.uid, 'alias', { kind: 'text', text: oldTitle }),
        this.touched,
      );
  }

  /**
   * W4g.2 (ADR 0138, FB-055): an image's name is a catalogue title, not a name lived under: a new title is undated and
   * makes no name history. Its name fact takes the new title (its dates cleared); any other name fact goes; each old
   * title becomes an undated alias (where the type has aliases), so it still finds the image.
   */
  private retitleImage(e: EntityRow, title: string): void {
    this.titled.add(e.id);
    const names = this.db
      .prepare<[number], { id: number }>(
        "SELECT id FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 ORDER BY id",
      )
      .all(e.id)
      .map(({ id }) => this.store.fact(id));
    const old = [...new Set(names.map((f) => f.value_text ?? '').filter((t) => t && t !== title))];
    const [keep, ...rest] = names;
    if (keep)
      this.store.writeFact(
        this.wiki,
        this.rev,
        keep.id,
        { ...this.store.factState(keep), value: { kind: 'text', text: title }, start: null, end: null },
        this.touched,
      );
    else
      this.store.writeFact(
        this.wiki,
        this.rev,
        null,
        this.newFact(e.uid, 'name', { kind: 'text', text: title }),
        this.touched,
      );
    for (const f of rest)
      this.store.writeFact(
        this.wiki,
        this.rev,
        f.id,
        { ...this.store.factState(f), deleted: true },
        this.touched,
      );
    const def = this.store.typeDef(this.wiki, e.type_key);
    if (!def?.fields.some((f) => f.key === 'alias')) return;
    const aliases = new Set(
      this.db
        .prepare<[number], { t: string }>(
          "SELECT value_text AS t FROM facts WHERE subject_id = ? AND property = 'alias' AND deleted = 0",
        )
        .all(e.id)
        .map((r) => r.t),
    );
    for (const t of old)
      if (!aliases.has(t))
        this.store.writeFact(
          this.wiki,
          this.rev,
          null,
          this.newFact(e.uid, 'alias', { kind: 'text', text: t }),
          this.touched,
        );
  }

  /**
   * W3b (ADR 0114; W3 part 8): a new entity's name may not be a near-duplicate of an existing one unless the operation
   * says it is a different entity (`distinct: true`): the same name once case, diacritics, hyphens, “al-” and spacing
   * are ignored (any type), or within a small edit distance of a name of the same type.
   */
  private refuseNearDuplicate(name: string, type: string): void {
    const { same, near } = nearDuplicates(this.db, this.wiki, name, type);
    if (!near.length) return;
    throw new WikiError(
      'NEAR_DUPLICATE',
      `“${name}” is ${same ? 'the name of' : 'very close to'} ${near
        .map(
          (n) =>
            `${n.name} (${n.uid}, ${n.type}${n.written !== n.name && n.written !== name ? `, also called “${n.written}”` : ''})`,
        )
        .join(
          ', ',
        )}. If it is the same, use the existing entity; if it is a different one, create it with distinct: true.`,
      { existing: near },
    );
  }

  private checkExternalPoints(id: number) {
    const other = this.store.externalPoints([id]);
    if (other.length)
      throw new WikiError(
        'IN_USE',
        `Unresolved points link this entity to another entity (${other.join(', ')}). Check those references before deleting it.`,
        { references: { 'unresolved points': other.length } },
      );
  }

  private withdrawOwnPoints(entity: number) {
    for (const p of this.db
      .prepare<[number], { id: number; uid: string; text: string; state: string }>(
        "SELECT id, uid, text, state FROM points WHERE entity_id = ? AND state <> 'withdrawn' ORDER BY id",
      )
      .all(entity))
      this.side(
        {
          sql: "UPDATE points SET state = 'withdrawn' WHERE id = ?",
          params: [p.id],
          withdrawnPoint: { uid: p.uid, text: p.text },
        },
        { sql: 'UPDATE points SET state = ? WHERE id = ?', params: [p.state, p.id] },
      );
  }

  /**
   * W3b amendment: deletes an entity with no documents and nothing referring to it (with a redirect, mergeEntities'
   * `redirect` mode re-points what refers to it instead). Its own facts are retracted; its tags and its own links go,
   * each recorded with its undoing.
   */
  private deleteEntity(entity: string) {
    const e = this.store.entity(this.u(entity));
    if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${e.uid}.`);
    this.checkExternalPoints(e.id);
    // R2.2 (ADR 0152): its description goes with it (retired: Revert brings it back).
    this.retireDescriptionOf(e.id);
    // WRITE-2: what sits on it, from the one list a revert and the integrity check read too.
    const h = pageHoldings(this.db, e.id);
    const docs = h.documents.filter((d) => d.kind === 'entity').sort((a, b) => (a.name < b.name ? -1 : 1));
    if (docs.length)
      throw new WikiError(
        'IN_USE',
        `${e.display_name} still has ${docs.length} document${docs.length === 1 ? '' : 's'} (${docs.map((d) => d.name).join(', ')}): rehome or fold them first.`,
      );
    const questions = h.questions;
    const users: [string, number][] = [
      ['mentions and facts', h.refs.length],
      ['facts naming it', h.naming.length],
      ['links to it', h.linksTo.length],
      ['questions', questions.length],
      ['rulings', h.rulings.length],
      ['incarnations', h.lives.length],
    ];
    const inUse = users.filter(([, n]) => n > 0);
    if (inUse.length)
      throw new WikiError(
        'IN_USE',
        `${e.display_name} is still referred to (${inUse.map(([k, n]) => (k === 'questions' ? `${n} open question${n === 1 ? '' : 's'} (${questions.map((q) => q.uid).join(', ')})` : `${n} ${k}`)).join(', ')}): give a redirect (the entity they should lead to), or check wiki_impact and change them first.`,
        { references: Object.fromEntries(inUse) },
      );
    for (const id of h.facts) {
      const f = this.store.fact(id);
      this.store.writeFact(
        this.wiki,
        this.rev,
        id,
        { ...this.store.factState(f), deleted: true },
        this.touched,
      );
    }
    this.withdrawOwnPoints(e.id);
    this.dropRows('tags', 'entity_id', e.id);
    this.dropRows('links', 'from_entity', e.id);
    // WRITE-2: its list entries go with it, as its tags do (Revert puts them back).
    this.dropFromLists(e);
    this.updateMapPlaces(e);
    this.store.writeEntity(this.wiki, this.rev, e.id, { ...this.store.entityState(e), deleted: true });
  }

  /** WRITE-2: takes an entity out of every list it is an entry of (a collection change, reverted with the revision). */
  private dropFromLists(e: EntityRow): void {
    for (const c of this.db
      .prepare<[number, string], CollectionRow>(
        "SELECT * FROM collections WHERE wiki_id = ? AND deleted = 0 AND kind = 'list' AND items LIKE ?",
      )
      .all(this.wiki, `%${e.uid}%`)) {
      const st = stateOf(c);
      const items = st.items.filter((i) => i.entity !== e.uid);
      if (items.length !== st.items.length)
        writeCollection(this.store, this.wiki, this.rev, c.id, { ...st, items });
    }
  }

  /**
   * FB-140 (ADR 0162): an image is deleted through the bin (wiki_delete with images, or the Gallery's Delete for good),
   * never by delete_entity, which would leave its file for ever. Only the bridge's own pass for an image a restored
   * older database still held after it was deleted for good (src/wiki/images/bin.ts, reconcileDeleted) deletes one so.
   */
  private refuseImageDelete(ref: string): void {
    const e = this.store.entity(this.u(ref));
    if (e.type_key !== 'image' || this.row.author === DELETED_IMAGES_AUTHOR) return;
    throw new WikiError(
      'INVALID',
      `${e.display_name} is an image: an image is deleted through the bin, not by delete_entity. Use wiki_delete with images (and the owner's own words asking for it), or Delete for good on its page. To say it is no longer canon, retire it (authority retired).`,
    );
  }

  /** FB-140 (ADR 0162): puts an image in the bin (see the operation). */
  private binImage(o: Extract<Op, { op: 'bin_image' }>): void {
    const img = this.liveImage(o.image);
    if (this.byAgent && !o.ownerWords)
      throw new WikiError(
        'OWNER_WORDS_REQUIRED',
        `Not deleted: deleting ${img.display_name} needs the owner's own words asking for it in this conversation (ownerWords).`,
      );
    const file = this.db
      .prepare<[number], { sha: string; bytes: number | null }>(
        'SELECT i.file_sha256 AS sha, f.bytes FROM images i LEFT JOIN image_files f ON f.sha256 = i.file_sha256 WHERE i.entity_id = ?',
      )
      .get(img.id);
    if (!file)
      throw new WikiError(
        'INVALID',
        `${img.display_name} holds no file: there is nothing to delete for good.`,
      );
    const uses =
      imageUses(this.db, this.wiki, [{ id: img.id, uid: img.uid, sha: file.sha }]).get(img.id) ?? [];
    const bases = uses.filter((u) => u.kind === 'map_base');
    if (bases.length)
      throw new WikiError(
        'IN_USE',
        `${img.display_name} is the base image of ${bases.map((b) => `the map ${b.entity?.name ?? b.item}`).join(' and ')}: give the map another image first.`,
        { maps: bases.map((b) => b.item) },
      );
    // 1. Its image blocks, in every document (a caption or a paragraph beside it stays as it is).
    for (const h of this.db
      .prepare<[string, number, string, number], { id: number }>(
        `SELECT b.id FROM blocks b JOIN documents d ON d.id = b.document_id
          WHERE json_extract(b.content, '$.type') = 'image' AND json_extract(b.content, '$.image') = ?
            AND b.deleted = 0 AND d.wiki_id = ?
         UNION
         SELECT b.id FROM blocks b JOIN documents d ON d.id = b.document_id
          WHERE json_extract(b.content, '$.type') = 'image' AND json_extract(b.content, '$.file') = ?
            AND b.deleted = 0 AND d.wiki_id = ?`,
      )
      .all(img.uid, this.wiki, file.sha, this.wiki)) {
      const b = this.store.block(h.id);
      this.store.writeBlock(this.wiki, this.rev, b.id, { ...this.store.blockState(b), deleted: true });
    }
    // 2. Links between images, and notes pinned to it.
    for (const l of this.db
      .prepare<
        [number, number, number],
        { from_image: number; rel: (typeof IMAGE_LINK_RELS)[number]; to_image: number }
      >(
        'SELECT from_image, rel, to_image FROM image_links WHERE wiki_id = ? AND (from_image = ? OR to_image = ?)',
      )
      .all(this.wiki, img.id, img.id)) {
      const cur = imageLinkState(this.store, this.wiki, l.from_image, l.rel, l.to_image);
      if (!cur) continue;
      writeImageLink(this.store, this.wiki, l.from_image, l.rel, l.to_image, null);
      this.imageRecord('link', `${l.from_image}:${l.rel}:${l.to_image}`, l.from_image, cur, null);
    }
    for (const n of this.db
      .prepare<[number], { uid: string }>(
        'SELECT uid FROM image_notes WHERE image_id = ? AND deleted = 0 ORDER BY id',
      )
      .all(img.id)) {
      const cur = imageNoteState(this.store, n.uid);
      if (!cur) continue;
      const next: ImageNoteState = { ...cur.state, deleted: true };
      writeImageNote(this.store, this.wiki, n.uid, next, this.row.author);
      this.imageRecord('note', n.uid, img.id, cur.state, next);
    }
    // 3. Painted images of maps.
    for (const m of this.db
      .prepare<[number], MapRow>('SELECT * FROM maps WHERE wiki_id = ? AND deleted = 0')
      .all(this.wiki)) {
      const st = mapStateOf(m);
      const painted = st.painted.filter((p) => p.image !== img.uid);
      if (painted.length !== st.painted.length)
        writeMap(this.store, this.wiki, this.rev, m.entity_id, { ...st, painted });
    }
    // 4. Facts naming it (a main portrait), mentions, links, collections and lanes; its own facts; the entity itself.
    // Rulings that name it stay as they were made (an image's authority is often the owner's ruling).
    this.deleteEntityPlain(img.uid, { keepRulings: true });
    // 5. The bin's row: Revert marks it restored (see revert); the job deletes it for good when it is due.
    const now = this.store.now();
    const days = binDaysOf({ store: this.store });
    this.db
      .prepare(
        `INSERT INTO image_bin (uid, wiki_id, image_id, file_sha256, name, bytes, asked_by, owner_words, revision_id,
           binned_at, due_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.store.uid('bn'),
        this.wiki,
        img.id,
        file.sha,
        img.display_name,
        file.bytes ?? 0,
        this.row.author,
        o.ownerWords ?? null,
        this.rev,
        now,
        now + days * 86_400_000,
      );
  }

  /** R2.1 (ADR 0152, part 4): deletes an entity, leaving what referred to it as plain words (see the operation). */
  private deleteEntityPlain(entity: string, o: { keepRulings?: boolean } = {}): void {
    const e = this.store.entity(this.u(entity));
    if (e.wiki_id !== this.wiki || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${e.uid}.`);
    this.checkExternalPoints(e.id);
    // R2.2 (ADR 0152): its description goes with it (retired: Revert brings it back).
    this.retireDescriptionOf(e.id);
    const docs = this.db
      .prepare<[number], { name: string }>(
        "SELECT name FROM documents WHERE entity_id = ? AND deleted = 0 AND kind = 'entity' ORDER BY name",
      )
      .all(e.id);
    if (docs.length)
      throw new WikiError(
        'IN_USE',
        `${e.display_name} still has ${docs.length} document${docs.length === 1 ? '' : 's'} (${docs.map((d) => d.name).join(', ')}): retire them first, in the same revision.`,
      );
    const count = (sql: string, ...p: number[]) => this.db.prepare<number[], { n: number }>(sql).get(...p)!.n;
    const lives = count('SELECT COUNT(*) AS n FROM entities WHERE person_id = ? AND deleted = 0', e.id);
    if (lives)
      throw new WikiError(
        'IN_USE',
        `${e.display_name} still has ${lives} li${lives === 1 ? 'fe' : 'ves'}: delete them first, in the same revision.`,
      );
    const rulings = o.keepRulings
      ? 0
      : count(
          `SELECT COUNT(*) AS n FROM ruling_scope s JOIN rulings r ON r.id = s.ruling_id
            WHERE s.item_kind = 'entity' AND s.item_id = ? AND ${rulingStands(this.db)}`,
          e.id,
        );
    if (rulings)
      throw new WikiError(
        'IN_USE',
        `${rulings} ${rulings === 1 ? 'ruling names' : 'rulings name'} ${e.display_name}: send references to another entity first.`,
        { references: { rulings } },
      );
    for (const q of this.store.openQuestionsNaming([e.id])) {
      this.withdrawQuestion(q.id);
      this.side(
        {
          sql: SET_WITHDRAWAL_REASON,
          params: ['the entity was deleted', q.id],
        },
        {
          sql: "UPDATE questions SET details = json_remove(details, '$.withdrawalReason') WHERE id = ?",
          params: [q.id],
        },
      );
    }
    const retract = (id: number) => {
      const f = this.store.fact(id);
      if (f.deleted) return;
      this.store.writeFact(
        this.wiki,
        this.rev,
        id,
        { ...this.store.factState(f), deleted: true },
        this.touched,
      );
    };
    // 1. Prose: each mention of it becomes its own words, with the marks they were written in.
    const unlink = (run: Inline[]): Inline[] =>
      run.map((i) =>
        i.type === 'mention' && i.entity === e.uid
          ? { type: 'text', text: i.words, ...(i.marks?.length ? { marks: [...i.marks] } : {}) }
          : i,
      );
    for (const r of this.db
      .prepare<[number], { from_id: number }>(
        "SELECT DISTINCT from_id FROM refs WHERE from_kind = 'block' AND to_kind = 'entity' AND to_id = ? AND rel = 'mention'",
      )
      .all(e.id)) {
      const b = this.store.block(r.from_id);
      if (b.deleted) continue;
      const st = this.store.blockState(b);
      this.store.writeBlock(this.wiki, this.rev, b.id, {
        ...st,
        content: normalContent(mapRuns(st.content, unlink)),
      });
    }
    // 2. Facts naming it (other entities'): their value, their side, their dates or a reference in them. Its own facts.
    for (const { id } of this.db
      .prepare<[number, number, number, number], { id: number }>(
        // PERF-5 (issue #398): one indexed lookup each (an OR of the three walked every live fact, about 60 ms a delete).
        `SELECT DISTINCT id FROM (SELECT id FROM facts WHERE deleted = 0 AND subject_id = ?
           UNION ALL SELECT id FROM facts WHERE deleted = 0 AND value_entity = ?
           UNION ALL SELECT id FROM facts WHERE deleted = 0 AND side_entity = ?
           UNION ALL SELECT from_id AS id FROM refs WHERE from_kind = 'fact' AND to_kind = 'entity' AND to_id = ?)
         ORDER BY id`,
      )
      .all(e.id, e.id, e.id, e.id))
      retract(id);
    // 3. Links to and from it, and its tags; its own unresolved points withdrawn.
    this.dropRows('links', 'to_entity', e.id);
    this.dropRows('links', 'from_entity', e.id);
    this.dropRows('tags', 'entity_id', e.id);
    this.withdrawOwnPoints(e.id);
    // 4. Its collection entries, the timeline lanes following it, map features linked to it and maps showing it.
    this.dropFromLists(e);
    for (const t of this.db
      .prepare<[number, string], TimelineRow>(
        'SELECT * FROM timelines WHERE wiki_id = ? AND deleted = 0 AND lanes LIKE ?',
      )
      .all(this.wiki, `%${e.uid}%`)) {
      const st = timelineStateOf(t);
      const lanes = st.lanes.filter(
        (l) => !(l.kind === 'entity' && l.entity === e.uid) && !(l.kind === 'all' && l.participant === e.uid),
      );
      if (lanes.length === st.lanes.length) continue;
      writeTimeline(
        this.store,
        this.wiki,
        this.rev,
        t.id,
        lanes.length ? { ...st, lanes } : { ...st, deleted: true },
      );
    }
    for (const f of this.db
      .prepare<[number], FeatureRow>('SELECT * FROM map_features WHERE entity_id = ? AND deleted = 0')
      .all(e.id))
      writeFeature(this.store, this.wiki, this.rev, f.id, {
        ...featureStateOf(f),
        entity: null,
        meaning: null,
      });
    this.updateMapPlaces(e);
    this.store.writeEntity(this.wiki, this.rev, e.id, { ...this.store.entityState(e), deleted: true });
  }

  /** A deleted place drops out. On a merge keep the first occurrence of the surviving place. */
  private updateMapPlaces(from: EntityRow, into?: EntityRow): void {
    // Some upgrade passes run on databases predating the membership index.
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='map_places'").get())
      return;
    for (const m of this.db
      .prepare<[number], MapRow>(
        'SELECT m.* FROM maps m JOIN map_places p ON p.map_id=m.entity_id WHERE p.place_id = ? AND m.deleted = 0',
      )
      .all(from.id)) {
      const state = mapStateOf(m);
      writeMap(this.store, this.wiki, this.rev, m.entity_id, {
        ...state,
        places: [
          ...new Set(state.places.flatMap((uid) => (uid === from.uid ? (into ? [into.uid] : []) : [uid]))),
        ],
      });
    }
  }

  /** Rows without history of their own removed, each recorded with the statement that puts it back. */
  private dropRows(table: 'tags' | 'links', col: string, id: number): void {
    for (const r of this.db
      .prepare<[number], Record<string, string | number | null>>(`SELECT * FROM ${table} WHERE ${col} = ?`)
      .all(id)) {
      const cols = Object.keys(r);
      this.side(
        {
          sql: `DELETE FROM ${table} WHERE ${cols.map((c) => (r[c] === null ? `${c} IS NULL` : `${c} = ?`)).join(' AND ')}`,
          params: cols.filter((c) => r[c] !== null).map((c) => r[c]!),
        },
        {
          sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
          params: cols.map((c) => r[c]!),
        },
      );
    }
  }

  /**
   * W4g (ADR 0136, FB-044): a fact named for a change belongs to the entity named, its person or one of its lives.
   * Otherwise the change is refused, saying whose fact it is (an agent once changed another entity's canon this way).
   */
  private factOf(f: FactRow, entityRef: string, what: 'change' | 'retract' | 'move'): void {
    const named = this.store.entity(this.u(entityRef));
    const family = new Set<number>([named.id]);
    if (named.person_id !== null) family.add(named.person_id);
    for (const { id } of this.db
      .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
      .all(named.id))
      family.add(id);
    if (family.has(f.subject_id)) return;
    const owner = this.store.entity(f.subject_id);
    const whose =
      owner.person_id !== null ? ` (a life of ${this.store.entity(owner.person_id).display_name})` : '';
    throw new WikiError(
      'FACT_NOT_OF_ENTITY',
      `Not ${what === 'retract' ? 'retracted' : what === 'move' ? 'moved' : 'changed'}: fact ${f.uid} (${f.property}) is ${owner.display_name}’s (${owner.uid})${whose}, not ${named.display_name}’s (${named.uid}), its person’s or one of its lives’. Name ${owner.display_name} if that is the fact you mean; otherwise find ${named.display_name}’s own fact with wiki_entity.`,
      { fact: f.uid, owner: owner.uid, named: named.uid },
    );
  }

  private setFact(o: Extract<Op, { op: 'set_fact' }>): void {
    if (o.fact) {
      const f = this.store.fact(this.u(o.fact));
      if (f.deleted) throw new WikiError('NOT_FOUND', `Fact ${f.uid} has been retracted.`);
      if (f.property === 'date') this.noteEventDates(f.subject_id);
      if (o.of !== undefined) this.factOf(f, o.of, 'change');
      if (o.subject !== undefined) this.factOf(f, o.subject, 'move');
      if (f.property === 'participant' || o.property === 'participant') {
        this.noteParticipants(f.subject_id);
        if (o.subject !== undefined) this.noteParticipants(this.store.entity(this.u(o.subject)).id);
        this.participantsWritten.add(f.id);
      }
      const cur = this.store.factState(f);
      const { note: curNote, side: curSide, nameKind: curKind, ...rest } = cur;
      const nameKind =
        o.nameKind === undefined && (o.property ?? cur.property) === 'name' ? curKind : o.nameKind;
      const note = o.note === undefined ? curNote : (o.note ?? undefined);
      const side = o.side === undefined ? curSide : (this.sideOf(o.side) ?? undefined);
      const next: FactState = {
        ...rest,
        ...(nameKind ? { nameKind } : {}),
        ...(note !== undefined ? { note } : {}),
        ...(side !== undefined ? { side } : {}),
        ...(o.subject !== undefined ? { subject: this.u(o.subject) } : {}),
        ...(o.property !== undefined ? { property: o.property } : {}),
        ...(o.role !== undefined ? { role: o.role } : {}),
        ...(o.value !== undefined ? { value: this.value(o.value) } : {}),
        ...(o.start !== undefined ? { start: this.date(o.start) } : {}),
        ...(o.end !== undefined ? { end: this.date(o.end) } : {}),
        ...(o.status !== undefined ? { status: o.status } : {}),
        ...(o.point !== undefined || o.question !== undefined
          ? { point: this.citedPoint(o, o.subject !== undefined ? this.u(o.subject) : rest.subject) }
          : {}),
        ...(o.contest !== undefined ? { contest: o.contest === null ? null : this.u(o.contest) } : {}),
        ...(o.document !== undefined ? { document: o.document === null ? null : this.u(o.document) } : {}),
        ...(o.sources !== undefined ? { sources: o.sources.map((s) => this.u(s)) } : {}),
        ...(o.rulings !== undefined ? { rulings: o.rulings.map((s) => this.u(s)) } : {}),
      };
      this.checkStatus(next);
      this.refuseWithdrawnRulings(next.rulings, cur.rulings);
      this.imageFactRules(next, cur);
      const written = this.dashes.fact(next, this.store.entity(next.subject).type_key === IMAGE_TYPE);
      const oldTitle = this.eventNameRules(written, { id: f.id, state: cur }, o);
      this.store.writeFact(
        this.wiki,
        this.rev,
        f.id,
        oldTitle === null ? written : { ...written, start: null, end: null },
        this.touched,
      );
      if (oldTitle !== null) this.aliasOldEventTitle(written.subject, oldTitle);
      this.bind(o.ref, 'fact', f.uid);
      return;
    }
    if (!o.subject || !o.property || !o.value)
      throw new WikiError('INVALID', 'A new fact needs its subject, property and value.');
    if (o.property === 'name' && o.start && o.start.kind !== 'unknown' && !o.role && 'text' in o.value) {
      const same = this.undatedName(this.u(o.subject), replaceDashes(o.value.text).out);
      if (same) return this.setFact({ ...o, fact: same.uid });
    }
    const s: FactState = {
      ...this.newFact(this.u(o.subject), o.property, this.value(o.value), this.date(o.start)),
      role: o.role ?? null,
      ...(o.nameKind ? { nameKind: o.nameKind } : {}),
      end: this.date(o.end),
      status: o.status ?? 'established',
      point: this.citedPoint(o, this.u(o.subject)),
      contest: o.contest ? this.u(o.contest) : null,
      document: o.document ? this.u(o.document) : null,
      sources: (o.sources ?? []).map((x) => this.u(x)),
      rulings: (o.rulings ?? []).map((x) => this.u(x)),
      ...(o.note ? { note: o.note } : {}),
      ...(o.side ? { side: this.sideOf(o.side)! } : {}),
    };
    this.checkStatus(s);
    this.refuseWithdrawnRulings(s.rulings, []);
    this.imageFactRules(s, null);
    this.eventNameRules(s, null, o);
    this.fresh('fact', o.uid);
    const subject = this.store.entity(s.subject);
    const eventDate = o.property === 'date' && subject.type_key === EVENT_TYPE;
    if (eventDate) this.noteEventDates(subject.id);
    if (o.property === 'participant') this.noteParticipants(subject.id);
    const f = this.store.writeFact(
      this.wiki,
      this.rev,
      null,
      this.dashes.fact(s, subject.type_key === IMAGE_TYPE),
      this.touched,
      o.uid,
    );
    if (eventDate) this.newEventDates.add(f.id);
    if (o.property === 'participant') this.participantsWritten.add(f.id);
    this.bind(o.ref, 'fact', f.uid);
  }

  /**
   * FB-144b (issue #391; the owner's #270 decision): an event's title is a catalogue title, so `set_fact` may no more
   * date it than a rename may. A lived name fact on an event (not a retrospective one, not one marked alias) given a
   * date, or made lived with one, is refused in the rename's words; a second lived name is refused, saying that former
   * or other names are aliases. A change to the title's words is a retitling: returns the old words (the caller clears
   * the title's dates and keeps them as an alias); otherwise null. The import, reverts and the bridge's own passes are
   * not checked.
   */
  private eventNameRules(
    next: FactState,
    prev: { id: number; state: FactState } | null,
    o: { start?: unknown; end?: unknown },
  ): string | null {
    const lived = (f: FactState) =>
      f.property === 'name' && !f.deleted && f.role !== 'alias' && f.role !== RETROSPECTIVE;
    if (!lived(next)) return null;
    if (
      this.row.author === UNCHECKED_AUTHOR ||
      this.row.reverts !== null ||
      this.row.author.startsWith('bridge (')
    )
      return null;
    const e = this.store.entity(next.subject);
    if (e.type_key !== EVENT_TYPE) return null;
    const wasLived = prev !== null && prev.state.subject === next.subject && lived(prev.state);
    const datesGiven = (o.start !== undefined && o.start !== null) || (o.end !== undefined && o.end !== null);
    if ((next.start || next.end) && (datesGiven || !wasLived))
      throw new WikiError('INVALID', EVENT_TITLE_UNDATED);
    if (!wasLived) {
      const title = this.db
        .prepare<[number, number], { uid: string; text: string | null }>(
          `SELECT uid, value_text AS text FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0
              AND ifnull(role, '') NOT IN ('alias', '${RETROSPECTIVE}') AND id <> ? ORDER BY id LIMIT 1`,
        )
        .get(e.id, prev?.id ?? -1);
      if (title)
        throw new WikiError(
          'INVALID',
          `${e.display_name} (${e.uid}) already has its title, “${title.text ?? ''}” (fact ${title.uid}): an event has one title, a catalogue title, not a name it bore in the world. A former or other name is an alias: wiki_set_facts, property alias, with start and end if the event was known by that name for a time. To change the title itself: wiki_rename with no from, or set_fact with fact ${title.uid} and the new words (the old title is kept as an alias). Nothing was changed.`,
          { event: e.uid, title: title.uid },
        );
      return null;
    }
    const was = prev.state.value.kind === 'text' ? prev.state.value.text : null;
    const now = next.value.kind === 'text' ? next.value.text : null;
    return was && now !== null && now !== was ? was : null;
  }

  /** FB-144b: an event's title retitled through `set_fact` keeps its old words as an alias, as a rename does. */
  private aliasOldEventTitle(subject: string, oldTitle: string): void {
    const e = this.store.entity(subject);
    const def = this.store.typeDef(this.wiki, e.type_key);
    if (!def?.fields.some((f) => f.key === 'alias')) return;
    const known = this.db
      .prepare<[number, string], { n: number }>(
        "SELECT count(*) AS n FROM facts WHERE subject_id = ? AND property = 'alias' AND deleted = 0 AND value_text = ?",
      )
      .get(e.id, oldTitle)!.n;
    if (known) return;
    this.store.writeFact(
      this.wiki,
      this.rev,
      null,
      this.newFact(e.uid, 'alias', { kind: 'text', text: oldTitle }),
      this.touched,
    );
  }

  /** TOOL-2: an event's live dates (an explicitly unresolved one is not counted: it is not a date the event has). */
  private eventDates(eventId: number): FactRow[] {
    return this.db
      .prepare<[number], FactRow>(
        "SELECT * FROM facts WHERE subject_id = ? AND property = 'date' AND deleted = 0 AND status <> 'unresolved' ORDER BY id",
      )
      .all(eventId);
  }

  /** TOOL-2: how many dates an event had before this revision first touched them. */
  private noteEventDates(subjectId: number): void {
    if (this.eventDatesBefore.has(subjectId)) return;
    if (this.store.entity(subjectId).type_key !== EVENT_TYPE) return;
    this.eventDatesBefore.set(subjectId, this.eventDates(subjectId).length);
  }

  /**
   * TOOL-2 (the owner's decision of 24 December 2026): an event has one date. A new date fact on an event that has
   * another is refused, naming it, judged once every operation has run (a draft may retract one and add the other in
   * either order). Not refused: an explicitly unresolved date, a date cited in a contest (two sources that disagree), a
   * change to a date by its fact id, and an edit to an event that already had two that adds no third. Merges make no
   * new date facts (they open a contest), and a revert, the import and the bridge's own passes are not checked.
   */
  checkEventDates(): void {
    if (!this.newEventDates.size) return;
    if (
      this.row.author === UNCHECKED_AUTHOR ||
      this.row.reverts !== null ||
      this.row.author.startsWith('bridge (')
    )
      return;
    const say = describer(this.store, this.wiki);
    const words = (f: FactRow) => {
      try {
        return f.value_date ? say.date(JSON.parse(f.value_date) as DateSpec) : 'no date';
      } catch {
        return 'a date';
      }
    };
    for (const id of this.newEventDates) {
      const f = this.store.fact(id);
      if (f.deleted || f.status === 'unresolved' || f.contest_id !== null) continue;
      const live = this.eventDates(f.subject_id);
      if (live.length <= 1 || live.length <= (this.eventDatesBefore.get(f.subject_id) ?? 0)) continue;
      const e = this.store.entity(f.subject_id);
      const others = live.filter((x) => x.id !== f.id);
      const named = others.map((x) => `fact ${x.uid} (${words(x)})`).join(' and ');
      throw new WikiError(
        'ONE_DATE',
        `${e.display_name} (${e.uid}) already has a date: ${named}. A second date (${words(f)}) is refused. ${ONE_DATE_ADVICE} To change it: set_fact with fact ${others[0]!.uid}; a retraction and the new date in one revision also do. If two sources disagree, cite both dates in a contest instead. Nothing was changed.`,
        {
          event: e.uid,
          existing: others.map((x) => ({ fact: x.uid, date: words(x) })),
          refused: words(f),
        },
      );
    }
  }

  /** FB-152: an event's participant entries repeating a person. */
  private repeatsOf(eventId: number): Repeat[] {
    return participantRepeats(
      this.db
        .prepare<[number], FactRow>(
          "SELECT * FROM facts WHERE subject_id = ? AND property = 'participant' AND deleted = 0 ORDER BY id",
        )
        .all(eventId),
      personOfIn(this.db),
    );
  }

  /** FB-152: the repeats an event had before this revision first touched its participants. */
  private noteParticipants(subjectId: number): void {
    if (this.repeatsBefore.has(subjectId)) return;
    if (this.store.entity(subjectId).type_key !== EVENT_TYPE) return;
    this.repeatsBefore.set(
      subjectId,
      new Set(this.repeatsOf(subjectId).map((r) => pairKey(r.keep.id, r.other.id))),
    );
  }

  /**
   * FB-152 (issue #310): a person is in an event once. A revision that would leave an event with a person in it twice
   * (the same record, or a person and one of the person's lives, on the same side and with the same dates of their own)
   * that it did not have before is refused, judged once every operation has run, so that a draft may retract one entry
   * and change the other in any order. Only a repeat one of whose entries this revision wrote is refused: an event that
   * already has one can still be edited. A revert, the import and the bridge's own passes are not checked.
   */
  checkParticipants(): void {
    if (!this.participantsWritten.size) return;
    if (
      this.row.author === UNCHECKED_AUTHOR ||
      this.row.reverts !== null ||
      this.row.author.startsWith('bridge (')
    )
      return;
    for (const [id, before] of this.repeatsBefore) {
      const e = this.store.entity(id);
      if (e.deleted) continue;
      for (const r of this.repeatsOf(id)) {
        if (before.has(pairKey(r.keep.id, r.other.id))) continue;
        if (!this.participantsWritten.has(r.keep.id) && !this.participantsWritten.has(r.other.id)) continue;
        const isNew = (f: FactRow) => f.created_rev === this.rev;
        const name = (x: number) => this.store.entity(x).display_name;
        const roles = combinedRole(r.keep.role, r.other.role);
        const bothNew = isNew(r.keep) && isNew(r.other);
        const keepRef = bothNew
          ? r.how === 'life'
            ? 'the life’s entry'
            : 'one entry'
          : isNew(r.keep)
            ? 'the new entry'
            : `fact ${r.keep.uid}`;
        throw new WikiError(
          'PARTICIPANT_TWICE',
          `${e.display_name} (${e.uid}) would have ${name(r.person)} in it twice: ${repeatParts(r, this.store)}. A person is in an event once, as the life it happened in where that is known. ${
            roles
              ? `Put ${r.keep.role && r.other.role ? 'both roles' : 'the role'} on ${keepRef} (role “${roles}”)`
              : `Keep ${keepRef}`
          }, and ${bothNew ? 'leave out the other' : isNew(r.other) ? 'leave out the new entry' : `retract fact ${r.other.uid}`}${
            r.unresolved ? `. ${unresolvedWords(r)}` : ''
          }. Nothing was changed.`,
          {
            event: e.uid,
            keep: { fact: r.keep.uid, role: r.keep.role },
            other: { fact: r.other.uid, role: r.other.role },
            ...(roles ? { role: roles } : {}),
          },
        );
      }
    }
  }

  /**
   * W4c.6 (ADR 0127): the point a fact cites: `point`; or, written the way it was before W4c.6, `question`: the point
   * that question is about (or became). A question about no point gets one, as the migration gave every question a fact
   * cited: a point with the question's words is recorded on the fact's subject, the fact cites it, and the question is
   * about it (each recorded, so a revert undoes them).
   */
  private citedPoint(
    o: { point?: string | null | undefined; question?: string | null | undefined },
    subject: string,
  ): string | null {
    if (o.point) return this.u(o.point);
    if (!o.question) return null;
    const q = this.store.question(this.u(o.question));
    if (q.wiki_id !== this.wiki) throw new WikiError('NOT_FOUND', `No question ${q.uid}.`);
    const id = q.became_point ?? q.point_id;
    if (id !== null) return this.store.uidOf('point', id);
    const p = this.recordPoint(this.store.entity(subject).id, q.text, []);
    this.side(
      { sql: 'UPDATE questions SET point_id = ? WHERE id = ?', params: [p.id, q.id] },
      { sql: 'UPDATE questions SET point_id = NULL WHERE id = ?', params: [q.id] },
    );
    return p.uid;
  }

  /**
   * W5a (ADR 0133; the owner's decisions of 15 December 2026). Authority stays the owner's: an agent's revision that
   * sets an image's authority to anything but unreviewed cites the owner's ruling (`rulings`), or is refused in words.
   * The owner's own edits and the import need none. A main portrait is an approved reference that depicts the entity
   * (or its person, or one of its lives).
   */
  private imageFactRules(next: FactState, prev: FactState | null): void {
    if (
      (next.property === 'name' || CREDIT_FIELDS.includes(next.property)) &&
      this.store.entity(next.subject).type_key === IMAGE_TYPE
    ) {
      const subject = this.store.entity(next.subject);
      if (next.property === 'name') this.titled.add(subject.id);
      else {
        // FB-148: credits are undated, and a source never holds a sign-in, a token or a signature.
        if (next.start || next.end)
          throw new WikiError(
            'INVALID',
            `An image’s ${next.property.replace('_', ' ')} is undated: give it without a start or end (${subject.display_name}, ${subject.uid}).`,
          );
        if (next.property === SOURCE_FIELD && next.value.kind === 'text') {
          const problem = sourceProblem(next.value.text);
          if (problem) throw new WikiError('INVALID', `${problem} (${subject.display_name}, ${subject.uid})`);
        }
      }
    }
    if (next.property === 'authority' && next.value.kind === 'enum' && next.value.value !== 'unreviewed') {
      const changed = prev === null || prev.value.kind !== 'enum' || prev.value.value !== next.value.value;
      if (changed && this.byAgent && next.rulings.length === 0) {
        const subject = this.store.entity(next.subject);
        throw new WikiError(
          'RULING_REQUIRED',
          `Not changed: the authority of ${subject.display_name} (${subject.uid}) is the owner’s to rule on. Set it to ${next.value.value} only citing the owner’s ruling (record their own words in this conversation with wiki_ruling, then rulings: [its uid]); otherwise leave it unreviewed and point the owner to the gallery’s Unreviewed queue.`,
        );
      }
      if (changed) {
        const subject = this.store.entity(next.subject);
        this.rulingsAboutImage(subject.id, next.rulings, `Set its authority to ${next.value.value}`);
      }
    }
    if (next.property === 'main_portrait' && next.value.kind === 'entity') {
      const img = this.store.follow(this.store.entity(next.value.entity));
      const subject = this.store.entity(next.subject);
      const family = [
        subject.id,
        ...(subject.person_id !== null ? [subject.person_id] : []),
        ...this.db
          .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
          .all(subject.id)
          .map((r) => r.id),
      ];
      const depicts = this.db
        .prepare<[number, string], { x: number }>(
          `SELECT 1 AS x FROM facts WHERE subject_id = ? AND property = 'depicts' AND deleted = 0
              AND value_entity IN (SELECT value FROM json_each(?)) LIMIT 1`,
        )
        .get(img.id, JSON.stringify(family));
      const approved = this.db
        .prepare<[number], { x: number }>(
          "SELECT 1 AS x FROM facts WHERE subject_id = ? AND property = 'authority' AND deleted = 0 AND value_text = 'approved_reference' LIMIT 1",
        )
        .get(img.id);
      if (!depicts || !approved)
        throw new WikiError(
          'INVALID',
          `${img.display_name} (${img.uid}) cannot be ${subject.display_name}’s main portrait: a main portrait is an approved reference that depicts ${subject.display_name}${!depicts ? ' (it does not depict them)' : ' (it is not an approved reference)'}.`,
        );
    }
  }

  /** Design 3A: a deduction cites its sources; an unresolved fact cites its unresolved point (W4c.6, ADR 0127). */
  private checkStatus(s: FactState) {
    if (s.status === 'deduction' && s.sources.length === 0)
      throw new WikiError('INVALID', 'A necessary deduction cites the facts it follows from (sources).');
    if (s.status === 'unresolved' && s.point === null)
      throw new WikiError(
        'INVALID',
        'An explicitly unresolved fact cites its unresolved point (point): record one with record_point, or cite one its entity has.',
      );
    if (s.point !== null && this.store.point(s.point).wiki_id !== this.wiki)
      throw new WikiError('NOT_FOUND', `No unresolved point ${s.point}.`);
  }

  /** W4c.6 (ADR 0127): an open point of this wiki (a settled one still permits a wording correction). */
  private openPoint(uid: string, wordingOnly = false) {
    const p = this.store.point(uid);
    if (p.wiki_id !== this.wiki) throw new WikiError('NOT_FOUND', `No unresolved point ${uid}.`);
    if (p.state !== 'open' && !(wordingOnly && p.state === 'settled'))
      throw new WikiError(
        'INVALID',
        `Point ${uid} is ${p.state === 'settled' ? 'already settled' : 'withdrawn'}: record a new point, or revert the revision that ${p.state === 'settled' ? 'settled' : 'withdrew'} it.`,
      );
    return p;
  }

  /** Records an open point (recorded so a revert withdraws it, and a revert of that revert records it again). */
  private recordPoint(
    entityId: number,
    text: string,
    items: readonly ['fact' | 'block', number][],
    chosen?: string,
  ): { id: number; uid: string } {
    if (chosen && this.db.prepare('SELECT 1 FROM points WHERE uid = ?').get(chosen))
      throw new WikiError('CONFLICT', `The uid ${chosen} is already used.`);
    const uid = chosen ?? this.store.uid('u');
    const id = Number(
      this.db
        .prepare(
          "INSERT INTO points (uid, wiki_id, entity_id, text, state, created_rev, created_at) VALUES (?, ?, ?, ?, 'withdrawn', ?, ?)",
        )
        .run(uid, this.wiki, entityId, this.dashes.text(text, 'points', uid), this.rev, this.store.now())
        .lastInsertRowid,
    );
    for (const [kind, itemId] of items)
      this.db
        .prepare('INSERT OR IGNORE INTO point_items (point_id, item_kind, item_id) VALUES (?, ?, ?)')
        .run(id, kind, itemId);
    this.side(
      { sql: "UPDATE points SET state = 'open' WHERE id = ?", params: [id] },
      { sql: "UPDATE points SET state = 'withdrawn' WHERE id = ?", params: [id] },
    );
    return { id, uid };
  }

  /** The facts and blocks a point concerns. */
  private pointItems(uids: readonly string[]): ['fact' | 'block', number][] {
    return uids.map((r) => {
      const i = this.u(r);
      const k = kindOfUid(i);
      if (k === 'fact') return ['fact', this.store.fact(i).id];
      if (k === 'block') return ['block', this.store.block(i).id];
      throw new WikiError('INVALID', `A point concerns facts or blocks of its entity, not ${i}.`);
    });
  }

  /** Settles a point (a side effect: a revert of this revision opens it again). */
  private settlePoint(id: number, settlement: string, ruling: number | null) {
    this.side(
      {
        sql: "UPDATE points SET state = 'settled', settlement = ?, ruling_id = ?, settled_rev = ?, settled_at = ? WHERE id = ?",
        params: [settlement, ruling, this.rev, this.store.now(), id],
      },
      {
        sql: "UPDATE points SET state = 'open', settlement = NULL, ruling_id = NULL, settled_rev = NULL, settled_at = NULL WHERE id = ?",
        params: [id],
      },
    );
  }

  openQuestion(
    kind: 'open' | 'revert_overlap' | 'calendar_date',
    text: string,
    details: object,
    items: string[],
    chosen?: string,
    point?: number,
  ): string {
    if (chosen && this.db.prepare('SELECT 1 FROM questions WHERE uid = ?').get(chosen))
      throw new WikiError('CONFLICT', `The uid ${chosen} is already used.`);
    const uid = chosen ?? this.store.uid('q');
    const id = Number(
      this.db
        .prepare(
          'INSERT INTO questions (uid, wiki_id, kind, text, details, workstream_id, created_rev, created_at, point_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          uid,
          this.wiki,
          kind,
          this.dashes.text(text, 'questions', uid),
          JSON.stringify(this.dashes.question(details, uid)),
          this.row.workstream_id,
          this.rev,
          this.store.now(),
          point ?? null,
        ).lastInsertRowid,
    );
    for (const i of items) {
      const k = kindOfUid(i);
      if (k !== 'entity' && k !== 'fact' && k !== 'block' && k !== 'document')
        throw new WikiError('INVALID', `A question is about entities, facts, blocks or documents, not ${i}.`);
      // WRITE-2: never on a page that is gone. A page merged away is followed to the page that survives; a revert's
      // question about a page deleted outright names it in its details only.
      let page: EntityRow | null = null;
      if (k === 'entity') {
        const named = this.store.entity(i);
        page = named.deleted ? this.store.follow(named) : named;
        if (page.deleted) {
          if (kind === 'open')
            throw new WikiError(
              'NOT_FOUND',
              `${named.display_name} (${named.uid}) has been deleted: a question cannot go on it.`,
            );
          continue;
        }
      }
      // W4b.1 (ADR 0120): a question about a document (a chapter plan's Question Gate).
      const itemId =
        k === 'entity'
          ? page!.id
          : k === 'fact'
            ? this.store.fact(i).id
            : k === 'block'
              ? this.store.block(i).id
              : this.store.document(i).id;
      this.db
        .prepare('INSERT OR IGNORE INTO question_items (question_id, item_kind, item_id) VALUES (?, ?, ?)')
        .run(id, k, itemId);
    }
    this.store.scope?.question(id);
    return uid;
  }

  // ------------------------------------------------------------------------------------------------ revert

  revert(targetId: number): RevertReport {
    const target = this.db
      .prepare<[number], RevisionRow>('SELECT * FROM revisions WHERE id = ?')
      .get(targetId)!;
    // FB-140 (ADR 0162): an image deleted for good does not come back.
    const gone = hasWikiTable(this.db, 'image_bin') ? bringsBackDeleted(this.db, this.wiki, targetId) : null;
    if (gone)
      throw new WikiError(
        'IMAGE_DELETED',
        `${gone.name} was deleted for good${gone.at ? ` on ${dayWords(gone.at)}` : ''}: reverting ${target.uid} would bring it back, so it is refused.`,
      );
    const rows = this.db
      .prepare<
        [number],
        { item_kind: ItemKind; item_id: number; before: string | null; after: string; id: number }
      >('SELECT id, item_kind, item_id, before, after FROM changes WHERE revision_id = ? ORDER BY id')
      .all(targetId);
    // Per record: its state before the revision's first change to it and after its last.
    const items = new Map<
      string,
      { kind: ItemKind; id: number; before: ItemState | null; after: ItemState }
    >();
    for (const r of rows) {
      const key = `${r.item_kind}:${r.item_id}`;
      const cur = items.get(key);
      const after = JSON.parse(r.after) as ItemState;
      if (cur) items.set(key, { ...cur, after });
      else
        items.set(key, {
          kind: r.item_kind,
          id: r.item_id,
          before: r.before ? (JSON.parse(r.before) as ItemState) : null,
          after,
        });
    }
    const restored: RevertReport['restored'][number][] = [];
    const questions: RevertReport['questions'][number][] = [];
    // WRITE-2: what this revert removes, and what stays because later work stands on it (decided before anything goes,
    // so a page keeps its own name and a document its page when something left behind a question sits in them).
    const plan = this.removalPlan(targetId, items);
    const ask = (kind: ItemKind, id: number, why: string, extra: object, users?: readonly string[]) => {
      const uid = this.store.uidOf(kind, id);
      const later = this.laterRevisions(users ?? [`${kind}:${id}`], targetId);
      const way = later.length
        ? ` ${later.join(', ')} ${later.length === 1 ? 'is' : 'are'} in the way: revert ${later.length === 1 ? 'it' : 'them'} first, or revert ${later.length === 1 ? 'it' : 'them'} together with ${target.uid} (wiki_revert with together).`
        : '';
      const q = this.openQuestion(
        'revert_overlap',
        `Reverting ${target.uid} would undo a change to ${kind} ${uid} that a later edit has also changed: ${why}. Which should stand?${way}`,
        { reverting: target.uid, kind, uid, ...extra, ...(later.length ? { later } : {}) },
        kind === 'document' ? [] : [uid],
      );
      questions.push({ question: q, kind, uid, why, ...(later.length ? { later } : {}) });
    };
    // Facts and blocks first, then documents, then entities: an entity is removed only once nothing of it is left.
    const order: Record<ItemKind, number> = { block: 0, fact: 1, document: 2, entity: 3 };
    // W4b.1 (ADR 0120): among documents, those the revision created go first, so their names are free again for the
    // documents a renumbering renamed (Chapter 1 Plan made at an insert, the old Chapter 1 Plan renamed back).
    // W4d.3 (ADR 0130): an entity whose type the revision changed takes its type back first, so its facts fit it again.
    const retyped = (it: { kind: ItemKind; before: ItemState | null; after: ItemState }) =>
      it.kind === 'entity' &&
      it.before !== null &&
      (it.before as EntityState).type !== (it.after as EntityState).type;
    const rank = (it: { kind: ItemKind; before: ItemState | null; after: ItemState }) =>
      retyped(it) ? -1 : order[it.kind] + (it.kind === 'document' && it.before !== null ? 0.5 : 0);
    const list = [...items.values()].sort((a, b) => rank(a) - rank(b));
    // W4f (ADR 0135): a type that goes back without taking anything in use away goes back first, so the records put back
    // below fit it (the rest go back after them).
    revertTypes(this.store, this.wiki, this.rev, targetId, target.uid, 'first', () => '');
    // Documents whose restored name another document of this revert still holds: renamed through a temporary name.
    const renamedLater: { kind: ItemKind; id: number; goal: ItemState }[] = [];
    // WRITE-2: the documents this revert brings back, their index rebuilt from their words once everything is back;
    // the pages it removes, whose questions from an earlier try at this same revert are moot.
    const broughtBack: number[] = [];
    const removedPages: number[] = [];
    const notRestored: { kind: ItemKind; uid: string; question: string; why: string }[] = [];
    for (const it of list) {
      const current = this.store.stateOf(it.kind, it.id);
      let goal: ItemState = it.before ?? { ...it.after, deleted: true };
      if (canonical(current) === canonical(goal)) continue; // already as it was
      if (canonical(current) === canonical(it.after)) {
        // Untouched since: it goes back, unless later work now depends on a record the revert would remove.
        if ((goal as { deleted: boolean }).deleted && !(current as { deleted: boolean }).deleted) {
          const key = `${it.kind}:${it.id}`;
          const users = plan.held.get(key);
          if (users) {
            ask(
              it.kind,
              it.id,
              `it was created by the reverted revision and ${users.length} later ${users.length === 1 ? 'record stands' : 'records stand'} on it`,
              {},
              users,
            );
            continue;
          }
          // A page's own name, or a person's life, kept with the page.
          if (plan.keptWith.has(key)) continue;
        }
        // WRITE-2: a document put back goes on the page its own was merged into; on a page deleted outright, it stays
        // retired, asking.
        let onto: { onto: string; name?: string } | null = null;
        if (it.kind === 'document') {
          const g = goal as DocumentState;
          const page =
            !g.deleted && (current as DocumentState).deleted && g.entity ? this.store.entity(g.entity) : null;
          // A page this revert brings back too is no page gone (a revision that retired its documents and deleted it).
          const back = page ? items.get(`entity:${page.id}`) : undefined;
          if (page?.deleted && !(back?.before && !(back.before as EntityState).deleted)) {
            const survivor = this.store.follow(page);
            const description = g.kind === DESCRIPTION_KIND;
            if (
              survivor.id === page.id ||
              survivor.deleted ||
              (description && this.descriptionOf(survivor.id))
            ) {
              ask(
                'document',
                it.id,
                survivor.id === page.id || survivor.deleted
                  ? `its page ${page.display_name} (${page.uid}) has been deleted since, so it stays retired`
                  : `its page ${page.display_name} (${page.uid}) was merged into ${survivor.display_name} (${survivor.uid}), which has a description of its own, so it stays retired`,
                {},
                [`entity:${page.id}`],
              );
              continue;
            }
            const { position: _p, ...rest } = g;
            void _p;
            const name = description ? g.name : this.arrivingName(g.name, survivor.id, page.display_name);
            goal = {
              ...rest,
              ...(description ? {} : this.arrivingPosition(survivor.id)),
              entity: survivor.uid,
              name,
            };
            onto = { onto: survivor.uid, ...(name !== g.name ? { name } : {}) };
          }
        }
        if (it.kind === 'block') goal = this.restoredPlace(it.id, goal as BlockState);
        // WRITE-4 (ADR 0169): an old value that no longer fits today's rules (its field converted, its rule tightened)
        // leaves that fact as it stands, asking, and the rest goes back: the revert is partial, never refused whole.
        if (it.kind === 'fact' && !(goal as FactState).deleted) {
          const why = this.wontFit(goal as FactState);
          if (why !== null) {
            const uid = this.store.uidOf('fact', it.id);
            const question = this.openQuestion(
              'revert_overlap',
              `Reverting ${target.uid} left fact ${uid} as it stands: the value it would put back, ${this.valueWords((goal as FactState).value)}, no longer fits: ${why} What should it be?`,
              {
                reverting: target.uid,
                kind: 'fact',
                uid,
                before: it.before,
                after: it.after,
                current,
                why,
                notFits: true,
              },
              [uid],
            );
            notRestored.push({ kind: 'fact', uid, question, why });
            continue;
          }
        }
        try {
          this.store.writeState(this.wiki, this.rev, it.kind, it.id, goal, this.touched);
        } catch (e) {
          if (!(
            it.kind === 'document' &&
            e instanceof WikiError &&
            e.code === 'INVALID' &&
            /already has/.test(e.message)
          ))
            throw e;
          const g = goal as { name: string };
          this.store.writeState(
            this.wiki,
            this.rev,
            'document',
            it.id,
            { ...goal, name: `${g.name} (reverting ${this.store.uidOf('document', it.id)})` },
            this.touched,
          );
          renamedLater.push({ kind: it.kind, id: it.id, goal });
        }
        restored.push({ kind: it.kind, uid: this.store.uidOf(it.kind, it.id), ...(onto ?? {}) });
        if (it.kind === 'entity' && (goal as EntityState).deleted && !(current as EntityState).deleted)
          removedPages.push(it.id);
        if (it.kind === 'document' && (current as DocumentState).deleted && !(goal as DocumentState).deleted)
          broughtBack.push(it.id);
        continue;
      }
      // Changed since. A prose block may still go back word by word, where the later edit touched other words.
      if (it.kind === 'block' && it.before !== null) {
        const merged = mergeBlock(it.before as BlockState, it.after as BlockState, current as BlockState);
        if (merged) {
          this.store.writeState(
            this.wiki,
            this.rev,
            'block',
            it.id,
            this.restoredPlace(it.id, merged),
            this.touched,
          );
          restored.push({ kind: 'block', uid: this.store.uidOf('block', it.id), merged: true });
          continue;
        }
        ask('block', it.id, 'a later edit changed the same words', {
          before: it.before,
          after: it.after,
          current,
        });
        continue;
      }
      ask(
        it.kind,
        it.id,
        it.kind === 'fact'
          ? 'a later edit changed the same fact'
          : `a later edit changed the same ${it.kind}`,
        {
          before: it.before,
          after: it.after,
          current,
        },
      );
    }
    for (const r of renamedLater)
      this.store.writeState(this.wiki, this.rev, r.kind, r.id, r.goal, this.touched);
    // W4c.3 (ADR 0124): collections go back to their state before (refused, naming it, if one changed again since).
    revertCollections(this.store, this.rev, targetId);
    // W5c.1 (ADR 0142): maps and features go back to their state before (refused, naming it, if changed again since).
    revertMaps(this.store, this.rev, targetId);
    // W5b.1 (ADR 0140): saved timelines likewise.
    revertTimelines(this.store, this.rev, targetId);
    // W4f (ADR 0135): types go back too, after the facts (a fact the target made with a field it added goes first); while
    // facts still use what it added, a question says so and no type changes.
    const types = revertTypes(
      this.store,
      this.wiki,
      this.rev,
      targetId,
      target.uid,
      'last',
      (text, details, items) => this.openQuestion('revert_overlap', text, details, items),
    );
    if (types.question)
      questions.push({
        question: types.question.question,
        kind: 'type',
        uid: types.question.type,
        why: types.question.why,
      });
    // W5a (ADR 0133): notes pinned to images and links between images, three ways like facts.
    const images = this.revertImageRecords(targetId, (imageId, why, extra, later) => {
      const uid = this.store.uidOf('entity', imageId);
      const way = later.length
        ? ` ${later.join(', ')} ${later.length === 1 ? 'is' : 'are'} in the way: revert ${later.length === 1 ? 'it' : 'them'} first, or revert ${later.length === 1 ? 'it' : 'them'} together with ${target.uid} (wiki_revert with together).`
        : '';
      const q = this.openQuestion(
        'revert_overlap',
        `Reverting ${target.uid} would undo a change to the image ${uid} that a later edit has also changed: ${why}. Which should stand?${way}`,
        { reverting: target.uid, kind: 'entity', uid, ...extra, ...(later.length ? { later } : {}) },
        [uid],
      );
      questions.push({ question: q, kind: 'entity', uid, why, ...(later.length ? { later } : {}) });
    });
    // WRITE-4 (ADR 0169): the contests the reverted revision opened or settled, to say what became of them.
    const contestIds = this.contestsTouchedBy(targetId);
    const contestState = this.db.prepare<[number], { uid: string; state: 'open' | 'settled' }>(
      'SELECT uid, state FROM contests WHERE id = ?',
    );
    const contestsWere = new Map(contestIds.map((id) => [id, contestState.get(id)?.state]));
    // WRITE-4b (issue #423): the rulings the reverted revision withdrew (a revert, or the start-up pass), to say which
    // stand again.
    const withdrewThem = hasWikiTable(this.db, 'ruling_withdrawals')
      ? this.db
          .prepare<[number], { id: number; uid: string; summary: string }>(
            `SELECT r.id, r.uid, r.summary FROM ruling_withdrawals w JOIN rulings r ON r.id = w.ruling_id
              WHERE w.revision_id = ? ORDER BY r.id`,
          )
          .all(targetId)
      : [];
    this.journal.revert(targetId, (kind, uid, why, words) => {
      // WRITE-3 (ADR 0157): an entry from before #216 is named in words, with the pages concerned and what it would
      // have become; never an internal id.
      const question = this.openQuestion(
        'revert_overlap',
        words
          ? `Reverting ${target.uid} left ${words.what} unchanged because ${why}: ${words.would}. Please check what should stand.`
          : `Reverting ${target.uid} left ${kind} ${uid} unchanged because ${why}. Please check what should stand.`,
        { reverting: target.uid, kind, uid, why, ...(words ? { what: words.what, would: words.would } : {}) },
        words ? [...words.pages] : [],
      );
      questions.push({ question, kind, uid, why, ...(words ? { what: words.what } : {}) });
    });
    const contests: { contest: string; state: 'open' | 'settled' }[] = [];
    for (const id of contestIds) {
      const now = contestState.get(id);
      if (now && now.state !== contestsWere.get(id)) contests.push({ contest: now.uid, state: now.state });
    }
    // WRITE-4 (ADR 0169): the rulings it made are withdrawn (a side effect, so reverting this revert restores them).
    const rulings = this.withdrawRulingsOf(targetId);
    const standAgain = withdrewThem.length
      ? withdrewThem
          .filter((r) =>
            this.db.prepare(`SELECT 1 FROM rulings r WHERE r.id = ? AND ${rulingStands(this.db)}`).get(r.id),
          )
          .map((r) => ({ ruling: r.uid, summary: r.summary }))
      : [];
    // WRITE-2: a document brought back has its index rebuilt from its words (the references its retirement lifted were
    // the words as they stood then, which this revert may have changed); the live integrity check then holds them.
    for (const id of broughtBack) this.reindexDocument(id);
    for (const q of removedPages.length
      ? this.db
          .prepare<[string, string], { id: number }>(
            `SELECT DISTINCT q.id FROM questions q JOIN question_items i ON i.question_id = q.id AND i.item_kind = 'entity'
              WHERE q.kind = 'revert_overlap' AND json_extract(q.details, '$.reverting') = ? AND ${OPEN_QUESTION}
                AND i.item_id IN (SELECT value FROM json_each(?)) ORDER BY q.id`,
          )
          .all(target.uid, JSON.stringify(removedPages))
      : []) {
      this.withdrawQuestion(q.id);
      this.side(
        {
          sql: SET_WITHDRAWAL_REASON,
          params: [`${target.uid} was reverted, removing what it asked about`, q.id],
        },
        {
          sql: "UPDATE questions SET details = json_remove(details, '$.withdrawalReason') WHERE id = ?",
          params: [q.id],
        },
      );
    }
    // FB-140 (ADR 0162): an image taken out of the bin leaves it; one binned again by reverting that waits again.
    if (hasWikiTable(this.db, 'image_bin')) afterRevert(this.db, targetId, this.rev, this.store.now());
    // Withdraw last so the guard on a question’s point link sees the state
    // before this revert. Undoing the revert then reopens it before relinking.
    const asked = this.withdrawAsked(targetId);
    return {
      reverted: target.uid,
      restored,
      questions,
      dependents: this.dependents(target, items),
      ...(images.length ? { images } : {}),
      ...(asked.withdrawn.length ? { withdrawn: asked.withdrawn } : {}),
      ...(asked.notWithdrawn.length ? { notWithdrawn: asked.notWithdrawn } : {}),
      ...(rulings.length ? { rulings } : {}),
      ...(standAgain.length ? { standAgain } : {}),
      ...(contests.length ? { contests } : {}),
      ...(notRestored.length ? { notRestored } : {}),
    };
  }

  /**
   * WRITE-4 (ADR 0169): why a fact's old state no longer fits its subject's type today (the words a write refuses
   * with), or null when it fits.
   */
  private wontFit(goal: FactState): string | null {
    const subject = this.store.entity(goal.subject);
    return this.store.fieldProblem(this.wiki, subject, goal);
  }

  /** A fact's value in words, quoted, for a question. */
  private valueWords(v: FactValue): string {
    switch (v.kind) {
      case 'text':
        return `“${v.text}”`;
      case 'enum':
        return `“${v.value}”`;
      case 'number':
        return String(v.number);
      case 'entity': {
        const e = this.store.entity(v.entity);
        return `${e.display_name} (${e.uid})`;
      }
      default:
        return JSON.stringify(v);
    }
  }

  /** WRITE-4: the contests a revision's journal opened or settled (by id), in order. */
  private contestsTouchedBy(targetId: number): number[] {
    const ids = new Set<number>();
    const byUid = this.db.prepare<[string], { id: number }>('SELECT id FROM contests WHERE uid = ?');
    for (const r of this.db
      .prepare<[number], { do_stmt: string }>(
        "SELECT do_stmt FROM side_effects WHERE revision_id = ? AND do_stmt LIKE '%contests%' ORDER BY seq",
      )
      .all(targetId)) {
      const st = JSON.parse(r.do_stmt) as Stmt;
      if (st.sql.startsWith('INSERT INTO contests ')) {
        const id = byUid.get(String(st.params[0]))?.id;
        if (id !== undefined) ids.add(id);
      } else if (st.sql.startsWith('UPDATE contests ')) {
        const key = st.params.at(-1);
        const id = typeof key === 'number' ? key : byUid.get(String(key))?.id;
        if (id !== undefined) ids.add(id);
      }
    }
    return [...ids];
  }

  /**
   * WRITE-4 (ADR 0169; the owner's decision of 23 December 2026): reverting the revision that made a ruling withdraws
   * it. It is kept, with when and by which revision; what already rests on it stays, and is listed.
   */
  private withdrawRulingsOf(targetId: number): { ruling: string; summary: string; restingOnIt: string[] }[] {
    if (!hasWikiTable(this.db, 'ruling_withdrawals')) return [];
    return this.withdrawRulings(
      this.db
        .prepare<[number], { id: number }>(
          `SELECT r.id FROM rulings r WHERE r.created_rev = ? AND ${rulingStands(this.db)} ORDER BY r.id`,
        )
        .all(targetId)
        .map((r) => r.id),
    );
  }

  /**
   * WRITE-4 (ADR 0169): withdraws each standing ruling named, by this revision, as a side effect (reverting this
   * revision puts it back). WRITE-4b (issue #423): also the start-up pass for answers reverted before migration 0056.
   */
  withdrawRulings(ids: readonly number[]): { ruling: string; summary: string; restingOnIt: string[] }[] {
    const out: { ruling: string; summary: string; restingOnIt: string[] }[] = [];
    const get = this.db.prepare<[number], { id: number; uid: string; summary: string }>(
      `SELECT r.id, r.uid, r.summary FROM rulings r WHERE r.id = ? AND ${rulingStands(this.db)}`,
    );
    for (const id of ids) {
      const r = get.get(id);
      if (!r) continue;
      this.side(
        {
          sql: 'INSERT INTO ruling_withdrawals (ruling_id, revision_id, withdrawn_at) VALUES (?, ?, ?)',
          params: [r.id, this.rev, this.store.now()],
        },
        { sql: 'DELETE FROM ruling_withdrawals WHERE ruling_id = ?', params: [r.id] },
      );
      out.push({ ruling: r.uid, summary: r.summary, restingOnIt: restingOnRuling(this.db, r.id, r.uid) });
    }
    return out;
  }

  /** WRITE-2: a document's references made again from its live blocks' words, recorded with their undoing. */
  private reindexDocument(docId: number): void {
    const blocks = this.db
      .prepare<[number], { id: number; content: string }>(
        'SELECT id, content FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY id',
      )
      .all(docId);
    if (!blocks.length) return;
    const ids = JSON.stringify(blocks.map((b) => b.id));
    const key = (r: readonly (string | number)[]) => r.join('|');
    const now = this.db
      .prepare<[string], { from_id: number; to_kind: string; to_id: number; rel: string }>(
        `SELECT from_id, to_kind, to_id, rel FROM refs WHERE from_kind = 'block'
           AND from_id IN (SELECT value FROM json_each(?)) ORDER BY from_id, to_kind, to_id, rel`,
      )
      .all(ids)
      .map((r) => [r.from_id, r.to_kind, r.to_id, r.rel] as const);
    const want: (readonly [number, string, number, string])[] = [];
    for (const b of blocks) {
      const refs = referencesOf(JSON.parse(b.content) as BlockContent);
      for (const u of new Set(refs.entities)) want.push([b.id, 'entity', this.store.entity(u).id, 'mention']);
      for (const u of new Set(refs.facts)) want.push([b.id, 'fact', this.store.fact(u).id, 'factref']);
    }
    want.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    const sorted = [...now].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    if (sorted.map(key).join(',') === want.map(key).join(',')) return;
    const del: Stmt = {
      sql: "DELETE FROM refs WHERE from_kind = 'block' AND from_id IN (SELECT value FROM json_each(?))",
      params: [ids],
    };
    const ins = (rows: readonly (readonly [number, string, number, string])[]): Stmt => ({
      sql: `INSERT OR IGNORE INTO refs (from_kind, from_id, to_kind, to_id, rel)
              SELECT 'block', json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
                     json_extract(value, '$[3]') FROM json_each(?)`,
      params: [JSON.stringify(rows)],
    });
    this.side(del, ins(sorted));
    this.side(ins(want), del);
  }

  private withdrawQuestion(id: number) {
    this.side(
      {
        sql: 'INSERT INTO question_withdrawals (question_id, revision_id, withdrawn_at) VALUES (?, ?, ?)',
        params: [id, this.rev, this.store.now()],
      },
      { sql: 'DELETE FROM question_withdrawals WHERE question_id = ?', params: [id] },
    );
  }

  /**
   * W4h (ADR 0147, FB-062): reverting the revision that asked a question withdraws it while it is open (a side effect, so
   * a revert of this revert opens it again). One the owner has answered is not withdrawn: the answer stands, and a new
   * question can correct it.
   */
  private withdrawAsked(targetId: number): {
    withdrawn: string[];
    notWithdrawn: { question: string; why: string }[];
  } {
    const withdrawn: string[] = [];
    const notWithdrawn: { question: string; why: string }[] = [];
    const asked = this.db
      .prepare<[number], { id: number; uid: string; state: string; gone: number | null }>(
        `SELECT q.id, q.uid, q.state, w.question_id AS gone FROM questions q
           LEFT JOIN question_withdrawals w ON w.question_id = q.id
          WHERE q.created_rev = ? AND q.kind = 'open' ORDER BY q.id`,
      )
      .all(targetId);
    for (const q of asked) {
      if (q.gone !== null) continue;
      if (q.state === 'answered') {
        notWithdrawn.push({
          question: q.uid,
          why: `${q.uid} is not withdrawn: the owner has answered it, and the answer stands. A new question can correct it.`,
        });
        continue;
      }
      this.withdrawQuestion(q.id);
      withdrawn.push(q.uid);
    }
    return { withdrawn, notWithdrawn };
  }

  /**
   * W3b amendment: the applied revisions after the target that changed any of these records, newest first. W5a (ADR
   * 0133): "after" is the order they were applied in, not the order they were opened.
   */
  private laterRevisions(keys: readonly string[], targetId: number): string[] {
    const out = new Map<string, number>();
    const seq = this.db
      .prepare<[number], { s: number }>('SELECT application_seq AS s FROM revisions WHERE id = ?')
      .get(targetId)!.s;
    const add = (rows: readonly { uid: string; s: number }[]) => {
      for (const r of rows) out.set(r.uid, Math.max(out.get(r.uid) ?? 0, r.s));
    };
    const later = `r.application_seq > ${Number(seq)} AND r.id <> ${Number(this.rev)} AND r.state IN ('applied', 'verified')`;
    const q = this.db.prepare<[string, number], { uid: string; s: number }>(
      `SELECT r.uid, MAX(r.application_seq) AS s FROM changes c JOIN revisions r ON r.id = c.revision_id
        WHERE c.item_kind = ? AND c.item_id = ? AND ${later} GROUP BY r.uid`,
    );
    // WRITE-2: what later work put on a page: the revision that made it.
    const made = (table: 'questions' | 'points' | 'rulings', id: number) =>
      this.db
        .prepare<[number], { uid: string; s: number }>(
          `SELECT r.uid, r.application_seq AS s FROM ${table} x JOIN revisions r ON r.id = x.created_rev WHERE x.id = ? AND ${later}`,
        )
        .all(id);
    const inserted = (
      table: 'tags' | 'links',
      entities: readonly string[],
      match: (row: Record<string, string | number | null>) => boolean,
    ) => {
      const rows: { uid: string; s: number }[] = [];
      // The statement's parameters hold the entity's id (`[wiki,id,…]`): a cheap filter before each is read.
      for (const r of this.db
        .prepare<string[], { id: number; uid: string; s: number }>(
          `SELECT DISTINCT r.id, r.uid, r.application_seq AS s FROM side_effects x JOIN revisions r ON r.id = x.revision_id
            WHERE x.do_stmt LIKE ? AND (${entities.map(() => 'x.do_stmt LIKE ?').join(' OR ')}) AND ${later}`,
        )
        .all(`%INTO ${table}%`, ...entities.map((e) => `%,${e},%`)))
        if (insertedBy(this.db, r.id, table).some(match)) rows.push(r);
      return rows;
    };
    for (const k of keys) {
      const [kind, rest] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
      if (kind === 'question' || kind === 'point' || kind === 'ruling') add(made(`${kind}s`, Number(rest)));
      else if (kind === 'tag') {
        const [entity, ...tag] = rest.split(':');
        add(
          inserted('tags', [entity ?? ''], (r) => String(r.entity_id) === entity && r.tag === tag.join(':')),
        );
      } else if (kind === 'link') {
        const [from, rel, to, doc] = rest.split('|');
        add(
          inserted(
            'links',
            [from ?? '', to ?? ''].filter(Boolean),
            (r) =>
              String(r.from_entity) === from &&
              r.rel === rel &&
              String(r.to_entity ?? '') === to &&
              String(r.to_document ?? '') === doc,
          ),
        );
      } else if (kind === 'list') {
        const [collection = '', entity = ''] = rest.split(':');
        for (const r of this.db
          .prepare<[number], { id: number; uid: string; s: number }>(
            `SELECT DISTINCT r.id, r.uid, r.application_seq AS s FROM collection_changes x JOIN revisions r ON r.id = x.revision_id
              WHERE x.collection_id = ? AND ${later}`,
          )
          .all(Number(collection)))
          if (listEntriesAddedBy(this.db, r.id).get(Number(collection))?.has(entity)) add([r]);
      } else add(q.all(kind, Number(rest)));
      if (out.size >= 5) break;
    }
    return [...out]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([uid]) => uid);
  }

  /**
   * WRITE-2: what a revert removes of what its revision made, and what it leaves. A record the revision made goes back
   * (is removed) unless later work stands on it: a passage, fact or page left behind a question counts, as does what a
   * later revision put on a page (a point, a tag, a link, a question, a list entry, a ruling). Decided to a fixed point
   * before anything goes, so a document that keeps a passage keeps its page, and a page kept keeps its own name and, for
   * a person, its lives.
   */
  private removalPlan(
    targetId: number,
    items: Map<string, { kind: ItemKind; id: number; before: ItemState | null; after: ItemState }>,
  ): { held: Map<string, string[]>; keptWith: Set<string> } {
    // What the revert puts back (as it was, or merged word by word), and of that what it removes.
    const going = new Set<string>();
    const removals: string[] = [];
    for (const [key, it] of items) {
      const current = this.store.stateOf(it.kind, it.id);
      const goal: ItemState = it.before ?? { ...it.after, deleted: true };
      if (canonical(current) === canonical(goal)) continue;
      if (canonical(current) !== canonical(it.after)) {
        if (
          it.kind === 'block' &&
          it.before !== null &&
          mergeBlock(it.before as BlockState, it.after as BlockState, current as BlockState)
        )
          going.add(key);
        continue;
      }
      going.add(key);
      if ((goal as { deleted: boolean }).deleted && !(current as { deleted: boolean }).deleted)
        removals.push(key);
    }
    const held = new Map<string, string[]>();
    const keptWith = new Set<string>();
    if (!removals.length) return { held, keptWith };
    const keep = (entityId: number) => {
      for (const { id } of this.db
        .prepare<[number], { id: number }>(
          "SELECT id FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0",
        )
        .all(entityId))
        if (going.delete(`fact:${id}`)) keptWith.add(`fact:${id}`);
      for (const { id } of this.db
        .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
        .all(entityId))
        if (going.delete(`entity:${id}`)) {
          keptWith.add(`entity:${id}`);
          keep(id);
        }
    };
    for (let changed = true; changed;) {
      changed = false;
      for (const key of removals) {
        if (!going.has(key) || held.has(key)) continue;
        const [kind, id] = key.split(':') as [ItemKind, string];
        const users = this.laterUsers(kind, Number(id), going, targetId);
        if (!users.length) continue;
        going.delete(key);
        held.set(key, users);
        changed = true;
        if (kind === 'entity') keep(Number(id));
      }
    }
    return { held, keptWith };
  }

  private laterUsers(kind: ItemKind, id: number, going: Set<string>, targetId: number): string[] {
    const users: string[] = [];
    if (kind === 'fact') {
      for (const r of this.db
        .prepare<[number], { from_kind: string; from_id: number }>(
          "SELECT r.from_kind, r.from_id FROM refs r WHERE r.to_kind = 'fact' AND r.to_id = ?",
        )
        .all(id))
        users.push(`${r.from_kind}:${r.from_id}`);
    }
    if (kind === 'entity') {
      // WRITE-2: everything on the page, from the list deleting a page reads. Of what has no history of its own (a
      // question, a point, a ruling, a tag, a link, a list entry), only what a later revision put there is later work;
      // a revert's own question about this very revert is not.
      const h = pageHoldings(this.db, id);
      const uid = this.store.uidOf('entity', id);
      const target = this.db
        .prepare<[number], { uid: string }>('SELECT uid FROM revisions WHERE id = ?')
        .get(targetId)?.uid;
      for (const r of h.refs) users.push(`${r.from_kind}:${r.from_id}`);
      for (const f of h.facts) users.push(`fact:${f}`);
      for (const d of h.documents) users.push(`document:${d.id}`);
      for (const l of h.lives) users.push(`entity:${l}`);
      const small = [
        ...h.questions
          .filter((q) => !(q.kind === 'revert_overlap' && q.reverting === target))
          .map((q) => `question:${q.id}`),
        ...h.points.map((p) => `point:${p.id}`),
        ...h.rulings.map((r) => `ruling:${r.id}`),
        ...h.tags.map((t) => `tag:${id}:${t}`),
        ...[...h.linksFrom, ...h.linksTo].map(
          (l) => `link:${l.from_entity}|${l.rel}|${l.to_entity ?? ''}|${l.to_document ?? ''}`,
        ),
        ...h.lists.map((c) => `list:${c.id}:${uid}`),
      ];
      for (const k of small) if (this.laterRevisions([k], targetId).length) users.push(k);
    }
    // W4e (ADR 0132): a document's blocks are later work only when changed after the reverted revision (a retired
    // document's own blocks, untouched since, are not: reverting the revert of a retirement retires it again).
    // W5a (ADR 0133): "after" by the order revisions were applied, not by revision id: a draft opened
    // before the reverted revision and applied after it is later work.
    if (kind === 'document') {
      for (const r of this.db
        .prepare<[number, number, number], { id: number }>(
          `SELECT b.id FROM blocks b WHERE b.document_id = ? AND b.deleted = 0
              AND EXISTS (SELECT 1 FROM changes c JOIN revisions r ON r.id=c.revision_id WHERE c.item_kind = 'block' AND c.item_id = b.id AND r.application_seq > (SELECT application_seq FROM revisions WHERE id=?)
                            AND c.revision_id <> ?)`,
        )
        .all(id, targetId, this.rev))
        users.push(`block:${r.id}`);
      // WRITE-2: facts a later revision gave the document to own.
      for (const r of this.db
        .prepare<[number], { id: number }>('SELECT id FROM facts WHERE document_id = ? AND deleted = 0')
        .all(id))
        users.push(`fact:${r.id}`);
    }
    return [...new Set(users)].filter((u) => !going.has(u));
  }

  /** Later work that depends on what the revision changed: references to its records from records changed after it. */
  private dependents(
    target: RevisionRow,
    items: Map<string, { kind: ItemKind; id: number }>,
  ): RevertReport['dependents'] {
    const out: { kind: 'fact' | 'block'; uid: string; rel: string; on: string }[] = [];
    const seen = new Set<string>();
    for (const it of items.values()) {
      if (it.kind !== 'entity' && it.kind !== 'fact') continue;
      const on = this.store.uidOf(it.kind, it.id);
      for (const r of this.db
        .prepare<[string, number, number], { from_kind: 'fact' | 'block'; from_id: number; rel: string }>(
          `SELECT r.from_kind, r.from_id, r.rel FROM refs r
             LEFT JOIN facts f ON r.from_kind = 'fact' AND f.id = r.from_id
             LEFT JOIN blocks b ON r.from_kind = 'block' AND b.id = r.from_id
           WHERE r.to_kind = ? AND r.to_id = ? AND (SELECT application_seq FROM revisions WHERE id=COALESCE(f.updated_rev,b.updated_rev)) > ?`,
        )
        .all(it.kind, it.id, target.application_seq!)) {
        const key = `${r.from_kind}:${r.from_id}:${r.rel}:${on}`;
        if (seen.has(key) || items.has(`${r.from_kind}:${r.from_id}`)) continue;
        seen.add(key);
        out.push({ kind: r.from_kind, uid: this.store.uidOf(r.from_kind, r.from_id), rel: r.rel, on });
      }
    }
    return out;
  }
}

/**
 * A block's revert where a later edit also changed it: the words the reverted revision changed go back, the later
 * edit's words stay; null when the two touched the same words (or the block's shape both ways), or the block moved or
 * was deleted since.
 */
export function mergeBlock(before: BlockState, after: BlockState, current: BlockState): BlockState | null {
  if (before.deleted || after.deleted || current.deleted) return null;
  if (current.document !== after.document || current.position !== after.position) {
    // Moved since: only the content can be merged, and only if the revision did not move it too.
    if (before.position !== after.position || before.document !== after.document) return null;
  }
  const sb = shapeOf(before.content);
  const sa = shapeOf(after.content);
  const sc = shapeOf(current.content);
  const shape = sa === sc ? sb : sa === sb ? sc : sb === sc ? sb : null;
  if (shape === null) return null;
  const m = merge3(toTokens(after.content), toTokens(before.content), toTokens(current.content), tokenKey);
  if (!m.ok) return null;
  const content = fromTokens(shape, m.merged);
  if (!content) return null;
  return {
    document: current.document,
    position: before.position !== after.position ? before.position : current.position,
    content,
    deleted: false,
  };
}

export type { EntityState };

const EDGE_WORDS = new Set(['of', 'the', 'and', 'for', 'in', 'de', 'du', 'des', 'del', 'di', 'da', '&']);
const foldKey = (w: string) =>
  w
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[’']s$/u, '')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/**
 * W3b amendment (ADR 0114): a folded entity's distinguishing title: its name less the target's, where the target's
 * name (or one of its names) begins or ends it ("Devlet-i Aliyye-i Mehraniye Census and Territorial Records" in
 * "Devlet-i Aliyye-i Mehraniye" gives "Census and Territorial Records"); separators and joining words at the edges go.
 * Where no name of the target begins or ends it, or nothing would be left, the whole name.
 */
export function distinguishingTitle(name: string, targetNames: readonly string[]): string {
  const words = name.trim().split(/\s+/u);
  const keys = words.map(foldKey);
  let best: string | null = null;
  for (const t of [...new Set(targetNames)].sort((a, b) => b.length - a.length)) {
    const tk = t.trim().split(/\s+/u).map(foldKey).filter(Boolean);
    if (!tk.length || tk.length >= words.length) continue;
    const at = (i: number) => tk.every((k, j) => keys[i + j] === k);
    let rest: string[] | null = null;
    if (at(0)) rest = words.slice(tk.length);
    else if (at(words.length - tk.length)) rest = words.slice(0, words.length - tk.length);
    if (!rest) continue;
    const edge = (w: string) => !foldKey(w) || EDGE_WORDS.has(foldKey(w));
    while (rest.length && edge(rest[0]!)) rest.shift();
    while (rest.length && edge(rest.at(-1)!)) rest.pop();
    if (rest.length) {
      best = rest.join(' ');
      break;
    }
  }
  return best ?? name.trim();
}

/** W3b amendment: the local refs a list of operations makes (`$ref` → the operation it comes from, in words). */
export function localRefs(ops: readonly Op[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const op of ops) {
    const r = op as { ref?: string; firstLife?: string };
    const what =
      op.op === 'create_entity'
        ? `${op.type} “${op.name}”`
        : op.op === 'use_entity'
          ? `the existing entity ${op.entity}`
          : op.op === 'create_document'
            ? `document “${op.name}”`
            : op.op.replace(/_/g, ' ');
    if (r.ref) out[r.ref] = what;
    if (op.op === 'create_entity' && r.firstLife) out[r.firstLife] = `first life of “${op.name}”`;
    if (op.op === 'retype' && r.firstLife) out[r.firstLife] = `first life of ${op.entity}`;
  }
  return out;
}

/**
 * W3b (ADR 0114), exported for W4c.2 (ADR 0123): the entities a new entity's name is a near-duplicate of: the same name
 * once case, diacritics, hyphens, “al-” and spacing are ignored (any type), or within a small edit distance of a name of
 * the same type. The reader asks the owner about these before making the entity (“Is this the same as …?”).
 */
export function nearDuplicates(
  db: Database,
  wikiId: number,
  name: string,
  type: string,
): { same: boolean; near: { uid: string; name: string; type: string; written: string }[] } {
  const norm = normName(name);
  if (!norm) return { same: false, near: [] };
  const found = new NameDictionary(db, wikiId).lookup(name);
  const near: { uid: string; name: string; type: string; written: string }[] = found.map((e) => ({
    uid: e.uid,
    name: e.name,
    type: e.type,
    written: name,
  }));
  const limit = nearLimit(norm);
  if (!near.length && limit > 0) {
    for (const r of db
      .prepare<[number, string], { value_text: string; uid: string; display_name: string; type_key: string }>(
        `SELECT DISTINCT f.value_text, e.uid, e.display_name, e.type_key FROM entities e
           JOIN facts f ON f.subject_id = e.id AND f.property IN ('name', 'alias') AND f.deleted = 0
          WHERE e.wiki_id = ? AND e.type_key = ? AND e.deleted = 0 AND f.value_text IS NOT NULL`,
      )
      .all(wikiId, type)) {
      const other = normName(r.value_text);
      if (Math.abs(other.length - norm.length) > limit) continue;
      const d = editDistance(norm, other, limit);
      if (d > 0 && d <= limit && !near.some((n) => n.uid === r.uid))
        near.push({ uid: r.uid, name: r.display_name, type: r.type_key, written: r.value_text });
      if (near.length >= 5) break;
    }
  }
  return { same: found.length > 0, near };
}

/** “a Character”, “an Artefact”. */
const anA = (label: string) => `${/^[aeiou]/i.test(label) ? 'an' : 'a'} ${label}`;
