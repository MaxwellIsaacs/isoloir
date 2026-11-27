import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import { cx } from './cx';

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: 'true';
  'aria-required'?: 'true';
}

export interface FieldProps {
  label: ComponentChildren;
  hint?: ComponentChildren;
  error?: ComponentChildren;
  required?: boolean;
  class?: string;
  /** Receives the id and aria attributes to spread on the control. */
  children: (control: FieldControlProps) => ComponentChildren;
}

/** A label, optional hint and error, wired to its control with aria-describedby. */
export function Field(props: FieldProps) {
  const base = useId();
  const id = `${base}-control`;
  const hintId = props.hint ? `${base}-hint` : undefined;
  const errorId = props.error ? `${base}-error` : undefined;
  const describedby = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div class={cx('field', props.class)}>
      <label class="field__label" for={id}>
        {props.label}
        {props.required ? <span class="muted"> (required)</span> : null}
      </label>
      {props.hint ? (
        <p class="field__hint" id={hintId}>
          {props.hint}
        </p>
      ) : null}
      {props.children({
        id,
        'aria-describedby': describedby,
        'aria-invalid': props.error ? 'true' : undefined,
        'aria-required': props.required ? 'true' : undefined,
      })}
      {props.error ? (
        <p class="field__error" id={errorId} role="alert">
          <span class="sr-only">Error: </span>
          {props.error}
        </p>
      ) : null}
    </div>
  );
}
