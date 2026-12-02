import { useState } from 'preact/hooks';
import {
  Bar,
  Button,
  Checkbox,
  CopyField,
  Disclosure,
  Empty,
  Field,
  HashText,
  Label,
  LinkButton,
  Notice,
  OptionButton,
  PageHead,
  Progress,
  Prose,
  QrCode,
  RadioGroup,
  Segmented,
  Sheet,
  Skeleton,
  Stat,
  Stepper,
  TextArea,
  TextInput,
  announce,
  setServerKeyId,
  useDocumentTitle,
  useToast,
  type OptionState,
} from '../../ui';
import './styleguide.css';

const COLOURS = ['paper', 'ink', 'grey', 'line', 'accent', 'white', 'muted'] as const;
const SPACING = ['xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl'] as const;
const OPTION_STATES: OptionState[] = ['idle', 'selected', 'pending', 'done', 'disabled'];
const SAMPLE_HASH = '9f2c41d7a0b35e68c1f4d29a7e03b8f65a1c2d4e7f90a3b5c6d8e1f2a4b6c8d0';

function Section(props: { name: string; title?: string; children: preact.ComponentChildren }) {
  return (
    <section class="sg__section" data-sg={props.name}>
      <h2 class="heading sg__title">{props.title ?? props.name}</h2>
      {props.children}
    </section>
  );
}

export default function Route() {
  useDocumentTitle('Styleguide');
  const [text, setText] = useState('');
  const [area, setArea] = useState('A question that runs over\nseveral lines grows the box.');
  const [seg, setSeg] = useState('one');
  const [radio, setRadio] = useState('a');
  const [checked, setChecked] = useState(true);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [step, setStep] = useState(1);
  const toast = useToast();

  return (
    <div class="sg" data-stub="styleguide">
      <PageHead label="Design system" title="Styleguide">
        Every token and every component in every state. This page is the surface the browser tests run against.
      </PageHead>

      <section class="sg__section" data-sg="tokens-colour">
        <h2 class="heading sg__title">Colour tokens</h2>
        <div class="sg__swatches">
          {COLOURS.map((c) => (
            <div class="sg__swatch" key={c}>
              <span class={`sg__chip sg__chip--${c}`} />
              <code class="label">--color-{c}</code>
            </div>
          ))}
        </div>
      </section>

      <section class="sg__section" data-sg="tokens-type">
        <h2 class="heading sg__title">Type tokens</h2>
        <div class="sg__fonts">
          <p class="display">Isoloir</p>
          <p class="heading-lg">Heading large</p>
          <p class="heading">Heading</p>
          <p class="statement">One line, said plainly.</p>
          <p class="text-body">Body text in Source Sans 3, sixteen to nineteen pixels, line height one and a half.</p>
          <p class="text-body-sm">Small body text.</p>
          <p class="label">Label, mono uppercase</p>
          <p class="sg__serif">Newsreader</p>
          <p class="sg__display">Hanken Grotesk</p>
          <p class="sg__sans">Source Sans 3</p>
          <p class="sg__mono">ui-monospace</p>
        </div>
      </section>

      <section class="sg__section" data-sg="tokens-spacing">
        <h2 class="heading sg__title">Spacing tokens</h2>
        {SPACING.map((s) => (
          <div class="sg__space" key={s}>
            <code class="label">--spacing-fluid-{s}</code>
            <span class="sg__space-bar" style={{ width: `var(--spacing-fluid-${s})` }} />
          </div>
        ))}
      </section>

      <Section name="Shell">
        <p class="text-body measure">
          The page you are looking at sits inside the Shell: a skip link, the wordmark, the nav, a main region that takes focus on route change, and the footer. The footer has a slot for the server key id.
        </p>
        <div class="sg__row">
          <Button variant="secondary" onClick={() => setServerKeyId('sg-key-0a1b2c3d')}>
            Show a key id in the footer
          </Button>
          <Button variant="quiet" onClick={() => setServerKeyId(null)}>
            Clear it
          </Button>
        </div>
      </Section>

      <Section name="Button">
        <div class="sg__row">
          <Button variant="primary">Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="quiet">Quiet</Button>
        </div>
        <div class="sg__row">
          <Button variant="primary" size="lg">
            Primary large
          </Button>
          <Button variant="secondary" size="lg">
            Secondary large
          </Button>
        </div>
        <div class="sg__row">
          <Button
            busy={busy}
            busyLabel="Creating"
            onClick={() => {
              setBusy(true);
              setTimeout(() => setBusy(false), 1500);
            }}
          >
            Create poll
          </Button>
          <Button disabled>Disabled</Button>
          <Button variant="primary" disabled>
            Disabled primary
          </Button>
        </div>
      </Section>

      <Section name="LinkButton">
        <div class="sg__row">
          <LinkButton href="/how">How it works</LinkButton>
          <LinkButton href="/new" variant="primary">
            New poll
          </LinkButton>
          <LinkButton href="/honest" variant="quiet">
            What it protects
          </LinkButton>
          <LinkButton href="/log" size="lg">
            Large link
          </LinkButton>
        </div>
      </Section>

      <Section name="Field">
        <div class="sg__stack">
          <Field label="Question" hint="Ask it the way you would say it.">
            {(c) => <TextInput {...c} value={text} onInput={(e) => setText(e.currentTarget.value)} placeholder="Where do we eat?" />}
          </Field>
          <Field label="Option" error="Add a second option to continue." required>
            {(c) => <TextInput {...c} value="" onInput={() => undefined} />}
          </Field>
        </div>
      </Section>

      <Section name="TextInput">
        <div class="sg__stack">
          <TextInput aria-label="Plain input" placeholder="Plain" />
          <TextInput aria-label="Mono input" mono value={SAMPLE_HASH.slice(0, 24)} onInput={() => undefined} />
          <TextInput aria-label="Disabled input" disabled value="Disabled" onInput={() => undefined} />
        </div>
      </Section>

      <Section name="TextArea">
        <div class="sg__stack">
          <TextArea aria-label="Auto-growing text" value={area} onInput={(e) => setArea(e.currentTarget.value)} />
        </div>
      </Section>

      <Section name="OptionButton">
        <div class="sg__stack">
          {OPTION_STATES.map((s) => (
            <OptionButton key={s} state={s} label={`Option in state ${s}`} description={s === 'idle' ? 'With a short description' : undefined} />
          ))}
          <OptionButton label="Tap to pick" state={picked === 'x' ? 'selected' : 'idle'} onSelect={() => setPicked('x')} />
        </div>
      </Section>

      <Section name="Checkbox">
        <div class="sg__stack">
          <Checkbox label="Allow one ballot per link" hint="A hint under the label." checked={checked} onChange={(e) => setChecked(e.currentTarget.checked)} />
          <Checkbox label="Disabled" disabled />
        </div>
      </Section>

      <Section name="RadioGroup">
        <div class="sg__stack">
          <RadioGroup
            name="sg-radio"
            legend="Who can vote"
            value={radio}
            onChange={setRadio}
            options={[
              { value: 'a', label: 'Anyone with the link' },
              { value: 'b', label: 'Invited people only', hint: 'Each gets a personal link.' },
              { value: 'c', label: 'Not available', disabled: true },
            ]}
          />
        </div>
      </Section>

      <Section name="Segmented">
        <Segmented
          label="Counting rule"
          value={seg}
          onChange={setSeg}
          options={[
            { value: 'one', label: 'One choice' },
            { value: 'many', label: 'Many' },
            { value: 'rank', label: 'Ranked' },
          ]}
        />
      </Section>

      <Section name="Disclosure">
        <div>
          <Disclosure summary="What does the server see?">
            <p class="text-body-sm measure">The server sees a sealed ballot and nothing that says who sent it.</p>
          </Disclosure>
          <Disclosure summary="Open by default" open>
            <p class="text-body-sm measure">Native details semantics.</p>
          </Disclosure>
        </div>
      </Section>

      <Section name="Label">
        <div class="sg__row">
          <Label>Sealed</Label>
          <Label tone="solid">Closed</Label>
          <Label tone="accent">Winner</Label>
        </div>
      </Section>

      <Section name="Stat">
        <div class="sg__row">
          <Stat value="128" label="sealed ballots" />
          <Stat value="7 of 12" label="joined" />
        </div>
      </Section>

      <Section name="Bar">
        <div class="sg__stack">
          <Bar label="Pizza" value={7} total={12} winner />
          <Bar label="Noodles" value={4} total={12} />
          <Bar label="Nothing yet" value={0} total={12} />
        </div>
      </Section>

      <Section name="Stepper">
        <div class="sg__stack">
          <Stepper steps={['Round one', 'Round two', 'Round three']} current={step} onSelect={setStep} label="Rounds" />
          <Stepper steps={['Ask', 'Share', 'Count']} current={1} label="Progress through a poll" />
        </div>
      </Section>

      <Section name="Notice">
        <div class="sg__stack">
          <Notice tone="info" title="Votes are sealed">
            Nobody sees a count until the poll closes.
          </Notice>
          <Notice tone="warn" title="This link cannot be recovered">
            Copy it now.
          </Notice>
          <Notice tone="error" title="The server did not answer">
            Try again in a moment.
          </Notice>
        </div>
      </Section>

      <Section name="Toast">
        <div class="sg__row">
          <Button variant="secondary" onClick={() => toast.show('Link copied')}>
            Show a toast
          </Button>
        </div>
        {toast.node}
      </Section>

      <Section name="CopyField">
        <div class="sg__stack">
          <CopyField label="Share link" value="/p/sg-example" />
        </div>
      </Section>

      <Section name="QrCode">
        <QrCode value="sealed-styleguide-example" label="QR code for the example poll link" />
      </Section>

      <Section name="Progress">
        <div class="sg__stack">
          <Progress label="Determinate progress" value={60} />
          <Progress label="Indeterminate progress" />
        </div>
      </Section>

      <Section name="Sheet">
        <div class="sg__row">
          <Button variant="secondary" onClick={() => setSheet(true)}>
            Open the sheet
          </Button>
        </div>
        <Sheet
          open={sheet}
          onClose={() => {
            setSheet(false);
            announce('Sheet closed');
          }}
          title="A sheet"
        >
          <div class="sg__stack">
            <p class="text-body">Focus stays in here until it closes. Escape closes it.</p>
            <TextInput aria-label="Inside the sheet" placeholder="Type here" />
            <div class="sg__row">
              <Button onClick={() => setSheet(false)}>Done</Button>
              <Button variant="quiet" onClick={() => setSheet(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </Sheet>
      </Section>

      <Section name="HashText">
        <div class="sg__stack">
          <HashText value={SAMPLE_HASH} label="head hash" />
          <HashText value="short" label="short value" copy={false} />
        </div>
      </Section>

      <Section name="PageHead">
        <PageHead level={2} label="Poll" title="A heading large title">
          A lede under the title.
        </PageHead>
        <PageHead level={2} label="Question" statement title="Where do we eat on Friday?" />
      </Section>

      <Section name="Prose">
        <Prose>
          <h3>Heading three</h3>
          <h2>Heading two, uppercase mono</h2>
          <p>
            Plain, dense, <strong>editorial</strong>. Short sentences, with <code>inline code</code> where it helps.
          </p>
          <ul>
            <li>A list item with the small accent dot.</li>
            <li>Another one.</li>
          </ul>
          <ol>
            <li>First</li>
            <li>Second</li>
          </ol>
          <blockquote>A quoted line.</blockquote>
        </Prose>
      </Section>

      <Section name="Empty">
        <div class="sg__stack">
          <Empty title="No polls yet" action={<LinkButton href="/new">Make one</LinkButton>} level={3}>
            Polls you make on this device show up here.
          </Empty>
        </div>
      </Section>

      <Section name="Skeleton">
        <div class="sg__stack">
          <Skeleton lines={3} />
        </div>
      </Section>
    </div>
  );
}
