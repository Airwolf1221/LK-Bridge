export type Kind =
  | 'events'
  | 'reviews'
  | 'workstreams'
  | 'entities'
  | 'pages'
  | 'names'
  | 'descriptions'
  | 'points'
  | 'documents'
  | 'tabs'
  | 'wikiDocuments'
  | 'images'
  | 'depicted'
  | 'maps'
  | 'collections'
  | 'timelines'
  | 'types'
  | 'findings'
  | 'questions'
  | 'feedback'
  | 'batches'
  | 'progress'
  | 'mentions'
  | 'restored'
  | 'renamed'
  | 'retyped';
type Pair = [string, string];
export type Groups =
  'owned' | 'facts' | 'inserted' | 'changed' | 'moved' | 'deleted' | 'features' | 'depictions';
export type WikiScope = Partial<Record<Kind, string[] | 'many'> & Record<Groups, Pair[] | 'many'>> & {
  /** Deleted id and its replacement, if any. A rename keeps its id. */
  gone?: [string, string | null][] | 'many';
};
