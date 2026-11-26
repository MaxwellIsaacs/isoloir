// Helpers for the real end-to-end specs. Everything here drives the built site against the real server.
import { newPollId, toB64u } from '@sealed/protocol/core';
import { deriveAdmin, newAdminSecret } from '@sealed/protocol/crypto';
import { expect } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page, TestInfo } from '@playwright/test';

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
    let ok: boolean;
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

/** A tap on a touch device and a click on a desktop one. */
export async function tap(target: Locator): Promise<void> {
  if (await target.page().evaluate(() => navigator.maxTouchPoints > 0)) await target.tap();
  else await target.click();
}

/** Opens the voter link, taps one option once, and waits for the cast state. Returns how many taps the page saw. */
export async function voteOnce(person: Person, link: string, option: string): Promise<number> {
  const taps = await countTaps(person.page);
  await person.page.goto(instant(link));
  const button = person.page.getByRole('button', { name: new RegExp(`^${option}`) });
  await expect(button).toBeVisible();
  await tap(button);
  await expect(person.page.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: PROOF_TIMEOUT });
  return taps();
}

/** A local date and time string for a datetime-local field, `seconds` ahead, rounded up to the next whole minute. */
export function localMinuteAhead(seconds: number): string {
  const t = new Date(Math.ceil((Date.now() + seconds * 1000) / 60000) * 60000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

/** Opens the manage page of a poll in the organiser's own context and closes the poll. */
export async function closePoll(page: Page, id: string): Promise<void> {
  await page.goto(`/p/${id}/manage`);
  await page.getByRole('button', { name: 'Close poll', exact: true }).click();
  await page.getByRole('button', { name: 'Close poll now' }).click();
  await expect(page.getByRole('button', { name: 'Close poll', exact: true })).toHaveCount(0);
}

/** Creates a plain link poll through the API, without a browser. Returns the id. */
export async function apiCreatePoll(origin: string, question: string, options: string[]): Promise<string> {
  const id = newPollId();
  const admin = deriveAdmin(newAdminSecret(), id);
  const res = await fetch(`${origin}/api/polls`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      poll_id: id,
      def: {
        questions: [{ kind: 'single', prompt: question, options }],
        eligibility: 'link',
        max_voters: 500,
        results: 'sealed',
        unseal: 'organiser',
        revote: false,
      },
      seal_pk: toB64u(admin.sealPk),
      admin_hash: admin.adminHash,
    }),
  });
  if (res.status !== 201) throw new Error(`create poll answered ${res.status}: ${await res.text()}`);
  return id;
}

/** Errors Chromium logs when the server it was talking to goes away. Specs that stop the server allow them. */
export const SERVER_GONE = [
  /Failed to load resource: net::ERR_(CONNECTION_REFUSED|CONNECTION_RESET|EMPTY_RESPONSE|INCOMPLETE_CHUNKED_ENCODING|CONNECTION_CLOSED)/,
];
