import type { Config } from './config.js';
import type { Ctx } from './context.js';

// Stub from task 1.a. Task 4.a wires the store, ledger, signer and verifier here.
export async function compose(config: Config): Promise<Ctx> {
  return { config };
}
