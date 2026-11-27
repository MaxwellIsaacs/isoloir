// All interface copy for the organiser page, in one place so it can be reviewed together.
import type { ClientErrorCode } from '@sealed/protocol/core';

export const copy = {
  title: 'Organiser',
  loading: 'Opening your poll',
  live: 'Your poll is live.',
  noKey: {
    title: 'This is the organiser page. Open it with your organiser link.',
    ballot: 'Go to the ballot',
    fileLabel: 'Open organiser file',
    fileHint: 'If you saved an organiser file, pick it here to get back in.',
    fileWrongPoll: 'That file is for a different poll.',
    fileUnreadable: 'That file is not an organiser file.',
  },
  share: {
    heading: 'Share this poll',
    linkLabel: 'Voter link',
    share: 'Share',
    copied: 'Link copied',
    copyFailed: 'Could not copy. Select the link and copy it by hand.',
    qrLabel: 'QR code that opens the voter link',
    fullScreen: 'Show full screen',
    fullScreenTitle: 'Scan to vote',
  },
  invites: {
    heading: 'Invite links',
    notice: 'Labels stay in this browser. The server never sees them.',
    labelHeader: 'Label',
    linkHeader: 'Link',
    stateHeader: 'State',
    joined: 'joined',
    notYet: 'not yet',
    copy: 'Copy',
    copyAll: 'Copy all',
    copiedAll: 'All invite links copied',
    copiedOne: 'Invite link copied',
    copyFailed: 'Could not copy. Select the link and copy it by hand.',
    placeholder: (n: number) => `Invite ${n}`,
    labelName: (n: number) => `Label for invite ${n}`,
    copyName: (name: string) => `Copy link for ${name}`,
    noTokens:
      'This browser does not hold the invite links, so only the joined counts are shown. Open the organiser file you saved to see the links.',
    joinedCount: (joined: number, total: number) => `${joined} of ${total} invites joined`,
  },
  turnout: {
    heading: 'Turnout',
    roll: 'People on the roll',
    ballots: 'Ballots',
  },
  close: {
    heading: 'Close the poll',
    button: 'Close poll',
    sheetTitle: 'Close this poll?',
    confirm: 'Close poll now',
    busy: 'Closing',
    cancel: 'Keep it open',
    organiser: 'Closing opens the results. Nobody can vote after this.',
    automatic: 'Closing now opens the results now.',
    live: 'Nobody can vote after this.',
    closedDone: 'The poll is closed.',
    results: 'See the results',
    openResults: 'Open results',
    openResultsBusy: 'Opening',
    openResultsText: 'The poll is closed. The results are still sealed until you open them.',
    waitingAuto: 'The poll is closed. The server is opening the results.',
  },
  safe: {
    title: 'This page is the key to your poll. If you lose the link, the poll cannot be closed or opened by anyone.',
    copyLink: 'Copy organiser link',
    copiedLink: 'Organiser link copied',
    download: 'Download organiser file',
    downloaded: 'Organiser file saved',
  },
  everything: {
    heading: 'Download everything',
    body: 'The whole log of this poll in one file, for anyone to check.',
    link: 'Download everything',
  },
  errors: {
    unauthorized:
      'This organiser link does not match this poll. Check that you copied the whole link, or open your organiser file.',
    not_found: 'There is no poll with this address.',
    offline: 'You are offline. Check your connection and try again.',
    rate_limited: (seconds: number | undefined) =>
      seconds ? `Too many requests. Try again in ${seconds} seconds.` : 'Too many requests. Wait a moment and try again.',
    not_closed: 'The poll is still open, so its results cannot be opened yet. Close it first.',
    closed: 'This poll is already closed.',
    other: 'Something went wrong on the server. Try again in a moment.',
    retry: 'Try again',
    startPoll: 'Start a poll',
    storage: 'This browser would not keep the organiser key. Download the organiser file so you do not lose it.',
  },
} as const;

/** Maps a client error code to the sentence the organiser reads. */
export function errorText(code: ClientErrorCode | string, retryAfter?: number): string {
  switch (code) {
    case 'unauthorized':
      return copy.errors.unauthorized;
    case 'not_found':
      return copy.errors.not_found;
    case 'offline':
      return copy.errors.offline;
    case 'rate_limited':
      return copy.errors.rate_limited(retryAfter);
    case 'not_closed':
      return copy.errors.not_closed;
    case 'closed':
      return copy.errors.closed;
    default:
      return copy.errors.other;
  }
}
