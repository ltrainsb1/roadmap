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
        <label htmlFor="t">Title</label>
        <input id="t" />
        <button type="button">Save</button>
        <dialog open aria-label="Discard your unsaved changes to Alpha?">
          <button type="button">Keep editing</button>
        </dialog>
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
    screen.getByRole('dialog', { name: 'Alpha' }).dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('K and J open the item before and after, and say so on the arrows', () => {
    const onPrevious = vi.fn();
    const onNext = vi.fn();
    renderDialog({ position: 2, count: 3, onPrevious, onNext });
    expect(screen.getByRole('button', { name: 'Previous project' }).getAttribute('aria-keyshortcuts')).toBe('K');
    expect(screen.getByRole('button', { name: 'Next project' }).getAttribute('aria-keyshortcuts')).toBe('J');

    fireEvent.keyDown(screen.getByRole('heading', { name: 'Alpha' }), { key: 'j' });
    expect(onNext).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Save' }), { key: 'k' });
    expect(onPrevious).toHaveBeenCalledTimes(1);
  });

  test('K and J stay letters in a form field, with a modifier, and in a question asked over the window', () => {
    const onNext = vi.fn();
    renderDialog({ position: 1, count: 3, onNext });
    fireEvent.keyDown(screen.getByLabelText('Title'), { key: 'j' });
    fireEvent.keyDown(screen.getByRole('heading', { name: 'Alpha' }), { key: 'j', ctrlKey: true });
    fireEvent.keyDown(screen.getByRole('heading', { name: 'Alpha' }), { key: 'J', shiftKey: true });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Keep editing' }), { key: 'j' });
    expect(onNext).not.toHaveBeenCalled();
  });

  test('a key with no item to go to does nothing', () => {
    const onNext = vi.fn();
    renderDialog({ position: 1, count: 2, onNext });
    const k = new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true });
    screen.getByRole('heading', { name: 'Alpha' }).dispatchEvent(k);
    expect(k.defaultPrevented).toBe(false);
    expect(onNext).not.toHaveBeenCalled();
  });

  test("Escape in a question asked inside the window answers the question, not the window", () => {
    const onClose = vi.fn();
    renderDialog(undefined, onClose);
    const cancel = new Event('cancel', { cancelable: true });
    screen.getByRole('dialog', { name: 'Discard your unsaved changes to Alpha?' }).dispatchEvent(cancel);
    expect(onClose).not.toHaveBeenCalled();
  });

  test("the item's actions are in a menu on the window's bar", () => {
    const onArchive = vi.fn();
    render(
      <ProjectDialog label="Alpha" actions={[{ label: 'Archive', onSelect: onArchive }]} onClose={vi.fn()}>
        <p>Body</p>
      </ProjectDialog>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Actions for this project' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(onArchive).toHaveBeenCalledTimes(1);
  });
});
