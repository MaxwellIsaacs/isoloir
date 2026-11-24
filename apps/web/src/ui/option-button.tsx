import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import { cx } from './cx';

export type OptionState = 'idle' | 'selected' | 'pending' | 'done' | 'disabled';

const STATE_TEXT: Record<OptionState, string> = {
  idle: '',
  selected: 'Selected',
  pending: 'Sealing',
  done: 'Sealed',
  disabled: '',
};

export type OptionButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'label' | 'class' | 'role'> & {
  class?: string;
  label: ComponentChildren;
  description?: ComponentChildren;
  state?: OptionState;
  /** Replaces the default mono state text (Selected, Sealing, Sealed). */
  stateText?: string;
  onSelect?: () => void;
};

/** The big tappable ballot option. Full width, serif label. */
export function OptionButton(props: OptionButtonProps) {
  const { label, description, state = 'idle', stateText, onSelect, class: cls, onClick, ...rest } = props;
  const text = stateText ?? STATE_TEXT[state];
  const inert = state === 'pending' || state === 'done';
  return (
    <button
      {...rest}
      type="button"
      class={cx('option', cls)}
      data-state={state}
      disabled={state === 'disabled'}
      aria-pressed={state === 'idle' || state === 'disabled' ? 'false' : 'true'}
      aria-busy={state === 'pending' ? 'true' : undefined}
      aria-disabled={inert ? 'true' : undefined}
      onClick={(e) => {
        if (inert) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
        onSelect?.();
      }}
    >
      <span class="option__text">
        <span class="option__label">{label}</span>
        {description ? <span class="option__desc">{description}</span> : null}
      </span>
      {text ? <span class="option__state label">{text}</span> : null}
    </button>
  );
}
