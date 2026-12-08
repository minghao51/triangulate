import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import OperatorLaunchGuide from './OperatorLaunchGuide';

/**
 * A04 — the launch guide copies the *exact* documented CLI command from an
 * explicit keyboard-accessible action, reports success or falls back to a
 * manual selection, and states the next action without adding any browser
 * action that could trigger a pipeline.
 */

const FETCH_TOPIC_COMMAND = 'uv run triangulate fetch-topic "Gaza ceasefire negotiations"';

const renderGuide = () =>
  render(
    <MemoryRouter initialEntries={['/cases/new']}>
      <OperatorLaunchGuide />
    </MemoryRouter>
  );

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

const setClipboard = (value: unknown) => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value,
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  setClipboard(undefined);
});

afterEach(() => {
  if (originalClipboard) {
    Object.defineProperty(navigator, 'clipboard', originalClipboard);
  } else {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (navigator as any).clipboard;
  }
});

describe('OperatorLaunchGuide copy action', () => {
  it('exposes one keyboard-accessible copy action per documented command', () => {
    renderGuide();

    const copyButtons = screen.getAllByRole('button', { name: /^Copy command:/ });
    expect(copyButtons).toHaveLength(6);
    for (const button of copyButtons) {
      expect((button as HTMLButtonElement).tagName).toBe('BUTTON');
      expect((button as HTMLButtonElement).disabled).toBe(false);
    }
    expect(
      screen.getByRole('button', { name: `Copy command: ${FETCH_TOPIC_COMMAND}` })
    ).toBeDefined();
  });

  it('copies the exact documented command and confirms the copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    renderGuide();

    fireEvent.click(
      screen.getByRole('button', { name: `Copy command: ${FETCH_TOPIC_COMMAND}` })
    );

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledWith(FETCH_TOPIC_COMMAND);

    const status = await screen.findByRole('status', { name: undefined });
    const feedback = screen.getAllByRole('status').map((element) => element.textContent);
    expect(feedback.join(' ')).toContain('Copied the exact command');
    expect(status).toBeDefined();
  });

  it('selects the command for manual copying when the clipboard is denied', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    setClipboard({ writeText });
    renderGuide();

    fireEvent.click(
      screen.getByRole('button', { name: `Copy command: ${FETCH_TOPIC_COMMAND}` })
    );

    await waitFor(() => expect(writeText).toHaveBeenCalled());

    const feedback = screen.getAllByRole('status').map((element) => element.textContent).join(' ');
    expect(feedback).toContain('Clipboard unavailable');
    expect(feedback).toContain('press');
    expect(window.getSelection()?.toString()).toBe(FETCH_TOPIC_COMMAND);
  });

  it('treats an absent clipboard API as unavailable instead of failing silently', async () => {
    setClipboard(undefined);
    renderGuide();

    fireEvent.click(
      screen.getByRole('button', { name: `Copy command: ${FETCH_TOPIC_COMMAND}` })
    );

    await waitFor(() =>
      expect(screen.getAllByRole('status').map((el) => el.textContent).join(' ')).toContain(
        'Clipboard unavailable'
      )
    );
    expect(window.getSelection()?.toString()).toBe(FETCH_TOPIC_COMMAND);
  });
});

describe('OperatorLaunchGuide next action', () => {
  it('names the CLI-first next action and links to Case Explorer', () => {
    renderGuide();

    const nextAction = screen.getByTestId('operator-next-action');
    expect(nextAction.textContent).toMatch(/create/i);
    expect(nextAction.textContent).toMatch(/CLI/i);
    expect(nextAction.textContent).toMatch(/Case Explorer/i);

    const explorerLink = screen.getByRole('link', { name: /open case explorer/i });
    expect(explorerLink.getAttribute('href')).toBe('/cases');
  });

  it('adds no browser action that could trigger a pipeline', () => {
    renderGuide();

    for (const button of screen.getAllByRole('button')) {
      // Copy/Select only: no button is named like a pipeline action.
      expect(button.textContent ?? '').toMatch(/^(Copy command|Copied|Select text)$/);
    }
    const buttonText = screen
      .getAllByRole('button')
      .map((button) => button.textContent ?? '')
      .join(' | ');
    // No visible button is worded as a pipeline/ingest action; the command
    // strings themselves are inert text.
    expect(buttonText).not.toMatch(/run|start|execute|ingest|rerun|recompute|retry/i);
  });
});
