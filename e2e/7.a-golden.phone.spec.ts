// The whole product against the real server, on a phone viewport, with real proofs in the browser.
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { CAST_TITLE, PROOF_TIMEOUT, countTaps, createPoll, expectQuiet, instant, newPerson, voterLink, type Person } from './7.a-helpers.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const recountCli = join(root, 'packages/recount/dist/cli.js');

type Storage = Awaited<ReturnType<BrowserContext['storageState']>>;

/** Opens the voter link in a fresh context, taps one option once, and waits for the cast state. */
async function voteOnce(person: Person, link: string, option: string): Promise<number> {
  const taps = await countTaps(person.page);
  await person.page.goto(instant(link));
  const button = person.page.getByRole('button', { name: new RegExp(`^${option}`) });
  await expect(button).toBeVisible();
  await button.tap();
  await expect(person.page.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: PROOF_TIMEOUT });
  return taps();
}

test.describe.serial('golden path', () => {
  test.use({ consoleErrorAllow: [] });

  let pollId = '';
  let link = '';
  let organiserState: Storage;

  test('7.a golden path on a phone: create in under 10 seconds, share link, three people vote with one tap each, organiser closes, results are right, recount matches', async ({
    browser,
    baseURL,
  }, info) => {
    test.setTimeout(900_000);
    const organiser = await newPerson(browser, info, baseURL!);
    const people: Person[] = [organiser];
    try {
      await test.step('the organiser creates the poll in under 10 seconds', async () => {
        const made = await createPoll(organiser.page, { question: 'Where should we eat?', options: ['Thai', 'Pizza', 'Ramen'] });
        pollId = made.id;
        expect(made.seconds).toBeLessThan(10);
        link = await voterLink(organiser.page);
        expect(link).toBe(`${baseURL}/p/${pollId}`);
        organiserState = await organiser.context.storageState();
      });

      await test.step('three people vote with one tap each', async () => {
        for (const choice of ['Thai', 'Thai', 'Ramen']) {
          const voter = await newPerson(browser, info, baseURL!);
          people.push(voter);
          const taps = await voteOnce(voter, link, choice);
          expect(taps, `${choice} needed one tap after load`).toBe(1);
          await expect(voter.page.getByRole('link', { name: 'Check my receipt' })).toBeVisible();
          await voter.close();
        }
      });

      await test.step('the results page is sealed and shows no counts', async () => {
        await organiser.page.goto(`/p/${pollId}/results`);
        await expect(organiser.page.locator('.stat')).toHaveText(/^3\s*sealed ballots$/);
        const text = await organiser.page.locator('main').innerText();
        expect(text).not.toMatch(/Thai|Pizza|Ramen/);
        await expect(organiser.page.locator('table')).toHaveCount(0);
      });

      await test.step('the organiser closes the poll', async () => {
        await organiser.page.goto(`/p/${pollId}/manage`);
        await expect(organiser.page.getByText('Ballots', { exact: true })).toBeVisible();
        await organiser.page.getByRole('button', { name: 'Close poll', exact: true }).click();
        await organiser.page.getByRole('button', { name: 'Close poll now' }).click();
        await organiser.page.getByRole('link', { name: 'See the results' }).waitFor();
      });

      await test.step('the results say who won, and the numbers are right', async () => {
        await organiser.page.goto(`/p/${pollId}/results`);
        await expect(organiser.page.getByText('Thai wins with 2 of 3 ballots.')).toBeVisible();
        const rows = await organiser.page.locator('table tbody tr').allInnerTexts();
        expect(rows.join('\n')).toMatch(/Thai\s+2/);
        expect(rows.join('\n')).toMatch(/Pizza\s+0/);
        expect(rows.join('\n')).toMatch(/Ramen\s+1/);
      });

      await test.step('a fourth person recounts in the browser', async () => {
        const fourth = await newPerson(browser, info, baseURL!);
        people.push(fourth);
        await fourth.page.goto(`/p/${pollId}/verify`);
        await fourth.page.getByRole('button', { name: 'Recount in this browser' }).click();
        await expect(fourth.page.locator('[data-outcome="pass"]')).toHaveText('Recount matches the signed result.', { timeout: PROOF_TIMEOUT });
        await fourth.close();
      });

      await test.step('the bundle downloaded through the page passes the built sealed-recount', async () => {
        await organiser.page.goto(`/p/${pollId}/results`);
        const dir = await mkdtemp(join(tmpdir(), 'sealed-7a-'));
        try {
          const [download] = await Promise.all([
            organiser.page.waitForEvent('download'),
            organiser.page.getByRole('link', { name: 'Download everything' }).first().click(),
          ]);
          const file = join(dir, download.suggestedFilename());
          await download.saveAs(file);
          const run = spawnSync(process.execPath, [recountCli, file], { encoding: 'utf8', timeout: 240_000 });
          expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      });
      expectQuiet(...people);
    } finally {
      await Promise.all(people.map((p) => p.close().catch(() => undefined)));
    }
    void organiserState;
  });
});
