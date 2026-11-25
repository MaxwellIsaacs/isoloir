// Every word on the results page, in one place for review. House rules: spec 2.2.

const nf = (n: number) => new Intl.NumberFormat().format(n);
const plural = (n: number, one: string, many: string) => `${nf(n)} ${n === 1 ? one : many}`;

export const copy = {
  loading: 'Loading the results',
  sealedBallots: 'sealed ballots',
  backToBallot: 'Back to the ballot',
  closesWhenOrganiserCloses: 'Results open when the organiser closes the poll.',
  closedOrganiser: 'The poll is closed. The organiser has not opened the results yet.',
  closedAuto: 'The poll is closed. The results open in a moment.',
  opensOn: (date: string, time: string) => `Results open on ${date} at ${time}.`,

  mostVotes: 'most votes',
  tied: 'tied',
  eliminated: 'eliminated',
  noBallots: 'No ballots were cast.',
  questionNumber: (n: number, of: number) => `Question ${n} of ${of}`,
  tableCaption: (prompt: string) => `Results for ${prompt}`,
  colOption: 'Option',
  colCount: 'Ballots',
  colPercent: 'Percent',
  colStatus: 'Result',
  statusWinner: 'most votes',
  statusEliminated: 'eliminated',
  statusContinuing: 'still counting',
  percent: (n: number) => `${n}%`,
  countOf: (count: number, total: number) => `${nf(count)} of ${nf(total)}`,

  roundsLabel: 'Rounds',
  roundStep: (n: number) => `Round ${n}`,
  roundCaption: (n: number) => `Round ${n}`,
  roundEliminated: (name: string) => `${name} is eliminated.`,
  roundNobodyEliminated: 'Nobody is eliminated. The count ends here.',
  roundExhausted: (n: number) => `${plural(n, 'ballot is', 'ballots are')} exhausted and no longer counted.`,
  roundTableCaption: (n: number) => `Counts in round ${n}`,

  turnout: (ballots: number, roll: number) =>
    `${plural(ballots, 'ballot', 'ballots')} from ${plural(roll, 'person', 'people')} on the roll.`,
  spoiled: (n: number) => `${plural(n, 'ballot', 'ballots')} could not be read.`,

  signedResult: 'signed result',
  verifiedTitle: 'Signed by the server key',
  keyId: 'Server key id',
  logLength: 'Log length',
  logEntries: (n: number) => plural(n, 'entry', 'entries'),
  headHash: 'Head hash',
  checkpointHour: 'Checkpoint hour',
  recount: 'Recount in this browser',
  download: 'Download everything',
  copyLink: 'Copy link',
  linkCopied: 'Link copied',
  copyFailed: 'The link could not be copied',
  share: 'Share results',
  shareTitle: (prompt: string) => prompt,

  liveCount: (n: number) => plural(n, 'ballot', 'ballots'),

  notFoundTitle: 'This poll does not exist',
  notFoundBody: 'The link may be mistyped, or the poll was never created on this server.',
  notFoundAction: 'Start a poll',
  offlineTitle: 'You are offline',
  offlineBody: 'The results could not be loaded. Check the connection and try again.',
  rateLimitedTitle: 'Too many requests',
  rateLimited: (seconds: number) =>
    seconds > 0 ? `Wait ${plural(seconds, 'second', 'seconds')} and try again.` : 'Wait a moment and try again.',
  errorTitle: 'The results could not be loaded',
  errorBody: 'The server did not give a usable answer. Try again.',
  retry: 'Try again',
  pollTitleFallback: 'Results',
} as const;

export { nf as formatNumber };
