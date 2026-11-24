import type { ComponentChildren } from 'preact';

// Minimal shell from task 1.a. Task 2.c replaces it.
export function Shell(props: { children?: ComponentChildren }) {
  return (
    <>
      <header>
        <a href="/">Sealed</a>
      </header>
      <main id="main">{props.children}</main>
      <footer>
        <a href="/how">How it works</a> <a href="/honest">What it does not do</a>
      </footer>
    </>
  );
}
