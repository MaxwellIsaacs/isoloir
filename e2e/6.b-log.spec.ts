import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { pollIdDigest, type Checkpoint } from '@sealed/protocol/core';
import { newServerKey } from '@sealed/protocol/crypto';
import { SERVER_LOG_ID, signCheckpoint } from '@sealed/protocol/log';
import { expect } from './fixtures.js';
import { createPoll, joinPoll, serverKey, test } from './6.b-helpers.js';

const verified = (page: Page) => page.getByTestId('chain-verified');

test('6.b the server key shown equals the well known key', async ({ page, logServer }) => {
  await createPoll(logServer.origin);
  const key = await serverKey(logServer.origin);
  await page.goto('/log');
  await expect(page.getByRole('heading', { level: 1, name: 'The log' })).toBeVisible();
  const shown = page.getByTestId('server-pk').locator('code');
  await expect(shown).toHaveAttribute('title', key.pk);
  await expect(page.getByText(key.key_id).first()).toBeAttached();
  await expect(page.getByText('Pin this key')).toBeVisible();
  await expect(page.getByText('--key').first()).toBeVisible();
  await expect(page.getByRole('link', { name: /Isoloir does not protect/ })).toHaveAttribute('href', '/honest');
});

test('6.b creating a poll adds a head entry that appears after refresh', async ({ page, logServer }) => {
  await createPoll(logServer.origin);
  await page.goto('/log');
  await expect(verified(page)).toBeVisible();
  const before = await page.locator('.log__table tbody tr').count();
  expect(before).toBeGreaterThan(0);
  await createPoll(logServer.origin);
  await page.reload();
  await expect(verified(page)).toBeVisible();
  await expect(page.locator('.log__table tbody tr')).toHaveCount(before + 1);
});

test('6.b the page verifies the chain in the browser and says so', async ({ page, logServer }) => {
  await createPoll(logServer.origin);
  await page.goto('/log');
  await expect(verified(page)).toContainText('Chain verified in this browser');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

async function three(origin: string) {
  for (let i = 0; i < 3; i++) await createPoll(origin);
}

test('6.b a tampered log response is flagged with the bad position', async ({ page, logServer }) => {
  await three(logServer.origin);
  await page.route('**/api/log?*', async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as { entries: { body: { size: number } }[] };
    json.entries[1]!.body.size += 1;
    await route.fulfill({ response: res, json });
  });
  await page.goto('/log');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('The chain breaks at position 1');
  await expect(verified(page)).toHaveCount(0);
});

test('6.b a checkpoint signed by another key is flagged', async ({ page, logServer }) => {
  await three(logServer.origin);
  const other = newServerKey();
  await page.route('**/api/log?*', async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as { checkpoint: Checkpoint };
    const keyId = (await import('@sealed/protocol/core')).keyIdOf(other.pk);
    json.checkpoint = signCheckpoint(other.sk, keyId, SERVER_LOG_ID, json.checkpoint.size, json.checkpoint.head, new Date());
    await route.fulfill({ response: res, json });
  });
  await page.goto('/log');
  await expect(page.getByRole('alert')).toContainText('not signed by the server key');
  await expect(verified(page)).toHaveCount(0);
});

test('6.b find my poll highlights the right head and sends no request containing the poll id', async ({ page, logServer }) => {
  await createPoll(logServer.origin);
  const mine = await createPoll(logServer.origin);
  await createPoll(logServer.origin);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(`${r.url()} ${r.postData() ?? ''}`));
  await page.goto('/log');
  await expect(verified(page)).toBeVisible();
  await page.getByLabel('Poll link or id').fill(`${logServer.origin}/p/${mine}#secret`);
  await expect(page.getByTestId('find-count')).toContainText('1 head matches');
  const rows = page.locator('.log__table tbody tr[data-match="true"]');
  await expect(rows).toHaveCount(1);
  const title = await rows.locator('code').first().getAttribute('title');
  expect(title).toBe(pollIdDigest(mine));
  await expect(rows).toContainText('Your poll');
  expect(requests.filter((r) => r.includes(mine))).toEqual([]);
});

test('6.b a pasted receipt from a real join is confirmed', async ({ page, logServer }) => {
  const id = await createPoll(logServer.origin);
  const joined = await joinPoll(logServer.origin, id);
  await createPoll(logServer.origin);
  await joinPoll(logServer.origin, id);
  await page.goto('/log');
  await expect(verified(page)).toBeVisible();
  const box = page.getByLabel('Receipt', { exact: true });
  await box.fill(JSON.stringify(joined.receipt));
  await page.getByRole('button', { name: 'Check receipt' }).click();
  await expect(page.getByTestId('receipt-outcome')).toContainText('The receipt is confirmed');
  const changed = { ...joined.receipt, hash: '0'.repeat(64) };
  await box.fill(JSON.stringify(changed));
  await page.getByRole('button', { name: 'Check receipt' }).click();
  await expect(page.getByTestId('receipt-outcome')).toContainText('The receipt does not check out');
  await box.fill('not json');
  await page.getByRole('button', { name: 'Check receipt' }).click();
  await expect(page.getByTestId('receipt-outcome')).toContainText('not a receipt');
});

test('6.b the log page shows no poll id and no question text', async ({ page, logServer }) => {
  const id = await createPoll(logServer.origin);
  await joinPoll(logServer.origin, id);
  await page.goto('/log');
  await expect(verified(page)).toBeVisible();
  const html = await page.locator('main').innerHTML();
  expect(html).not.toContain(id);
  expect(html).not.toContain('Where shall we eat?');
  expect(html).toContain(pollIdDigest(id).slice(0, 8));
  await expect(page.getByText('Polls are unlisted. The log shows fingerprints only.')).toBeVisible();
});

test('6.b log page has no axe violations, light and dark', async ({ page, logServer }) => {
  await createPoll(logServer.origin);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/log');
    await expect(verified(page)).toBeVisible();
    await page.getByLabel('Poll link or id').fill('0123456789abcdef');
    const results = await new AxeBuilder({ page: page as never }).analyze();
    expect(results.violations.map((v) => `${scheme}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  }
});
