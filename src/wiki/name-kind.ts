/** ADR 0154. A classification supplied for one name, separate from its role in name history. */
export const NAME_KINDS = ['personal', 'regnal', 'title', 'assumed'] as const;
export type NameKind = (typeof NAME_KINDS)[number];
