import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';

const CHEVRON_UP = (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
    <path d="m3.5 10 4.5-4.5 4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const CHEVRON_DOWN = (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
    <path d="m3.5 6 4.5 4.5 4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Where the open item sits among the items the view shows, and how to open its neighbours. */
export interface DialogNav {
  /** 1-based position of the open item, and how many there are. */
  position: number;
  count: number;
  onPrevious?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
}

/** Whether a key press is someone typing or choosing in a form control, where letters must stay letters. */
function isTyping(target: EventTarget): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest('input, textarea, select, [role="listbox"], [role="combobox"]') !== null;
}

/**
 * The open item, in a large modal window over the list: the browser's own `<dialog>`, so focus stays inside it and
 * the list behind can't be used until it closes. Escape asks to close, which the page answers (it may first ask
 * about unsaved changes); the window closes when the page stops rendering it. The arrows at its top open the item
 * before or after this one in the view's order, through the same question. K and J do the same from anywhere in the
 * window except a form control, and only while focus is in the window, so they never fire over another page.
 */
export function ProjectDialog({ label, nav, onClose, children }: { label: string; nav?: DialogNav | undefined; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    // The panel's heading is where reading starts.
    dialog.querySelector<HTMLElement>('.project-panel h2')?.focus();
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (!nav || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // A question asked over the window, such as "Discard your unsaved changes?", keeps its own keys.
    if (!(e.target instanceof Node) || (e.target instanceof Element && e.target.closest('dialog') !== ref.current) || isTyping(e.target)) return;
    const go = e.key === 'k' ? nav.onPrevious : e.key === 'j' ? nav.onNext : undefined;
    if (!go) return;
    e.preventDefault();
    go();
  };

  return (
    <dialog
      ref={ref}
      className="dialog project-dialog"
      aria-label={label}
      onKeyDown={onKeyDown}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {nav && (
        <nav className="dialog-nav" aria-label="Projects">
          {nav.onPrevious && (
            <button type="button" className="icon-btn" aria-label="Previous project" aria-keyshortcuts="K" title="Previous project (K)" onClick={nav.onPrevious}>
              {CHEVRON_UP}
            </button>
          )}
          {nav.onNext && (
            <button type="button" className="icon-btn" aria-label="Next project" aria-keyshortcuts="J" title="Next project (J)" onClick={nav.onNext}>
              {CHEVRON_DOWN}
            </button>
          )}
          <span className="hint dialog-nav-count">
            {nav.position} of {nav.count}
          </span>
          {nav.count > 1 && (
            // Screen readers hear the keys from the arrows' aria-keyshortcuts; this is the same, for the eye.
            <span className="hint dialog-nav-keys" aria-hidden="true">
              <kbd>K</kbd> previous, <kbd>J</kbd> next
            </span>
          )}
        </nav>
      )}
      {children}
    </dialog>
  );
}
