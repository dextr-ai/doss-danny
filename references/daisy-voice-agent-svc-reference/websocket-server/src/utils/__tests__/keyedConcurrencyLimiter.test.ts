/* global describe, expect, it, setImmediate */
import { createKeyedConcurrencyLimiter } from '@/utils/keyedConcurrencyLimiter';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('createKeyedConcurrencyLimiter', () => {
  it('runs at most the limit per key, in order, and forgets an idle key', async () => {
    const limiter = createKeyedConcurrencyLimiter(2);
    const tasks = [deferred<number>(), deferred<number>(), deferred<number>()];
    const started: number[] = [];
    const results = tasks.map((task, i) =>
      limiter.run('key-a', () => {
        started.push(i);
        return task.promise;
      }),
    );
    await tick();
    expect(started).toEqual([0, 1]);
    expect(limiter.pending('key-a')).toBe(3);

    tasks[0].resolve(0);
    await tick();
    expect(started).toEqual([0, 1, 2]);

    tasks[1].resolve(1);
    tasks[2].resolve(2);
    await expect(Promise.all(results)).resolves.toEqual([0, 1, 2]);
    expect(limiter.pending('key-a')).toBe(0);
  });

  it('keeps keys apart', async () => {
    const limiter = createKeyedConcurrencyLimiter(1);
    const a = deferred<string>();
    const started: string[] = [];
    void limiter.run('key-a', () => {
      started.push('a');
      return a.promise;
    });
    void limiter.run('key-b', async () => {
      started.push('b');
      return 'b';
    });
    await tick();
    expect(started).toEqual(['a', 'b']);
    a.resolve('a');
  });

  it('frees the slot when a task fails or throws', async () => {
    const limiter = createKeyedConcurrencyLimiter(1);
    await expect(
      limiter.run('key-a', () => Promise.reject(new Error('429'))),
    ).rejects.toThrow('429');
    await expect(
      limiter.run('key-a', () => {
        throw new Error('sync');
      }),
    ).rejects.toThrow('sync');
    await expect(limiter.run('key-a', async () => 'next')).resolves.toBe(
      'next',
    );
    expect(limiter.pending('key-a')).toBe(0);
  });

  it('refuses a limit below 1', () => {
    expect(() => createKeyedConcurrencyLimiter(0)).toThrow();
  });
});
