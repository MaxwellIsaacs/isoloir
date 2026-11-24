import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixtures.js';

const COMPONENTS = [
  'Shell', 'Button', 'LinkButton', 'Field', 'TextInput', 'TextArea', 'OptionButton', 'Checkbox', 'RadioGroup', 'Segmented',
  'Disclosure', 'Label', 'Stat', 'Bar', 'Stepper', 'Notice', 'Toast', 'CopyField', 'QrCode', 'Progress', 'Sheet', 'HashText',
  'PageHead', 'Prose', 'Empty', 'Skeleton',
];

const INTERACTIVE = 'button, a[href], input, select, textarea, summary, [role=button]';

async function open(page: import('@playwright/test').Page) {
  await page.goto('/styleguide');
  await expect(page.locator('[data-sg="Button"]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

test('2.c styleguide renders every component', async ({ page }) => {
  await open(page);
  for (const name of COMPONENTS) {
    await expect(page.locator(`main [data-sg="${name}"]`), name).toHaveCount(1);
  }
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('footer a[href="https://maxisaacs.com"]')).toHaveText('A project by Max Isaacs');
  await expect(page.locator('header nav a')).toHaveText(['new poll', 'how it works', 'what it protects', 'log']);
});

test('2.c computed fonts are Newsreader, Hanken Grotesk and Source Sans 3 and are loaded from this origin', async ({ page, noThirdParty, baseURL }) => {
  const fontUrls: string[] = [];
  page.on('response', (r) => {
    if (/\.woff2?(\?|$)/.test(r.url())) fontUrls.push(r.url());
  });
  await open(page);
  const result = await page.evaluate(async () => {
    await Promise.all([
      document.fonts.load('400 24px "Newsreader"'),
      document.fonts.load('600 24px "Hanken Grotesk"'),
      document.fonts.load('400 16px "Source Sans 3"'),
    ]);
    const family = (sel: string) => getComputedStyle(document.querySelector(sel)!).fontFamily;
    return {
      statement: family('.statement'),
      display: family('.heading-lg'),
      body: family('.text-body'),
      newsreader: document.fonts.check('400 24px "Newsreader"'),
      hanken: document.fonts.check('600 24px "Hanken Grotesk"'),
      source: document.fonts.check('400 16px "Source Sans 3"'),
      loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')),
    };
  });
  expect(result.statement).toContain('Newsreader');
  expect(result.display).toContain('Hanken Grotesk');
  expect(result.body).toContain('Source Sans 3');
  expect(result.newsreader && result.hanken && result.source).toBe(true);
  expect(result.loaded).toEqual(expect.arrayContaining(['Newsreader', 'Hanken Grotesk', 'Source Sans 3']));
  expect(fontUrls.length).toBeGreaterThanOrEqual(3);
  for (const u of fontUrls) expect(new URL(u).origin).toBe(new URL(baseURL!).origin);
  expect(noThirdParty.urls).toEqual([]);
});

test('2.c body background is #e7e3f5 and text is #15131c in light mode, swapped in dark mode', async ({ page }) => {
  const colours = () =>
    page.evaluate(() => {
      const cs = getComputedStyle(document.body);
      return { bg: cs.backgroundColor, fg: cs.color, wall: getComputedStyle(document.body, '::before').opacity };
    });
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page);
  expect(await colours()).toEqual({ bg: 'rgb(231, 227, 245)', fg: 'rgb(21, 19, 28)', wall: '0.16' });
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await colours()).toEqual({ bg: 'rgb(21, 19, 28)', fg: 'rgb(231, 227, 245)', wall: '0.08' });
});

test('2.c every interactive element on the styleguide is at least 44 by 44 css pixels', async ({ page }) => {
  await open(page);
  const small = await page.evaluate((sel) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (el.closest('.sr-only, dialog:not([open])')) continue;
      if (r.width < 43.99 || r.height < 43.99) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 30)}" ${r.width}x${r.height}`);
    }
    return out;
  }, INTERACTIVE);
  expect(small).toEqual([]);
  expect(await page.locator(INTERACTIVE).count()).toBeGreaterThan(30);
});

test('2.c focus is visible on every interactive element', async ({ page }) => {
  await open(page);
  await page.keyboard.press('Tab');
  const bad = await page.locator(INTERACTIVE).evaluateAll((els) => {
    const out: string[] = [];
    for (const node of els) {
      const el = node as HTMLElement;
      if (el.matches(':disabled') || el.closest('.sr-only, dialog:not([open])') || el.getClientRects().length === 0) continue;
      el.focus();
      const cs = getComputedStyle(el);
      const width = parseFloat(cs.outlineWidth);
      if (document.activeElement !== el || !(width > 0) || cs.outlineStyle === 'none') {
        out.push(`${el.tagName.toLowerCase()} ${(el.textContent ?? '').trim().slice(0, 30)}: ${cs.outlineStyle} ${cs.outlineWidth}`);
      }
    }
    return out;
  });
  expect(bad).toEqual([]);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`2.c styleguide has no axe violations (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    const results = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
}

test('2.c reduced motion sets transition durations to zero', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const d = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const btn = getComputedStyle(document.querySelector('[data-sg="Button"] button')!);
    return { fast: root.getPropertyValue('--transition-duration-fast').trim(), normal: root.getPropertyValue('--transition-duration').trim(), btn: btn.transitionDuration };
  });
  expect(d.fast).toBe('0s');
  expect(d.normal).toBe('0s');
  expect(d.btn.split(',').every((x) => x.trim() === '0s')).toBe(true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const on = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--transition-duration').trim());
  expect(parseFloat(on)).toBe(0.4);
});

test('2.c sheet traps focus and escape returns focus to the opener', async ({ page }) => {
  await open(page);
  const opener = page.getByRole('button', { name: 'Open the sheet' });
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'A sheet' });
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('dialog[open]')), `tab ${i}`).toBe(true);
  }
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('dialog[open]')), `shift-tab ${i}`).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test('2.c no horizontal scroll at 320 px width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await open(page);
  const w = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, body: document.body.scrollWidth }));
  expect(w.scroll).toBeLessThanOrEqual(w.client);
  expect(w.body).toBeLessThanOrEqual(w.client);
  const wide = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('main *')) {
      const r = el.getBoundingClientRect();
      if (r.right > document.documentElement.clientWidth + 1 && !el.closest('.sr-only')) out.push(`${el.tagName.toLowerCase()}.${el.className} right=${r.right}`);
    }
    return out.slice(0, 10);
  });
  expect(wide).toEqual([]);
});
