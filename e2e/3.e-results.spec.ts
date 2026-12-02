import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { GetPollResponse, ResultsResponse, api } from '@sealed/protocol/core';
import type { PollDef, PollStatus } from '@sealed/protocol/core';
import { tally } from '@sealed/protocol/tally';
import type { Answer } from '@sealed/protocol/tally';
import { FAKE_KEY, FAKE_POLL_ID, makeCheckpoint, makePoll, makePollDef, makeResults } from '@sealed/protocol/testing';
import { expect, mockApi, test } from './fixtures.js';

test.use({ locale: 'en-GB', timezoneId: 'UTC' });

const ID = FAKE_POLL_ID;
const URL = `/p/${ID}/results`;

interface Setup {
  def?: PollDef;
  pollStatus?: PollStatus;
  results: ResultsResponse | (() => ResultsResponse);
  delayMs?: number;
}

/** Mocks the two reads the page makes and records every request path. */
interface Served {
  seen: string[];
  /** Replaces the mocked poll and results without touching the routes. */
  use(next: Setup): void;
}

async function serve(page: Page, initial: Setup): Promise<Served> {
  const seen: string[] = [];
  let setup = initial;
  const pollOf = () => {
    const def = setup.def ?? makePollDef();
    const first = typeof setup.results === 'function' ? setup.results() : setup.results;
    return GetPollResponse.parse(makePoll({ def, status: setup.pollStatus ?? first.status, ballot_count: first.ballot_count, roll_size: first.roll_size }));
  };
  await mockApi(page, {
    'GET /.well-known/sealed-key.json': { json: { key_id: '0123456789abcdef', pk: FAKE_KEY, alg: 'ed25519' } },
    'GET /api/polls/:id/events': { body: ': connected\n\n', headers: { 'content-type': 'text/event-stream' } },
    'GET /api/polls/:id': (req) => {
      seen.push(req.url.pathname);
      return { json: pollOf() };
    },
    'GET /api/polls/:id/results': async (req) => {
      seen.push(req.url.pathname);
      if (setup.delayMs) await new Promise((r) => setTimeout(r, setup.delayMs));
      const body = typeof setup.results === 'function' ? setup.results() : setup.results;
      return { json: ResultsResponse.parse(body) };
    },
  });
  return { seen, use: (next) => (setup = next) };
}

function unsealed(def: PollDef, ballots: (Answer[] | null)[], roll: number): ResultsResponse {
  return {
    status: 'unsealed',
    ballot_count: ballots.length,
    roll_size: roll,
    tally: tally(def.questions, ballots, roll),
    checkpoint: makeCheckpoint({ poll_id: ID, size: 40 }),
  };
}

const single = (...picks: number[]): Answer[][] => picks.map((p) => [p]);
const OPTS = ['Noodles', 'Tacos', 'Pizza'];
const defOf = (options = OPTS, prompt = 'Where shall we eat?') => makePollDef({ questions: [{ kind: 'single', prompt, options }] });

async function fakeEventSource(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const sources: { listeners: Record<string, ((e: { data: string }) => void)[]> }[] = [];
    w.__sources = sources;
    w.EventSource = class {
      listeners: Record<string, ((e: { data: string }) => void)[]> = {};
      constructor(public url: string) {
        sources.push(this);
      }
      addEventListener(type: string, fn: (e: { data: string }) => void) {
        (this.listeners[type] ??= []).push(fn);
      }
      close() {
        this.listeners = {};
      }
    };
    w.__emit = (data: unknown) => {
      for (const s of sources) for (const fn of s.listeners.state ?? []) fn({ data: JSON.stringify(data) });
    };
  });
}

const barBoxes = (page: Page, question = 0) =>
  page.locator(`[data-question="${question}"] .bar`).evaluateAll((bars) =>
    bars.map((b) => {
      const track = b.querySelector('.bar__track')!.getBoundingClientRect();
      const fill = b.querySelector('.bar__fill')!.getBoundingClientRect();
      return {
        label: b.querySelector('.bar__label')!.textContent!,
        ratio: track.width > 0 ? fill.width / track.width : 0,
        trackWidth: track.width,
      };
    }),
  );

test('3.e a sealed poll shows the ballot count and no option counts anywhere in the dom', async ({ page }) => {
  const served = await serve(page, { results: makeResults('open', { ballot_count: 7, roll_size: 9 }) });
  await page.goto(URL);
  await expect(page.locator('h1')).toHaveText('Where shall we eat?');
  await expect(page.locator('.stat__value')).toHaveText('7');
  await expect(page.locator('.stat__label')).toHaveText('sealed ballots');
  await expect(page.locator('[data-rule]')).toHaveText('Results open when the organiser closes the poll.');
  await expect(page.getByRole('link', { name: 'Back to the ballot' })).toHaveAttribute('href', `/p/${ID}`);
  expect(served.seen).toEqual(expect.arrayContaining([api.poll(ID), api.results(ID)]));
  // Nothing about the options is drawn or implied.
  await expect(page.locator('.bar, .bar__fill, table, [role=progressbar], progress, meter')).toHaveCount(0);
  const text = await page.locator('main').innerText();
  for (const name of OPTS) expect(text).not.toContain(name);
  const html = await page.locator('main').innerHTML();
  expect(html).not.toMatch(/data-bar|bar__/);

  // A closed poll in organiser mode says so.
  served.use({ results: makeResults('closed', { ballot_count: 4, roll_size: 9 }) });
  await page.reload();
  await expect(page.locator('[data-rule]')).toHaveText('The poll is closed. The organiser has not opened the results yet.');

  // A dated rule is shown in the viewer's locale and zone.
  served.use({ def: makePollDef({ unseal: 'auto', closes: '2026-12-04T18:00Z' }), results: makeResults('open') });
  await page.reload();
  await expect(page.locator('[data-rule]')).toHaveText('Results open on 4 December at 18:00.');
});

test('3.e an unsealed single choice poll states the winner in a sentence and draws ordered bars', async ({ page }) => {
  await serve(page, { results: unsealed(defOf(), single(0, 0, 0, 1, 2, 2), 8) });
  await page.goto(URL);
  await expect(page.locator('[data-sentence]').first()).toHaveText('Noodles wins with 3 of 6 ballots.');
  await expect(page.locator('[data-question="0"] .bar__label')).toHaveText(['Noodles', 'Pizza', 'Tacos']);
  // The winner is marked in words, once.
  await expect(page.locator('.chip', { hasText: 'most votes' })).toHaveCount(1);
  await expect(page.locator('.bar[data-winner="true"] .chip')).toHaveText('most votes');
  await expect(page.locator('[data-question="0"] .bar__figures').first()).toContainText('3 of 6');
  await expect(page.locator('[data-question="0"] .bar__figures').first()).toContainText('50%');
  await expect(page.locator('[data-bars]')).toHaveAttribute('aria-hidden', 'true');
  await expect(page).toHaveTitle('Where shall we eat? · Isoloir');
  await expect(page.locator('[data-turnout]')).toContainText('6 ballots from 8 people on the roll.');
});

test('3.e bar widths are proportional to counts', async ({ page }) => {
  const counts = [12, 6, 3, 0];
  const def = defOf(['One', 'Two', 'Three', 'Four']);
  await serve(page, { def, results: unsealed(def, single(...counts.flatMap((c, i) => Array<number>(c).fill(i))), 30) });
  await page.goto(URL);
  await expect(page.locator('[data-question="0"] .bar')).toHaveCount(4);
  await expect
    .poll(async () => {
      const boxes = await barBoxes(page);
      return boxes.every((b, i) => Math.abs(b.ratio - counts[i]! / 21) <= 0.02);
    })
    .toBe(true);
  const boxes = await barBoxes(page);
  expect(boxes.map((b) => b.label)).toEqual(['One', 'Two', 'Three', 'Four']);
  expect(boxes[3]!.ratio).toBeLessThan(0.02);
});

test('3.e the accessible table carries the same numbers as the bars', async ({ page }) => {
  const def = defOf();
  await serve(page, { def, results: unsealed(def, single(0, 0, 0, 0, 1, 1, 2), 10) });
  await page.goto(URL);
  await expect(page.locator('[data-bars]')).toHaveAttribute('aria-hidden', 'true');
  const table = page.locator('[data-question="0"] table');
  await expect(table.locator('caption')).toHaveText('Results for Where shall we eat?');
  await expect(table.locator('thead th')).toHaveText(['Option', 'Ballots', 'Percent', 'Result']);
  const fromTable = await table.locator('tbody tr').evaluateAll((rows) =>
    rows.map((r) => [r.querySelector('th')!.textContent, r.children[1]!.textContent, r.children[2]!.textContent]),
  );
  const fromBars = await page.locator('[data-question="0"] .bar').evaluateAll((bars) =>
    bars.map((b) => {
      const figures = b.querySelectorAll('.bar__figures > span');
      const count = figures[figures.length - 2]!.textContent!.split(' of ')[0];
      return [b.querySelector('.bar__label')!.textContent, count, figures[figures.length - 1]!.textContent];
    }),
  );
  expect(fromTable).toEqual([
    ['Noodles', '4', '57%'],
    ['Tacos', '2', '29%'],
    ['Pizza', '1', '14%'],
  ]);
  expect(fromBars).toEqual(fromTable);
  const sum = fromTable.reduce((a, r) => a + parseInt(r[2]!, 10), 0);
  expect(sum).toBe(100);
});

test('3.e a tie names every tied option and marks none as the single winner', async ({ page }) => {
  const def = defOf();
  await serve(page, { def, results: unsealed(def, single(0, 0, 1, 1, 2), 6) });
  await page.goto(URL);
  await expect(page.locator('[data-sentence]').first()).toHaveText('Noodles and Tacos tie with 2 ballots each.');
  await expect(page.locator('.chip', { hasText: 'most votes' })).toHaveCount(0);
  await expect(page.locator('.bar[data-winner="true"]')).toHaveCount(0);
  await expect(page.locator('.chip', { hasText: 'tied' })).toHaveCount(2);
  await expect(page.locator('[data-question="0"] table tbody tr').nth(0)).toContainText('tied');
});

test('3.e a ranked poll steps through its rounds', async ({ page }) => {
  const def = makePollDef({ questions: [{ kind: 'ranked', prompt: 'Rank the venues', options: ['Option A', 'Option B', 'Option C'] }] });
  const ballots: Answer[][] = [
    ...Array<Answer[]>(4).fill([[0, 1, 2]]),
    ...Array<Answer[]>(3).fill([[1, 2, 0]]),
    ...Array<Answer[]>(2).fill([[2, 1, 0]]),
    [[2]],
  ];
  await serve(page, { def, results: unsealed(def, ballots, 12) });
  await page.goto(URL);
  await expect(page.locator('[data-sentence]').first()).toHaveText('Option B wins in round 2 with 5 of 9 continuing ballots.');
  await expect(page.locator('[data-question="0"] .bar__label').first()).toHaveText('Option B');
  const stepper = page.getByRole('list', { name: 'Rounds' });
  await expect(stepper.getByRole('button')).toHaveText(['Round 1', 'Round 2']);
  await expect(stepper.getByRole('button', { name: 'Round 2' })).toHaveAttribute('aria-current', 'step');
  await expect(page.locator('[data-round-exhausted]')).toHaveText('1 ballot is exhausted and no longer counted.');
  await expect(page.locator('[data-round-eliminated]')).toHaveText('Nobody is eliminated. The count ends here.');
  await stepper.getByRole('button', { name: 'Round 1' }).click();
  await expect(stepper.getByRole('button', { name: 'Round 1' })).toHaveAttribute('aria-current', 'step');
  await expect(page.locator('[data-round-eliminated]')).toHaveText('Option C is eliminated.');
  await expect(page.locator('[data-round-exhausted]')).toHaveText('0 ballots are exhausted and no longer counted.');
  await expect(page.locator('.results__round-counts li')).toHaveText(['Option A4', 'Option B3', 'Option C3']);
  // Round 2 shows the transferred count and the eliminated option.
  await stepper.getByRole('button', { name: 'Round 2' }).click();
  await expect(page.locator('.results__round-counts li')).toHaveText(['Option A4', 'Option B5', 'Option Celiminated']);
});

test('3.e a multi question poll shows every question in order', async ({ page }) => {
  const def = makePollDef({
    questions: [
      { kind: 'single', prompt: 'First question here', options: ['Yes', 'No'] },
      { kind: 'multi', prompt: 'Second question here', options: ['Red', 'Green', 'Blue'], max_picks: 2 },
      { kind: 'ranked', prompt: 'Third question here', options: ['Alpha', 'Beta'] },
    ],
  });
  const ballots: Answer[][] = [
    [0, [0, 1], [0, 1]],
    [0, [1, 2], [1, 0]],
    [1, [1], [0]],
  ];
  await serve(page, { def, results: unsealed(def, ballots, 4) });
  await page.goto(URL);
  await expect(page.locator('h1')).toHaveText('First question here');
  await expect(page.locator('[data-question]')).toHaveCount(3);
  await expect(page.locator('[data-question] .results__qlabel')).toHaveText(['Question 1 of 3', 'Question 2 of 3', 'Question 3 of 3']);
  await expect(page.locator('[data-prompt]')).toHaveText(['Second question here', 'Third question here']);
  await expect(page.locator('[data-question="1"] .bar__label')).toHaveText(['Green', 'Red', 'Blue']);
  // Multi choice percentages are shares of the counted ballots, so they may add up to more than 100.
  await expect(page.locator('[data-question="1"] table tbody tr').nth(0)).toContainText('100%');
  await expect(page.locator('[data-question="2"] [data-rounds]')).toHaveCount(1);
  await expect(page.locator('[data-question="0"] [data-rounds]')).toHaveCount(0);
  const order = await page.locator('main').evaluate((m) => [...m.querySelectorAll('[data-question]')].map((e) => (e as HTMLElement).dataset.question));
  expect(order).toEqual(['0', '1', '2']);
});

test('3.e the verified block shows key id, log size and head and links to recount and bundle', async ({ page }) => {
  const def = defOf();
  const results = unsealed(def, single(0, 1, 0), 5);
  results.checkpoint = makeCheckpoint({ poll_id: ID, size: 1234, head: 'ab'.repeat(32), key_id: 'f00dfeedcafe1234', at: '2026-03-04T17Z' });
  await serve(page, { def, results });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => ((window as unknown as Record<string, unknown>).__copied = t) }, configurable: true });
  });
  await page.goto(URL);
  const block = page.locator('[data-verified]');
  await expect(block.locator('.label').first()).toHaveText('signed result');
  await expect(block).toContainText('f00dfeedcafe1234');
  await expect(block.locator('[data-log-length]')).toHaveText('1,234 entries');
  await expect(block).toContainText('ab'.repeat(32));
  await expect(block.locator('time')).toHaveAttribute('datetime', '2026-03-04T17Z');
  await expect(block.locator('time')).toContainText('4 March 2026');
  await expect(block.getByRole('link', { name: 'Recount in this browser' })).toHaveAttribute('href', `/p/${ID}/verify?recount=1`);
  const download = block.getByRole('link', { name: 'Download everything' });
  await expect(download).toHaveAttribute('href', api.bundle(ID));
  await expect(download).toHaveAttribute('download', `sealed-${ID}.json`);
  await block.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Link copied' })).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__copied)).toBe(new globalThis.URL(URL, page.url()).href);
});

test('3.e share uses navigator.share when present and copies the link otherwise', async ({ page }) => {
  const def = defOf();
  await serve(page, { def, results: unsealed(def, single(0, 1, 0), 5) });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => (w.__copied = t) }, configurable: true });
    Object.defineProperty(navigator, 'share', { value: async (d: unknown) => (w.__shared = d), configurable: true });
  });
  await page.goto(URL);
  await page.getByRole('button', { name: 'Share results' }).click();
  const shared = (await page.evaluate(() => (window as unknown as Record<string, unknown>).__shared)) as { title: string; url: string };
  expect(shared.title).toBe('Where shall we eat?');
  expect(shared.url).toBe(new globalThis.URL(URL, page.url()).href);

  await page.evaluate(() => Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }));
  await page.getByRole('button', { name: 'Share results' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Link copied' })).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__copied)).toBe(shared.url);
});

test('3.e live mode updates the count after a state event without a reload', async ({ page }) => {
  const def = defOf();
  let ballots = single(0, 0, 1);
  const { seen } = await serve(page, { def, results: () => unsealed(def, ballots, 20) });
  await fakeEventSource(page);
  await page.goto(URL);
  await expect(page.locator('[data-sentence]').first()).toHaveText('Noodles wins with 2 of 3 ballots.');
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__marker = 'still here'));
  const before = seen.filter((p) => p === api.results(ID)).length;

  ballots = single(0, 0, 1, 1, 1, 1, 2);
  await page.evaluate(() => {
    const emit = (window as unknown as { __emit: (d: unknown) => void }).__emit;
    for (let i = 0; i < 5; i++) emit({ status: 'unsealed', roll_size: 20, ballot_count: 7 });
  });
  await expect(page.locator('[data-sentence]').first()).toHaveText('Tacos wins with 4 of 7 ballots.');
  await expect(page.locator('[data-question="0"] .bar__label').first()).toHaveText('Tacos');
  await expect(page.locator('[data-live]')).toHaveText('7 ballots');
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__marker)).toBe('still here');
  // Five events in a burst cost one read.
  expect(seen.filter((p) => p === api.results(ID)).length - before).toBe(1);
  await expect
    .poll(async () => {
      const boxes = await barBoxes(page);
      return Math.abs(boxes[0]!.ratio - 4 / 7) <= 0.02;
    })
    .toBe(true);
});

test('3.e a sealed poll count updates after a state event and is announced politely', async ({ page }) => {
  let n = 3;
  await serve(page, { results: () => makeResults('open', { ballot_count: n, roll_size: 9 }) });
  await fakeEventSource(page);
  await page.goto(URL);
  await expect(page.locator('.stat__value')).toHaveText('3');
  await expect(page.locator('[data-live]')).toHaveAttribute('aria-live', 'polite');
  n = 4;
  await page.evaluate(() => (window as unknown as { __emit: (d: unknown) => void }).__emit({ status: 'open', roll_size: 9, ballot_count: 4 }));
  await expect(page.locator('.stat__value')).toHaveText('4');
  await expect(page.locator('[data-live]')).toHaveText('4 ballots');
  await expect(page.locator('.bar')).toHaveCount(0);
});

test('3.e spoiled ballots and turnout are stated in words', async ({ page }) => {
  const def = defOf();
  const ballots: (Answer[] | null)[] = [...single(0, 0, 1, 2, 2, 1, 0, 0, 1, 2, 0), null];
  const served = await serve(page, { def, results: unsealed(def, ballots, 15) });
  await page.goto(URL);
  await expect(page.locator('[data-turnout]')).toContainText('12 ballots from 15 people on the roll.');
  await expect(page.locator('[data-turnout]')).toContainText('1 ballot could not be read.');

  served.use({ def, results: unsealed(def, single(0, 1), 2) });
  await page.reload();
  await expect(page.locator('[data-turnout]')).toHaveText('2 ballots from 2 people on the roll.');
  await expect(page.locator('[data-turnout]')).not.toContainText('could not be read');
});

test.describe('error pages', () => {
  // A 404 and a dropped connection are what these tests provoke on purpose.
  test.use({ consoleErrorAllow: [/status of 404|ERR_INTERNET_DISCONNECTED/] });
test('3.e not found and offline have their own messages and a way forward', async ({ page }) => {
  await mockApi(page, {
    'GET /.well-known/sealed-key.json': { json: { key_id: '0123456789abcdef', pk: FAKE_KEY, alg: 'ed25519' } },
    'GET /api/polls/:id': { status: 404, json: { error: { code: 'not_found', message: 'No such poll.' } } },
    'GET /api/polls/:id/results': { status: 404, json: { error: { code: 'not_found', message: 'No such poll.' } } },
  });
  await page.goto(URL);
  await expect(page.getByRole('heading', { name: 'This poll does not exist' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start a poll' })).toHaveAttribute('href', '/new');
  await expect(page.getByText('You are offline')).toHaveCount(0);

  await page.unroute('**/api/**');
  const def = defOf();
  await serve(page, { def, results: unsealed(def, single(0, 1, 0), 3) });
  let offline = true;
  await page.route('**/api/**', (route) => (offline ? route.abort('internetdisconnected') : route.fallback()));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'You are offline' })).toBeVisible();
  await expect(page.getByText('This poll does not exist')).toHaveCount(0);
  offline = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('[data-sentence]').first()).toHaveText('Noodles wins with 2 of 3 ballots.');
});
});

test('3.e results page has no axe violations in sealed and unsealed states, light and dark', async ({ page }) => {
  const def = makePollDef({
    questions: [
      { kind: 'single', prompt: 'Where shall we eat?', options: OPTS },
      { kind: 'ranked', prompt: 'Rank the desserts', options: ['Cake', 'Pie', 'Ice cream'] },
    ],
  });
  const ballots: Answer[][] = [
    [0, [0, 1, 2]],
    [0, [1, 2, 0]],
    [1, [2, 1, 0]],
    [2, [2, 0, 1]],
  ];
  const served = await serve(page, { def, results: makeResults('open') });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const state of ['sealed', 'unsealed'] as const) {
      served.use({ def, results: state === 'sealed' ? makeResults('open', { ballot_count: 4, roll_size: 6 }) : unsealed(def, ballots, 6) });
      await page.goto(URL);
      await expect(page.locator(state === 'sealed' ? '[data-state="sealed"]' : '[data-state="unsealed"]')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const result = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), `${state} ${scheme}`).toEqual([]);
    }
  }
});

test('3.e no layout shift between skeleton and results', async ({ page }) => {
  const def = makePollDef({
    questions: [
      { kind: 'single', prompt: 'Where shall we eat?', options: OPTS },
      { kind: 'ranked', prompt: 'Rank the desserts', options: ['Cake', 'Pie', 'Ice cream'] },
    ],
  });
  const ballots: Answer[][] = [
    [0, [0, 1, 2]],
    [0, [1, 2, 0]],
    [1, [2, 1, 0]],
  ];
  await page.addInitScript(() => {
    const w = window as unknown as { __cls: number };
    w.__cls = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) w.__cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const served = await serve(page, { def, results: makeResults('open') });
  for (const state of ['unsealed', 'sealed'] as const) {
    served.use({ def, delayMs: 600, results: state === 'sealed' ? makeResults('open', { ballot_count: 4, roll_size: 6 }) : unsealed(def, ballots, 6) });
    await page.goto(URL);
    await expect(page.locator('[data-state="loading"]')).toBeVisible();
    // Shifts before the skeleton exists belong to the shell and the route chunk, not to this page.
    const baseline = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
    await expect(page.locator(`[data-state="${state}"]`)).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(800);
    const cls = (await page.evaluate(() => (window as unknown as { __cls: number }).__cls)) - baseline;
    expect(cls, `${state} cumulative layout shift`).toBeLessThan(0.05);
  }
});

test('3.e nothing overflows at 320 px with 20 options of 120 characters', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const options = Array.from({ length: 20 }, (_, i) =>
    i % 2 === 0 ? `Option ${i} ${'wordy text '.repeat(12)}`.slice(0, 120).trim() : `${i}`.padEnd(120, 'x'),
  );
  expect(options.every((o) => o.length <= 120)).toBe(true);
  const def = defOf(options, 'Q'.padEnd(200, 'q'));
  const picks = options.flatMap((_, i) => Array<number>(i + 1).fill(i));
  const served = await serve(page, { def, results: makeResults('open') });
  for (const state of ['unsealed', 'sealed'] as const) {
    served.use({ def, results: state === 'sealed' ? makeResults('open', { ballot_count: 210, roll_size: 300 }) : unsealed(def, single(...picks), 300) });
    await page.goto(URL);
    await expect(page.locator(`[data-state="${state}"]`)).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const overflow = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const wide = [...document.querySelectorAll('main *')]
        .filter((e) => !e.closest('.sr-only'))
        .filter((e) => e.getBoundingClientRect().right > width + 0.5 || e.getBoundingClientRect().left < -0.5)
        .map((e) => `${e.tagName}.${(e as HTMLElement).className}`);
      return { scroll: document.documentElement.scrollWidth, width, wide };
    });
    expect(overflow.scroll, state).toBeLessThanOrEqual(overflow.width);
    expect(overflow.wide, state).toEqual([]);
    if (state === 'unsealed') await expect(page.locator('[data-question="0"] .bar')).toHaveCount(20);
  }
});
