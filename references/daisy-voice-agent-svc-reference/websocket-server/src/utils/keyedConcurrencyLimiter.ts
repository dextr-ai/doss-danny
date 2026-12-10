/**
 * Runs at most `maxConcurrent` tasks at a time per key; the rest wait their
 * turn, first come first served. Keys with nothing running or waiting are
 * forgotten, so the map stays as small as the work in flight.
 *
 * Used to keep one Cloudbeds API key (shared by a hotel group's properties)
 * from receiving a burst of requests from a single lookup.
 */
export interface KeyedConcurrencyLimiter {
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
  /** Tasks running or waiting for a key; for tests and logs. */
  pending(key: string): number;
}

interface Lane {
  running: number;
  queue: Array<() => void>;
}

export function createKeyedConcurrencyLimiter(
  maxConcurrent: number,
): KeyedConcurrencyLimiter {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new Error('maxConcurrent must be a positive integer');
  }
  const lanes = new Map<string, Lane>();

  const release = (key: string, lane: Lane) => {
    lane.running -= 1;
    const next = lane.queue.shift();
    if (next) {
      lane.running += 1;
      next();
    } else if (lane.running === 0) {
      lanes.delete(key);
    }
  };

  return {
    run<T>(key: string, task: () => Promise<T>): Promise<T> {
      let lane = lanes.get(key);
      if (!lane) {
        lane = { running: 0, queue: [] };
        lanes.set(key, lane);
      }
      const current = lane;
      return new Promise<T>((resolve, reject) => {
        const start = () => {
          let result: Promise<T>;
          try {
            result = task();
          } catch (error) {
            result = Promise.reject(error);
          }
          result.then(resolve, reject).finally(() => release(key, current));
        };
        if (current.running < maxConcurrent) {
          current.running += 1;
          start();
        } else {
          current.queue.push(start);
        }
      });
    },
    pending(key: string): number {
      const lane = lanes.get(key);
      return lane ? lane.running + lane.queue.length : 0;
    },
  };
}
