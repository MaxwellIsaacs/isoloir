import type { Config } from './config.js';

// Stub from task 1.a. Task 4.a replaces this with the real interface.
export interface Ctx {
  config: Config;
  [key: string]: unknown;
}
