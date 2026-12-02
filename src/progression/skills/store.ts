import {
  appendSkill,
  emptyLedger,
  ledgerRules,
  replaySkills,
  type RecordEntry,
  type SkillSnapshot,
} from '../core/skill-ledger.js';
import type { SkillEvent } from '../core/skill-events.js';
import { noVariants, type RacialVariantRegistry } from '../core/racial-variants.js';
import { digest, requireRule } from '../core/values.js';
import { graphRegistry, type Graph } from './definitions.js';
import { skillProjection, holderView, holderSearch, type SkillProjection } from './views.js';

type Head = string | null;
const headOf = (s: SkillSnapshot): Head => (s.events.length ? digest(s.events.at(-1)) : null);

export interface StoredSkillProjection {
  head: Head;
  data: SkillProjection;
}

export class MemorySkillStore {
  private readonly streams = new Map<string, SkillSnapshot>();
  private readonly resolve;
  private readonly graphs;
  constructor(
    graphs: readonly Graph[],
    private readonly projections = new Map<string, StoredSkillProjection>(),
    private readonly variants: RacialVariantRegistry = noVariants,
  ) {
    this.graphs = [...graphs];
    requireRule(new Set(graphs.map((g) => g.graphId)).size === graphs.length, 'ambiguous graph version');
    this.resolve = graphRegistry(...graphs);
  }
  private snapshot(id: string) {
    return this.streams.get(id) ?? emptyLedger();
  }
  private project(s: SkillSnapshot) {
    return skillProjection(s, this.graphs, this.resolve);
  }
  read(characterId: string) {
    const snap = this.snapshot(characterId);
    const sources = new Map(snap.events.map((e) => [e.eventId, e.source]));
    const s = snap.state;
    const rules = ledgerRules(snap);
    return structuredClone({
      characterId,
      head: headOf(snap),
      rule: { version: rules.version, digest: rules.digest },
      graphs: this.graphs.map(({ graphId, version, digest }) => ({ graphId, version, digest })),
      facts: {
        race: s?.race,
        ...(s?.variant ? { variant: s.variant } : {}),
        soul: s?.soul,
        regime: s?.xp.regime,
        completed: s?.completed,
        classId: s?.investment?.classId,
        lives: s?.investment?.lives ?? [],
        conditions: s?.investment?.conditions ?? [],
        qualifications: (s?.investment?.facts ?? []).map((f) => ({ ...f, source: sources.get(f.eventId) })),
      },
    });
  }
  character(id: string) {
    const snapshot = () => this.snapshot(id);
    const readback = () => {
      const snap = replaySkills(snapshot().events, undefined, this.resolve, this.variants);
      const observed = this.project(snap);
      const saved = this.projections.get(id);
      const stored = saved?.data ?? null;
      return structuredClone({
        head: headOf(snap),
        storedHead: saved?.head ?? null,
        matches: headOf(snap) === (saved?.head ?? null) && digest(observed) === digest(stored),
        observed,
        stored,
      });
    };
    const validate = (action: SkillEvent) => {
      const prior = snapshot();
      const before = this.project(prior);
      const event = structuredClone({
        ...action,
        expectedHead: action.expectedHead === undefined ? headOf(prior) : action.expectedHead,
      });
      try {
        const next = appendSkill(prior, event, undefined, this.resolve, this.variants);
        return structuredClone({
          ok: true as const,
          event,
          diff: { before, after: this.project(next), appended: next.events.slice(prior.events.length) },
          reasons: [],
        });
      } catch (error) {
        return structuredClone({
          ok: false as const,
          event,
          diff: { before, after: before, appended: [] },
          reasons: [error instanceof Error ? error.message : String(error)],
        });
      }
    };
    return {
      read: () => this.read(id),
      validate,
      dryRun: validate,
      commit: (event: SkillEvent, expectedHead: Head) => {
        const prior = snapshot();
        if (
          (event.expectedHead !== undefined && event.expectedHead !== expectedHead) ||
          (!prior.events.some((e) => e.eventId === event.eventId) && headOf(prior) !== expectedHead)
        )
          throw new Error('CONFLICT');
        const next = appendSkill(prior, event, undefined, this.resolve, this.variants);
        if (next === prior) return { head: headOf(prior), appended: false };
        const projection = this.project(next);
        // Synchronous compare-and-append is the in-memory writer boundary.
        this.streams.set(id, next);
        this.projections.set(id, { head: headOf(next), data: structuredClone(projection) });
        return { head: headOf(next), appended: true };
      },
      ledger: (): readonly RecordEntry[] => structuredClone(snapshot().events),
      readback,
      reconcile: () => {
        const checked = readback();
        if (!checked.matches) this.projections.set(id, { head: checked.head, data: checked.observed });
        return readback();
      },
      authorView: () => ({
        ...this.read(id),
        definitions: this.graphs.map(({ node: _node, neighbours: _neighbours, ...g }) => structuredClone(g)),
        projection: structuredClone(this.project(snapshot())),
      }),
      holderView: () => structuredClone(holderView(this.project(snapshot()), this.graphs)),
      holderSearch: () => holderSearch(holderView(this.project(snapshot()), this.graphs)),
    };
  }
}

export type SkillOperations = ReturnType<MemorySkillStore['character']>;
