/**
 * R4 B10: the audits' governance drift check reads a governance tab's words as written, whatever an editor or a paste
 * did to their characters: a zero-width space or a word joiner inside a name no longer makes a missing reference of a
 * page the AI REPOSITORY has, and a tool name written with Markdown escapes (`write\_lk`) is the name it spells, so the
 * old bridge's call is still found and given its replacement. A pure function of its context, as test/audits/governance.
 */
import { describe, expect, it } from 'vitest';
import { governanceCheck, type GovernanceAuditInput } from '../../src/audits/checks/governance.js';
import type { AuditContext } from '../../src/audits/context.js';
import type { FindingDraft } from '../../src/audits/types.js';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import { context, model, page } from './helpers.js';

const heading = (id: string, level: number, text: string) => ({
  id,
  kind: 'heading',
  level,
  content: [{ text }],
});
const para = (id: string, ...runs: Record<string, unknown>[]) => ({ id, kind: 'paragraph', content: runs });
const t = (text: string) => ({ text });
const code = (text: string) => ({ text, code: true });

function check(blocks: readonly unknown[]): FindingDraft[] {
  const root = page({
    id: 'root',
    name: 'AI REPOSITORY',
    root: true,
    docs: [
      { id: 'docnav', name: 'Project Navigation', type: 'page' },
      { id: 'docarch', name: 'Character Architecture', type: 'page' },
      { id: 'docfmt', name: 'Source Formatting', type: 'page' },
    ],
  });
  const governance: GovernanceAuditInput = {
    rules: ARKONA_PACK.rules.governanceAudit!,
    packName: 'Arkona',
    documents: [{ pageId: 'root', documentId: 'docnav', name: 'Project Navigation', blocks }],
    known: {
      tools: new Set(['get_bridge_guide', 'write_page', 'read_document']),
      retired: new Map(),
      vocabulary: new Set(),
    },
    allowed: new Set(),
  };
  const ctx: AuditContext = { ...context(model([root])), governance };
  return governanceCheck(ctx);
}

describe('the governance drift check reads the words as written (R4 B10)', () => {
  it('a zero-width space or a word joiner inside a name: the name resolves, no missing reference', () => {
    const drafts = check([
      heading('pn1', 1, 'Project Navigation'),
      heading('pn2', 2, 'Startup'),
      para(
        'pn3',
        t('Read Character\u200B Architecture, then Source\u2060 Formatting, then Project\u00A0Navigation.'),
      ),
    ]);
    expect(drafts.filter((d) => d.code === 'governance_missing_reference')).toEqual([]);
  });

  it('a name that is not there is still reported (the fold changes no words)', () => {
    const drafts = check([
      heading('pn1', 1, 'Project Navigation'),
      heading('pn2', 2, 'Startup'),
      para('pn3', t('Read the Moonlit\u200B Ledger first.')),
    ]);
    expect(
      drafts
        .filter((d) => d.code === 'governance_missing_reference')
        .map((d) => (d.evidence as { name: string }).name),
    ).toEqual(['Moonlit Ledger']);
  });

  it('`write\\_lk` (escaped) is the old call it spells, with its replacement; `write\\_page` is the bridge’s own', () => {
    const drafts = check([
      heading('pn1', 1, 'Project Navigation'),
      heading('pn2', 2, 'Startup and Current Evidence'),
      para('pn3', t('Before any intake, call '), code('write\\_lk {"job\\_action":"guide"}'), t('.')),
      para('pn4', t('Then use '), code('write\\_page'), t(' for every edit.')),
    ]);
    const old = drafts.filter((d) => (d.evidence as { name?: string }).name === 'write_lk');
    expect(old).toHaveLength(1);
    expect(old[0]!.code).toBe('governance_unknown_tool');
    expect(old[0]!.evidence).toMatchObject({ suggestedReplacement: 'get_bridge_guide' });
    expect(drafts.filter((d) => (d.evidence as { name?: string }).name === 'write_page')).toEqual([]);
  });
});
