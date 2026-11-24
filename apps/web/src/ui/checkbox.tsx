import type { ComponentChildren, PartialInputHTMLAttributes } from 'preact';
import { cx } from './cx';

export type CheckboxProps = Omit<PartialInputHTMLAttributes<HTMLInputElement>, 'label' | 'class' | 'role' | 'type'> & {
  class?: string;
  label: ComponentChildren;
  hint?: ComponentChildren;
  checked?: boolean;
  disabled?: boolean;
};

export function Checkbox(props: CheckboxProps) {
  const { label, hint, class: cls, ...rest } = props;
  return (
    <label class={cx('choice', cls)}>
      <input {...rest} type="checkbox" />
      <span class="choice__text">
        <span>{label}</span>
        {hint ? <span class="choice__hint">{hint}</span> : null}
      </span>
    </label>
  );
}
