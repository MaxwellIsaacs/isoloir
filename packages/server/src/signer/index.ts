import { chmodSync, closeSync, constants, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { fromB64u, keyIdOf, toB64u } from '@sealed/protocol/core';
import { newServerKey } from '@sealed/protocol/crypto';
import { signCheckpoint, verifyCheckpoint } from '@sealed/protocol/log';
import type { Signer } from '../context.js';

export const KEY_FILE = 'server-key.json';

interface KeyFile {
  v: 1;
  key_id: string;
  pk: string;
  sk: string;
}

function readKeyFile(path: string): { sk: Uint8Array; pk: Uint8Array; keyId: string } {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new Error(`server key file ${path} exists but cannot be read: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  const bad = (why: string): Error => new Error(`server key file ${path} is malformed: ${why}`);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw bad('not valid JSON');
  }
  if (typeof data !== 'object' || data === null) throw bad('not an object');
  const f = data as Partial<KeyFile>;
  if (f.v !== 1 || typeof f.sk !== 'string' || typeof f.pk !== 'string' || typeof f.key_id !== 'string') throw bad('missing fields');
  let sk: Uint8Array;
  let pk: Uint8Array;
  try {
    sk = fromB64u(f.sk);
    pk = fromB64u(f.pk);
  } catch {
    throw bad('keys are not base64url');
  }
  if (sk.length !== 32 || pk.length !== 32) throw bad('keys have the wrong length');
  const keyId = keyIdOf(pk);
  if (f.key_id !== keyId) throw bad('key_id does not match the public key');
  // The secret and public halves must belong together: sign a probe and check it.
  const probe = signCheckpoint(sk, keyId, '_server', 0, '0'.repeat(64), new Date(0));
  if (!verifyCheckpoint(probe, pk)) throw bad('the secret key does not match the public key');
  return { sk, pk, keyId };
}

function writeNewKeyFile(dir: string, path: string): void {
  const { sk, pk } = newServerKey();
  const body: KeyFile = { v: 1, key_id: keyIdOf(pk), pk: toB64u(pk), sk: toB64u(sk) };
  const tmp = join(dir, `.${KEY_FILE}.${process.pid}.${Date.now()}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    writeSync(fd, JSON.stringify(body) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    // link() refuses to replace an existing file, so a key made by another process is never clobbered.
    try {
      linkSync(tmp, path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return;
      renameSync(tmp, path); // file systems without hard links
    }
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      /* already renamed away */
    }
  }
  const dfd = openSync(dir, constants.O_RDONLY);
  try {
    fsyncSync(dfd);
  } finally {
    closeSync(dfd);
  }
}

/**
 * Loads the server Ed25519 key from `<dataDir>/server-key.json`, creating it on first start.
 * A file that exists but cannot be read or does not hold a matching key pair stops startup:
 * a silently new key would orphan every receipt already issued.
 */
export function loadSigner(opts: { dataDir: string; clock: () => Date }): Signer {
  const { dataDir, clock } = opts;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  chmodSync(dataDir, 0o700);
  const path = join(dataDir, KEY_FILE);
  let exists = true;
  try {
    lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    exists = false;
  }
  if (!exists) writeNewKeyFile(dataDir, path);
  const { sk, pk, keyId } = readKeyFile(path);
  return {
    keyId,
    pk,
    checkpoint: (pollId, size, head) => signCheckpoint(sk, keyId, pollId, size, head, clock()),
  };
}
