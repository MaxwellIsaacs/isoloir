// AGGREGATOR: written once by task 1.a. Nobody edits this file after 1.a (only 7.a may).
// Each sub-module is owned by one task and exposes its API from its own index.ts.
// Each sub-module has names the others share (for example Answer), so the six are re-exported as namespaces.
export * as core from './core/index.js';
export * as crypto from './crypto/index.js';
export * as tally from './tally/index.js';
export * as log from './log/index.js';
export * as bundle from './bundle/index.js';
export * as testing from './testing/index.js';
