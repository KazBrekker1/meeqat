import { describe, expect, test } from "bun:test";
import { createCoalescedRunner, createLatest, createSerialQueue } from "../../app/utils/async";

/** A promise settled by hand, to hold a run open. */
const deferred = <T = void>() => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("createLatest", () => {
  test("only the newest token is current", () => {
    const l = createLatest();
    const a = l.next(), b = l.next();
    expect(l.isCurrent(a)).toBe(false);
    expect(l.isCurrent(b)).toBe(true);
  });

  test("invalidate makes every token so far stale", () => {
    const l = createLatest();
    const a = l.next();
    l.invalidate();
    expect(l.isCurrent(a)).toBe(false);
    expect(l.isCurrent(l.next())).toBe(true);
  });
});

describe("createCoalescedRunner", () => {
  test("calls made during a run collapse into exactly one more run", async () => {
    const gates = [deferred(), deferred(), deferred()];
    let started = 0;
    const r = createCoalescedRunner(async () => void (await gates[started++]!.promise));

    const first = r.run();
    const burst = [r.run(), r.run(), r.run()];
    expect(started).toBe(1);
    expect(r.busy).toBe(true);
    expect(burst[1]).toBe(burst[0]!); // one shared follow-up

    gates[0]!.resolve();
    await first;
    await tick();
    expect(started).toBe(2); // the follow-up, not three
    gates[1]!.resolve();
    await Promise.all(burst);
    await tick();
    expect(started).toBe(2);
    expect(r.busy).toBe(false);
  });

  test("a call that lands during the follow-up queues the next one", async () => {
    const gates = [deferred(), deferred(), deferred()];
    let started = 0;
    const r = createCoalescedRunner(async () => void (await gates[started++]!.promise));
    const a = r.run();
    const b = r.run();
    gates[0]!.resolve();
    await a;
    await tick();
    const c = r.run(); // second run in flight
    gates[1]!.resolve();
    await b;
    await tick();
    gates[2]!.resolve();
    await c;
    expect(started).toBe(3);
  });

  test("a failing run rejects its caller but does not wedge the runner", async () => {
    let calls = 0;
    const r = createCoalescedRunner(async () => {
      if (++calls === 1) throw new Error("boom");
    });
    await expect(r.run()).rejects.toThrow("boom");
    await r.run();
    expect(calls).toBe(2);
    expect(r.busy).toBe(false);
  });

  test("the queued follow-up still runs when the run before it failed", async () => {
    const gate = deferred();
    let calls = 0;
    const r = createCoalescedRunner(async () => {
      if (++calls === 1) {
        await gate.promise;
        throw new Error("boom");
      }
    });
    const first = r.run();
    const follow = r.run();
    gate.resolve();
    await expect(first).rejects.toThrow("boom");
    await follow;
    expect(calls).toBe(2);
  });
});

describe("createSerialQueue", () => {
  test("tasks run one at a time, in the order enqueued", async () => {
    const q = createSerialQueue();
    const log: string[] = [];
    const slow = deferred();
    const a = q.enqueue(async () => (log.push("a:start"), await slow.promise, log.push("a:end"), "a"));
    const b = q.enqueue(async () => (log.push("b"), "b"));
    const c = q.enqueue(async () => (log.push("c"), "c"));
    await tick();
    expect(log).toEqual(["a:start"]); // b and c wait for a
    slow.resolve();
    expect(await Promise.all([a, b, c])).toEqual(["a", "b", "c"]);
    expect(log).toEqual(["a:start", "a:end", "b", "c"]);
  });

  test("a rejected task rejects only itself; the next one still runs", async () => {
    const q = createSerialQueue();
    const bad = q.enqueue(async () => {
      throw new Error("boom");
    });
    const good = q.enqueue(async () => "ok");
    await expect(bad).rejects.toThrow("boom");
    expect(await good).toBe("ok");
    expect(await q.enqueue(async () => 3)).toBe(3);
  });
});
