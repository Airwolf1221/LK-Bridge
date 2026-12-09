/**
 * Sidebar meters (set_meter, and get_resource's view of a meter): planning one item's change, and the memory of a
 * removed item's style that a later "add" may reuse.
 */
import { z } from 'zod';
import type { Db } from '../db/open.js';
import { FactsPlanError } from './plan.js';
import type { SidebarProperty } from './sidebar.js';

const id = z.string().min(1).max(256);
const current = z.number().min(0);
const max = z.number();
export const meterEdit = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('set'), itemId: id, current, max }),
  z.strictObject({ operation: z.literal('remove'), itemId: id }),
  z.strictObject({
    operation: z.literal('add'),
    itemId: id,
    name: z.string().min(1).max(2048),
    current,
    max,
    position: z.number().int().min(0).max(255),
  }),
]);

type Obj = Record<string, unknown>;
type Edit = z.infer<typeof meterEdit>;

function meterItems(raw: Obj): Obj[] {
  if (!Array.isArray(raw.items) || raw.items.some((i) => !i || typeof i !== 'object' || Array.isArray(i)))
    throw new FactsPlanError('INVALID_METER', 'LegendKeeper returned an unreadable meter item list.');
  return raw.items as Obj[];
}

export function meterView(raw: Obj) {
  return {
    mode: raw.mode,
    showText: raw.showText,
    showIcon: raw.showIcon,
    showMax: raw.showMax,
    isTitleHidden: raw.isTitleHidden,
    isHidden: raw.isHidden,
    items: (Array.isArray(raw.items) ? (raw.items as Obj[]) : []).map((item, order) => ({
      id: item.id,
      name: item.name,
      icon: item.icon,
      ratingIcon: item.ratingIcon,
      colour: item.color,
      current: item.current,
      max: item.max,
      order,
    })),
  };
}

export function meterStyle(item: Obj): Obj | undefined {
  if (typeof item.name !== 'string' || typeof item.icon !== 'string') return undefined;
  const { name, icon, color, ratingIcon } = item;
  return {
    name,
    icon,
    ...(color === undefined ? {} : { color }),
    ...(ratingIcon === undefined ? {} : { ratingIcon }),
  };
}

export async function planMeter(
  property: SidebarProperty,
  edit: Edit,
  findStyle: (edit: Extract<Edit, { operation: 'add' }>) => Promise<Obj | undefined>,
) {
  if ('max' in edit && edit.max < 1)
    throw new FactsPlanError(
      'INVALID_METER_MAX',
      'Meter maximum must be at least 1. Omit the item when it has no maximum.',
    );
  const before = meterItems(property.raw);
  const ids = before.map((i) => i.id);
  if (ids.some((id) => typeof id !== 'string' || !id))
    throw new FactsPlanError('INVALID_METER', 'An existing meter item has no id.');
  if (new Set(ids).size !== ids.length || (edit.operation === 'add' && ids.includes(edit.itemId)))
    throw new FactsPlanError('DUPLICATE_METER_ID', 'The meter item ids must be unique.');
  const at = ids.indexOf(edit.itemId);
  const items = [...before];
  if (edit.operation === 'add') {
    if (edit.position > items.length)
      throw new FactsPlanError(
        'INVALID_METER_POSITION',
        `The position must be between 0 and ${items.length}.`,
      );
    const style = await findStyle(edit);
    if (!style)
      throw new FactsPlanError(
        'METER_STYLE_UNAVAILABLE',
        `No readable template style or previously removed style for “${edit.name}” (${edit.itemId}) in “${property.title}”.`,
      );
    items.splice(edit.position, 0, { ...style, id: edit.itemId, current: edit.current, max: edit.max });
  } else {
    if (at < 0) throw new FactsPlanError('METER_ITEM_NOT_FOUND', `No meter item has id “${edit.itemId}”.`);
    if (edit.operation === 'remove') items.splice(at, 1);
    else items[at] = { ...items[at], current: edit.current, max: edit.max };
  }
  return { items, removedStyle: edit.operation === 'remove' ? meterStyle(before[at]!) : undefined };
}

export const METER_STYLE_STORE = 'meter_style';

export class MeterStyles {
  constructor(private readonly db: Db) {}

  read(project: string, resource: string, property: string, item: string): Obj | undefined {
    const row = this.db
      .prepare(
        'SELECT style FROM meter_styles WHERE project_id = ? AND resource_id = ? AND property_id = ? AND item_id = ?',
      )
      .get(project, resource, property, item) as { style: string } | undefined;
    return row ? (JSON.parse(row.style) as Obj) : undefined;
  }

  record(project: string, resource: string, property: string, item: string, style: unknown): void {
    this.db
      .prepare(
        `INSERT INTO meter_styles (project_id, resource_id, property_id, item_id, style)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET style = excluded.style`,
      )
      .run(project, resource, property, item, JSON.stringify(style));
  }
}
