import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { createApp, routeModules } from './app.js';
import { compose } from './compose.js';
import { loadConfig } from './config.js';
import { log } from './logger.js';

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const ctx = await compose(config);
  const app = createApp(ctx);
  for (const mod of routeModules) await mod.start?.(ctx);

  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info: AddressInfo) => {
    // The e2e fixture and gates parse this exact line.
    log.info(`sealed listening on http://${config.host}:${info.port}`);
  });

  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    Promise.all(routeModules.map((m) => m.stop?.()))
      .catch(() => undefined)
      .finally(() => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 2000).unref();
      });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err: unknown) => {
  log.error('startup failed', { message: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
