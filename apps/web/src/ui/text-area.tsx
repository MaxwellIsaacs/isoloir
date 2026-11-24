import type { TextareaHTMLAttributes } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { cx } from './cx';

type NativeTextArea = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'class' | 'role'> & { class?: string };

export interface TextAreaProps extends NativeTextArea {
  value?: string;
}

/** A textarea that grows with its content. */
export function TextArea(props: TextAreaProps) {
  const { class: cls, onInput, rows = 2, ...rest } = props;
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  };
  useLayoutEffect(fit, [props.value]);
  return (
    <textarea
      {...rest}
      ref={ref}
      rows={rows}
      class={cx('control', cls)}
      onInput={(e) => {
        fit();
        onInput?.(e);
      }}
    />
  );
}
