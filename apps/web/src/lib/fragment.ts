// URL fragments carry secrets (`#k=` organiser secret, `#i=` invite token). They never reach the server.

export interface Fragment {
  k?: string;
  i?: string;
}

const B64U = /^[A-Za-z0-9_-]+$/;

export function parseFragment(hash: string): Fragment {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const out: Fragment = {};
  for (const part of raw.split('&')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const key = part.slice(0, eq);
    const value = part.slice(eq + 1);
    if ((key === 'k' || key === 'i') && B64U.test(value) && out[key] === undefined) out[key] = value;
  }
  return out;
}

export const buildAdminFragment = (secretB64u: string): string => `#k=${secretB64u}`;
export const buildInviteFragment = (tokenB64u: string): string => `#i=${tokenB64u}`;

/** Replaces the current URL without the fragment, so the secret does not sit in the address bar. */
export function stripFragment(): void {
  if (typeof window === 'undefined' || !window.location.hash) return;
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
}
