export type Reason =
  | { kind: 'owner'; origin: string; note: string | null; at: number }
  | { kind: 'never' }
  | { kind: 'own'; revision: string; revisions: string[] }
  | { kind: 'checklist'; revision: string | null };
export interface Check {
  neighbour: number;
  oldest: number;
  baseline: number;
  entity: string;
  name: string;
  revision: string;
  revisions: string[];
}

export interface EnrichmentCounts {
  type: string;
  label: string;
  due: number;
  enriched: number;
  never: number;
  checks: number;
  inProgress: number;
}
