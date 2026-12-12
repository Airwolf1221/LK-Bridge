/**
 * W2b (ADR 0108, part 4 item 3): the wiki's generated views, which a mention's words or a typed link may point at in
 * place of an entity or a document. A view is generated from the wiki's own records, never stored as prose.
 *
 * - `chronology`: every dated event of the wiki in date order (what LegendKeeper's Universal Chronology page was,
 *   generated there from the timelines). Address `wiki:view/chronology`; `wiki_read` reads it, paged.
 */
export const WIKI_VIEWS = ['chronology'] as const;
export type WikiView = (typeof WIKI_VIEWS)[number];

export const viewHref = (v: WikiView): string => `wiki:view/${v}`;

/** The view an address names (`wiki:view/<name>`), or null. */
export function viewOf(href: string): WikiView | null {
  const m = /^wiki:view\/([a-z]+)$/.exec(href);
  return m && (WIKI_VIEWS as readonly string[]).includes(m[1]!) ? (m[1] as WikiView) : null;
}
