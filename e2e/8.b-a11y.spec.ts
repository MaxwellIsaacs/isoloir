// 8.b accessibility, WCAG 2.2 AA, on every route and state, against the real server where a real
// state is cheap and against a mocked server where a state needs a prover double or a rich tally.
import type { Browser, Page, TestInfo } from '@playwright/test';
import { expect, mockApi, test } from './fixtures.js';
import { CAST_TITLE, PHONE, SCHEMES, axeViolations, fakeEventSource, settle, horizontalOverflow, mockResults, mockVote, phoneContext, richBallots, richDef, routeStates, seed, unsealedResults, useDouble, withVault, RESULTS_URL } from './8.b-helpers.js';
import type { RouteState } from './8.b-helpers.js';
import { PROOF_TIMEOUT, expectQuiet, newPerson } from './7.a-helpers.js';

test.use({ consoleErrorAllow: [/Failed to load resource: the server responded with a status of 503/] });

/** Runs `fn` on every route state, each on a fresh page of a context that holds the seeded vault. */
async function eachState(
  browser: Browser,
  info: TestInfo,
  baseURL: string,
  fn: (state: RouteState, page: Page) => Promise<void>,
  filter: (s: RouteState) => boolean = () => true,
  prep: (page: Page) => Promise<void> = async () => undefined,
): Promise<void> {
  const s = await seed(browser, info, baseURL);
  for (const state of routeStates(s).filter(filter)) {
    const person = await withVault(browser, info, baseURL, s);
    try {
      await prep(person.page);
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

test('8.b axe finds no violations on every route in light and dark', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  await eachState(browser, info, baseURL!, async (state, page) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      expect(await axeViolations(page), `${state.name} in ${scheme}`).toEqual([]);
    }
  });
});

test('8.b the golden path works with the keyboard alone', async ({ browser, baseURL }, info) => {
  test.setTimeout(600_000);
  const person = await newPerson(browser, info, baseURL!);
  const page = person.page;
  try {
    await page.addInitScript(() => {
      const w = window as unknown as { __pointer: string[] };
      w.__pointer = [];
      for (const type of ['pointerdown', 'mousedown', 'touchstart']) document.addEventListener(type, () => w.__pointer.push(type), true);
    });
    const tabTo = async (target: ReturnType<Page['locator']>, max = 80) => {
      for (let i = 0; i < max; i++) {
        if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
        await page.keyboard.press('Tab');
      }
      throw new Error(`Tab never reached ${String(target)}`);
    };

    await page.goto('/new');
    await page.getByRole('textbox', { name: 'Question', exact: true }).waitFor();
    // Create: the question, two options, the button.
    await tabTo(page.getByRole('textbox', { name: 'Question', exact: true }));
    await page.keyboard.type('Pizza or pasta?');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Pizza');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Pasta');
    await tabTo(page.getByRole('button', { name: 'Create poll' }));
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/p\/[0-9a-z]{16}\/manage/);
    const id = /\/p\/([0-9a-z]{16})\/manage/.exec(page.url())![1]!;

    // Copy the link.
    await page.getByRole('textbox', { name: 'Voter link' }).waitFor();
    const link = await page.getByRole('textbox', { name: 'Voter link' }).inputValue();
    await tabTo(page.getByRole('button', { name: 'Copy', exact: true }).first());
    await page.keyboard.press('Enter');
    await expect(page.locator('#sealed-live')).toHaveText('Copied');
    await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);

    // Vote with the keyboard, in a second page of the same browser so the organiser vault stays.
    const voter = await newPerson(browser, info, baseURL!);
    try {
      await voter.page.addInitScript(() => {
        const w = window as unknown as { __pointer: string[] };
        w.__pointer = [];
        for (const type of ['pointerdown', 'mousedown', 'touchstart']) document.addEventListener(type, () => w.__pointer.push(type), true);
      });
      await voter.page.goto(`${link}${link.includes('?') ? '&' : '?'}instant=1`);
      const first = voter.page.getByRole('button', { name: /^Pizza/ });
      await first.waitFor();
      for (let i = 0; i < 40 && !(await first.evaluate((el) => el === document.activeElement)); i++) await voter.page.keyboard.press('Tab');
      await expect(first).toBeFocused();
      await voter.page.keyboard.press('Enter');
      await expect(voter.page.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: PROOF_TIMEOUT });
      expect(await voter.page.evaluate(() => (window as unknown as { __pointer: string[] }).__pointer)).toEqual([]);
      expectQuiet(voter);
    } finally {
      await voter.close();
    }

    // Close the poll and read the results, still with the keyboard.
    await page.goto(`/p/${id}/manage`);
    await tabTo(page.getByRole('button', { name: 'Close poll', exact: true }));
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('button', { name: 'Close poll now' });
    await expect(confirm).toBeVisible();
    await tabTo(confirm);
    await page.keyboard.press('Enter');
    const results = page.getByRole('link', { name: 'See the results' });
    await expect(results).toBeVisible();
    await tabTo(results);
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/results/);
    await expect(page.locator('[data-sentence]').first()).toContainText('Pizza wins with 1 of 1');
    expect(await page.evaluate(() => (window as unknown as { __pointer?: string[] }).__pointer ?? [])).toEqual([]);
    expectQuiet(person);
  } finally {
    await person.close();
  }
});

test('8.b focus is never lost: after every route change and dialog close focus lands on a sensible element', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  const s = await seed(browser, info, baseURL!);
  const person = await withVault(browser, info, baseURL!, s);
  const page = person.page;
  try {
    const where = () =>
      page.evaluate(() => {
        const a = document.activeElement;
        return { tag: a?.tagName ?? '', id: a?.id ?? '', inMain: !!a?.closest('main'), name: (a?.getAttribute('aria-label') ?? a?.textContent ?? '').trim().slice(0, 40) };
      });

    // Route changes made by activating links with the keyboard land on main.
    await page.goto('/');
    await page.getByRole('heading', { level: 1 }).waitFor();
    for (const [name, path] of [
      ['how it works', '/how'],
      ['what it protects', '/honest'],
      ['log', '/log'],
      ['new poll', '/new'],
    ] as const) {
      const link = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });
      await link.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL((u) => u.pathname === path);
      // Main itself, or the first field of a form page such as /new that takes focus on arrival.
      await expect.poll(where).toMatchObject({ inMain: true });
    }
    await page.getByRole('link', { name: 'Isoloir', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.waitForURL((u) => u.pathname === '/');
    await expect.poll(where).toMatchObject({ inMain: true });

    // Browser back and forward keep focus in the page.
    await page.goBack();
    await expect.poll(async () => (await where()).tag).not.toBe('BODY');
    await page.goForward();
    await expect.poll(async () => (await where()).tag).not.toBe('BODY');

    // A poll page, then a dialog opened and closed three ways.
    await page.goto(`/p/${s.openId}/manage`);
    await page.getByRole('textbox', { name: 'Voter link' }).waitFor();
    const close = page.getByRole('button', { name: 'Close poll', exact: true });
    const full = page.getByRole('button', { name: 'Show full screen' });
    for (const [opener, dismiss] of [
      [close, async () => page.keyboard.press('Escape')],
      [close, async () => page.getByRole('button', { name: 'Keep it open' }).press('Enter')],
      [close, async () => page.getByRole('button', { name: 'Close', exact: true }).press('Enter')],
      [full, async () => page.keyboard.press('Escape')],
      [full, async () => page.getByRole('button', { name: 'Close', exact: true }).press('Space')],
    ] as const) {
      await opener.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('dialog[open]')).toBeVisible();
      // Focus moved into the dialog.
      await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true);
      await dismiss();
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      await expect(opener).toBeFocused();
    }
    expectQuiet(person);
  } finally {
    await person.close();
  }
});

test('8.b every interactive element on every route is at least 44 by 44 css pixels on the phone project', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  const s = await seed(browser, info, baseURL!);
  for (const state of routeStates(s)) {
    const context = await phoneContext(browser, baseURL!, { storageState: s.state, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    try {
      await state.open(page);
      expect(PHONE.viewport.width).toBe(page.viewportSize()!.width);
      const small = await page.evaluate(() => {
        const found: string[] = [];
        const sel = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])';
        const visible = (el: Element) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const closed = el.closest('details:not([open])');
          const inClosed = closed !== null && !el.closest('summary');
          return cs.display !== 'none' && cs.visibility !== 'hidden' && !el.closest('.sr-only') && !el.closest('[hidden]') && !inClosed && r.width > 0 && r.height > 0;
        };
        for (const el of document.querySelectorAll(sel)) {
          if (!visible(el)) continue;
          // An inline link inside a sentence is exempt.
          if (el instanceof HTMLAnchorElement && getComputedStyle(el).display === 'inline' && el.closest('p, li, dd, label, caption')) {
            const parent = el.closest('p, li, dd, label, caption')!;
            if ((parent.textContent ?? '').trim() !== (el.textContent ?? '').trim()) continue;
          }
          let box = el.getBoundingClientRect();
          // A native check box or radio is tapped through its label.
          if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
            const label = el.closest('label') ?? (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
            if (label) box = label.getBoundingClientRect();
          }
          if (box.width < 43.5 || box.height < 43.5) {
            found.push(`${el.tagName.toLowerCase()}[${(el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 30)}] ${Math.round(box.width)}x${Math.round(box.height)}`);
          }
        }
        return found;
      });
      expect(small, `${state.name}: targets under 44 by 44`).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

test('8.b every form control has an accessible name and every error is announced', async ({ browser, baseURL, page }, info) => {
  test.setTimeout(420_000);
  // Every control on every route has a name in the accessibility tree.
  await eachState(browser, info, baseURL!, async (state, p) => {
    // Open the disclosure on the create form so its controls are in the tree.
    for (const summary of await p.locator('summary').all()) if (await summary.isVisible()) await summary.click();
    const tree = await p.locator('body').ariaSnapshot();
    const bare = tree.split('\n').filter((l) => /^\s*- (textbox|combobox|checkbox|radio|button|spinbutton|searchbox|switch|slider)(\s+\[[^\]]+\])*:?\s*$/.test(l));
    expect(bare, `${state.name}: controls without a name`).toEqual([]);
    const unnamed = await p.evaluate(() =>
      [...document.querySelectorAll('input:not([type="hidden"]), select, textarea')]
        .filter((el) => {
          const e = el as HTMLInputElement;
          const labels = e.labels ? [...e.labels].map((l) => l.textContent?.trim()).filter(Boolean) : [];
          const aria = e.getAttribute('aria-label')?.trim() ?? '';
          const by = e.getAttribute('aria-labelledby');
          const byText = by ? by.split(' ').map((i) => document.getElementById(i)?.textContent?.trim() ?? '').join('') : '';
          return !labels.length && !aria && !byText;
        })
        .map((el) => el.outerHTML.slice(0, 80)),
    );
    expect(unnamed, `${state.name}: inputs without a label`).toEqual([]);
    expect(await axeViolations(p), state.name).toEqual([]);
  });

  // Errors: a field error and a server error on the create form, and a bad receipt on verify.
  await mockApi(page, {
    'POST /api/polls': { status: 503, json: { error: { code: 'verifier_unavailable', message: 'down' } } },
  });
  await page.goto('/new');
  await page.getByRole('textbox', { name: 'Question', exact: true }).fill('A question');
  await page.getByRole('textbox', { name: 'Option 1', exact: true }).fill('One');
  await page.getByRole('textbox', { name: 'Option 2', exact: true }).fill('Two');
  await page.getByText('More options', { exact: true }).click();
  await page.getByRole('radio', { name: 'Only people I invite' }).check();
  const invites = page.getByLabel('How many invites');
  await invites.fill('1');
  const fieldError = page.locator('.field__error');
  await expect(fieldError).toHaveCount(1);
  expect(await fieldError.getAttribute('role')).toBe('alert');
  await expect(invites).toHaveAttribute('aria-invalid', 'true');
  const describedBy = await invites.getAttribute('aria-describedby');
  expect(describedBy!.split(' ')).toContain((await fieldError.getAttribute('id'))!);
  await invites.fill('3');
  await expect(fieldError).toHaveCount(0);
  await page.getByRole('button', { name: 'Create poll' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('Everything you typed is still here');
  expect(await alert.evaluate((el) => el.closest('[aria-live="off"]'))).toBeNull();

  const seeded = await seed(browser, info, baseURL!);
  const verifier = await withVault(browser, info, baseURL!, seeded);
  try {
    await verifier.page.goto(`/p/${seeded.openId}/verify`);
    await verifier.page.getByLabel('Paste a receipt').fill('{"not":"a receipt"}');
    await verifier.page.getByRole('button', { name: 'Check this receipt' }).click();
    await expect(verifier.page.getByRole('alert')).toBeVisible();
    await expect(verifier.page.getByRole('alert')).not.toHaveText('');
    expect(await axeViolations(verifier.page)).toEqual([]);
  } finally {
    await verifier.close();
  }
});

test('8.b live regions announce sealing, cast, copied and result updates', async ({ page, context }) => {
  test.setTimeout(180_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);

  // Sealing and cast, on one mocked ballot page.
  await useDouble(page, true);
  const id = await mockVote(page);
  await page.goto(`/p/${id}?instant=1`);
  await page.getByRole('button', { name: /^Noodles/ }).click();
  const sealing = page.getByRole('status').filter({ hasText: /Sealing your ballot/ });
  await expect(sealing.first()).toBeVisible();
  expect(await sealing.first().evaluate((el) => el.closest('[aria-live], [role="status"], [role="alert"], [role="progressbar"]') !== null)).toBe(true);
  await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
  await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
  const cast = page.locator('[role="status"], [aria-live="polite"], [role="alert"]').filter({ hasText: /sealed and in the log/i });
  await expect(cast.first()).toBeAttached();

  // Result updates.
  const def = richDef();
  const fresh = await context.newPage();
  const mock = await mockResults(fresh, def, unsealedResults(def, richBallots, 6));
  await fakeEventSource(fresh);
  await fresh.goto(RESULTS_URL);
  await expect(fresh.locator('[data-state="unsealed"]')).toBeVisible();
  const live = fresh.locator('[data-live]');
  await expect(live).toHaveAttribute('aria-live', 'polite');
  await expect(live).toHaveAttribute('role', 'status');
  mock.use(unsealedResults(def, [...richBallots, [1, [0, 1, 2]]], 6));
  await fresh.evaluate(() => (window as unknown as { __emit: (d: unknown) => void }).__emit({ status: 'unsealed', roll_size: 6, ballot_count: 5 }));
  await expect(live).toHaveText('5 ballots');

  // Copied: the toast is a polite status region that is in the page before it speaks.
  await fresh.getByRole('button', { name: 'Copy link' }).click();
  await expect(fresh.getByRole('status').filter({ hasText: 'Link copied' })).toHaveCount(1);
  expect(await fresh.locator('.toast').getAttribute('aria-live')).toBe('polite');
});

test('8.b the page is usable at 200 percent zoom and at 320 px width with no horizontal scroll on every route', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  const s = await seed(browser, info, baseURL!);
  for (const [label, viewport] of [
    ['200 percent zoom of a 1280 px window', { width: 640, height: 400 }],
    ['320 px wide', { width: 320, height: 640 }],
  ] as const) {
    for (const state of routeStates(s)) {
      const person = await newPerson(browser, info, baseURL!, { storageState: s.state });
      try {
        await person.page.setViewportSize(viewport);
        await state.open(person.page);
        expect(await horizontalOverflow(person.page), `${state.name} at ${label}`).toEqual([]);
        // Nothing is cut off: every control is still reachable and visible in the layout.
        const hidden = await person.page.evaluate(() => [...document.querySelectorAll('button, a[href], input, select, textarea')].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.right < 0;
        }).length);
        expect(hidden).toBe(0);
        expectQuiet(person);
      } finally {
        await person.close();
      }
    }
  }
});

test('8.b reduced motion: no animation or transition longer than 0s runs on any route', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  await eachState(browser, info, baseURL!, async (state, page) => {
    await page.waitForTimeout(100);
    const running = await page.evaluate(() =>
      document.getAnimations().filter((a) => a.playState === 'running' && Number(a.effect?.getComputedTiming().duration ?? 0) > 0).map((a) => (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? 'animation'),
    );
    expect(running, `${state.name}: animations still running`).toEqual([]);
    const long = await page.evaluate(() => {
      const secs = (v: string) => v.split(',').map((x) => (x.trim().endsWith('ms') ? parseFloat(x) / 1000 : parseFloat(x)));
      const out: string[] = [];
      for (const el of [document.documentElement, ...document.body.querySelectorAll('*')]) {
        const cs = getComputedStyle(el);
        const t = secs(cs.transitionDuration).some((n) => n > 0);
        const a = cs.animationName !== 'none' && secs(cs.animationDuration).some((n) => n > 0);
        if (t || a) out.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).split(' ')[0]} ${t ? cs.transitionDuration : cs.animationName}`);
      }
      return out.slice(0, 8);
    });
    expect(long, `${state.name}: durations above 0s`).toEqual([]);
  }, () => true, (page) => page.emulateMedia({ reducedMotion: 'reduce' }));
  // The small delights are off too: open the share sheet on the manage page and look again.
  const s = await seed(browser, info, baseURL!);
  const person = await withVault(browser, info, baseURL!, s);
  try {
    await person.page.emulateMedia({ reducedMotion: 'reduce' });
    await person.page.goto(`/p/${s.openId}/manage`);
    await person.page.getByRole('button', { name: 'Show full screen' }).click();
    await expect(person.page.locator('dialog[open]')).toBeVisible();
    const sheet = await person.page.evaluate(() => {
      const d = getComputedStyle(document.querySelector('dialog[open]')!);
      return { name: d.animationName, duration: d.animationDuration };
    });
    expect(sheet.name === 'none' || parseFloat(sheet.duration) === 0).toBe(true);
  } finally {
    await person.close();
  }
});

test('8.b text contrast is at least 4.5 to 1 for body text on every route in both schemes', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  await eachState(browser, info, baseURL!, async (state, page) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      const low = await page.evaluate(async () => {
        type Rgba = [number, number, number, number];
        const toRgba = (css: string): Rgba => {
          const m = /^rgba?\(([^)]+)\)$/.exec(css);
          if (m) {
            const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
            return [p[0]!, p[1]!, p[2]!, p[3] ?? 1];
          }
          const c = /^color\(srgb ([^)]+)\)$/.exec(css);
          if (c) {
            const p = c[1]!.split(/[ /]+/).filter(Boolean).map(Number);
            return [p[0]! * 255, p[1]! * 255, p[2]! * 255, p[3] ?? 1];
          }
          return [0, 0, 0, 0];
        };
        const over = (top: Rgba, bottom: Rgba): Rgba => {
          const a = top[3] + bottom[3] * (1 - top[3]);
          if (a === 0) return [0, 0, 0, 0];
          const ch = (i: number) => (top[i]! * top[3] + bottom[i]! * bottom[3] * (1 - top[3])) / a;
          return [ch(0), ch(1), ch(2), a];
        };
        const lum = (c: Rgba) => {
          const v = [c[0], c[1], c[2]].map((n) => {
            const s = n / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
        };
        const ratio = (a: Rgba, b: Rgba) => {
          const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
          return (hi! + 0.05) / (lo! + 0.05);
        };
        // The wallpaper is laid over the paper at a low opacity. Its darkest and lightest pixels bound what a letter can sit on.
        const paper = toRgba(getComputedStyle(document.body).backgroundColor);
        const wall = getComputedStyle(document.body, '::before');
        const opacity = Number(wall.opacity);
        const img = new Image();
        img.src = '/img/painting-wallpaper.jpeg';
        await img.decode();
        const cv = document.createElement('canvas');
        cv.width = 64;
        cv.height = 64;
        const ctx = cv.getContext('2d')!;
        ctx.drawImage(img, 0, 0, 64, 64);
        const px = ctx.getImageData(0, 0, 64, 64).data;
        let dark: Rgba = [255, 255, 255, 1];
        let light: Rgba = [0, 0, 0, 1];
        for (let i = 0; i < px.length; i += 4) {
          const c: Rgba = [px[i]!, px[i + 1]!, px[i + 2]!, 1];
          if (lum(c) < lum(dark)) dark = c;
          if (lum(c) > lum(light)) light = c;
        }
        const grounds = [dark, light].map((w) => over([w[0], w[1], w[2], opacity], paper));
        const out: string[] = [];
        const seen = new Set<string>();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!(n.textContent ?? '').trim()) continue;
          const el = n.parentElement!;
          if (el.closest('.sr-only, [hidden], script, style, option')) continue;
          const cs = getComputedStyle(el);
          if (cs.visibility === 'hidden' || cs.display === 'none') continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (el.closest(':disabled, [aria-disabled="true"]')) continue;
          if (el.closest('details:not([open])') && !el.closest('summary')) continue;
          // The background is the first opaque ancestor background, else the paper with the wallpaper over it.
          const layers: Rgba[] = [];
          let reachedPage = true;
          for (let a: Element | null = el; a; a = a.parentElement) {
            const bg = toRgba(getComputedStyle(a).backgroundColor);
            if (bg[3] > 0) layers.push(bg);
            if (bg[3] === 1) {
              reachedPage = false;
              break;
            }
          }
          const text = toRgba(cs.color);
          for (const ground of reachedPage ? grounds : [paper]) {
            let bg: Rgba = ground;
            for (const l of layers.reverse()) bg = over(l, bg);
            layers.reverse();
            const fg = over(text, bg);
            const cr = ratio(fg, bg);
            const key = `${cs.color}/${bg.map(Math.round).join()}`;
            if (cr < 4.5 && !seen.has(key)) {
              seen.add(key);
              out.push(`${cr.toFixed(2)} ${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} "${(n.textContent ?? '').trim().slice(0, 24)}"`);
            }
          }
        }
        return out.slice(0, 8);
      });
      expect(low, `${state.name} in ${scheme}: text under 4.5 to 1`).toEqual([]);
    }
  });
});

test('8.b headings are ordered and each route has one h1, a main landmark and a skip link', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  await eachState(browser, info, baseURL!, async (state, page) => {
    const h = await page.evaluate(() =>
      [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')]
        .filter((el) => !el.closest('[hidden], dialog:not([open])') && getComputedStyle(el).display !== 'none')
        .map((el) => (el.getAttribute('aria-level') ? Number(el.getAttribute('aria-level')) : Number(el.tagName[1]))),
    );
    expect(h.filter((n) => n === 1), `${state.name}: h1 count`).toHaveLength(1);
    expect(h[0], `${state.name}: the first heading is the h1`).toBe(1);
    for (let i = 1; i < h.length; i++) expect(h[i]! - h[i - 1]!, `${state.name}: heading levels ${h.join(',')}`).toBeLessThanOrEqual(1);
    await expect(page.locator('main')).toHaveCount(1);
    // The first Tab stop is the skip link, and it lands on main.
    const firstStop = await page.evaluate(() => {
      const stops = [...document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex]')].filter((el) => !el.closest('dialog:not([open])') && el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled);
      return stops[0]?.getAttribute('href');
    });
    expect(firstStop, `${state.name}: the first stop in the tab order`).toBe('#main');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await skip.focus();
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    const box = await skip.boundingBox();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('main');
  });
});

test('8.b forced colors mode keeps buttons, focus and result bars visible', async ({ browser, baseURL }, info) => {
  test.setTimeout(420_000);
  const s = await seed(browser, info, baseURL!);
  const person = await withVault(browser, info, baseURL!, s);
  try {
    const page = person.page;
    await page.emulateMedia({ forcedColors: 'active' });

    // Result bars: the fill is drawn in a system colour that differs from the page, and the winner has a thicker edge.
    const def = richDef();
    const fresh = await person.context.newPage();
    await mockResults(fresh, def, unsealedResults(def, richBallots, 6));
    await fresh.emulateMedia({ forcedColors: 'active' });
    await fresh.goto(RESULTS_URL);
    await expect(fresh.locator('[data-state="unsealed"]')).toBeVisible();
    const bars = await fresh.locator('[data-question="0"] .bar').evaluateAll((els) =>
      els.map((el) => {
        const fill = el.querySelector('.bar__fill') as HTMLElement;
        const track = el.querySelector('.bar__track') as HTMLElement;
        const page = getComputedStyle(document.body).backgroundColor;
        return {
          fill: getComputedStyle(fill).backgroundColor,
          page,
          width: fill.getBoundingClientRect().width,
          border: getComputedStyle(track).borderTopWidth,
          borderStyle: getComputedStyle(track).borderTopStyle,
          winner: el.getAttribute('data-winner'),
        };
      }),
    );
    for (const b of bars) {
      expect(b.fill, 'a bar is not drawn in the page colour').not.toBe(b.page);
      expect(b.fill).not.toBe('rgba(0, 0, 0, 0)');
      expect(b.borderStyle).toBe('solid');
      expect(parseFloat(b.border)).toBeGreaterThan(0);
    }
    expect(bars.some((b) => b.width > 0)).toBe(true);
    // Bars never carry the information alone: every row also has its figures as text.
    await expect(fresh.locator('[data-question="0"] .bar__figures').first()).toContainText('%');

    // Buttons keep a border, and focus keeps an outline.
    await page.goto(`/p/${s.openId}/manage`);
    const button = page.getByRole('button', { name: 'Close poll', exact: true });
    await button.waitFor();
    const style = await button.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { width: cs.borderTopWidth, style: cs.borderTopStyle, color: cs.borderTopColor, canvas: getComputedStyle(document.body).backgroundColor };
    });
    expect(style.style).toBe('solid');
    expect(parseFloat(style.width)).toBeGreaterThan(0);
    expect(style.color).not.toBe(style.canvas);
    await page.keyboard.press('Tab');
    await button.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const outline = await page.evaluate(() => {
      const cs = getComputedStyle(document.activeElement!);
      return { style: cs.outlineStyle, width: cs.outlineWidth, color: cs.outlineColor };
    });
    expect(outline.style).not.toBe('none');
    expect(parseFloat(outline.width)).toBeGreaterThanOrEqual(2);
    expectQuiet(person);
  } finally {
    await person.close();
  }
});
