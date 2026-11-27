import { page as pages, type Question } from '@sealed/protocol/core';
import type { Answer } from '@sealed/protocol/crypto';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useRoute } from 'preact-iso';
import { createApi } from '../../lib/api';
import { parseFragment, stripFragment } from '../../lib/fragment';
import { vault } from '../../lib/vault';
import { Button, LinkButton, Notice, OptionButton, PageHead, Progress, Skeleton, announce, useDocumentTitle, type OptionState } from '../../ui';
import { copy } from './copy';
import { createKeep } from './keep';
import { initialState, reduce, runCredential, runLoad, runRefresh, runSend, type Deps, type Effect, type Event, type Poll, type State } from './machine';
import { getVoteProver } from './prover-port';
import './vote.css';

const UNDO_SECONDS = 4;

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

/** A single question with a single pick is the one tap flow. Everything else gets a Cast ballot button. */
const isOneTap = (poll: Poll) => poll.def.questions.length === 1 && poll.def.questions[0]!.kind === 'single';

function answersFromDraft(poll: Poll, draft: number[][]): Answer[] | null {
  const out: Answer[] = [];
  for (let i = 0; i < poll.def.questions.length; i++) {
    const q = poll.def.questions[i]!;
    const d = draft[i] ?? [];
    if (d.length === 0) return null;
    out.push(q.kind === 'single' ? d[0]! : q.kind === 'multi' ? [...d].sort((a, b) => a - b) : [...d]);
  }
  return out;
}

export default function Route() {
  const { params, query } = useRoute();
  const id = params.id ?? '';
  const instant = query.instant === '1';
  const reduced = usePrefersReducedMotion();

  const [state, setState] = useState<State>(initialState);
  const stateRef = useRef<State>(initialState);
  const [poll, setPoll] = useState<Poll | null>(null);
  const pollRef = useRef<Poll | null>(null);
  const [draft, setDraft] = useState<number[][]>([]);
  const [progress, setProgress] = useState(0);
  const [count, setCount] = useState(UNDO_SECONDS);
  const [undoRun, setUndoRun] = useState(0);
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const countTimer = useRef<ReturnType<typeof setInterval>>(undefined);
  const invite = useRef<string | undefined>(undefined);

  const deps = useMemo<Deps>(() => ({ api: createApi(), vault, prover: getVoteProver(), keep: createKeep() }), []);

  const dispatchRef = useRef<(e: Event) => void>(() => undefined);
  const perform = useCallback(
    (effect: Effect) => {
      const io = { emit: (e: Event) => dispatchRef.current(e), onPoll: (p: Poll) => { pollRef.current = p; setPoll(p); } };
      switch (effect.type) {
        case 'startUndo':
          setCount(UNDO_SECONDS);
          setUndoRun((n) => n + 1);
          undoTimer.current = setTimeout(() => dispatchRef.current({ type: 'windowEnded' }), UNDO_SECONDS * 1000);
          countTimer.current = setInterval(() => setCount((n) => Math.max(1, n - 1)), 1000);
          break;
        case 'cancelUndo':
          clearTimeout(undoTimer.current);
          clearInterval(countTimer.current);
          break;
        case 'send': {
          clearInterval(countTimer.current);
          const s = stateRef.current;
          if (pollRef.current && s.answers) void runSend(deps, pollRef.current, s.answers, s.revoting, io);
          break;
        }
        case 'cred':
          void runCredential(deps, id, io, invite.current, false);
          break;
        case 'refresh':
          void runRefresh(deps, id, io);
          break;
        case 'load':
          void runLoad(deps, id, { ...io, invite: invite.current });
          break;
      }
    },
    [deps, id],
  );
  dispatchRef.current = (e: Event) => {
    const r = reduce(stateRef.current, e);
    stateRef.current = r.state;
    setState(r.state);
    r.effects.forEach(perform);
  };
  const dispatch = (e: Event) => dispatchRef.current(e);

  // Load: with no user action, the poll, the voter record, the join, the roll and the credential.
  useEffect(() => {
    stateRef.current = initialState;
    setState(initialState);
    setPoll(null);
    pollRef.current = null;
    setDraft([]);
    const fromUrl = parseFragment(window.location.hash).i;
    if (fromUrl) {
      invite.current = fromUrl;
      stripFragment();
    }
    void runLoad(deps, id, {
      invite: invite.current,
      emit: (e) => dispatchRef.current(e),
      onPoll: (p) => {
        pollRef.current = p;
        setPoll(p);
      },
    });
    return () => {
      clearTimeout(undoTimer.current);
      clearInterval(countTimer.current);
    };
  }, [id, deps]);

  // Countdown for automatic retries.
  const retrying = state.retry !== null;
  useEffect(() => {
    if (!retrying) return;
    const t = setInterval(() => dispatchRef.current({ type: 'tick' }), 1000);
    return () => clearInterval(t);
  }, [retrying]);

  // The prover's progress while it works.
  const proving = state.cred === 'proving' || state.cred === 'joining';
  useEffect(() => {
    if (!proving) return;
    const t = setInterval(() => setProgress(deps.prover.progress()), 200);
    return () => clearInterval(t);
  }, [proving, deps]);

  useEffect(() => {
    if (state.revoting) setDraft([]);
  }, [state.revoting]);

  const question = poll?.def.questions[0]?.prompt ?? '';
  useDocumentTitle(question);

  const wasCast = useRef(false);
  useEffect(() => {
    if (state.phase === 'cast' && !wasCast.current && stateRef.current.phase === 'cast') announce(state.already ? copy.cast.already : copy.cast.title);
    wasCast.current = state.phase === 'cast';
  }, [state.phase, state.already]);

  const oneTap = poll ? isOneTap(poll) : false;

  // ---- views ----
  const head = poll ? (
    oneTap ? (
      <PageHead title={question} statement class="vote__q" />
    ) : (
      <PageHead label={`${poll.def.questions.length} questions`} title={copy.manyTitle} />
    )
  ) : (
    <>
      <h1 class="sr-only">{copy.loading}</h1>
      <Skeleton lines={2} />
    </>
  );

  let body;
  if (state.phase === 'loading' || !poll) {
    body = state.phase === 'loading' ? null : <PhaseNotice state={state} id={id} dispatch={dispatch} />;
  } else if (state.phase === 'cast') {
    body = <CastView poll={poll} id={id} state={state} keep={deps.keep} dispatch={dispatch} />;
  } else if (state.phase in copy.phases) {
    body = <PhaseNotice state={state} id={id} dispatch={dispatch} />;
  } else {
    body = (
      <Ballot
        poll={poll}
        state={state}
        draft={draft}
        setDraft={setDraft}
        oneTap={oneTap}
        instant={instant}
        reduced={reduced}
        count={count}
        undoRun={undoRun}
        progress={progress}
        dispatch={dispatch}
      />
    );
  }

  return (
    <div class="vote">
      {head}
      {body}
      <p class="vote__foot label">
        <a href="/honest">{copy.footer}</a>
      </p>
    </div>
  );
}

// ---- terminal states ----

function PhaseNotice(props: { state: State; id: string; dispatch: (e: Event) => void }) {
  const key = props.state.phase === 'unsupported' ? props.state.unsupported : props.state.phase;
  const c = copy.phases[key as keyof typeof copy.phases];
  if (!c) return null;
  const tone = props.state.phase === 'closed' || props.state.phase === 'roll_full' ? 'info' : 'warn';
  return (
    <Notice tone={tone} title={c.title}>
      {c.body ? <p>{c.body}</p> : null}
      {c.to === 'results' ? (
        <p class="vote__notice-actions">
          <LinkButton href={pages.results(props.id)}>{c.action}</LinkButton>
        </p>
      ) : null}
      {c.to === 'home' ? (
        <p class="vote__notice-actions">
          <LinkButton href="/">{c.action}</LinkButton>
        </p>
      ) : null}
      {c.to === 'retry' ? (
        <p class="vote__notice-actions">
          <Button onClick={() => props.dispatch({ type: 'retryNow' })}>{c.action}</Button>
        </p>
      ) : null}
    </Notice>
  );
}

// ---- cast state ----

function CastView(props: { poll: Poll; id: string; state: State; keep: Deps['keep']; dispatch: (e: Event) => void }) {
  const { poll, id, state } = props;
  const choice = props.keep.getChoice(id);
  return (
    <div class="vote__done">
      <h2 class="vote__done-title">{copy.cast.title}</h2>
      {state.already ? <p>{copy.cast.already}</p> : null}
      <p>{copy.next(poll.def)}</p>
      <div class="vote__choice">
        <p class="label">{copy.cast.choice}</p>
        {choice ? (
          poll.def.questions.map((q, i) => <ChoiceLine key={i} q={q} answer={choice[i]} many={poll.def.questions.length > 1} />)
        ) : (
          <p>{copy.cast.unknownChoice}</p>
        )}
        <p class="text-body-sm muted">{copy.cast.private}</p>
      </div>
      <div class="vote__links">
        <LinkButton href={pages.verify(id)}>{copy.cast.receipt}</LinkButton>
        <LinkButton href={pages.results(id)}>{copy.cast.results}</LinkButton>
      </div>
      {poll.def.revote && poll.status === 'open' ? (
        <div class="vote__section">
          <p class="text-body-sm muted">{copy.changeVoteHint}</p>
          <div class="vote__links">
            <Button variant="quiet" onClick={() => props.dispatch({ type: 'changeVote' })}>
              {copy.changeVote}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ChoiceLine(props: { q: Question; answer: Answer | undefined; many: boolean }) {
  const { q, answer } = props;
  if (answer === undefined) return null;
  const picked = Array.isArray(answer) ? answer : [answer];
  return (
    <div>
      {props.many ? <p class="text-body-sm muted">{q.prompt}</p> : null}
      {q.kind === 'ranked' ? (
        <ol>
          {picked.map((o, n) => (
            <li key={o} class="vote__choice-answer">
              {n + 1}. {q.options[o]}
            </li>
          ))}
        </ol>
      ) : (
        picked.map((o) => (
          <p key={o} class="vote__choice-answer">
            {q.options[o]}
          </p>
        ))
      )}
    </div>
  );
}

// ---- the ballot ----

interface BallotProps {
  poll: Poll;
  state: State;
  draft: number[][];
  setDraft: (d: number[][]) => void;
  oneTap: boolean;
  instant: boolean;
  reduced: boolean;
  count: number;
  undoRun: number;
  progress: number;
  dispatch: (e: Event) => void;
}

function Ballot(props: BallotProps) {
  const { poll, state, dispatch } = props;
  const qs = poll.def.questions;
  const busy = state.phase === 'sending';
  const complete = answersFromDraft(poll, props.draft);

  const toggle = (qi: number, option: number) => {
    const q = qs[qi]!;
    const cur = props.draft[qi] ?? [];
    let next: number[];
    if (q.kind === 'single') next = [option];
    else if (cur.includes(option)) next = cur.filter((o) => o !== option);
    else next = [...cur, option];
    const all = props.draft.slice();
    all[qi] = next;
    props.setDraft(all);
  };
  const move = (qi: number, option: number, by: -1 | 1) => {
    const cur = (props.draft[qi] ?? []).slice();
    const at = cur.indexOf(option);
    const to = at + by;
    if (at < 0 || to < 0 || to >= cur.length) return;
    [cur[at], cur[to]] = [cur[to]!, cur[at]!];
    const all = props.draft.slice();
    all[qi] = cur;
    props.setDraft(all);
    announce(copy.rankNow(qs[qi]!.options[option]!, to + 1));
  };

  const sealing = (
    <div class="vote__sealing">
      <Progress label={copy.sealing} value={Math.round(props.progress * 100)} />
    </div>
  );
  const waiting = busy && state.stage === 'waiting';
  const stageText = state.stage === 'waiting' ? copy.sealing : copy.sending;
  // Sealing and sending are said once when they start, not on every progress tick.
  useEffect(() => {
    if (busy) announce(stageText);
  }, [busy, stageText]);

  const notice = state.notice ? copy.notices[state.notice] : null;
  const noticeView = notice ? (
    <Notice tone="warn" title={notice.title}>
      <p>
        {notice.body}
        {state.retry ? ` ${state.notice === 'rate_limited' ? copy.waitFor(state.retry.seconds) : copy.nextTry(state.retry.seconds)}` : ''}
      </p>
      <p class="vote__notice-actions">
        <Button onClick={() => dispatch({ type: 'retryNow' })}>{copy.tryAgain}</Button>
      </p>
    </Notice>
  ) : null;

  if (props.oneTap) {
    const q = qs[0]!;
    const chosen = typeof state.answers?.[0] === 'number' ? (state.answers[0] as number) : null;
    return (
      <>
        <div class="vote__options" role="group" aria-label={q.prompt}>
          {q.options.map((label, i) => {
            let st: OptionState = 'idle';
            let text: string | undefined;
            if (chosen === i) {
              st = busy ? 'pending' : 'selected';
              text = busy ? stageText : copy.selected;
              if (state.stage === 'retrying' || state.stage === 'refused') st = 'selected';
            } else if (busy) st = 'disabled';
            return (
              <OptionButton
                key={i}
                label={label}
                state={st}
                stateText={text}
                onSelect={() => dispatch({ type: 'choose', answers: [i], instant: props.instant })}
              />
            );
          })}
        </div>
        {waiting ? sealing : null}
        {state.phase === 'chosen' ? (
          <div class="vote__undo">
            <div class="vote__undo-row">
              <Button variant="secondary" onClick={() => dispatch({ type: 'undo' })}>
                {copy.undo}
              </Button>
              {props.reduced ? <span class="label">{copy.undoIn(props.count)}</span> : <span class="vote__line" key={props.undoRun} aria-hidden="true" />}
            </div>
            <p class="text-body-sm muted">{copy.undoHint}</p>
          </div>
        ) : null}
        {state.phase === 'ready' && state.revoting ? (
          <Button variant="quiet" onClick={() => dispatch({ type: 'keepVote' })}>
            {copy.keepVote}
          </Button>
        ) : null}
        {noticeView}
      </>
    );
  }

  return (
    <>
      {qs.map((q, qi) => {
        const cur = props.draft[qi] ?? [];
        const hint = q.kind === 'single' ? copy.singleHint : q.kind === 'multi' ? copy.multiHint(q.max_picks) : copy.rankedHint;
        const full = q.kind === 'multi' && q.max_picks !== undefined && cur.length >= q.max_picks;
        const headingId = `vote-q-${qi}`;
        return (
          <section class="vote__section" key={qi} aria-labelledby={headingId}>
            {qs.length > 1 ? <p class="label">{copy.questionOf(qi + 1, qs.length)}</p> : null}
            <h2 class="vote__prompt" id={headingId}>
              {q.prompt}
            </h2>
            <p class="text-body-sm muted">{hint}</p>
            <div class="vote__options" role="group" aria-labelledby={headingId}>
              {q.options.map((label, oi) => {
                const at = cur.indexOf(oi);
                const picked = at >= 0;
                const st: OptionState = busy ? (picked ? 'selected' : 'disabled') : picked ? 'selected' : full ? 'disabled' : 'idle';
                const text = picked ? (q.kind === 'ranked' ? copy.rank(at + 1) : copy.selected) : undefined;
                return (
                  <div class="vote__item" key={oi}>
                    <OptionButton label={label} state={st} stateText={text} onSelect={() => !busy && toggle(qi, oi)} />
                    {q.kind === 'ranked' && picked && !busy ? (
                      <div class="vote__moves">
                        <Button variant="secondary" disabled={at === 0} aria-label={`${copy.moveUp}: ${label}`} onClick={() => move(qi, oi, -1)}>
                          {copy.moveUp}
                        </Button>
                        <Button variant="secondary" disabled={at === cur.length - 1} aria-label={`${copy.moveDown}: ${label}`} onClick={() => move(qi, oi, 1)}>
                          {copy.moveDown}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      {waiting ? sealing : null}
      <div class="vote__links">
        <Button
          size="lg"
          busy={busy && state.stage !== 'retrying' && state.stage !== 'refused'}
          busyLabel={stageText}
          disabled={!complete || (busy && (state.stage === 'retrying' || state.stage === 'refused'))}
          onClick={() => complete && dispatch({ type: 'submit', answers: complete })}
        >
          {copy.castBallot}
        </Button>
        {state.phase === 'ready' && state.revoting ? (
          <Button variant="quiet" onClick={() => dispatch({ type: 'keepVote' })}>
            {copy.keepVote}
          </Button>
        ) : null}
      </div>
      {noticeView}
    </>
  );
}
