/* eslint-disable @typescript-eslint/no-explicit-any -- mock blocks are untyped JSON */
/**
 * R4 A4 (docs/reviews/r4.md 2.4): a LIVE-LIKE mock world for the sandbox checks' dry runs. On the server the state a
 * check copies from the bridge's database (`copyBridgeState`) is the owner's, as normal use leaves it, not the seed's:
 * the fresh worlds of the ordinary dry runs hid every A4 finding. This makes a mock world (any world built on the owners
 * world, its governance documents in `test`) look like the owner's, in the WORLD's database, which is what a check
 * copies. Each part is asked for by name (a dry run proving one finding takes only its own); each step is one the owner
 * takes, in the world:
 *
 * - **the Approved Supplementary Tags changed** from the seed's (Cosmology taken off, Prehistory added): the Tagging
 *   Standard's sentence edited, and the version the governance check then offers approved (skipped where the world's
 *   pack has no supplementary rule: the appraisal world's, without retag rules);
 * - **the governance read from project `arkona`**, which a sandbox runtime never registers, as on the server (the
 *   sources' places only: the approval stands).
 */
import type { Stack } from '../tools/helpers.js';
import type { TreeModel } from '../tree/model.js';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import { headingKey, joinTagList } from '../../src/packs/sections.js';

type Obj = Record<string, any>;

/** What the live-like state needs of a mock world (every world built on the owners world has it). */
export interface LiveLikeTarget {
  readonly stack: Stack;
  readonly repo: TreeModel;
  readonly governanceDocs: Record<'architecture' | 'formatting' | 'tagging', string>;
}

/** The Approved Supplementary Tags as the owner changed them (the seed's: Cosmology, Chronology, Setting Framework). */
export const LIVE_SUPPLEMENTARY = ['Chronology', 'Setting Framework', 'Prehistory'] as const;

export interface LiveLikeOptions {
  /** The Approved Supplementary Tags as the owner changed them (LIVE_SUPPLEMENTARY, say); absent: the seed's. */
  readonly supplementary?: readonly string[];
  /** Point the governance sources at project `arkona`, as on the server (default true). */
  readonly arkona?: boolean;
}

export interface LiveLike {
  /** The approved rules' Approved Supplementary Tags afterwards (what the checks copy); null: no such rule. */
  readonly supplementary: readonly string[] | null;
}

const runsText = (b: Obj): string =>
  ((b.content ?? []) as Obj[]).map((r) => (typeof r.text === 'string' ? r.text : '')).join('');

/** Turns the world into the owner's live state (see the file's comment). */
export async function makeLiveLike(w: LiveLikeTarget, o: LiveLikeOptions = {}): Promise<LiveLike> {
  const packs = w.stack.runtime.packs;
  const rule = packs.get('arkona')!.rules.retag?.supplementary;
  const supplementary = rule && o.supplementary ? o.supplementary : false;
  const edit = (k: 'formatting' | 'tagging', fn: (blocks: Obj[]) => Obj[]) => {
    const d = w.repo.blocks.get(w.governanceDocs[k])!;
    d.blocks = fn([...(d.blocks as Obj[])]);
    d.version++;
  };

  // The owner's edit of the Approved Supplementary Tags: the list in the Tagging Standard's sentence changed.
  if (rule && supplementary !== false) {
    edit('tagging', (blocks) => {
      const at = blocks.findIndex(
        (b) => b.kind === 'heading' && headingKey(runsText(b)) === headingKey(rule.section),
      );
      const p = at < 0 ? undefined : blocks[at + 1];
      if (!p) throw new Error(`the world's Tagging Standard has no “${rule.section}” paragraph`);
      const was = runsText(p);
      const seed = joinTagList(ARKONA_PACK.rules.retag!.supplementary!.tags);
      if (!was.includes(seed)) throw new Error(`the sentence does not state the seed's list: ${was}`);
      blocks[at + 1] = { ...p, content: [{ text: was.replace(seed, joinTagList(supplementary)) }] };
      return blocks;
    });
  }

  // The governance check offers the version the pages now state; the owner approves it (as on the Packs page). The
  // first approval may be refused NEW_VERSION_OFFERED (the check just offered it): the owner looks, and approves again.
  const holds = (): string | null => {
    const pack = packs.get('arkona')!;
    const a = packs.approvedRules('arkona');
    if (!a || pack.approved?.version !== pack.version) return `version ${pack.version} is not approved`;
    const tags = a.retag?.supplementary?.tags ?? [];
    if (supplementary !== false && joinTagList(tags) !== joinTagList(supplementary))
      return `the approved supplementary tags are ${joinTagList(tags) || 'none'}`;
    return null;
  };
  for (let i = 0; i < 4 && holds() !== null; i++) {
    await packs.governance('arkona');
    await packs.commands.approve('owner', 'arkona').catch(() => undefined);
  }
  const lack = holds();
  if (lack !== null) {
    const g = await packs.governance('arkona');
    throw new Error(`the live-like pack could not be approved: ${lack} (${g.state}: ${g.message})`);
  }

  // As on the server: the pack reads its governance from project `arkona` (a sandbox runtime never registers it).
  if (o.arkona !== false)
    packs.store.setGovernance(
      'arkona',
      packs.get('arkona')!.governance.map((g) => ({ ...g, project: 'arkona' })),
    );

  return { supplementary: packs.approvedRules('arkona')?.retag?.supplementary?.tags ?? null };
}
