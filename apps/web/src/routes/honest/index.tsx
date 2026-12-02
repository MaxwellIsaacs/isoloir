import { Notice, PageHead, Prose, useDocumentTitle } from '../../ui';
import './honest.css';
import { LIMITS } from './limits';

const RELY = [
  {
    claim: 'Ballots are encrypted until the poll closes.',
    how: 'Each ballot is sealed in your browser. In the default mode nobody can see a running tally.',
    href: '/how#seal',
    link: 'How ballots are sealed',
  },
  {
    claim: 'Each ballot proves it came from someone on the roll, once, without saying who.',
    how: 'A zero knowledge proof travels with the ballot and the server checks it before accepting.',
    href: '/how#prove',
    link: 'How the proof works',
  },
  {
    claim: 'Every ballot is in a signed log, and you get a receipt.',
    how: 'The server chains each entry to the one before and signs the head of the log.',
    href: '/how#log',
    link: 'How the log works',
  },
  {
    claim: 'The count follows from the log.',
    how: 'When the poll closes the ballots are opened and the tally is computed from what the log holds.',
    href: '/how#count',
    link: 'How the count works',
  },
  {
    claim: 'Anyone can download the log and recount.',
    how: 'The download holds every entry and every proof, and a recount needs nothing from the server.',
    href: '/how#recount',
    link: 'How to recount',
  },
];

export default function Route() {
  useDocumentTitle('What Isoloir protects, and what it does not');
  return (
    <div class="honest">
      <PageHead label="Honest page" title="What Isoloir protects, and what it does not">
        Isoloir is a poll where you trust the organiser to run it, where the organiser does not get to know who said what, and where a log
        makes tampering evident. Isoloir is not a blockchain and does not need one.
      </PageHead>

      <Prose>
        <h2>What you can rely on</h2>
        <ul>
          {RELY.map((r) => (
            <li key={r.href}>
              <strong>{r.claim}</strong> {r.how} <a href={r.href}>{r.link}</a>.
            </li>
          ))}
        </ul>

        <h2>What it does not do</h2>
        <p>These are the limits. Read the ones that apply to your group before you share a link.</p>
        {LIMITS.map((l) => (
          <section key={l.id} data-limit={l.id}>
            <h3>{l.title}</h3>
            <p>{l.body}</p>
          </section>
        ))}

        <h2>Who it is for</h2>
        <p>Team retros, committee and board votes, co-op and union straw polls, class feedback, and where to eat.</p>
        <h2>Who it is not for</h2>
        <p>Public elections, and anything where someone may be pressured to prove their vote.</p>

        <h2>Check it yourself</h2>
        <p>
          Read the <a href="/log">public log</a> and the <a href="/how">plain account of each step</a>. The recount tool takes a downloaded
          log and recomputes every proof and the tally on your own machine.
        </p>
        <Notice tone="warn" title="If in doubt">
          <p>Do not use Isoloir where a wrong assumption could harm someone.</p>
        </Notice>
      </Prose>
    </div>
  );
}
