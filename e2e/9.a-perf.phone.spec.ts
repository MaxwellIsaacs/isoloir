// Performance audit on the phone project (task 9.a): CPU throttled 4x and a 1.6 Mbps, 150 ms
// network through a CDP session, against the built server. Budgets are the spec's numbers.
import { expect, test } from './fixtures.js';
import type { CDPSession, Page } from '@playwright/test';
import { CAST_TITLE, apiCreatePoll, instant, newPerson, tap, type Person } from './7.a-helpers.js';

const PHONE = { rate: 4, latency: 150, downloadThroughput: (1.6 * 1000 * 1000) / 8, uploadThroughput: (750 * 1000) / 8 };
const PROVER_PATH = /prover\.worker|\/zk\/|barretenberg|\.wasm($|\?)|\/crs\//;
const COUNTED = new Set(['document', 'stylesheet', 'script', 'font']);

interface Load {
  url: string;
  type: string;
  bytes: number;
  issuedAt: number;
}

async function throttle(page: Page, on = true): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: on ? PHONE.rate : 1 });
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', on ? { offline: false, ...PHONE } : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  return cdp;
}

/** Records every response with its transfer size (the encoded body, as sent on the wire). */
function watchLoads(page: Page): Load[] {
  const loads: Load[] = [];
  page.on('request', (req) => {
    const entry: Load = { url: req.url(), type: req.resourceType(), bytes: 0, issuedAt: Date.now() };
    loads.push(entry);
    void req
      .response()
      .then(async (res) => {
        if (!res) return;
        const sizes = await req.sizes().catch(() => null);
        entry.bytes = sizes?.responseBodySize ?? 0;
      })
      .catch(() => undefined);
  });
  return loads;
}

const pathOf = (url: string): string => new URL(url).pathname;
const sum = (loads: Load[]): number => loads.reduce((n, l) => n + l.bytes, 0);
const beforeProver = (loads: Load[]): Load[] => {
  const first = loads.find((l) => PROVER_PATH.test(pathOf(l.url)));
  return loads.filter((l) => COUNTED.has(l.type) && (!first || l.issuedAt < first.issuedAt));
};

/** Metrics the page collects from the start, before any app code runs. */
async function installMetrics(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __m: { longTasks: number[]; inputDelays: number[]; lcp: number; cls: number; firstPaint: number } };
    w.__m = { longTasks: [], inputDelays: [], lcp: 0, cls: 0, firstPaint: 0 };
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) w.__m.longTasks.push(e.duration);
      }).observe({ type: 'longtask', buffered: true });
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) w.__m.lcp = e.startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEntry & { hadRecentInput?: boolean; value?: number })[]) {
          if (!e.hadRecentInput) w.__m.cls += e.value ?? 0;
        }
      }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (e.name === 'first-paint' || e.name === 'first-contentful-paint') w.__m.firstPaint = w.__m.firstPaint || e.startTime;
      }).observe({ type: 'paint', buffered: true });
    } catch {
      // an observer type the browser lacks is left out
    }
    for (const type of ['pointerdown', 'touchstart', 'mousedown', 'keydown']) {
      document.addEventListener(type, (ev) => w.__m.inputDelays.push(performance.now() - ev.timeStamp), { capture: true, passive: true });
    }
  });
}

type Metrics = { longTasks: number[]; inputDelays: number[]; lcp: number; cls: number; firstPaint: number; timeOrigin: number };
const readMetrics = (page: Page): Promise<Metrics> =>
  page.evaluate(() => ({ ...(window as unknown as { __m: Omit<Metrics, 'timeOrigin'> }).__m, timeOrigin: performance.timeOrigin }));

async function waitForCredential(page: Page, id: string, ms: number): Promise<number> {
  const started = Date.now();
  await expect
    .poll(() => page.evaluate((k) => (JSON.parse(localStorage.getItem(k) ?? '{}') as { credential?: unknown }).credential !== undefined, `sealed/v1/${id}/voter`), {
      timeout: ms,
      intervals: [250],
    })
    .toBe(true);
  return Date.now() - started;
}

test.describe.serial('performance on a throttled phone', () => {
  let pollId = '';
  let people: Person[] = [];

  test.beforeAll(async ({ baseURL }) => {
    pollId = await apiCreatePoll(baseURL!, 'Where do we eat on Friday night?', ['Thai place', 'Pizza', 'Ramen']);
  });
  test.afterEach(async () => {
    await Promise.all(people.map((p) => p.close().catch(() => undefined)));
    people = [];
  });

  test('9.a poll page: options are visible and tappable within 2.5 seconds on a throttled phone', async ({ browser, baseURL }, info) => {
    test.setTimeout(180_000);
    const p = await newPerson(browser, info, baseURL!);
    people.push(p);
    await throttle(p.page);
    const t0 = Date.now();
    await p.page.goto(`/p/${pollId}`);
    const button = p.page.getByRole('button', { name: /^Thai place/ });
    await expect(button).toBeVisible();
    await expect(button).toBeEnabled();
    const elapsed = Date.now() - t0;
    expect(elapsed, `options took ${elapsed} ms`).toBeLessThan(2500);
  });

  test('9.a poll page: first load transfers under 150 KB before the prover is requested', async ({ browser, baseURL }, info) => {
    test.setTimeout(180_000);
    const p = await newPerson(browser, info, baseURL!);
    people.push(p);
    await throttle(p.page);
    const loads = watchLoads(p.page);
    await p.page.goto(`/p/${pollId}`);
    await expect(p.page.getByRole('button', { name: /^Thai place/ })).toBeVisible();
    await expect.poll(() => loads.some((l) => PROVER_PATH.test(pathOf(l.url))), { timeout: 60_000 }).toBe(true);
    await p.page.waitForTimeout(500);
    const first = beforeProver(loads);
    const bytes = sum(first);
    const listing = first.map((l) => `${String(l.bytes).padStart(8)}  ${pathOf(l.url)}`).join('\n');
    expect(first.filter((l) => l.type === 'font').length, listing).toBeGreaterThan(0);
    expect(bytes, `first load before the prover:\n${listing}`).toBeLessThan(150 * 1024);
    // Everything the server sent as text was compressed.
    for (const l of first.filter((f) => /\.(js|css|html)$/.test(pathOf(f.url)) || f.type === 'document')) expect(l.bytes, pathOf(l.url)).toBeGreaterThan(0);
  });

  test('9.a the prover, wasm and crs load only after first paint and never block input', async ({ browser, baseURL }, info) => {
    test.setTimeout(240_000);
    const p = await newPerson(browser, info, baseURL!);
    people.push(p);
    await installMetrics(p.page);
    await throttle(p.page);
    const loads = watchLoads(p.page);
    await p.page.goto(`/p/${pollId}`);
    await expect(p.page.getByRole('button', { name: /^Thai place/ })).toBeVisible();
    // Tap something harmless while the prover loads and proves, several times.
    for (let i = 0; i < 6; i++) {
      await tap(p.page.getByRole('heading', { level: 1 }));
      await p.page.waitForTimeout(700);
    }
    await expect.poll(() => loads.some((l) => /\/crs\//.test(pathOf(l.url))), { timeout: 120_000 }).toBe(true);
    await p.page.waitForTimeout(1500);
    const m = await readMetrics(p.page);
    expect(m.firstPaint).toBeGreaterThan(0);
    const firstPaintAt = m.timeOrigin + m.firstPaint;
    const prover = loads.filter((l) => PROVER_PATH.test(pathOf(l.url)));
    expect(prover.length).toBeGreaterThan(3);
    for (const l of prover) expect(l.issuedAt, `${pathOf(l.url)} was requested ${firstPaintAt - l.issuedAt} ms before first paint`).toBeGreaterThanOrEqual(firstPaintAt);
    expect(m.inputDelays.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...m.inputDelays), `input delays ${m.inputDelays.map((d) => d.toFixed(0)).join(', ')}`).toBeLessThan(100);
    expect(Math.max(0, ...m.longTasks), `long tasks ${m.longTasks.map((d) => d.toFixed(0)).join(', ')}`).toBeLessThan(200);
  });

  test('9.a home page: create form is interactive within 2.5 seconds on a throttled phone', async ({ browser, baseURL }, info) => {
    test.setTimeout(180_000);
    const p = await newPerson(browser, info, baseURL!);
    people.push(p);
    await throttle(p.page);
    const t0 = Date.now();
    await p.page.goto('/');
    const question = p.page.getByRole('textbox', { name: 'Question', exact: true });
    await expect(question).toBeVisible();
    await expect(question).toBeEditable();
    await question.fill('Is it quick?');
    await expect(question).toHaveValue('Is it quick?');
    const elapsed = Date.now() - t0;
    expect(elapsed, `the form took ${elapsed} ms`).toBeLessThan(2500);
  });

  test('9.a results page: largest contentful paint under 2.5 seconds and layout shift under 0.05', async ({ browser, baseURL }, info) => {
    test.setTimeout(180_000);
    const p = await newPerson(browser, info, baseURL!);
    people.push(p);
    await installMetrics(p.page);
    await throttle(p.page);
    await p.page.goto(`/p/${pollId}/results`);
    await expect(p.page.locator('.stat')).toBeVisible();
    await p.page.waitForTimeout(2500);
    const m = await readMetrics(p.page);
    expect(m.lcp, `lcp ${m.lcp} ms`).toBeGreaterThan(0);
    expect(m.lcp).toBeLessThan(2500);
    expect(m.cls, `cls ${m.cls}`).toBeLessThan(0.05);
  });

  test('9.a how and honest pages load no wasm and stay under 120 KB', async ({ browser, baseURL }, info) => {
    test.setTimeout(180_000);
    for (const path of ['/how', '/honest']) {
      const p = await newPerson(browser, info, baseURL!);
      people.push(p);
      await throttle(p.page);
      const loads = watchLoads(p.page);
      await p.page.goto(path);
      await expect(p.page.getByRole('heading', { level: 1 })).toBeVisible();
      await p.page.waitForLoadState('networkidle');
      await p.page.waitForTimeout(500);
      expect(loads.filter((l) => /\.wasm($|\?)/.test(pathOf(l.url)) || PROVER_PATH.test(pathOf(l.url)))).toEqual([]);
      const counted = loads.filter((l) => COUNTED.has(l.type));
      const bytes = sum(counted);
      const listing = counted.map((l) => `${String(l.bytes).padStart(8)}  ${pathOf(l.url)}`).join('\n');
      expect(bytes, `${path}:\n${listing}`).toBeLessThan(120 * 1024);
    }
  });

  let ready: Person | undefined;

  test('9.a credential preparation finishes within 45 seconds on the throttled phone project', async ({ browser, baseURL }, info) => {
    test.setTimeout(240_000);
    const p = await newPerson(browser, info, baseURL!);
    await throttle(p.page);
    await p.page.goto(`/p/${pollId}`);
    await expect(p.page.getByRole('button', { name: /^Thai place/ })).toBeVisible();
    const ms = await waitForCredential(p.page, pollId, 90_000);
    expect(ms, `credential took ${ms} ms`).toBeLessThan(45_000);
    // Back to full speed for the two tests that reuse this voter.
    await throttle(p.page, false);
    ready = p;
  });

  test('9.a a second visit to a poll uses the stored credential and sends no join and proves nothing', async () => {
    test.setTimeout(120_000);
    expect(ready, 'the credential test ran first').toBeDefined();
    const p = ready!;
    const loads = watchLoads(p.page);
    await p.page.goto(`/p/${pollId}`);
    await expect(p.page.getByRole('button', { name: /^Thai place/ })).toBeVisible();
    await p.page.waitForLoadState('networkidle');
    await p.page.waitForTimeout(1500);
    const api = loads.filter((l) => pathOf(l.url).startsWith('/api/')).map((l) => pathOf(l.url));
    expect(api).toEqual([`/api/polls/${pollId}`]);
    expect(loads.filter((l) => PROVER_PATH.test(pathOf(l.url))).map((l) => pathOf(l.url))).toEqual([]);
    expect(loads.filter((l) => /\.wasm/.test(pathOf(l.url)))).toEqual([]);
  });

  test('9.a tap to cast takes under 300 ms once the credential is ready, unthrottled', async () => {
    test.setTimeout(120_000);
    expect(ready, 'the credential test ran first').toBeDefined();
    const p = ready!;
    await p.page.goto(instant(`${p.page.url().split('/p/')[0]}/p/${pollId}`));
    const button = p.page.getByRole('button', { name: /^Pizza/ });
    await expect(button).toBeVisible();
    await p.page.waitForTimeout(500);
    let castAt = 0;
    p.page.on('request', (r) => {
      if (r.method() === 'POST' && pathOf(r.url()).endsWith('/ballots') && !castAt) castAt = Date.now();
    });
    const tapped = Date.now();
    await tap(button);
    await expect.poll(() => castAt, { timeout: 10_000 }).toBeGreaterThan(0);
    const ms = castAt - tapped;
    expect(ms, `tap to cast request took ${ms} ms`).toBeLessThan(300);
    await expect(p.page.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: 60_000 });
    await p.close();
    ready = undefined;
  });

  test('9.a static assets are compressed and hashed assets are cached immutably', async ({ baseURL, request }) => {
    const html = await (await request.get(`${baseURL}/`)).text();
    const js = /src="(\/assets\/[^"]+\.js)"/.exec(html)![1]!;
    const css = /href="(\/assets\/[^"]+\.css)"/.exec(html)![1]!;
    for (const [path, encodings] of [
      [js, ['br', 'gzip']],
      [css, ['br', 'gzip']],
    ] as const) {
      for (const enc of encodings) {
        const res = await request.get(`${baseURL}${path}`, { headers: { 'accept-encoding': enc }, maxRedirects: 0 });
        expect(res.status()).toBe(200);
        expect(res.headers()['content-encoding'], `${path} as ${enc}`).toBe(enc);
        expect(res.headers()['cache-control']).toContain('immutable');
        expect(res.headers()['vary']?.toLowerCase()).toContain('accept-encoding');
      }
      const plain = await request.get(`${baseURL}${path}`, { headers: { 'accept-encoding': 'identity' } });
      expect(plain.headers()['content-encoding']).toBeUndefined();
    }
    // The document is compressed but never cached as immutable; it is rewritten per poll.
    const doc = await request.get(`${baseURL}/p/${pollId}`, { headers: { 'accept-encoding': 'br, gzip' } });
    expect(doc.headers()['content-encoding']).toBe('br');
    expect(doc.headers()['cache-control']).toBe('no-cache');
    // The wasm compresses well and is sent compressed; the reference string does not and is not.
    const manifest = (await (await request.get(`${baseURL}/zk/manifest.json`)).json()) as Record<string, unknown>;
    expect(manifest).toBeTruthy();
    const assets = await (await request.get(`${baseURL}/.vite/manifest.json`)).json().catch(() => null);
    expect(assets).toBeTruthy();
    // Worker chunks and the wasm they load (new URL(..., import.meta.url)) are not manifest entries:
    // find the prover worker's file name in the chunks that are, then the wasm name in the worker.
    let workerFile: string | undefined;
    for (const chunk of Object.values(assets as Record<string, { file: string }>)) {
      if (!chunk.file.endsWith('.js')) continue;
      workerFile = /assets\/prover\.worker-[\w-]+\.js/.exec(await (await request.get(`${baseURL}/${chunk.file}`)).text())?.[0];
      if (workerFile) break;
    }
    expect(workerFile, 'the prover worker chunk named by a manifest chunk').toBeDefined();
    const workerSource = await (await request.get(`${baseURL}/${workerFile}`)).text();
    const wasm = /assets\/[\w-]+\.wasm/.exec(workerSource)?.[0];
    expect(wasm, 'a wasm asset named by the prover worker').toBeDefined();
    const w = await request.get(`${baseURL}/${wasm}`, { headers: { 'accept-encoding': 'br, gzip' } });
    expect(w.headers()['content-encoding']).toBe('br');
    expect(w.headers()['cache-control']).toContain('immutable');
    const dat = await request.get(`${baseURL}/crs/g2.dat`, { headers: { 'accept-encoding': 'br, gzip' } });
    expect(dat.status()).toBe(200);
    expect(dat.headers()['content-encoding']).toBeUndefined();
    const font = await request.get(`${baseURL}/fonts/hanken-grotesk-latin-wght-normal.woff2`, { headers: { 'accept-encoding': 'br, gzip' } });
    expect(font.headers()['content-encoding']).toBeUndefined();
    expect(font.headers()['cache-control']).toContain('max-age');
  });
});
