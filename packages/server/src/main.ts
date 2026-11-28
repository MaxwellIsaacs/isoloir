import { serve } from '@hono/node-server';
import { realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createApp, routeModules } from './app.js';
import { compose, type ComposeParams } from './compose.js';
import { loadConfig } from './config.js';
import { log } from './logger.js';

/**
 * Composes first and listens only afterwards. If compose rejects (a corrupt circuit artifact,
 * a failed self-test, a bad key file) nothing is bound.
 */
export async function main(params: ComposeParams = {}): Promise<void> {
  const config = loadConfig(process.env);
  const ctx = await compose(config, params);
  const app = createApp(ctx);
  for (const mod of routeModules) await mod.start?.(ctx);

  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info: AddressInfo) => {
    // The e2e fixture and gates parse this exact line.
    log.info(`sealed listening on http://${config.host}:${info.port}`);
  });

  // A client that proves for several seconds between two requests reuses its connection. Node's default of
  // 5 seconds would close it first, and a POST on a closed connection is not retried by fetch.
  const http = server as unknown as {
    keepAliveTimeout?: number;
    headersTimeout?: number;
    closeIdleConnections?: () => void;
    prependListener?: (event: 'request', fn: (req: unknown, res: { sendDate: boolean }) => void) => void;
  };
  http.keepAliveTimeout = 65_000;
  http.headersTimeout = 66_000;
  // No per-request timestamp leaves the server (task 9.a): the Date header is a second-precision
  // clock on every response, and the log order is the only timing the design publishes.
  http.prependListener?.('request', (_req, res) => {
    res.sendDate = false;
  });

  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    Promise.all(routeModules.map((m) => m.stop?.()))
      .then(() => ctx.close())
      .catch(() => undefined)
      .finally(() => {
        server.close(() => process.exit(0));
        http.closeIdleConnections?.();
        setTimeout(() => process.exit(0), 2000).unref();
      });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

/** Runs `main` and turns a startup failure into a fatal log line and exit code 1. */
export function runMain(params: ComposeParams = {}): void {
  main(params).catch((err: unknown) => {
    log.error('fatal', { reason: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
    process.exit(1);
  });
}

function isEntryPoint(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) runMain();
