// Every poll mode against the real server, with real proofs in the browser.
import { expect, test } from './fixtures.js';
import { CAST_TITLE, PROOF_TIMEOUT, closePoll, createPoll, expectQuiet, instant, localMinuteAhead, newPerson, voteOnce, voterLink } from './7.a-helpers.js';

const REFUSED_JOIN = 'console.error: Failed to load resource: the server responded with a status of 409 (Conflict)';
const REFUSED_NEEDS_INVITE = 'console.error: Failed to load resource: the server responded with a status of 403 (Forbidden)';

test('7.a invite poll: each invite link votes once, a reused invite is refused, a link without an invite cannot join', async ({ browser, baseURL }, info) => {
  test.setTimeout(600_000);
  const organiser = await newPerson(browser, info, baseURL!);
  try {
    const { id } = await createPoll(organiser.page, {
      question: 'Who brings dessert?',
      options: ['Ana', 'Ben'],
      more: async (page) => {
        await page.getByRole('radio', { name: 'Only people I invite' }).check();
        await page.getByLabel('How many invites').fill('3');
      },
    });
    // Three invites, two used: a full roll would be refused first, and this test is about the invites.
    const links = organiser.page.locator('[data-testid="invites"] .manage__link');
    await expect(links).toHaveCount(3);
    const [one, two] = await links.allInnerTexts();

    for (const [link, choice] of [
      [one!, 'Ana'],
      [two!, 'Ben'],
    ] as const) {
      const voter = await newPerson(browser, info, baseURL!);
      expect(await voteOnce(voter, link, choice)).toBe(1);
      expectQuiet(voter);
      await voter.close();
    }

    const reuse = await newPerson(browser, info, baseURL!);
    await reuse.page.goto(instant(one!));
    await expect(reuse.page.getByText('This invitation has already been used.')).toBeVisible();
    await expect(reuse.page.getByRole('button', { name: /^(Ana|Ben)/ })).toHaveCount(0);
    expect(reuse.problems).toEqual([REFUSED_JOIN]);
    reuse.problems.length = 0;
    expectQuiet(reuse);
    await reuse.close();

    const bare = await newPerson(browser, info, baseURL!);
    await bare.page.goto(instant(`${baseURL}/p/${id}`));
    await expect(bare.page.getByText('This poll is by invitation. Open the link you were sent.')).toBeVisible();
    await expect(bare.page.getByRole('button', { name: /^(Ana|Ben)/ })).toHaveCount(0);
    expect(bare.problems.every((p) => p === REFUSED_NEEDS_INVITE || p === REFUSED_JOIN)).toBe(true);
    bare.problems.length = 0;
    expectQuiet(bare);
    await bare.close();

    // The organiser sees both invites joined and two ballots.
    await organiser.page.goto(`/p/${id}/manage`);
    await expect(organiser.page.locator('[data-joined="true"]')).toHaveCount(2);
    await expect(organiser.page.locator('[data-joined="false"]')).toHaveCount(1);
    await expect(organiser.page.locator('.stat').filter({ hasText: 'Ballots' })).toContainText('2');
    expectQuiet(organiser);
  } finally {
    await organiser.close();
  }
});

test('7.a live poll: the results page updates over events while a second voter votes', async ({ browser, baseURL }, info) => {
  test.setTimeout(600_000);
  const organiser = await newPerson(browser, info, baseURL!);
  const watcher = await newPerson(browser, info, baseURL!);
  try {
    const { id } = await createPoll(organiser.page, {
      question: 'Pick a colour',
      options: ['Red', 'Blue'],
      more: async (page) => {
        await page.getByRole('radio', { name: 'Live while people vote' }).check();
      },
    });
    const link = await voterLink(organiser.page);
    const first = await newPerson(browser, info, baseURL!);
    await voteOnce(first, link, 'Red');
    await first.close();

    await watcher.page.goto(`/p/${id}/results`);
    const row = (name: string) => watcher.page.locator('table tbody tr').filter({ hasText: name });
    await expect(row('Red')).toContainText('1');
    await expect(row('Blue')).toContainText('0');
    const requests: string[] = [];
    watcher.page.on('request', (r) => requests.push(r.url()));

    const second = await newPerson(browser, info, baseURL!);
    await voteOnce(second, link, 'Blue');
    await second.close();

    // No reload: the same page picks the new ballot up over server-sent events.
    await expect(row('Blue')).toContainText('1', { timeout: 30_000 });
    await expect(watcher.page.getByText('2 of 2 ballots').or(watcher.page.getByText(/2 ballots/)).first()).toBeVisible();
    expect(requests.some((u) => u.includes('/navigate'))).toBe(false);
    expectQuiet(organiser, watcher);
  } finally {
    await organiser.close();
    await watcher.close();
  }
});

test.describe.serial('deadline polls', () => {
  // The server runs with a clock three minutes ahead after a restart, so the deadlines have passed.
  const AHEAD_MS = 3 * 60 * 1000 + 30_000;
  let autoId = '';
  let organiserId = '';
  let organiserPerson: Awaited<ReturnType<typeof newPerson>> | undefined;

  test.afterAll(async ({ sealedServer }) => {
    await organiserPerson?.close().catch(() => undefined);
    await sealedServer.restart({});
  });

  test('7.a deadline poll with automatic opening closes and shows results without the organiser', async ({ browser, baseURL, sealedServer }, info) => {
    test.setTimeout(900_000);
    organiserPerson = await newPerson(browser, info, baseURL!);
    const organiser = organiserPerson;
    const dateAndTime = async (page: import('@playwright/test').Page, auto: boolean) => {
      await page.getByRole('radio', { name: 'On a date and time' }).check();
      await page.getByLabel('Closes at').fill(localMinuteAhead(90));
      const box = page.getByRole('checkbox', { name: 'Open the results automatically' });
      await expect(box).toBeChecked();
      if (!auto) await box.uncheck();
    };

    const first = await createPoll(organiser.page, { question: 'Lunch spot?', options: ['Soup', 'Salad'], more: (p) => dateAndTime(p, true) });
    autoId = first.id;
    const autoLink = await voterLink(organiser.page);
    const second = await createPoll(organiser.page, { question: 'Which room?', options: ['Blue room', 'Green room'], more: (p) => dateAndTime(p, false) });
    organiserId = second.id;
    const organiserLink = await voterLink(organiser.page);

    for (const [link, choice] of [
      [autoLink, 'Soup'],
      [organiserLink, 'Green room'],
    ] as const) {
      const voter = await newPerson(browser, info, baseURL!);
      expect(await voteOnce(voter, link, choice)).toBe(1);
      await voter.page.goto(link.replace(/\/p\//, '/p/') + '/results');
      await expect(voter.page.locator('.stat')).toHaveText(/^1\s*sealed ballots?$/);
      expectQuiet(voter);
      await voter.close();
    }

    await sealedServer.restart({ SEALED_ALLOW_TEST_CLOCK: '1', SEALED_CLOCK_OFFSET_MS: String(AHEAD_MS) });

    // A person who was never the organiser sees the result.
    const reader = await newPerson(browser, info, baseURL!);
    try {
      await reader.page.goto(`/p/${autoId}/results`);
      await expect(reader.page.getByText(/Soup wins with 1 of 1 ballot/)).toBeVisible({ timeout: 30_000 });
      await reader.page.goto(`/p/${autoId}`);
      await expect(reader.page.getByText('This poll is closed.')).toBeVisible();
      expectQuiet(reader);
    } finally {
      await reader.close();
    }
  });

  test('7.a organiser mode after a deadline: closed and sealed until the organiser opens results', async ({ browser, baseURL }, info) => {
    test.setTimeout(300_000);
    const reader = await newPerson(browser, info, baseURL!);
    try {
      await reader.page.goto(`/p/${organiserId}/results`);
      await expect(reader.page.getByText('The poll is closed. The organiser has not opened the results yet.')).toBeVisible();
      await expect(reader.page.locator('.stat')).toHaveText(/^1\s*sealed ballots?$/);
      expect(await reader.page.locator('main').innerText()).not.toMatch(/Green room 1|wins/);
      await expect(reader.page.locator('table')).toHaveCount(0);
      expectQuiet(reader);
    } finally {
      await reader.close();
    }

    const organiser = organiserPerson!;
    // The organiser's old page was open while the server restarted, so its event stream logged refused connections.
    await organiser.page.goto('about:blank');
    organiser.problems.length = 0;
    await organiser.page.goto(`/p/${organiserId}/manage`);
    await expect(organiser.page.getByText('The poll is closed. The results are still sealed until you open them.')).toBeVisible();
    await organiser.page.getByRole('button', { name: 'Open results' }).click();
    await organiser.page.getByRole('link', { name: 'See the results' }).click();
    await expect(organiser.page.getByText(/Green room wins with 1 of 1 ballot/)).toBeVisible();
    expectQuiet(organiser);
  });
});

test('7.a ranked and multi question poll: ballots with two answers are tallied per question', async ({ browser, baseURL }, info) => {
  test.setTimeout(600_000);
  const organiser = await newPerson(browser, info, baseURL!);
  try {
    const { id } = await createPoll(organiser.page, {
      question: 'Rank the snacks',
      options: ['Chips', 'Fruit', 'Nuts'],
      more: async (page) => {
        await page.getByRole('radio', { name: 'Ranked' }).first().click();
        await page.getByRole('button', { name: 'Add another question' }).click();
        await page.getByRole('textbox', { name: 'Question 2', exact: true }).fill('Which days work?');
        await page.getByRole('textbox', { name: 'Question 2, option 1' }).fill('Mon');
        await page.getByRole('textbox', { name: 'Question 2, option 2' }).fill('Tue');
        await page.getByRole('radio', { name: 'Several choices' }).nth(1).click();
      },
    });
    const link = await voterLink(organiser.page);

    const voter = await newPerson(browser, info, baseURL!);
    await voter.page.goto(instant(link));
    const section = (n: number) => voter.page.locator('section.vote__section').nth(n);
    // Question 1 is ranked: Nuts first, then Chips. Question 2 takes both days.
    await section(0).getByRole('button', { name: /^Nuts/ }).tap();
    await section(0).getByRole('button', { name: /^Chips/ }).tap();
    await section(1).getByRole('button', { name: /^Mon/ }).tap();
    await section(1).getByRole('button', { name: /^Tue/ }).tap();
    await voter.page.getByRole('button', { name: 'Cast ballot' }).tap();
    await expect(voter.page.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: PROOF_TIMEOUT });
    await expect(voter.page.locator('.vote__choice')).toContainText('1. Nuts');
    await expect(voter.page.locator('.vote__choice')).toContainText('2. Chips');
    expectQuiet(voter);
    await voter.close();

    await closePoll(organiser.page, id);
    await organiser.page.goto(`/p/${id}/results`);
    const results = organiser.page.locator('main');
    await expect(results).toContainText('Question 1 of 2');
    await expect(results).toContainText('Question 2 of 2');
    await expect(results).toContainText('Nuts');
    const tables = organiser.page.locator('table');
    // Each question has its own count table. Ranked questions add round tables.
    const text = (await tables.allInnerTexts()).join('\n');
    expect(text).toMatch(/Nuts\s+1/);
    expect(text).toMatch(/Mon\s+1/);
    expect(text).toMatch(/Tue\s+1/);
    expectQuiet(organiser);
  } finally {
    await organiser.close();
  }
});

test('7.a revote: a changed vote counts once and the last choice wins', async ({ browser, baseURL }, info) => {
  test.setTimeout(600_000);
  const organiser = await newPerson(browser, info, baseURL!);
  try {
    const { id } = await createPoll(organiser.page, {
      question: 'Movie night pick',
      options: ['Comedy', 'Drama'],
      more: async (page) => {
        await page.getByRole('checkbox', { name: 'Let people change their vote' }).check();
      },
    });
    const link = await voterLink(organiser.page);
    const voter = await newPerson(browser, info, baseURL!);
    await voteOnce(voter, link, 'Comedy');
    await expect(voter.page.getByRole('button', { name: 'Change my vote' })).toBeVisible();
    await voter.page.getByRole('button', { name: 'Change my vote' }).tap();
    await voter.page.getByRole('button', { name: /^Drama/ }).tap();
    await expect(voter.page.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: 60_000 });
    await expect(voter.page.locator('.vote__choice')).toContainText('Drama');
    await voter.page.reload();
    await expect(voter.page.locator('.vote__choice')).toContainText('Drama');
    expectQuiet(voter);
    await voter.close();

    // Two log entries for one voter, one counted ballot.
    const entries = (await (await fetch(`${baseURL}/api/polls/${id}/entries`)).json()) as { entries: { type: string }[] };
    expect(entries.entries.filter((e) => e.type === 'ballot')).toHaveLength(1);
    expect(entries.entries.filter((e) => e.type === 'revote')).toHaveLength(1);

    await closePoll(organiser.page, id);
    await organiser.page.goto(`/p/${id}/results`);
    await expect(organiser.page.getByText('Drama wins with 1 of 1 ballot')).toBeVisible();
    const text = (await organiser.page.locator('table').first().innerText()).replace(/\s+/g, ' ');
    expect(text).toMatch(/Comedy 0/);
    expect(text).toMatch(/Drama 1/);
    expectQuiet(organiser);
  } finally {
    await organiser.close();
  }
});
