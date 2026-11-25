import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Bar, Button, Disclosure, HashText, Notice, OptionButton, Sheet, announce, shorten } from '../../ui';
import circuitSource from '../../../../../circuits/sealed_ballot/src/main.nr?raw';
import { COUNT, JOIN, LOG, PROVE, RECOUNT, SEAL, STEPS } from './copy';
import {
  OPTIONS,
  PADDED,
  YOU,
  VOTERS,
  buildTree,
  commitment,
  equal,
  hex,
  leavesFor,
  merklePath,
  nullifier,
  openChoice,
  receiptFor,
  rootFromPath,
  rootOf,
  sealedLengths,
  verifyChain,
  verifyHead,
  recount,
  type Entry,
  type RecountResult,
  type World,
} from './model';

export interface Ctx {
  entropy: Uint8Array;
  secret: Uint8Array | null;
  spare: Uint8Array;
  choice: number | null;
  tampered: boolean;
  closed: boolean;
  world: World;
  entries: Entry[];
  makeSecret: () => void;
  choose: (option: number) => void;
  setTampered: (t: boolean) => void;
  setClosed: (c: boolean) => void;
}

export function StepHead(props: { n: number; children?: ComponentChildren }) {
  const s = STEPS[props.n]!;
  return (
    <>
      <p class="label how__num">Step {props.n + 1} of 6</p>
      <h2 class="heading" tabIndex={-1} data-step-heading={s.id}>
        {s.title}
      </h2>
      {props.children}
    </>
  );
}

function Facts(props: { rows: Array<[string, ComponentChildren]> }) {
  return (
    <dl class="how__facts text-body-sm">
      {props.rows.map(([k, v]) => (
        <>
          <dt key={`k${k}`}>{k}</dt>
          <dd key={`v${k}`}>{v}</dd>
        </>
      ))}
    </dl>
  );
}

function Spare(props: { ctx: Ctx }) {
  return props.ctx.secret ? null : <p class="text-body-sm muted">{JOIN.spare}</p>;
}

function Short(props: { value: string; label: string }) {
  return <HashText value={props.value} label={props.label} copy={false} head={10} tail={6} />;
}

// ---------------------------------------------------------------- 1 join

function Tree(props: { levels: Uint8Array[][]; joined: boolean; landed: string }) {
  const names = ['Leaves', 'Level 1', 'Level 2', 'Root'];
  const path = new Set<string>();
  let i = YOU;
  for (let d = 0; d <= 3; d++) {
    path.add(`${d}:${i}`);
    i >>= 1;
  }
  return (
    <ol class="how__tree" aria-label={JOIN.treeLabel} reversed>
      {[...props.levels].reverse().map((level, r) => {
        const d = 3 - r;
        return (
          <li key={d}>
            <ol class="how__level" aria-label={names[d]}>
              {level.map((node, idx) => {
                const you = d === 0 && idx === YOU;
                const root = d === 3;
                return (
                  <li
                    key={root ? `root-${props.landed}` : idx}
                    class="how__node"
                    data-path={props.joined && path.has(`${d}:${idx}`) ? 'true' : 'false'}
                    data-you={you && props.joined ? 'true' : 'false'}
                    data-empty={you && !props.joined ? 'true' : 'false'}
                    data-landed={props.joined && (root || you) ? 'true' : 'false'}
                    data-node={root ? 'root' : d === 0 ? `leaf-${idx}` : `${d}-${idx}`}
                  >
                    <span>{root ? 'root' : d === 0 ? (you ? (props.joined ? 'leaf 6, yours' : 'leaf 6, empty') : `leaf ${idx + 1}`) : ''}</span>
                    <span>{shorten(hex(node), 6, 4)}</span>
                  </li>
                );
              })}
            </ol>
          </li>
        );
      })}
    </ol>
  );
}

export function Join(props: { ctx: Ctx }) {
  const { ctx } = props;
  const before = buildTree(leavesFor(ctx.entropy, null));
  const joined = ctx.secret !== null;
  const levels = joined ? ctx.world.levels : before;
  return (
    <>
      <StepHead n={0}>
        <p class="text-body measure">{JOIN.intro}</p>
      </StepHead>
      <div class="how__row">
        <Button onClick={ctx.makeSecret}>{joined ? JOIN.again : JOIN.button}</Button>
      </div>
      {joined ? (
        <div class="how__panel" data-testid="join-result">
          <Facts
            rows={[
              [JOIN.secret, <Short value={hex(ctx.secret!)} label="secret" />],
              [JOIN.commitment, <Short value={hex(commitment(ctx.secret!))} label="commitment" />],
              [JOIN.rootBefore, <Short value={hex(rootOf(before))} label="root before" />],
              [JOIN.root, <Short value={hex(ctx.world.root)} label="root" />],
            ]}
          />
          <p class="text-body">{JOIN.server}</p>
        </div>
      ) : null}
      <Tree levels={levels} joined={joined} landed={hex(rootOf(levels)).slice(0, 8)} />
    </>
  );
}

// ---------------------------------------------------------------- 2 prove

export function Prove(props: { ctx: Ctx }) {
  const { ctx } = props;
  const w = ctx.world;
  const secret = ctx.secret ?? ctx.spare;
  const n = nullifier(secret, w.scope);
  const ballot = w.ballots[YOU]!;
  const [twice, setTwice] = useState<null | { first: string; second: string }>(null);
  const [outsider, setOutsider] = useState<null | { claimed: string; real: string }>(null);
  const [sheet, setSheet] = useState(false);
  const attempt = useRef(0);

  const voteTwice = () => {
    // The server keeps the nullifiers it has seen and refuses a repeat, whatever the choice says.
    const seen = new Set<string>();
    const run = (): string => {
      const h = hex(nullifier(secret, w.scope));
      if (seen.has(h)) return h;
      seen.add(h);
      return '';
    };
    run();
    const second = run();
    setTwice({ first: hex(n), second: second || hex(n) });
    setOutsider(null);
    announce('Second ballot refused. The nullifier came out the same: it has already been used.');
  };
  const outsiderTry = () => {
    attempt.current += 1;
    const stranger = new Uint8Array(32).fill(0);
    stranger.set(new TextEncoder().encode(`stranger ${attempt.current}`));
    const claimed = rootFromPath(commitment(stranger), YOU, merklePath(w.levels, YOU));
    setOutsider({ claimed: hex(claimed), real: hex(w.root) });
    setTwice(null);
    announce(equal(claimed, w.root) ? 'The root matches.' : 'The root does not match. A secret that is not on the roll cannot vote.');
  };

  return (
    <>
      <StepHead n={1}>
        <p class="text-body measure">{PROVE.intro}</p>
      </StepHead>
      <Spare ctx={ctx} />
      <div class="how__panel" data-testid="public-inputs">
        <h3 class="label">{PROVE.publicTitle}</h3>
        <Facts
          rows={[
            [PROVE.root, <Short value={hex(w.root)} label="root" />],
            [PROVE.scope, <Short value={hex(w.scope)} label="poll scope" />],
            [PROVE.nullifier, <Short value={hex(n)} label="nullifier" />],
            [PROVE.keyPrint, <code class="how__mono">{hex(ballot.bkPub).slice(0, 16)}</code>],
          ]}
        />
      </div>
      <Disclosure summary={PROVE.privateSummary}>
        <Facts
          rows={[
            [PROVE.privateSecret, <Short value={hex(secret)} label="secret" />],
            [PROVE.privateLeaf, <span>Leaf {YOU + 1} of {VOTERS}</span>],
            [PROVE.privatePath, <span class="how__mono">{merklePath(w.levels, YOU).map((p) => shorten(hex(p), 6, 4)).join(' ')}</span>],
          ]}
        />
      </Disclosure>
      <div class="how__row">
        <Button variant="secondary" onClick={voteTwice}>
          {PROVE.twice}
        </Button>
        <Button variant="secondary" onClick={outsiderTry}>
          {PROVE.notOnRoll}
        </Button>
      </div>
      <div data-testid="prove-result" aria-live="polite">
        {twice ? (
          <Notice tone="error" title="Second ballot refused. Nullifier already used.">
            <Facts rows={[['First ballot', <Short value={twice.first} label="first nullifier" />], ['Second ballot', <Short value={twice.second} label="second nullifier" />]]} />
            <p class="text-body-sm">The nullifier comes out the same every time for you and this poll, whatever you choose.</p>
          </Notice>
        ) : null}
        {outsider ? (
          <Notice tone="error" title="The root does not match. This secret is not on the roll.">
            <Facts rows={[['Root from this secret', <Short value={outsider.claimed} label="claimed root" />], ['Roll root', <Short value={outsider.real} label="roll root" />]]} />
          </Notice>
        ) : null}
      </div>
      <p class="text-body measure">
        {PROVE.reallyZk}{' '}
        <button type="button" class="btn btn--quiet" onClick={() => setSheet(true)}>
          {PROVE.circuitLink}
        </button>
      </p>
      <Sheet open={sheet} onClose={() => setSheet(false)} title={PROVE.circuitTitle}>
        <p class="text-body-sm muted">{PROVE.circuitHint}</p>
        <pre class="how__circuit" tabIndex={0} aria-label="Circuit source text">
          <code>{circuitSource}</code>
        </pre>
      </Sheet>
    </>
  );
}

// ---------------------------------------------------------------- 3 seal

export function Seal(props: { ctx: Ctx }) {
  const { ctx } = props;
  const ballot = ctx.world.ballots[YOU]!;
  const lengths = sealedLengths(ctx.entropy);
  const chosen = ctx.choice;
  const total = ballot.sealed.ct.length + ballot.sealed.nonce.length + ballot.sealed.epk.length;
  return (
    <>
      <StepHead n={2}>
        <p class="text-body measure">{SEAL.intro}</p>
      </StepHead>
      <Spare ctx={ctx} />
      <div class="how__options" role="group" aria-label={SEAL.group}>
        {OPTIONS.map((o, i) => (
          <OptionButton
            key={o}
            label={o}
            state={chosen === null ? 'idle' : chosen === i ? 'done' : 'idle'}
            onSelect={() => ctx.choose(i)}
          />
        ))}
      </div>
      {chosen !== null ? (
        <div class="how__panel" data-testid="seal-result">
          <Facts
            rows={[
              [SEAL.padded, <span data-testid="padded-length">{PADDED} bytes</span>],
              [SEAL.ciphertext, <Short value={hex(ballot.sealed.ct)} label="ciphertext" />],
              ['Sealed ballot size', <span data-testid="sealed-length">{total} bytes</span>],
            ]}
          />
          <h3 class="label">{SEAL.lengthsTitle}</h3>
          <table class="text-body-sm" data-testid="length-table">
            <thead>
              <tr>
                <th scope="col" align="left">Option</th>
                <th scope="col" align="right">Text</th>
                <th scope="col" align="right">Padded</th>
                <th scope="col" align="right">Sealed</th>
              </tr>
            </thead>
            <tbody>
              {lengths.map((l) => (
                <tr key={l.option}>
                  <th scope="row" align="left">{OPTIONS[l.option]}</th>
                  <td align="right">{l.plain}</td>
                  <td align="right">{l.padded}</td>
                  <td align="right">{l.sealed}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p class="text-body-sm">{SEAL.lengthsNote}</p>
        </div>
      ) : null}
      <div class="how__panel" data-tone="server" data-testid="server-view">
        <h3 class="label">{SEAL.serverTitle}</h3>
        {chosen !== null ? (
          <Facts
            rows={[
              [SEAL.ciphertext, <Short value={hex(ballot.sealed.ct)} label="ciphertext seen by the server" />],
              [SEAL.serverSig, <Short value={hex(ballot.signature)} label="signature" />],
            ]}
          />
        ) : (
          <p class="text-body-sm muted">Choose an option to see it.</p>
        )}
        <p class="text-body-sm">{SEAL.serverNot}</p>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- 4 log

export function Log(props: { ctx: Ctx }) {
  const { ctx } = props;
  const links = verifyChain(ctx.entries);
  const last = links[links.length - 1]!;
  const headOk = verifyHead(ctx.world.head, ctx.world.log.pub) && ctx.world.head.last === last.expected;
  const receipt = receiptFor(ctx.world.entries, ctx.world.yourEntry, ctx.world.head);
  const name = (e: Entry) =>
    e.kind === 'poll' ? 'Poll' : e.kind === 'roll' ? 'Joins (the roll)' : e.index === ctx.world.yourEntry ? 'Ballot, yours' : 'Ballot';
  return (
    <>
      <StepHead n={3}>
        <p class="text-body measure">{LOG.intro}</p>
      </StepHead>
      <div class="how__row">
        <Button
          variant="secondary"
          onClick={() => {
            ctx.setTampered(!ctx.tampered);
            announce(ctx.tampered ? 'The log is restored. Every hash matches.' : 'Entry 1 was changed. Every later entry does not match.');
          }}
        >
          {ctx.tampered ? LOG.restore : LOG.tamper}
        </Button>
      </div>
      {ctx.tampered ? <Notice tone="warn">{LOG.tamperedNote}</Notice> : null}
      <ol class="how__chain" data-testid="chain">
        {ctx.entries.map((e, i) => {
          const ok = links[i]!.ok;
          const shown = ok ? e.hash : links[i]!.expected;
          return (
            <li key={e.index} class="how__entry" data-state={ok ? 'ok' : 'error'} data-entry={e.index}>
              <p class="label">
                Entry {e.index}, {name(e)}
              </p>
              <p class="text-body-sm">
                Hash <Short value={shown} label={`hash of entry ${e.index}`} />
              </p>
              <p class="text-body-sm">
                Previous <Short value={e.prev} label={`previous hash of entry ${e.index}`} />
              </p>
              <p class="how__status text-body-sm">{ok ? `Hash ${LOG.matches}` : `Hash ${LOG.mismatch}`}</p>
            </li>
          );
        })}
      </ol>
      <div class="how__panel" data-testid="head">
        <h3 class="label">{LOG.headTitle}</h3>
        <Facts
          rows={[
            ['Entries', <span>{ctx.world.head.count}</span>],
            ['Last hash', <Short value={ctx.world.head.last} label="head hash" />],
            ['Signature', <Short value={hex(ctx.world.head.signature)} label="head signature" />],
            ['Check', <span class="how__status">{headOk ? `Head ${LOG.matches}` : `Head ${LOG.mismatch}`}</span>],
          ]}
        />
      </div>
      <div class="how__panel" data-testid="receipt">
        <h3 class="label">{LOG.receiptTitle}</h3>
        <Facts
          rows={[
            ['Entry', <span>{receipt.index}</span>],
            ['Entry hash', <Short value={receipt.hash} label="receipt entry hash" />],
            ['Nullifier', <Short value={receipt.nullifier} label="receipt nullifier" />],
            ['Head signature', <Short value={receipt.headSignature} label="receipt head signature" />],
          ]}
        />
        <p class="text-body-sm">{LOG.receiptNote}</p>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- 5 count

export function Count(props: { ctx: Ctx }) {
  const { ctx } = props;
  const w = ctx.world;
  const opened = w.ballots.map((b) => (ctx.closed ? openChoice(w.seal.secret, b.sealed) : -1));
  const tally = OPTIONS.map((_, o) => opened.filter((x) => x === o).length);
  const win = Math.max(...tally);
  return (
    <>
      <StepHead n={4}>
        <p class="text-body measure">{COUNT.intro}</p>
      </StepHead>
      <Spare ctx={ctx} />
      <div class="how__row">
        <Button
          disabled={ctx.closed}
          onClick={() => {
            ctx.setClosed(true);
            const t = OPTIONS.map((_, o) => w.choices.filter((c) => c === o).length);
            announce(`Poll closed. The seal key is published. ${VOTERS} ballots opened. ${OPTIONS.map((o, i) => `${o}: ${t[i]}`).join(', ')}.`);
          }}
        >
          {COUNT.button}
        </Button>
      </div>
      <div class="how__panel" data-testid="seal-key">
        <Facts rows={[[COUNT.key, ctx.closed ? <Short value={hex(w.seal.secret)} label="seal key" /> : <span class="muted">{COUNT.keyHidden}</span>]]} />
      </div>
      <ol class="how__ballots text-body-sm" data-testid="ballots">
        {w.ballots.map((b, i) => (
          <li key={i} class="how__ballot" data-open={opened[i]! >= 0 ? 'true' : 'false'}>
            <span class="label">Ballot {i + 1}{i === YOU ? `, ${COUNT.you}` : ''}</span>
            {opened[i]! >= 0 ? (
              <strong class="how__ballot-value">{OPTIONS[opened[i]!]}</strong>
            ) : (
              <span class="how__mono how__ballot-value">{shorten(hex(b.sealed.ct), 12, 6)}</span>
            )}
          </li>
        ))}
      </ol>
      <div class="how__bars" role="group" aria-label={COUNT.tallyLabel} data-testid="bars">
        {OPTIONS.map((o, i) => (
          <Bar key={o} label={o} value={tally[i]!} total={VOTERS} winner={ctx.closed && tally[i] === win} />
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- 6 recount

type Phase = { result: RecountResult; shown: number } | null;

export function Recount(props: { ctx: Ctx }) {
  const { ctx } = props;
  const [phase, setPhase] = useState<Phase>(null);
  const key = `${ctx.tampered}|${ctx.closed}|${ctx.choice}|${ctx.secret ? hex(ctx.secret) : ''}`;
  useEffect(() => setPhase(null), [key]);
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    if (!phase || phase.shown >= phase.result.checks.length) return;
    const id = setTimeout(() => setPhase({ ...phase, shown: phase.shown + 1 }), reduced ? 0 : 180);
    return () => clearTimeout(id);
  }, [phase, reduced]);

  const done = phase !== null && phase.shown >= phase.result.checks.length;
  useEffect(() => {
    if (done && phase) announce(phase.result.ok ? phase.result.summary : `${phase.result.summary}. ${ctx.tampered ? RECOUNT.brokenAtChain : ''}`);
  }, [done]);

  const run = () => {
    const entries = ctx.entries;
    setPhase({ result: recount(ctx.world, entries, ctx.world.seal.secret), shown: 0 });
  };
  const statusWord = (s: string) => (s === 'pass' ? RECOUNT.pass : s === 'fail' ? RECOUNT.fail : RECOUNT.skipped);
  return (
    <>
      <StepHead n={5}>
        <p class="text-body measure">{RECOUNT.intro}</p>
      </StepHead>
      <Spare ctx={ctx} />
      <div class="how__row">
        <Button onClick={run} disabled={!ctx.closed}>
          {RECOUNT.button}
        </Button>
        {ctx.closed ? null : <span class="text-body-sm muted">{RECOUNT.needClose}</span>}
      </div>
      <ol class="how__checks" data-testid="checks">
        {(phase ? phase.result.checks : []).slice(0, phase?.shown ?? 0).map((c) => (
          <li key={c.id} class="how__check" data-status={c.status}>
            <span>
              <strong>{statusWord(c.status)}.</strong> {RECOUNT.names[c.id]}
            </span>
            <span class="text-body-sm muted">{c.detail}</span>
          </li>
        ))}
      </ol>
      <div data-testid="recount-summary" aria-live="polite">
        {done && phase ? (
          phase.result.ok ? (
            <Notice title={phase.result.summary} />
          ) : (
            <Notice tone="error" title={phase.result.summary}>
              {ctx.tampered ? <p>{RECOUNT.brokenAtChain}</p> : null}
            </Notice>
          )
        ) : null}
      </div>
    </>
  );
}
