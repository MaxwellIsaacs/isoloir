// Test-only launcher: starts the real server with parameters that cannot come from the environment.
// Usage: node --import tsx src/testing/launch.ts '<json>' (or node dist/testing/launch.js '<json>') where json is {artifactDir?: string, tamperedVector?: boolean}.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SelfTestVector } from '@sealed/zk/node';
import type { ComposeParams } from '../compose.js';
import { runMain } from '../main.js';

const arg = JSON.parse(process.argv[2] ?? '{}') as { artifactDir?: string; tamperedVector?: boolean };
const params: ComposeParams = {};
if (arg.artifactDir) params.zk = { artifactDir: arg.artifactDir };
if (arg.tamperedVector) {
  const dir = arg.artifactDir ?? new URL('../../../zk/artifacts', import.meta.url).pathname;
  const vector = JSON.parse(readFileSync(join(dir, 'selftest.json'), 'utf8')) as SelfTestVector;
  // One changed public input: a correct verifier rejects it, so the self-test must stop startup.
  vector.pub.nullifier = vector.pub.nullifier.replace(/.$/, (c) => (c === '0' ? '1' : '0')) as typeof vector.pub.nullifier;
  params.selfTestVector = vector;
}
runMain(params);
