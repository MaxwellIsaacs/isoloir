import { useRoute } from 'preact-iso';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Receipt, SealedError, api as paths, fromB64u } from '@sealed/protocol/core';
import type { Bundle, LogEntry, Tally } from '@sealed/protocol/core';
import type { Progress, Report, StepId } from '@sealed/protocol/bundle';
import { checkReceipt } from '@sealed/protocol/log';
import { createApi } from '../../lib/api';
import { vault } from '../../lib/vault';
import { RecountCancelled, recount } from '../../recount';
import { Button, CopyField, HashText, Notice, PageHead, Progress as Bar, TextArea, announce, useDocumentTitle } from '../../ui';
import { RECEIPT_FAILURES, STEP_ORDER, copy, stepLabel } from './copy';
import { BIG_POLL, MIN_PROOFS, estimateRemainingMs, estimateTotalMs, formatBytes, formatDuration } from './estimate';
import './verify.css';

const api = createApi();

function saveText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- my receipt ---------------------------------------------------------------------------------

function storedReceipt(id: string): Receipt | undefined {
  try {
    const voter = vault.get('voter', id);
    if (voter?.cast) return voter.cast.receipt;
    const list = vault.get('receipts', id);
    return list && list.length > 0 ? list[list.length - 1] : undefined;
  } catch {
    return undefined;
  }
}

type ReceiptResult =
  | { kind: 'checking' }
  | { kind: 'ok'; position: number; of: number; hash: string }
  | { kind: 'failed'; message: string }
  | { kind: 'offline' };

async function allEntries(id: string): Promise<{ entries: LogEntry[]; latest: Awaited<ReturnType<typeof api.getEntries>>['checkpoint'] }> {
  const entries: LogEntry[] = [];
  let page = await api.getEntries(id, { from: 0, limit: 500 });
  let latest = page.checkpoint;
  entries.push(...page.entries);
  while (entries.length < latest.size && page.entries.length > 0) {
    page = await api.getEntries(id, { from: entries.length, limit: 500 });
    latest = page.checkpoint;
    entries.push(...page.entries);
  }
  return { entries, latest };
}

async function checkMine(id: string, receipt: Receipt): Promise<ReceiptResult> {
  try {
    const key = await api.getServerKey();
    const { entries, latest } = await allEntries(id);
    const r = checkReceipt(receipt, entries, latest, fromB64u(key.pk));
    if (r.ok) return { kind: 'ok', position: receipt.seq + 1, of: latest.size, hash: receipt.hash };
    return { kind: 'failed', message: RECEIPT_FAILURES[r.reason] };
  } catch (e) {
    if (e instanceof SealedError) return { kind: 'offline' };
    return { kind: 'offline' };
  }
}

function MyReceipt(props: { id: string }) {
  const { id } = props;
  const stored = useMemo(() => storedReceipt(id), [id]);
  const [pasted, setPasted] = useState<Receipt | undefined>();
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const [result, setResult] = useState<ReceiptResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const receipt = pasted ?? stored;

  useEffect(() => {
    if (!receipt) return;
    let live = true;
    setResult({ kind: 'checking' });
    checkMine(id, receipt).then((r) => {
      if (!live) return;
      setResult(r);
      if (r.kind === 'ok') announce(copy.receiptOk(r.position, r.of));
      else if (r.kind === 'failed') announce(r.message);
    });
    return () => {
      live = false;
    };
  }, [id, receipt, attempt]);

  const submit = (e: Event) => {
    e.preventDefault();
    let parsed;
    try {
      parsed = Receipt.safeParse(JSON.parse(text));
    } catch {
      setProblem(copy.pasteInvalid);
      return;
    }
    if (!parsed.success) return setProblem(copy.pasteInvalid);
    if (parsed.data.poll_id !== id) return setProblem(copy.pasteWrongPoll);
    setProblem('');
    setPasted(parsed.data);
  };

  return (
    <section class="verify__section" aria-labelledby="verify-receipt" data-receipt>
      <h2 class="heading-md label" id="verify-receipt">
        {copy.receiptHeading}
      </h2>
      {!receipt ? (
        <form class="verify__paste" onSubmit={submit}>
          <p data-no-receipt>{copy.noReceipt}</p>
          <label class="label" for="verify-paste">
            {copy.pasteLabel}
          </label>
          <TextArea id="verify-paste" rows={4} value={text} spellcheck={false} aria-describedby="verify-paste-help" onInput={(e) => setText(e.currentTarget.value)} />
          <p class="text-body-sm muted" id="verify-paste-help">
            {copy.pasteHelp}
          </p>
          {problem ? (
            <Notice tone="error" title={problem} />
          ) : null}
          <div class="verify__actions">
            <Button type="submit" variant="secondary" disabled={text.trim() === ''}>
              {copy.pasteButton}
            </Button>
          </div>
        </form>
      ) : result === null || result.kind === 'checking' ? (
        <p role="status">{copy.receiptChecking}</p>
      ) : result.kind === 'ok' ? (
        <div class="verify__section" data-receipt-state="ok">
          <p class="verify__headline" role="status">
            {copy.receiptOk(result.position, result.of)}
          </p>
          <p class="text-body-sm">
            <span class="label">{copy.entryHash} </span>
            <HashText value={result.hash} label={copy.entryHash} head={12} tail={8} />
          </p>
        </div>
      ) : result.kind === 'offline' ? (
        <Notice tone="warn" title={copy.receiptOffline}>
          <div class="verify__actions">
            <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
              {copy.receiptRetry}
            </Button>
          </div>
        </Notice>
      ) : (
        <div data-receipt-state="failed">
          <Notice tone="error" title={result.message}>
            <p>{copy.keepOpen}</p>
            <div class="verify__actions">
              <Button variant="secondary" onClick={() => saveText(`sealed-receipt-${id}.json`, JSON.stringify(receipt, null, 2))}>
                {copy.downloadReceipt}
              </Button>
            </div>
          </Notice>
        </div>
      )}
    </section>
  );
}

// ---- recount ------------------------------------------------------------------------------------

type StepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

type Run =
  | { phase: 'idle' }
  | { phase: 'downloading' }
  | { phase: 'running'; size: number; steps: Record<StepId, StepState>; proofs: { done: number; total: number } | null; left: number | null }
  | { phase: 'finished'; size: number; report: Report; text: string }
  | { phase: 'stopped' }
  | { phase: 'problem'; message: string };

const freshSteps = (): Record<StepId, StepState> => Object.fromEntries(STEP_ORDER.map((s) => [s, 'pending'])) as Record<StepId, StepState>;

function applyProgress(prev: Record<StepId, StepState>, p: Progress): Record<StepId, StepState> {
  const next = { ...prev };
  const at = STEP_ORDER.indexOf(p.step);
  for (let i = 0; i < at; i++) next[STEP_ORDER[i]!] = 'done';
  const finished = p.step !== 'proofs' && p.done >= p.total;
  next[p.step] = finished ? 'done' : 'running';
  const after = STEP_ORDER[at + 1];
  if (finished && after && next[after] === 'pending') next[after] = 'running';
  return next;
}

function Checklist(props: { steps: Record<StepId, StepState>; details?: Partial<Record<StepId, string>>; proofs: { done: number; total: number } | null }) {
  const stateWord = { pending: copy.stepPending, running: copy.stepRunning, done: copy.stepDone, failed: copy.stepFailed, skipped: copy.stepPending } as const;
  const mark = { pending: '·', running: '…', done: '✓', failed: '✗', skipped: '·' } as const;
  return (
    <ol class="verify__steps" aria-label={copy.stepsLabel} data-steps>
      {STEP_ORDER.map((id) => {
        const s = props.steps[id];
        const detail = props.details?.[id];
        return (
          <li class="verify__step" key={id} data-step={id} data-state={s} aria-current={s === 'running' ? 'step' : undefined}>
            <span class="verify__mark" aria-hidden="true">
              {mark[s]}
            </span>
            <span>{stepLabel(id)}</span>
            <span class="verify__state">{s === 'running' && id === 'proofs' && props.proofs ? copy.proofsChecked(props.proofs.done, props.proofs.total) : stateWord[s]}</span>
            {detail && (s === 'failed' || s === 'done') ? <span class="verify__detail">{detail}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

function Counts(props: { bundle: Bundle; recounted: Tally; published: Tally | undefined }) {
  const def = (props.bundle.entries[0] as Extract<LogEntry, { type: 'poll' }>).body.def;
  return (
    <div class="verify__section" data-counts>
      <p class="text-body-sm">{copy.ballotsCounted(props.recounted.counted, props.recounted.spoiled)}</p>
      {props.recounted.questions.map((q, qi) => {
        const options = def.questions[qi]?.options ?? [];
        const pub = props.published?.questions[qi];
        return (
          <table class="verify__table" key={qi} data-question={qi}>
            <caption>{props.recounted.questions.length > 1 ? copy.question(qi + 1, props.recounted.questions.length) : copy.tableCaption(qi + 1)}</caption>
            <thead>
              <tr>
                <th scope="col">{copy.option}</th>
                <th scope="col">{copy.recounted}</th>
                <th scope="col">{copy.published}</th>
              </tr>
            </thead>
            <tbody>
              {options.map((o, i) => (
                <tr key={i}>
                  <th scope="row">{o}</th>
                  <td data-recounted>{q.counts[i] ?? 0}</td>
                  <td data-published>{pub ? (pub.counts[i] ?? 0) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );
}

function Recount(props: { id: string }) {
  const { id } = props;
  const [run, setRun] = useState<Run>({ phase: 'idle' });
  const [ballots, setBallots] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    api.getPoll(id).then(
      (p) => live && setBallots(p.poll.ballot_count),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id]);

  const start = useCallback(async () => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setRun({ phase: 'downloading' });
    let text: string;
    let bundle: unknown;
    try {
      const res = await fetch(paths.bundle(id), { signal: ctl.signal });
      if (!res.ok) throw new Error(String(res.status));
      text = await res.text();
      bundle = JSON.parse(text);
    } catch {
      if (ctl.signal.aborted) return setRun({ phase: 'stopped' });
      return setRun({ phase: 'problem', message: copy.loadFailed });
    }
    const size = new Blob([text]).size;
    let proofStart = 0;
    let steps = freshSteps();
    steps.format = 'running';
    setRun({ phase: 'running', size, steps, proofs: null, left: null });
    let key: string | undefined;
    try {
      key = (await api.getServerKey()).pk;
    } catch {
      key = undefined;
    }
    try {
      const report = await recount(bundle, {
        signal: ctl.signal,
        ...(key === undefined ? {} : { expectedServerPk: key }),
        onProgress: (p) => {
          steps = applyProgress(steps, p);
          if (p.step === 'signatures' && p.done >= p.total) proofStart = performance.now();
          let left: number | null = null;
          if (p.step === 'proofs') {
            if (proofStart === 0) proofStart = performance.now();
            left = estimateRemainingMs(p.done, p.total, performance.now() - proofStart);
          }
          setRun({ phase: 'running', size, steps, proofs: p.step === 'proofs' ? { done: p.done, total: p.total } : null, left });
        },
      });
      setRun({ phase: 'finished', size, report, text });
      announce(report.ok ? (report.sealed ? copy.sealedTitle : copy.passTitle) : copy.failTitle(stepLabel(report.steps[report.steps.length - 1]!.id)));
    } catch (e) {
      if (e instanceof RecountCancelled) setRun({ phase: 'stopped' });
      else setRun({ phase: 'problem', message: copy.workerFailed });
    }
  }, [id]);

  useEffect(() => {
    if (new URLSearchParams(location.search).get('recount') === '1') void start();
    return () => abort.current?.abort();
  }, [start]);

  const big = ballots !== null && ballots > BIG_POLL;
  const busy = run.phase === 'downloading' || run.phase === 'running';

  return (
    <section class="verify__section" aria-labelledby="verify-recount" data-recount>
      <h2 class="heading-md label" id="verify-recount">
        {copy.recountHeading}
      </h2>
      <p>{copy.recountLede}</p>

      {big && !busy ? (
        <Notice tone="warn" title={copy.bigTitle(ballots, formatDuration(estimateTotalMs(ballots)))}>
          <p>{copy.bigBody}</p>
          <CopyField label="Command" value={`node packages/recount/dist/cli.js ${location.origin}/p/${id}`} />
          <p>{copy.bigStill}</p>
        </Notice>
      ) : null}

      {run.phase === 'idle' || run.phase === 'stopped' || run.phase === 'problem' ? (
        <div class="verify__section">
          {run.phase === 'stopped' ? <p role="status">{copy.stopped}</p> : null}
          {run.phase === 'problem' ? <Notice tone="error" title={run.message} /> : null}
          <div class="verify__actions">
            <Button onClick={() => void start()}>{run.phase === 'idle' ? copy.recountButton : copy.startAgain}</Button>
          </div>
        </div>
      ) : null}

      {run.phase === 'downloading' ? (
        <div class="verify__progress" data-phase="downloading">
          <p role="status">{copy.downloading}</p>
          <Bar label={copy.downloading} />
          <div class="verify__actions">
            <Button variant="secondary" onClick={() => abort.current?.abort()}>
              {copy.stop}
            </Button>
          </div>
        </div>
      ) : null}

      {run.phase === 'running' ? (
        <div class="verify__section" data-phase="running">
          <p role="status">{copy.downloaded(formatBytes(run.size))}</p>
          {run.proofs ? (
            <div class="verify__progress" data-proofs>
              <Bar label={copy.progressLabel} value={run.proofs.done} max={Math.max(1, run.proofs.total)} />
              <p data-proof-count>{copy.proofsChecked(run.proofs.done, run.proofs.total)}</p>
              <p class="text-body-sm muted" data-estimate>
                {run.left === null ? copy.timeEstimating : run.proofs.done >= MIN_PROOFS && run.left > 0 ? copy.timeLeft(formatDuration(run.left)) : ''}
              </p>
            </div>
          ) : (
            <Bar label={copy.progressLabel} />
          )}
          <Checklist steps={run.steps} proofs={run.proofs} />
          <div class="verify__actions">
            <Button variant="secondary" onClick={() => abort.current?.abort()}>
              {copy.stop}
            </Button>
          </div>
        </div>
      ) : null}

      {run.phase === 'finished' ? <Finished run={run} id={id} onAgain={() => void start()} /> : null}
    </section>
  );
}

function Finished(props: { run: Extract<Run, { phase: 'finished' }>; id: string; onAgain: () => void }) {
  const { report, text } = props.run;
  const bundle = useMemo(() => {
    try {
      return JSON.parse(text) as Bundle;
    } catch {
      return undefined;
    }
  }, [text]);
  const steps = freshSteps();
  const details: Partial<Record<StepId, string>> = {};
  for (const s of report.steps) {
    steps[s.id] = s.ok ? 'done' : 'failed';
    details[s.id] = s.detail;
  }
  const failedAt = report.steps.find((s) => !s.ok);
  if (report.sealed) for (const id of ['seal_key', 'decrypt', 'tally'] as const) steps[id] = 'skipped';
  const published = bundle?.entries.find((e): e is Extract<LogEntry, { type: 'tally' }> => e.type === 'tally')?.body;
  const download = (
    <Button variant="secondary" onClick={() => saveText(`sealed-${props.id}.json`, text)}>
      {copy.downloadAll}
    </Button>
  );

  return (
    <div class="verify__section" data-phase="finished" data-ok={report.ok ? 'true' : 'false'}>
      <p role="status">{copy.downloaded(formatBytes(props.run.size))}</p>
      {failedAt ? (
        <Notice tone="error" title={copy.failTitle(stepLabel(failedAt.id))}>
          <p data-failure-detail>{failedAt.detail}</p>
          <p>{copy.failKeep}</p>
          <div class="verify__actions">{download}</div>
        </Notice>
      ) : report.sealed ? (
        <p class="verify__headline" data-outcome="sealed">
          {copy.sealedTitle}
        </p>
      ) : (
        <p class="verify__headline" data-outcome="pass">
          {published ? copy.passTitle : copy.noPublished}
        </p>
      )}
      {report.sealed ? <p>{copy.sealedBody}</p> : null}
      {report.ok && !report.sealed && report.tally && bundle ? <Counts bundle={bundle} recounted={report.tally} published={published} /> : null}
      <Checklist steps={steps} details={details} proofs={null} />
      <div class="verify__actions">
        {!failedAt ? download : null}
        <Button variant="quiet" onClick={props.onAgain}>
          {copy.startAgain}
        </Button>
      </div>
    </div>
  );
}

export default function Route() {
  const { params } = useRoute();
  const id = params.id ?? '';
  useDocumentTitle(copy.title);
  return (
    <div class="verify">
      <PageHead label={id} title={copy.title}>
        {copy.lede}
      </PageHead>
      <MyReceipt id={id} />
      <Recount id={id} />
      <section class="verify__section" aria-labelledby="verify-limits">
        <h2 class="heading-md label" id="verify-limits">
          {copy.limitsHeading}
        </h2>
        <p>{copy.limits}</p>
        <p class="linkrow">
          <a href="/honest">{copy.honest}</a>
        </p>
      </section>
    </div>
  );
}
