// @vitest-environment jsdom
/**
 * v2 A2 on the Projects page: switching a project setting, audited by the bridge. (The Repository Tree page went in W7a.2,
 * ADR 0145.)
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SETTING_KEYS, baseRoutes, installApi, project, projectsJson, renderApp, useDom } from './helpers';

useDom();

describe('Projects page settings (v2 A2)', () => {
  // LEFT-2 (#349): renamed and rewritten. The AI REPOSITORY root it edited was removed with the other settings nothing
  // read; the switch left is ChatGPT's file source, and no removed setting is shown, however it is stored.
  it('P-14 shows no removed setting and switches the one left, audited by the bridge', async () => {
    const keys = SETTING_KEYS.map((k) => ({ ...k, editable: true }));
    const api = installApi({
      ...baseRoutes(),
      'GET /projects': {
        ...projectsJson([
          project({
            settings: {
              aiRepositoryRootId: 'h0gczxh7',
              treeSweepEnabled: true,
              assetRefreshEnabled: false,
              imageStagingMaxDays: 3,
            },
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
      /AI REPOSITORY|h0gczxh7|treeSweepEnabled|assetRefreshEnabled|imageStagingMaxDays/,
    );
    expect(screen.getByRole('link', { name: 'LegendKeeper request diagnostics' })).toHaveAttribute(
      'href',
      '/ui/budgets',
    );
    expect(within(box).queryByRole('textbox')).toBeNull();
    await user.click(
      within(box).getByRole('button', { name: 'Switch Images: ChatGPT’s file source of baisheng' }),
    );
    await waitFor(() => expect(api.find('PUT', '/projects/baisheng/settings')).toHaveLength(1));
    expect(api.find('PUT', '/projects/baisheng/settings')[0]!.body).toEqual({
      key: 'fileSourceEnabled',
      value: false,
    });
  });
});
