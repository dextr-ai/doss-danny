const SECONDS_PER_MINUTE = 60;

/**
 * Round a duration up to the next whole minute, expressed in seconds.
 * @example
 * roundUpToMinuteSeconds(45) // 60
 * roundUpToMinuteSeconds(75) // 120
 */
export function roundUpToMinuteSeconds(seconds: number): number {
  return (
    Math.ceil(Math.max(seconds, 0) / SECONDS_PER_MINUTE) * SECONDS_PER_MINUTE
  );
}
