import type { ParsedEvent } from '../core/skill-events.js';
import type { SkillCharacter } from '../core/skill-character.js';
import { refund, spend } from '../core/skill-xp.js';
import { requireRule } from '../core/values.js';
import type { Graph, GraphRef, GraphResolver } from './definitions.js';
import {
  checkRevision,
  emptyInvestment,
  evidence,
  factRace,
  factReason,
  purchasePaths,
  type Purchase,
} from './state.js';

function remove(s: SkillCharacter, selected: Purchase[], eventId: string, reason?: 'ROOTLESS') {
  const removed = new Set(selected);
  for (const p of removed) {
    requireRule(p.currency !== 'divine', 'DIVINE_PERMANENT');
    s.investment!.removals.push({ purchase: p, eventId, ...(reason ? { reason } : {}) });
    if (p.price > 0n) refund(s, p.currency, p.price, eventId);
  }
  s.investment!.purchases = s.investment!.purchases.filter((p) => !removed.has(p));
}
export function removeRace(s: SkillCharacter, resolve: GraphResolver, eventId: string) {
  const inv = s.investment;
  if (!inv) return;
  remove(
    s,
    inv.purchases.filter((p) => resolve(p).raceId === s.race),
    eventId,
  );
  inv.facts = inv.facts.filter((f) => f.raceId !== s.race);
}

function removalPaths(s: SkillCharacter, g: Graph) {
  return { valid: purchasePaths(s, g).routes, possible: purchasePaths(s, g, true).routes };
}
function prune(
  s: SkillCharacter,
  g: Graph,
  before: ReturnType<typeof removalPaths>,
  id: string,
  fullReset = false,
) {
  // BFS already computes the connectivity fixpoint, including terminal
  // qualifier links. Re-evaluate after each batch of actual removals.
  for (;;) {
    const after = removalPaths(s, g);
    const lost = s.investment!.purchases.filter((p) => {
      if (p.basis === 'independent' || p.graphId !== g.graphId || after.valid.has(p.nodeId)) return false;
      const possible = after.possible.get(p.nodeId) ?? [];
      if (before.valid.has(p.nodeId)) {
        requireRule(fullReset || !possible.length, 'PRUNING_QUALIFICATION_UNKNOWN');
        return true;
      }
      const prior = before.possible.get(p.nodeId) ?? [];
      requireRule(
        fullReset || prior.every((root) => possible.includes(root)),
        'PRUNING_QUALIFICATION_UNKNOWN',
      );
      return false;
    });
    if (!lost.length) break;
    remove(s, lost, id, 'ROOTLESS');
  }
}
function remember(s: SkillCharacter, ref: GraphRef) {
  checkRevision(s, ref);
  if (!s.investment!.revisions.some((r) => r.graphId === ref.graphId))
    s.investment!.revisions.push({ ...ref });
}

export function applyGraphEvent(s: SkillCharacter, e: ParsedEvent, resolve: GraphResolver) {
  const inv = (s.investment ??= emptyInvestment());
  const b = e.body,
    id = e.eventId;
  switch (b.type) {
    case 'life.begin':
      requireRule(!inv.lives.includes(b.lifeId), 'LIFE_ALREADY_RECORDED');
      inv.lives.push(b.lifeId);
      break;
    case 'qualification.set': {
      const prior = evidence(s, b.fact);
      const raceId = factRace(s, b.fact);
      requireRule(!raceId || raceId === s.race, 'RACE_MISMATCH');
      const next = {
        ...b.fact,
        ...(raceId ? { raceId } : {}),
        status: b.status,
        eventId: id,
        ever: b.status === 'present' || !!prior?.ever,
      };
      if (prior) Object.assign(prior, next);
      else inv.facts.push(next);
      break;
    }
    case 'condition.gain': {
      const prior = inv.conditions.find((c) => c.id === b.conditionId);
      requireRule(!prior?.present, 'CONDITION_ALREADY_PRESENT');
      const next = { id: b.conditionId, gain: id, used: false, present: true };
      if (prior) Object.assign(prior, next);
      else inv.conditions.push(next);
      break;
    }
    case 'condition.lose': {
      const c = inv.conditions.find((c) => c.id === b.conditionId);
      requireRule(c?.present, 'CONDITION_NOT_ATTESTED');
      remove(
        s,
        inv.purchases.filter((p) => resolve(p).conditionId === c.id),
        id,
      );
      c.present = false;
      break;
    }
    case 'node.purchase':
    case 'system.grant': {
      const g = resolve(b.graph),
        n = g.node(b.nodeId);
      remember(s, b.graph);
      const record = { ...b.graph, nodeId: n.nodeId, eventId: id, currency: g.currency };
      if (b.type === 'system.grant') {
        requireRule(n.category === 'system', 'SYSTEM_NODE_REQUIRED');
        const unmet = n.purchasePredicates.flatMap((f) => factReason(s, f));
        requireRule(!unmet.length, unmet.join(', '));
        const prior = inv.purchases.find((p) => p.graphId === g.graphId && p.nodeId === n.nodeId);
        if (prior) {
          requireRule(prior.basis === 'skill-dependent' && b.basis === 'independent', 'ALREADY_GRANTED');
          prior.basis = b.basis;
        } else inv.purchases.push({ ...record, price: 0n, basis: b.basis });
        break;
      }
      requireRule(b.price === n.price && b.currency === g.currency, 'PURCHASE_TERMS_MISMATCH');
      const state = purchasePaths(s, g).nodeState(n.nodeId);
      requireRule(state.eligible, state.eligibilityReasons.join(', '));
      requireRule(
        n.mastery ? n.mastery.options.some((o) => o.id === b.choice) : b.choice === undefined,
        'INVALID_MASTERY_CHOICE',
      );
      spend(s, g.currency, n.price, id);
      inv.purchases.push({ ...record, price: n.price, ...(b.choice ? { choice: b.choice } : {}) });
      if (g.kind === 'ascendant' && !inv.choices.includes(g.graphId)) inv.choices.push(g.graphId);
      break;
    }
    case 'reset.mortal': {
      const life = inv.lives.at(-1);
      requireRule(!s.completed && life && !inv.usedLives.includes(life), 'MORTAL_RESET_UNAVAILABLE');
      // Cut invested entrances first so downstream refunds carry the D13 cause.
      // A full reset also releases alternate-rooted and already dormant investments.
      for (const ref of inv.revisions) {
        const g = resolve(ref);
        if (g.currency === 'divine') continue;
        const before = removalPaths(s, g);
        const entrances = new Set(g.roots.flatMap((root) => [...g.neighbours(root.rootId)]));
        remove(
          s,
          inv.purchases.filter(
            (p) => p.graphId === g.graphId && entrances.has(p.nodeId) && p.basis !== 'independent',
          ),
          id,
        );
        prune(s, g, before, id, true);
      }
      remove(
        s,
        inv.purchases.filter((p) => p.currency !== 'divine' && p.basis !== 'independent'),
        id,
      );
      inv.usedLives.push(life);
      inv.classId = b.classId;
      inv.choices = [];
      break;
    }
    case 'reset.racial': {
      const g = resolve(b.graph);
      checkRevision(s, g);
      const c = inv.conditions.find((c) => c.id === g.conditionId);
      requireRule(
        g.kind === 'condition' && c?.present && c.gain === b.gainEventId && !c.used,
        'RACIAL_RESET_UNAVAILABLE',
      );
      remove(
        s,
        inv.purchases.filter((p) => p.currency === 'racial'),
        id,
      );
      c.used = true;
      break;
    }
    case 'respec.divine-free': {
      requireRule(s.completed, 'APOTHEOSIS_REQUIRED');
      if (!b.remove) {
        remove(
          s,
          inv.purchases.filter((p) => p.currency !== 'divine' && p.basis !== 'independent'),
          id,
        );
        inv.choices = [];
        break;
      }
      const affected = new Map<Graph, ReturnType<typeof removalPaths>>();
      const selected = b.remove.map((item) => {
        const g = resolve(item.graph);
        checkRevision(s, g);
        const p = inv.purchases.find((p) => p.graphId === g.graphId && p.nodeId === item.nodeId);
        requireRule(p && p.currency !== 'divine' && p.basis !== 'independent', 'NOT_REMOVABLE');
        if (!affected.has(g)) {
          affected.set(g, removalPaths(s, g));
        }
        return p;
      });
      remove(s, selected, id);
      for (const [g, reachable] of affected) prune(s, g, reachable, id);
      inv.choices = inv.choices.filter((choice) => inv.purchases.some((p) => p.graphId === choice));
      break;
    }
    default:
      throw new Error('unsupported graph event');
  }
}
