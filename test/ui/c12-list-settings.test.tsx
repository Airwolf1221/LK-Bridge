// @vitest-environment jsdom
/**
 * C1.2 (ADR 0100): a list setting on the Settings page in three parts (built-in defaults with Remove / Restore, the
 * owner's additions with notes, "New since you last looked" with Acknowledge), the effective list read-only, the
 * badge on the Settings navigation entry, and a scalar's "the default changed" notice.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

import { configView, settingsView } from './settings-fixtures';

const SYSTEM_A = String.raw`\bSystem mechanics\b`;
const DEFAULTS = [
  String.raw`\bthe former date\b`,
  String.raw`\bnot adopted\b`,
  String.raw`\bthe discarded\b`,
];

const phraseEntry = (over: Record<string, unknown> = {}) => ({
  key: 'CLEANUP_PHRASE_PATTERNS',
  group: 'automation',
  label: 'Clean-up: phrase patterns',
  description: 'The design-history phrases the current-canon clean-up finds.',
  type: 'json',
  default: '{"add":[],"remove":[]}',
  min: null,
  max: null,
  enum: null,
  integer: false,
  applies: 'now',
  secret: false,
  editedOn: 'settings',
  editable: true,
  bootstrapReason: null,
  managedAt: null,
  projectSetting: null,
  scope: 'env',
  unit: null,
  pendingRestart: false,
  value: JSON.stringify({ add: [{ value: SYSTEM_A, note: 'Retired in R1' }], remove: [DEFAULTS[1]] }),
  source: 'dashboard',
  list: {
    kind: 'patterns',
    form: 'layered',
    defaults: [
      { value: DEFAULTS[0], removed: false, isNew: false, replaces: [] },
      { value: DEFAULTS[1], removed: true, isNew: false, replaces: [] },
      { value: DEFAULTS[2], removed: false, isNew: true, replaces: [] },
    ],
    additions: [{ value: SYSTEM_A, note: 'Retired in R1' }],
    effective: [DEFAULTS[0], DEFAULTS[2], SYSTEM_A],
    newSince: [{ value: DEFAULTS[2], replaces: [] }],
    maxEntries: 200,
    maxLength: 500,
  },
  ...over,
});

const framesEntry = {
  key: 'IMAGE_MAX_FRAMES',
  group: 'images',
  label: 'Most frames in an animation',
  description: 'The most frames an animated image may have.',
  type: 'integer',
  default: 300,
  min: 1,
  max: 10000,
  enum: null,
  integer: true,
  applies: 'now',
  secret: false,
  editedOn: 'settings',
  editable: true,
  bootstrapReason: null,
  managedAt: null,
  projectSetting: null,
  scope: 'env',
  unit: null,
  pendingRestart: false,
  value: 150,
  source: 'dashboard',
  dashboard: 150,
  environment: null,
  defaultChanged: { from: 250, to: 300 },
};

const routes = (over: Record<string, unknown> = {}) => ({
  ...baseRoutes(),
  'GET /settings/attention': { count: 2, keys: ['CLEANUP_PHRASE_PATTERNS', 'IMAGE_MAX_FRAMES'] },
  'GET /settings': { settings: settingsView() },
  'GET /settings/config': configView({
    groups: [
      { id: 'images', label: 'Images and uploads' },
      { id: 'automation', label: 'Audits and automation' },
    ],
    entries: [framesEntry, phraseEntry()],
    attention: ['CLEANUP_PHRASE_PATTERNS', 'IMAGE_MAX_FRAMES'],
  }),
  'GET /audit': { entries: [] },
  'PUT /settings/config/CLEANUP_PHRASE_PATTERNS/list': { entry: phraseEntry() },
  'POST /settings/config/CLEANUP_PHRASE_PATTERNS/acknowledge': { entry: phraseEntry() },
  'POST /settings/config/IMAGE_MAX_FRAMES/acknowledge': { entry: framesEntry },
  ...over,
});

const listOf = () => screen.findByTestId('list-setting-CLEANUP_PHRASE_PATTERNS');

describe('list settings layered over their defaults (C1.2)', () => {
  it('shows the defaults with Remove / Restore, the additions with notes, what is new, and the effective list', async () => {
    installApi(routes());
    renderApp('/ui/settings');
    const list = await listOf();
    expect(
      within(list).getByRole('button', { name: `Remove the default pattern ${DEFAULTS[0]}` }),
    ).toBeTruthy();
    expect(
      within(list).getByRole('button', { name: `Restore the default pattern ${DEFAULTS[1]}` }),
    ).toBeTruthy();
    expect(
      (
        within(list).getByLabelText('Note', {
          selector: '#list-CLEANUP_PHRASE_PATTERNS-note-0',
        }) as HTMLInputElement
      ).value,
    ).toBe('Retired in R1');
    const news = within(list).getByTestId('list-new-CLEANUP_PHRASE_PATTERNS');
    expect(news).toHaveTextContent('New since you last looked');
    expect(news).toHaveTextContent(DEFAULTS[2]!);
    const effective = within(list).getByTestId('list-effective-CLEANUP_PHRASE_PATTERNS');
    expect(
      within(effective)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([DEFAULTS[0], DEFAULTS[2], SYSTEM_A]);
    // The page says which settings have news, and the navigation carries a badge.
    expect(await screen.findByTestId('settings-attention')).toHaveTextContent('Clean-up: phrase patterns');
    await waitFor(() =>
      expect([...document.querySelectorAll('.count')].map((x) => x.getAttribute('aria-label'))).toContain(
        '2 with changed defaults',
      ),
    );
  });

  it('saves only additions (with notes) and removals', async () => {
    const api = installApi(routes());
    renderApp('/ui/settings');
    const list = await listOf();
    const user = userEvent.setup();
    await user.click(
      within(list).getByRole('button', { name: `Restore the default pattern ${DEFAULTS[1]}` }),
    );
    await user.click(within(list).getByRole('button', { name: `Remove the default pattern ${DEFAULTS[0]}` }));
    await user.type(within(list).getByLabelText('New pattern'), String.raw`\bledger\b`);
    await user.type(
      within(list).getByLabelText('Note', { selector: '#list-CLEANUP_PHRASE_PATTERNS-new-note' }),
      'gone',
    );
    await user.click(within(list).getByRole('button', { name: 'Add' }));
    await user.click(within(list).getByRole('button', { name: 'Save changes' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.find('PUT', '/settings/config/CLEANUP_PHRASE_PATTERNS/list')).toHaveLength(1),
    );
    expect(api.find('PUT', '/settings/config/CLEANUP_PHRASE_PATTERNS/list')[0]!.body).toEqual({
      value: {
        add: [
          { value: SYSTEM_A, note: 'Retired in R1' },
          { value: String.raw`\bledger\b`, note: 'gone' },
        ],
        remove: [DEFAULTS[0]],
      },
      confirm: true,
    });
  });

  it('refuses a pattern that does not compile before sending it', async () => {
    installApi(routes());
    renderApp('/ui/settings');
    const list = await listOf();
    const user = userEvent.setup();
    await user.type(within(list).getByLabelText('New pattern'), '\\b[[(open');
    expect(within(list).getByRole('alert')).toHaveTextContent('Not a regular expression');
    expect((within(list).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Acknowledge sends the acknowledgement, for a list and for a scalar’s changed default', async () => {
    const api = installApi(routes());
    renderApp('/ui/settings');
    const list = await listOf();
    const user = userEvent.setup();
    await user.click(
      within(list).getByRole('button', { name: 'Acknowledge the new defaults of Clean-up: phrase patterns' }),
    );
    await waitFor(() =>
      expect(api.find('POST', '/settings/config/CLEANUP_PHRASE_PATTERNS/acknowledge')).toHaveLength(1),
    );
    const note = await screen.findByTestId('default-changed-IMAGE_MAX_FRAMES');
    expect(note).toHaveTextContent('The default changed from 250 to 300 since you set this');
    await user.click(within(note).getByRole('button', { name: /Acknowledge/ }));
    await waitFor(() =>
      expect(api.find('POST', '/settings/config/IMAGE_MAX_FRAMES/acknowledge')).toHaveLength(1),
    );
  });
});
