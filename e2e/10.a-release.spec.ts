// 10.a release: the whole product once more as one story, against the real server, with real proofs
// in the browser. Seven proofs per project: five in the first test, two in the second. Every
// other state that needs a prover uses the 8.b double, so it costs no proof.
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { expectQuiet, localMinuteAhead, newPerson, voteOnce, voterLink } from './7.a-helpers.js';
import type { Person } from './7.a-helpers.js';
import { PHONE, SCHEMES, axeViolations, routeStates, seed, settle } from './8.b-helpers.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const recountCli = join(root, 'packages/recount/dist/cli.js');

test.use({ consoleErrorAllow: [] });

/** Every person this file opened, so the last test can speak for the whole file. */
const everyone: Person[] = [];

type State = Awaited<ReturnType<BrowserContext['storageState']>>;

/** A person on the project's own device. */
async function person(browser: Browser, info: TestInfo, baseURL: string, storageState?: State): Promise<Person> {
  const p = await newPerson(browser, info, baseURL, storageState ? { storageState } : {});
  everyone.push(p);
  return p;
}

/** A person on a phone, whatever project runs the test. */
async function phonePerson(browser: Browser, baseURL: string): Promise<Person> {
  const phone = { project: { use: PHONE } } as unknown as TestInfo;
  const p = await newPerson(browser, phone, baseURL);
  everyone.push(p);
  return p;
}

/** Records every request that failed or answered 400 or more on a page. */
function watchFailures(page: Page): string[] {
  const failed: string[] = [];
  page.on('requestfailed', (r) => failed.push(`${r.method()} ${r.url()}: ${r.failure()?.errorText ?? 'failed'}`));
  page.on('response', (r) => {
    if (r.status() >= 400) failed.push(`${r.request().method()} ${r.url()}: ${r.status()}`);
  });
  return failed;
}

test('10.a release: a first time user creates a poll and five people vote on phones and the result is recounted by the cli', async ({ browser, baseURL }, info) => {
  test.setTimeout(1_200_000);
  const organiser = await person(browser, info, baseURL!);
  try {
    let id = '';
    let link = '';
    await test.step('a first time user creates the poll from the home page', async () => {
      await organiser.page.goto('/');
      // A first time user: nothing in this browser yet.
      await expect(organiser.page.getByText('No polls on this browser yet.')).toBeVisible();
      await organiser.page.getByRole('textbox', { name: 'Question', exact: true }).fill('Where shall we eat on Friday?');
      await organiser.page.getByRole('textbox', { name: 'Option 1', exact: true }).fill('Noodles');
      await organiser.page.getByRole('textbox', { name: 'Option 2', exact: true }).fill('Tacos');
      await organiser.page.getByRole('button', { name: 'Add option' }).click();
      await organiser.page.getByRole('textbox', { name: 'Option 3', exact: true }).fill('Pizza');
      await organiser.page.getByRole('button', { name: 'Create poll' }).click();
      await organiser.page.waitForURL(/\/p\/[0-9a-z]{16}\/manage/);
      id = /\/p\/([0-9a-z]{16})\/manage/.exec(organiser.page.url())![1]!;
      link = await voterLink(organiser.page);
      expect(link).toBe(`${baseURL}/p/${id}`);
    });

    const choices = ['Tacos', 'Noodles', 'Tacos', 'Pizza', 'Tacos'];
    await test.step('five people vote on phones with one tap each', async () => {
      for (const [i, choice] of choices.entries()) {
        const voter = await phonePerson(browser, baseURL!);
        try {
          expect(await voter.page.evaluate(() => navigator.maxTouchPoints > 0), `voter ${i + 1} is on a touch screen`).toBe(true);
          expect(await voteOnce(voter, link, choice), `voter ${i + 1} needed one tap`).toBe(1);
          await expect(voter.page.locator('.vote__choice')).toContainText(choice);
          expectQuiet(voter);
        } finally {
          await voter.close();
        }
      }
    });

    await test.step('while open, the results page shows five sealed ballots and no counts', async () => {
      await organiser.page.goto(`/p/${id}/results`);
      await expect(organiser.page.locator('.stat')).toHaveText(/^5\s*sealed ballots$/);
      expect(await organiser.page.locator('main').innerText()).not.toMatch(/Noodles|Tacos|Pizza/);
    });

    await test.step('the organiser closes the poll and reads the result', async () => {
      await organiser.page.goto(`/p/${id}/manage`);
      await organiser.page.getByRole('button', { name: 'Close poll', exact: true }).click();
      await organiser.page.getByRole('button', { name: 'Close poll now' }).click();
      await organiser.page.getByRole('link', { name: 'See the results' }).click();
      await expect(organiser.page.getByText('Tacos wins with 3 of 5 ballots.')).toBeVisible();
      const rows = (await organiser.page.locator('table tbody tr').allInnerTexts()).join('\n');
      expect(rows).toMatch(/Noodles\s+1/);
      expect(rows).toMatch(/Tacos\s+3/);
      expect(rows).toMatch(/Pizza\s+1/);
    });

    await test.step('the bundle downloaded from the results page is recounted by the built cli', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'sealed-10a-'));
      try {
        const [download] = await Promise.all([
          organiser.page.waitForEvent('download'),
          organiser.page.getByRole('link', { name: 'Download everything' }).first().click(),
        ]);
        const file = join(dir, download.suggestedFilename());
        await download.saveAs(file);
        const run = spawnSync(process.execPath, [recountCli, file], { encoding: 'utf8', timeout: 300_000 });
        expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
        expect(run.stdout).toContain(`poll id: ${id}`);
        expect(run.stdout).toContain('ballots: 5');
        expect(run.stdout).toMatch(/ {2}Noodles: 1\n {2}Tacos: 3\n {2}Pizza: 1\n/);
        expect(run.stdout).toContain('Tacos wins with 3 of 5 ballots.');
        expect(run.stdout.trim().split('\n').pop()).toBe('RECOUNT MATCHES THE SIGNED TALLY');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
    expectQuiet(organiser);
  } finally {
    await organiser.close();
  }
});

test('10.a release: an invite poll with a deadline and automatic opening completes unattended', async ({ browser, baseURL }, info) => {
  test.setTimeout(900_000);
  const organiser = await person(browser, info, baseURL!);
  let id = '';
  let invites: string[];
  try {
    const page = organiser.page;
    await page.goto('/new');
    await page.getByRole('textbox', { name: 'Question', exact: true }).fill('Where is the team day?');
    await page.getByRole('textbox', { name: 'Option 1', exact: true }).fill('Lake');
    await page.getByRole('textbox', { name: 'Option 2', exact: true }).fill('City');
    await page.getByText('More options', { exact: true }).click();
    await page.getByRole('radio', { name: 'Only people I invite' }).check();
    await page.getByLabel('How many invites').fill('2');
    await page.getByRole('radio', { name: 'On a date and time' }).check();
    // Two real proofs fit well inside two minutes on this box; the deadline is two to three minutes out.
    await page.getByLabel('Closes at').fill(localMinuteAhead(120));
    await expect(page.getByRole('checkbox', { name: 'Open the results automatically' })).toBeChecked();
    await page.getByRole('button', { name: 'Create poll' }).click();
    await page.waitForURL(/\/p\/[0-9a-z]{16}\/manage/);
    id = /\/p\/([0-9a-z]{16})\/manage/.exec(page.url())![1]!;
    const links = page.locator('[data-testid="invites"] .manage__link');
    await expect(links).toHaveCount(2);
    invites = await links.allInnerTexts();
    expectQuiet(organiser);
  } finally {
    // The organiser leaves here and never comes back.
    await organiser.close();
  }

  for (const [i, link] of invites.entries()) {
    const voter = await phonePerson(browser, baseURL!);
    try {
      expect(await voteOnce(voter, link, 'Lake'), `invite ${i + 1} needed one tap`).toBe(1);
      expectQuiet(voter);
    } finally {
      await voter.close();
    }
  }

  const before = (await (await fetch(`${baseURL}/api/polls/${id}/results`)).json()) as { status: string; ballot_count: number };
  expect(before.status).toBe('open');
  expect(before.ballot_count).toBe(2);

  // Nobody acts from here on. The server closes the poll at the deadline and opens the results itself.
  const reader = await person(browser, info, baseURL!);
  try {
    await expect
      .poll(
        async () => ((await (await fetch(`${baseURL}/api/polls/${id}/results`)).json()) as { status: string }).status,
        { timeout: 300_000, intervals: [5_000] },
      )
      .toBe('unsealed');
    await reader.page.goto(`/p/${id}/results`);
    await expect(reader.page.getByText('Lake wins with 2 of 2 ballots.')).toBeVisible();
    await reader.page.goto(`/p/${id}`);
    await expect(reader.page.getByText('This poll is closed.')).toBeVisible();
    await expect(reader.page.getByRole('button', { name: /^(Lake|City)/ })).toHaveCount(0);
    expectQuiet(reader);
  } finally {
    await reader.close();
  }
  const entries = (await (await fetch(`${baseURL}/api/polls/${id}/entries`)).json()) as { entries: { type: string }[] };
  expect(entries.entries.map((e) => e.type).slice(-3)).toEqual(['close', 'unseal', 'tally']);
});

test('10.a release: every route renders with no console error and no failed request in both projects', async ({ browser, baseURL }, info) => {
  test.setTimeout(600_000);
  const s = await seed(browser, info, baseURL!);
  const seen: string[] = [];
  for (const state of routeStates(s)) {
    const p = await person(browser, info, baseURL!, s.state);
    try {
      const failed = watchFailures(p.page);
      await state.open(p.page);
      await settle(p.page);
      await expect(p.page.locator('main')).toBeVisible();
      await expect(p.page.getByRole('heading', { level: 1 })).toHaveCount(1);
      // The not-found route answers with a 404 document on purpose; nothing else may fail.
      const unexpected = failed.filter((f) => !(state.name === 'not found' && f === `GET ${baseURL}/no/such/page: 404`));
      expect(unexpected, `${state.name} in ${info.project.name}: failed requests`).toEqual([]);
      expectQuiet(p);
      seen.push(state.name);
    } catch (e) {
      throw new Error(`${state.name}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    } finally {
      await p.close();
    }
  }
  for (const name of ['home', 'new', 'vote ready', 'vote cast', 'results sealed', 'results unsealed', 'manage', 'verify passed', 'how', 'honest', 'log', 'not found']) {
    expect(seen).toContain(name);
  }
});

test('10.a release: every route passes axe in both colour schemes', async ({ browser, baseURL }, info) => {
  test.setTimeout(600_000);
  const s = await seed(browser, info, baseURL!);
  let checked = 0;
  for (const state of routeStates(s)) {
    const p = await person(browser, info, baseURL!, s.state);
    try {
      await state.open(p.page);
      for (const scheme of SCHEMES) {
        await p.page.emulateMedia({ colorScheme: scheme });
        await settle(p.page);
        expect(await axeViolations(p.page), `${state.name} in ${scheme}`).toEqual([]);
        checked += 1;
      }
      expectQuiet(p);
    } finally {
      await p.close();
    }
  }
  expect(checked).toBeGreaterThanOrEqual(2 * 14);
});

test('10.a release: no third party request across the whole suite', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  // The people of the four tests above, each guarded since its first request.
  expect(everyone.length, 'the earlier release tests ran in this worker').toBeGreaterThanOrEqual(10);
  const reached = everyone.flatMap((p) => p.thirdParty);
  expect(reached, `third party requests:\n${reached.join('\n')}`).toEqual([]);

  // A last look with nothing blocked: every request a fresh visit makes stays on this origin.
  const context = await browser.newContext({ baseURL });
  try {
    const page = await context.newPage();
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    for (const path of ['/', '/new', '/how', '/honest', '/log']) {
      const res = await page.goto(path);
      const csp = res?.headers()['content-security-policy'] ?? '';
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("connect-src 'self'");
      await page.getByRole('heading', { level: 1 }).waitFor();
    }
    const origin = new URL(baseURL!).origin;
    const away = urls.filter((u) => !u.startsWith('data:') && !u.startsWith('blob:') && new URL(u).origin !== origin);
    expect(away, `requests that left ${origin}:\n${away.join('\n')}`).toEqual([]);
  } finally {
    await context.close();
  }
});

