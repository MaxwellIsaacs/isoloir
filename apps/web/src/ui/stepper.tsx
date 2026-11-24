import { cx } from './cx';

export interface StepperProps {
  steps: string[];
  /** Zero based index of the current step. */
  current: number;
  /** When given, each step is a button. */
  onSelect?: (index: number) => void;
  label?: string;
  class?: string;
}

/** An ordered list of steps with the current one marked. */
export function Stepper(props: StepperProps) {
  return (
    <ol class={cx('stepper', props.class)} aria-label={props.label ?? 'Steps'}>
      {props.steps.map((s, i) => {
        const common = {
          class: 'stepper__item',
          'data-done': i < props.current ? 'true' : 'false',
          'aria-current': i === props.current ? ('step' as const) : undefined,
        };
        return (
          <li key={s}>
            {props.onSelect ? (
              <button type="button" {...common} onClick={() => props.onSelect?.(i)}>
                {s}
              </button>
            ) : (
              <span {...common}>{s}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
