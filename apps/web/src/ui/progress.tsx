import { cx } from './cx';

export interface ProgressProps {
  /** Accessible name. */
  label: string;
  /** 0 to max. Leave out for an indeterminate bar. */
  value?: number;
  max?: number;
  class?: string;
}

export function Progress(props: ProgressProps) {
  const max = props.max ?? 100;
  const determinate = typeof props.value === 'number';
  const pct = determinate ? Math.max(0, Math.min(100, (props.value! / max) * 100)) : 0;
  return (
    <div
      class={cx('progress', props.class)}
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={determinate ? props.value : undefined}
      data-indeterminate={determinate ? 'false' : 'true'}
    >
      <span class="progress__fill" style={determinate ? { '--progress': String(pct) } : undefined} />
    </div>
  );
}
