import { useState } from 'preact/hooks';
import { announce } from './document';
import { copyText } from './copy';
import { cx } from './cx';

export interface HashTextProps {
  value: string;
  /** What this value is, used in the Copy button name. */
  label: string;
  /** Characters kept at the start and the end. */
  head?: number;
  tail?: number;
  copy?: boolean;
  class?: string;
}

export function shorten(value: string, head = 8, tail = 6): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

/** A shortened hash or key in mono. The full value is in the title, in text for screen readers, and one tap away. */
export function HashText(props: HashTextProps) {
  const [done, setDone] = useState(false);
  return (
    <span class={cx('hash', props.class)}>
      <code class="hash__text" title={props.value}>
        <span aria-hidden="true">{shorten(props.value, props.head, props.tail)}</span>
        <span class="sr-only">{props.value}</span>
      </code>
      {props.copy === false ? null : (
        <button
          type="button"
          class="hash__copy"
          aria-label={`Copy ${props.label}`}
          onClick={async () => {
            const ok = await copyText(props.value);
            announce(ok ? 'Copied' : 'Copy failed');
            setDone(ok);
            if (ok) setTimeout(() => setDone(false), 2000);
          }}
        >
          {done ? 'Copied' : 'Copy'}
        </button>
      )}
    </span>
  );
}
