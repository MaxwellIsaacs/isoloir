// The share image: an SVG template and the line wrapping that keeps it inside the canvas.
// No option text and no counts ever reach this file: it takes a question and a label only.

export const WIDTH = 1200;
export const HEIGHT = 630;
export const PAPER = '#e7e3f5';
export const INK = '#15131c';
export const ACCENT = '#6a57e6';

export const QUESTION_FONT = 'Newsreader';
export const LABEL_FONT = 'Hanken Grotesk';
export const FONT_SIZE = 62;
export const LINE_HEIGHT = 80;
export const MAX_LINES = 4;
export const LEFT = 80;
export const MAX_TEXT_WIDTH = WIDTH - 2 * LEFT;
const FIRST_BASELINE = 250;

export type Label = 'SEALED POLL' | 'RESULTS OPEN';

/** Width in pixels of a string at FONT_SIZE. */
export type Measure = (text: string) => number;

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Control characters are not valid in XML. Whitespace runs collapse to one space. */
export function cleanText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function fitWithEllipsis(text: string, measure: Measure, max: number): string {
  const chars = Array.from(text.replace(/\s+$/, ''));
  while (chars.length > 0 && measure(chars.join('') + '…') > max) chars.pop();
  return (chars.join('').replace(/[\s.,;:!?-]+$/, '')) + '…';
}

/**
 * Greedy wrap into at most `maxLines` lines no wider than `max`. When the text does not fit, the
 * last line ends with an ellipsis and still fits. A single word wider than a line is split.
 */
export function wrapLines(text: string, measure: Measure, max = MAX_TEXT_WIDTH, maxLines = MAX_LINES): string[] {
  const words = cleanText(text).split(' ').filter(Boolean);
  const lines: string[] = [];
  let current = '';
  let i = 0;
  while (i < words.length) {
    let word = words[i] as string;
    const candidate = current === '' ? word : `${current} ${word}`;
    if (measure(candidate) <= max) {
      current = candidate;
      i++;
      continue;
    }
    if (current !== '') {
      lines.push(current);
      current = '';
    } else {
      // The word alone is too wide: take as many characters as fit.
      const chars = Array.from(word);
      let n = chars.length;
      while (n > 1 && measure(chars.slice(0, n).join('')) > max) n--;
      lines.push(chars.slice(0, n).join(''));
      word = chars.slice(n).join('');
      if (word === '') i++;
      else words[i] = word;
    }
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && current !== '') {
    lines.push(current);
    current = '';
    i = words.length;
  }
  const truncated = lines.length === maxLines && (i < words.length || current !== '');
  if (lines.length === 0) return [];
  if (truncated) {
    // Everything that did not fit is dropped; the last line carries the ellipsis.
    const rest = lines.length === maxLines ? words.slice(i) : [];
    const last = [lines[maxLines - 1] as string, ...rest].join(' ');
    lines[maxLines - 1] = fitWithEllipsis(last, measure, max);
  }
  return lines;
}

export interface SvgInput {
  lines: string[];
  label: Label;
}

/** The SVG source handed to resvg. */
export function buildSvg({ lines, label }: SvgInput): string {
  const text = lines
    .map(
      (line, i) =>
        `<text x="${LEFT}" y="${FIRST_BASELINE + i * LINE_HEIGHT}" font-family="${QUESTION_FONT}" font-size="${FONT_SIZE}" font-weight="500" fill="${INK}">${escapeXml(line)}</text>`,
    )
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">` +
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="${PAPER}"/>` +
    `<text x="${LEFT}" y="110" font-family="${LABEL_FONT}" font-size="26" font-weight="600" letter-spacing="5" fill="${INK}">${escapeXml(label)}</text>` +
    `<rect x="${LEFT}" y="140" width="96" height="6" fill="${ACCENT}"/>` +
    text +
    `<text x="${LEFT}" y="585" font-family="${QUESTION_FONT}" font-size="44" font-weight="700" fill="${INK}">Isoloir</text>` +
    `</svg>`
  );
}
