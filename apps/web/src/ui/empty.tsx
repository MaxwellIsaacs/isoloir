import type { ComponentChildren } from 'preact';
import { cx } from './cx';

export interface EmptyProps {
  title: ComponentChildren;
  children?: ComponentChildren;
  /** A button or link offered to the reader. */
  action?: ComponentChildren;
  /** Heading level. Use 1 when the empty state is the whole page, for example a poll that does not exist. */
  level?: 1 | 2 | 3;
  class?: string;
}

export function Empty(props: EmptyProps) {
  const Tag = props.level === 3 ? 'h3' : props.level === 1 ? 'h1' : 'h2';
  return (
    <div class={cx('empty', props.class)}>
      <Tag class="heading">{props.title}</Tag>
      {props.children ? <p class="empty__body">{props.children}</p> : null}
      {props.action}
    </div>
  );
}
