import type { ComponentChildren } from 'preact';
import { cx } from './cx';

export interface PageHeadProps {
  /** The mono label line above the title. */
  label?: ComponentChildren;
  title: ComponentChildren;
  /** Sets the title as the big serif statement instead of a heading-lg. */
  statement?: boolean;
  /** Heading level. A page has one level 1. */
  level?: 1 | 2;
  children?: ComponentChildren;
  class?: string;
}

export function PageHead(props: PageHeadProps) {
  const Tag = props.level === 2 ? 'h2' : 'h1';
  return (
    <div class={cx('pagehead', props.class)}>
      {props.label ? <p class="pagehead__label label">{props.label}</p> : null}
      <Tag class={props.statement ? 'statement' : 'heading-lg'}>{props.title}</Tag>
      {props.children ? <div class="pagehead__lede text-body">{props.children}</div> : null}
    </div>
  );
}
