/**
 * E1 (ADR 0146): the enrichment checklists the bridge seeds, once, from the owner's enrichment prompt (its per-type
 * sections, brought up to date with the schema). Each becomes the type's `checklist`, the owner's to change on the Types
 * page or through `wiki_type` `change_type`; `wiki_guide` topic `enrichment` with the type gives it, then the type's
 * fields. Culture, religion, magic and species share one text, adjusted to the type.
 */

/** The seeded checklists by type key, in the order the owner's prompt gives them. */
export const SEED_CHECKLISTS: Readonly<Record<string, string>> = {
  character: [
    '- Names: birth, chosen, married and regnal names; the given name and surname as separate facts. A surname “None established (mononym)” is unresolved: settle it only from canon or the owner’s answer.',
    '- Pronouns: each life’s, where the prose consistently uses them; lifelong unless the canon dates a change.',
    '- Levels: person or one life, as each field says.',
    '- Life: born and died are moments (a death later undone has an end); fate, living and life_state are dated phases; every fact of a life sits within its dates.',
    '- Belonging, dated: nationality, residence, allegiance, member of, titles, offices (an office is an entity).',
    '- Lives: each incarnation has its own birth, death, names and facts; move any fact on the wrong one; put lives in order (order_lives) if recorded out of order.',
    '- Appearance: check wiki_image first; approved art is canon. On unidentified images set depicts, outfit and period (never authority); outfits are entities.',
    '- Relationships: each significant one is a relationship entity (find it first), with dated phases.',
    '- Right result: names dated across every life; dozens of facts and events; every relationship phased; many stubs with facts.',
  ].join('\n'),
  polity: [
    '- Names: every name, dated. A revived state is its own entity, linked to its predecessor.',
    '- Lifecycle: conceived, planned, founded, reformed and dissolved, each as an event.',
    '- Dated and separate: contained_in, controlled_by, sovereign, claimed_by.',
    '- Capital: dated, with every move. Population: dated figures, the basis in the note.',
    '- Rulers: offices are entities (of = the polity), held by each ruler as a dated fact. Dynasties are institutions.',
    '- Territory: controlled_by and sovereign on each place it holds, dated.',
    '- Its institutions (courts, armies, councils), with seat and lifecycle.',
    '- Wars, treaties, vassalage: each as an event, with sides, outcome and the facts they change.',
    '- Maps: its regions linked to it and dated (wiki_map); never move them.',
    '- Right result: its whole history as dated names, capitals, rulers, territory and events.',
  ].join('\n'),
  place: [
    '- Names: every name, dated (Khvar-Vasi before Altan-Saray).',
    '- Dated and separate: contained_in, controlled_by, sovereign, claimed_by.',
    '- Lifecycle: founding, destruction and rebuilding, as events.',
    '- What lies within it, and the events that happened there.',
    '- Maps: its pins and regions linked to it (wiki_map); never move them.',
    '- Right result: its whole history dated.',
  ].join('\n'),
  institution: [
    '- Lifecycle: conceived, planned, established, activated, relocated, reformed and dissolved, as events.',
    '- Seat: dated.',
    '- Offices: of = the institution, with their holders dated.',
    '- Members: member_of on each character, dated. Headcount and annual intake: dated figures.',
    '- Schedule: working hours and duty rotations as recurring dates.',
  ].join('\n'),
  event: [
    '- Its date: a moment or a span, with a time of day where the canon gives one (Arkona’s day has 30 hours).',
    '- Every participant and place, each participant with its role and, in a conflict, its side.',
    '- Outcome, casualties and forces where the canon states them: one fact per figure, the note saying whose and how exact; never split a total.',
    '- What led to it and followed: as events of their own.',
    '- Every fact it changed (an office begun, a phase, a death, sovereignty) exists and agrees with its date.',
  ].join('\n'),
  relationship: [
    '- Participants: all of them.',
    '- Phases: dated across its whole history, each starting on the event that changed it.',
    '- Its events: with both participants.',
    '- Agreement: each participant’s own facts agree with it.',
  ].join('\n'),
  ceremony: [
    '- When it is held: recurring dates (every year on a day, every week on a weekday, with times), each for the years it applied.',
    '- Where it is held, who presides and who takes part, as facts or as its events.',
    '- Its origin, as an event.',
  ].join('\n'),
  artefact: [
    '- Holders: held_by for every holder, dated.',
    '- Maker, commissioner, where it is kept, and what it is made from.',
    '- Creation, loss and destruction, as events.',
  ].join('\n'),
  vessel: [
    '- Class, armament, complement, commander (dated), home port, service status and operator.',
    '- Voyages and battles, as events.',
  ].join('\n'),
  culture: [
    '- Origin, as an event.',
    '- The links the canon ties to it: homeland, peoples, what it is part of, what it grew out of.',
    '- Who belongs to it, recorded on them (culture).',
  ].join('\n'),
  religion: [
    '- Origin, as an event.',
    '- The links the canon ties to it: homeland, peoples, what it is part of, what it grew out of.',
    '- Who practises it, recorded on them (religion).',
  ].join('\n'),
  magic: [
    '- Origin, as an event.',
    '- The links the canon ties to it: homeland, peoples, what it is part of, what it grew out of.',
    '- Who practises it, recorded on them (practises).',
  ].join('\n'),
  species: [
    '- Origin, as an event.',
    '- The links the canon ties to it: homeland, peoples, what it is part of, what it grew out of.',
    '- Who belongs to it, recorded on them (species).',
  ].join('\n'),
};
