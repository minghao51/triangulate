import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Shell from './Shell';

function renderShell(initialPath = '/dashboard') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/" element={<Shell />}>
          <Route path="dashboard" element={<h1>Dashboard page</h1>} />
          <Route path="cases" element={<h1>Cases page</h1>} />
          <Route path="cases/new" element={<h1>New case page</h1>} />
          <Route path="cases/:id" element={<h1>Case page</h1>} />
          <Route path="cases/:id/*" element={<h1>Case section page</h1>} />
          <Route path="monitoring" element={<h1>Monitoring page</h1>} />
          <Route path="ai-info" element={<h1>AI page</h1>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

function mainRegion(): HTMLElement {
  const main = document.getElementById('shell-main');
  if (!main) throw new Error('main content region missing');
  return main;
}

function navToggle(): HTMLElement {
  return screen.getByRole('button', { name: /navigation menu/i });
}

describe('Shell truthful chrome', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('renders no fabricated system status, notification count or identity', () => {
    const { container } = renderShell('/dashboard');

    // The three fabrications named by the contract are gone.
    expect(screen.queryByText(/System Online/i)).toBeNull();
    expect(container.querySelector('.notification-badge')).toBeNull();
    expect(screen.queryByText('3')).toBeNull();
    expect(screen.queryByText(/^Analyst$/)).toBeNull();
    expect(screen.queryByText(/^Administrator$/)).toBeNull();

    // No health-derived status dot/indicator remains either.
    expect(container.querySelector('.status-dot')).toBeNull();
    expect(screen.queryByText(/process ok/i)).toBeNull();
  });

  it('always shows a non-dismissible local/trusted unauthenticated caveat', () => {
    renderShell('/dashboard');

    const boundary = screen.getByRole('region', { name: /trust boundary/i });
    expect(boundary.textContent?.trim()).not.toBe('');

    // Plain persistent text: no dismiss/close affordance and not inside the
    // collapsible navigation panel.
    expect(within(boundary).queryAllByRole('button')).toHaveLength(0);
    expect(boundary.closest('[hidden]')).toBeNull();
    expect(boundary.closest('#shell-navigation')).toBeNull();
  });

  it.each([
    {
      label: 'fallback truthfully when no API base is configured',
      baseUrl: '',
      expected: 'Static preferred; missing fixtures may use API',
      absent: 'Configured API',
    },
    {
      label: 'as Configured API when an API base is configured',
      baseUrl: 'http://127.0.0.1:8000',
      expected: 'Configured API',
      absent: 'Static preferred; missing fixtures may use API',
    },
  ])('labels the data mode $label', ({ baseUrl, expected, absent }) => {
    vi.stubEnv('VITE_API_BASE_URL', baseUrl);
    renderShell('/dashboard');

    expect(screen.getByText(expected)).toBeDefined();
    expect(screen.queryByText(absent)).toBeNull();
    // Never an unconditional Demo/Live claim.
    expect(screen.queryByText(/\bdemo\b/i)).toBeNull();
    expect(screen.queryByText(/\blive\b/i)).toBeNull();
    expect(screen.queryByText(/fixture[- ]only/i)).toBeNull();
  });

  it('opens the menu by button activation and closes it with Escape, returning focus', () => {
    renderShell('/dashboard');

    const toggle = navToggle();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('aria-controls')).toBe('shell-nav-panels');

    fireEvent.click(toggle);

    expect(navToggle().getAttribute('aria-expanded')).toBe('true');
    const firstLink = screen.getByRole('link', { name: 'Dashboard' });
    expect(document.activeElement).toBe(firstLink);

    const nav = screen.getByRole('navigation', { name: 'Main' });
    fireEvent.keyDown(nav, { key: 'Escape' });

    expect(navToggle().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Dashboard' })).toBeNull();
    expect(document.activeElement).toBe(navToggle());
  });

  it('closes the menu and moves focus to main content on route change', () => {
    renderShell('/dashboard');

    fireEvent.click(navToggle());
    expect(navToggle().getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getByRole('link', { name: 'Case Explorer' }));

    expect(screen.getByRole('heading', { name: 'Cases page' })).toBeDefined();
    expect(navToggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(mainRegion());
  });

  it.each([
    {
      path: '/cases/case-1234abcd/pipeline',
      crumbs: ['Workspace', 'Cases', 'Case case-123', 'Pipeline Monitor'],
      current: 'Pipeline Monitor',
    },
    {
      path: '/cases/case-1234abcd/claims',
      crumbs: ['Workspace', 'Cases', 'Case case-123', 'Claims'],
      current: 'Claims',
    },
  ])('reflects the current nested route in the breadcrumbs ($path)', ({ path, crumbs, current }) => {
    renderShell(path);

    const breadcrumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    for (const crumb of crumbs) {
      expect(within(breadcrumbs).getByText(crumb)).toBeDefined();
    }

    const currentCrumb = within(breadcrumbs).getByText(current);
    expect(currentCrumb.getAttribute('aria-current')).toBe('page');
    expect(currentCrumb.tagName).toBe('SPAN');
    expect(within(breadcrumbs).getByRole('link', { name: 'Cases' }).getAttribute('href')).toBe(
      '/cases'
    );
  });
});
