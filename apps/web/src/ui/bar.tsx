import type { ComponentChildren } from 'preact';
import { cx } from './cx';
import { Label } from './label';

export interface BarProps {
  label: ComponentChildren;
  value: number;
  total: number;
  winner?: boolean;
  class?: string;
}

/** A horizontal result bar. The fill width is set through the --bar custom property. */
export function Bar(props: BarProps) {
  const pct = props.total > 0 ? Math.round((props.value / props.total) * 1000) / 10 : 0;
  return (
    <div class={cx('bar', props.class)} data-winner={props.winner ? 'true' : 'false'}>
      <div class="bar__row">
        <span class="bar__label">{props.label}</span>
        <span class="bar__figures label">
          {props.winner ? <Label tone="accent">Winner</Label> : null}
          <span>
            {props.value} of {props.total}
          </span>
          <span>{pct}%</span>
        </span>
      </div>
      <span class="bar__track" aria-hidden="true">
        <span class="bar__fill" style={{ '--bar': String(pct) }} />
      </span>
    </div>
  );
}
