import type { ComponentChildren } from 'preact';
import { cx } from './cx';

export interface EmptyProps {
  title: ComponentChildren;
  children?: ComponentChildren;
  /** A button or link offered to the reader. */
  action?: ComponentChildren;
  level?: 2 | 3;
  class?: string;
}

export function Empty(props: EmptyProps) {
  const Tag = props.level === 3 ? 'h3' : 'h2';
  return (
    <div class={cx('empty', props.class)}>
      <Tag class="heading">{props.title}</Tag>
      {props.children ? <p class="empty__body">{props.children}</p> : null}
      {props.action}
    </div>
  );
}
