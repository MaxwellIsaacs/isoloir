import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import {
  CastBallotRequest,
  JoinRequest,
  RevoteRequest,
  errorBody,
  fromB64u,
  newPollId,
  toB64u,
  type ErrorCode,
  type PollDef,
} from '@sealed/protocol/core';
import { decodeAnswers, deriveAdmin, newAdminSecret, open, verifyBallotSig } from '@sealed/protocol/crypto';
import { makePoll, makePollDef, makeReceipt } from '@sealed/protocol/testing';
import { expect, mockApi, test, type MockHandlers } from './fixtures.js';

const CAST_TITLE = 'Your ballot is sealed and in the log.';
const FIELD = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

interface Server {
  id: string;
  sealSk: Uint8Array;
  commitments: string[];
  joins: string[];
  ballots: string[];
  revotes: string[];
  vaultAtJoin: string | null;
}

interface Setup {
  def?: PollDef;
  status?: 'open' | 'closed' | 'unsealed';
  overrides?: MockHandlers;
}

/** A mocked server that behaves like the real one for the roll: join records, roll returns them. */
async function setup(page: Page, opts: Setup = {}): Promise<Server> {
  const id = newPollId();
  const admin = deriveAdmin(newAdminSecret(), id);
  const def = opts.def ?? makePollDef();
  const s: Server = { id, sealSk: admin.sealSk, commitments: [], joins: [], ballots: [], revotes: [], vaultAtJoin: null };
  const receipt = (seq: number) => makeReceipt({ poll_id: id, seq });
  await mockApi(page, {
    'GET /api/polls/:id': () => ({
      json: makePoll({ poll_id: id, def, seal_pk: toB64u(admin.sealPk), status: opts.status ?? 'open', roll_size: s.commitments.length }),
    }),
    'GET /api/polls/:id/roll': () => ({ json: { commitments: s.commitments, root: FIELD(s.commitments.length + 1000) } }),
    'POST /api/polls/:id/join': async (req) => {
      s.vaultAtJoin = await page.evaluate((pid) => localStorage.getItem(`sealed/v1/${pid}/voter`), id);
      const body = JoinRequest.parse(req.json());
      s.joins.push(req.text());
      s.commitments.push(body.commitment);
      return { status: 201, json: { index: s.commitments.length - 1, receipt: receipt(s.commitments.length) } };
    },
    'POST /api/polls/:id/ballots': (req) => {
      s.ballots.push(req.text());
      return { status: 201, json: { receipt: receipt(100 + s.ballots.length) } };
    },
    'POST /api/polls/:id/revotes': (req) => {
      s.revotes.push(req.text());
      return { status: 201, json: { receipt: receipt(200 + s.revotes.length) } };
    },
    ...opts.overrides,
  });
  return s;
}

/** A prover double installed before the page loads. `hold` keeps the credential back until released. */
async function useDouble(page: Page, hold = false): Promise<void> {
  await page.addInitScript((holdProof: boolean) => {
    const w = window as unknown as Record<string, unknown>;
    const hex = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
    const b64u = (u8: Uint8Array) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    w.__release = release;
    w.__progress = 0.4;
    w.__SEALED_TEST_PROVER__ = {
      warm: async () => undefined,
      commitment: async () => hex(7),
      prepareCredential: async (input: { bkPk: Uint8Array }) => {
        if (holdProof) await gate;
        return { root: hex(2), nullifier: hex(3), bk_pk: b64u(input.bkPk), proof: 'AAAA' };
      },
      progress: () => w.__progress as number,
    };
  }, hold);
}

const release = (page: Page) => page.evaluate(() => (window as unknown as { __release: () => void }).__release());
const option = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name}`) });
const vote = (s: Server, query = '?instant=1') => `/p/${s.id}${query}`;

function decryptAnswers(s: Server, body: string) {
  const ballot = CastBallotRequest.parse(JSON.parse(body));
  const plain = open(fromB64u(ballot.ct), s.sealSk);
  expect(verifyBallotSig(fromB64u(ballot.bk_pk), s.id, fromB64u(ballot.ct), fromB64u(ballot.sig))).toBe(true);
  return { ballot, answers: decodeAnswers(plain) };
}

test.describe('ballot page', () => {
  // Chromium logs every non-2xx answer; the failure tests below provoke them on purpose.
  test.use({ consoleErrorAllow: [/Failed to load resource: (the server responded with a status of (409|403|429|503|404)|net::ERR_FAILED)/] });

  test('4.c REAL PROVER one tap casts a ballot whose request passes the CastBallotRequest schema', async ({ page }) => {
    test.setTimeout(170000);
    const s = await setup(page);
    await page.goto(vote(s));
    await option(page, 'Tacos').click();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: 150000 });
    expect(s.joins).toHaveLength(1);
    expect(s.ballots).toHaveLength(1);
    const { ballot, answers } = decryptAnswers(s, s.ballots[0]!);
    expect(answers).toEqual([1]);
    expect(fromB64u(ballot.proof).length).toBe(14656);
    expect(ballot.nullifier).toMatch(/^0x[0-9a-f]{64}$/);
  });

  test('4.c REAL PROVER tapping before the proof is ready still needs only that one tap', async ({ page }) => {
    test.setTimeout(170000);
    const s = await setup(page);
    await page.goto(vote(s));
    await option(page, 'Noodles').click();
    // The proof cannot be ready this soon: the button says so and nothing has been sent.
    await expect(page.getByRole('button', { name: /Sealing your ballot/ })).toBeVisible();
    expect(s.ballots).toHaveLength(0);
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: 150000 });
    expect(s.ballots).toHaveLength(1);
    expect(decryptAnswers(s, s.ballots[0]!).answers).toEqual([0]);
  });

  test('4.c options are tappable within one second of load and are at least 44 px tall', async ({ page }) => {
    const s = await setup(page);
    await useDouble(page, true);
    await page.goto(vote(s, ''), { waitUntil: 'domcontentloaded' });
    const options = page.locator('button.option');
    await expect(options.first()).toBeVisible({ timeout: 1000 });
    await expect(options).toHaveCount(3);
    for (const b of await options.all()) {
      const box = await b.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    await options.first().click();
    await expect(options.first()).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.spinner, [role="progressbar"][data-indeterminate="true"]')).toHaveCount(0);
  });

  test('4.c the secret and ballot key are in the vault before the join request is sent', async ({ page }) => {
    const s = await setup(page);
    await useDouble(page);
    await page.goto(vote(s));
    await option(page, 'Pizza').click();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    expect(s.vaultAtJoin).not.toBeNull();
    const voter = JSON.parse(s.vaultAtJoin!) as { secret: string; bk_sk: string; bk_pk: string };
    expect(voter.secret).toMatch(/^0x[0-9a-f]{64}$/);
    expect(fromB64u(voter.bk_sk)).toHaveLength(32);
    expect(fromB64u(voter.bk_pk)).toHaveLength(32);
  });

  test('4.c undo within the window sends nothing', async ({ page }) => {
    const s = await setup(page);
    await useDouble(page);
    await page.goto(vote(s, ''));
    await option(page, 'Noodles').click();
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    await expect(page.locator('.vote__line')).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(option(page, 'Noodles')).toHaveAttribute('aria-pressed', 'false');
    await page.waitForTimeout(4600);
    expect(s.ballots).toHaveLength(0);
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toHaveCount(0);

    // Switching the choice inside the window restarts it and sends only the last choice.
    await option(page, 'Noodles').click();
    await option(page, 'Pizza').click();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: 10000 });
    expect(s.ballots).toHaveLength(1);
    expect(decryptAnswers(s, s.ballots[0]!).answers).toEqual([2]);

    // With reduced motion a number replaces the line.
    const t = await setup(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(vote(t, ''));
    await option(page, 'Tacos').click();
    await expect(page.getByText(/Sending in \d/)).toBeVisible();
    await expect(page.locator('.vote__line')).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).click();
  });

  test('4.c the ballot request carries ciphertext and no plaintext choice', async ({ page }) => {
    const s = await setup(page, { def: makePollDef({ questions: [{ kind: 'single', prompt: 'Which?', options: ['Zanzibar', 'Quokka', 'Walrus'] }] }) });
    await useDouble(page);
    await page.goto(vote(s));
    await option(page, 'Quokka').click();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    const body = s.ballots[0]!;
    expect(Object.keys(JSON.parse(body) as object).sort()).toEqual(['bk_pk', 'ct', 'nullifier', 'proof', 'root', 'sig']);
    for (const needle of ['Quokka', 'Zanzibar', 'answers', '"v":1', 'choice']) expect(body).not.toContain(needle);
    const ct = fromB64u(JSON.parse(body).ct as string);
    const text = Buffer.from(ct).toString('latin1');
    for (const needle of ['Quokka', 'answers', '"v":1']) expect(text).not.toContain(needle);
    expect(ct.length).toBeGreaterThanOrEqual(512);
    expect(decryptAnswers(s, body).answers).toEqual([1]);
  });

  test('4.c a return visit shows the cast state and sends no join and no ballot', async ({ page }) => {
    const s = await setup(page);
    await useDouble(page);
    await page.goto(vote(s));
    await option(page, 'Tacos').click();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    const before = { joins: s.joins.length, ballots: s.ballots.length };
    await page.goto('/');
    await page.goto(vote(s, ''));
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    await expect(page.getByText('Tacos', { exact: true })).toBeVisible();
    await expect(page.getByText('Only this browser knows this.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Check my receipt' })).toHaveAttribute('href', `/p/${s.id}/verify`);
    await expect(page.getByRole('link', { name: 'See the results' })).toHaveAttribute('href', `/p/${s.id}/results`);
    await expect(page.locator('button.option')).toHaveCount(0);
    expect({ joins: s.joins.length, ballots: s.ballots.length }).toEqual(before);
  });

  test('4.c several choices and ranked use one cast button and keyboard reordering works', async ({ page }) => {
    const ranked = await setup(page, { def: makePollDef({ questions: [{ kind: 'ranked', prompt: 'Rank them', options: ['Noodles', 'Tacos', 'Pizza'] }] }) });
    await useDouble(page);
    await page.goto(vote(ranked, ''));
    const cast = page.getByRole('button', { name: 'Cast ballot' });
    await expect(cast).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
    await option(page, 'Pizza').click();
    await option(page, 'Noodles').click();
    await option(page, 'Tacos').click();
    await expect(option(page, 'Pizza')).toContainText('Choice 1');
    await expect(option(page, 'Noodles')).toContainText('Choice 2');
    await expect(option(page, 'Tacos')).toContainText('Choice 3');
    // Keyboard only: focus the button and press Enter.
    await page.getByRole('button', { name: 'Move up: Tacos' }).focus();
    await page.keyboard.press('Enter');
    await expect(option(page, 'Tacos')).toContainText('Choice 2');
    await expect(option(page, 'Noodles')).toContainText('Choice 3');
    await page.getByRole('button', { name: 'Move down: Pizza' }).focus();
    await page.keyboard.press('Space');
    await expect(option(page, 'Pizza')).toContainText('Choice 2');
    await expect(option(page, 'Tacos')).toContainText('Choice 1');
    expect(ranked.ballots).toHaveLength(0);
    await cast.click();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    expect(ranked.ballots).toHaveLength(1);
    expect(decryptAnswers(ranked, ranked.ballots[0]!).answers).toEqual([[1, 2, 0]]);

    const multi = await setup(page, { def: makePollDef({ questions: [{ kind: 'multi', prompt: 'Pick two', options: ['Noodles', 'Tacos', 'Pizza'], max_picks: 2 }] }) });
    await page.goto(vote(multi, ''));
    await option(page, 'Pizza').click();
    await option(page, 'Noodles').click();
    await expect(option(page, 'Tacos')).toBeDisabled();
    await page.getByRole('button', { name: 'Cast ballot' }).click();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    expect(multi.ballots).toHaveLength(1);
    expect(decryptAnswers(multi, multi.ballots[0]!).answers).toEqual([[0, 2]]);
  });

  test('4.c a two question poll sends two answers in one ballot', async ({ page }) => {
    const def = makePollDef({
      questions: [
        { kind: 'single', prompt: 'First?', options: ['Alpha', 'Beta'] },
        { kind: 'multi', prompt: 'Second?', options: ['Red', 'Green', 'Blue'] },
      ],
    });
    const s = await setup(page, { def });
    await useDouble(page);
    await page.goto(vote(s, ''));
    const cast = page.getByRole('button', { name: 'Cast ballot' });
    await option(page, 'Beta').click();
    await expect(cast).toBeDisabled();
    await option(page, 'Blue').click();
    await option(page, 'Red').click();
    await cast.click();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    expect(s.ballots).toHaveLength(1);
    expect(decryptAnswers(s, s.ballots[0]!).answers).toEqual([1, [0, 2]]);
  });

  test('4.c revote sends a revote request signed with the same ballot key', async ({ page }) => {
    const s = await setup(page, { def: makePollDef({ revote: true }) });
    await useDouble(page);
    await page.goto(vote(s));
    await option(page, 'Noodles').click();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    await page.getByRole('button', { name: 'Change my vote' }).click();
    await option(page, 'Tacos').click();
    await expect(page.getByText('Tacos', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    expect(s.ballots).toHaveLength(1);
    expect(s.revotes).toHaveLength(1);
    const first = CastBallotRequest.parse(JSON.parse(s.ballots[0]!));
    const rv = RevoteRequest.parse(JSON.parse(s.revotes[0]!));
    expect(rv.nullifier).toBe(first.nullifier);
    expect(verifyBallotSig(fromB64u(first.bk_pk), s.id, fromB64u(rv.ct), fromB64u(rv.sig))).toBe(true);
    expect(decodeAnswers(open(fromB64u(rv.ct), s.sealSk))).toEqual([1]);
  });

  test('4.c invite token in the fragment is used for join and stripped from the url', async ({ page }) => {
    const def = makePollDef({ eligibility: 'invite', max_voters: 2 });
    const s = await setup(page, { def });
    await useDouble(page);
    const token = toB64u(new Uint8Array(16).fill(11));
    await page.goto(`/p/${s.id}?instant=1#i=${token}`);
    await option(page, 'Noodles').click();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    expect(JoinRequest.parse(JSON.parse(s.joins[0]!)).invite_token).toBe(token);
    expect(page.url()).not.toContain('#');
    expect(page.url()).not.toContain(token);
  });

  test('4.c each failure state shows its own message', async ({ page, context }) => {
    const err = (status: number, code: ErrorCode, headers: Record<string, string> = {}) => () => ({
      status,
      headers,
      json: errorBody(code, 'x'),
    });
    interface Row {
      name: string;
      setup: Setup;
      query?: string;
      text: string | RegExp;
      act?: (p: Page) => Promise<void>;
      after?: (p: Page, s: Server) => Promise<void>;
    }
    const tap = async (p: Page) => option(p, 'Noodles').click();
    const flaky = (status: number, code: ErrorCode, headers?: Record<string, string>): MockHandlers => {
      let n = 0;
      return {
        'POST /api/polls/:id/ballots': (req) => {
          void req;
          n++;
          if (n === 1) return err(status, code, headers)();
          return { status: 201, json: { receipt: makeReceipt() } };
        },
      };
    };
    const rows: Row[] = [
      { name: 'closed', setup: { status: 'closed' }, text: 'This poll is closed.' },
      { name: 'roll_full', setup: { overrides: { 'POST /api/polls/:id/join': err(409, 'roll_full') } }, text: 'This poll has all the voters it can hold.' },
      { name: 'invite_required', setup: { def: makePollDef({ eligibility: 'invite', max_voters: 2 }) }, text: 'This poll is by invitation. Open the link you were sent.' },
      {
        name: 'invite_used',
        setup: { def: makePollDef({ eligibility: 'invite', max_voters: 2 }), overrides: { 'POST /api/polls/:id/join': err(409, 'invite_used') } },
        query: '?instant=1#i=AAAAAAAAAAAAAAAAAAAAAA',
        text: 'This invitation has already been used.',
      },
      {
        name: 'rate_limited',
        setup: { overrides: flaky(429, 'rate_limited', { 'retry-after': '3' }) },
        text: /Trying again in \d seconds?\./,
        act: tap,
        after: async (p) => expect(p.getByRole('heading', { name: CAST_TITLE })).toBeVisible({ timeout: 15000 }),
      },
      {
        name: 'verifier_unavailable',
        setup: { overrides: flaky(503, 'verifier_unavailable') },
        text: 'The server cannot check ballots right now.',
        act: tap,
        after: async (p) => {
          await expect(p.getByRole('button', { name: 'Try again' })).toBeVisible();
          await p.getByRole('button', { name: 'Try again' }).click();
          await expect(p.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
        },
      },
      {
        name: 'offline',
        setup: {},
        text: 'The network is not reachable.',
        act: async (p) => {
          await p.route('**/api/polls/*/ballots', (r) => r.abort('failed'));
          await tap(p);
        },
        after: async (p) => {
          await expect(p.getByText('Still trying')).toBeVisible();
          await p.unroute('**/api/polls/*/ballots');
          await p.getByRole('button', { name: 'Try again' }).click();
          await expect(p.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
        },
      },
      { name: 'not_found', setup: { overrides: { 'GET /api/polls/:id': err(404, 'not_found') } }, text: 'We cannot find this poll.' },
    ];
    const seen = new Set<string>();
    for (const row of rows) {
      const p = await context.newPage();
      const s = await setup(p, row.setup);
      await useDouble(p);
      await p.goto(vote(s, row.query ?? '?instant=1'));
      if (row.act) await row.act(p);
      const shown = p.getByText(row.text).first();
      await expect(shown, row.name).toBeVisible();
      const text = (await shown.textContent()) ?? '';
      expect(seen.has(text), `${row.name} reuses another state's message`).toBe(false);
      seen.add(text);
      await row.after?.(p, s);
      await p.close();
    }
    expect(seen.size).toBe(rows.length);
  });

  test('4.c duplicate nullifier is shown as already voted', async ({ page }) => {
    const s = await setup(page, {
      overrides: { 'POST /api/polls/:id/ballots': () => ({ status: 409, json: errorBody('duplicate_nullifier', 'x') }) },
    });
    await useDouble(page);
    await page.goto(vote(s));
    await option(page, 'Noodles').click();
    await expect(page.getByText('This browser has already voted.')).toBeVisible();
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
  });

  test('4.c the ballot page has no axe violations in ready, sealing and cast states', async ({ page }) => {
    const s = await setup(page);
    await useDouble(page, true);
    const scan = async (state: string) => {
      const results = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      expect(results.violations.map((v) => `${state}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    };
    await page.goto(vote(s));
    await expect(page.locator('button.option')).toHaveCount(3);
    await scan('ready');
    await option(page, 'Tacos').click();
    await expect(page.getByRole('button', { name: /Sealing your ballot/ })).toBeVisible();
    await expect(page.getByRole('progressbar')).toBeVisible();
    await scan('sealing');
    await release(page);
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    await scan('cast');
  });

  test('4.c the page works by keyboard alone and announces the cast in a live region', async ({ page }) => {
    const s = await setup(page);
    await useDouble(page);
    await page.goto(vote(s));
    await expect(page.locator('button.option')).toHaveCount(3);
    let reached = false;
    for (let i = 0; i < 30 && !reached; i++) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate(() => /^Pizza/.test(document.activeElement?.textContent ?? ''));
    }
    expect(reached).toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
    await expect(page.locator('#sealed-live')).toHaveText(CAST_TITLE);
    expect(decryptAnswers(s, s.ballots[0]!).answers).toEqual([2]);
  });
});
