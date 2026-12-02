import { noGraphs, type GraphResolver } from '../skills/definitions.js';
import { appendCheck } from './ledger.js';
import { reduceEvent, type SkillCharacter } from './skill-character.js';
import { eventSchema, type SkillEvent } from './skill-events.js';
import { noVariants, type RacialVariantRegistry } from './racial-variants.js';
import { resolveRules, skillsV2 } from './skill-rules.js';
import { digest, requireRule } from './values.js';

type PinnedSkillEvent = SkillEvent & { ruleVersion: string };
export interface RecordEntry extends PinnedSkillEvent {
  seq: string;
  prevHash: string | null;
  ruleDigest: string;
  stateDigest: string;
}
export interface SkillSnapshot {
  state: SkillCharacter | null;
  events: readonly RecordEntry[];
}
export const emptyLedger = (): SkillSnapshot => ({ state: null, events: [] });

export function skillCommand(record: RecordEntry): PinnedSkillEvent {
  const { eventId, at, source, ruleVersion, expectedHead, orderUnknownWith, body } = record;
  return {
    eventId,
    at,
    source,
    ruleVersion,
    ...(expectedHead === undefined ? {} : { expectedHead }),
    ...(orderUnknownWith ? { orderUnknownWith } : {}),
    body,
  };
}
type Resolve = typeof resolveRules;
export function ledgerRules(snap: SkillSnapshot, resolve: Resolve = resolveRules) {
  return resolve(snap.events.at(-1)?.ruleVersion ?? skillsV2.version);
}

function parse(event: PinnedSkillEvent) {
  return { ...eventSchema.parse(event), ruleVersion: event.ruleVersion };
}
function outcome(
  previous: SkillCharacter | null,
  events: PinnedSkillEvent[],
  resolve: Resolve,
  graphs: GraphResolver,
  variants: RacialVariantRegistry,
) {
  let state = structuredClone(previous);
  try {
    for (const e of events) state = reduceEvent(state, parse(e), resolve, graphs, variants);
    requireRule(state, 'missing character');
    // Compare attributable effects. The serialisation order itself is under examination.
    const byId = (a: { eventId: string }, b: { eventId: string }) =>
      a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0;
    state.awards.sort(byId);
    for (const a of Object.values(state.currencies)) a.history.sort(byId);
    const byAction = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    state.actions.active.sort(byAction);
    state.actions.cooldowns.sort(byAction);
    return digest(state);
  } catch (error) {
    return 'refusal:' + String(error);
  }
}
function checkOrders(
  history: readonly RecordEntry[],
  event: PinnedSkillEvent,
  resolve: Resolve,
  graphs: GraphResolver,
  variants: RacialVariantRegistry,
) {
  if (!event.orderUnknownWith) return;
  const positions = event.orderUnknownWith.map((id) => {
    const index = history.findIndex((e) => e.eventId === id);
    requireRule(index >= 0, 'ORDER_UNRESOLVED');
    return index;
  });
  const start = Math.min(...positions);
  let prefix: SkillCharacter | null = null;
  for (const e of history.slice(0, start))
    prefix = reduceEvent(prefix, parse(skillCommand(e)), resolve, graphs, variants);
  const suffix = history.slice(start).map(skillCommand);
  const expected = outcome(prefix, [...suffix, event], resolve, graphs, variants);
  // Preserve earlier events' relative order; try every position across the disputed interval.
  for (let i = 0; i < suffix.length; i++) {
    const candidate = [...suffix.slice(0, i), event, ...suffix.slice(i)];
    requireRule(outcome(prefix, candidate, resolve, graphs, variants) === expected, 'ORDER_UNRESOLVED');
  }
}
export function appendSkill(
  snap: SkillSnapshot,
  event: SkillEvent,
  resolve: Resolve = resolveRules,
  graphs: GraphResolver = noGraphs,
  variants: RacialVariantRegistry = noVariants,
): SkillSnapshot {
  const prior = snap.events.find((e) => e.eventId === event.eventId);
  const tail = snap.events.at(-1);
  const pinned = {
    ...event,
    ruleVersion:
      event.ruleVersion === undefined
        ? (prior?.ruleVersion ?? tail?.ruleVersion ?? skillsV2.version)
        : event.ruleVersion,
  };
  if (prior) {
    requireRule(digest(skillCommand(prior)) === digest(pinned), 'CONFLICT');
    return snap;
  }
  const parsed = parse(pinned);
  requireRule(
    tail ? digest(snap.state) === tail.stateDigest : snap.state === null,
    'snapshot state digest mismatch',
  );
  if (event.expectedHead !== undefined)
    requireRule(event.expectedHead === (tail ? digest(tail) : null), 'STALE_HEAD');
  checkOrders(snap.events, pinned, resolve, graphs, variants);
  const state = reduceEvent(structuredClone(snap.state), parsed, resolve, graphs, variants);
  const entry: RecordEntry = {
    ...structuredClone(pinned),
    seq: String(BigInt(tail?.seq ?? 0) + 1n),
    prevHash: tail ? digest(tail) : null,
    ruleDigest: resolve(parsed.ruleVersion).digest,
    stateDigest: digest(state),
  };
  return { state, events: [...snap.events, entry] };
}
export function replaySkills(
  history: readonly RecordEntry[],
  resolve: Resolve = resolveRules,
  graphs: GraphResolver = noGraphs,
  variants: RacialVariantRegistry = noVariants,
) {
  let snap = emptyLedger();
  for (const e of history) {
    if (appendCheck(snap, e) === 'duplicate') continue;
    requireRule(resolve(e.ruleVersion).digest === e.ruleDigest, 'rule digest mismatch');
    snap = appendSkill(snap, skillCommand(e), resolve, graphs, variants);
    requireRule(digest(snap.events.at(-1)) === digest(e), 'record digest mismatch');
  }
  return snap;
}
