export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

/**
 * Test facility: a clock that runs `offsetMs` ahead of the system clock. It is only built when
 * the operator sets SEALED_ALLOW_TEST_CLOCK=1 (see config.ts). It moves time for the whole
 * process, deadlines included, and changes nothing about how a ballot is verified.
 */
export function offsetClock(offsetMs: number): Clock {
  return () => new Date(Date.now() + offsetMs);
}
