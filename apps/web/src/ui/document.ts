import { useEffect } from 'preact/hooks';

const SITE = 'Isoloir';

/** Sets the document title to "<title> · Isoloir" (just "Isoloir" when empty) while the caller is mounted. */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    document.title = title ? `${title} · ${SITE}` : SITE;
  }, [title]);
}

function liveRegion(): HTMLElement {
  let el = document.getElementById('sealed-live');
  if (!el) {
    el = document.createElement('div');
    el.id = 'sealed-live';
    el.className = 'sr-only';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-atomic', 'true');
    document.body.appendChild(el);
  }
  return el;
}

/** Says something to screen readers through the shared polite live region. */
export function announce(message: string): void {
  const el = liveRegion();
  el.textContent = '';
  // A change of text is what gets announced, so clear first and set on the next task.
  setTimeout(() => {
    el.textContent = message;
  }, 30);
}
