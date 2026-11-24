import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { announce } from './document';
import { Button } from './button';
import { copyText } from './copy';
import { cx } from './cx';

export interface CopyFieldProps {
  value: string;
  /** Accessible name of the read-only value. */
  label: string;
  class?: string;
}

/** A read-only value with a Copy button that announces "Copied". */
export function CopyField(props: CopyFieldProps) {
  const id = useId();
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div class={cx('copyfield', props.class)}>
      <input id={id} class="control control--mono" type="text" readOnly value={props.value} aria-label={props.label} onFocus={(e) => e.currentTarget.select()} />
      <Button
        variant="secondary"
        aria-describedby={id}
        onClick={async () => {
          const ok = await copyText(props.value);
          announce(ok ? 'Copied' : 'Copy failed, select the text and copy it by hand');
          if (ok) {
            setDone(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setDone(false), 2000);
          }
        }}
      >
        {done ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}
