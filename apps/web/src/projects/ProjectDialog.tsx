import { useEffect, useRef, type ReactNode } from 'react';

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

/**
 * The open item, in a large modal window over the list: the browser's own `<dialog>`, so focus stays inside it and
 * the list behind can't be used until it closes. Escape asks to close, which the page answers (it may first ask
 * about unsaved changes); the window closes when the page stops rendering it. The arrows at its top open the item
 * before or after this one in the view's order, through the same question.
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

  return (
    <dialog
      ref={ref}
      className="dialog project-dialog"
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {nav && (
        <nav className="dialog-nav" aria-label="Projects">
          {nav.onPrevious && (
            <button type="button" className="icon-btn" aria-label="Previous project" onClick={nav.onPrevious}>
              {CHEVRON_UP}
            </button>
          )}
          {nav.onNext && (
            <button type="button" className="icon-btn" aria-label="Next project" onClick={nav.onNext}>
              {CHEVRON_DOWN}
            </button>
          )}
          <span className="hint dialog-nav-count">
            {nav.position} of {nav.count}
          </span>
        </nav>
      )}
      {children}
    </dialog>
  );
}
