// Rewrites the head of the built index.html for one route. Values are escaped; nothing here
// can add a script.

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface HeadMeta {
  title: string;
  description: string;
  /** Absolute image URL, or undefined to leave og:image out. */
  image?: string | undefined;
  noindex: boolean;
}

/** At most `max` characters (code points); a cut ends with an ellipsis. */
export function truncate(s: string, max: number): string {
  const chars = Array.from(s.replace(/\s+/g, ' ').trim());
  if (chars.length <= max) return chars.join('');
  return chars.slice(0, max - 1).join('').trimEnd() + '…';
}

export function headBlock(m: HeadMeta): string {
  const t = escapeHtml(m.title);
  const d = escapeHtml(m.description);
  const tags = [
    `<title>${t}</title>`,
    `<meta name="description" content="${d}" />`,
    `<meta property="og:site_name" content="Isoloir" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${t}" />`,
    `<meta property="og:description" content="${d}" />`,
    `<meta name="twitter:card" content="${m.image ? 'summary_large_image' : 'summary'}" />`,
    `<meta name="twitter:title" content="${t}" />`,
    `<meta name="twitter:description" content="${d}" />`,
  ];
  if (m.image) {
    const img = escapeHtml(m.image);
    tags.push(
      `<meta property="og:image" content="${img}" />`,
      `<meta property="og:image:width" content="1200" />`,
      `<meta property="og:image:height" content="630" />`,
      `<meta name="twitter:image" content="${img}" />`,
    );
  }
  if (m.noindex) tags.push('<meta name="robots" content="noindex" />');
  return tags.map((x) => `    ${x}\n`).join('');
}

/** Drops the template's own title and description, then inserts the block before `</head>`. */
export function rewriteHead(html: string, m: HeadMeta): string {
  const stripped = html
    .replace(/<title>[\s\S]*?<\/title>\s*/i, '')
    .replace(/<meta\s+name=["']description["'][^>]*>\s*/i, '');
  const at = stripped.search(/<\/head>/i);
  const block = headBlock(m);
  if (at < 0) return block + stripped;
  return stripped.slice(0, at) + block + stripped.slice(at);
}
