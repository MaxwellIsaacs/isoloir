import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.js';

interface RunResult {
  ok: boolean;
  warm_ms: number;
  prove_ms: number;
  verify_ms: number;
  threads: number;
  isolated: boolean;
  proof_bytes: number;
}

async function readResult(page: Page): Promise<Record<string, unknown>> {
  const pre = page.locator('pre#result');
  await expect(pre).toHaveText(/^\{/, { timeout: 110000 });
  const text = (await pre.textContent()) ?? '{}';
  expect(text).not.toContain('"error"');
  return JSON.parse(text) as Record<string, unknown>;
}

test.describe('browser prover', () => {
  test.setTimeout(150000);

  test('3.c a credential is proved and verified in the browser with zero third party requests', async ({ page, context }) => {
    const seen: string[] = [];
    context.on('request', (r) => seen.push(r.url()));
    await page.goto('/dev/prover');
    await page.click('#run');
    const r = (await readResult(page)) as unknown as RunResult;
    expect(r.ok).toBe(true);
    expect(r.proof_bytes).toBe(14656);
    expect(r.threads).toBeGreaterThanOrEqual(1);
    expect(r.isolated).toBe(true);
    // The reference string came from our own origin.
    expect(seen.some((u) => u.includes('/crs/g1_uncompressed.dat'))).toBe(true);
    expect(seen.some((u) => /aztec/.test(u))).toBe(false);
  });

  test('3.c a tampered signal is rejected in the browser', async ({ page }) => {
    await page.goto('/dev/prover');
    await page.click('#run-tampered');
    const r = await readResult(page);
    expect(r).toEqual({ rejected: true });
  });

  test('3.c the page stays responsive while proving', async ({ page }) => {
    await page.goto('/dev/prover');
    await page.waitForSelector('#ping');
    await page.evaluate(() => {
      const w = window as unknown as { __frames: number; __lat: number[]; __t0: number };
      w.__frames = 0;
      w.__lat = [];
      w.__t0 = performance.now();
      const tick = () => {
        w.__frames++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      document.getElementById('ping')!.addEventListener('click', (e) => w.__lat.push(performance.now() - e.timeStamp));
    });
    await page.click('#run');
    await expect(page.locator('#pings')).toHaveText('Working');
    for (let i = 0; i < 3; i++) {
      await page.waitForTimeout(700);
      if ((await page.locator('#pings').textContent()) !== 'Working') break;
      await page.click('#ping');
    }
    const r = (await readResult(page)) as unknown as RunResult;
    expect(r.ok).toBe(true);
    const m = await page.evaluate(() => {
      const w = window as unknown as { __frames: number; __lat: number[]; __t0: number };
      return { frames: w.__frames, seconds: (performance.now() - w.__t0) / 1000, lat: w.__lat };
    });
    expect(m.seconds).toBeGreaterThan(1);
    expect(m.frames / m.seconds, `frames=${m.frames} seconds=${m.seconds}`).toBeGreaterThanOrEqual(20);
    expect(m.lat.length).toBeGreaterThan(0);
    for (const l of m.lat) expect(l).toBeLessThan(200);
  });

  test('3.c proving works without cross origin isolation using one thread', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.route('**/*', async (route) => {
      if (route.request().resourceType() !== 'document') return route.fallback();
      const res = await route.fetch();
      const headers = { ...res.headers() };
      delete headers['cross-origin-opener-policy'];
      delete headers['cross-origin-embedder-policy'];
      await route.fulfill({ response: res, headers });
    });
    const page = await context.newPage();
    const third: string[] = [];
    page.on('request', (r) => {
      if (!/^(http:\/\/127\.0\.0\.1|http:\/\/localhost|data:|blob:)/.test(r.url())) third.push(r.url());
    });
    await page.goto(`${baseURL}/dev/prover`);
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(false);
    await page.click('#run');
    const r = (await readResult(page)) as unknown as RunResult;
    expect(r.ok).toBe(true);
    expect(r.isolated).toBe(false);
    expect(r.threads).toBe(1);
    expect(third).toEqual([]);
    await context.close();
  });

  test('3.c prove time is reported and under 60 seconds on the phone project', async ({ page }, info) => {
    await page.goto('/dev/prover');
    await page.click('#run');
    const r = (await readResult(page)) as unknown as RunResult;
    expect(r.ok).toBe(true);
    expect(Number.isFinite(r.prove_ms)).toBe(true);
    expect(r.prove_ms).toBeGreaterThan(0);
    expect(r.prove_ms).toBeLessThan(60000);
    info.annotations.push({ type: 'prove_ms', description: `${info.project.name}: warm ${r.warm_ms} prove ${r.prove_ms} verify ${r.verify_ms} threads ${r.threads}` });
  });
});
