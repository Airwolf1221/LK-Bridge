/**
 * R4 A2-08 (ADR 0081 D5): the step-up is asked only on the credential routes (test/auth/stepup-routes.ts lists every
 * one). The owner's docs say so: every route docs/dashboard.md marks ‡ ("needs the step-up") is in that list, and none of
 * the owner's docs says that resume, a forced retry, Revert, the audit configuration, the pack approvals, tagging or a
 * project setting asks for the password or a fresh code again.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STEP_UP_ROUTES } from './stepup-routes.js';

const doc = (name: string) => readFileSync(new URL(`../../docs/${name}`, import.meta.url), 'utf8');
/** A route as the inventory writes it, its parameters named alike (`:name`). */
const norm = (route: string) => route.replace(/:[A-Za-z]+/g, ':p');

describe('the owner’s docs on the step-up (R4 A2-08)', () => {
  it('docs/dashboard.md marks ‡ only routes that ask for the step-up', () => {
    const dashboard = doc('dashboard.md');
    const table = dashboard.slice(
      dashboard.indexOf('## Admin API'),
      dashboard.indexOf('Confirmations are part of'),
    );
    // `METHOD /path` with its optional (…) of arguments, then the mark.
    const marked = [
      ...table.matchAll(/`(GET|POST|PUT|DELETE) (\/[^`]+)`(?: \((?:[^()]|\([^()]*\))*\))? ‡/g),
    ].map((m) => norm(`${m[1]} /api/admin${m[2]}`));
    expect(marked.length).toBeGreaterThan(5);
    const asks = new Set(STEP_UP_ROUTES.map(norm));
    for (const r of marked) expect(asks.has(r), r).toBe(true);
    // The routes ADR 0081 stopped asking carry no mark.
    for (const re of [
      /\(`resume` ‡\)/,
      /‡ with `force: true`/,
      /`PUT \/audits\/config` ‡/,
      /`POST \/jobs\/:id\/revert`[^|]*‡/,
    ])
      expect(table, String(re)).not.toMatch(re);
  });

  it('no owner doc says a route that no longer asks needs the password or a fresh code again', () => {
    const flat = (s: string) => s.replace(/\s+/g, ' ');
    const docs = ['dashboard.md', 'policy.md', 'archive/packs.md', 'archive/projects.md'].map(
      (n) => [n, flat(doc(n))] as const,
    );
    for (const [name, text] of docs) {
      for (const re of [
        /asks for a confirmation and the password again/,
        /\(password again;/,
        /confirmed and stepped up/,
        /each confirmed and then stepped up/,
        /asks for your password again, then lets that one delete/,
        /\*\*Re-map\*\* \(the password again\)/,
        /`job\.revert`, re-authenticated/,
        /Switching it on \(or clearing it, back to on\) asks for your password again/,
      ])
        expect(text, `${name}: ${String(re)}`).not.toMatch(re);
    }
  });

  it('the docs say the link-only chronology change is direct at scope write (ADR 0081 amendment 1)', () => {
    const flat = (s: string) => s.replace(/\s+/g, ' ');
    expect(flat(doc('tools.md'))).not.toMatch(
      /stays a proposal at every scope|still a proposal at every scope/,
    );
    expect(flat(doc('archive/chronology.md'))).toMatch(
      /at scope `write` it is direct, on the owner's Review page, whose Revert takes the link off/,
    );
  });
});
