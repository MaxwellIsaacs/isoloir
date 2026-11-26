// Helpers for the real end-to-end specs. Everything here drives the built site against the real server.
import { expect } from '@playwright/test';
import type { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';

/** A browser context with its own storage, the project's phone or desktop settings, and the same guards as the default context. */
export interface Person {
  context: BrowserContext;
  page: Page;
  /** Console errors and uncaught exceptions seen so far, minus the ones a step expects. */
  problems: string[];
  /** Every request to a non-loopback host that was attempted. */
  thirdParty: string[];
  close(): Promise<void>;
}

export async function newPerson(
  browser: Browser,
  info: TestInfo,
  baseURL: string,
  opts: { storageState?: Awaited<ReturnType<BrowserContext['storageState']>>; allowErrors?: RegExp[] } = {},
): Promise<Person> {
  const use = info.project.use;
  const context = await browser.newContext({
    baseURL,
    viewport: use.viewport ?? null,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    deviceScaleFactor: use.deviceScaleFactor,
    storageState: opts.storageState,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const problems: string[] = [];
  const thirdParty: string[] = [];
  const allow = opts.allowErrors ?? [];
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    let ok = false;
    try {
      const u = new URL(url);
      ok = u.protocol === 'data:' || u.protocol === 'blob:' || ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
    } catch {
      ok = false;
    }
    if (ok) await route.fallback();
    else {
      thirdParty.push(url);
      await route.abort('blockedbyclient');
    }
  });
  const watch = (p: Page) => {
    p.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
    p.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (allow.some((re) => re.test(text))) return;
      problems.push(`console.error: ${text}`);
    });
  };
  context.on('page', watch);
  const page = await context.newPage();
  return { context, page, problems, thirdParty, close: () => context.close() };
}

/** Fails the test when a person's browser reported an error or reached outside loopback. */
export function expectQuiet(...people: Person[]): void {
  for (const p of people) {
    expect(p.problems, `the page reported errors:\n${p.problems.join('\n')}`).toEqual([]);
    expect(p.thirdParty, `third-party requests were attempted:\n${p.thirdParty.join('\n')}`).toEqual([]);
  }
}

export interface PollOptions {
  question: string;
  options: string[];
  /** Runs with the "More options" disclosure open. */
  more?: (page: Page) => Promise<void>;
}

/** Fills the create form on /new and presses Create poll. Returns the poll id once the manage page is up. */
export async function createPoll(page: Page, spec: PollOptions): Promise<{ id: string; seconds: number }> {
  await page.goto('/new');
  await page.getByRole('textbox', { name: 'Question', exact: true }).waitFor();
  const started = Date.now();
  await page.getByRole('textbox', { name: 'Question', exact: true }).fill(spec.question);
  for (let i = 0; i < spec.options.length; i++) {
    if (i >= 2) await page.getByRole('button', { name: 'Add option' }).click();
    await page.getByRole('textbox', { name: `Option ${i + 1}`, exact: true }).fill(spec.options[i]!);
  }
  if (spec.more) {
    const details = page.locator('details.create__more');
    if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await page.getByText('More options', { exact: true }).click();
    await spec.more(page);
  }
  await page.getByRole('button', { name: 'Create poll' }).click();
  await page.waitForURL(/\/p\/[0-9a-z]{16}\/manage/);
  const id = /\/p\/([0-9a-z]{16})\/manage/.exec(page.url())![1]!;
  await page.getByRole('heading', { level: 1 }).waitFor();
  return { id, seconds: (Date.now() - started) / 1000 };
}

/** The voter link as the manage page shows it. */
export async function voterLink(page: Page): Promise<string> {
  const field = page.getByRole('textbox', { name: 'Voter link' });
  await expect(field).toBeVisible();
  return field.inputValue();
}

/** Adds `?instant=1` in front of any fragment. */
export function instant(link: string): string {
  const u = new URL(link);
  u.searchParams.set('instant', '1');
  return u.toString();
}

/** Counts taps and clicks on the page, so a test can say how many a voter needed. */
export async function countTaps(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __taps: number };
    w.__taps = 0;
    document.addEventListener('click', () => (w.__taps += 1), true);
  });
  return () => page.evaluate(() => (window as unknown as { __taps: number }).__taps);
}

export const CAST_TITLE = 'Your ballot is sealed and in the log.';
export const PROOF_TIMEOUT = 240_000;
