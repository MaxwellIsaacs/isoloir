import type { PartialInputHTMLAttributes } from 'preact';
import { cx } from './cx';

export type TextInputProps = Omit<PartialInputHTMLAttributes<HTMLInputElement>, 'size' | 'class' | 'role' | 'type'> & {
  class?: string;
  type?: 'text' | 'email' | 'search' | 'url' | 'tel' | 'password' | 'number';
  mono?: boolean;
};

export function TextInput(props: TextInputProps) {
  const { class: cls, mono, type = 'text', ...rest } = props;
  return <input {...rest} type={type as 'text'} class={cx('control', mono && 'control--mono', cls)} />;
}
