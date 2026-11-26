import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Receipt, SealedError, fromB64u } from '@sealed/protocol/core';
import type { Checkpoint, ServerKeyResponse, ServerLogEntry } from '@sealed/protocol/core';
import { SERVER_LOG_ID, checkReceipt, verifyChain, verifyCheckpoint } from '@sealed/protocol/log';
import { createApi } from '../../lib/api';
import { Button, Field, HashText, Notice, PageHead, Prose, Skeleton, TextArea, TextInput, useDocumentTitle } from '../../ui';
import { copy } from './copy';
import { PAGE, fingerprintOfInput } from './logic';
import './log.css';

const api = createApi();
const REFRESH_MS = 30_000;
const CHUNK = 500;

type Verdict =
  | { kind: 'ok' }
  | { kind: 'chain'; at: number }
  | { kind: 'head'; at: number }
  | { kind: 'signature' };

interface View {
  entries: ServerLogEntry[];
  checkpoint: Checkpoint;
  verdict: Verdict;
}

/** Fetches every entry after `held`, then verifies the chain and the head in the browser. */
async function loadLog(pk: Uint8Array, held: ServerLogEntry[]): Promise<View> {
  const entries = [...held];
  let checkpoint: Checkpoint;
  for (;;) {
    const res = await api.getServerLog({ from: entries.length, limit: CHUNK });
    checkpoint = res.checkpoint;
    entries.push(...res.entries);
    if (res.entries.length === 0 || entries.length >= checkpoint.size) break;
  }
  const last = held[held.length - 1];
  const fresh = entries.slice(held.length);
  const chain = verifyChain(fresh, last ? { from: { seq: last.seq, hash: last.hash } } : undefined);
  if (!chain.ok) return { entries, checkpoint, verdict: { kind: 'chain', at: held.length + chain.at } };
  if (chain.size !== checkpoint.size || chain.head !== checkpoint.head) {
    return { entries, checkpoint, verdict: { kind: 'head', at: Math.max(0, Math.min(entries.length, checkpoint.size) - 1) } };
  }
  if (checkpoint.poll_id !== SERVER_LOG_ID || !verifyCheckpoint(checkpoint, pk)) return { entries, checkpoint, verdict: { kind: 'signature' } };
  return { entries, checkpoint, verdict: { kind: 'ok' } };
}

async function loadPollEntries(id: string) {
  const entries = [];
  let checkpoint: Checkpoint;
  for (;;) {
    const res = await api.getEntries(id, { from: entries.length, limit: CHUNK });
    checkpoint = res.checkpoint;
    entries.push(...res.entries);
    if (res.entries.length === 0 || entries.length >= checkpoint.size) break;
  }
  return { entries, checkpoint };
}

function Loading() {
  return (
    <>
      <p class="muted">{copy.loading}</p>
      <Skeleton lines={2} />
    </>
  );
}

function Verification({ view }: { view: View }) {
  const v = view.verdict;
  if (v.kind === 'ok') {
    return (
      <div class="log__verified" data-testid="chain-verified">
        <p class="label">{copy.chainVerified}</p>
        <p>{copy.chainVerifiedDetail(view.entries.length)}</p>
      </div>
    );
  }
  if (v.kind === 'chain') {
    return (
      <Notice tone="error" title={copy.badChain(v.at)}>
        <p>{copy.badChainBody}</p>
      </Notice>
    );
  }
  if (v.kind === 'head') {
    return (
      <Notice tone="error" title={copy.badHead(v.at)}>
        <p>{copy.badHeadBody}</p>
      </Notice>
    );
  }
  return (
    <Notice tone="error" title={copy.badSig}>
      <p>{copy.badSigBody}</p>
    </Notice>
  );
}

export default function Route() {
  useDocumentTitle(copy.title);
  const [key, setKey] = useState<ServerKeyResponse | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const pk = useMemo(() => {
    try {
      return key ? fromB64u(key.pk) : null;
    } catch {
      return null;
    }
  }, [key]);
  const viewRef = useRef<View | null>(null);
  viewRef.current = view;

  useEffect(() => {
    let live = true;
    api
      .getServerKey()
      .then((k) => live && setKey(k))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!pk) return;
    const current = viewRef.current;
    const held = current && current.verdict.kind === 'ok' ? current.entries : [];
    try {
      const next = await loadLog(pk, held);
      setView(next);
      setEmpty(false);
      setFailed(false);
    } catch (e) {
      if (!(e instanceof SealedError)) throw e;
      if (e.code === 'not_found') {
        setEmpty(true);
        return;
      }
      if (!viewRef.current) setFailed(true);
    }
  }, [pk]);

  useEffect(() => {
    if (!pk) return;
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [pk, refresh]);

  // Find my poll
  const [find, setFind] = useState('');
  const fingerprint = useMemo(() => (find.trim() ? fingerprintOfInput(find) : null), [find]);

  // Check a receipt
  const [receiptText, setReceiptText] = useState('');
  const [checking, setChecking] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; title: string; body: string } | null>(null);

  const checkIt = async () => {
    setOutcome(null);
    const bad = (body: string) => setOutcome({ ok: false, title: copy.receiptBad, body });
    let receipt: Receipt;
    try {
      const parsed = Receipt.safeParse(JSON.parse(receiptText));
      if (!parsed.success) return bad(copy.receiptNotJson);
      receipt = parsed.data;
    } catch {
      return bad(copy.receiptNotJson);
    }
    if (!pk) return bad(copy.receiptNoKey);
    setChecking(true);
    try {
      const { entries, checkpoint } = await loadPollEntries(receipt.poll_id);
      const res = checkReceipt(receipt, entries as never, checkpoint, pk);
      if (res.ok) setOutcome({ ok: true, title: copy.receiptOk, body: copy.receiptOkBody(receipt.seq) });
      else bad(copy.reasons[res.reason] ?? copy.receiptBad);
    } catch (e) {
      bad(e instanceof SealedError && e.code === 'not_found' ? copy.receiptNoPoll : copy.receiptFetch);
    } finally {
      setChecking(false);
    }
  };

  const newestFirst = useMemo(() => (view ? [...view.entries].reverse() : []), [view]);
  const rows = newestFirst.slice(0, shown);
  const matches = fingerprint ? view?.entries.filter((e) => e.body.poll === fingerprint).length ?? 0 : 0;

  return (
    <div class="log">
      <PageHead label="Transparency log" title={copy.title}>
        {copy.intro}
      </PageHead>
      <Prose>
        <p>
          {copy.noWitness} <a href="/honest">{copy.honestLink}</a>.
        </p>
      </Prose>

      <section aria-labelledby="log-key">
        <h2 id="log-key" class="heading">
          {copy.keyHeading}
        </h2>
        {key ? (
          <dl class="log__facts">
            <dt>{copy.keyId}</dt>
            <dd>
              <HashText value={key.key_id} label="the key id" head={key.key_id.length} tail={0} />
            </dd>
            <dt>{copy.publicKey}</dt>
            <dd data-testid="server-pk">
              <HashText value={key.pk} label="the public key" head={key.pk.length} tail={0} />
            </dd>
            <dt>{copy.algorithm}</dt>
            <dd>{copy.algorithmValue}</dd>
          </dl>
        ) : failed ? (
          <Notice tone="warn" title={copy.offline}>
            <p>{copy.offlineBody}</p>
          </Notice>
        ) : (
          <Loading />
        )}
        <h3>{copy.pinHeading}</h3>
        <p>{copy.pinBody}</p>
      </section>

      <section aria-labelledby="log-heads">
        <h2 id="log-heads" class="heading">
          {copy.headsHeading}
        </h2>
        <p>{copy.unlisted}</p>
        {view ? (
          <>
            {/* Only a failure is an alert. A good verdict is plain text so a refresh announces nothing. */}
            <Verification view={view} />
            {rows.length === 0 ? (
              <p class="log__result">{copy.empty}</p>
            ) : (
              <table class="log__table">
                <caption>{copy.tableCaption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{copy.colPosition}</th>
                    <th scope="col">{copy.colPoll}</th>
                    <th scope="col">{copy.colSize}</th>
                    <th scope="col">{copy.colHead}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => {
                    const match = fingerprint !== null && e.body.poll === fingerprint;
                    return (
                      <tr key={e.seq} data-match={match ? 'true' : undefined}>
                        <td>
                          {e.seq}
                          {match ? <span class="log__tag">{copy.yourPoll}</span> : null}
                        </td>
                        <td>
                          <HashText value={e.body.poll} label="the poll fingerprint" head={8} tail={4} copy={false} />
                        </td>
                        <td>{e.body.size}</td>
                        <td>
                          <HashText value={e.body.head} label="the head hash" head={8} tail={4} copy={false} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {shown < newestFirst.length ? (
              <div class="log__actions">
                <Button variant="secondary" onClick={() => setShown((n) => n + PAGE)}>
                  {copy.loadOlder}
                </Button>
              </div>
            ) : null}
          </>
        ) : empty ? (
          <p class="log__result">{copy.empty}</p>
        ) : failed && key ? (
          <Notice tone="warn" title={copy.offline}>
            <p>{copy.offlineBody}</p>
          </Notice>
        ) : (
          <Loading />
        )}
      </section>

      <section aria-labelledby="log-find">
        <h2 id="log-find" class="heading">
          {copy.findHeading}
        </h2>
        <Field label={copy.findLabel} hint={copy.findHint} error={find.trim() && !fingerprint ? copy.findNone : undefined}>
          {(c) => <TextInput {...c} mono value={find} autocomplete="off" spellcheck={false} onInput={(e) => setFind(e.currentTarget.value)} />}
        </Field>
        {fingerprint ? (
          <div class="log__result" aria-live="polite">
            <p>
              {copy.findFingerprint}: <HashText value={fingerprint} label="your fingerprint" head={8} tail={6} />
            </p>
            <p data-testid="find-count">{copy.findMatches(matches)}</p>
            {shown < newestFirst.length ? <p>{copy.findMore}</p> : null}
          </div>
        ) : null}
      </section>

      <section aria-labelledby="log-receipt">
        <h2 id="log-receipt" class="heading">
          {copy.receiptHeading}
        </h2>
        <Field label={copy.receiptLabel} hint={copy.receiptHint}>
          {(c) => <TextArea {...c} class="control--mono" rows={4} value={receiptText} spellcheck={false} onInput={(e) => setReceiptText(e.currentTarget.value)} />}
        </Field>
        <div class="log__actions">
          <Button onClick={checkIt} busy={checking} busyLabel={copy.receiptBusy} disabled={!receiptText.trim()}>
            {copy.receiptButton}
          </Button>
        </div>
        {outcome ? (
          <div class="log__result" data-testid="receipt-outcome">
            <Notice tone={outcome.ok ? 'info' : 'error'} title={outcome.title}>
              <p>{outcome.body}</p>
            </Notice>
          </div>
        ) : null}
      </section>
    </div>
  );
}
