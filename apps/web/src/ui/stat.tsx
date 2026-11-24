import type { ComponentChildren } from 'preact';
import { cx } from './cx';

export interface StatProps {
  value: ComponentChildren;
  label: ComponentChildren;
  class?: string;
}

/** A big number with a mono label under it. */
export function Stat(props: StatProps) {
  return (
    <div class={cx('stat', props.class)}>
      <p class="stat__value">{props.value}</p>
      <p class="stat__label label">{props.label}</p>
    </div>
  );
}
