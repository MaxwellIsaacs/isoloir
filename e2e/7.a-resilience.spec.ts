// What happens around the edges: a restart, an outage, a link pasted into a chat, and the whole site's navigation.
import { expect, test } from './fixtures.js';
import {
  CAST_TITLE,
  PROOF_TIMEOUT,
  SERVER_GONE,
  apiCreatePoll,
  createPoll,
  expectQuiet,
  instant,
  newPerson,
  tap,
  voteOnce,
  voterLink,
  type Person,
} from './7.a-helpers.js';

interface PollView {
  poll: { roll_size: number; ballot_count: number; status: string };
  checkpoint: { size: number; head: string; key_id: string };
}

const json = async <T>(url: string): Promise<T> => (await fetch(url)).json() as Promise<T>;

test.describe.serial('restart and outage', () => {
  let id = '';
  let link = '';
  let organiser: Person | undefined;

  test.afterAll(async ({ sealedServer }) => {
    await organiser?.close().catch(() => undefined);
    // Leave a running server for whatever spec comes next.
    await sealedServer.restart();
  });

  test('7.a the server restarts mid poll and nothing is lost: roll, ballots, receipts and the key id are the same', async ({
    browser,
    baseURL,
    sealedServer,
  }, info) => {
    test.setTimeout(600_000);
    organiser = await newPerson(browser, info, baseURL!, { allowErrors: SERVER_GONE });
    ({ id } = await createPoll(organiser.page, { question: 'Board game?', options: ['Chess', 'Go', 'Cards'] }));
    link = await voterLink(organiser.page);

    const voter = await newPerson(browser, info, baseURL!);
    expect(await voteOnce(voter, link, 'Go')).toBe(1);

    const before = {
      key: await json<{ key_id: string; pk: string }>(`${baseURL}/.well-known/sealed-key.json`),
      poll: await json<PollView>(`${baseURL}/api/polls/${id}`),
      entries: await json<unknown>(`${baseURL}/api/polls/${id}/entries`),
      roll: await json<unknown>(`${baseURL}/api/polls/${id}/roll`),
      bundle: await json<unknown>(`${baseURL}/api/polls/${id}/bundle`),
    };
    expect(before.poll.poll.roll_size).toBe(1);
    expect(before.poll.poll.ballot_count).toBe(1);

    await sealedServer.restart();

    const after = {
      key: await json<{ key_id: string; pk: string }>(`${baseURL}/.well-known/sealed-key.json`),
      poll: await json<PollView>(`${baseURL}/api/polls/${id}`),
      entries: await json<unknown>(`${baseURL}/api/polls/${id}/entries`),
      roll: await json<unknown>(`${baseURL}/api/polls/${id}/roll`),
      bundle: await json<unknown>(`${baseURL}/api/polls/${id}/bundle`),
    };
    expect(after.key).toEqual(before.key);
    expect(after.poll).toEqual(before.poll);
    expect(after.entries).toEqual(before.entries);
    expect(after.roll).toEqual(before.roll);
    expect(after.bundle).toEqual(before.bundle);

    // The voter's saved receipt still checks against the log the restarted server serves, and the footer shows the same key.
    await voter.page.goto(`/p/${id}/verify`);
    await expect(voter.page.locator('[data-receipt]')).toContainText('Your ballot is in the log, at position');
    await expect(voter.page.locator('.shell__key code')).toHaveText(before.key.key_id);

    // The organiser's page comes back to the same turnout.
    await organiser.page.goto(`/p/${id}/manage`);
    await expect(organiser.page.locator('.stat').filter({ hasText: 'Ballots' })).toContainText('1');
    expectQuiet(voter);
    await voter.close();
  });

  test('7.a a ballot sent while the server is down is kept and sent when it returns', async ({ browser, baseURL, sealedServer }, info) => {
    test.setTimeout(600_000);
    const voter = await newPerson(browser, info, baseURL!, { allowErrors: SERVER_GONE });
    try {
      await voter.page.goto(instant(link));
      const option = voter.page.getByRole('button', { name: /^Cards/ });
      await expect(option).toBeVisible();
      // Wait for the credential, so the only thing missing when the server goes away is the network.
      await expect
        .poll(
          () => voter.page.evaluate((pid) => JSON.parse(localStorage.getItem(`sealed/v1/${pid}/voter`) ?? '{}').credential !== undefined, id),
          { timeout: PROOF_TIMEOUT },
        )
        .toBe(true);

      await sealedServer.stop();
      await tap(option);
      await expect(voter.page.getByText('Still trying')).toBeVisible({ timeout: 60_000 });
      await expect(voter.page.getByText('Your choice is kept.')).toBeVisible();
      await expect(voter.page.getByRole('heading', { name: CAST_TITLE })).toHaveCount(0);

      await sealedServer.restart();
      await expect(voter.page.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: 120_000 });
      await expect(voter.page.locator('.vote__choice')).toContainText('Cards');

      const view = await json<PollView>(`${baseURL}/api/polls/${id}`);
      expect(view.poll.ballot_count).toBe(2);
      expect(view.poll.roll_size).toBe(2);
      expectQuiet(voter);
    } finally {
      await voter.close();
    }
  });
});

test('7.a share previews: the poll page html carries the question and the og image is a png', async ({ baseURL }) => {
  const question = 'Which <planet> & moon is "best"?';
  const id = await apiCreatePoll(baseURL!, question, ['Mars', 'Europa']);
  for (const path of [`/p/${id}`, `/p/${id}/results`]) {
    const res = await fetch(`${baseURL}${path}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toMatch(/<meta property="og:title" content="[^"]*Which &lt;planet&gt; &amp; moon is &quot;best&quot;\?"/);
    expect(html).not.toContain('<planet>');
    const image = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
    expect(image, `og:image on ${path}`).toBeTruthy();
    const img = await fetch(new URL(image!.replace(/&amp;/g, '&'), baseURL));
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    const bytes = new Uint8Array(await img.arrayBuffer());
    expect([...bytes.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(bytes.length).toBeGreaterThan(2000);
  }
  // An id nobody made still answers with a page that carries the site's own card and names no question.
  const unknown = await fetch(`${baseURL}/p/aaaaaaaaaaaaaaaa`);
  expect(unknown.headers.get('content-type')).toContain('text/html');
  const plain = await unknown.text();
  expect(plain).toContain('<meta property="og:title" content="Isoloir"');
  expect(plain).toContain('/og/site.png');
});

test('7.a every page of the site is reachable from the header or footer and has exactly one h1', async ({ browser, baseURL }, info) => {
  test.setTimeout(300_000);
  const person = await newPerson(browser, info, baseURL!);
  const { page } = person;
  try {
    const oneH1 = async (what: string) => {
      await expect(page.locator('main h1'), `${what} has one h1`).toHaveCount(1);
      await expect(page.locator('h1'), `${what} has one h1 in the whole page`).toHaveCount(1);
      await expect(page.locator('h1')).not.toHaveText('');
    };
    const header = page.locator('header');
    const footer = page.locator('footer');

    await page.goto('/');
    await oneH1('home');
    // The header names every top level page. The footer links out and shows the key.
    const nav = new Map<string, string>();
    for (const a of await header.getByRole('link').all()) nav.set((await a.getAttribute('href'))!, ((await a.innerText()) || '').trim());
    expect([...nav.keys()].sort()).toEqual(['/', '/honest', '/how', '/log', '/new']);
    await expect(footer.getByRole('link', { name: 'A project by Max Isaacs' })).toHaveAttribute('href', 'https://maxisaacs.com');

    for (const href of ['/new', '/how', '/honest', '/log']) {
      await header.locator(`a[href="${href}"]`).click();
      await expect(page).toHaveURL(`${baseURL}${href}`);
      await oneH1(href);
    }
    await header.getByRole('link', { name: 'Isoloir' }).click();
    await expect(page).toHaveURL(`${baseURL}/`);

    // From a poll the organiser reaches the ballot, the results and the check page by links.
    const { id } = await createPoll(page, { question: 'Tea or coffee?', options: ['Tea', 'Coffee'] });
    await oneH1('manage');
    const link = await voterLink(page);
    await page.goto(link);
    await oneH1('ballot');
    await page.getByRole('link', { name: 'anonymous ballot, sealed until the poll closes' }).waitFor();
    await page.goto(`/p/${id}/results`);
    await oneH1('results');
    await page.goto(`/p/${id}/verify`);
    await oneH1('verify');
    await page.goto('/this/page/does/not/exist');
    await oneH1('not found');
    // The server answers an unknown path with the app and a 404. Chromium may log that status, and nothing else may be logged.
    const notFound = 'console.error: Failed to load resource: the server responded with a status of 404 (Not Found)';
    person.problems.splice(0, person.problems.length, ...person.problems.filter((p) => p !== notFound));
    await expect(header.getByRole('link', { name: 'Isoloir' })).toBeVisible();
    expectQuiet(person);
  } finally {
    await person.close();
  }
});
