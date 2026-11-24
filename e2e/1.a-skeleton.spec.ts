import { expect, mockApi, test } from './fixtures.js';

const ROUTES: Array<[path: string, stub: string]> = [
  ['/', 'home'],
  ['/new', 'create'],
  ['/p/abc', 'vote'],
  ['/p/abc/results', 'results'],
  ['/p/abc/manage', 'manage'],
  ['/p/abc/verify', 'verify'],
  ['/how', 'how'],
  ['/honest', 'honest'],
  ['/log', 'log'],
  ['/styleguide', 'styleguide'],
  ['/dev/prover', 'prover-dev'],
];

// Real pages ask the server about poll `abc`, which does not exist. The browser logs the 404
// as a console error; that is expected here and is not what this spec is about.
test.use({ consoleErrorAllow: [/Failed to load resource/] });

test('1.a every route renders its stub inside the shell', async ({ page }) => {
  for (const [path, stub] of ROUTES) {
    await page.goto(path);
    const main = page.locator('main#main');
    await expect(main, path).toBeVisible();
    await expect(page.locator('main'), path).toHaveCount(1);
    // The route has rendered something: its stub from 1.a or the page that replaced it.
    await expect(main.locator('*').first(), path).toBeAttached();
    // A stub marker, while one is still there, is this route's own.
    await expect(main.locator(`[data-stub]:not([data-stub="${stub}"])`), path).toHaveCount(0);
  }
});

test('1.a unknown path renders the not-found route', async ({ page }) => {
  await page.goto('/no/such/page');
  await expect(page.locator('main#main [data-not-found]')).toBeVisible();
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('[data-stub]')).toHaveCount(0);
});

test('1.a api health answers and unknown api path is a json 404', async ({ page, baseURL }) => {
  const ok = await page.request.get(`${baseURL}/api/health`);
  expect(ok.status()).toBe(200);
  const health = await ok.json();
  expect(health.ok).toBe(true);
  expect(typeof health.verifier).toBe('string');

  const missing = await page.request.get(`${baseURL}/api/nope/at/all`);
  expect(missing.status()).toBe(404);
  expect(missing.headers()['content-type']).toContain('application/json');
  const body = await missing.json();
  expect(body.error.code).toBe('not_found');
  expect(typeof body.error.message).toBe('string');
});

test('1.a responses carry COOP and COEP and crossOriginIsolated is true in the page', async ({ page, baseURL }) => {
  const api = await page.request.get(`${baseURL}/api/health`);
  const response = await page.goto('/');
  for (const res of [api, response!]) {
    const h = res.headers();
    expect(h['cross-origin-opener-policy']).toBe('same-origin');
    expect(h['cross-origin-embedder-policy']).toBe('require-corp');
    expect(h['cross-origin-resource-policy']).toBe('same-origin');
  }
  await expect(page.locator('main#main')).toBeVisible();
  expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
});

test('1.a a request to a third-party origin fails the test', async ({ page, noThirdParty }) => {
  expect(noThirdParty.urls).toEqual([]);
  await page.goto('https://third-party.example.test/script.js').catch(() => undefined);
  // The guard recorded and blocked the request. A real spec would now fail in teardown, so this
  // test clears the recorder after proving it saw the URL.
  expect(noThirdParty.urls).toEqual(['https://third-party.example.test/script.js']);
  noThirdParty.urls.length = 0;
});

test('1.a mockApi answers from a handler map and the server fixture restarts on the same origin and data dir', async ({ page, sealedServer, baseURL }) => {
  await mockApi(page, {
    'GET /api/polls/:id': (req) => ({ json: { poll_id: req.params.id } }),
    'POST /api/polls': { status: 201, json: { created: true } },
  });
  await page.goto('/');
  const got = await page.evaluate(async () => {
    const a = await (await fetch('/api/polls/xyz')).json();
    const b = await fetch('/api/polls', { method: 'POST', body: '{}' });
    return { a, b: b.status };
  });
  expect(got).toEqual({ a: { poll_id: 'xyz' }, b: 201 });

  const origin = sealedServer.origin;
  expect(baseURL).toBe(origin);
  await sealedServer.restart();
  expect(sealedServer.origin).toBe(origin);
  expect((await fetch(`${origin}/api/health`)).status).toBe(200);
});
