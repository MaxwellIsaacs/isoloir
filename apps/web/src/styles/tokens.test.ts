import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'tokens.css'), 'utf8');

const DARK_AT = css.indexOf('@media (prefers-color-scheme: dark)');
const REDUCED_AT = css.indexOf('@media (prefers-reduced-motion: reduce)');
const light = css.slice(0, DARK_AT);
const dark = css.slice(DARK_AT, REDUCED_AT);
const reduced = css.slice(REDUCED_AT);

function token(block: string, name: string): string {
  const m = new RegExp(`${name}:\\s*([^;]+);`).exec(block);
  if (!m) throw new Error(`token ${name} not found`);
  return m[1]!.trim();
}

function luminance(hex: string): number {
  const n = hex.replace('#', '');
  const ch = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe('design tokens', () => {
  it('tokens match maxisaacs.com exactly', () => {
    expect(token(light, '--color-paper')).toBe('#e7e3f5');
    expect(token(light, '--color-ink')).toBe('#15131c');
    expect(token(light, '--color-grey')).toBe('#6f6a82');
    expect(token(light, '--color-line')).toBe('#15131c1a');
    expect(token(light, '--color-accent')).toBe('#6a57e6');
    expect(token(light, '--color-white')).toBe('#ffffff');
    expect(token(light, '--ease')).toBe('cubic-bezier(0.22, 0.9, 0.3, 1)');
    expect(token(light, '--transition-duration-fast')).toBe('0.2s');
    expect(token(light, '--transition-duration')).toBe('0.4s');
    expect(token(light, '--touch-min')).toBe('44px');
    expect(token(light, '--radius')).toBe('4px');
    expect(token(light, '--measure')).toBe('34rem');

    expect(token(dark, '--color-paper')).toBe('#15131c');
    expect(token(dark, '--color-ink')).toBe('#e7e3f5');
    expect(token(dark, '--color-accent')).toBe('#8f80f0');
    expect(token(dark, '--color-grey')).toBe('#a39eb8');
    expect(token(dark, '--wallpaper-opacity')).toBe('0.08');
    expect(token(light, '--wallpaper-opacity')).toBe('0.16');

    expect(token(light, '--font-serif')).toContain("'Newsreader'");
    expect(token(light, '--font-display')).toContain("'Hanken Grotesk'");
    expect(token(light, '--font-sans')).toContain("'Source Sans 3'");
    expect(token(light, '--font-mono')).toBe("ui-monospace, 'SFMono-Regular', 'Menlo', monospace");

    // Fluid sizes are clamp(min, intercept + slope vw, max) between 340 and 1400 px.
    const fluid: Array<[string, number, number]> = [
      ['--text-display', 64, 168],
      ['--text-heading-lg', 40, 72],
      ['--text-heading', 22, 30],
      ['--text-body', 16, 19],
      ['--text-body-sm', 14, 16],
      ['--text-label', 12, 13],
      ['--spacing-fluid-xs', 8, 10],
      ['--spacing-fluid-sm', 16, 24],
      ['--spacing-fluid-md', 24, 32],
      ['--spacing-fluid-lg', 32, 40],
      ['--spacing-fluid-xl', 40, 56],
      ['--spacing-fluid-2xl', 56, 80],
      ['--spacing-fluid-3xl', 80, 128],
      ['--spacing-fluid-4xl', 128, 160],
    ];
    for (const [name, min, max] of fluid) {
      const m = /^clamp\(([\d.]+)rem, ([\d.]+)rem \+ ([\d.]+)vw, ([\d.]+)rem\)$/.exec(token(light, name));
      expect(m, name).not.toBeNull();
      const [lo, base, slope, hi] = [1, 2, 3, 4].map((i) => Number(m![i]));
      expect(lo! * 16, name).toBeCloseTo(min, 3);
      expect(hi! * 16, name).toBeCloseTo(max, 3);
      const at = (vw: number) => Math.min(Math.max(base! * 16 + (slope! / 100) * vw, min), max);
      expect(at(340), `${name} at 340`).toBeCloseTo(min, 1);
      expect(at(1400), `${name} at 1400`).toBeCloseTo(max, 1);
    }
  });

  it('reduced motion sets both durations to zero', () => {
    expect(token(reduced, '--transition-duration-fast')).toBe('0s');
    expect(token(reduced, '--transition-duration')).toBe('0s');
  });

  it('every colour pair used for text meets WCAG AA', () => {
    const set = (block: string) => ({
      paper: token(block, '--color-paper'),
      ink: token(block, '--color-ink'),
      grey: token(block, '--color-grey'),
      accent: token(block, '--color-accent'),
    });
    const l = set(light);
    const d = set(dark);
    const white = token(light, '--color-white');
    const muted = { light: token(light, '--color-muted'), dark: token(dark, '--color-muted') };

    // Normal text needs 4.5. Large text (at least 24 px, or 18.66 px bold) needs 3.
    expect(contrast(l.ink, l.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(l.paper, l.ink)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(muted.light, l.paper)).toBeGreaterThanOrEqual(4.5);
    // Grey on paper is 4.1:1, so grey is used for large text and decoration only. Small text uses muted.
    expect(contrast(l.grey, l.paper)).toBeGreaterThanOrEqual(3);
    expect(contrast(l.accent, l.paper)).toBeGreaterThanOrEqual(3);
    expect(contrast(white, l.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token(light, '--color-on-accent'), l.accent)).toBeGreaterThanOrEqual(4.5);

    expect(contrast(d.ink, d.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.paper, d.ink)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(muted.dark, d.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.grey, d.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.accent, d.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token(dark, '--color-on-accent'), d.accent)).toBeGreaterThanOrEqual(4.5);
  });
});
