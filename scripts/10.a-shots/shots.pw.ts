// The release screenshots, run by scripts/10.a-shots.mts through scripts/10.a-shots/playwright.config.ts.
// It writes PNGs to docs/shots (or $SEALED_SHOTS_OUT) and checks nothing about how they look: the
// release note records that they were read by eye. Data comes from the real server where a state is
// cheap, and from the 8.b mocks where a state needs a prover double or a rich tally.
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { makePollDef } from '@sealed/protocol/testing';
import { test } from '../../e2e/fixtures.js';
import { mockResults, routeStates, seed, settle, unsealedResults, withVault, RESULTS_URL } from '../../e2e/8.b-helpers.js';
import type { RouteState } from '../../e2e/8.b-helpers.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SEALED_SHOTS_OUT ? resolve(process.env.SEALED_SHOTS_OUT) : join(root, 'docs/shots');

test.use({ consoleErrorAllow: [/Failed to load resource: the server responded with a status of 503/] });

/** Tallest shot in css pixels per device; longer pages are cut at this height. */
const MAX_HEIGHT: Record<string, number> = { phone: 2200, desktop: 2400 };

interface Shot {
  name: string;
  /** Extra dark-scheme shot for this project. */
  dark?: 'phone' | 'desktop';
  open(page: Page): Promise<void>;
}

async function ready(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
}

function fromState(states: RouteState[], state: string, name: string, dark?: Shot['dark']): Shot {
  const st = states.find((s) => s.name === state);
  if (!st) throw new Error(`no 8.b state named ${state}`);
  return { name, ...(dark ? { dark } : {}), open: (p) => st.open(p) };
}

test('10.a release screenshots', async ({ browser, baseURL }, info) => {
  test.setTimeout(900_000);
  mkdirSync(out, { recursive: true });
  const s = await seed(browser, info, baseURL!);
  const states = routeStates(s);
  const project = info.project.name;
  const shots: Shot[] = [
    fromState(states, 'home', 'home'),
    {
      name: 'create-more-options',
      open: async (page) => {
        await page.goto('/new');
        await page.getByRole('textbox', { name: 'Question', exact: true }).fill('Where shall we eat on Friday?');
        await page.getByRole('textbox', { name: 'Option 1', exact: true }).fill('Noodles');
        await page.getByRole('textbox', { name: 'Option 2', exact: true }).fill('Tacos');
        await page.getByText('More options', { exact: true }).click();
        await page.getByRole('radio', { name: 'Only people I invite' }).waitFor();
        await ready(page);
      },
    },
    fromState(states, 'manage', 'manage'),
    fromState(states, 'vote ready', 'vote-ready', 'phone'),
    fromState(states, 'vote sealing', 'vote-sealing'),
    fromState(states, 'vote cast', 'vote-cast'),
    fromState(states, 'results sealed', 'results-sealed'),
    {
      name: 'results-open',
      dark: 'desktop',
      open: async (page) => {
        const def = makePollDef();
        await mockResults(page, def, unsealedResults(def, [[1], [0], [1], [2], [1], [1], [0]], 9));
        await page.goto(RESULTS_URL);
        await page.locator('[data-state="unsealed"]').waitFor();
        await ready(page);
      },
    },
    {
      name: 'results-ranked',
      open: async (page) => {
        const def = makePollDef({ questions: [{ kind: 'ranked', prompt: 'Rank the desserts', options: ['Cake', 'Pie', 'Ice cream', 'Fruit'] }] });
        const ballots = [[[0, 1, 2, 3]], [[1, 0, 3, 2]], [[2, 1, 0, 3]], [[1, 2, 0, 3]], [[3, 1, 0, 2]], [[0, 2, 1, 3]], [[1, 3, 2, 0]]];
        await mockResults(page, def, unsealedResults(def, ballots, 8));
        await page.goto(RESULTS_URL);
        await page.locator('[data-state="unsealed"]').waitFor();
        await ready(page);
      },
    },
    fromState(states, 'verify passed', 'verify-passed'),
    fromState(states, 'how', 'how'),
    fromState(states, 'honest', 'honest'),
    fromState(states, 'log', 'log'),
  ];

  for (const shot of shots) {
    const schemes: ('light' | 'dark')[] = shot.dark === project ? ['light', 'dark'] : ['light'];
    for (const scheme of schemes) {
      const person = await withVault(browser, info, baseURL!, s);
      try {
        await person.page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await shot.open(person.page);
        await ready(person.page);
        const file = join(out, `${shot.name}.${project}${scheme === 'dark' ? '.dark' : ''}.png`);
        // The wallpaper is a fixed layer the size of the viewport, so a stitched full page shot would
        // cut it off after the first screen. For the shot only, it is laid over the whole page. Pages
        // longer than the cap are cut there.
        const width = person.page.viewportSize()!.width;
        const height = await person.page.evaluate(() => document.documentElement.scrollHeight);
        // A constructed stylesheet, because the content security policy refuses inline style.
        await person.page.evaluate((h) => {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(`body::before { position: absolute !important; bottom: auto !important; height: ${h}px !important; }`);
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        }, height);
        await settle(person.page);
        await person.page.screenshot({
          path: file,
          fullPage: true,
          clip: { x: 0, y: 0, width, height: Math.min(height, MAX_HEIGHT[project] ?? 2400) },
          animations: 'disabled',
          caret: 'hide',
        });
        process.stdout.write(`shot ${file}\n`);
      } finally {
        await person.close();
      }
    }
  }
});
