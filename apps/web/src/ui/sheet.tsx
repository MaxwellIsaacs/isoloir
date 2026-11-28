import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef } from 'preact/hooks';
import { cx } from './cx';

const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  class?: string;
  children?: ComponentChildren;
}

/** A modal dialog on the native dialog element: focus is trapped, Escape closes, focus returns to the opener. */
export function Sheet(props: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  // True between our own dialog.close() and the close event it queues.
  const selfClosed = useRef(false);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (props.open && !dialog.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
    } else if (!props.open && dialog.open) {
      selfClosed.current = true;
      dialog.close();
    }
  }, [props.open]);
  return (
    <dialog
      ref={ref}
      class={cx('sheet', props.class)}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
      onClose={() => {
        // The close event is queued as a task, so it can arrive after the sheet was asked to open
        // again. A close we started ourselves already matches the state and must not call onClose,
        // or a quick reopen would be shut at once. A close the browser made on its own does.
        const ours = selfClosed.current;
        selfClosed.current = false;
        const dialog = ref.current;
        // The browser has normally put focus back on the opener already. Only step in if focus was
        // lost, so a late event never pulls focus away from where the person moved it.
        const active = document.activeElement;
        if (dialog && !dialog.open && (!active || active === document.body || dialog.contains(active))) opener.current?.focus();
        if (!ours && props.open) props.onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Tab') return;
        // Keep Tab inside the dialog: wrap from the last control to the first and back.
        const items = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
        const first = items[0];
        const last = items[items.length - 1];
        if (!first || !last) return;
        const active = document.activeElement;
        if (e.shiftKey && (active === first || active === e.currentTarget)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }}
    >
      <div class="sheet__head">
        <h2 class="heading" id={titleId}>
          {props.title}
        </h2>
        <button type="button" class="sheet__close" aria-label="Close" onClick={props.onClose}>
          {'×'}
        </button>
      </div>
      {props.children}
    </dialog>
  );
}
