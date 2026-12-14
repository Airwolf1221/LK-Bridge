/**
 * W4b.1 (ADR 0120): the imported narrative pages become structured narrative documents (src/wiki/narrative.ts). Where a
 * page sat under Narratives says what it is: `<continuity> › <story> › Story Map › Act <n> Map › Chapter <n> Plan`, and
 * `<continuity> › <story> › Act <n> - <Title> › Chapter <n> - <Title>`; a continuity's Life or Chronology Map sits in
 * the continuity, or in an index named after the person whose life it maps. The old sidebars give the rest: dates,
 * POV, the Question Gate, the statuses, the collections of characters and locations.
 *
 * Pure: the importer gives the chain of indexes and the page's rows; nothing here reads a database.
 */
import { parseNarrativeName } from '../../narrative/names.js';
import type { NarrativeRules } from '../../packs/types.js';
import type { NarrativeRole } from '../narrative.js';

/** A page or index between Narratives and the page (the continuity first, the page last). */
export interface ChainNode {
  readonly id: string;
  readonly display: string;
  readonly isIndex: boolean;
}

/** What the place gives: the role, the story it belongs to and its numbers. */
export interface NarrativeShape {
  readonly role: NarrativeRole;
  readonly continuity: string;
  /** The story's title (every role but lifeMap). */
  readonly story?: string;
  /** The story index's page id (for its acts' titles). */
  readonly storyIndex?: string;
  readonly act?: number;
  readonly number?: number;
  /** A chapter's title; a life map's subject (the index it sits in), when it sits in one. */
  readonly title?: string;
}

/**
 * The shape of a narrative page from its chain under Narratives (null: not a story's page or a life map; it stays an
 * unstructured narrative document, as the root's tab named Story Map does).
 */
export function shapeOf(
  rules: Pick<NarrativeRules, 'names'>,
  chain: readonly ChainNode[],
): NarrativeShape | null {
  if (chain.length < 2) return null;
  const page = chain[chain.length - 1]!;
  const continuity = chain[0]!.display;
  const parsed = parseNarrativeName(rules as NarrativeRules, page.display, page.isIndex);
  if (!parsed) return null;
  if (parsed.kind === 'chronologyMap')
    return {
      role: 'lifeMap',
      continuity,
      ...(chain.length >= 3 && chain[1]!.isIndex ? { title: chain[1]!.display } : {}),
    };
  if (chain.length < 3 || !chain[1]!.isIndex) return null;
  const story = chain[1]!.display;
  const storyIndex = chain[1]!.id;
  // The act a plan sits under (its Act Map) or a chapter sits in (its act index).
  const actOf = (): number | undefined => {
    for (const n of chain.slice(2, -1)) {
      const p = parseNarrativeName(rules as NarrativeRules, n.display, n.isIndex);
      if (p && (p.kind === 'actMap' || p.kind === 'act') && p.n !== undefined) return p.n;
    }
    return undefined;
  };
  switch (parsed.kind) {
    case 'storyMap':
      return { role: 'story', continuity, story, storyIndex };
    case 'actMap':
      return { role: 'act', continuity, story, storyIndex, act: parsed.n! };
    case 'chapterPlan': {
      const act = actOf();
      return { role: 'plan', continuity, story, storyIndex, number: parsed.n!, ...(act ? { act } : {}) };
    }
    case 'chapter': {
      const act = actOf();
      return {
        role: 'chapter',
        continuity,
        story,
        storyIndex,
        number: parsed.n!,
        ...(parsed.title ? { title: parsed.title } : {}),
        ...(act ? { act } : {}),
      };
    }
    default:
      return null;
  }
}

/** The Question Gate field's words as a state (null: not a state it names). */
export function gateWords(text: string): 'open' | 'closed' | null {
  const t = text.trim().toLowerCase();
  if (/^open\b/.test(t)) return 'open';
  if (/^clos(?:ed|e)\b/.test(t)) return 'closed';
  return null;
}

/**
 * The LegendKeeper-era tools a guide names, for marking it superseded: the narrative and page tools the wiki's fiction
 * tools and write tools replace.
 */
export const OLD_FICTION_TOOLS = [
  'arkona_story_create',
  'arkona_chapter_plan',
  'arkona_chapter_save',
  'arkona_chapter_insert',
  'arkona_chapter_move',
  'arkona_chapter_context',
  'arkona_chapter_check',
  'arkona_promote_from_chapter',
  'arkona_create_character',
  'arkona_name_check',
  'arkona_brief',
  'arkona_as_of',
  'arkona_consistency',
  'write_page',
  'set_facts',
  'create_resource',
  'get_markdown_guide',
] as const;

/** The old tools a guide's text names, in that list's order. */
export function oldToolsNamed(text: string): string[] {
  return OLD_FICTION_TOOLS.filter((t) => new RegExp(`(^|[^a-z_])${t}([^a-z_]|$)`).test(text));
}

export const SUPERSEDED_NOTE =
  'A LegendKeeper-era guide: the tools it names are replaced in the wiki. For fiction, wiki_guide topic fiction says how to work now (wiki_story, wiki_chapter_plan, wiki_chapter_save, wiki_chapter_context, wiki_chapter_check, wiki_promote_from_chapter); its craft guidance still stands.';
