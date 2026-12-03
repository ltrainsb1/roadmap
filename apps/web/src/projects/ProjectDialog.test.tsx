import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { ProjectDialog } from './ProjectDialog.tsx';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});
afterEach(cleanup);

const renderDialog = (nav: Parameters<typeof ProjectDialog>[0]['nav'], onClose = vi.fn()) =>
  render(
    <ProjectDialog label="Alpha" nav={nav} onClose={onClose}>
      <section className="project-panel" aria-label="Alpha">
        <h2 tabIndex={-1}>Alpha</h2>
      </section>
    </ProjectDialog>,
  );

describe('ProjectDialog', () => {
  test('opens as a window named after the item and moves focus to its heading', () => {
    renderDialog(undefined);
    expect(screen.getByRole('dialog', { name: 'Alpha' })).toHaveProperty('open', true);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Alpha' }));
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  test('shows where the item is in the list, and an arrow only where there is an item to go to', () => {
    const onNext = vi.fn();
    renderDialog({ position: 1, count: 3, onNext });
    expect(screen.getByText('1 of 3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Previous project' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next project' }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  test('Escape asks the page to close instead of closing the window itself', () => {
    const onClose = vi.fn();
    renderDialog(undefined, onClose);
    const cancel = new Event('cancel', { cancelable: true });
    screen.getByRole('dialog').dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
