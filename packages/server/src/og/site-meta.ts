// Fixed titles and descriptions for the pages that are not a poll. Spec 1.5.

export interface SiteMeta {
  title: string;
  description: string;
}

export const SITE_DESCRIPTION = 'Type a question, share a link, vote with one tap. Anonymous ballots in a log anyone can check.';

export const SITE_META: Record<string, SiteMeta> = {
  '/': { title: 'Isoloir: anonymous polls you can check', description: SITE_DESCRIPTION },
  '/how': {
    title: 'How Isoloir works',
    description: 'A ballot is sealed, proved, logged and counted. Walk through each step with your own vote.',
  },
  '/honest': {
    title: 'What Isoloir does and does not protect',
    description: 'The limits of an anonymous poll, stated plainly, with nothing left out.',
  },
  '/log': {
    title: 'The Isoloir log',
    description: 'The signed head of every poll log, and a place to check a receipt.',
  },
};

export const GENERIC_META: SiteMeta = { title: 'Isoloir', description: SITE_DESCRIPTION };

export const POLL_DESCRIPTION_SEALED = 'Vote with one tap. Anonymous ballot, sealed until the poll closes.';
export const POLL_DESCRIPTION_OPEN = 'Results are open.';
export const SITE_IMAGE_LINE = 'Ask a question, share a link, vote with one tap.';
