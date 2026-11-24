import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { useLocation } from 'preact-iso';
import { announce } from './document';
import { Label } from './label';
import './ui.css';

let serverKeyId: string | null = null;
const listeners = new Set<(id: string | null) => void>();

/** Sets the server key id shown in the footer. Call with null to clear it. */
export function setServerKeyId(id: string | null): void {
  serverKeyId = id;
  listeners.forEach((fn) => fn(id));
}

function useServerKeyId(): string | null {
  const [id, setId] = useState(serverKeyId);
  useEffect(() => {
    listeners.add(setId);
    setId(serverKeyId);
    return () => {
      listeners.delete(setId);
    };
  }, []);
  return id;
}

const NAV: Array<[href: string, text: string]> = [
  ['/new', 'new poll'],
  ['/how', 'how it works'],
  ['/honest', 'what it protects'],
  ['/log', 'log'],
];

export interface ShellProps {
  children?: ComponentChildren;
  /** Overrides the key id set with setServerKeyId. */
  keyId?: string | null;
}

export function Shell(props: ShellProps) {
  const { path } = useLocation();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const stored = useServerKeyId();
  const keyId = props.keyId === undefined ? stored : props.keyId;

  // On a route change, move focus to main so keyboard and screen reader users start at the top.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    announce(document.title);
  }, [path]);

  return (
    <>
      <a class="shell__skip" href="#main">
        Skip to content
      </a>
      <header class="shell__head">
        <div class="container shell__bar">
          <a class="shell__mark" href="/">
            Sealed
          </a>
          <nav aria-label="Main">
            <ul class="shell__nav">
              {NAV.map(([href, text]) => (
                <li key={href}>
                  <a href={href} aria-current={path === href ? 'page' : undefined}>
                    {text}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </header>
      <main id="main" tabIndex={-1} ref={main} class="container shell__main">
        {props.children}
      </main>
      <footer class="container shell__foot">
        <a class="label" href="https://maxisaacs.com">
          A project by Max Isaacs
        </a>
        {keyId ? (
          <span class="shell__key">
            <Label>Server key</Label>
            <code class="label">{keyId}</code>
          </span>
        ) : null}
      </footer>
    </>
  );
}
