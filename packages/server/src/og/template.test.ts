import { describe, expect, it } from 'vitest';
import { buildSvg, escapeXml, MAX_LINES, MAX_TEXT_WIDTH, wrapLines } from './template.js';

const measure = (t: string): number => Array.from(t).length * 30;

describe('og template', () => {
  it('wraps a long question to at most four lines that fit, ending in an ellipsis', () => {
    const q = 'word '.repeat(80);
    const lines = wrapLines(q, measure);
    expect(lines.length).toBe(MAX_LINES);
    for (const l of lines) expect(measure(l)).toBeLessThanOrEqual(MAX_TEXT_WIDTH);
    expect(lines[MAX_LINES - 1]?.endsWith('…')).toBe(true);
  });

  it('keeps a short question whole and never adds an ellipsis', () => {
    expect(wrapLines('Where should we eat?', measure)).toEqual(['Where should we eat?']);
  });

  it('splits a single word wider than the canvas', () => {
    const lines = wrapLines('x'.repeat(200), measure);
    expect(lines.length).toBeLessThanOrEqual(MAX_LINES);
    for (const l of lines) expect(measure(l)).toBeLessThanOrEqual(MAX_TEXT_WIDTH);
  });

  it('escapes markup in the svg source', () => {
    const svg = buildSvg({ lines: ['<b>"tonight"</b> & more'], label: 'SEALED POLL' });
    expect(svg).not.toContain('<b>');
    expect(escapeXml('<&>')).toBe('&lt;&amp;&gt;');
    expect(svg).toContain('#e7e3f5');
    expect(svg).toContain('#6a57e6');
    expect(svg).toContain('#15131c');
  });
});
