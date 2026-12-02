import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';

const IDS = ['join', 'prove', 'seal', 'log', 'count', 'recount'];

async function open(page: Page, hash = '') {
  await page.goto(`/how${hash}`);
  await expect(page.locator('h1')).toHaveText('How a ballot stays sealed');
}

const full = (loc: Locator) => loc.locator('.sr-only').allTextContents();

async function playThrough(page: Page) {
  await page.getByRole('button', { name: 'Make my secret' }).click();
  await page.getByRole('button', { name: 'Try to vote twice' }).click();
  await page.getByRole('button', { name: 'The park' }).click();
  await page.getByRole('button', { name: 'Close the poll' }).click();
  await page.locator('#recount').getByRole('button', { name: 'Recount', exact: true }).click();
  await expect(page.getByTestId('recount-summary')).toContainText('8 ballots, recount matches');
}

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 300; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('could not reach the control by Tab');
}

test('3.g all six steps exist with their fixed ids and can be reached by hash link', async ({ page }) => {
  await open(page);
  for (const id of IDS) await expect(page.locator(`section#${id}`), id).toHaveCount(1);
  for (const id of IDS) {
    await open(page, `#${id}`);
    await expect(page.locator(`section#${id} [data-step-heading]`), id).toBeInViewport();
  }
  await expect(page.locator('main a[href="/honest"]')).toContainText('This is what Isoloir protects. Here is what it does not.');
});

test('3.g making a secret shows a commitment and highlights a leaf', async ({ page }) => {
  await open(page);
  await expect(page.locator('[data-you="true"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Make my secret' }).click();
  const result = page.getByTestId('join-result');
  await expect(result).toContainText('Your commitment');
  await expect(result).toContainText('The server sees the commitment, never the secret.');
  await expect(page.locator('[data-you="true"]')).toHaveCount(1);
  await expect(page.locator('[data-you="true"]')).toContainText('yours');
  await expect(page.locator('[data-node="leaf-0"]')).toHaveCount(1);
  const roots = await full(result.locator('dd').filter({ hasText: /./ }));
  const hexes = roots.filter((t) => /^[0-9a-f]{64}$/.test(t));
  expect(hexes.length).toBe(4);
  expect(hexes[2]).not.toBe(hexes[3]);
});

test('3.g voting twice shows the same nullifier refused', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Try to vote twice' }).click();
  const res = page.getByTestId('prove-result');
  await expect(res).toContainText('Second ballot refused');
  const [a, b] = await full(res);
  expect(a).toMatch(/^[0-9a-f]{64}$/);
  expect(b).toBe(a);
  await page.getByRole('button', { name: 'Try with a secret that is not on the roll' }).click();
  await expect(res).toContainText('does not match');
  await page.getByText('what stays on your device').click();
  await expect(page.getByText('Your leaf position')).toBeVisible();
  await page.getByRole('button', { name: 'Read the circuit source' }).click();
  await expect(page.getByRole('dialog')).toContainText('pedersen_hash');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('3.g choosing an option shows ciphertext and equal lengths for two choices', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'The square' }).click();
  const res = page.getByTestId('seal-result');
  await expect(res).toContainText('Padded plaintext length');
  const c1 = (await full(res))[0];
  const len1 = await page.getByTestId('sealed-length').textContent();
  await page.getByRole('button', { name: 'The hall' }).click();
  const c2 = (await full(res))[0];
  expect(c2).not.toBe(c1);
  expect(await page.getByTestId('sealed-length').textContent()).toBe(len1);
  const cells = await page.getByTestId('length-table').locator('tbody tr td:last-child').allTextContents();
  expect(new Set(cells).size).toBe(1);
  const server = page.getByTestId('server-view');
  await expect(server).toContainText('Ciphertext');
  await expect(server).toContainText('Signature');
});

test('3.g tampering marks later entries as not matching and the recount fails at the chain', async ({ page }) => {
  await open(page);
  await expect(page.locator('[data-entry][data-state="error"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Tamper with an entry' }).click();
  await expect(page.locator('[data-entry="0"]')).toHaveAttribute('data-state', 'ok');
  for (let i = 1; i < 10; i++) {
    const e = page.locator(`[data-entry="${i}"]`);
    await expect(e).toHaveAttribute('data-state', 'error');
    await expect(e).toContainText('does not match');
  }
  await page.getByRole('button', { name: 'Close the poll' }).click();
  await page.locator('#recount').getByRole('button', { name: 'Recount', exact: true }).click();
  await expect(page.getByTestId('recount-summary')).toContainText('Recount fails at the chain');
  await expect(page.getByTestId('checks')).toContainText('Failed');
  await expect(page.getByTestId('checks')).not.toContainText('8 ballots, recount matches');
  await page.getByRole('button', { name: 'Restore the log' }).click();
  await expect(page.locator('[data-entry][data-state="error"]')).toHaveCount(0);
});

test('3.g a clean run ends with 8 ballots, recount matches', async ({ page }) => {
  await open(page);
  await expect(page.locator('#recount').getByRole('button', { name: 'Recount', exact: true })).toBeDisabled();
  await playThrough(page);
  await expect(page.getByTestId('checks').locator('li')).toHaveCount(6);
  await expect(page.getByTestId('checks').locator('[data-status="pass"]')).toHaveCount(6);
  await expect(page.getByTestId('ballots').locator('li')).toHaveCount(8);
  await expect(page.getByTestId('bars')).toContainText('of 8');
});

test('3.g the whole walkthrough works by keyboard alone', async ({ page }) => {
  await open(page);
  const press = async (name: string | RegExp, exact = false) => {
    const b = (exact ? page.locator('#recount') : page).getByRole('button', { name, exact });
    await tabTo(page, b);
    await page.keyboard.press('Enter');
  };
  await press('Make my secret');
  await expect(page.getByTestId('join-result')).toBeVisible();
  await press('Try to vote twice');
  await expect(page.getByTestId('prove-result')).toContainText('Second ballot refused');
  await press('Read the circuit source');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await press('The hall');
  await expect(page.getByTestId('seal-result')).toBeVisible();
  await press('Tamper with an entry');
  await expect(page.locator('[data-entry="3"]')).toContainText('does not match');
  await press('Restore the log');
  await press('Close the poll');
  await expect(page.getByTestId('seal-key')).not.toContainText('Not published yet');
  await press('Recount', true);
  await expect(page.getByTestId('recount-summary')).toContainText('8 ballots, recount matches');
  await expect(page.locator('#sealed-live')).toHaveCount(1);
});

test('3.g the page loads no wasm and no worker', async ({ page }) => {
  const requests: Array<{ url: string; type: string }> = [];
  let workers = 0;
  page.on('request', (r) => requests.push({ url: r.url(), type: r.resourceType() }));
  page.on('worker', () => workers++);
  await open(page);
  await playThrough(page);
  expect(workers).toBe(0);
  expect(requests.filter((r) => /\.wasm(\?|$)/.test(r.url) || r.type === 'other' && /wasm/.test(r.url))).toEqual([]);
  expect(requests.filter((r) => /\/api\//.test(r.url))).toEqual([]);
  const js = requests.filter((r) => r.type === 'script').map((r) => r.url);
  // Match the chunk's name, not its content hash: a hash such as ZBB would otherwise look like bb.js.
  const chunkName = (u: string) => new URL(u).pathname.replace(/-[A-Za-z0-9_-]{8}\.js$/, '');
  expect(js.filter((u) => /bb|noir|prover|worker/i.test(chunkName(u)))).toEqual([]);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`3.g how page has no axe violations at every step, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    const scan = async (label: string, include?: string) => {
      // The shell header's current-page link (owned by the design system) is outside this page, so scan main only.
      const b = new AxeBuilder({ page: page as never }).include(include ?? 'main');
      const r = await b.analyze();
      expect(r.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    };
    await scan('page top');
    for (const id of IDS) await scan(`${id} before`, `#${id}`);
    await page.getByRole('button', { name: 'Make my secret' }).click();
    await page.getByRole('button', { name: 'Try to vote twice' }).click();
    await page.getByText('what stays on your device').click();
    await page.getByRole('button', { name: 'The park' }).click();
    await page.getByRole('button', { name: 'Tamper with an entry' }).click();
    await page.getByRole('button', { name: 'Close the poll' }).click();
    await page.locator('#recount').getByRole('button', { name: 'Recount', exact: true }).click();
    await expect(page.getByTestId('recount-summary')).toContainText('Recount fails at the chain');
    for (const id of IDS) await scan(`${id} after tampering`, `#${id}`);
    await page.getByRole('button', { name: 'Restore the log' }).click();
    await page.locator('#recount').getByRole('button', { name: 'Recount', exact: true }).click();
    await expect(page.getByTestId('recount-summary')).toContainText('8 ballots, recount matches');
    await scan('whole page after a clean run');
    await page.getByRole('button', { name: 'Read the circuit source' }).click();
    await scan('circuit sheet');
  });
}

test('3.g reduced motion: no animation runs', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const running = () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  await page.getByRole('button', { name: 'Make my secret' }).click();
  expect(await running()).toBe(0);
  await page.getByRole('button', { name: 'The park' }).click();
  await page.getByRole('button', { name: 'Tamper with an entry' }).click();
  expect(await running()).toBe(0);
  await page.getByRole('button', { name: 'Close the poll' }).click();
  expect(await running()).toBe(0);
  const fill = await page.locator('.bar__fill').first().evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(fill).toBe('0s');
  const entry = await page.locator('.how__entry').first().evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(entry).toBe('0s');
  await page.locator('#recount').getByRole('button', { name: 'Recount', exact: true }).click();
  await expect(page.getByTestId('recount-summary')).toContainText('Recount fails at the chain');
  expect(await running()).toBe(0);
});
