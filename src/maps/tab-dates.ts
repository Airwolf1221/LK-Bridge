/**
 * M1 (ADR 0093): the date reader a political map tab's name is checked with: the chronology's calendar reads the text
 * WHOLE (`readDateShape`, qualifier words allowed; nothing may follow the date), and the tab sorts by its start.
 */
import type { Calendar } from '../calendar/index.js';
import { readDateShape, shapeOrder } from '../calendar/shape.js';
import type { TabDateReader } from './pages.js';

export function tabDateReader(calendar: Pick<Calendar, 'parser'>): TabDateReader {
  return (text) => {
    const t = text.trim();
    if (t === '') return null;
    const s = readDateShape(calendar.parser, t);
    if (!s || s.text.trim() !== t) return null;
    return { text: t, order: shapeOrder(s.start) };
  };
}
