// Module preload hints for the vote page (task 9.a). The built app lazy-loads every route, so a
// voter's first visit would otherwise discover the vote chunk only after the entry script ran.
// The server reads Vite's manifest once and adds `<link rel="modulepreload">` for the vote
// route's chunks (and its stylesheets) to the HTML it serves for /p/:id, and nothing else.
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

interface ManifestChunk {
  file: string;
  css?: string[];
  imports?: string[];
  dynamicImports?: string[];
}
type Manifest = Record<string, ManifestChunk>;

/** The entry of the vote route in the manifest. */
export const VOTE_ENTRY = 'src/routes/vote/index.tsx';
/** Chunks that live on the prover path and must not be preloaded: they load after first paint. */
const LAZY = /prover|worker|barretenberg|wasm|acvm|noirc/i;

/** Every file the route needs before it renders: the chunk, its static imports, their stylesheets. */
export function closureOf(manifest: Manifest, entry: string): { js: string[]; css: string[] } {
  const js: string[] = [];
  const css: string[] = [];
  const seen = new Set<string>();
  const visit = (key: string): void => {
    if (seen.has(key)) return;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk) return;
    if (!LAZY.test(chunk.file) && !js.includes(chunk.file)) js.push(chunk.file);
    for (const c of chunk.css ?? []) if (!css.includes(c)) css.push(c);
    for (const dep of chunk.imports ?? []) visit(dep);
  };
  visit(entry);
  return { js, css };
}

export function preloadTags(files: { js: string[]; css: string[] }, already: string): string {
  const tags: string[] = [];
  for (const f of files.js) if (!already.includes(`/${f}`)) tags.push(`<link rel="modulepreload" crossorigin href="/${f}" />`);
  for (const f of files.css) if (!already.includes(`/${f}`)) tags.push(`<link rel="stylesheet" crossorigin href="/${f}" />`);
  return tags.join('\n    ');
}

/** Reads the manifest of a built app, again only when the file changes. */
export function manifestReader(webDir: string): () => Promise<Manifest | null> {
  const path = join(webDir, '.vite', 'manifest.json');
  let cached: { mtimeMs: number; manifest: Manifest } | null = null;
  return async () => {
    try {
      const st = await stat(path);
      if (!cached || cached.mtimeMs !== st.mtimeMs) cached = { mtimeMs: st.mtimeMs, manifest: JSON.parse(await readFile(path, 'utf8')) as Manifest };
      return cached.manifest;
    } catch {
      return null;
    }
  };
}

/** Inserts the preload tags before `</head>`; the HTML is unchanged when there is nothing to add. */
export function withPreloads(html: string, files: { js: string[]; css: string[] }): string {
  const tags = preloadTags(files, html);
  if (!tags) return html;
  return html.replace('</head>', `    ${tags}\n  </head>`);
}
