import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { useLocation } from 'preact-iso';
import { LIMITS, page, SealedError } from '@sealed/protocol/core';
import { createApi } from '../../lib/api';
import { vault } from '../../lib/vault';
import { Button, Checkbox, Disclosure, Field, Notice, RadioGroup, Segmented, TextArea, TextInput, announce } from '../../ui';
import { buildCreateRequest, FormProblem, parseInviteCount } from './build-request';
import { copy } from './copy';
import {
  applyPaste,
  clearDraft,
  duplicateOptions,
  emptyForm,
  emptyQuestion,
  hasAdvanced,
  isReady,
  loadDraft,
  saveDraft,
  splitPaste,
  type CreateFormState,
  type Kind,
  type QuestionForm,
} from './model';
import './create.css';

const api = createApi();

const KINDS: Kind[] = ['single', 'multi', 'ranked'];

/** Characters are counted from 80 percent of the limit. */
function Count(props: { id: string; length: number; max: number }) {
  if (props.length < props.max * 0.8) return null;
  return (
    <span class="create__count label" id={props.id}>
      {copy.count(props.length, props.max)}
    </span>
  );
}

interface FormApi {
  form: CreateFormState;
  setQuestion(qi: number, fn: (q: QuestionForm) => QuestionForm): void;
  focusOn(key: string): void;
}

function QuestionFields(props: { qi: number; ctx: FormApi }) {
  const { qi, ctx } = props;
  const q = ctx.form.questions[qi]!;
  const dup = duplicateOptions(q.options);
  const last = q.options.length - 1;
  const promptKey = `${qi}:q`;
  const set = (fn: (q: QuestionForm) => QuestionForm) => ctx.setQuestion(qi, fn);

  const onOptionKey = (e: KeyboardEvent, oi: number) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if ((e.ctrlKey || e.metaKey) && (e.currentTarget as HTMLElement).closest('form')) {
        (e.currentTarget as HTMLElement).closest('form')!.requestSubmit();
        return;
      }
      if (oi < last) ctx.focusOn(`${qi}:${oi + 1}`);
      else if (q.options.length < LIMITS.optionsMax) {
        set((x) => ({ ...x, options: [...x.options, ''] }));
        ctx.focusOn(`${qi}:${oi + 1}`);
      }
    } else if (e.key === 'Backspace' && q.options[oi] === '' && q.options.length > LIMITS.optionsMin) {
      e.preventDefault();
      set((x) => ({ ...x, options: x.options.filter((_, i) => i !== oi) }));
      ctx.focusOn(`${qi}:${Math.max(0, oi - 1)}`);
    }
  };

  const onPaste = (e: ClipboardEvent, oi: number) => {
    const lines = splitPaste(e.clipboardData?.getData('text') ?? '');
    if (!lines) return;
    e.preventDefault();
    const next = applyPaste(q.options, oi, lines.map((l) => l.slice(0, LIMITS.optionMax)));
    set((x) => ({ ...x, options: next }));
    ctx.focusOn(`${qi}:${Math.min(next.length - 1, oi + lines.length - (q.options[oi]!.trim() === '' ? 1 : 0))}`);
  };

  return (
    <>
      <Field label={qi === 0 ? copy.question : copy.questionN(qi + 1)} class="create__question">
        {(c) => (
          <>
            <TextInput
              {...c}
              data-key={promptKey}
              value={q.prompt}
              maxLength={LIMITS.promptMax}
              placeholder={copy.questionPlaceholder}
              autocomplete="off"
              enterkeyhint="next"
              aria-describedby={[c['aria-describedby'], q.prompt.length >= LIMITS.promptMax * 0.8 ? `${c.id}-count` : ''].filter(Boolean).join(' ') || undefined}
              onInput={(e) => set((x) => ({ ...x, prompt: (e.currentTarget as HTMLInputElement).value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.isComposing) {
                  e.preventDefault();
                  ctx.focusOn(`${qi}:0`);
                }
              }}
            />
            <Count id={`${c.id}-count`} length={q.prompt.length} max={LIMITS.promptMax} />
          </>
        )}
      </Field>
      <fieldset class="create__options">
        <legend class="create__legend">{copy.options}</legend>
        {q.options.map((text, oi) => {
          const countId = `q${qi}-o${oi}-count`;
          return (
            <div class="create__option" key={oi}>
              <TextInput
                data-key={`${qi}:${oi}`}
                value={text}
                maxLength={LIMITS.optionMax}
                aria-label={qi === 0 ? copy.optionLabel(oi + 1) : `${copy.questionN(qi + 1)}, ${copy.optionLabel(oi + 1).toLowerCase()}`}
                aria-describedby={text.length >= LIMITS.optionMax * 0.8 ? countId : undefined}
                placeholder={copy.optionPlaceholder(oi + 1)}
                autocomplete="off"
                enterkeyhint={oi === last ? 'enter' : 'next'}
                onInput={(e) => {
                  const v = (e.currentTarget as HTMLInputElement).value;
                  set((x) => ({ ...x, options: x.options.map((o, i) => (i === oi ? v : o)) }));
                }}
                onKeyDown={(e) => onOptionKey(e as KeyboardEvent, oi)}
                onPaste={(e) => onPaste(e as ClipboardEvent, oi)}
              />
              <Count id={countId} length={text.length} max={LIMITS.optionMax} />
            </div>
          );
        })}
        {dup ? <Notice tone="info">{copy.duplicate(dup)}</Notice> : null}
        {q.options.length < LIMITS.optionsMax ? (
          <Button
            variant="secondary"
            class="create__add"
            onClick={() => {
              set((x) => ({ ...x, options: [...x.options, ''] }));
              ctx.focusOn(`${qi}:${q.options.length}`);
            }}
          >
            {copy.addOption}
          </Button>
        ) : (
          <p class="text-body-sm muted">{copy.optionsFull}</p>
        )}
      </fieldset>
    </>
  );
}

function KindFields(props: { qi: number; ctx: FormApi }) {
  const { qi, ctx } = props;
  const q = ctx.form.questions[qi]!;
  const label = qi === 0 ? copy.questionType : `${copy.questionN(qi + 1)}, ${copy.questionType.toLowerCase()}`;
  return (
    <div class="create__kind">
      <p class="create__legend">{label}</p>
      <Segmented
        label={label}
        value={q.kind}
        options={KINDS.map((k) => ({ value: k, label: copy.kinds[k] }))}
        onChange={(v) => ctx.setQuestion(qi, (x) => ({ ...x, kind: v as Kind }))}
      />
      {q.kind === 'multi' ? (
        <Field label={copy.maxPicks} hint={copy.maxPicksHint}>
          {(c) => (
            <TextInput
              {...c}
              type="number"
              min={1}
              max={Math.max(1, q.options.filter((o) => o.trim()).length)}
              inputMode="numeric"
              value={q.maxPicks}
              onInput={(e) => ctx.setQuestion(qi, (x) => ({ ...x, maxPicks: (e.currentTarget as HTMLInputElement).value }))}
            />
          )}
        </Field>
      ) : null}
    </div>
  );
}

export interface CreateFormProps {
  /** Focus the question on load. Skipped on touch screens, where it would open the keyboard. */
  autofocus?: boolean;
}

export function CreateForm(props: CreateFormProps = {}) {
  const location = useLocation();
  const [form, setForm] = useState<CreateFormState>(() => loadDraft() ?? emptyForm());
  const [moreOpen, setMoreOpen] = useState(() => hasAdvanced(form));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const root = useRef<HTMLFormElement>(null);
  const find = (key: string) => root.current?.querySelector<HTMLInputElement>(`[data-key="${key}"]`);
  const pending = useRef<string | null>(null);
  const [, bump] = useState(0);

  const ctx: FormApi = {
    form,
    setQuestion: (qi, fn) => setForm((f) => ({ ...f, questions: f.questions.map((q, i) => (i === qi ? fn(q) : q)) })),
    focusOn(key) {
      pending.current = key;
      bump((n) => n + 1);
    },
  };

  useEffect(() => {
    // Passive effects of an earlier render can run before the render that adds the target, so the
    // request stays pending until the element exists.
    const key = pending.current;
    const el = key ? find(key) : null;
    if (!el) return;
    pending.current = null;
    el.focus();
  });

  // Saved in a layout effect, right after the change renders, so a reload straight after a click
  // still finds it. Passive effects can be pending when the page unloads.
  useLayoutEffect(() => {
    saveDraft(form);
  }, [form]);

  useEffect(() => {
    if (props.autofocus === false) return;
    if (window.matchMedia?.('(pointer: coarse)').matches) return;
    // After the shell has moved focus to the main region on a route change.
    const t = setTimeout(() => find('0:q')?.focus(), 0);
    return () => clearTimeout(t);
  }, []);

  const ready = isReady(form);
  const patch = (p: Partial<CreateFormState>) => setForm((f) => ({ ...f, ...p }));

  async function submit(e: Event) {
    e.preventDefault();
    if (busy || !ready) return;
    setProblem(null);
    setBusy(true);
    try {
      let built = buildCreateRequest(form);
      try {
        await api.createPoll(built.request);
      } catch (err) {
        if (!(err instanceof SealedError) || err.code !== 'poll_exists') throw err;
        built = buildCreateRequest(form);
        await api.createPoll(built.request);
      }
      const id = built.request.poll_id;
      try {
        vault.set('admin', id, {
          admin_secret: built.adminSecret,
          ...(built.labels ? { labels: built.labels } : {}),
          ...(built.inviteTokens.length ? { invite_tokens: built.inviteTokens } : {}),
        });
      } catch {
        // The secret is also in the manage link, which is where the next page starts.
      }
      clearDraft();
      location.route(page.manage(id, built.adminSecret).replace('#', '?created=1#'));
    } catch (err) {
      const message = describe(err);
      setProblem(message);
      announce(message);
      setBusy(false);
    }
  }

  const invites = parseInviteCount(form.inviteCount);

  return (
    <form class="create" ref={root} aria-label={copy.formLabel} onSubmit={submit} noValidate>
      <QuestionFields qi={0} ctx={ctx} />

      <Disclosure summary={copy.more} open={moreOpen} onToggle={setMoreOpen} class="create__more">
        <div class="create__stack">
          <KindFields qi={0} ctx={ctx} />

          {form.questions.slice(1).map((_, k) => {
            const qi = k + 1;
            return (
              <section class="create__extra" key={qi} aria-label={copy.questionN(qi + 1)}>
                <QuestionFields qi={qi} ctx={ctx} />
                <KindFields qi={qi} ctx={ctx} />
                <Button
                  variant="quiet"
                  onClick={() => {
                    setForm((f) => ({ ...f, questions: f.questions.filter((_, i) => i !== qi) }));
                    ctx.focusOn('0:q');
                  }}
                >
                  {copy.removeQuestion}
                </Button>
              </section>
            );
          })}
          {form.questions.length < LIMITS.questionsMax ? (
            <Button
              variant="secondary"
              onClick={() => {
                setForm((f) => ({ ...f, questions: [...f.questions, emptyQuestion()] }));
                ctx.focusOn(`${form.questions.length}:q`);
              }}
            >
              {copy.addQuestion}
            </Button>
          ) : (
            <p class="text-body-sm muted">{copy.questionsFull}</p>
          )}

          <RadioGroup
            name="eligibility"
            legend={copy.who}
            value={form.eligibility}
            onChange={(v) => patch({ eligibility: v as CreateFormState['eligibility'] })}
            options={[
              { value: 'link', label: copy.whoLink },
              { value: 'invite', label: copy.whoInvite, hint: copy.whoInviteHint },
            ]}
          />
          {form.eligibility === 'invite' ? (
            <div class="create__stack">
              <Field label={copy.inviteCount} hint={copy.inviteCountHint} error={invites === null ? copy.errors.badCount : undefined}>
                {(c) => (
                  <TextInput
                    {...c}
                    type="number"
                    inputMode="numeric"
                    min={LIMITS.votersMin}
                    max={LIMITS.invitesMax}
                    value={form.inviteCount}
                    onInput={(e) => patch({ inviteCount: (e.currentTarget as HTMLInputElement).value })}
                  />
                )}
              </Field>
              <Field label={copy.labels} hint={copy.labelsHint}>
                {(c) => (
                  <TextArea
                    {...c}
                    rows={3}
                    value={form.labels}
                    onInput={(e) => {
                      const labels = (e.currentTarget as HTMLTextAreaElement).value;
                      const lines = labels.split(/\r\n|\r|\n/).filter((l) => l.trim() !== '').length;
                      patch(lines >= LIMITS.votersMin ? { labels, inviteCount: String(Math.min(lines, LIMITS.invitesMax)) } : { labels });
                    }}
                  />
                )}
              </Field>
            </div>
          ) : null}

          <RadioGroup
            name="results"
            legend={copy.results}
            value={form.results}
            onChange={(v) => patch({ results: v as CreateFormState['results'] })}
            options={[
              { value: 'sealed', label: copy.resultsSealed },
              { value: 'live', label: copy.resultsLive, hint: copy.resultsLiveHint },
            ]}
          />

          <RadioGroup
            name="closing"
            legend={copy.closing}
            value={form.closing}
            onChange={(v) => patch({ closing: v as CreateFormState['closing'] })}
            options={[
              { value: 'manual', label: copy.closeManual },
              { value: 'date', label: copy.closeDate },
            ]}
          />
          {form.closing === 'date' ? (
            <div class="create__stack">
              <Field label={copy.closeAt} hint={copy.closeAtHint}>
                {(c) => (
                  <input
                    {...c}
                    class="control"
                    type="datetime-local"
                    value={form.closesLocal}
                    onInput={(e) => patch({ closesLocal: (e.currentTarget as HTMLInputElement).value })}
                  />
                )}
              </Field>
              <Checkbox
                label={copy.autoOpen}
                hint={copy.autoOpenHint}
                checked={form.autoOpen}
                onChange={(e) => patch({ autoOpen: (e.currentTarget as HTMLInputElement).checked })}
              />
            </div>
          ) : null}

          <Checkbox label={copy.revote} checked={form.revote} onChange={(e) => patch({ revote: (e.currentTarget as HTMLInputElement).checked })} />
        </div>
      </Disclosure>

      {problem ? (
        <Notice tone="error" class="create__problem">
          {problem}
        </Notice>
      ) : null}

      <div class="create__submit">
        <Button type="submit" size="lg" disabled={!ready} busy={busy} busyLabel={copy.creating} aria-describedby={ready ? undefined : 'create-need'}>
          {copy.create}
        </Button>
        {ready ? null : (
          <p class="text-body-sm muted" id="create-need">
            {copy.needMore}
          </p>
        )}
      </div>
    </form>
  );
}

function describe(err: unknown): string {
  if (err instanceof FormProblem) return err.message;
  if (err instanceof SealedError) {
    switch (err.code) {
      case 'rate_limited':
        return copy.errors.rateLimited(err.retryAfterSeconds ?? 0);
      case 'offline':
        return copy.errors.offline;
      case 'poll_exists':
        return copy.errors.exists;
      case 'bad_request':
      case 'too_large':
        return copy.errors.badRequest(err.message);
      default:
        return copy.errors.server;
    }
  }
  return copy.errors.server;
}
