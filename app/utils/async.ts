// Small concurrency primitives for the async flows in composables (no dependencies, no Vue).

/**
 * "Latest wins": take a token before starting async work, and only apply the result if the token is
 * still current when it finishes. `invalidate()` makes every token handed out so far stale (reset,
 * unmount, sign-out) without issuing a new one.
 */
export function createLatest() {
  let seq = 0;
  return {
    next: (): number => ++seq,
    isCurrent: (token: number): boolean => token === seq,
    invalidate: (): void => {
      seq++;
    },
  };
}

/**
 * Single-flight runner. `run()` starts `fn` unless it is already running; calls made meanwhile
 * coalesce into one more run after it finishes (so the last request is never lost, and a burst of N
 * requests costs at most two runs). The returned promise settles when the run that covers this call
 * has finished. A throwing `fn` rejects that promise but does not wedge the runner.
 */
export function createCoalescedRunner(fn: () => Promise<void>) {
  let running: Promise<void> | null = null;
  let rerun: Promise<void> | null = null;

  const start = (): Promise<void> => {
    const p = fn().finally(() => {
      running = null;
    });
    running = p;
    return p;
  };

  return {
    /** A run is in flight (or queued). */
    get busy(): boolean {
      return running !== null || rerun !== null;
    },
    run(): Promise<void> {
      if (rerun) return rerun; // a follow-up is already queued: this call is covered by it
      if (!running) return start();
      // Behind the current run, at most one queued run, shared by every caller that arrives meanwhile.
      return (rerun = running
        .catch(() => {})
        .then(() => {
          rerun = null;
          return start();
        }));
    },
  };
}

/**
 * Runs tasks one after another, in the order they were enqueued. A rejected task rejects its own
 * promise only; the tasks queued behind it still run.
 */
export function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    enqueue<T>(fn: () => Promise<T>): Promise<T> {
      const result = tail.then(fn);
      tail = result.catch(() => {});
      return result;
    },
  };
}
