/**
 * M1 (ADR 0093): map pages and their tabs, against Source Formatting's "Maps" (the approved pack's map rules). Report
 * only: every finding is the owner's to act on (no fix is offered in M1).
 *
 * - `map_page_name_nonstandard`: a map page in an area's index not named `<Area> - Map`.
 * - `map_tab_name_nonstandard`: a map tab whose name is a reserved one written another way, a political tab in another
 *   form, or "Map".
 * - `map_tab_date_unreadable`: a `Political - <date>` tab whose date the chronology's calendar does not read whole.
 * - `map_tabs_mixed_images`: the page's map tabs show more than one image (every tab is on the area's one base image).
 * - `map_political_region_unlinked`: a region of a political tab with no link, or a link to a page that is not tagged
 *   with the polity category.
 *
 * What M2's chronology cross-check will add (recorded in ADR 0093): each political tab's date against the chronology's
 * eras and Main table (a snapshot dated outside every era, or after the polity's founding/dissolution facts), and each
 * linked polity's own dated facts (it existed at the snapshot's date).
 */
import { classifyTab, imageKeyOf, isMapPage, mapPageName, tabDateReader } from '../../maps/index.js';
import type { MapPagesRules } from '../../packs/types.js';
import type { Calendar } from '../../calendar/index.js';
import type { AuditContext } from '../context.js';
import type { FindingDraft } from '../types.js';

/** What the map check needs besides the snapshots. */
export interface MapAuditInput {
  readonly rules: MapPagesRules;
  /** The chronology's calendar (null: political dates are not checked, and the run says so in no finding). */
  readonly calendar: Calendar | null;
}

const key = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const URI = /^lk:\/\/resources\/([^/]+)/;

export function mapsCheck(ctx: AuditContext): FindingDraft[] {
  const input = ctx.maps;
  const tabs = ctx.model.maps;
  if (!input || !tabs) return [];
  const { rules } = input;
  const readDate = input.calendar ? tabDateReader(input.calendar) : null;
  const out: FindingDraft[] = [];
  for (const [pageId, list] of tabs) {
    const page = ctx.model.pages.get(pageId);
    if (!page) continue;
    const referenceType = page.facts.get('reference type')?.text ?? null;
    if (!isMapPage(rules, { displayName: page.displayName, referenceType })) continue;
    // ------------------------------------------------------------------ the page's name
    const parent = page.parentId ? ctx.model.pages.get(page.parentId) : undefined;
    if (parent && parent.kind === 'index') {
      const want = mapPageName(rules, parent.displayName);
      if (key(page.displayName) !== key(want) || page.displayName.trim() !== want)
        out.push({
          code: 'map_page_name_nonstandard',
          pageId,
          message: `The map page “${page.rawName}” is in ${parent.displayName}’s index: its name is “${want}” (Source Formatting, Maps).`,
          evidence: { name: page.displayName, expected: want, area: parent.displayName },
        });
    }
    // ------------------------------------------------------------------ each tab's name
    for (const t of list) {
      const c = classifyTab(rules, t.name, readDate);
      if (c.ok) continue;
      if (c.code === 'TAB_DATE_UNREADABLE')
        out.push({
          code: 'map_tab_date_unreadable',
          key: t.id,
          pageId,
          documentId: t.id,
          message: `The political tab “${t.name}” of ${page.displayName}: ${c.message}`,
          evidence: { tab: t.name },
        });
      else
        out.push({
          code: 'map_tab_name_nonstandard',
          key: t.id,
          pageId,
          documentId: t.id,
          message: `The map tab “${t.name}” of ${page.displayName}: ${c.message}`,
          evidence: { tab: t.name, kind: c.tab?.kind ?? null },
        });
    }
    // ------------------------------------------------------------------ one base image
    const byImage = new Map<string, string[]>();
    for (const t of list) {
      const k = imageKeyOf(t.mapImage) ?? '(no image)';
      byImage.set(k, [...(byImage.get(k) ?? []), t.name]);
    }
    if (byImage.size > 1)
      out.push({
        code: 'map_tabs_mixed_images',
        pageId,
        message: `The map tabs of ${page.displayName} show ${byImage.size} different images; every map tab is on the area’s one base image (${[...byImage.values()].map((n) => n.join(', ')).join(' / ')}).`,
        evidence: { images: Object.fromEntries([...byImage].map(([k, v]) => [k, v.sort()])) },
      });
    // ------------------------------------------------------------------ political regions linked to polities
    for (const t of list) {
      const c = classifyTab(rules, t.name, null);
      if (!c.ok || c.tab.kind !== 'political') continue;
      for (const f of t.features) {
        if (f.type !== 'region') continue;
        const fid = typeof f.id === 'string' ? f.id : '';
        const fname = typeof f.name === 'string' && f.name !== '' ? f.name : fid;
        const uri = typeof f.uri === 'string' ? f.uri : '';
        const target = URI.exec(uri)?.[1] ?? null;
        const linked = target ? ctx.model.pages.get(target) : undefined;
        const polity =
          linked !== undefined && linked.tags.some((tag) => key(tag) === key(rules.polityCategory));
        if (polity) continue;
        out.push({
          code: 'map_political_region_unlinked',
          key: `${t.id}:${fid}`,
          pageId,
          documentId: t.id,
          message:
            target === null
              ? `The region “${fname}” on “${t.name}” of ${page.displayName} links to no page: a political snapshot’s region is a polity’s.`
              : linked === undefined
                ? `The region “${fname}” on “${t.name}” of ${page.displayName} links to a page the snapshots do not hold (${target}).`
                : `The region “${fname}” on “${t.name}” of ${page.displayName} links to “${linked.rawName}”, which is not tagged ${rules.polityCategory}.`,
          evidence: {
            tab: t.name,
            feature: { id: fid, name: fname },
            link: target ? { id: target, name: linked?.rawName ?? null } : null,
          },
        });
      }
    }
  }
  return out;
}
