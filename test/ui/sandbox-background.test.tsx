// @vitest-environment jsdom
/**
 * P1 (ADR 0095), the test world on the dashboard: one world in the switcher, the Projects page's small "Test world
 * (sandbox, background)" section (sandbox status, when the tooling last used it, the existing controls), and the
 * owner's audited, temporary "Visible to agents" switch with its reminder on every page.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, project, projectsJson, renderApp, sandboxProject, useDom } from './helpers';

useDom();

const switcher = () => screen.findByLabelText<HTMLSelectElement>('Project');

describe('the dashboard shows one world', () => {
  it('lists only the ordinary project in the switcher, and never defaults to the sandbox', async () => {
    installApi({
      ...baseRoutes(),
      // The bridge names the sandbox as its default here: the dashboard still starts on the ordinary project.
      'GET /projects': {
        ...projectsJson([sandboxProject(), project({ isDefault: false })]),
        default: 'sandbox',
      },
    });
    renderApp('/ui');
    const select = await switcher();
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['baisheng']);
    expect(select).toHaveValue('baisheng');
    expect(within(select).queryByRole('option', { name: /sandbox/ })).toBeNull();
  });

  it('ignores a remembered choice of the sandbox', async () => {
    window.localStorage.setItem('lkb-project', 'sandbox');
    installApi({ ...baseRoutes(), 'GET /projects': projectsJson([project(), sandboxProject()]) });
    renderApp('/ui');
    expect(await switcher()).toHaveValue('baisheng');
  });
});

describe('the Projects page: the Test world section', () => {
  it('keeps the sandbox out of the table, and says when the sandbox tooling last used it', async () => {
    const at = Date.now() - 2 * 3_600_000;
    installApi({
      ...baseRoutes(),
      'GET /projects': projectsJson([project(), sandboxProject({ sandboxLastUsedAt: at })]),
    });
    renderApp('/ui/projects');
    const section = await screen.findByTestId('sandbox-section');
    expect(
      within(section).getByRole('heading', { name: 'Test world (sandbox, background)' }),
    ).toBeInTheDocument();
    expect(within(section).getAllByText('sandbox').length).toBeGreaterThan(1); // its name, and its status
    expect(within(section).getByTestId('sandbox-last-used')).toHaveTextContent('2 h ago');
    // The ordinary table, the settings cards and the lifecycle card leave it out.
    const rows = [...document.querySelectorAll('tr[data-project]')].map((r) =>
      r.getAttribute('data-project'),
    );
    expect(rows).toEqual(['baisheng', 'sandbox']); // the sandbox's own row sits inside its section only
    expect(section.querySelector('tr[data-project="sandbox"]')).not.toBeNull();
    expect(screen.queryByRole('region', { name: 'Settings of sandbox' })).toBeNull();
  });

  it('says "never" before the tooling has used it, and has no section without a sandbox', async () => {
    installApi({ ...baseRoutes(), 'GET /projects': projectsJson([project(), sandboxProject()]) });
    renderApp('/ui/projects');
    expect(await screen.findByTestId('sandbox-last-used')).toHaveTextContent('never');
  });

  it('has no Test world section when no project is a sandbox', async () => {
    installApi({ ...baseRoutes(), 'GET /projects': projectsJson([project()]) });
    renderApp('/ui/projects');
    await screen.findByRole('heading', { level: 1, name: 'Projects' });
    expect(screen.queryByTestId('sandbox-section')).toBeNull();
    expect(screen.queryByTestId('sandbox-visible-banner')).toBeNull();
  });
});

describe('"Visible to agents": the owner’s temporary opt-in', () => {
  it('asks first, then sets the audited project setting', async () => {
    const api = installApi({
      ...baseRoutes(),
      'GET /projects': projectsJson([project(), sandboxProject()]),
      'PUT /projects/sandbox/settings': { ok: true },
    });
    const user = userEvent.setup();
    renderApp('/ui/projects');
    const section = await screen.findByTestId('sandbox-section');
    expect(within(section).getByText('Visible to agents:')).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: /Make sandbox visible to agents/i }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Make sandbox visible to agents?');
    expect(dialog).toHaveTextContent(/Scheduled work still never runs for it/);
    expect(api.find('PUT', /settings/)).toHaveLength(0); // asks first
    await user.click(within(dialog).getByRole('button', { name: 'Make visible to agents' }));
    await waitFor(() => expect(api.find('PUT', '/projects/sandbox/settings')).toHaveLength(1));
    const put = api.find('PUT', '/projects/sandbox/settings')[0]!;
    expect(put.body).toEqual({ key: 'visibleToAgents', value: true });
    expect(put.headers['x-csrf-token']).toBe('csrf-token-for-tests');
  });

  it('while it is on, every page says so, with when it was switched on, and the switch hides it again', async () => {
    const since = Date.now() - 5 * 60_000;
    const api = installApi({
      ...baseRoutes(),
      'GET /projects': projectsJson([
        project(),
        sandboxProject({ agentVisible: true, agentVisibleSince: since }),
      ]),
      'PUT /projects/sandbox/settings': { ok: true },
    });
    const user = userEvent.setup();
    renderApp('/ui/errors');
    const banner = await screen.findByTestId('sandbox-visible-banner');
    expect(banner).toHaveTextContent('sandbox (the test world) is visible to agents since');
    expect(within(banner).getByRole('link', { name: 'Projects page' })).toHaveAttribute(
      'href',
      '/ui/projects',
    );
    // The switcher still shows one world.
    expect(within(await switcher()).getAllByRole('option')).toHaveLength(1);

    await user.click(within(banner).getByRole('link', { name: 'Projects page' }));
    const section = await screen.findByTestId('sandbox-section');
    expect(within(section).getByTestId('sandbox-visible-since')).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: /Hide sandbox from agents/i }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Hide from agents' }),
    );
    await waitFor(() => expect(api.find('PUT', '/projects/sandbox/settings')).toHaveLength(1));
    expect(api.find('PUT', '/projects/sandbox/settings')[0]!.body).toEqual({
      key: 'visibleToAgents',
      value: false,
    });
  });

  it('shows no reminder while it is off', async () => {
    installApi({ ...baseRoutes(), 'GET /projects': projectsJson([project(), sandboxProject()]) });
    renderApp('/ui/errors');
    await switcher();
    expect(screen.queryByTestId('sandbox-visible-banner')).toBeNull();
  });
});
