import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { randomBytes } from '@noble/hashes/utils.js';
import { PageHead, Stepper, Notice, announce, useDocumentTitle } from '../../ui';
import { CLOSING, LEDE, MODEL_NOTE, STEPS, TITLE } from './copy';
import { Count, Join, Log, Prove, Recount, Seal, type Ctx } from './steps';
import { buildWorld, commitment, hex, tamperEntry } from './model';
import './how.css';

const ROLL_ENTRY = 1;

export default function Route() {
  useDocumentTitle(TITLE);
  const entropy = useRef<Uint8Array | undefined>(undefined);
  if (!entropy.current) entropy.current = randomBytes(32);
  const spare = useRef<Uint8Array | undefined>(undefined);
  if (!spare.current) spare.current = randomBytes(32);
  const [secret, setSecret] = useState<Uint8Array | null>(null);
  const [choice, setChoice] = useState<number | null>(null);
  const [tampered, setTampered] = useState(false);
  const [closed, setClosed] = useState(false);
  const [current, setCurrent] = useState(0);

  const world = useMemo(
    () => buildWorld(entropy.current!, secret ?? spare.current!, choice ?? 0),
    [secret, choice],
  );
  const entries = useMemo(() => (tampered ? tamperEntry(world.entries, ROLL_ENTRY) : world.entries), [world, tampered]);

  const ctx: Ctx = {
    entropy: entropy.current,
    secret,
    spare: spare.current,
    choice,
    tampered,
    closed,
    world,
    entries,
    makeSecret: () => {
      const s = randomBytes(32);
      setSecret(s);
      const w = buildWorld(entropy.current!, s, choice ?? 0);
      announce(`Secret made. Your commitment ${hex(commitment(s)).slice(0, 8)} is leaf 6 of 8. The root is now ${hex(w.root).slice(0, 8)}.`);
    },
    choose: (o) => {
      setChoice(o);
      announce('Choice sealed. Two different choices give the same sealed length.');
    },
    setTampered,
    setClosed,
  };

  const goTo = (i: number) => {
    const el = document.getElementById(STEPS[i]!.id);
    if (!el) return;
    history.replaceState(null, '', `#${STEPS[i]!.id}`);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    el.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
    setCurrent(i);
  };

  // Follow a #hash on arrival and when it changes, and track the section in view.
  useEffect(() => {
    const toHash = () => {
      const id = location.hash.slice(1);
      const i = STEPS.findIndex((s) => s.id === id);
      if (i >= 0) {
        document.getElementById(id)?.scrollIntoView({ block: 'start' });
        setCurrent(i);
      }
    };
    toHash();
    window.addEventListener('hashchange', toHash);
    const seen = new Map<string, number>();
    const io = new IntersectionObserver(
      (list) => {
        for (const e of list) seen.set(e.target.id, e.intersectionRatio);
        let best = -1;
        let ratio = 0;
        STEPS.forEach((s, i) => {
          const r = seen.get(s.id) ?? 0;
          if (r > ratio) {
            ratio = r;
            best = i;
          }
        });
        if (best >= 0) setCurrent(best);
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    STEPS.forEach((s) => {
      const el = document.getElementById(s.id);
      if (el) io.observe(el);
    });
    return () => {
      window.removeEventListener('hashchange', toHash);
      io.disconnect();
    };
  }, []);

  const parts = [Join, Prove, Seal, Log, Count, Recount];
  return (
    <div class="how">
      <PageHead label="How it works" title={TITLE}>
        <p>{LEDE}</p>
      </PageHead>
      <Notice>{MODEL_NOTE}</Notice>
      <div class="how__nav">
        <Stepper steps={STEPS.map((s) => s.short)} current={current} onSelect={goTo} label="Walkthrough steps" />
      </div>
      {parts.map((Part, i) => (
        <section key={STEPS[i]!.id} id={STEPS[i]!.id} class="how__step">
          <Part ctx={ctx} />
        </section>
      ))}
      <p class="text-body measure linkrow">
        <a href="/honest">{CLOSING.lead}</a>
      </p>
    </div>
  );
}
