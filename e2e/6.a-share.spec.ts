import { newPollId, toB64u } from '@sealed/protocol/core';
import { deriveAdmin, newAdminSecret } from '@sealed/protocol/crypto';
import { expect, test } from './fixtures.js';

async function createPoll(origin: string, question: string): Promise<string> {
  const pollId = newPollId();
  const admin = deriveAdmin(newAdminSecret(), pollId);
  const res = await fetch(`${origin}/api/polls`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      poll_id: pollId,
      def: {
        questions: [{ kind: 'single', prompt: question, options: ['Noodles', 'Tacos'] }],
        eligibility: 'link',
        max_voters: 10,
        results: 'sealed',
        unseal: 'organiser',
        revote: false,
      },
      seal_pk: toB64u(admin.sealPk),
      admin_hash: admin.adminHash,
    }),
  });
  expect(res.status).toBe(201);
  return pollId;
}

test('6.a the served poll page has og tags before any script runs', async ({ request, baseURL }) => {
  const id = await createPoll(baseURL!, 'Where should we eat <b>tonight</b>?');
  // A plain fetch: no browser, so no script has run.
  const res = await request.get(`${baseURL}/p/${id}`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('text/html');
  const html = await res.text();
  expect(html).toContain('property="og:title" content="Where should we eat &lt;b&gt;tonight&lt;/b&gt;?"');
  expect(html).toContain(`property="og:image" content="${baseURL}/og/p/${id}.png"`);
  expect(html).toContain('name="twitter:card" content="summary_large_image"');
  expect(html).toContain('name="robots" content="noindex"');
  expect(html).not.toContain('<b>tonight');
  const manage = await (await request.get(`${baseURL}/p/${id}/manage`)).text();
  expect(manage).not.toContain('tonight');
  const image = await request.get(`${baseURL}/og/p/${id}.png`);
  expect(image.status()).toBe(200);
  expect(image.headers()['content-type']).toBe('image/png');
});

test('6.a the og image loads in the page context under the content security policy', async ({ page, request, baseURL }) => {
  const id = await createPoll(baseURL!, 'Where should we eat tonight?');
  const res = await request.get(`${baseURL}/p/${id}`);
  expect(res.headers()['content-security-policy']).toContain("img-src 'self' data:");
  await page.goto(`/p/${id}`);
  const og = await page.locator('meta[property="og:image"]').getAttribute('content');
  expect(og).toBe(`${baseURL}/og/p/${id}.png`);
  const size = await page.evaluate(
    (src) =>
      new Promise<{ w: number; h: number }>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => reject(new Error('the image did not load'));
        img.src = src;
      }),
    og!,
  );
  expect(size).toEqual({ w: 1200, h: 630 });
});
