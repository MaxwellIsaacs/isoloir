// Pure logic for the organiser page: invite rows, the organiser file, and the Copy all text.
import { fromB64u, page } from '@sealed/protocol/core';
import { inviteHash } from '@sealed/protocol/crypto';
import { z } from 'zod';
import { copy } from './copy';

export interface InviteRow {
  index: number;
  token: string;
  hash: string;
  label: string;
  /** What to show when the label is empty. */
  name: string;
  link: string;
  joined: boolean;
}

export interface AdminInvite {
  hash: string;
  joined: boolean;
}

/** One row per token in the vault, matched to the server's joined state by sha256(token). */
export function buildInviteRows(
  pollId: string,
  origin: string,
  tokens: readonly string[],
  labels: readonly string[],
  admin: readonly AdminInvite[],
): InviteRow[] {
  const joined = new Map(admin.map((i) => [i.hash, i.joined]));
  return tokens.map((token, index) => {
    const hash = inviteHash(fromB64u(token));
    const label = labels[index] ?? '';
    return {
      index,
      token,
      hash,
      label,
      name: label.trim() || copy.invites.placeholder(index + 1),
      link: origin + page.invite(pollId, token),
      joined: joined.get(hash) ?? false,
    };
  });
}

/** `label<TAB>link` lines, one per invite. */
export function copyAllText(rows: readonly InviteRow[]): string {
  return rows.map((r) => `${r.name.replace(/[\t\r\n]+/g, ' ')}\t${r.link}`).join('\n');
}

export function organiserLink(pollId: string, origin: string, secret: string): string {
  return origin + page.manage(pollId, secret);
}

const b64u = z.string().min(1).regex(/^[A-Za-z0-9_-]+$/);

export const OrganiserFile = z.object({
  format: z.literal('sealed-organiser/v1'),
  poll_id: z.string().min(1),
  organiser_link: z.string().min(1),
  invites: z.array(z.object({ label: z.string(), link: z.string() })),
});
export type OrganiserFile = z.infer<typeof OrganiserFile>;

export function organiserFileName(pollId: string): string {
  return `sealed-organiser-${pollId}.json`;
}

export function buildOrganiserFile(pollId: string, origin: string, secret: string, rows: readonly InviteRow[]): OrganiserFile {
  return {
    format: 'sealed-organiser/v1',
    poll_id: pollId,
    organiser_link: organiserLink(pollId, origin, secret),
    invites: rows.map((r) => ({ label: r.label, link: r.link })),
  };
}

export interface Restored {
  pollId: string;
  secret: string;
  tokens: string[];
  labels: string[];
}

function fragmentValue(link: string, key: 'k' | 'i'): string | undefined {
  const hash = link.includes('#') ? link.slice(link.indexOf('#') + 1) : '';
  for (const part of hash.split('&')) {
    if (part.startsWith(`${key}=`)) {
      const v = part.slice(2);
      return b64u.safeParse(v).success ? v : undefined;
    }
  }
  return undefined;
}

/** Reads an organiser file back into what the vault holds. Returns undefined if it is not one. */
export function parseOrganiserFile(text: string): Restored | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = OrganiserFile.safeParse(json);
  if (!parsed.success) return undefined;
  const secret = fragmentValue(parsed.data.organiser_link, 'k');
  if (!secret) return undefined;
  const tokens: string[] = [];
  const labels: string[] = [];
  for (const inv of parsed.data.invites) {
    const token = fragmentValue(inv.link, 'i');
    if (!token) return undefined;
    tokens.push(token);
    labels.push(inv.label);
  }
  return { pollId: parsed.data.poll_id, secret, tokens, labels };
}
