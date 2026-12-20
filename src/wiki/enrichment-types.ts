export type Reason =
  | { kind: 'owner'; origin: string; note: string | null; at: number }
  | { kind: 'never' }
  | { kind: 'partly' | 'skipped'; note: string }
  | { kind: 'own'; revision: string; revisions: string[] }
  | { kind: 'checklist'; revision: string | null }
  | { kind: 'connected'; entity: string; name: string; revision: string; revisions: string[] };
