import { cx } from './cx';

export interface SkeletonProps {
  lines?: number;
  class?: string;
}

/** Quiet placeholder lines. Hidden from assistive technology: say what is loading elsewhere. */
export function Skeleton(props: SkeletonProps) {
  return (
    <div class={cx('skeleton', props.class)} aria-hidden="true">
      {Array.from({ length: props.lines ?? 3 }, (_, i) => (
        <span class="skeleton__line" key={i} />
      ))}
    </div>
  );
}
