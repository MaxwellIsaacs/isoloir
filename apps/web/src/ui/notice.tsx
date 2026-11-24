import type { ComponentChildren } from 'preact';
import { cx } from './cx';

export type NoticeTone = 'info' | 'warn' | 'error';

const WORD: Record<NoticeTone, string> = { info: 'Note', warn: 'Careful', error: 'Problem' };

export interface NoticeProps {
  tone?: NoticeTone;
  title?: ComponentChildren;
  class?: string;
  children?: ComponentChildren;
}

/** Info and warn are polite status messages. Error is an alert. The tone is also said in words. */
export function Notice(props: NoticeProps) {
  const tone = props.tone ?? 'info';
  return (
    <div class={cx('notice', props.class)} data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
      <p class="label">{WORD[tone]}</p>
      {props.title ? <p class="notice__title">{props.title}</p> : null}
      {props.children ? <div>{props.children}</div> : null}
    </div>
  );
}
