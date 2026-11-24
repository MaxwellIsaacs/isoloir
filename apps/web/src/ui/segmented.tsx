import { useRef } from 'preact/hooks';
import { cx } from './cx';

export interface SegmentedOption {
  value: string;
  label: string;
}

export interface SegmentedProps {
  /** Accessible name of the group. */
  label: string;
  options: SegmentedOption[];
  value: string;
  onChange: (value: string) => void;
  class?: string;
}

/** A small single choice control. One tab stop, arrow keys move and select. */
export function Segmented(props: SegmentedProps) {
  const root = useRef<HTMLDivElement>(null);
  const { options, value } = props;
  const active = options.some((o) => o.value === value) ? value : options[0]?.value;
  const move = (from: number, step: number) => {
    const next = options[(from + step + options.length) % options.length];
    if (!next) return;
    props.onChange(next.value);
    root.current?.querySelectorAll<HTMLButtonElement>('[role=radio]')[(from + step + options.length) % options.length]?.focus();
  };
  return (
    <div class={cx('seg', props.class)} role="radiogroup" aria-label={props.label} ref={root}>
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          class="seg__item"
          aria-checked={o.value === value ? 'true' : 'false'}
          tabIndex={o.value === active ? 0 : -1}
          onClick={() => props.onChange(o.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
              e.preventDefault();
              move(i, 1);
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
              e.preventDefault();
              move(i, -1);
            }
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
