import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

export interface ToastProps {
  message: string;
}

/** A polite live region. The element is always in the page so that changes are announced. */
export function Toast(props: ToastProps) {
  return (
    <div class="toast" role="status" aria-live="polite" aria-atomic="true">
      <p class="toast__item">{props.message}</p>
    </div>
  );
}

/** Returns show(message) and the node to render once near the root of your page. */
export function useToast(duration = 4000) {
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback(
    (text: string) => {
      clearTimeout(timer.current);
      setMessage('');
      setTimeout(() => setMessage(text), 30);
      timer.current = setTimeout(() => setMessage(''), duration);
    },
    [duration],
  );
  useEffect(() => () => clearTimeout(timer.current), []);
  return { show, node: <Toast message={message} /> };
}
