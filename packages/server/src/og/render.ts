import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { buildSvg, cleanText, FONT_SIZE, LABEL_FONT, QUESTION_FONT, wrapLines, type Label, type Measure } from './template.js';

export interface OgImage {
  png: Uint8Array;
  etag: string;
}

export interface RenderInput {
  /** Cache key, for example `<poll id>|<status>`. */
  key: string;
  question: string;
  label: Label;
}

export interface RendererOptions {
  fontDir: string;
  cacheSize?: number;
  /** Called with every SVG source before it is rendered. */
  onSvg?: (svg: string) => void;
}

const FONT_FILES = ['newsreader-latin-wght-normal.woff2', 'hanken-grotesk-latin-wght-normal.woff2'];

let wasmReady: Promise<void> | null = null;

/** The wasm module is initialised once per process, at first use. A failure is remembered. */
function initOnce(): Promise<void> {
  wasmReady ??= (async () => {
    const require = createRequire(import.meta.url);
    await initWasm(await readFile(require.resolve('@resvg/resvg-wasm/index_bg.wasm')));
  })();
  return wasmReady;
}

const PRINTABLE = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));

export class OgRenderer {
  private readonly cache = new Map<string, OgImage>();
  private readonly size: number;
  private readonly fontDir: string;
  private readonly onSvg: ((svg: string) => void) | undefined;
  private ready: Promise<boolean> | null = null;
  private fonts: Uint8Array[] = [];
  private widths = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();
  /** Number of renders that actually ran (not cache hits). */
  renders = 0;

  constructor(opts: RendererOptions) {
    this.fontDir = opts.fontDir;
    this.size = opts.cacheSize ?? 500;
    this.onSvg = opts.onSvg;
  }

  private options() {
    return {
      font: { fontBuffers: this.fonts, loadSystemFonts: false, defaultFontFamily: QUESTION_FONT, sansSerifFamily: LABEL_FONT },
      fitTo: { mode: 'original' as const },
    };
  }

  private measureChars(): void {
    const probe = (t: string): number => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="200"><text x="0" y="100" font-family="${QUESTION_FONT}" font-size="${FONT_SIZE}" font-weight="500">${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text></svg>`;
      const r = new Resvg(svg, this.options());
      const box = r.getBBox();
      const w = box ? box.width : 0;
      r.free();
      return w;
    };
    const base = probe('||');
    for (const c of PRINTABLE) this.widths.set(c, Math.max(0, probe(`|${c}|`) - base));
  }

  /** True once fonts and wasm are loaded. False, forever, if that failed. */
  available(): Promise<boolean> {
    this.ready ??= (async () => {
      try {
        await initOnce();
        this.fonts = await Promise.all(FONT_FILES.map(async (f) => new Uint8Array(await readFile(join(this.fontDir, f)))));
        this.measureChars();
        return true;
      } catch {
        return false;
      }
    })();
    return this.ready;
  }

  /** Advance width table with a safety margin; characters outside Latin 1 count as a full em. */
  readonly measure: Measure = (text) => {
    let w = 0;
    for (const ch of text) {
      if (ch === '…') w += FONT_SIZE * 0.9;
      else w += this.widths.get(ch) ?? FONT_SIZE;
    }
    return w * 1.04;
  };

  lines(question: string): string[] {
    return wrapLines(cleanText(question), this.measure);
  }

  /** Renders one at a time. Resolves to null when the renderer is unavailable. */
  async render(input: RenderInput): Promise<OgImage | null> {
    if (!(await this.available())) return null;
    const hit = this.cache.get(input.key);
    if (hit) {
      this.cache.delete(input.key);
      this.cache.set(input.key, hit);
      return hit;
    }
    const run = this.queue.then(() => this.renderNow(input));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private renderNow(input: RenderInput): OgImage {
    const hit = this.cache.get(input.key);
    if (hit) return hit;
    const svg = buildSvg({ lines: this.lines(input.question), label: input.label });
    this.onSvg?.(svg);
    const r = new Resvg(svg, this.options());
    let png: Uint8Array;
    try {
      const img = r.render();
      png = img.asPng();
      img.free();
    } finally {
      r.free();
    }
    this.renders++;
    const image: OgImage = { png, etag: `"${createHash('sha256').update(png).digest('base64url').slice(0, 22)}"` };
    this.cache.set(input.key, image);
    while (this.cache.size > this.size) {
      const oldest = this.cache.keys().next().value as string;
      this.cache.delete(oldest);
    }
    return image;
  }
}

const renderers = new WeakMap<object, OgRenderer>();

/** One renderer per context: the fonts come from that context's web build. */
export function rendererFor(ctx: { config: { webDir: string } }, opts: Partial<RendererOptions> = {}): OgRenderer {
  let r = renderers.get(ctx.config);
  if (!r) {
    r = new OgRenderer({ fontDir: join(ctx.config.webDir, 'fonts'), ...opts });
    renderers.set(ctx.config, r);
  }
  return r;
}
