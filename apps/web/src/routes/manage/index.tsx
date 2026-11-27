import { useEffect, useRef, useState } from 'preact/hooks';
import { api as paths, fromB64u, page, toB64u, type AdminResponse, type GetPollResponse } from '@sealed/protocol/core';
import { deriveAdmin } from '@sealed/protocol/crypto';
import { createApi, parseFragment, stripFragment, vault, VaultUnavailable } from '../../lib';
import {
  Button,
  CopyField,
  Empty,
  Field,
  LinkButton,
  Notice,
  PageHead,
  QrCode,
  Sheet,
  Skeleton,
  Stat,
  TextInput,
  announce,
  copyText,
  useDocumentTitle,
  useToast,
} from '../../ui';
import { copy, errorText } from './copy';
import {
  buildInviteRows,
  buildOrganiserFile,
  copyAllText,
  organiserFileName,
  organiserLink,
  parseOrganiserFile,
} from './organiser';
import './manage.css';

const api = createApi();

type Poll = GetPollResponse['poll'];
type Status = Poll['status'];

type Load =
  | { kind: 'loading' }
  | { kind: 'error'; code: string; retry?: number }
  | { kind: 'ready'; poll: Poll; admin: AdminResponse };

function readVault(id: string) {
  try {
    return vault.get('admin', id);
  } catch {
    return undefined;
  }
}

/** The secret from the fragment wins, else the vault's. */
function findSecret(id: string): { secret?: string; fromFragment: boolean } {
  const k = parseFragment(typeof window === 'undefined' ? '' : window.location.hash).k;
  if (k) return { secret: k, fromFragment: true };
  return { secret: readVault(id)?.admin_secret, fromFragment: false };
}

function errorOf(e: unknown): { code: string; retry?: number } {
  const err = e as { code?: string; retryAfterSeconds?: number };
  return { code: err?.code ?? 'other', retry: err?.retryAfterSeconds };
}

function questionTitle(poll: Poll): string {
  const first = poll.def.questions[0]?.prompt ?? '';
  const more = poll.def.questions.length - 1;
  return more > 0 ? `${first} (and ${more} more)` : first;
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Route(props: { id?: string }) {
  const id = props.id ?? '';
  useDocumentTitle(copy.title);
  const toast = useToast();
  const [initial] = useState(() => findSecret(id));
  const [secret, setSecret] = useState<string | undefined>(initial.secret);
  const [tokens, setTokens] = useState<string[]>(() => readVault(id)?.invite_tokens ?? []);
  const [labels, setLabels] = useState<string[]>(() => readVault(id)?.labels ?? []);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('open');
  const [counts, setCounts] = useState({ roll: 0, ballots: 0 });
  const [admin, setAdmin] = useState<AdminResponse | undefined>();
  const [storageFailed, setStorageFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<{ code: string; retry?: number } | undefined>();
  const [fileError, setFileError] = useState('');
  const shareRef = useRef<HTMLDivElement>(null);

  const created = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('created') === '1';
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  // Keep the key from the fragment in the vault, then take it out of the address bar.
  useEffect(() => {
    if (initial.fromFragment && initial.secret) {
      try {
        vault.update('admin', id, (cur) => ({ ...cur, admin_secret: initial.secret! }));
      } catch (e) {
        if (e instanceof VaultUnavailable) setStorageFailed(true);
      }
      stripFragment();
    }
    if (created) announce(copy.live);
  }, []);

  // Load the poll and the organiser view. The admin token goes in a header and nothing else is secret on the wire.
  useEffect(() => {
    if (!secret) return;
    let cancelled = false;
    setLoad({ kind: 'loading' });
    let token: string;
    try {
      token = toB64u(deriveAdmin(fromB64u(secret), id).adminToken);
    } catch {
      setLoad({ kind: 'error', code: 'unauthorized' });
      return;
    }
    void Promise.allSettled([api.getPoll(id), api.getAdmin(id, token)]).then(([p, a]) => {
      if (cancelled) return;
      if (p.status === 'rejected') return setLoad({ kind: 'error', ...errorOf(p.reason) });
      if (a.status === 'rejected') {
        const err = errorOf(a.reason);
        if (err.code === 'unauthorized' && readVault(id)?.admin_secret === secret) {
          // A key that the server refuses is not worth keeping.
          try {
            vault.remove('admin', id);
          } catch {
            // nothing to clean up
          }
        }
        return setLoad({ kind: 'error', ...err });
      }
      setStatus(p.value.poll.status);
      setCounts({ roll: a.value.roll_size, ballots: a.value.ballot_count });
      setAdmin(a.value);
      setLoad({ kind: 'ready', poll: p.value.poll, admin: a.value });
    });
    return () => {
      cancelled = true;
    };
  }, [secret, id, attempt]);

  const ready = load.kind === 'ready';
  const invite = ready && load.poll.def.eligibility === 'invite';

  // Turnout over server-sent events. In invite polls a new joiner also flips a row, so ask again.
  useEffect(() => {
    if (!ready || !secret) return;
    return api.subscribe(id, (s) => {
      setStatus(s.status);
      setCounts({ roll: s.roll_size, ballots: s.ballot_count });
    });
  }, [ready, id, secret]);

  useEffect(() => {
    if (!invite || !secret) return;
    let cancelled = false;
    const token = toB64u(deriveAdmin(fromB64u(secret), id).adminToken);
    api
      .getAdmin(id, token)
      .then((a) => {
        if (!cancelled) setAdmin(a);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [invite, counts.roll, id, secret]);

  // Land on the voter link already selected.
  useEffect(() => {
    if (!ready || invite) return;
    const input = shareRef.current?.querySelector('input');
    input?.focus({ preventScroll: true });
    input?.select();
  }, [ready, invite]);

  function adminToken(): string {
    return toB64u(deriveAdmin(fromB64u(secret!), id).adminToken);
  }

  function saveVault(nextTokens: string[], nextLabels: string[]) {
    try {
      vault.update('admin', id, (cur) => ({
        admin_secret: cur?.admin_secret ?? secret!,
        invite_tokens: nextTokens,
        labels: nextLabels,
      }));
    } catch {
      setStorageFailed(true);
    }
  }

  function setLabel(index: number, value: string) {
    const next = tokens.map((_, i) => (i === index ? value : (labels[i] ?? '')));
    setLabels(next);
    saveVault(tokens, next);
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setFileError('');
    const restored = parseOrganiserFile(await file.text().catch(() => ''));
    if (!restored) return setFileError(copy.noKey.fileUnreadable);
    if (restored.pollId !== id) return setFileError(copy.noKey.fileWrongPoll);
    try {
      vault.set('admin', id, { admin_secret: restored.secret, labels: restored.labels, invite_tokens: restored.tokens });
    } catch {
      setStorageFailed(true);
    }
    setTokens(restored.tokens);
    setLabels(restored.labels);
    setSecret(restored.secret);
  }

  async function run(action: () => Promise<Status>) {
    setBusy(true);
    setActionError(undefined);
    try {
      const next = await action();
      setStatus(next);
      setConfirm(false);
      announce(next === 'closed' ? copy.close.closedDone : copy.close.results);
    } catch (e) {
      const err = errorOf(e);
      setActionError(err);
      if (err.code === 'closed') setStatus((s) => (s === 'open' ? 'closed' : s));
    } finally {
      setBusy(false);
    }
  }

  const sealSk = () => toB64u(deriveAdmin(fromB64u(secret!), id).sealSk);

  // ---- no key ----
  if (!secret) {
    return (
      <div class="manage">
        <PageHead label={copy.title} title={copy.noKey.title} />
        <div class="manage__row">
          <LinkButton href={page.vote(id)} variant="primary">
            {copy.noKey.ballot}
          </LinkButton>
        </div>
        <Field label={copy.noKey.fileLabel} hint={copy.noKey.fileHint} error={fileError || undefined}>
          {(c) => (
            <input
              {...c}
              type="file"
              class="control"
              accept=".json,application/json"
              onChange={(e) => void onFile(e.currentTarget.files?.[0])}
            />
          )}
        </Field>
        {toast.node}
      </div>
    );
  }

  // ---- loading and errors ----
  if (load.kind === 'loading') {
    return (
      <div class="manage" aria-busy="true">
        <p class="label">{copy.loading}</p>
        <Skeleton />
      </div>
    );
  }
  if (load.kind === 'error') {
    return (
      <div class="manage">
        <Empty
          level={1}
          title={load.code === 'unauthorized' ? copy.errors.unauthorized : errorText(load.code, load.retry)}
          action={
            load.code === 'unauthorized' ? (
              <div class="manage__row">
                <LinkButton href={page.vote(id)} variant="secondary">
                  {copy.noKey.ballot}
                </LinkButton>
              </div>
            ) : load.code === 'not_found' ? (
              <div class="manage__row">
                <LinkButton href="/new" variant="secondary">
                  {copy.errors.startPoll}
                </LinkButton>
              </div>
            ) : (
              <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
                {copy.errors.retry}
              </Button>
            )
          }
        />
        {load.code === 'unauthorized' ? (
          <Field label={copy.noKey.fileLabel} hint={copy.noKey.fileHint} error={fileError || undefined}>
            {(c) => (
              <input
                {...c}
                type="file"
                class="control"
                accept=".json,application/json"
                onChange={(e) => void onFile(e.currentTarget.files?.[0])}
              />
            )}
          </Field>
        ) : null}
      </div>
    );
  }

  // ---- the page ----
  const { poll } = load;
  const def = poll.def;
  const mode = def.results === 'live' ? 'live' : def.unseal === 'auto' ? 'automatic' : 'organiser';
  const voterLink = origin + page.vote(id);
  const rows = invite ? buildInviteRows(id, origin, tokens, labels, admin?.invites ?? []) : [];
  const joinedTotal = admin?.invites.filter((i) => i.joined).length ?? 0;
  const confirmText = copy.close[mode];
  const sealedAndClosed = status === 'closed' && mode === 'organiser';

  const share = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: questionTitle(poll), url: voterLink });
      } catch {
        // The reader closed the share sheet. Nothing to say.
      }
      return;
    }
    toast.show((await copyText(voterLink)) ? copy.share.copied : copy.share.copyFailed);
  };

  const copyAll = async () => toast.show((await copyText(copyAllText(rows))) ? copy.invites.copiedAll : copy.invites.copyFailed);

  return (
    <div class="manage">
      <div class="manage__head">
        <p class="label">{copy.title}</p>
        <h1 class="manage__title">{questionTitle(poll)}</h1>
        {created ? <p class="manage__live text-body-sm">{copy.live}</p> : null}
      </div>

      {invite ? (
        <section class="manage__section" aria-labelledby="invites-h">
          <h2 class="heading" id="invites-h">
            {copy.invites.heading}
          </h2>
          {rows.length === 0 ? (
            <Notice>
              {copy.invites.noTokens} {copy.invites.joinedCount(joinedTotal, admin?.invites.length ?? 0)}
            </Notice>
          ) : (
            <>
              <Notice>{copy.invites.notice}</Notice>
              <div class="manage__actions">
                <Button variant="secondary" onClick={() => void copyAll()}>
                  {copy.invites.copyAll}
                </Button>
              </div>
              <div class="manage__table-wrap">
                <table class="manage__table" data-testid="invites">
                  <thead>
                    <tr>
                      <th scope="col">{copy.invites.labelHeader}</th>
                      <th scope="col">{copy.invites.linkHeader}</th>
                      <th scope="col">{copy.invites.stateHeader}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.hash}>
                        <td>
                          <TextInput
                            value={r.label}
                            placeholder={copy.invites.placeholder(r.index + 1)}
                            aria-label={copy.invites.labelName(r.index + 1)}
                            maxLength={80}
                            onInput={(e) => setLabel(r.index, e.currentTarget.value)}
                          />
                        </td>
                        <td>
                          <span class="manage__link">{r.link}</span>
                          <Button
                            variant="quiet"
                            aria-label={copy.invites.copyName(r.name)}
                            onClick={async () =>
                              toast.show((await copyText(r.link)) ? copy.invites.copiedOne : copy.invites.copyFailed)
                            }
                          >
                            {copy.invites.copy}
                          </Button>
                        </td>
                        <td>
                          <span class="manage__state" data-joined={r.joined ? 'true' : 'false'}>
                            {r.joined ? copy.invites.joined : copy.invites.notYet}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      ) : (
        <section class="manage__share" aria-labelledby="share-h">
          <h2 class="sr-only" id="share-h">
            {copy.share.heading}
          </h2>
          <div ref={shareRef}>
            <CopyField value={voterLink} label={copy.share.linkLabel} />
          </div>
          <div class="manage__row">
            <Button variant="primary" onClick={() => void share()}>
              {copy.share.share}
            </Button>
            <Button variant="secondary" onClick={() => setFullScreen(true)}>
              {copy.share.fullScreen}
            </Button>
          </div>
          <div class="manage__qr" data-qr-value={voterLink}>
            <QrCode value={voterLink} label={copy.share.qrLabel} />
          </div>
        </section>
      )}

      <section class="manage__section" aria-labelledby="turnout-h">
        <h2 class="heading" id="turnout-h">
          {copy.turnout.heading}
        </h2>
        <div class="manage__stats">
          <Stat value={counts.roll} label={copy.turnout.roll} />
          <Stat value={counts.ballots} label={copy.turnout.ballots} />
        </div>
      </section>

      <section class="manage__section" aria-labelledby="close-h">
        <h2 class="heading" id="close-h">
          {copy.close.heading}
        </h2>
        {status === 'open' ? (
          <div class="manage__row">
            <Button
              variant="primary"
              onClick={() => {
                setActionError(undefined);
                setConfirm(true);
              }}
            >
              {copy.close.button}
            </Button>
          </div>
        ) : null}
        {sealedAndClosed ? (
          <>
            <p class="text-body">{copy.close.openResultsText}</p>
            <div class="manage__row">
              <Button
                variant="primary"
                busy={busy}
                busyLabel={copy.close.openResultsBusy}
                onClick={() => void run(async () => (await api.unseal(id, adminToken(), { seal_sk: sealSk() })).status)}
              >
                {copy.close.openResults}
              </Button>
            </div>
          </>
        ) : null}
        {status === 'closed' && mode !== 'organiser' ? <p class="text-body">{copy.close.waitingAuto}</p> : null}
        {status === 'unsealed' ? (
          <div class="manage__row">
            <LinkButton href={page.results(id)} variant="primary">
              {copy.close.results}
            </LinkButton>
          </div>
        ) : null}
        {!confirm && actionError ? (
          <Notice tone="error">{errorText(actionError.code, actionError.retry)}</Notice>
        ) : null}
      </section>

      <section class="manage__section" aria-labelledby="safe-h">
        <h2 class="sr-only" id="safe-h">
          {copy.safe.title}
        </h2>
        <Notice tone="warn" title={copy.safe.title}>
          {storageFailed ? <p>{copy.errors.storage}</p> : null}
          <div class="manage__actions">
            <Button
              variant="secondary"
              onClick={async () =>
                toast.show((await copyText(organiserLink(id, origin, secret))) ? copy.safe.copiedLink : copy.share.copyFailed)
              }
            >
              {copy.safe.copyLink}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                const file = buildOrganiserFile(id, origin, secret, buildInviteRows(id, origin, tokens, labels, []));
                download(organiserFileName(id), JSON.stringify(file, null, 2));
                toast.show(copy.safe.downloaded);
              }}
            >
              {copy.safe.download}
            </Button>
          </div>
        </Notice>
      </section>

      <section class="manage__section" aria-labelledby="all-h">
        <h2 class="heading" id="all-h">
          {copy.everything.heading}
        </h2>
        <p class="text-body-sm">{copy.everything.body}</p>
        <div class="manage__row">
          <LinkButton href={paths.bundle(id)} download={`sealed-${id}.json`} variant="secondary">
            {copy.everything.link}
          </LinkButton>
        </div>
      </section>

      <Sheet open={confirm} onClose={() => setConfirm(false)} title={copy.close.sheetTitle}>
        <p class="text-body">{confirmText}</p>
        {actionError ? <Notice tone="error">{errorText(actionError.code, actionError.retry)}</Notice> : null}
        <div class="manage__actions">
          <Button
            variant="primary"
            busy={busy}
            busyLabel={copy.close.busy}
            onClick={() =>
              void run(async () =>
                (await api.close(id, adminToken(), mode === 'organiser' ? { seal_sk: sealSk() } : {})).status,
              )
            }
          >
            {copy.close.confirm}
          </Button>
          <Button variant="quiet" onClick={() => setConfirm(false)}>
            {copy.close.cancel}
          </Button>
        </div>
      </Sheet>

      <Sheet open={fullScreen} onClose={() => setFullScreen(false)} title={copy.share.fullScreenTitle}>
        <div class="manage__qr-big" data-qr-value={voterLink}>
          <QrCode value={voterLink} label={copy.share.qrLabel} />
        </div>
      </Sheet>
      {toast.node}
    </div>
  );
}
