import type { ComponentChildren } from 'preact';
import { cx } from './cx';

export interface RadioOption {
  value: string;
  label: ComponentChildren;
  hint?: ComponentChildren;
  disabled?: boolean;
}

export interface RadioGroupProps {
  name: string;
  legend: ComponentChildren;
  options: RadioOption[];
  value?: string;
  onChange?: (value: string) => void;
  class?: string;
}

/** A fieldset of native radio inputs, so keyboard behaviour is the browser's own. */
export function RadioGroup(props: RadioGroupProps) {
  return (
    <fieldset class={cx('group', props.class)}>
      <legend class="group__legend">{props.legend}</legend>
      {props.options.map((o) => (
        <label class="choice" key={o.value}>
          <input
            type="radio"
            name={props.name}
            value={o.value}
            checked={props.value === o.value}
            disabled={o.disabled}
            onChange={() => props.onChange?.(o.value)}
          />
          <span class="choice__text">
            <span>{o.label}</span>
            {o.hint ? <span class="choice__hint">{o.hint}</span> : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
