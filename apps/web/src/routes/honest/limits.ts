export interface Limit {
  id: string;
  title: string;
  body: string;
}

/** Every limit from spec section 0. Task 9.b checks these ids against the threat model. */
export const LIMITS: Limit[] = [
  {
    id: 'coercion',
    title: 'A voter can show someone how they voted',
    body: 'Isoloir has no coercion resistance. A voter can reveal their choice, and a receipt plus a ballot secret can be used to prove it. If anyone might be pressured to prove their vote, do not run that poll here.',
  },
  {
    id: 'per_browser',
    title: 'A link poll is one vote per browser, not per person',
    body: 'Anyone who has the link can vote once from each browser, and a person with two browsers has two votes. In practice a link poll suits groups that trust each other not to do that. If you need one vote per person, use a roll where the organiser hands out one invite each.',
  },
  {
    id: 'network_correlation',
    title: 'The server could link a join to a ballot by address and timing',
    body: 'The request that joins the roll and the request that casts a ballot both pass through the server. A dishonest server could match them by network address and timing, even though Isoloir does not store addresses. If that matters to you, vote from a different network than you joined from, and wait between the two steps.',
  },
  {
    id: 'split_view',
    title: 'A dishonest server could show different logs to different people',
    body: 'The server signs the head of the log, but there is no outside witness. Two people could be shown two different logs and neither would notice alone. Compare your receipt with someone else in the group, and check that your ballot is in the log you download.',
  },
  {
    id: 'organiser_controls_roll',
    title: 'The organiser chooses who gets a link',
    body: 'Isoloir proves that a ballot came from someone on the roll. It cannot tell you whether the right people are on the roll. If the roll matters, ask the organiser how they chose it, and ask for the roll to be shared before voting opens.',
  },
  {
    id: 'server_held_key',
    title: 'With automatic opening or live results, the server holds the key',
    body: 'In the default mode the organiser holds the key that opens the ballots, and no one sees a running tally. If you pick automatic opening or live results, the server holds that key instead and could read ballots early. Keep the default mode when early reading would change how people vote.',
  },
  {
    id: 'browser_storage',
    title: 'Your ballot secret lives in this browser',
    body: 'Isoloir keeps your ballot secret in the storage of the browser you voted from. If you clear site data, you cannot change your vote and you cannot prove that your receipt is yours. Save your receipt somewhere else before you close the tab.',
  },
  {
    id: 'public_order',
    title: 'The order of ballots in the log is public',
    body: 'Anyone who downloads the log can see in which order ballots arrived. If you know when someone voted, the order can narrow down which ballot might be theirs. For a small group voting at set times, ask people to vote at different moments, or run the poll over a longer window.',
  },
];
