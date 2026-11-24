import type { ComponentChildren } from 'preact';
import { cx } from './cx';

export interface ProseProps {
  class?: string;
  children?: ComponentChildren;
}

/** Long-form text, styled like the site's .readme_prose. */
export function Prose(props: ProseProps) {
  return <div class={cx('prose', props.class)}>{props.children}</div>;
}
