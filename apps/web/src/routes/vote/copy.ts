// All interface copy of the ballot page, in one place. House rules: plain, short sentences, no
// dashes between clauses, no bars, no jargon on the main path.
import type { PollDef } from '@sealed/protocol/core';

export const copy = {
  loading: 'Loading the ballot',
  footer: 'anonymous ballot, sealed until the poll closes',
  undo: 'Undo',
  undoIn: (n: number) => `Sending in ${n}`,
  undoHint: 'Your ballot is sent when the line runs out.',
  selected: 'Selected',
  sealing: 'Sealing your ballot',
  sending: 'Sending your ballot',
  castBallot: 'Cast ballot',
  moveUp: 'Move up',
  moveDown: 'Move down',
  rank: (n: number) => `Choice ${n}`,
  rankNow: (label: string, n: number) => `${label} is now choice ${n}.`,
  questionOf: (n: number, total: number) => `Question ${n} of ${total}`,
  singleHint: 'Choose one.',
  multiHint: (max: number | undefined) => (max ? `Choose up to ${max}.` : 'Choose any number.'),
  rankedHint: 'Tap options in order of preference. Tap again to remove one.',
  manyTitle: 'Answer each question',
  tryAgain: 'Try again',
  keepVote: 'Keep my vote',
  changeVote: 'Change my vote',
  changeVoteHint: 'You can change your vote until the poll closes.',

  cast: {
    title: 'Your ballot is sealed and in the log.',
    already: 'This browser has already voted.',
    choice: 'Your choice',
    private: 'Only this browser knows this.',
    unknownChoice: 'This browser did not keep the choice.',
    receipt: 'Check my receipt',
    results: 'See the results',
  },

  next: (def: PollDef): string => {
    if (def.results === 'live') return 'Results update as ballots arrive.';
    if (def.closes) return `The poll closes ${def.closes.replace('T', ' at ').replace('Z', ' UTC')}. Results open then.`;
    if (def.unseal === 'auto') return 'Results open when the poll closes.';
    return 'Results open when the organiser closes the poll.';
  },

  /** Terminal states: a title, a sentence, and a way forward. */
  phases: {
    closed: { title: 'This poll is closed.', body: 'It no longer takes ballots.', action: 'See the results', to: 'results' },
    not_found: { title: 'We cannot find this poll.', body: 'Check the link you were sent.', action: 'Go to Isoloir', to: 'home' },
    roll_full: {
      title: 'This poll has all the voters it can hold.',
      body: 'The organiser set a limit and it has been reached.',
      action: 'See the results',
      to: 'results',
    },
    invite_needed: { title: 'This poll is by invitation. Open the link you were sent.', body: '', action: '', to: 'none' },
    invite_used: {
      title: 'This invitation has already been used.',
      body: 'Each invitation works once. Ask the organiser for another.',
      action: '',
      to: 'none',
    },
    unsupported: {
      title: 'This browser cannot seal a ballot.',
      body: 'Try a recent Chrome, Firefox or Safari, on this device or on another.',
      action: '',
      to: 'none',
    },
    storage: {
      title: 'This browser is blocking site storage.',
      body: 'Isoloir keeps your voting key in this browser. Allow site data, or open the link in another browser.',
      action: '',
      to: 'none',
    },
    offline: { title: 'You seem to be offline.', body: 'Connect to the internet, then try again.', action: 'Try again', to: 'retry' },
  },

  /** Problems that keep the choice and offer another go. */
  notices: {
    offline: { title: 'Still trying', body: 'The network is not reachable. Your choice is kept.' },
    verifier_unavailable: { title: 'Still trying', body: 'The server cannot check ballots right now. Your choice is kept.' },
    rate_limited: { title: 'Too many requests, so we are waiting.', body: 'Your choice is kept.' },
    refused: { title: 'The server did not accept the ballot.', body: 'Nothing was sent. Try again.' },
    proof: { title: 'Sealing your ballot failed.', body: 'This browser could not finish preparing it. Try again.' },
    generic: { title: 'Something went wrong.', body: 'Your choice is kept. Try again.' },
  },
  nextTry: (n: number) => `Next try in ${n} ${n === 1 ? 'second' : 'seconds'}.`,
  waitFor: (n: number) => `Trying again in ${n} ${n === 1 ? 'second' : 'seconds'}.`,
} as const;

export type PhaseCopyKey = keyof typeof copy.phases;
export type NoticeKey = keyof typeof copy.notices;
