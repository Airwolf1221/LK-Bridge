import type { Stats } from './values.js';
export type Json = string | boolean | null | Json[] | { [key: string]: Json };
export interface Attestation {
  requirement: string;
  decidedBy: string;
  evidence: string[];
}
export interface Action {
  eventId: string;
  type: string;
  kumikanDate: string;
  inputs: Json;
  supersedes?: string;
}
export interface LedgerEvent extends Action {
  seq: string;
  prevHash: string | null;
  attestations: Attestation[];
  stateDigest: string;
}
export interface Ability {
  id: string;
  type: 'Passive' | 'Active';
  costs: { stamina: string; ap: string };
  sustained?: boolean;
  hidden: boolean;
  from: string[];
  exclusiveWith: string[];
  requirements: string[];
  useRequirements?: string[];
}
export interface Holding {
  id: string;
  type: Ability['type'];
  source: string;
  lineage: string[];
  exempt: boolean;
}
export interface Account {
  balance: bigint;
  bank: bigint;
  discarded: bigint;
}
export interface Pool {
  current: bigint;
  max: bigint;
}
export interface Character<M> {
  cap: bigint;
  summary: Record<string, Json>;
  staminaAsOf: string | null;
  sustained: { eventId: string; ability: string }[];
  race: string;
  facts: Record<string, Json>;
  personalFacts: string[];
  adult: boolean;
  soul: boolean;
  stats: Stats;
  contributions: { source: string; eventId: string; values: Stats }[];
  hp: Pool;
  ap: Pool | null;
  stamina: Pool;
  model: M;
  accounts: Record<string, Account>;
  holdings: Holding[];
  pending: { id: string; source: string; exempt: boolean }[];
  closed: string[];
  disclosed: string[];
  raceChange: string | null;
}
export interface Check {
  pass: boolean;
  reason: string;
}
export interface Context<M> {
  state: Character<M>;
  action: Action;
  definitions: Definitions<M>;
  check: (condition: unknown, reason: string) => void;
  attest: (requirement: string) => void;
  qualify: (requirement: string) => void;
}
export interface AdvancementModel<M> {
  id: string;
  initial: () => M;
  actions: readonly string[];
  apply: (ctx: Context<M>) => void;
  levelTerm: (state: Character<M>) => bigint;
  cap: (state: Character<M>) => bigint;
  slots: (state: Character<M>) => { Passive: bigint; Active: bigint; exempt: bigint };
  xpCost: (state: Character<M>, account: string) => bigint;
  gate: (state: Character<M>, account: string) => 'open' | 'temporary' | 'closed';
  collections: (state: Character<M>) => Record<string, string[]>;
  fields: (state: Character<M>) => Record<string, Json>;
}
export interface Definitions<M> {
  model: AdvancementModel<M>;
  abilities: readonly Ability[];
  predicates?: ReadonlyMap<string, (state: Readonly<Character<M>>) => boolean>;
}
export interface Snapshot<M> {
  state: Character<M>;
  events: readonly LedgerEvent[];
}
