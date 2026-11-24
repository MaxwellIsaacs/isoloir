/** The circuit artifact is missing, corrupt, or does not match its manifest. */
export class ZkInitError extends Error {
  override name = 'ZkInitError';
}

/** The proving backend itself is broken (not merely "this proof is bad"). */
export class ZkBackendError extends Error {
  override name = 'ZkBackendError';
}

/** The committed known-good vector did not behave as required. */
export class ZkSelfTestError extends Error {
  override name = 'ZkSelfTestError';
}
