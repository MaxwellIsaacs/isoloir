import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GetPollResponse, keyIdOf, toB64u } from '@sealed/protocol/core';
import type { Bundle, Checkpoint, LogEntry, Receipt } from '@sealed/protocol/core';
import { newServerKey } from '@sealed/protocol/crypto';
import { makeReceipt, signCheckpoint } from '@sealed/protocol/log';
import { makePoll } from '@sealed/protocol/testing';
import type { Page } from '@playwright/test';
import { expect, mockApi, test } from './fixtures.js';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const FIXTURES = resolve(import.meta.dirname, '../fixtures/bundles');

function load(name: string): { text: string; bundle: Bundle } {
  const text = readFileSync(resolve(FIXTURES, `${name}.json`), 'utf8');
  return { text, bundle: JSON.parse(text) as Bundle };
}

interface Boot {
  /** Entries the mock serves, if different from the bundle. */
  entries?: LogEntry[];
  /** Latest checkpoint the entries endpoint answers with. */
  latest?: Checkpoint;
  /** Server key the well-known endpoint answers with. */
  key?: { key_id: string; pk: string };
  ballotCount?: number;
  receipt?: Receipt;
}

async function boot(page: Page, fixture: string, o: Boot = {}) {
  const { text, bundle } = load(fixture);
  const id = bundle.poll_id;
  const key = o.key ?? bundle.server_key;
  const entries = o.entries ?? bundle.entries;
  const latest = o.latest ?? bundle.checkpoint;
  const poll = bundle.entries[0] as Extract<LogEntry, { type: 'poll' }>;
  const paths: string[] = [];
  await mockApi(page, {
    'GET /.well-known/sealed-key.json': { json: { key_id: key.key_id, pk: key.pk, alg: 'ed25519' } },
    'GET /api/polls/:id/bundle': (req) => {
      paths.push(req.url.pathname);
      return { body: text };
    },
    'GET /api/polls/:id/entries': (req) => {
      paths.push(req.url.pathname);
      const from = Number(req.url.searchParams.get('from') ?? 0);
      const limit = Number(req.url.searchParams.get('limit') ?? 100);
      return { json: { entries: entries.slice(from, from + limit), checkpoint: latest } };
    },
    'GET /api/polls/:id': () => ({
      json: GetPollResponse.parse(
        makePoll({ poll_id: id, def: poll.body.def, ballot_count: o.ballotCount ?? bundle.entries.filter((e) => e.type === 'ballot').length, roll_size: 5 }),
      ),
    }),
  });
  if (o.receipt) {
    const r = o.receipt;
    await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [`sealed/v1/${id}/receipts`, JSON.stringify([r])]);
  }
  return { id, bundle, paths };
}

const ballotReceipt = (bundle: Bundle, seq = 5): Receipt => makeReceipt(bundle.entries[seq]!, bundle.checkpoint);

async function recountAndWait(page: Page, headline: string | RegExp) {
  await page.getByRole('button', { name: 'Recount in this browser' }).click();
  await expect(page.locator('[data-phase="finished"]')).toBeVisible({ timeout: 110000 });
  await expect(page.locator('[data-phase="finished"]')).toContainText(headline);
}

test.describe('verify page', () => {
  test.setTimeout(150000);

  test('5.f REAL an honest bundle recounts in the browser and matches the signed result', async ({ page }) => {
    const { id, bundle } = await boot(page, 'single-5');
    await page.goto(`/p/${id}/verify`);
    await recountAndWait(page, 'Recount matches the signed result.');
    await expect(page.locator('[data-phase="finished"]')).toContainText(/Downloaded \d/);
    const steps = page.locator('[data-steps] [data-step]');
    await expect(steps).toHaveCount(12);
    for (const s of await steps.all()) await expect(s).toHaveAttribute('data-state', 'done');
    const tally = (bundle.entries.find((e) => e.type === 'tally') as Extract<LogEntry, { type: 'tally' }>).body;
    const recounted = await page.locator('[data-counts] [data-recounted]').allTextContents();
    const published = await page.locator('[data-counts] [data-published]').allTextContents();
    expect(recounted.map(Number)).toEqual(tally.questions[0]!.counts);
    expect(published).toEqual(recounted);
  });

  test('5.f REAL a bundle with a swapped proof fails at the proofs step in plain words', async ({ page }) => {
    const { id } = await boot(page, 'bad-proof');
    await page.goto(`/p/${id}/verify`);
    await recountAndWait(page, 'Recount failed at: Every ballot came from someone on the roll.');
    await expect(page.locator('[data-failure-detail]')).toHaveText(/seq \d+: the proof does not verify/);
    await expect(page.locator('[data-step="proofs"]')).toHaveAttribute('data-state', 'failed');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download everything' }).click();
    expect((await download).suggestedFilename()).toBe(`sealed-${id}.json`);
  });

  test('5.f a bundle with a changed tally fails at the tally step', async ({ page }) => {
    const { id } = await boot(page, 'bad-tally');
    await page.goto(`/p/${id}/verify`);
    await recountAndWait(page, 'Recount failed at: The count matches the signed result.');
    await expect(page.locator('[data-failure-detail]')).toContainText('differs');
    await expect(page.locator('[data-step="proofs"]')).toHaveAttribute('data-state', 'done');
  });

  test('5.f a broken chain fails before any proof is checked', async ({ page }) => {
    const { id } = await boot(page, 'bad-chain');
    await page.goto(`/p/${id}/verify`);
    await recountAndWait(page, 'Recount failed at: No entry in the log was changed or removed.');
    await expect(page.locator('[data-step="proofs"]')).toHaveAttribute('data-state', 'pending');
    await expect(page.locator('[data-proof-count]')).toHaveCount(0);
  });

  test('5.f a sealed bundle says results are not open yet', async ({ page }) => {
    const { id } = await boot(page, 'sealed-2');
    await page.goto(`/p/${id}/verify`);
    await recountAndWait(page, 'Everything checks out. Results are not open yet.');
    await expect(page.locator('[data-counts]')).toHaveCount(0);
    await expect(page.getByText('Recount failed')).toHaveCount(0);
  });

  test('5.f progress counts proofs and the page stays responsive during the recount', async ({ page }) => {
    const { id } = await boot(page, 'single-5');
    await page.addInitScript(() => {
      const w = window as unknown as { __gaps: number; __texts: string[] };
      w.__gaps = 0;
      w.__texts = [];
      let last = performance.now();
      const tick = (now: number) => {
        w.__gaps = Math.max(w.__gaps, now - last);
        last = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      new MutationObserver(() => {
        const t = document.querySelector('[data-proof-count]')?.textContent;
        if (t && w.__texts[w.__texts.length - 1] !== t) w.__texts.push(t);
        const e = document.querySelector('[data-estimate]')?.textContent;
        if (e) w.__texts.push(`estimate: ${e}`);
      }).observe(document, { subtree: true, childList: true, characterData: true });
    });
    await page.goto(`/p/${id}/verify?recount=1`);
    await expect(page.locator('[data-phase="finished"]')).toBeVisible({ timeout: 110000 });
    const { gaps, texts } = await page.evaluate(() => {
      const w = window as unknown as { __gaps: number; __texts: string[] };
      return { gaps: w.__gaps, texts: w.__texts };
    });
    const counts = texts.filter((t) => /proofs checked/.test(t));
    expect(counts.length).toBeGreaterThanOrEqual(2);
    expect(counts).toContain('1 of 5 proofs checked');
    expect(counts).toContain('5 of 5 proofs checked');
    expect(texts.some((t) => /^estimate: Estimating/.test(t))).toBe(true);
    expect(texts.join('\n')).not.toMatch(/NaN|-\d+ second/);
    expect(gaps).toBeLessThan(1500);
  });

  test('5.f stop cancels the recount', async ({ page }) => {
    const { id } = await boot(page, 'single-5');
    await page.goto(`/p/${id}/verify`);
    await page.getByRole('button', { name: 'Recount in this browser' }).click();
    await expect(page.locator('[data-phase="running"]')).toBeVisible();
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByText('The recount was stopped.')).toBeVisible();
    await expect(page.locator('[data-phase="running"]')).toHaveCount(0);
    await page.waitForTimeout(1500);
    await expect(page.locator('[data-phase="finished"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Start again' })).toBeVisible();
  });

  test('5.f a stored receipt is confirmed with its position', async ({ page }) => {
    const { id, bundle } = await boot(page, 'single-5', { receipt: undefined });
    const receipt = ballotReceipt(bundle);
    await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [`sealed/v1/${id}/receipts`, JSON.stringify([receipt])]);
    await page.goto(`/p/${id}/verify`);
    await expect(page.locator('[data-receipt]')).toContainText('Your ballot is in the log, at position 6 of 14.');
    await expect(page.locator('[data-receipt]').locator('code')).toContainText(receipt.hash);
    await expect(page.locator('[data-receipt-state="failed"]')).toHaveCount(0);
  });

  test('5.f each receipt failure has its own message', async ({ page }) => {
    const { bundle } = load('single-5');
    const id = bundle.poll_id;
    const keep = 'Keep this page open and tell the organiser. Your receipt is the evidence.';
    const other = newServerKey();
    const otherKey = { key_id: keyIdOf(other.pk), pk: toB64u(other.pk) };
    const sign = (size: number) => signCheckpoint(other.sk, otherKey.key_id, id, size, bundle.entries[size - 1]!.hash, new Date());
    const cases: { name: string; message: string; boot: Boot }[] = [
      {
        name: 'entry_changed',
        message: 'The entry at your position has changed.',
        boot: {
          receipt: ballotReceipt(bundle),
          entries: bundle.entries.map((e) => (e.seq === 5 && e.type === 'ballot' ? { ...e, body: { ...e.body, ct: `A${e.body.ct.slice(1)}` } } : e)) as LogEntry[],
        },
      },
      { name: 'entry_missing', message: 'The log no longer contains your ballot.', boot: { receipt: ballotReceipt(bundle), entries: bundle.entries.slice(0, 5) } },
      {
        name: 'log_shrank',
        message: 'The log is shorter than when you voted.',
        boot: {
          key: otherKey,
          receipt: makeReceipt(bundle.entries[5]!, sign(14)),
          entries: bundle.entries.slice(0, 10),
          latest: sign(10),
        },
      },
      { name: 'bad_signature', message: "The signature on the log is not from this server's key.", boot: { receipt: ballotReceipt(bundle), key: otherKey } },
    ];
    for (const c of cases) {
      await test.step(c.name, async () => {
        const p = await page.context().newPage();
        await boot(p, 'single-5', c.boot);
        await p.goto(`/p/${id}/verify`);
        const failed = p.locator('[data-receipt-state="failed"]');
        await expect(failed).toContainText(c.message);
        await expect(failed).toContainText(keep);
        await expect(failed.getByRole('alert')).toBeVisible();
        const download = p.waitForEvent('download');
        await p.getByRole('button', { name: 'Download receipt' }).click();
        expect((await download).suggestedFilename()).toBe(`sealed-receipt-${id}.json`);
        await p.close();
      });
    }
  });

  test('5.f a pasted receipt is checked', async ({ page }) => {
    const { id, bundle } = await boot(page, 'single-5');
    await page.goto(`/p/${id}/verify`);
    await expect(page.getByText('No receipt for this poll in this browser.')).toBeVisible();
    await page.getByLabel('Paste a receipt').fill('not json');
    await page.getByRole('button', { name: 'Check this receipt' }).click();
    await expect(page.getByText('That text is not a receipt.')).toBeVisible();
    const wrong = { ...ballotReceipt(bundle), poll_id: 'zzzzzzzzzzzzzzzz' };
    await page.getByLabel('Paste a receipt').fill(JSON.stringify(wrong));
    await page.getByRole('button', { name: 'Check this receipt' }).click();
    await expect(page.getByText('That receipt is for a different poll.')).toBeVisible();
    await page.getByLabel('Paste a receipt').fill(JSON.stringify(ballotReceipt(bundle, 7)));
    await page.getByRole('button', { name: 'Check this receipt' }).click();
    await expect(page.locator('[data-receipt]')).toContainText('Your ballot is in the log, at position 8 of 14.');
  });

  test('5.f a poll over 500 ballots says how long it takes and offers the command line', async ({ page }) => {
    const { id } = await boot(page, 'single-5', { ballotCount: 800 });
    await page.goto(`/p/${id}/verify`);
    await expect(page.locator('[data-recount]')).toContainText(/800 ballots will take roughly \d+ minutes on this device\./);
    await expect(page.getByLabel('Command')).toHaveValue(/sealed-recount|recount\/dist\/cli\.js/);
    await expect(page.getByRole('button', { name: 'Recount in this browser' })).toBeVisible();
  });

  test('5.f recount makes zero third party requests', async ({ page, context, baseURL }) => {
    const urls: string[] = [];
    context.on('request', (r) => urls.push(r.url()));
    const { id } = await boot(page, 'single-5');
    await page.goto(`/p/${id}/verify`);
    await recountAndWait(page, 'Recount matches the signed result.');
    const origin = new URL(baseURL!).origin;
    const foreign = urls.filter((u) => !u.startsWith('data:') && !u.startsWith('blob:') && new URL(u).origin !== origin);
    expect(foreign).toEqual([]);
    expect(urls.some((u) => u.includes('/crs/'))).toBe(true);
  });

  test('5.f verify page has no axe violations in idle, running, passed and failed states', async ({ page }) => {
    const scan = async (label: string) => {
      const r = await new AxeBuilder({ page: page as never }).withTags(TAGS).analyze();
      expect(r.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    };
    const { id } = await boot(page, 'single-5', { receipt: undefined });
    await page.goto(`/p/${id}/verify`);
    await expect(page.getByText('No receipt for this poll in this browser.')).toBeVisible();
    await scan('idle');
    await page.getByRole('button', { name: 'Recount in this browser' }).click();
    await expect(page.locator('[data-phase="running"]')).toBeVisible();
    await scan('running');
    await expect(page.locator('[data-phase="finished"]')).toBeVisible({ timeout: 110000 });
    await scan('passed');
    const p2 = await page.context().newPage();
    const failed = await boot(p2, 'bad-chain');
    await p2.goto(`/p/${failed.id}/verify`);
    await p2.getByRole('button', { name: 'Recount in this browser' }).click();
    await expect(p2.locator('[data-phase="finished"]')).toBeVisible({ timeout: 110000 });
    const r = await new AxeBuilder({ page: p2 as never }).withTags(TAGS).analyze();
    expect(r.violations.map((v) => `failed: ${v.id}`)).toEqual([]);
  });
});
