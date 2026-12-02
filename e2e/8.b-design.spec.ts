// 8.b polish against the brief: the site's look (paper, ink, one purple accent, Newsreader statements,
// mono uppercase labels, hairlines, nothing decorative), long content, empty, loading and error states, print.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser, Page, TestInfo } from '@playwright/test';
import { FAKE_POLL_ID, makePollDef } from '@sealed/protocol/testing';
import { expect, mockApi, test } from './fixtures.js';
import { PHONE, SCHEMES, horizontalOverflow, settle, mockResults, mockVote, phoneContext, RESULTS_URL, richBallots, richDef, routeStates, seed, unsealedResults, useDouble, withVault } from './8.b-helpers.js';
import type { RouteState, Seed } from './8.b-helpers.js';
import { createPoll, expectQuiet, newPerson } from './7.a-helpers.js';

const ALLOWED = JSON.parse(readFileSync(resolve(import.meta.dirname, '../apps/web/src/styles/allowed-colors.json'), 'utf8')) as {
  solid: Record<string, string[]>;
  alphas: number[];
};

async function eachState(
  browser: Browser,
  info: TestInfo,
  baseURL: string,
  fn: (state: RouteState, page: Page) => Promise<void>,
  filter: (s: RouteState) => boolean = () => true,
  s?: Seed,
): Promise<void> {
  const seeded = s ?? (await seed(browser, info, baseURL));
  for (const state of routeStates(seeded).filter(filter)) {
    const person = await withVault(browser, info, baseURL, seeded);
    try {
      await state.open(person.page);
      await fn(state, person.page);
      expectQuiet(person);
    } catch (e) {
      throw new Error(`${state.name}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    } finally {
      await person.close();
    }
  }
}

test('8.b the poll question, results sentence and home statement are set in Newsreader', async ({ browser, baseURL }, info) => {
  test.setTimeout(240_000);
  const checks: Array<[string, string]> = [
    ['home', 'h1'],
    ['vote ready', 'h1'],
    ['results unsealed', '[data-sentence]'],
    ['results unsealed', 'h1'],
    ['results sealed', 'h1'],
  ];
  await eachState(
    browser,
    info,
    baseURL!,
    async (state, page) => {
      for (const [name, selector] of checks) {
        if (name !== state.name) continue;
        const el = page.locator(selector).first();
        const family = await el.evaluate((n) => getComputedStyle(n).fontFamily);
        expect(family.split(',')[0]!.replace(/["']/g, '').trim(), `${state.name} ${selector}`).toBe('Newsreader');
        const loaded = await page.evaluate(async () => {
          await document.fonts.ready;
          return [...document.fonts].some((f) => f.family.replace(/["']/g, '') === 'Newsreader' && f.status === 'loaded');
        });
        expect(loaded, `${state.name}: the Newsreader face is loaded from this site`).toBe(true);
        const box = await el.boundingBox();
        expect(box!.height).toBeGreaterThan(0);
      }
    },
    (s) => checks.some(([n]) => n === s.name),
  );
});

test('8.b labels are mono uppercase with 0.08em tracking', async ({ browser, baseURL }, info) => {
  test.setTimeout(300_000);
  let seen = 0;
  await eachState(
    browser,
    info,
    baseURL!,
    async (state, page) => {
      const bad = await page.evaluate(() => {
        const mono = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').split(',')[0]!.replace(/["']/g, '').trim();
        const out: string[] = [];
        let n = 0;
        for (const el of document.querySelectorAll('.label')) {
          const cs = getComputedStyle(el);
          if (cs.display === 'none') continue;
          n++;
          const size = parseFloat(cs.fontSize);
          const track = parseFloat(cs.letterSpacing);
          const family = cs.fontFamily.split(',')[0]!.replace(/["']/g, '').trim();
          if (family !== mono) out.push(`${(el.textContent ?? '').trim().slice(0, 20)}: font ${family}`);
          if (cs.textTransform !== 'uppercase') out.push(`${(el.textContent ?? '').trim().slice(0, 20)}: transform ${cs.textTransform}`);
          if (!(Math.abs(track - 0.08 * size) < 0.06)) out.push(`${(el.textContent ?? '').trim().slice(0, 20)}: tracking ${track}px at ${size}px`);
        }
        return { out, n };
      });
      seen += bad.n;
      expect(bad.out, `${state.name}: labels off the pattern`).toEqual([]);
    },
    (s) => !s.name.startsWith('verify passed'),
  );
  expect(seen).toBeGreaterThan(10);
});

test('8.b only token colours are used on every route', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  const solid = new Set(Object.values(ALLOWED.solid).flat().map((h) => h.toLowerCase()));
  const alphas = ALLOWED.alphas;
  await eachState(browser, info, baseURL!, async (state, page) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      const used = await page.evaluate(() => {
        const found = new Map<string, string>();
        const note = (css: string, where: string) => {
          if (css && !found.has(css)) found.set(css, where);
        };
        const where = (el: Element, prop: string) => `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).split(' ')[0]} ${prop}`;
        for (const el of [document.documentElement, ...document.querySelectorAll('*')]) {
          const cs = getComputedStyle(el);
          if (cs.display === 'none') continue;
          note(cs.color, where(el, 'color'));
          note(cs.backgroundColor, where(el, 'background'));
          for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
            if (parseFloat(cs[`border${side}Width`]) > 0 && cs[`border${side}Style`] !== 'none') note(cs[`border${side}Color`], where(el, `border-${side}`));
          }
          if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) note(cs.outlineColor, where(el, 'outline'));
          if (cs.textDecorationLine !== 'none') note(cs.textDecorationColor, where(el, 'decoration'));
          if (el instanceof SVGElement) {
            if (cs.fill !== 'none') note(cs.fill, where(el, 'fill'));
            if (cs.stroke !== 'none') note(cs.stroke, where(el, 'stroke'));
          }
          for (const pseudo of ['::before', '::after'] as const) {
            const p = getComputedStyle(el, pseudo);
            if (p.content === 'none' || p.display === 'none') continue;
            note(p.color, where(el, `${pseudo} color`));
            note(p.backgroundColor, where(el, `${pseudo} background`));
          }
        }
        return [...found.entries()];
      });
      const rgb = (css: string): [number, number, number, number] | null => {
        const m = /^rgba?\(([^)]+)\)$/.exec(css);
        if (m) {
          const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
          return [p[0]!, p[1]!, p[2]!, p[3] ?? 1];
        }
        const c = /^color\(srgb ([^)]+)\)$/.exec(css);
        if (c) {
          const p = c[1]!.split(/[ /]+/).filter(Boolean).map(Number);
          return [Math.round(p[0]! * 255), Math.round(p[1]! * 255), Math.round(p[2]! * 255), p[3] ?? 1];
        }
        return null;
      };
      const hex = (c: number[]) => `#${c.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
      const stray = used.filter(([css]) => {
        if (css === 'transparent') return false;
        const c = rgb(css);
        if (!c) return true;
        if (c[3] === 0) return false;
        if (!solid.has(hex(c))) return true;
        if (c[3] === 1) return false;
        return !alphas.some((a) => Math.abs(a - c[3]) < 0.01);
      });
      expect(stray.map(([css, w]) => `${css} on ${w}`), `${state.name} in ${scheme}: colours that are not tokens`).toEqual([]);
    }
  });
});

test('8.b no gradients, glows or shadows beyond the one modal shadow', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  const s = await seed(browser, info, baseURL!);
  await eachState(
    browser,
    info,
    baseURL!,
    async (state, page) => {
      if (state.name === 'manage') {
        await page.getByRole('button', { name: 'Close poll', exact: true }).click();
        await expect(page.locator('dialog[open]')).toBeVisible();
      }
      const found = await page.evaluate(() => {
        const out: string[] = [];
        const wallpaper = /painting-wallpaper/;
        for (const el of [document.documentElement, ...document.querySelectorAll('*')]) {
          for (const pseudo of [null, '::before', '::after'] as const) {
            const cs = pseudo ? getComputedStyle(el, pseudo) : getComputedStyle(el);
            if (pseudo && (cs.content === 'none' || cs.display === 'none')) continue;
            const name = `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).split(' ')[0]}${pseudo ?? ''}`;
            if (/gradient/.test(cs.backgroundImage)) out.push(`${name}: gradient`);
            if (cs.backgroundImage !== 'none' && !/gradient/.test(cs.backgroundImage) && !wallpaper.test(cs.backgroundImage)) out.push(`${name}: image ${cs.backgroundImage.slice(0, 40)}`);
            if (cs.display === 'none') continue;
            if (cs.boxShadow !== 'none' && !(el.matches('dialog.sheet[open]') && !pseudo)) out.push(`${name}: box-shadow`);
            if (cs.textShadow !== 'none') out.push(`${name}: text-shadow`);
            if (cs.filter !== 'none') out.push(`${name}: filter`);
            if (cs.backdropFilter !== 'none' && cs.backdropFilter !== undefined) out.push(`${name}: backdrop-filter`);
          }
        }
        return out;
      });
      expect(found, `${state.name}: decoration`).toEqual([]);
    },
    () => true,
    s,
  );
});

test('8.b the wallpaper layer is present at the specified opacity and never hurts contrast', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('heading', { level: 1 }).waitFor();
  for (const [scheme, opacity] of [
    ['light', 0.16],
    ['dark', 0.08],
  ] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const layer = await page.evaluate(() => {
      const cs = getComputedStyle(document.body, '::before');
      return { position: cs.position, opacity: cs.opacity, image: cs.backgroundImage, z: cs.zIndex, events: cs.pointerEvents, size: cs.backgroundSize, w: cs.width, h: cs.height, vw: innerWidth, vh: innerHeight };
    });
    expect(layer.position).toBe('fixed');
    expect(Number(layer.opacity)).toBeCloseTo(opacity, 5);
    expect(layer.image).toContain('painting-wallpaper.jpeg');
    expect(Number(layer.z)).toBeLessThan(0);
    expect(layer.events).toBe('none');
    expect(layer.size).toBe('cover');
    expect(parseFloat(layer.w)).toBeGreaterThanOrEqual(layer.vw - 1);
    expect(parseFloat(layer.h)).toBeGreaterThanOrEqual(layer.vh - 1);
    // The image is the one from the site and it loads from this origin.
    const status = await page.evaluate(async () => (await fetch('/img/painting-wallpaper.jpeg')).status);
    expect(status).toBe(200);

    // Worst case: the darkest or the lightest pixel of the painting under the text, at that opacity, for every text colour.
    const worst = await page.evaluate(async () => {
      const root = getComputedStyle(document.documentElement);
      const probe = document.createElement('span');
      document.body.appendChild(probe);
      const colour = (name: string) => {
        probe.style.color = `var(${name})`;
        return getComputedStyle(probe).color;
      };
      const parse = (css: string) => (/rgba?\(([^)]+)\)/.exec(css)![1]!.split(/[ ,/]+/).filter(Boolean).map(Number).slice(0, 3)) as [number, number, number];
      const lum = (c: number[]) => {
        const v = c.map((n) => {
          const s = n / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
      };
      const ratio = (a: number[], b: number[]) => {
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
        return (hi! + 0.05) / (lo! + 0.05);
      };
      const paper = parse(getComputedStyle(document.body).backgroundColor);
      const o = Number(getComputedStyle(document.body, '::before').opacity);
      const img = new Image();
      img.src = '/img/painting-wallpaper.jpeg';
      await img.decode();
      const cv = document.createElement('canvas');
      cv.width = cv.height = 96;
      const ctx = cv.getContext('2d')!;
      ctx.drawImage(img, 0, 0, 96, 96);
      const px = ctx.getImageData(0, 0, 96, 96).data;
      let dark = [255, 255, 255];
      let light = [0, 0, 0];
      for (let i = 0; i < px.length; i += 4) {
        const c = [px[i]!, px[i + 1]!, px[i + 2]!];
        if (lum(c) < lum(dark)) dark = c;
        if (lum(c) > lum(light)) light = c;
      }
      const mix = (w: number[]) => paper.map((p, i) => p * (1 - o) + w[i]! * o);
      const results: Record<string, number> = {};
      for (const name of ['--color-ink', '--color-muted']) {
        const fg = parse(colour(name));
        results[name] = Math.min(ratio(fg, mix(dark)), ratio(fg, mix(light)));
      }
      void root;
      return results;
    });
    expect(worst['--color-ink'], `ink on the wallpaper in ${scheme}`).toBeGreaterThanOrEqual(7);
    expect(worst['--color-muted'], `muted on the wallpaper in ${scheme}`).toBeGreaterThanOrEqual(4.5);
  }
});

test('8.b the header matches the site pattern: wordmark left, comma separated lowercase nav right', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('heading', { level: 1 }).waitFor();
  const head = page.locator('header.shell__head');
  expect(await head.evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
  const mark = head.getByRole('link', { name: 'Isoloir', exact: true });
  const nav = head.getByRole('navigation', { name: 'Main' });
  const items = nav.getByRole('listitem');
  const texts = await items.allInnerTexts();
  expect(texts.length).toBeGreaterThanOrEqual(3);
  for (const t of texts) expect(t).toBe(t.toLowerCase());
  // Commas sit between the items, none after the last.
  const commas = await items.evaluateAll((els) => els.map((el) => getComputedStyle(el, '::after').content));
  expect(commas.slice(0, -1).every((c) => c === '","')).toBe(true);
  expect(['none', 'normal']).toContain(commas[commas.length - 1]);
  expect(await nav.locator('a').first().evaluate((el) => getComputedStyle(el).textTransform)).toBe('lowercase');
  // Wordmark first, nav after it; on a wide screen the nav ends at the right edge of the content.
  const m = (await mark.boundingBox())!;
  const n = (await nav.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(m.x).toBeLessThan(n.x + 1);
  expect(m.x).toBeLessThan(viewport.width / 4);
  if (viewport.width >= 1000) {
    expect(n.x).toBeGreaterThan(viewport.width / 2);
    expect(Math.abs(m.y - n.y)).toBeLessThan(40);
    const container = (await page.locator('.shell__bar').boundingBox())!;
    expect(n.x + n.width).toBeGreaterThan(container.x + container.width - 60);
  } else {
    // On a phone the nav wraps under the wordmark and starts at the same left edge.
    expect(Math.abs(n.x - m.x)).toBeLessThan(2);
  }
  expect(await mark.evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Hanken Grotesk');
});

test('8.b the footer credits Max Isaacs with a link to maxisaacs.com', async ({ page }) => {
  for (const path of ['/', '/how', '/no/such/page']) {
    await page.goto(path);
    await page.getByRole('heading', { level: 1 }).waitFor();
    const link = page.locator('footer').getByRole('link', { name: /Max Isaacs/ });
    await expect(link).toHaveAttribute('href', 'https://maxisaacs.com');
    await expect(link).toHaveText('A project by Max Isaacs');
    expect(await link.evaluate((el) => getComputedStyle(el).textTransform)).toBe('uppercase');
  }
});

test('8.b primary actions are reachable with a thumb: in the bottom two thirds of the phone viewport on create, vote and manage', async ({ browser, baseURL }, info) => {
  test.setTimeout(240_000);
  const s = await seed(browser, info, baseURL!);
  const context = await phoneContext(browser, baseURL!, { storageState: s.state });
  const page = await context.newPage();
  try {
    const third = PHONE.viewport.height / 3;
    const inReach = async (name: string, locator: ReturnType<Page['locator']>) => {
      const box = (await locator.boundingBox())!;
      expect(box, name).not.toBeNull();
      const middle = box.y + box.height / 2;
      expect(middle, `${name} sits in the bottom two thirds`).toBeGreaterThan(third);
      expect(middle, `${name} is on the first screen`).toBeLessThan(PHONE.viewport.height);
    };
    await page.goto('/new');
    await page.getByRole('textbox', { name: 'Question', exact: true }).waitFor();
    await inReach('Create poll', page.getByRole('button', { name: 'Create poll' }));
    await page.goto('/');
    await page.getByRole('heading', { level: 1 }).waitFor();
    await inReach('Create poll on home', page.getByRole('button', { name: 'Create poll' }));

    await useDouble(page, true);
    const id = await mockVote(page);
    await page.goto(`/p/${id}?instant=1`);
    for (const name of OPTION_NAMES) await inReach(`vote option ${name}`, page.getByRole('button', { name: new RegExp(`^${name}`) }));

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.goto(`/p/${s.openId}/manage`);
    await page.getByRole('textbox', { name: 'Voter link' }).waitFor();
    await inReach('Share', page.getByRole('button', { name: 'Share' }));
    await inReach('Copy', page.getByRole('button', { name: 'Copy', exact: true }).first());
    await inReach('Close poll', page.getByRole('button', { name: 'Close poll', exact: true }));
  } finally {
    await context.close();
  }
});
const OPTION_NAMES = ['Noodles', 'Tacos', 'Pizza'];

test('8.b long content is safe: a 280 character question and 20 options of 120 characters overflow nowhere', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  const question = `${'Which of these long winded and very detailed options '.repeat(6)}`.slice(0, 280).trim();
  const options = Array.from({ length: 20 }, (_, i) => `Option ${i + 1} ${'with a rather lengthy description that keeps going '.repeat(4)}`.slice(0, 120).trim());
  expect(question.length).toBeGreaterThan(270);
  expect(options.every((o) => o.length >= 100 && o.length <= 120)).toBe(true);
  // One unbroken 120 character token as well, which is what breaks layouts.
  options[19] = 'x'.repeat(120);

  const organiser = await newPerson(browser, info, baseURL!);
  let id: string;
  try {
    const made = await createPoll(organiser.page, { question, options });
    id = made.id;
    await organiser.page.goto('/new');
    await organiser.page.getByRole('textbox', { name: 'Question', exact: true }).fill(question);
    for (let i = 0; i < 20; i++) {
      if (i >= 2) await organiser.page.getByRole('button', { name: 'Add option' }).click();
      await organiser.page.getByRole('textbox', { name: `Option ${i + 1}`, exact: true }).fill(options[i]!);
    }
    for (const [label, viewport] of [
      ['320', { width: 320, height: 640 }],
      ['phone', { width: 390, height: 844 }],
      ['desktop', { width: 1280, height: 800 }],
    ] as const) {
      await organiser.page.setViewportSize(viewport);
      expect(await horizontalOverflow(organiser.page), `create form at ${label}`).toEqual([]);
    }
    for (const [label, viewport] of [
      ['320', { width: 320, height: 640 }],
      ['phone', { width: 390, height: 844 }],
      ['desktop', { width: 1280, height: 800 }],
    ] as const) {
      await organiser.page.setViewportSize(viewport);
      for (const path of [`/p/${id}/manage`, `/p/${id}/results`]) {
        await organiser.page.goto(path);
        await organiser.page.getByRole('heading', { level: 1 }).waitFor();
        await organiser.page.waitForTimeout(250);
        expect(await horizontalOverflow(organiser.page), `${path} at ${label}`).toEqual([]);
      }
    }
    expectQuiet(organiser);
  } finally {
    await organiser.close();
  }

  // The ballot page and an unsealed result with the same content, on a mocked server.
  const def = makePollDef({ questions: [{ kind: 'single', prompt: question, options }] });
  for (const [label, viewport] of [
    ['320', { width: 320, height: 640 }],
    ['desktop', { width: 1280, height: 800 }],
  ] as const) {
    const context = await browser.newContext({ baseURL: baseURL!, viewport });
    const page = await context.newPage();
    try {
      await useDouble(page, true);
      const vote = await mockVote(page, def);
      await page.goto(`/p/${vote}?instant=1`);
      await page.getByRole('button', { name: /^Option 1 / }).waitFor();
      expect(await horizontalOverflow(page), `vote at ${label}`).toEqual([]);
      await page.getByRole('button', { name: /^Option 2 / }).click();
      await page.getByRole('button', { name: /Sealing your ballot/ }).waitFor();
      expect(await horizontalOverflow(page), `vote sealing at ${label}`).toEqual([]);

      const other = await context.newPage();
      const ballots = options.map((_, i) => [i % 5] as [number]);
      await mockResults(other, def, unsealedResults(def, ballots, 30));
      await other.goto(RESULTS_URL);
      await other.locator('[data-state="unsealed"]').waitFor();
      await other.waitForTimeout(500);
      expect(await horizontalOverflow(other), `results at ${label}`).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

test('8.b empty, loading and error states exist for every data page and none shows a bare spinner', async ({ browser, baseURL }, info) => {
  test.setTimeout(300_000);
  const s = await seed(browser, info, baseURL!);

  // Empty: a browser with no polls says so and says what to do.
  const fresh = await newPerson(browser, info, baseURL!);
  try {
    await fresh.page.goto('/');
    await expect(fresh.page.getByRole('heading', { name: 'No polls on this browser yet.' })).toBeVisible();
    await expect(fresh.page.locator('.empty')).toContainText('appear here');
    expectQuiet(fresh);
  } finally {
    await fresh.close();
  }

  const pages: Array<[string, string]> = [
    ['results', `/p/${s.openId}/results`],
    ['ballot', `/p/${s.openId}`],
    ['manage', `/p/${s.openId}/manage`],
    ['verify', `/p/${s.openId}/verify`],
  ];
  // A loading state is words. Skeleton lines are fine beside them, a progress indicator with no name is not.
  const noSpinner = (page: Page) =>
    page.evaluate(() => {
      const main = document.querySelector('main')!;
      const text = main.innerText.trim();
      const bare = [...main.querySelectorAll('[role="progressbar"], [class*="spinner"], progress')].filter(
        (el) => !(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || (el.textContent ?? '').trim()),
      );
      return { text, bare: bare.length };
    });

  for (const [name, path] of pages) {
    // Loading: the read is held back. The page already says what it is waiting for.
    {
      const person = await withVault(browser, info, baseURL!, s);
      try {
        await mockApi(person.page, {
          'GET /api/polls/:id': async () => {
            await new Promise((r) => setTimeout(r, 2500));
            return { status: 404, json: { error: { code: 'not_found', message: 'no' } } };
          },
        });
        person.problems.length = 0;
        await person.page.goto(path);
        await expect(person.page.locator('main')).not.toBeEmpty();
        await expect.poll(async () => (await noSpinner(person.page)).text.length, { message: `${name} loading text` }).toBeGreaterThan(8);
        expect((await noSpinner(person.page)).bare, `${name}: a bare spinner`).toBe(0);
        // And then the error state: a message and a way forward.
        await expect.poll(async () => person.page.locator('main a[href], main button').count(), { message: `${name} way forward`, timeout: 15000 }).toBeGreaterThan(0);
        const after = await noSpinner(person.page);
        expect(after.text.length, `${name}: not found says something`).toBeGreaterThan(20);
        await expect(person.page.locator('h1'), `${name}: the error page has one h1`).toHaveCount(1);
        expect(after.bare).toBe(0);
      } finally {
        await person.close();
      }
    }
    // Offline: the reads fail. A message and a try again, never an empty page.
    {
      const person = await withVault(browser, info, baseURL!, s);
      try {
        await person.page.route('**/api/**', (route) => route.abort('failed'));
        await person.page.goto(path);
        await expect.poll(async () => (await noSpinner(person.page)).text.length, { message: `${name} offline text`, timeout: 20000 }).toBeGreaterThan(20);
        await expect.poll(async () => person.page.locator('main a[href], main button').count(), { message: `${name} offline way forward` }).toBeGreaterThan(0);
        expect((await noSpinner(person.page)).bare).toBe(0);
        await expect(person.page.locator('h1'), `${name}: the offline page has one h1`).toHaveCount(1);
      } finally {
        await person.close();
      }
    }
  }

  // The log page has the same three states.
  const log = await newPerson(browser, info, baseURL!, { allowErrors: [/Failed to load resource|net::ERR/] });
  try {
    await log.page.route('**/.well-known/**', (route) => route.abort('failed'));
    await log.page.route('**/api/**', (route) => route.abort('failed'));
    await log.page.goto('/log');
    await expect(log.page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect.poll(async () => (await noSpinner(log.page)).text.length).toBeGreaterThan(40);
    expect((await noSpinner(log.page)).bare).toBe(0);
  } finally {
    await log.close();
  }
});

test('8.b results print as a clean table', async ({ page }) => {
  const def = richDef();
  await mockResults(page, def, unsealedResults(def, richBallots, 6));
  await page.goto(RESULTS_URL);
  await expect(page.locator('[data-state="unsealed"]')).toBeVisible();
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
  const view = await page.evaluate(() => {
    const shown = (sel: string) => [...document.querySelectorAll(sel)].some((el) => {
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).display !== 'none' && r.width > 0 && r.height > 0;
    });
    const cs = getComputedStyle(document.body);
    return {
      header: shown('.shell__head'),
      footer: shown('.shell__foot'),
      skipLink: shown('.shell__skip'),
      bars: shown('.results__bars'),
      actions: shown('.results__actions'),
      rounds: shown('.results__rounds'),
      question: shown('h1'),
      sentence: shown('[data-sentence]'),
      tables: [...document.querySelectorAll('[data-table]')].map((t) => {
        const r = t.getBoundingClientRect();
        return { w: r.width, h: r.height, rows: t.querySelectorAll('tbody tr').length, caption: t.querySelector('caption')?.textContent ?? '' };
      }),
      verified: shown('[data-verified]'),
      background: cs.backgroundColor,
      color: cs.color,
      wallpaper: getComputedStyle(document.body, '::before').display,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });
  expect(view.question && view.sentence).toBe(true);
  expect(view.verified).toBe(true);
  expect(view.header || view.footer || view.skipLink).toBe(false);
  expect(view.bars || view.actions || view.rounds).toBe(false);
  expect(view.wallpaper).toBe('none');
  // Dark ink on white even when the screen was dark.
  expect(view.background).toBe('rgb(255, 255, 255)');
  expect(view.color).toBe('rgb(21, 19, 28)');
  expect(view.tables).toHaveLength(2);
  for (const t of view.tables) {
    expect(t.w).toBeGreaterThan(200);
    expect(t.h).toBeGreaterThan(40);
    expect(t.rows).toBeGreaterThanOrEqual(3);
    expect(t.caption).toContain('Results for');
  }
  expect(view.scrollWidth).toBeLessThanOrEqual(view.clientWidth + 1);
  // The browser can make a real document of it.
  const pdf = await page.pdf({ format: 'A4' });
  expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  expect(pdf.length).toBeGreaterThan(2000);
});

test('8.b small delights are under 400 ms and use the token easing', async ({ browser, baseURL }, info) => {
  test.setTimeout(240_000);
  const s = await seed(browser, info, baseURL!);
  const person = await withVault(browser, info, baseURL!, s);
  try {
    const page = person.page;
    await page.goto(`/p/${s.openId}/manage`);
    await page.getByRole('button', { name: 'Show full screen' }).click();
    await expect(page.locator('dialog[open]')).toBeVisible();
    const sheet = await page.evaluate(() => {
      const d = getComputedStyle(document.querySelector('dialog[open]')!);
      return { name: d.animationName, duration: parseFloat(d.animationDuration) * (d.animationDuration.endsWith('ms') ? 0.001 : 1), easing: d.animationTimingFunction };
    });
    expect(sheet.name).not.toBe('none');
    expect(sheet.duration).toBeLessThan(0.4);
    expect(sheet.easing).toBe('cubic-bezier(0.22, 0.9, 0.3, 1)');

    // The empty state and the cast state land the same way.
    const empty = await newPerson(browser, info, baseURL!);
    try {
      await empty.page.goto('/');
      await empty.page.locator('.empty').waitFor();
      const land = await empty.page.locator('.empty').evaluate((el) => {
        const c = getComputedStyle(el);
        return { name: c.animationName, duration: parseFloat(c.animationDuration), easing: c.animationTimingFunction };
      });
      expect(land.name).toBe('land-in');
      expect(land.duration).toBeLessThanOrEqual(0.4);
      expect(land.easing).toBe('cubic-bezier(0.22, 0.9, 0.3, 1)');
    } finally {
      await empty.close();
    }
    expectQuiet(person);
  } finally {
    await person.close();
  }
  expect(FAKE_POLL_ID).toHaveLength(16);
});
