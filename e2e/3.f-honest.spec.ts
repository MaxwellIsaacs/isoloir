import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixtures.js';

const LIMIT_IDS = ['coercion', 'per_browser', 'network_correlation', 'split_view', 'organiser_controls_roll', 'server_held_key', 'browser_storage', 'public_order'];

test('3.f the page says it is not a blockchain and never claims to be one', async ({ page }) => {
  await page.goto('/honest');
  const text = await page.locator('main').innerText();
  expect(text).toContain('Isoloir is not a blockchain and does not need one.');
  const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => /blockchain/i.test(s));
  expect(sentences.length).toBeGreaterThan(0);
  for (const s of sentences) expect(s).toMatch(/not a blockchain/i);
  await expect(page).toHaveTitle(/What Isoloir protects, and what it does not/);
});

test('3.f every limit is rendered with a heading and at least two sentences', async ({ page }) => {
  await page.goto('/honest');
  for (const id of LIMIT_IDS) {
    const section = page.locator(`[data-limit="${id}"]`);
    await expect(section, id).toHaveCount(1);
    await expect(section.locator('h3'), id).toHaveCount(1);
    expect((await section.locator('h3').innerText()).length).toBeGreaterThan(10);
    const body = await section.locator('p').innerText();
    expect(body.split(/(?<=[.!?])\s+/).length, id).toBeGreaterThanOrEqual(2);
  }
});

test('3.f links to how, log and each how anchor are present', async ({ page }) => {
  await page.goto('/honest');
  const main = page.locator('main');
  for (const href of ['/how', '/log', '/how#seal', '/how#prove', '/how#log', '/how#count', '/how#recount']) {
    await expect(main.locator(`a[href="${href}"]`).first(), href).toBeVisible();
  }
});

test('3.f reading order: one h1, headings in order, landmarks present', async ({ page }) => {
  await page.goto('/honest');
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('h1')).toHaveText('What Isoloir protects, and what it does not');
  const levels = await page.locator('main h1, main h2, main h3').evaluateAll((els) => els.map((e) => Number(e.tagName[1])));
  expect(levels[0]).toBe(1);
  for (let i = 1; i < levels.length; i++) expect(levels[i]! - levels[i - 1]!, `heading ${i}`).toBeLessThanOrEqual(1);
  const h2 = await page.locator('main h2').allInnerTexts();
  expect(h2.map((t) => t.toLowerCase())).toEqual(['what you can rely on', 'what it does not do', 'who it is for', 'who it is not for', 'check it yourself']);
  await expect(page.locator('header')).toHaveCount(1);
  await expect(page.locator('main')).toHaveCount(1);
  await expect(page.locator('footer')).toHaveCount(1);
});

test('3.f honest page has no axe violations in light and dark', async ({ page }) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/honest');
    await expect(page.locator('h1')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const result = await new AxeBuilder({ page: page as never }).analyze();
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), scheme).toEqual([]);
  }
});

test('3.f line length stays under 75 characters on desktop and nothing overflows at 320 px', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/honest');
  await page.evaluate(() => document.fonts.ready);
  const longest = await page.evaluate(() => {
    let max = 0;
    let text = '';
    for (const p of Array.from(document.querySelectorAll('main p, main li'))) {
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const lines = new Map<number, string>();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? '';
        for (let i = 0; i < text.length; i++) {
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + 1);
          const rect = r.getClientRects()[0];
          if (!rect) continue;
          const top = Math.round(rect.top / 4);
          lines.set(top, (lines.get(top) ?? '') + text[i]);
        }
      }
      for (const l of lines.values()) { if (l.trim().length > max) { max = l.trim().length; text = l.trim(); } }
    }
    return { max, text };
  });
  expect(longest.max, longest.text).toBeLessThan(75);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/honest');
  await expect(page.locator('h1')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
