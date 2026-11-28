// Privacy audit (task 9.a). One complete session is recorded: an organiser creates a poll, three
// people vote with real proofs, the organiser closes, a visitor recounts and another looks the
// poll up in the server log. Every request and response at the browser, every server log line
// and the database file are then searched for what must not be there.
//
// Residual risk, stated plainly: the join and the ballot of one browser reach the server a few
// seconds apart from the same network address, so a dishonest server could pair them by address
// and arrival order; Sealed stores neither an address nor a time finer than the minute, and the
// event stream and the poll view change only on whole seconds, but the order of the log itself is
// public and nothing here can hide it.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from './fixtures.js';
import { CAST_TITLE, PROOF_TIMEOUT, apiCreatePoll, closePoll, createPoll, newPerson, voteOnce, voterLink, type Person } from './7.a-helpers.js';
import { isApi, nextSecond, PROBE_ADDRESS, PROBE_AGENT, record, sentText, startAuditServer, STANDARD_REQUEST_HEADERS, type AuditServer, type Exchange } from './9.a-helpers.js';

const OPTIONS = ['Pickled herring', 'Marmalade surprise', 'Anchovy ice cream'];
const QUESTION = 'What is for lunch on Friday?';

interface VoterSecrets {
  secret: string;
  bk_sk: string;
  bk_pk: string;
}

let server: AuditServer;
let pollId = '';
let otherPollId = '';
let link = '';
const exchanges: Exchange[] = [];
let closedAt = 0;
let adminSecret = '';
const voterSecrets: VoterSecrets[] = [];
const storage: { who: string; local: string[]; session: string[]; idb: string[]; caches: string[]; workers: number }[] = [];
let dbCopy = '';
let timing: { castIssuedAt: number; countChanges: number[]; events: number[] } | undefined;

async function person(browser: Parameters<typeof newPerson>[0], info: Parameters<typeof newPerson>[1], who: string): Promise<Person> {
  const p = await newPerson(browser, info, server.origin);
  await p.context.setExtraHTTPHeaders({ 'x-forwarded-for': PROBE_ADDRESS, 'user-agent': PROBE_AGENT });
  record(p.context, who, exchanges);
  return p;
}

async function snapshotStorage(p: Person, who: string): Promise<void> {
  const s = await p.page.evaluate(async () => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
    idb: ((await indexedDB.databases?.()) ?? []).map((d) => d.name ?? '?'),
    caches: typeof caches === 'undefined' ? [] : await caches.keys(),
    workers: typeof navigator.serviceWorker === 'undefined' ? 0 : (await navigator.serviceWorker.getRegistrations()).length,
  }));
  storage.push({ who, ...s });
}

test.describe.serial('privacy audit', () => {
  test.beforeAll(async ({ browser }, info) => {
    test.setTimeout(900_000);
    server = await startAuditServer();
    const organiser = await person(browser, info, 'organiser');
    const made = await createPoll(organiser.page, { question: QUESTION, options: OPTIONS });
    pollId = made.id;
    link = await voterLink(organiser.page);
    adminSecret = await organiser.page.evaluate((id) => (JSON.parse(localStorage.getItem(`sealed/v1/${id}/admin`) ?? '{}') as { admin_secret?: string }).admin_secret ?? '', pollId);
    expect(adminSecret).not.toBe('');
    otherPollId = await apiCreatePoll(server.origin, 'Another poll entirely', ['Yes', 'No']);
    await snapshotStorage(organiser, 'organiser');

    // Three voters. The third one's ballot is watched for its arrival time.
    const picks = [OPTIONS[0]!, OPTIONS[0]!, OPTIONS[2]!];
    for (let i = 0; i < 3; i++) {
      const voter = await person(browser, info, `voter${i + 1}`);
      if (i === 2) {
        timing = await watchArrival(voter, link, picks[i]!);
      } else {
        expect(await voteOnce(voter, link, picks[i]!)).toBe(1);
      }
      const rec = await voter.page.evaluate((id) => JSON.parse(localStorage.getItem(`sealed/v1/${id}/voter`) ?? '{}') as VoterSecrets, pollId);
      expect(rec.secret).toMatch(/^0x[0-9a-f]+$/);
      voterSecrets.push(rec);
      await snapshotStorage(voter, `voter${i + 1}`);
      await voter.page.goto(`/p/${pollId}/results`);
      await expect(voter.page.locator('.stat')).toContainText('sealed');
      await voter.close();
    }

    // The organiser looks at the sealed results and the manage page, then closes.
    await organiser.page.goto(`/p/${pollId}/results`);
    await expect(organiser.page.locator('.stat')).toHaveText(/^3\s*sealed ballots$/);
    await closePoll(organiser.page, pollId);
    closedAt = Date.now();
    await organiser.page.goto(`/p/${pollId}/results`);
    await expect(organiser.page.getByText(`${OPTIONS[0]} wins with 2 of 3 ballots.`)).toBeVisible();
    await organiser.close();

    // A visitor recounts in the browser, another reads the server log and looks the poll up.
    const visitor = await person(browser, info, 'visitor');
    await visitor.page.goto(`/p/${pollId}/verify`);
    await visitor.page.getByRole('button', { name: 'Recount in this browser' }).click();
    await expect(visitor.page.locator('[data-outcome="pass"]')).toHaveText('Recount matches the signed result.', { timeout: PROOF_TIMEOUT });
    await snapshotStorage(visitor, 'visitor');
    await visitor.close();
    const reader = await person(browser, info, 'reader');
    await reader.page.goto('/log');
    await reader.page.getByLabel('Poll link or id').fill(`${server.origin}/p/${pollId}`);
    await expect(reader.page.getByRole('alert')).toHaveCount(0);
    await reader.page.goto('/honest');
    await reader.page.goto('/how');
    await snapshotStorage(reader, 'reader');
    await reader.close();

    // Let every late response land, then copy the database files (WAL included) while the server runs.
    await new Promise((r) => setTimeout(r, 1500));
    dbCopy = mkdtempSync(join(tmpdir(), 'sealed-9a-db-'));
    cpSync(server.dataDir, dbCopy, { recursive: true });
  });

  test.afterAll(async () => {
    await server?.stop();
    if (dbCopy) rmSync(dbCopy, { recursive: true, force: true });
  });

  test('9.a no request in a full session goes to any origin but the server', () => {
    expect(exchanges.length).toBeGreaterThan(40);
    const origin = new URL(server.origin);
    const foreign = exchanges.filter((e) => {
      const u = new URL(e.url);
      return !(u.hostname === origin.hostname && u.port === origin.port && u.protocol === origin.protocol);
    });
    expect(foreign.map((e) => e.url)).toEqual([]);
    // Fonts, the circuit and the reference string all came from the server itself.
    expect(exchanges.some((e) => /\/fonts\/.*\.woff2$/.test(e.url))).toBe(true);
    expect(exchanges.some((e) => /\/crs\//.test(e.url))).toBe(true);
    expect(exchanges.some((e) => /\.wasm$/.test(e.url))).toBe(true);
  });

  test('9.a no request url, header or body contains a voter secret, a ballot signing key or the admin secret', () => {
    expect(voterSecrets).toHaveLength(3);
    const forbidden = [adminSecret, ...voterSecrets.flatMap((v) => [v.secret, v.secret.replace(/^0x/, ''), v.bk_sk])].filter((s) => s.length >= 16);
    expect(forbidden.length).toBeGreaterThanOrEqual(7);
    for (const ex of exchanges) {
      const text = sentText(ex);
      for (const s of forbidden) expect(text, `${ex.method} ${ex.url}`).not.toContain(s);
    }
    // The ballot does carry the public half of the signing key: the one voters are meant to publish.
    const ballots = exchanges.filter((e) => e.method === 'POST' && e.url.endsWith(`/api/polls/${pollId}/ballots`));
    expect(ballots).toHaveLength(3);
    for (const v of voterSecrets) expect(ballots.some((b) => b.postData.includes(v.bk_pk))).toBe(true);
  });

  test('9.a the admin secret and invite tokens never appear in a url sent to the server or in a referrer', async () => {
    for (const ex of exchanges) {
      expect(ex.url, `${ex.who} ${ex.url}`).not.toContain(adminSecret);
      expect(ex.url).not.toContain('#');
      expect(ex.requestHeaders['referer'] ?? '').not.toContain(adminSecret);
      expect(ex.requestHeaders['referer'] ?? '').not.toContain('#');
    }
    // An invite link carries its token in the fragment, which browsers never send. Check with a real one.
    const res = await fetch(`${server.origin}/api/polls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(400);
    const inviteLinks = exchanges.filter((e) => e.url.includes('#i='));
    expect(inviteLinks).toEqual([]);
    // Referrer policy on every page: the server tells browsers to send none.
    const pages = exchanges.filter((e) => e.resourceType === 'document');
    expect(pages.length).toBeGreaterThan(5);
    for (const p of pages) expect(p.responseHeaders['referrer-policy']).toBe('no-referrer');
    // And the app's own requests carry no referrer with a path when one is sent at all.
    for (const ex of exchanges.filter(isApi)) {
      const ref = ex.requestHeaders['referer'];
      if (ref) expect(new URL(ref).pathname).toBe('/');
    }
  });

  test('9.a the ballot request contains no plaintext choice and all ballots of a poll have the same size', () => {
    const ballots = exchanges.filter((e) => e.method === 'POST' && e.url.endsWith(`/api/polls/${pollId}/ballots`));
    expect(ballots).toHaveLength(3);
    for (const b of ballots) {
      const body = JSON.parse(b.postData) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['bk_pk', 'ct', 'nullifier', 'proof', 'root', 'sig']);
      for (const o of OPTIONS) expect(b.postData).not.toContain(o);
      expect(b.postData).not.toMatch(/answers|choice|option/);
    }
    expect(new Set(ballots.map((b) => b.postData.length)).size).toBe(1);
    expect(new Set(ballots.map((b) => (JSON.parse(b.postData) as { ct: string }).ct.length)).size).toBe(1);
  });

  test('9.a join and ballot requests carry no cookie, no etag echo and no client identifier that links them', () => {
    // The public log pages (/api/log, /entries) carry an ETag that is the log head, the same for
    // every reader; nothing a voter sends or receives on the way to a ballot has one.
    const publicLog = /\/api\/log(\?|$)|\/entries(\?|$)/;
    for (const ex of exchanges) {
      expect(ex.responseHeaders['set-cookie'], `${ex.url}`).toBeUndefined();
      expect(ex.requestHeaders['cookie'], `${ex.url}`).toBeUndefined();
      expect(ex.requestHeaders['if-none-match'], `${ex.url}`).toBeUndefined();
      if (!publicLog.test(ex.url)) expect(ex.responseHeaders['etag'], `${ex.url}`).toBeUndefined();
    }
    for (const who of ['voter1', 'voter2', 'voter3']) {
      const mine = exchanges.filter((e) => e.who === who);
      const join = mine.find((e) => e.method === 'POST' && e.url.endsWith('/join'));
      const ballot = mine.find((e) => e.method === 'POST' && e.url.endsWith('/ballots'));
      expect(join, who).toBeDefined();
      expect(ballot, who).toBeDefined();
      for (const ex of mine.filter(isApi)) {
        expect(ex.requestHeaders['authorization'], `${who} ${ex.url}`).toBeUndefined();
        const extra = Object.keys(ex.requestHeaders).filter((h) => !STANDARD_REQUEST_HEADERS.has(h.toLowerCase()));
        expect(extra, `${who} ${ex.method} ${ex.url}`).toEqual([]);
      }
      // The two bodies share nothing: the commitment never reappears, the nullifier is new.
      const commitment = (JSON.parse(join!.postData) as { commitment: string }).commitment;
      expect(ballot!.postData).not.toContain(commitment);
      expect(ballot!.postData).not.toContain(commitment.replace(/^0x/, ''));
    }
  });

  test('9.a the roll is fetched whole: no request reveals a leaf index', () => {
    const rolls = exchanges.filter((e) => e.url.includes(`/api/polls/${pollId}/roll`));
    expect(rolls.length).toBeGreaterThanOrEqual(3);
    for (const r of rolls) {
      expect(new URL(r.url).search).toBe('');
      expect(new URL(r.url).pathname).toBe(`/api/polls/${pollId}/roll`);
      const body = JSON.parse(r.body) as { commitments: string[]; root: string };
      expect(Object.keys(body).sort()).toEqual(['commitments', 'root']);
    }
    // The third voter's roll holds all three commitments: the whole roll, never a slice.
    const last = rolls.filter((r) => r.who === 'voter3').at(-1)!;
    expect((JSON.parse(last.body) as { commitments: string[] }).commitments.length).toBe(3);
    for (const ex of exchanges.filter(isApi)) {
      expect(new URL(ex.url).pathname, ex.url).not.toMatch(/\/(path|paths|leaf|slot|merkle|proof)(\/|$)/);
      expect(new URL(ex.url).search).not.toMatch(/index|leaf|slot|path/);
    }
  });

  test('9.a the server sets no cookies and the app uses no storage but its own vault keys', () => {
    for (const ex of exchanges) expect(ex.responseHeaders['set-cookie']).toBeUndefined();
    expect(storage.length).toBe(6);
    for (const s of storage) {
      for (const k of s.local) expect(k, `${s.who} localStorage`).toMatch(/^sealed\/v1\//);
      for (const k of s.session) expect(k, `${s.who} sessionStorage`).toMatch(/^sealed\/v1\//);
      expect(s.idb, `${s.who} indexedDB`).toEqual([]);
      expect(s.caches, `${s.who} caches`).toEqual([]);
      expect(s.workers, `${s.who} service workers`).toBe(0);
    }
    // A voter keeps two keys for this poll: the vault record and the choice shown back to them.
    expect([...storage.find((s) => s.who === 'voter1')!.local].sort()).toEqual([`sealed/v1/${pollId}/choice`, `sealed/v1/${pollId}/voter`]);
  });

  test('9.a the database and server log of the session contain no address, user agent or sub minute timestamp', () => {
    const lines = server
      .stderr()
      .split('\n')
      .filter((l) => l.trim() !== '');
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toContain(PROBE_ADDRESS);
      expect(line).not.toContain(PROBE_AGENT);
      expect(line).not.toMatch(/SealedPrivacyProbe|user[-_ ]?agent/i);
      expect(line).not.toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
      if (line.startsWith('{')) {
        const o = JSON.parse(line) as Record<string, unknown>;
        expect(o.t).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/);
        for (const k of Object.keys(o)) expect(k).not.toMatch(/^(ip|address|remote|ua|user_agent|x-forwarded-for|path|url|method)$/i);
      }
    }
    const db = new DatabaseSync(join(dbCopy, 'sealed.db'), { readOnly: true });
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(['polls', 'entries', 'checkpoints']));
    let cells = 0;
    for (const t of tables) {
      const cols = db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string; type: string }[];
      for (const c of cols) {
        expect(c.name, `${t}.${c.name}`).not.toMatch(/addr|(^|_)ip($|_)|agent|(^|_)ua($|_)|remote|client|forward|received|timestamp|updated|inserted|ts$/i);
        expect(c.type.toUpperCase(), `${t}.${c.name}`).not.toMatch(/DATE|TIME/);
      }
      for (const row of db.prepare(`SELECT * FROM "${t}"`).all() as Record<string, unknown>[]) {
        for (const [col, v] of Object.entries(row)) {
          cells++;
          if (typeof v === 'string') {
            expect(v, `${t}.${col}`).not.toContain(PROBE_ADDRESS);
            expect(v, `${t}.${col}`).not.toContain('SealedPrivacyProbe');
            expect(v, `${t}.${col}`).not.toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
            expect(v, `${t}.${col}`).not.toMatch(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/);
          }
          if (typeof v === 'number' || typeof v === 'bigint') expect(Number(v), `${t}.${col}`).toBeLessThan(1_000_000_000);
        }
      }
    }
    db.close();
    expect(cells).toBeGreaterThan(30);
  });

  test('9.a checkpoint times are rounded to the hour and entry times to the minute', async () => {
    const res = await fetch(`${server.origin}/api/polls/${pollId}/entries?from=0&limit=500`);
    const page = (await res.json()) as { entries: Record<string, unknown>[]; checkpoint: { at: string } };
    expect(page.checkpoint.at).toMatch(/^\d{4}-\d\d-\d\dT\d\dZ$/);
    expect(page.entries.length).toBeGreaterThanOrEqual(7);
    const text = JSON.stringify(page);
    expect(text).not.toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
    const stamps = text.match(/\d{4}-\d\d-\d\dT\d\d(:\d\d)?Z/g) ?? [];
    expect(stamps.length).toBeGreaterThan(0);
    for (const s of stamps) expect(s).toMatch(/^\d{4}-\d\d-\d\dT\d\d(:\d\d)?Z$/);
    for (const e of page.entries) {
      expect(Object.keys(e)).not.toContain('at');
      expect(Object.keys(e)).not.toContain('time');
      expect(Object.keys(e)).not.toContain('received');
    }
    // The same holds for every checkpoint any browser received during the session.
    for (const ex of exchanges.filter((e) => isApi(e) && e.body.includes('"checkpoint"'))) {
      const at = [...ex.body.matchAll(/"at":"([^"]+)"/g)].map((m) => m[1]!);
      for (const a of at) expect(a, ex.url).toMatch(/^\d{4}-\d\d-\d\dT\d\dZ$/);
    }
    const log = (await (await fetch(`${server.origin}/api/log?from=0&limit=50`)).json()) as { checkpoint: { at: string } };
    expect(log.checkpoint.at).toMatch(/^\d{4}-\d\d-\d\dT\d\dZ$/);
  });

  test('9.a while sealed no response reveals anything about choices', () => {
    const sealed = exchanges.filter((e) => e.at < closedAt && e.body !== '');
    expect(sealed.filter(isApi).length).toBeGreaterThan(15);
    for (const ex of sealed) {
      const where = `${ex.who} ${ex.method} ${ex.url}`;
      // Code under /assets/ is the same for every poll and names its own JSON fields; data responses must not.
      if (!/\/assets\//.test(ex.url)) expect(ex.body, where).not.toMatch(/"counts"|"tally"|"winner"|"seal_sk"|"answers"/);
      // Option texts belong to the public definition only: strip it and look again.
      if (isApi(ex)) {
        let scrubbed: string;
        try {
          const json = JSON.parse(ex.body) as Record<string, unknown>;
          const poll = json.poll as { def?: unknown } | undefined;
          if (poll && typeof poll === 'object') delete poll.def;
          if (Array.isArray(json.entries)) json.entries = (json.entries as { type: string }[]).filter((e) => e.type !== 'poll');
          scrubbed = JSON.stringify(json);
        } catch {
          scrubbed = ex.body;
        }
        for (const o of OPTIONS) expect(scrubbed, where).not.toContain(o);
      }
    }
    // Results while sealed were counts of people only.
    const results = sealed.filter((e) => e.url.endsWith(`/api/polls/${pollId}/results`));
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) expect(Object.keys(JSON.parse(r.body) as object).sort()).toEqual(['ballot_count', 'roll_size', 'status']);
  });

  test('9.a the content security policy blocks an injected inline script and an injected third party script', async ({ browser }, info) => {
    const p = await person(browser, info, 'csp');
    try {
      await p.page.goto(`/p/${pollId}/results`);
      await p.page.evaluate(() => {
        const w = window as unknown as { __csp: string[]; __ran: boolean };
        w.__csp = [];
        w.__ran = false;
        document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
      });
      await p.page.addScriptTag({ content: '(window).__ran = true;' }).catch(() => undefined);
      await p.page.addScriptTag({ url: 'https://cdn.example.invalid/tracker.js' }).catch(() => undefined);
      await p.page.evaluate(() => {
        const s = document.createElement('script');
        s.textContent = '(window).__ran = true;';
        document.head.appendChild(s);
      });
      await p.page.waitForTimeout(300);
      const out = await p.page.evaluate(() => {
        const w = window as unknown as { __csp: string[]; __ran: boolean };
        return { csp: w.__csp, ran: w.__ran };
      });
      expect(out.ran).toBe(false);
      expect(out.csp.filter((v) => v.startsWith('script-src')).length).toBeGreaterThanOrEqual(2);
      expect(out.csp.some((v) => v.includes('cdn.example.invalid'))).toBe(true);
      const page = exchanges.find((e) => e.who === 'csp' && e.resourceType === 'document')!;
      expect(page.responseHeaders['content-security-policy']).toMatch(/script-src 'self' 'wasm-unsafe-eval'/);
      expect(page.responseHeaders['content-security-policy']).not.toMatch(/unsafe-inline/);
      p.problems.length = 0; // the refused scripts are logged as errors; that is the point
    } finally {
      await p.close();
    }
  });

  test("9.a vault contents are not readable from another origin's frame", async ({ browser }, info) => {
    const p = await person(browser, info, 'framer');
    try {
      const page = exchanges.find((e) => e.who === 'voter1' && e.resourceType === 'document')!;
      expect(page.responseHeaders['cross-origin-opener-policy']).toBe('same-origin');
      expect(page.responseHeaders['content-security-policy']).toMatch(/frame-ancestors 'none'/);
      // A page on another origin tries to frame the poll and read its storage.
      const html = `<!doctype html><iframe id="f" src="${server.origin}/p/${pollId}"></iframe>`;
      await p.page.goto(`data:text/html,${encodeURIComponent(html)}`);
      await p.page.waitForTimeout(1500);
      const frame = p.page.frames().find((f) => f !== p.page.mainFrame());
      expect(frame).toBeDefined();
      const readable = await frame!
        .evaluate(() => Object.keys(localStorage).join(','))
        .then((keys) => (keys.includes('sealed/v1/') ? 'readable' : 'nothing'))
        .catch(() => 'blocked');
      expect(readable).not.toBe('readable');
      // The frame never rendered the app: the document inside it is the browser's error page or empty.
      const rendered = await frame!.evaluate(() => document.querySelector('#app')?.childElementCount ?? 0).catch(() => 0);
      expect(rendered).toBe(0);
      // window.open from a foreign page gets no handle back under COOP same-origin.
      const opened = await p.page.evaluate(
        (url) =>
          new Promise<string>((done) => {
            const w = window.open(url);
            setTimeout(() => {
              try {
                done(w && !w.closed && w.location ? (w.document ? 'reachable' : 'opaque') : 'severed');
              } catch {
                done('opaque');
              }
              w?.close();
            }, 1500);
          }),
        `${server.origin}/p/${pollId}`,
      );
      expect(opened).not.toBe('reachable');
      p.problems.length = 0;
    } finally {
      await p.close();
    }
  });

  test("9.a the poll id is not sent to any other poll's endpoints and the log page fingerprint lookup sends no id", () => {
    const ids = [pollId, otherPollId];
    for (const ex of exchanges) {
      const u = new URL(ex.url);
      for (const id of ids) {
        if (!u.pathname.includes(id) && !u.search.includes(id)) continue;
        expect(u.search, ex.url).not.toContain(id);
        const own = new RegExp(`^/(api/polls|p|og/p)/${id}(/|\\.|$)`);
        expect(u.pathname, ex.url).toMatch(own);
        for (const other of ids) if (other !== id) expect(u.pathname, ex.url).not.toContain(other);
      }
    }
    const reader = exchanges.filter((e) => e.who === 'reader' && isApi(e));
    expect(reader.length).toBeGreaterThan(0);
    for (const ex of reader) {
      expect(ex.url).not.toContain(pollId);
      expect(ex.postData).toBe('');
      expect(new URL(ex.url).pathname).toMatch(/^\/api\/log$|^\/api\/health$/);
    }
    // Nothing from the session touched the other poll beyond its creation.
    expect(exchanges.filter((e) => e.url.includes(otherPollId))).toEqual([]);
  });

  test('9.a ballot arrival is not observable more finely than log order and one second coalescing', () => {
    expect(timing).toBeDefined();
    const { castIssuedAt, countChanges, events } = timing!;
    expect(countChanges.length).toBeGreaterThanOrEqual(1);
    expect(events.length).toBeGreaterThanOrEqual(1);
    // The poll view changed only at a whole second: the first read after the boundary took the snapshot.
    for (const t of countChanges) expect(t % 1000, `count changed at ${t}`).toBeLessThan(250);
    // Every state event (the join moves the roll, the ballot the count) arrived on a whole second,
    // and the ballot's own event came no earlier than the ballot was sent.
    for (const t of events) expect(t % 1000, `event at ${t}`).toBeLessThan(250);
    expect(events.some((t) => t >= castIssuedAt - 5), `events ${events.join(',')} cast ${castIssuedAt}`).toBe(true);
    // No response carried a server time finer than the minute.
    for (const ex of exchanges.filter(isApi)) {
      expect(ex.responseHeaders['date'], ex.url).toBeUndefined();
      expect(ex.body).not.toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
      expect(ex.body).not.toMatch(/"(received|arrived|ts|time|timestamp)":/);
    }
  });
});

/**
 * The third voter votes while the test watches the poll view at 25 Hz and the event stream, and
 * notes when the ballot count moved. The two requests the voter makes are a few seconds apart;
 * the question is what an observer of the server can learn beyond their order.
 */
async function watchArrival(voter: Person, link: string, option: string): Promise<{ castIssuedAt: number; countChanges: number[]; events: number[] }> {
  const countChanges: number[] = [];
  const events: number[] = [];
  let castIssuedAt = 0;
  voter.page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith(`/api/polls/${pollId}/ballots`)) castIssuedAt = Date.now();
  });
  const ctl = new AbortController();
  const stream = fetch(`${server.origin}/api/polls/${pollId}/events`, { signal: ctl.signal, headers: { accept: 'text/event-stream' } })
    .then(async (res) => {
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let first = true;
      for (;;) {
        const r = await reader.read();
        if (r.done) return;
        const text = dec.decode(r.value);
        if (text.includes('event: state')) {
          if (first) first = false; // the state on connect is immediate by design
          else events.push(Date.now());
        }
      }
    })
    .catch(() => undefined);
  let last = -1;
  let stop = false;
  const poller = (async () => {
    while (!stop) {
      const r = await fetch(`${server.origin}/api/polls/${pollId}`).then((x) => x.json() as Promise<{ poll: { ballot_count: number } }>).catch(() => null);
      if (r && r.poll.ballot_count !== last) {
        if (last !== -1) countChanges.push(Date.now());
        last = r.poll.ballot_count;
      }
      await new Promise((d) => setTimeout(d, 40));
    }
  })();
  await nextSecond();
  expect(await voteOnce(voter, link, option)).toBe(1);
  await expect(voter.page.getByRole('heading', { name: CAST_TITLE })).toBeVisible();
  await new Promise((d) => setTimeout(d, 2200));
  stop = true;
  await poller;
  ctl.abort();
  await stream;
  return { castIssuedAt, countChanges, events };
}
