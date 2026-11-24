import type { ComponentChildren } from 'preact';
import { cx } from './cx';

export interface LabelProps {
  children?: ComponentChildren;
  tone?: 'default' | 'solid' | 'accent';
  class?: string;
}

/** A mono uppercase chip for status, counts, key ids and metadata. */
export function Label(props: LabelProps) {
  const tone = props.tone ?? 'default';
  return <span class={cx('chip', tone !== 'default' && `chip--${tone}`, props.class)}>{props.children}</span>;
}
