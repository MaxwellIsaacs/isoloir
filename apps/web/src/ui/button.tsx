import type { PartialAnchorHTMLAttributes, ComponentChildren, ButtonHTMLAttributes } from 'preact';
import { cx } from './cx';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet';
export type ButtonSize = 'md' | 'lg';

type NativeButton = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'size' | 'class' | 'role'> & { class?: string };

export interface ButtonProps extends NativeButton {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** While true the button ignores clicks, sets aria-busy and shows busyLabel instead of its children. */
  busy?: boolean;
  /** The label shown while busy. A spinner alone is never enough. */
  busyLabel?: string;
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
  children?: ComponentChildren;
}

export function Button(props: ButtonProps) {
  const { variant = 'primary', size = 'md', busy = false, busyLabel = 'Working', class: cls, children, onClick, type = 'button', ...rest } = props;
  return (
    <button
      {...rest}
      type={type}
      class={cx('btn', `btn--${variant}`, size === 'lg' && 'btn--lg', cls)}
      aria-busy={busy ? 'true' : undefined}
      aria-disabled={busy ? 'true' : undefined}
      onClick={(e) => {
        if (busy) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
    >
      {busy ? busyLabel : children}
    </button>
  );
}

type NativeAnchor = Omit<PartialAnchorHTMLAttributes<HTMLAnchorElement>, 'size' | 'class' | 'role' | 'href'> & { class?: string };

export interface LinkButtonProps extends NativeAnchor {
  href: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Opens in a new tab with noopener. */
  external?: boolean;
  children?: ComponentChildren;
}

/** A link that looks like a Button. */
export function LinkButton(props: LinkButtonProps) {
  const { variant = 'secondary', size = 'md', external, class: cls, children, ...rest } = props;
  return (
    <a
      {...rest}
      class={cx('btn', `btn--${variant}`, size === 'lg' && 'btn--lg', cls)}
      target={external ? '_blank' : rest.target}
      rel={external ? 'noopener noreferrer' : rest.rel}
    >
      {children}
    </a>
  );
}
