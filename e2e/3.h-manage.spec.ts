import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import { CloseRequest, UnsealRequest, fromB64u, toB64u } from '@sealed/protocol/core';
import type { PollDef, PollStatus } from '@sealed/protocol/core';
import { deriveAdmin, inviteHash } from '@sealed/protocol/crypto';
import { FAKE_POLL_ID, makeCheckpoint, makePoll, makePollDef } from '@sealed/protocol/testing';
import { expect, mockApi, test } from './fixtures.js';
import type { Page } from '@playwright/test';

const ID = FAKE_POLL_ID;
const SECRET = toB64u(new Uint8Array(32).fill(11));
const OTHER_SECRET = toB64u(new Uint8Array(32).fill(12));
const ADMIN = deriveAdmin(fromB64u(SECRET), ID);
const TOKEN = toB64u(ADMIN.adminToken);
const SEAL_SK = toB64u(ADMIN.sealSk);
const VAULT_KEY = `sealed/v1/${ID}/admin`;

const tokenBytes = (n: number) => new Uint8Array(16).fill(n);
const INVITE_TOKENS = [1, 2, 3].map((n) => toB64u(tokenBytes(n)));

interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

interface Options {
  def?: PollDef;
  status?: PollStatus;
  joined?: number[];
  roll?: number;
  ballots?: number;
  /** Written to the vault before the page loads. */
  vault?: Record<string, unknown>;
}

/** Mocks the server, replaces EventSource with one the test drives, and records every API request. */
async function boot(page: Page, opts: Options = {}) {
  const def = opts.def ?? makePollDef();
  const state = { status: opts.status ?? ('open' as PollStatus) };
  const recorded: Recorded[] = [];
  const closes: unknown[] = [];
  const unseals: unknown[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api')) {
      recorded.push({ method: r.method(), url: r.url(), headers: r.headers(), body: r.postData() });
    }
  });
  await page.addInitScript(() => {
    type Listener = (ev: { data: string }) => void;
    const sources: Array<{ listeners: Record<string, Listener[]>; closed: boolean }> = [];
    class FakeEventSource {
      listeners: Record<string, Listener[]> = {};
      closed = false;
      constructor() {
        sources.push(this);
      }
      addEventListener(type: string, fn: Listener) {
        (this.listeners[type] ??= []).push(fn);
      }
      close() {
        this.closed = true;
      }
    }
    Object.assign(window, {
      EventSource: FakeEventSource,
      __emit: (data: unknown) => {
        for (const s of sources) if (!s.closed) for (const fn of s.listeners.state ?? []) fn({ data: JSON.stringify(data) });
      },
    });
  });
  if (opts.vault) {
    await page.addInitScript(
      ([key, value]) => {
        // Seed once per tab, so that a test can clear the vault and navigate again.
        if (sessionStorage.getItem('seeded')) return;
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem(key as string, value as string);
      },
      [VAULT_KEY, JSON.stringify(opts.vault)],
    );
  }
  const inviteHashes = INVITE_TOKENS.map((t) => inviteHash(fromB64u(t)));
  const authorised = (headers: Record<string, string>) => headers.authorization === `Bearer ${TOKEN}`;
  const unauthorized = { status: 401, json: { error: { code: 'unauthorized', message: 'No.' } } };
  const lifecycle = () => ({ json: { status: state.status, checkpoint: makeCheckpoint() } });
  await mockApi(page, {
    'GET /api/polls/:id': () => ({ json: makePoll({ poll_id: ID, def, status: state.status, roll_size: opts.roll ?? 0, ballot_count: opts.ballots ?? 0 }) }),
    'GET /api/polls/:id/admin': (req) =>
      authorised(req.headers)
        ? {
            json: {
              invites: def.eligibility === 'invite' ? [...inviteHashes].reverse().map((hash) => ({ hash, joined: opts.joined?.includes(inviteHashes.indexOf(hash)) ?? false })) : [],
              roll_size: opts.roll ?? 0,
              ballot_count: opts.ballots ?? 0,
            },
          }
        : unauthorized,
    'POST /api/polls/:id/close': (req) => {
      if (!authorised(req.headers)) return unauthorized;
      const body = req.json();
      closes.push(body);
      const parsed = CloseRequest.parse(body);
      state.status = parsed.seal_sk || def.unseal === 'auto' || def.results === 'live' ? 'unsealed' : 'closed';
      return lifecycle();
    },
    'POST /api/polls/:id/unseal': (req) => {
      if (!authorised(req.headers)) return unauthorized;
      unseals.push(req.json());
      state.status = 'unsealed';
      return lifecycle();
    },
  });
  return { recorded, closes, unseals, state };
}

// A refused key is a 401 the browser logs; the wrong key test is about exactly that.
test.use({ consoleErrorAllow: [/status of 401/] });

const link = `/p/${ID}/manage#k=${SECRET}`;
const inviteDef = () => makePollDef({ eligibility: 'invite', max_voters: 3 });
const seededVault = { admin_secret: SECRET, invite_tokens: INVITE_TOKENS, labels: ['Ada'] };

async function grantClipboard(page: Page) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
}
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test('3.h the voter link is selected and copyable on arrival and the fragment is stripped from the url', async ({ page, baseURL }) => {
  await grantClipboard(page);
  await boot(page);
  await page.goto(`/p/${ID}/manage?created=1#k=${SECRET}`);
  const field = page.getByRole('textbox', { name: 'Voter link' });
  await expect(field).toHaveValue(`${baseURL}/p/${ID}`);
  const selected = await field.evaluate((el: HTMLInputElement) => ({
    active: document.activeElement === el,
    from: el.selectionStart,
    to: el.selectionEnd,
    length: el.value.length,
  }));
  expect(selected).toEqual({ active: true, from: 0, to: selected.length, length: selected.length });
  await expect(page.locator('main').getByText('Your poll is live.', { exact: true })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  expect(new URL(page.url()).search).toBe('?created=1');
  const stored = await page.evaluate((k) => localStorage.getItem(k), VAULT_KEY);
  expect(JSON.parse(stored!).admin_secret).toBe(SECRET);
  const copyButton = page.locator('.copyfield button');
  await copyButton.click();
  await expect(copyButton).toHaveText('Copied');
  expect(await clipboard(page)).toBe(`${baseURL}/p/${ID}`);
});

test('3.h the admin token is sent as a bearer header and the admin secret is never sent', async ({ page }) => {
  const { recorded } = await boot(page);
  await page.goto(link);
  await expect(page.getByRole('button', { name: 'Close poll' })).toBeVisible();
  await page.getByRole('button', { name: 'Close poll' }).click();
  await page.getByRole('button', { name: 'Close poll now' }).click();
  await expect(page.getByRole('link', { name: 'See the results' })).toBeVisible();
  const admin = recorded.filter((r) => r.url.endsWith('/admin'));
  const close = recorded.filter((r) => r.url.endsWith('/close'));
  expect(admin.length).toBeGreaterThan(0);
  expect(close).toHaveLength(1);
  for (const r of [...admin, ...close]) expect(r.headers.authorization).toBe(`Bearer ${TOKEN}`);
  expect(recorded.length).toBeGreaterThan(2);
  for (const r of recorded) {
    expect(r.url).not.toContain(SECRET);
    expect(r.body ?? '').not.toContain(SECRET);
    for (const [name, value] of Object.entries(r.headers)) expect(`${name}: ${value}`, `${r.method} ${r.url}`).not.toContain(SECRET);
  }
});

test('3.h the qr code encodes the voter link', async ({ page, baseURL }) => {
  await boot(page);
  await page.goto(link);
  const voter = `${baseURL}/p/${ID}`;
  const qr = page.locator('.manage__share [data-qr-value]');
  await expect(qr).toHaveAttribute('data-qr-value', voter);
  await expect(qr.getByRole('img', { name: 'QR code that opens the voter link' })).toBeVisible();
  await page.getByRole('button', { name: 'Show full screen' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-qr-value]')).toHaveAttribute('data-qr-value', voter);
  const small = await qr.getByRole('img').boundingBox();
  const big = await dialog.getByRole('img').boundingBox();
  expect(big!.width).toBeGreaterThan(small!.width);
});

test('3.h share uses navigator.share when present and copy otherwise', async ({ page, baseURL }) => {
  await grantClipboard(page);
  await boot(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: unknown) => {
        (window as unknown as { __shared: unknown[] }).__shared = [...((window as unknown as { __shared?: unknown[] }).__shared ?? []), data];
      },
    });
  });
  await page.goto(link);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __shared?: unknown[] }).__shared?.length ?? 0)).toBe(1);
  const shared = await page.evaluate(() => (window as unknown as { __shared: Array<{ url: string; title: string }> }).__shared[0]);
  expect(shared?.url).toBe(`${baseURL}/p/${ID}`);
  expect(shared?.title).toBe('Where shall we eat?');

  // Without navigator.share the button copies and says so.
  await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }));
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByText('Link copied', { exact: true })).toBeVisible();
  expect(await clipboard(page)).toBe(`${baseURL}/p/${ID}`);
});

test('3.h invite polls list one link per invite with labels and joined state', async ({ page, baseURL }) => {
  await grantClipboard(page);
  await boot(page, { def: inviteDef(), joined: [1], roll: 1, vault: seededVault });
  await page.goto(`/p/${ID}/manage`);
  const rows = page.locator('[data-testid="invites"] tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(page.getByRole('textbox', { name: 'Voter link' })).toHaveCount(0);
  await expect(rows.nth(0).getByRole('textbox')).toHaveValue('Ada');
  await expect(rows.nth(1).getByRole('textbox')).toHaveValue('');
  await expect(rows.nth(1).getByRole('textbox')).toHaveAttribute('placeholder', 'Invite 2');
  for (let i = 0; i < 3; i++) await expect(rows.nth(i)).toContainText(`${baseURL}/p/${ID}#i=${INVITE_TOKENS[i]}`);
  // Joined state is matched by hash even though the server lists the invites in another order.
  await expect(rows.nth(0)).toContainText('not yet');
  await expect(rows.nth(1)).toContainText('joined');
  await expect(rows.nth(1)).not.toContainText('not yet');
  await expect(rows.nth(2)).toContainText('not yet');
  await expect(page.getByText('Labels stay in this browser. The server never sees them.')).toBeVisible();
  await rows.nth(2).getByRole('button', { name: 'Copy link for Invite 3' }).click();
  expect(await clipboard(page)).toBe(`${baseURL}/p/${ID}#i=${INVITE_TOKENS[2]}`);
  await page.getByRole('button', { name: 'Copy all' }).click();
  expect(await clipboard(page)).toBe(INVITE_TOKENS.map((t, i) => `${['Ada', 'Invite 2', 'Invite 3'][i]}\t${baseURL}/p/${ID}#i=${t}`).join('\n'));
});

test('3.h without invite links in this browser the invite table says so and shows only joined counts', async ({ page }) => {
  await boot(page, { def: inviteDef(), joined: [0, 2], vault: { admin_secret: SECRET } });
  await page.goto(`/p/${ID}/manage`);
  await expect(page.getByText('This browser does not hold the invite links', { exact: false })).toBeVisible();
  await expect(page.getByText('2 of 3 invites joined')).toBeVisible();
  await expect(page.locator('[data-testid="invites"]')).toHaveCount(0);
});

test('3.h labels are stored in the vault only and never sent', async ({ page }) => {
  const { recorded } = await boot(page, { def: inviteDef(), vault: seededVault });
  await page.goto(`/p/${ID}/manage`);
  const second = page.locator('[data-testid="invites"] tbody tr').nth(1).getByRole('textbox');
  await second.fill('Grace Hopper');
  await expect.poll(() => page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).labels, VAULT_KEY)).toEqual(['Ada', 'Grace Hopper', '']);
  await page.reload();
  await expect(page.locator('[data-testid="invites"] tbody tr').nth(1).getByRole('textbox')).toHaveValue('Grace Hopper');
  for (const r of recorded) {
    expect(r.url).not.toContain('Grace');
    expect(r.body ?? '').not.toContain('Grace');
    expect(r.body ?? '').not.toContain('Ada');
    expect(JSON.stringify(r.headers)).not.toContain('Grace');
  }
});

test('3.h closing in organiser mode sends seal_sk and lands on a link to results', async ({ page }) => {
  const { closes } = await boot(page);
  await page.goto(link);
  await page.getByRole('button', { name: 'Close poll', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Closing opens the results. Nobody can vote after this.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close poll now' }).click();
  const results = page.getByRole('link', { name: 'See the results' });
  await expect(results).toHaveAttribute('href', `/p/${ID}/results`);
  expect(closes).toHaveLength(1);
  expect(CloseRequest.parse(closes[0])).toEqual({ seal_sk: SEAL_SK });
  await expect(page.getByRole('button', { name: 'Close poll', exact: true })).toHaveCount(0);
});

test('3.h closing in automatic and live modes sends no seal_sk', async ({ browser, baseURL }) => {
  for (const [def, text] of [
    [makePollDef({ unseal: 'auto' }), 'Closing now opens the results now.'],
    [makePollDef({ results: 'live' }), 'Nobody can vote after this.'],
  ] as const) {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    const { closes } = await boot(page, { def });
    await page.goto(link);
    await page.getByRole('button', { name: 'Close poll', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(text, { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close poll now' }).click();
    await expect(page.getByRole('link', { name: 'See the results' })).toBeVisible();
    expect(closes).toHaveLength(1);
    expect(CloseRequest.parse(closes[0])).toEqual({});
    expect(JSON.stringify(closes[0])).not.toContain('seal_sk');
    await context.close();
  }
});

test('3.h a closed sealed poll offers open results', async ({ page }) => {
  const { unseals } = await boot(page, { status: 'closed' });
  await page.goto(link);
  await expect(page.getByRole('button', { name: 'Close poll', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open results', exact: true }).click();
  await expect(page.getByRole('link', { name: 'See the results' })).toHaveAttribute('href', `/p/${ID}/results`);
  expect(unseals).toHaveLength(1);
  expect(UnsealRequest.parse(unseals[0])).toEqual({ seal_sk: SEAL_SK });
});

test('3.h turnout updates from a state event and shows no option counts', async ({ page }) => {
  await boot(page, { roll: 2, ballots: 1 });
  await page.goto(link);
  const roll = page.locator('.stat', { hasText: 'People on the roll' });
  const ballots = page.locator('.stat', { hasText: 'Ballots' });
  await expect(roll.locator('.stat__value')).toHaveText('2');
  await expect(ballots.locator('.stat__value')).toHaveText('1');
  await page.evaluate(() => (window as unknown as { __emit: (s: unknown) => void }).__emit({ status: 'open', roll_size: 7, ballot_count: 5 }));
  await expect(roll.locator('.stat__value')).toHaveText('7');
  await expect(ballots.locator('.stat__value')).toHaveText('5');
  const text = await page.locator('main').innerText();
  for (const option of ['Noodles', 'Tacos', 'Pizza']) expect(text).not.toContain(option);
  await expect(page.locator('.bar')).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { __emit: (s: unknown) => void }).__emit({ status: 'closed', roll_size: 7, ballot_count: 5 }));
  await expect(page.getByRole('button', { name: 'Open results', exact: true })).toBeVisible();
});

test('3.h without a key the page explains itself and restores from an organiser file', async ({ page, baseURL }) => {
  await boot(page, { def: inviteDef(), vault: seededVault });
  await page.goto(link);
  await expect(page.getByRole('button', { name: 'Close poll', exact: true })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download organiser file' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`sealed-organiser-${ID}.json`);
  const file = JSON.parse(await readFile((await download.path())!, 'utf8')) as { poll_id: string; organiser_link: string; invites: Array<{ label: string; link: string }> };
  expect(file.poll_id).toBe(ID);
  expect(file.organiser_link).toBe(`${baseURL}/p/${ID}/manage#k=${SECRET}`);
  expect(file.invites.map((i) => i.label)).toEqual(['Ada', '', '']);
  expect(file.invites.map((i) => i.link)).toEqual(INVITE_TOKENS.map((t) => `${baseURL}/p/${ID}#i=${t}`));
  const path = (await download.path())!;

  // Lose the key, as on another device.
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/p/${ID}/manage`);
  await expect(page.getByText('This is the organiser page. Open it with your organiser link.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to the ballot' })).toHaveAttribute('href', `/p/${ID}`);
  await expect(page.getByRole('button', { name: 'Close poll', exact: true })).toHaveCount(0);

  // A file for another poll is refused.
  const other = { ...file, poll_id: 'fedcba9876543210' };
  await page.getByLabel('Open organiser file').setInputFiles({ name: 'other.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(other)) });
  await expect(page.getByText('That file is for a different poll.')).toBeVisible();
  await page.getByLabel('Open organiser file').setInputFiles({ name: 'junk.json', mimeType: 'application/json', buffer: Buffer.from('nope') });
  await expect(page.getByText('That file is not an organiser file.')).toBeVisible();

  await page.getByLabel('Open organiser file').setInputFiles(path);
  const rows = page.locator('[data-testid="invites"] tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).getByRole('textbox')).toHaveValue('Ada');
  const stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), VAULT_KEY);
  expect(stored).toEqual({ admin_secret: SECRET, invite_tokens: INVITE_TOKENS, labels: ['Ada', '', ''] });
});

test('3.h a wrong key shows its own message', async ({ page }) => {
  await boot(page);
  await page.goto(`/p/${ID}/manage#k=${OTHER_SECRET}`);
  await expect(page.getByText('This organiser link does not match this poll.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close poll', exact: true })).toHaveCount(0);
  // The refused key is not kept.
  expect(await page.evaluate((k) => localStorage.getItem(k), VAULT_KEY)).toBeNull();
});

test('3.h manage page has no axe violations and the confirm sheet traps focus', async ({ page }) => {
  await boot(page, { vault: seededVault });
  await page.goto(link);
  const closeButton = page.getByRole('button', { name: 'Close poll', exact: true });
  await expect(closeButton).toBeVisible();
  const page1 = await new AxeBuilder({ page: page as never }).analyze();
  expect(page1.violations, JSON.stringify(page1.violations.map((v) => v.id))).toEqual([]);

  await closeButton.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const page2 = await new AxeBuilder({ page: page as never }).analyze();
  expect(page2.violations, JSON.stringify(page2.violations.map((v) => v.id))).toEqual([]);
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true);
  }
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(closeButton).toBeFocused();
});

test('3.h manage page has no axe violations for an invite poll', async ({ page }) => {
  await boot(page, { def: inviteDef(), joined: [1], vault: seededVault });
  await page.goto(`/p/${ID}/manage`);
  await expect(page.locator('[data-testid="invites"] tbody tr')).toHaveCount(3);
  const result = await new AxeBuilder({ page: page as never }).analyze();
  expect(result.violations, JSON.stringify(result.violations.map((v) => v.id))).toEqual([]);
});

test('3.h the share block fits the first screen on the phone project', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  await page.goto(`/p/${ID}/manage?created=1#k=${SECRET}`);
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
  const height = 844;
  for (const locator of [
    page.getByRole('textbox', { name: 'Voter link' }),
    page.getByRole('button', { name: 'Share', exact: true }),
    page.getByRole('button', { name: 'Show full screen' }),
    page.locator('.manage__share .qr'),
  ]) {
    const box = await locator.boundingBox();
    expect(box, 'share block element has a box').not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(height);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
