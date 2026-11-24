import type { ComponentChildren } from 'preact';
import { cx } from './cx';

export interface DisclosureProps {
  summary: ComponentChildren;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  class?: string;
  children?: ComponentChildren;
}

/** Native details and summary, so it works without script and with every assistive technology. */
export function Disclosure(props: DisclosureProps) {
  return (
    <details class={cx('disclosure', props.class)} open={props.open} onToggle={(e) => props.onToggle?.((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>{props.summary}</summary>
      <div class="disclosure__body">{props.children}</div>
    </details>
  );
}
