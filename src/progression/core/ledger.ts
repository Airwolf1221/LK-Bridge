import { empty, mechanics, refresh } from './mechanics.js';
import { digest, name, nat, requireRule } from './values.js';
import type { Action, Attestation, Character, Check, Definitions, LedgerEvent, Snapshot } from './types.js';
type ChainLink = Pick<LedgerEvent, 'eventId' | 'seq' | 'prevHash'>;
export function appendCheck<T extends ChainLink>(ledgerTail: T | { events: readonly T[] } | null, event: T) {
  const history = ledgerTail && 'events' in ledgerTail ? ledgerTail.events : [];
  const tail = ledgerTail && 'eventId' in ledgerTail ? ledgerTail : (history.at(-1) ?? null);
  const prior = tail?.eventId === event.eventId ? tail : history.find((e) => e.eventId === event.eventId);
  if (prior) {
    requireRule(digest(prior) === digest(event), 'event id collision');
    return 'duplicate';
  }
  requireRule(nat.parse(event.seq) === BigInt(tail?.seq ?? 0) + 1n, 'stale sequence');
  requireRule(event.prevHash === (tail ? digest(tail) : null), 'stale previous hash');
  return 'append';
}
function apply<M>(s: Character<M>, a: Action, att: Attestation[], d: Definitions<M>, checks: Check[]) {
  const check = (v: unknown, reason: string) => {
    checks.push({ pass: Boolean(v), reason });
    requireRule(v, reason);
  };
  const attest = (r: string) =>
    check(
      att.some(
        (t) =>
          t.requirement === r &&
          t.decidedBy === 'owner' &&
          t.evidence.length &&
          t.evidence.every((e) => e.trim()),
      ),
      'attestation required: ' + r,
    );
  name.parse(a.eventId);
  name.parse(a.kumikanDate);
  if (a.supersedes !== undefined) name.parse(a.supersedes);
  check(s.race || a.type === 'core.create', 'create character first');
  const qualify = (r: string) => {
    const predicate = d.predicates?.get(r);
    if (r.startsWith('predicate.')) check(predicate && predicate(s), r);
    else attest(r);
  };
  const ctx = { state: s, action: a, definitions: d, check, attest, qualify };
  if (a.type.startsWith('core.')) mechanics(ctx);
  else {
    check(
      a.type.startsWith(d.model.id + '.') && d.model.actions.includes(a.type),
      'unsupported model action',
    );
    d.model.apply(ctx);
  }
  refresh(s, d);
}
function corrected<M>(events: readonly LedgerEvent[], d: Definitions<M>, checks: Check[]) {
  const active: LedgerEvent[] = [];
  for (const e of events) {
    if (!e.supersedes) {
      active.push(e);
      continue;
    }
    const pos = active.findIndex((x) => x.eventId === e.supersedes);
    requireRule(pos >= 0, 'correction target is absent or superseded');
    active[pos] = e;
  }
  const state = empty(d);
  for (const e of active) apply(state, e, e.attestations, d, checks);
  return state;
}
export function plan<M>(snap: Snapshot<M>, action: Action, attestations: Attestation[], d: Definitions<M>) {
  const checks: Check[] = [];
  try {
    const tail = snap.events.at(-1);
    requireRule(
      digest(snap.state) === (tail?.stateDigest ?? digest(empty(d))),
      'snapshot state digest mismatch',
    );
    const event: LedgerEvent = {
      ...structuredClone(action),
      attestations: structuredClone(attestations),
      seq: String(BigInt(tail?.seq ?? 0) + 1n),
      prevHash: tail ? digest(tail) : null,
      stateDigest: '',
    };
    const prior = snap.events.find((e) => e.eventId === action.eventId);
    if (prior) {
      requireRule(
        digest({ ...prior, seq: event.seq, prevHash: event.prevHash, stateDigest: '' }) === digest(event),
        'event id collision',
      );
      return { checks: [{ pass: true, reason: 'duplicate' }], event: prior, newState: snap, refusals: [] };
    }
    const events = [...snap.events, event];
    const state = action.supersedes ? corrected(events, d, checks) : structuredClone(snap.state);
    if (!action.supersedes) apply(state, event, attestations, d, checks);
    event.stateDigest = digest(state);
    return { checks, event, newState: { state, events }, refusals: [] };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (!checks.some((x) => !x.pass)) checks.push({ pass: false, reason });
    return { checks, event: null, newState: snap, refusals: [reason] };
  }
}
export function replay<M>(events: readonly LedgerEvent[], d: Definitions<M>): Snapshot<M> {
  let snap: Snapshot<M> = { state: empty(d), events: [] };
  for (const e of events) {
    if (appendCheck(snap, e) === 'duplicate') continue;
    const result = plan(snap, e, e.attestations, d);
    requireRule(result.event, result.refusals.join(', '));
    requireRule(result.event.stateDigest === e.stateDigest, 'state digest mismatch');
    snap = result.newState;
  }
  return snap;
}
