import type { Context, MiddlewareHandler } from 'hono';
import type { ZodType } from 'zod';
import { HttpError } from './errors.js';

export const MAX_BODY_BYTES = 64 * 1024;

const tooLarge = (): HttpError => new HttpError(413, 'too_large', 'The request body is too large.');

async function readBounded(req: Request): Promise<Uint8Array> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/**
 * Refuses bodies over 64 KB before anything parses them (header first, then while reading),
 * and requires a JSON content type on a POST that carries a body.
 */
export function bodyGuard(): MiddlewareHandler {
  return async (c, next) => {
    const method = c.req.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    const declared = c.req.header('content-length');
    if (declared !== undefined && Number(declared) > MAX_BODY_BYTES) throw tooLarge();
    const raw = c.req.raw;
    const bytes = await readBounded(raw);
    if (method === 'POST' && bytes.byteLength > 0) {
      const type = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
      if (type !== 'application/json') {
        throw new HttpError(415, 'unsupported_media_type', 'The request must be application/json.');
      }
    }
    // Hand the handler a request whose body is the bytes already read, so it can read them again.
    const headers = new Headers(raw.headers);
    headers.delete('content-length');
    headers.delete('transfer-encoding');
    c.req.raw = new Request(raw.url, {
      method,
      headers,
      ...(bytes.byteLength > 0 ? { body: bytes as BodyInit } : {}),
    });
    return next();
  };
}

function safePath(path: ReadonlyArray<PropertyKey>): string {
  const parts = path.map((p) => (typeof p === 'number' ? String(p) : /^[A-Za-z0-9_-]{1,40}$/.test(String(p)) ? String(p) : '?'));
  return parts.length === 0 ? 'body' : parts.join('.');
}

/** Parses the JSON body with a zod schema. The 400 message names the failing path, never the value. */
export async function readJson<T>(c: Context, schema: ZodType<T>): Promise<T> {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await readBounded(c.req.raw));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'bad_request', 'The request body is not valid JSON.');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'bad_request', 'The request body is not valid JSON.');
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new HttpError(400, 'bad_request', `Invalid value at ${safePath(first ? first.path : [])}.`);
  }
  return parsed.data;
}
