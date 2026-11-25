// Gate helper for task 4.a: starts the built server with the circuit artifact read from another directory.
// The directory is a program argument handed to compose, never an environment variable.
// Usage: node scripts/4.a-launch.mjs <artifact-dir>
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const artifactDir = process.argv[2];
if (!artifactDir) {
  process.stderr.write('usage: node scripts/4.a-launch.mjs <artifact-dir>\n');
  process.exit(2);
}
const { runMain } = await import(resolve(root, 'packages/server/dist/main.js'));
runMain({ zk: { artifactDir: resolve(artifactDir) } });
