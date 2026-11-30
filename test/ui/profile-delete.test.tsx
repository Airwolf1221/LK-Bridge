// @vitest-environment jsdom

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { baseRoutes, connections, installApi, profiles, renderApp, useDom } from './helpers';

useDom();

/**
 * Deleting a profile, on the Clients page (ADR 0081 amendment 6): a Delete button per profile, enabled only when no
 * active connection uses it, a confirm dialog naming the profile, the page's own success message afterwards, and the
 * authenticator step-up like every other change to a profile.
 */

const unused = {
  id: 'prof_unused',
  label: 'Old agent',
  kind: 'other',
  scope: 'read',
  showLowLevelTools: false,
  connections: 0,
};
const claudeCodeIdle = { ...profiles[1]!, connections: 0 };

const clients = (over: Record<string, unknown> = {}) => ({
  profiles: [profiles[0], claudeCodeIdle, unused],
  defaultScope: 'read',
  connections: connections.filter((c) => c.profileId !== 'prof_cc'),
  settings: { autoRemoveDays: 30, staleAfterDays: 14 },
  kinds: ['claude', 'chatgpt', 'gemini', 'claude-code', 'other'],
  scopes: ['read', 'propose', 'write'],
  defaultPatProfile: 'claude-code',
  ...over,
});

describe('the Delete button', () => {
  it('is disabled for a profile with an active connection, enabled for one without', async () => {
    installApi({ ...baseRoutes(), 'GET /clients': clients() });
    renderApp('/ui/clients');
    const used = await screen.findByRole('button', { name: 'Delete Claude' });
    expect(used).toBeDisabled();
    expect(used).toHaveAttribute('title', expect.stringMatching(/Move or revoke/));
    expect(screen.getByRole('button', { name: 'Delete Old agent' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete claude-code' })).toBeEnabled();
  });

  it('does nothing for a profile in use, however it is clicked', async () => {
    const api = installApi({ ...baseRoutes(), 'GET /clients': clients() });
    const user = userEvent.setup();
    renderApp('/ui/clients');
    await user.click(await screen.findByRole('button', { name: 'Delete Claude' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.find('DELETE', /./)).toHaveLength(0);
  });

  it('asks first, naming the profile, and sends nothing when cancelled', async () => {
    const api = installApi({ ...baseRoutes(), 'GET /clients': clients() });
    const user = userEvent.setup();
    renderApp('/ui/clients');
    await user.click(await screen.findByRole('button', { name: 'Delete Old agent' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Delete the profile “Old agent”?');
    expect(dialog).not.toHaveTextContent('It will be recreated');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.find('DELETE', /./)).toHaveLength(0);
  });

  it('deletes after the confirmation, shows the success message and reloads the list', async () => {
    let deleted = false;
    const api = installApi({
      ...baseRoutes(),
      'GET /clients': () => clients(deleted ? { profiles: [profiles[0], claudeCodeIdle] } : {}),
      'DELETE /clients/profiles/prof_unused': () => {
        deleted = true;
        return { deleted: unused };
      },
    });
    const user = userEvent.setup();
    renderApp('/ui/clients');
    await user.click(await screen.findByRole('button', { name: 'Delete Old agent' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete profile' }));
    await waitFor(() => expect(api.find('DELETE', '/clients/profiles/prof_unused')).toHaveLength(1));
    expect(await screen.findByText('“Old agent” deleted.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete Old agent' })).toBeNull());
  });

  it('tells the owner the default token profile comes back when it is needed', async () => {
    const api = installApi({
      ...baseRoutes(),
      'GET /clients': clients(),
      'DELETE /clients/profiles/prof_cc': { deleted: claudeCodeIdle },
    });
    const user = userEvent.setup();
    renderApp('/ui/clients');
    await user.click(await screen.findByRole('button', { name: 'Delete claude-code' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Delete the profile “claude-code”?');
    expect(dialog).toHaveTextContent(
      'It will be recreated if a new personal access token or local client needs it.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Delete profile' }));
    await waitFor(() => expect(api.find('DELETE', '/clients/profiles/prof_cc')).toHaveLength(1));
  });

  it('asks for the authenticator step-up when the bridge says so, and sends the delete again', async () => {
    let confirmed = false;
    const api = installApi({
      ...baseRoutes(),
      'GET /clients': clients(),
      'DELETE /clients/profiles/prof_unused': () =>
        confirmed
          ? { deleted: unused }
          : {
              status: 403,
              body: { error: { code: 'REAUTH_REQUIRED', message: 'Confirm your password first.' } },
            },
      'POST /security/reauth': () => {
        confirmed = true;
        return { until: Date.now() + 300_000 };
      },
    });
    const user = userEvent.setup();
    renderApp('/ui/clients');
    await user.click(await screen.findByRole('button', { name: 'Delete Old agent' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete profile' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
    await user.type(within(dialog).getByLabelText('Password'), 'the owner password');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.find('DELETE', '/clients/profiles/prof_unused')).toHaveLength(2));
    expect(api.find('POST', '/security/reauth')).toHaveLength(1);
  });

  it('shows a refusal from the bridge (a connection appeared meanwhile) and keeps the profile', async () => {
    installApi({
      ...baseRoutes(),
      'GET /clients': clients(),
      'DELETE /clients/profiles/prof_unused': {
        status: 409,
        body: {
          error: {
            code: 'PROFILE_IN_USE',
            message:
              '“Old agent” still has an active connection. Move it to another profile or revoke it first.',
          },
        },
      },
    });
    const user = userEvent.setup();
    renderApp('/ui/clients');
    await user.click(await screen.findByRole('button', { name: 'Delete Old agent' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete profile' }));
    expect(await screen.findByText(/still has an active connection/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Old agent' })).toBeInTheDocument();
  });
});

describe('Gemini and deleted profiles on the page', () => {
  it('shows the gemini kind as Gemini, in the table and in the new-profile list', async () => {
    installApi({
      ...baseRoutes(),
      'GET /clients': clients({
        profiles: [{ ...unused, id: 'prof_g', label: 'Gemini app', kind: 'gemini' }],
        connections: [],
      }),
    });
    renderApp('/ui/clients');
    const row = (await screen.findByRole('cell', { name: 'Gemini app' })).closest('tr')!;
    expect(within(row).getByText('Gemini')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Gemini' })).toHaveValue('gemini');
  });

  it('keeps showing a revoked connection of a deleted profile, under the profile’s name', async () => {
    installApi({
      ...baseRoutes(),
      'GET /clients': clients({
        connections: [
          {
            ...connections[1]!,
            id: 'pat_old',
            label: 'Old laptop',
            profileId: 'prof_gone',
            profile: 'Retired agent',
            revokedAt: Date.now() - 1000,
            active: false,
          },
        ],
      }),
    });
    renderApp('/ui/clients');
    expect(await screen.findByRole('heading', { name: /Retired agent \(deleted\)/ })).toBeInTheDocument();
    expect(screen.getByText('Old laptop')).toBeInTheDocument();
    expect(screen.getByLabelText('Profile for Old laptop')).toHaveDisplayValue('Retired agent (deleted)');
  });
});
