// Interface copy lint (spec section 2.2 and design/design-rules.org).
// Scans string literals and JSX text in apps/web/src and packages/server/src/og.
// Extra file paths on the command line are scanned too (used by gates to prove the lint bites).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const BANNED_WORDS = ['seamless', 'powerful', 'elevate', 'unleash', 'revolutionary', 'military-grade', 'unhackable', 'trustless'];
const SKIP_ATTRS = new Set(['className', 'class', 'href', 'src', 'id', 'htmlFor', 'for', 'key', 'type', 'rel', 'viewBox', 'd']);

// Jargon belongs on the explainer pages only. Keyed by route directory under apps/web/src/routes.
export const JARGON_ROUTES = new Set(['how', 'honest', 'log', 'verify']);
// Not interface copy for the voter: workers, storage, dev aids.
const JARGON_EXEMPT = /(^|\/)apps\/web\/src\/(prover|recount|lib)\/|(^|\/)apps\/web\/src\/routes\/(prover-dev|styleguide)\/|(^|\/)apps\/web\/src\/ui\/receipt-copy\.ts$/;
const JARGON = /(^|[^\p{L}])(zero-knowledge|zero knowledge|merkle|nullifiers?|pedersen|proofs?)(?=$|[^\p{L}])/iu;
export const MAX_COPY_LENGTH = 160;

/** The route directory a file belongs to: routes/<name>/..., 'ui' for shared components, or null. */
export function routeOf(fileName) {
  const m = /apps\/web\/src\/routes\/([^/]+)\//.exec(fileName.replaceAll('\\', '/'));
  if (m) return m[1];
  if (/apps\/web\/src\/ui\//.test(fileName.replaceAll('\\', '/'))) return 'ui';
  return null;
}

/**
 * Returns a list of rule violations for one piece of copy.
 * `opts.route` names the route directory the copy lives in; the jargon rule and the length rule
 * apply everywhere except the long-form pages (how, honest, log, verify).
 */
export function checkText(text, opts = {}) {
  const out = [];
  const route = opts.route ?? null;
  const longForm = route !== null && JARGON_ROUTES.has(route);
  if (!longForm && !opts.exempt) {
    const jargon = JARGON.exec(text);
    // A lone lowercase token such as 'proof' is a state name, not copy a person reads.
    if (jargon && /\s/.test(text.trim())) out.push(`jargon "${jargon[2].toLowerCase()}" outside how, honest, log and verify`);
    if (text.trim().length > MAX_COPY_LENGTH) out.push(`string over ${MAX_COPY_LENGTH} characters outside the long-form pages`);
  }
  if (/[\p{L}\p{N}][)\]"'.,!?]*\s+(?<!\|)\|(?!\|)\s+[("'[]*[\p{L}\p{N}]/u.test(text)) out.push('vertical bar used as a separator');
  if (text.includes('—')) out.push('em dash');
  if (text.includes('–')) out.push('en dash');
  const noMarks = text.replace(/[©®™]/gu, '');
  if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|️/u.test(noMarks)) out.push('emoji');
  const lower = text.toLowerCase();
  for (const word of BANNED_WORDS) {
    if (new RegExp(`(^|[^\\p{L}])${word}($|[^\\p{L}])`, 'u').test(lower)) out.push(`banned word "${word}"`);
  }
  if (/blockchain/i.test(text) && !/not a blockchain/i.test(text)) out.push('"blockchain" outside the sentence that says Isoloir is not one');
  return out;
}

function hasCopyOk(source, node) {
  for (let n = node; n && !ts.isStatement(n) && !ts.isJsxElement(n) && !ts.isJsxSelfClosingElement(n); n = n.parent) {
    const before = source.text.slice(Math.max(0, n.getStart(source) - 80), n.getStart(source));
    if (/\/\*\s*copy-ok\s*\*\/\s*$/.test(before)) return true;
  }
  return false;
}

function insideCodeElement(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isJsxElement(n)) {
      const tag = n.openingElement.tagName.getText();
      if (tag === 'code' || tag === 'pre') return true;
    }
  }
  return false;
}

function skipLiteral(node) {
  const p = node.parent;
  if (!p) return false;
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p) || ts.isLiteralTypeNode(p)) return true;
  if (ts.isCallExpression(p) && (p.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(p.expression) && p.expression.text === 'require'))) return true;
  if ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isEnumMember(p)) && p.name === node) return true;
  if (ts.isElementAccessExpression(p) && p.argumentExpression === node) return true;
  if (ts.isJsxAttribute(p)) {
    const name = p.name.getText();
    return SKIP_ATTRS.has(name) || name.startsWith('data-');
  }
  if (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent)) {
    const name = p.parent.name.getText();
    return SKIP_ATTRS.has(name) || name.startsWith('data-');
  }
  return false;
}

/** Lints one source text. Returns [{line, text, problems}]. */
export function lintSource(fileName, sourceText, opts = {}) {
  const ext = extname(fileName);
  const route = opts.route ?? routeOf(fileName);
  const exempt = JARGON_EXEMPT.test(fileName.replaceAll('\\', '/'));
  const check = (text) => checkText(text, { route, exempt });
  const findings = [];
  const add = (line, text, problems) => {
    if (problems.length) findings.push({ line, text: text.trim().slice(0, 120), problems });
  };
  if (!['.ts', '.tsx', '.js', '.jsx', '.mjs'].includes(ext)) {
    sourceText.split('\n').forEach((l, i) => add(i + 1, l, check(l)));
    return findings;
  }
  const kind = ext === '.tsx' ? ts.ScriptKind.TSX : ext === '.jsx' ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.ES2022, true, kind);
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const URLISH = /^(https?:\/\/|\/)\S*$/;
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const text = node.text;
      if (!skipLiteral(node) && !URLISH.test(text) && !insideCodeElement(node) && !hasCopyOk(sf, node)) add(lineOf(node), text, check(text));
    } else if (ts.isJsxText(node)) {
      if (node.text.trim() && !insideCodeElement(node) && !hasCopyOk(sf, node)) {
        const first = node.text.length - node.text.trimStart().length;
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf) + first).line + 1;
        add(line, node.text.replace(/\s+/g, ' '), check(node.text));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

function* walk(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

function main() {
  const targets = [];
  for (const file of walk(join(root, 'apps/web/src'))) targets.push(file);
  for (const file of walk(join(root, 'packages/server/src/og'))) targets.push(file);
  const files = targets.filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.[^/]+$/.test(f));
  const args = process.argv.slice(2);
  let asRoute = null;
  const extras = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--as-route') asRoute = args[++i];
    else if (args[i].startsWith('--as-route=')) asRoute = args[i].slice('--as-route='.length);
    else extras.push(args[i]);
  }
  if (asRoute === '') {
    console.error('lint-copy: --as-route needs a route directory name');
    process.exit(2);
  }
  for (const extra of extras) files.push(resolve(extra));
  const forced = new Set(extras.map((e) => resolve(e)));

  let bad = 0;
  for (const file of files) {
    const rel = file.startsWith(root + '/') ? relative(root, file) : file;
    for (const f of lintSource(file, readFileSync(file, 'utf8'), asRoute && forced.has(file) ? { route: asRoute } : {})) {
      bad++;
      console.error(`${rel}:${f.line}: ${f.problems.join(', ')}: ${JSON.stringify(f.text)}`);
    }
  }
  if (bad) {
    console.error(`lint-copy: ${bad} problem(s)`);
    process.exit(1);
  }
  console.log(`lint-copy: ok (${files.length} files)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
