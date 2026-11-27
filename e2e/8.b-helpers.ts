// Shared setup for the 8.b specs: a few polls on the real server, mocked states that need a
// prover double or a rich tally, and the in-page measurements both specs use.
import AxeBuilder from '@axe-core/playwright';
import type { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';
import { GetPollResponse, ResultsResponse, newPollId, toB64u } from '@sealed/protocol/core';
import type { PollDef } from '@sealed/protocol/core';
import { deriveAdmin, newAdminSecret } from '@sealed/protocol/crypto';
import { tally } from '@sealed/protocol/tally';
import type { Answer } from '@sealed/protocol/tally';
import { FAKE_KEY, FAKE_POLL_ID, makeCheckpoint, makePoll, makePollDef, makeReceipt } from '@sealed/protocol/testing';
import { expect, mockApi } from './fixtures.js';
import { closePoll, createPoll, newPerson } from './7.a-helpers.js';
import type { Person } from './7.a-helpers.js';

export const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
export const CAST_TITLE = 'Your ballot is sealed and in the log.';
export const SCHEMES = ['light', 'dark'] as const;
export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } as const;

/** A browser context in the phone project's shape, whatever project the spec runs in. */
export async function phoneContext(browser: Browser, baseURL: string, extra: Parameters<Browser['newContext']>[0] = {}): Promise<BrowserContext> {
  return browser.newContext({ baseURL, ...PHONE, ...extra });
}

export interface Seed {
  /** Storage with the organiser's vault, so manage pages open. */
  state: Awaited<ReturnType<BrowserContext['storageState']>>;
  /** An open poll with sealed results. */
  openId: string;
  /** A closed poll whose results were opened. */
  closedId: string;
}

/** Two polls on the real server, created through the interface the way a person does. */
export async function seed(browser: Browser, info: TestInfo, baseURL: string): Promise<Seed> {
  const organiser = await newPerson(browser, info, baseURL);
  try {
    const open = await createPoll(organiser.page, { question: 'Where shall we eat on Friday?', options: ['Noodles', 'Tacos', 'Pizza'] });
    const closed = await createPoll(organiser.page, { question: 'Which day suits you?', options: ['Friday', 'Saturday'] });
    await closePoll(organiser.page, closed.id);
    const state = await organiser.context.storageState();
    return { state, openId: open.id, closedId: closed.id };
  } finally {
    await organiser.close();
  }
}

/** Opens a context that holds the seeded vault. */
export function withVault(browser: Browser, info: TestInfo, baseURL: string, s: Seed): Promise<Person> {
  return newPerson(browser, info, baseURL, { storageState: s.state });
}

// ---------------------------------------------------------------------------------------------
// Mocked states

const FIELD = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

/** A prover double. `hold` keeps the credential back until window.__release() is called. */
export async function useDouble(page: Page, hold = false): Promise<void> {
  await page.addInitScript((holdProof: boolean) => {
    const w = window as unknown as Record<string, unknown>;
    const hex = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
    const b64u = (u8: Uint8Array) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    w.__release = release;
    w.__SEALED_TEST_PROVER__ = {
      warm: async () => undefined,
      commitment: async () => hex(7),
      prepareCredential: async (input: { bkPk: Uint8Array }) => {
        if (holdProof) await gate;
        return { root: hex(2), nullifier: hex(3), bk_pk: b64u(input.bkPk), proof: 'AAAA' };
      },
      progress: () => 0.4,
    };
  }, hold);
}

/** A mocked ballot server for one poll. Returns the poll id. */
export async function mockVote(page: Page, def: PollDef = makePollDef()): Promise<string> {
  const id = newPollId();
  const admin = deriveAdmin(newAdminSecret(), id);
  const commitments: string[] = [];
  await mockApi(page, {
    'GET /api/polls/:id': () => ({
      json: GetPollResponse.parse(makePoll({ poll_id: id, def, seal_pk: toB64u(admin.sealPk), status: 'open', roll_size: commitments.length })),
    }),
    'GET /api/polls/:id/roll': () => ({ json: { commitments, root: FIELD(commitments.length + 1000) } }),
    'POST /api/polls/:id/join': (req) => {
      const body = req.json() as { commitment: string };
      commitments.push(body.commitment);
      return { status: 201, json: { index: commitments.length - 1, receipt: makeReceipt({ poll_id: id, seq: commitments.length }) } };
    },
    'POST /api/polls/:id/ballots': () => ({ status: 201, json: { receipt: makeReceipt({ poll_id: id, seq: 100 }) } }),
  });
  return id;
}

export const OPTS = ['Noodles', 'Tacos', 'Pizza'];

export function unsealedResults(def: PollDef, ballots: (Answer[] | null)[], roll: number): ResultsResponse {
  return {
    status: 'unsealed',
    ballot_count: ballots.length,
    roll_size: roll,
    tally: tally(def.questions, ballots, roll),
    checkpoint: makeCheckpoint({ poll_id: FAKE_POLL_ID, size: 40 }),
  };
}

export interface ResultsMock {
  /** Replaces what the next read answers with. */
  use(next: ResultsResponse): void;
}

/** Mocks the poll and results reads, and a quiet event stream, for the fixed poll id. */
export async function mockResults(page: Page, def: PollDef, first: ResultsResponse, opts: { delayMs?: number } = {}): Promise<ResultsMock> {
  let current = first;
  await mockApi(page, {
    'GET /.well-known/sealed-key.json': { json: { key_id: '0123456789abcdef', pk: FAKE_KEY, alg: 'ed25519' } },
    'GET /api/polls/:id/events': { body: ': connected\n\n', headers: { 'content-type': 'text/event-stream' } },
    'GET /api/polls/:id': async () => {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      return { json: GetPollResponse.parse(makePoll({ poll_id: FAKE_POLL_ID, def, status: current.status, ballot_count: current.ballot_count, roll_size: current.roll_size })) };
    },
    'GET /api/polls/:id/results': async () => {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      return { json: ResultsResponse.parse(current) };
    },
  });
  return { use: (next) => (current = next) };
}

/** Replaces EventSource with one a test drives through window.__emit({...}). */
export async function fakeEventSource(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const sources: { listeners: Record<string, ((e: { data: string }) => void)[]> }[] = [];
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

/** A poll with a ranked question, for a rich unsealed page. */
export function richDef(): PollDef {
  return makePollDef({
    questions: [
      { kind: 'single', prompt: 'Where shall we eat?', options: OPTS },
      { kind: 'ranked', prompt: 'Rank the desserts', options: ['Cake', 'Pie', 'Ice cream'] },
    ],
  });
}
export const richBallots: Answer[][] = [
  [0, [0, 1, 2]],
  [0, [1, 2, 0]],
  [1, [2, 1, 0]],
  [2, [2, 0, 1]],
];

export const RESULTS_URL = `/p/${FAKE_POLL_ID}/results`;

// ---------------------------------------------------------------------------------------------
// Every route and state

export interface RouteState {
  name: string;
  /** Opens the state on a page of a context that holds the seeded vault. Resolves once the state is on screen. */
  open(page: Page): Promise<void>;
  /** True when the state needs a page with a mocked server. */
  mocked?: boolean;
  /** True when the state is a screen of its own with no data behind it. */
  static?: boolean;
}

async function ready(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
}

/** Every route and state the interface has, as open() functions. */
export function routeStates(s: Seed): RouteState[] {
  // SEALED_8B_ONLY="home|manage" narrows a local run to the states whose names match.
  const only = process.env.SEALED_8B_ONLY ? new RegExp(process.env.SEALED_8B_ONLY) : null;
  return allStates(s).filter((st) => !only || only.test(st.name));
}

function allStates(s: Seed): RouteState[] {
  const poll = (path: string, wait: (p: Page) => Promise<unknown>) => async (page: Page) => {
    await page.goto(path);
    await wait(page);
    await ready(page);
  };
  return [
    { name: 'home', static: true, open: poll('/', (p) => p.getByRole('heading', { level: 1 }).waitFor()) },
    { name: 'new', static: true, open: poll('/new', (p) => p.getByRole('textbox', { name: 'Question', exact: true }).waitFor()) },
    {
      name: 'vote ready',
      mocked: true,
      open: async (page) => {
        await useDouble(page, true);
        const id = await mockVote(page);
        await page.goto(`/p/${id}?instant=1`);
        await page.getByRole('button', { name: /^Noodles/ }).waitFor();
        await ready(page);
      },
    },
    {
      name: 'vote sealing',
      mocked: true,
      open: async (page) => {
        await useDouble(page, true);
        const id = await mockVote(page);
        await page.goto(`/p/${id}?instant=1`);
        await page.getByRole('button', { name: /^Noodles/ }).click();
        await page.getByRole('button', { name: /Sealing your ballot/ }).waitFor();
        await ready(page);
      },
    },
    {
      name: 'vote cast',
      mocked: true,
      open: async (page) => {
        await useDouble(page);
        const id = await mockVote(page);
        await page.goto(`/p/${id}?instant=1`);
        await page.getByRole('button', { name: /^Noodles/ }).click();
        await page.getByRole('heading', { name: CAST_TITLE }).waitFor();
        await ready(page);
      },
    },
    { name: 'results sealed', open: poll(`/p/${s.openId}/results`, (p) => p.locator('[data-state="sealed"]').waitFor()) },
    {
      name: 'results unsealed',
      mocked: true,
      open: async (page) => {
        const def = richDef();
        await mockResults(page, def, unsealedResults(def, richBallots, 6));
        await page.goto(RESULTS_URL);
        await page.locator('[data-state="unsealed"]').waitFor();
        await ready(page);
      },
    },
    { name: 'manage', open: poll(`/p/${s.openId}/manage`, (p) => p.getByRole('textbox', { name: 'Voter link' }).waitFor()) },
    { name: 'verify idle', open: poll(`/p/${s.openId}/verify`, (p) => p.getByRole('button', { name: 'Recount in this browser' }).waitFor()) },
    {
      name: 'verify passed',
      open: async (page) => {
        await page.goto(`/p/${s.closedId}/verify?recount=1`);
        await expect(page.locator('[data-phase="finished"]')).toBeVisible({ timeout: 110000 });
        await ready(page);
      },
    },
    { name: 'how', static: true, open: poll('/how', (p) => p.getByRole('heading', { level: 1 }).waitFor()) },
    { name: 'honest', static: true, open: poll('/honest', (p) => p.getByRole('heading', { level: 1 }).waitFor()) },
    { name: 'log', open: poll('/log', (p) => p.getByRole('heading', { level: 1 }).waitFor()) },
    { name: 'not found', static: true, open: poll('/no/such/page', (p) => p.locator('[data-not-found]').waitFor()) },
  ];
}

// ---------------------------------------------------------------------------------------------
// Measurements

/** Waits for every running transition and animation to finish, so colours are read at rest. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  await page.waitForTimeout(60);
}


export async function axeViolations(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page: page as never }).withTags(TAGS).analyze();
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

/**
 * Elements that stick out past the right edge of the viewport, ignoring anything inside a box that
 * scrolls on purpose or is hidden. Also reports a page-level horizontal scroll.
 */
export async function horizontalOverflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > width + 1) out.push(`page scrolls: ${document.documentElement.scrollWidth} > ${width}`);
    const scrolls = (el: Element) => {
      for (let n: Element | null = el.parentElement; n && n !== document.body; n = n.parentElement) {
        const o = getComputedStyle(n).overflowX;
        if (o === 'auto' || o === 'scroll') return true;
      }
      return false;
    };
    for (const el of document.body.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width <= 2 && r.height <= 2) continue; // the sr-only clip box
      if (el.closest('.sr-only')) continue;
      if (el.closest('details:not([open])') && !el.closest('summary')) continue;
      if (r.right > width + 1 || r.left < -1) {
        if (scrolls(el)) continue;
        out.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).split(' ')[0]} ${Math.round(r.left)}..${Math.round(r.right)} of ${width}: ${(el.textContent ?? '').trim().slice(0, 30)}`);
      }
    }
    return out.slice(0, 8);
  });
}
