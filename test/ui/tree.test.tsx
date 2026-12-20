// @vitest-environment jsdom
/**
 * v2 A2 on the Projects page: editing a project setting, audited by the bridge. (The Repository Tree page went in W7a.2,
 * ADR 0145.)
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SETTING_KEYS, baseRoutes, installApi, project, projectsJson, renderApp, useDom } from './helpers';

useDom();

describe('Projects page settings (v2 A2)', () => {
  it('P-14 hides retired project controls while editing an unrelated setting', async () => {
    const keys = [
      ...SETTING_KEYS.map((k) => ({ ...k, editable: k.key !== 'templateIds' })),
      {
        key: 'treePropertiesName',
        label: 'Tree: key-value property',
        kind: 'name',
        default: 'PROPERTIES',
        editable: true,
      },
      {
        key: 'treeSweepEnabled',
        label: 'Tree: hourly structural sweep',
        kind: 'on/off',
        default: true,
        editable: true,
      },
    ];
    const api = installApi({
      ...baseRoutes(),
      'GET /projects': {
        ...projectsJson([
          project({
            settings: { treeSweepEnabled: true, assetRefreshEnabled: false, imageStagingMaxDays: 3 },
          }),
        ]),
        settingKeys: keys,
      },
      'PUT /projects/baisheng/settings': { project: project() },
    });
    const user = userEvent.setup();
    renderApp('/ui/projects');
    const box = await screen.findByLabelText('Settings of baisheng');
    expect(box).not.toHaveTextContent(
      /PROPERTIES|hourly structural sweep|assetRefreshEnabled|imageStagingMaxDays/,
    );
    expect(screen.getByRole('link', { name: 'LegendKeeper request diagnostics' })).toHaveAttribute(
      'href',
      '/ui/budgets',
    );
    await user.click(within(box).getByRole('button', { name: 'Edit AI REPOSITORY root of baisheng' }));
    await user.type(within(box).getByLabelText('AI REPOSITORY root of baisheng'), 'h0gczxh7');
    await user.click(within(box).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('PUT', '/projects/baisheng/settings')).toHaveLength(1));
    expect(api.find('PUT', '/projects/baisheng/settings')[0]!.body).toEqual({
      key: 'aiRepositoryRootId',
      value: 'h0gczxh7',
    });
    // Template ids are not editable here yet.
    expect(within(box).queryByRole('button', { name: /Template ids/ })).toBeNull();
  });
});
