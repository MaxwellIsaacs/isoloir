import { useRoute } from 'preact-iso';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { SealedError, api as paths, page, parseHourStamp, parseMinuteStamp } from '@sealed/protocol/core';
import type { Checkpoint, GetPollResponse, PollDef, ResultsResponse, TallyQuestion } from '@sealed/protocol/core';
import { describeResult } from '@sealed/protocol/tally';
import { createApi } from '../../lib/api';
import {
  Button,
  Empty,
  HashText,
  Label,
  LinkButton,
  PageHead,
  Skeleton,
  Stat,
  Stepper,
  copyText,
  useDocumentTitle,
  useToast,
} from '../../ui';
import { copy, formatNumber } from './copy';
import { independentPercents, largestRemainder, orderOptions, orderRanked } from './percent';
import './results.css';

const api = createApi();

const REFETCH_MS = 1000;
const ANNOUNCE_MS = 5000;

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; poll: GetPollResponse; results: ResultsResponse }
  | { kind: 'problem'; code: 'not_found' | 'offline' | 'rate_limited' | 'other'; retry: number };

/** The transition duration token in milliseconds. It is 0 under reduced motion. */
function motionMs(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--transition-duration').trim();
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return 0;
  return raw.endsWith('ms') ? n : n * 1000;
}

/** Eases a displayed number towards `value` over the transition token. Instant under reduced motion. */
function useTween(value: number): number {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const ms = motionMs();
    const start = from.current;
    if (ms <= 0 || start === value) {
      from.current = value;
      setShown(value);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      const eased = 1 - Math.pow(1 - p, 3);
      const v = Math.round(start + (value - start) * eased);
      from.current = v;
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return shown;
}

function Num(props: { value: number }) {
  return <>{formatNumber(useTween(props.value))}</>;
}

interface Row {
  index: number;
  text: string;
  count: number;
  percent: number;
  /** Exact share for the bar width, 0 to 100. */
  share: number;
  out: boolean;
  winner: boolean;
  tied: boolean;
}

function buildRows(options: string[], t: TallyQuestion, counted: number): { rows: Row[]; total: number } {
  const winners = new Set(t.winner);
  const single = winners.size === 1;
  const tied = winners.size > 1;
  if (t.kind === 'ranked') {
    const rounds = t.rounds ?? [];
    const last = rounds[rounds.length - 1];
    const finalCounts = options.map((_, i) => last?.counts[i] ?? null);
    const eliminatedAt = options.map((_, i) => {
      const r = rounds.findIndex((x) => x.eliminated === i);
      return r < 0 ? null : r;
    });
    const order = orderRanked(finalCounts, t.counts, eliminatedAt);
    const values = finalCounts.map((c) => c ?? 0);
    const total = values.reduce((a, b) => a + b, 0);
    const pct = largestRemainder(values);
    return {
      total,
      rows: order.map((i) => ({
        index: i,
        text: options[i] ?? '',
        count: values[i]!,
        percent: pct[i]!,
        share: total > 0 ? (values[i]! * 100) / total : 0,
        out: finalCounts[i] === null,
        winner: single && winners.has(i),
        tied: tied && winners.has(i),
      })),
    };
  }
  const counts = options.map((_, i) => t.counts[i] ?? 0);
  const total = t.kind === 'multi' ? counted : counts.reduce((a, b) => a + b, 0);
  const pct = t.kind === 'multi' ? independentPercents(counts, counted) : largestRemainder(counts);
  return {
    total,
    rows: orderOptions(counts).map((i) => ({
      index: i,
      text: options[i] ?? '',
      count: counts[i]!,
      percent: pct[i]!,
      share: total > 0 ? Math.min(100, (counts[i]! * 100) / total) : 0,
      out: false,
      winner: single && winners.has(i),
      tied: tied && winners.has(i),
    })),
  };
}

function ResultBar(props: { row: Row; total: number }) {
  const { row } = props;
  return (
    <div class="bar" data-winner={row.winner ? 'true' : 'false'} data-out={row.out ? 'true' : 'false'} data-option={row.index}>
      <div class="bar__row">
        <span class="bar__label">{row.text}</span>
        <span class="bar__figures label">
          {row.winner ? <Label tone="accent">{copy.mostVotes}</Label> : null}
          {row.tied ? <Label tone="solid">{copy.tied}</Label> : null}
          {row.out ? <Label>{copy.eliminated}</Label> : null}
          <span>
            <Num value={row.count} /> of {formatNumber(props.total)}
          </span>
          <span>{copy.percent(row.percent)}</span>
        </span>
      </div>
      <span class="bar__track" aria-hidden="true">
        <span class="bar__fill" data-bar-fill style={{ '--bar': String(Math.round(row.share * 100) / 100) }} />
      </span>
    </div>
  );
}

function RoundsBlock(props: { options: string[]; t: TallyQuestion }) {
  const rounds = props.t.rounds ?? [];
  const [chosen, setChosen] = useState<number | null>(null);
  if (rounds.length === 0) return null;
  const current = Math.min(chosen ?? rounds.length - 1, rounds.length - 1);
  const round = rounds[current]!;
  const steps = rounds.map((_, i) => copy.roundStep(i + 1));
  const name = (i: number) => props.options[i] ?? '';
  return (
    <div class="results__rounds" data-rounds>
      <p class="label">{copy.roundsLabel}</p>
      <Stepper steps={steps} current={current} onSelect={setChosen} label={copy.roundsLabel} />
      <ul class="results__round-counts" aria-label={copy.roundTableCaption(current + 1)}>
        {props.options.map((o, i) => {
          const c = round.counts[i] ?? null;
          return (
            <li key={i} data-out={c === null ? 'true' : 'false'}>
              <span>{o}</span>
              <span>{c === null ? copy.eliminated : formatNumber(c)}</span>
            </li>
          );
        })}
      </ul>
      <p data-round-eliminated>{round.eliminated === null ? copy.roundNobodyEliminated : copy.roundEliminated(name(round.eliminated))}</p>
      <p data-round-exhausted>{copy.roundExhausted(round.exhausted)}</p>
    </div>
  );
}

function QuestionBlock(props: { def: PollDef; qi: number; t: TallyQuestion; counted: number }) {
  const q = props.def.questions[props.qi]!;
  const { rows, total } = useMemo(() => buildRows(q.options, props.t, props.counted), [q, props.t, props.counted]);
  const sentence = describeResult(q, props.t).sentence;
  const many = props.def.questions.length > 1;
  return (
    <section class="results__section" data-question={props.qi} aria-labelledby={`q${props.qi}-head`}>
      {many ? (
        <p class="results__qlabel label">{copy.questionNumber(props.qi + 1, props.def.questions.length)}</p>
      ) : null}
      {props.qi > 0 ? <h2 class="results__headline" data-prompt>{q.prompt}</h2> : null}
      <p class={props.qi > 0 ? 'text-body' : 'results__headline'} id={`q${props.qi}-head`} data-sentence>
        {sentence}
      </p>
      <div class="results__bars" aria-hidden="true" data-bars>
        {rows.map((r) => (
          <ResultBar key={r.index} row={r} total={total} />
        ))}
      </div>
      <div class="sr-only results__table">
      <table data-table>
        <caption>{copy.tableCaption(q.prompt)}</caption>
        <thead>
          <tr>
            <th scope="col">{copy.colOption}</th>
            <th scope="col">{copy.colCount}</th>
            <th scope="col">{copy.colPercent}</th>
            <th scope="col">{copy.colStatus}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.index}>
              <th scope="row">{r.text}</th>
              <td>{formatNumber(r.count)}</td>
              <td>{copy.percent(r.percent)}</td>
              <td>{r.winner ? copy.statusWinner : r.tied ? copy.tied : r.out ? copy.statusEliminated : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {props.t.kind === 'ranked' ? <RoundsBlock options={q.options} t={props.t} /> : null}
    </section>
  );
}

function checkpointHour(at: string): string {
  const d = parseHourStamp(at);
  if (!d) return at;
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', timeZoneName: 'short' }).format(d);
}

function Verified(props: { id: string; checkpoint: Checkpoint; onCopy: () => void }) {
  const c = props.checkpoint;
  return (
    <section class="results__verified" data-verified aria-label={copy.verifiedTitle}>
      <p class="label">{copy.signedResult}</p>
      <dl class="results__facts">
        <div>
          <dt class="label">{copy.keyId}</dt>
          <dd>
            <HashText value={c.key_id} label="server key id" head={16} tail={0} />
          </dd>
        </div>
        <div>
          <dt class="label">{copy.logLength}</dt>
          <dd data-log-length>{copy.logEntries(c.size)}</dd>
        </div>
        <div>
          <dt class="label">{copy.headHash}</dt>
          <dd>
            <HashText value={c.head} label="head hash" />
          </dd>
        </div>
        <div>
          <dt class="label">{copy.checkpointHour}</dt>
          <dd>
            <time dateTime={c.at}>{checkpointHour(c.at)}</time>
          </dd>
        </div>
      </dl>
      <div class="results__actions">
        <LinkButton href={`${page.verify(props.id)}?recount=1`} variant="secondary">
          {copy.recount}
        </LinkButton>
        <LinkButton href={paths.bundle(props.id)} download={`sealed-${props.id}.json`} variant="secondary" rel="external">
          {copy.download}
        </LinkButton>
        <Button variant="secondary" onClick={props.onCopy}>
          {copy.copyLink}
        </Button>
      </div>
    </section>
  );
}

function closingRule(def: PollDef, status: string): string {
  if (status === 'closed') return def.unseal === 'organiser' ? copy.closedOrganiser : copy.closedAuto;
  if (def.unseal === 'auto' && def.closes) {
    const d = parseMinuteStamp(def.closes);
    if (d) {
      const date = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long' }).format(d);
      const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(d);
      return copy.opensOn(date, time);
    }
  }
  return copy.closesWhenOrganiserCloses;
}

function Sealed(props: { id: string; def: PollDef; results: ResultsResponse }) {
  const { def, results } = props;
  return (
    <div class="results__section" data-state="sealed">
      <PageHead label="Sealed" title={<span class="results__statement">{def.questions[0]!.prompt}</span>} statement />
      {def.questions.slice(1).map((q, i) => (
        <p class="results__headline" key={i}>
          {q.prompt}
        </p>
      ))}
      <Stat value={<Num value={results.ballot_count} />} label={copy.sealedBallots} />
      <p class="text-body results__rule" data-rule>
        {closingRule(def, results.status)}
      </p>
      <div class="results__actions">
        <LinkButton href={page.vote(props.id)} variant="secondary">
          {copy.backToBallot}
        </LinkButton>
      </div>
    </div>
  );
}

function Skeletons() {
  return (
    <div class="results__skeleton" data-state="loading" role="status" aria-label={copy.loading}>
      <div class="results__skeleton-head">
        <Skeleton lines={3} />
      </div>
      <Skeleton lines={4} />
      <span class="sr-only">{copy.loading}</span>
    </div>
  );
}

function Problem(props: { load: Extract<Load, { kind: 'problem' }>; onRetry: () => void }) {
  const { load } = props;
  if (load.code === 'not_found') {
    return (
      <Empty level={1} title={copy.notFoundTitle} action={<LinkButton href="/new">{copy.notFoundAction}</LinkButton>}>
        {copy.notFoundBody}
      </Empty>
    );
  }
  const retry = <Button onClick={props.onRetry}>{copy.retry}</Button>;
  if (load.code === 'offline') {
    return (
      <Empty level={1} title={copy.offlineTitle} action={retry}>
        {copy.offlineBody}
      </Empty>
    );
  }
  if (load.code === 'rate_limited') {
    return (
      <Empty level={1} title={copy.rateLimitedTitle} action={retry}>
        {copy.rateLimited(load.retry)}
      </Empty>
    );
  }
  return (
    <Empty level={1} title={copy.errorTitle} action={retry}>
      {copy.errorBody}
    </Empty>
  );
}

function problemOf(e: unknown): Extract<Load, { kind: 'problem' }> {
  if (e instanceof SealedError) {
    if (e.code === 'not_found') return { kind: 'problem', code: 'not_found', retry: 0 };
    if (e.code === 'offline') return { kind: 'problem', code: 'offline', retry: 0 };
    if (e.code === 'rate_limited') return { kind: 'problem', code: 'rate_limited', retry: e.retryAfterSeconds ?? 0 };
  }
  return { kind: 'problem', code: 'other', retry: 0 };
}

export default function Route() {
  const { params } = useRoute();
  const id = params.id ?? '';
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const toast = useToast();
  const [live, setLive] = useState('');

  const ready = load.kind === 'ready' ? load : null;
  useDocumentTitle(ready ? ready.poll.poll.def.questions[0]?.prompt : copy.pollTitleFallback);

  const lastFetch = useRef(0);
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastAnnounce = useRef(0);
  const announceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const announcedCount = useRef<number | null>(null);
  const alive = useRef(true);

  const say = useCallback((count: number) => {
    clearTimeout(announceTimer.current);
    const wait = Math.max(0, lastAnnounce.current + ANNOUNCE_MS - Date.now());
    announceTimer.current = setTimeout(() => {
      lastAnnounce.current = Date.now();
      setLive(copy.liveCount(count));
    }, wait);
  }, []);

  const loadAll = useCallback(async () => {
    setLoad({ kind: 'loading' });
    lastFetch.current = Date.now();
    try {
      const [poll, results] = await Promise.all([api.getPoll(id), api.getResults(id)]);
      if (!alive.current) return;
      announcedCount.current = results.ballot_count;
      setLoad({ kind: 'ready', poll, results });
    } catch (e) {
      if (alive.current) setLoad(problemOf(e));
    }
  }, [id]);

  const refetch = useCallback(async () => {
    lastFetch.current = Date.now();
    try {
      const results = await api.getResults(id);
      if (!alive.current) return;
      setLoad((prev) => (prev.kind === 'ready' ? { ...prev, results } : prev));
      if (announcedCount.current !== results.ballot_count) {
        announcedCount.current = results.ballot_count;
        say(results.ballot_count);
      }
    } catch {
      // keep what is on screen, the next event tries again
    }
  }, [id, say]);

  useEffect(() => {
    alive.current = true;
    void loadAll();
    return () => {
      alive.current = false;
      clearTimeout(pending.current);
      clearTimeout(announceTimer.current);
    };
  }, [loadAll]);

  // Live mode: at most one refetch per second, however many events arrive.
  const loaded = load.kind === 'ready';
  useEffect(() => {
    if (!loaded) return;
    const unsubscribe = api.subscribe(id, () => {
      if (pending.current !== undefined) return;
      const wait = Math.max(0, lastFetch.current + REFETCH_MS - Date.now());
      pending.current = setTimeout(() => {
        pending.current = undefined;
        void refetch();
      }, wait);
    });
    return () => {
      unsubscribe();
      clearTimeout(pending.current);
      pending.current = undefined;
    };
  }, [loaded, id, refetch]);

  const link = () => `${location.origin}${page.results(id)}`;
  const copyLink = async () => {
    const ok = await copyText(link());
    toast.show(ok ? copy.linkCopied : copy.copyFailed);
  };
  const share = async () => {
    const title = ready?.poll.poll.def.questions[0]?.prompt ?? copy.pollTitleFallback;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: copy.shareTitle(title), url: link() });
      } catch {
        // the reader closed the share sheet
      }
      return;
    }
    await copyLink();
  };

  let body;
  if (load.kind === 'loading') body = <Skeletons />;
  else if (load.kind === 'problem') body = <Problem load={load} onRetry={() => void loadAll()} />;
  else {
    const def = load.poll.poll.def;
    const { results } = load;
    if (results.tally) {
      const tally = results.tally;
      body = (
        <div class="results__section" data-state="unsealed">
          <PageHead label="Results" title={<span class="results__statement">{def.questions[0]!.prompt}</span>} statement />
          {def.questions.map((_, qi) => {
            const t = tally.questions[qi];
            return t ? <QuestionBlock key={qi} def={def} qi={qi} t={t} counted={tally.counted} /> : null;
          })}
          <div class="results__turnout" data-turnout>
            <p class="text-body">{copy.turnout(tally.counted + tally.spoiled, tally.roll)}</p>
            {tally.spoiled > 0 ? <p class="text-body">{copy.spoiled(tally.spoiled)}</p> : null}
          </div>
          {results.checkpoint ? <Verified id={id} checkpoint={results.checkpoint} onCopy={() => void copyLink()} /> : null}
          <div class="results__actions">
            <Button onClick={() => void share()}>{copy.share}</Button>
            <LinkButton href={page.vote(id)} variant="quiet">
              {copy.backToBallot}
            </LinkButton>
          </div>
        </div>
      );
    } else {
      body = <Sealed id={id} def={def} results={results} />;
    }
  }

  return (
    <div class="results" data-results aria-busy={load.kind === 'loading' ? 'true' : undefined}>
      {body}
      <p class="sr-only" role="status" aria-live="polite" aria-atomic="true" data-live>
        {live}
      </p>
      {toast.node}
    </div>
  );
}
