// The whole product against the real server, on a phone viewport, with real proofs in the browser.
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures.js';
import { CAST_TITLE, PROOF_TIMEOUT, countTaps, createPoll, expectQuiet, instant, newPerson, voterLink, type Person } from './7.a-helpers.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const recountCli = join(root, 'packages/recount/dist/cli.js');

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
  });

  // One invite poll with two invites carries the next two tests, so the second proof of the file is spent once.
  let secondPollId = '';
  let inviteLinks: string[] = [];
  let voter: Person | undefined;
  let firstBallotBody = '';

  test.afterAll(async () => {
    await voter?.close().catch(() => undefined);
  });

  test('7.a a voter who returns sees their sealed ballot and cannot vote twice', async ({ browser, baseURL }, info) => {
    test.setTimeout(600_000);
    const organiser = await newPerson(browser, info, baseURL!);
    try {
      const made = await createPoll(organiser.page, {
        question: 'Which day?',
        options: ['Friday', 'Saturday'],
        more: async (page) => {
          await page.getByRole('radio', { name: 'Only people I invite' }).check();
          await page.getByLabel('How many invites').fill('2');
        },
      });
      secondPollId = made.id;
      await expect(organiser.page.locator('[data-testid="invites"] .manage__link')).toHaveCount(2);
      inviteLinks = await organiser.page.locator('[data-testid="invites"] .manage__link').allInnerTexts();
      expect(inviteLinks[0]).toMatch(new RegExp(`/p/${secondPollId}#i=`));
      expectQuiet(organiser);
    } finally {
      await organiser.close();
    }

    voter = await newPerson(browser, info, baseURL!);
    voter.page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith(`/api/polls/${secondPollId}/ballots`)) firstBallotBody = r.postData() ?? '';
    });
    const taps = await voteOnce(voter, inviteLinks[0]!, 'Saturday');
    expect(taps).toBe(1);
    expect(firstBallotBody).not.toBe('');

    // Returning on the plain poll link, with no invite in the address.
    await voter.page.goto(`/p/${secondPollId}`);
    await expect(voter.page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    await expect(voter.page.locator('.vote__choice')).toContainText('Saturday');
    await expect(voter.page.getByRole('button', { name: /^Friday/ })).toHaveCount(0);
    await expect(voter.page.getByRole('button', { name: /^Saturday/ })).toHaveCount(0);
    // A reload keeps it too.
    await voter.page.reload();
    await expect(voter.page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    await expect(voter.page.getByRole('button', { name: /^(Friday|Saturday)/ })).toHaveCount(0);
    expectQuiet(voter);
  });

  test('7.a the same browser clearing its vault and voting again is refused only by the roll rules, and a replayed ballot request is refused with duplicate_nullifier', async ({
    baseURL,
  }) => {
    test.setTimeout(300_000);
    const v = voter!;
    // Nothing in the browser stops a person who wipes their storage. The roll rules do: this invite already joined.
    await v.page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await v.page.goto(instant(inviteLinks[0]!));
    await expect(v.page.getByText('This invitation has already been used.')).toBeVisible();
    await expect(v.page.getByRole('button', { name: /^(Friday|Saturday)/ })).toHaveCount(0);
    // Chromium logs the refused join, which is the point of this step. Anything else would still fail.
    expect(v.problems).toEqual(['console.error: Failed to load resource: the server responded with a status of 409 (Conflict)']);
    v.problems.length = 0;

    // The server holds the line on its own: the first ballot request, sent again, is a duplicate.
    const replay = await fetch(`${baseURL}/api/polls/${secondPollId}/ballots`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: firstBallotBody,
    });
    expect(replay.status).toBe(409);
    expect(((await replay.json()) as { error: { code: string } }).error.code).toBe('duplicate_nullifier');

    const res = await fetch(`${baseURL}/api/polls/${secondPollId}/results`);
    expect(((await res.json()) as { ballot_count: number }).ballot_count).toBe(1);
    expectQuiet(v);
  });
});
