// All interface copy for the create form lives here so it can be reviewed in one place.
export const copy = {
  formLabel: 'Create a poll',
  question: 'Question',
  questionPlaceholder: 'What do you want to ask?',
  options: 'Options',
  optionLabel: (n: number) => `Option ${n}`,
  optionPlaceholder: (n: number) => `Option ${n}`,
  addOption: 'Add option',
  optionsFull: 'A question holds up to 20 options.',
  count: (n: number, max: number) => `${n} of ${max}`,
  duplicate: (text: string) => `Two options read “${text}”. That is allowed, and the results will list both.`,
  create: 'Create poll',
  creating: 'Creating poll',
  needMore: 'Add a question and two options to create the poll.',
  more: 'More options',
  questionType: 'Question type',
  kinds: { single: 'One choice', multi: 'Several choices', ranked: 'Ranked' },
  maxPicks: 'Most choices per person',
  maxPicksHint: 'Optional. Leave empty to allow any number.',
  addQuestion: 'Add another question',
  removeQuestion: 'Remove this question',
  questionN: (n: number) => `Question ${n}`,
  questionsFull: 'A poll holds up to 10 questions.',
  who: 'Who can vote',
  whoLink: 'Anyone with the link',
  whoInvite: 'Only people I invite',
  whoInviteHint: 'Each person gets their own single use link.',
  inviteCount: 'How many invites',
  inviteCountHint: 'From 2 to 2000.',
  labels: 'Names for the invites',
  labelsHint: 'Optional, one per line. They stay in this browser and never reach the server.',
  results: 'Results',
  resultsSealed: 'Sealed until the poll closes',
  resultsLive: 'Live while people vote',
  resultsLiveHint: 'The server holds the key, so the count shows as ballots arrive.',
  closing: 'Closing',
  closeManual: 'When I close it',
  closeDate: 'On a date and time',
  closeAt: 'Closes at',
  closeAtHint: 'In your local time zone.',
  autoOpen: 'Open the results automatically',
  autoOpenHint: 'The server holds the key until then.',
  revote: 'Let people change their vote',
  errors: {
    needQuestion: 'Write a question first.',
    needOptions: 'Give each question at least two options.',
    badCount: 'Choose a number of invites from 2 to 2000.',
    badPicks: 'Most choices per person must be a whole number, and no more than the options.',
    needDate: 'Pick a date and time for closing.',
    pastDate: 'Pick a closing time in the future.',
    invalid: 'The poll could not be built from this form.',
    offline: 'You are offline, or the server cannot be reached. Everything you typed is still here. Check your connection and press Create poll again.',
    exists: 'The server could not accept this poll. Press Create poll again.',
    server: 'The server is not able to create polls right now. Everything you typed is still here, so try again in a minute.',
    storage: 'This browser would not keep the organiser link. Copy it from the next page before you leave.',
    rateLimited: (seconds: number) => `You have made a lot of polls in a short time. Try again ${when(seconds)}. Everything you typed is still here.`,
    badRequest: (message: string) => `The server did not accept the poll: ${message} Everything you typed is still here.`,
  },
} as const;

function when(seconds: number): string {
  if (!(seconds > 0)) return 'in a little while';
  if (seconds < 90) return `in ${Math.max(1, Math.round(seconds))} seconds`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `in ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return `in ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}
