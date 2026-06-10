import { test } from "node:test";
import assert from "node:assert/strict";
import {
  signal,
  computed,
  effect,
  batch,
  untrack,
} from "../src/index.ts";

test("signal: read and write", () => {
  const count = signal(0);
  assert.equal(count.get(), 0);
  count.set(5);
  assert.equal(count.get(), 5);
  count.update((n) => n + 1);
  assert.equal(count.get(), 6);
});

test("computed: derives from a signal", () => {
  const n = signal(2);
  const doubled = computed(() => n.get() * 2);
  assert.equal(doubled.get(), 4);
  n.set(10);
  assert.equal(doubled.get(), 20);
});

test("computed: memoizes, only recomputes when a source changes", () => {
  const n = signal(1);
  let runs = 0;
  const c = computed(() => {
    runs++;
    return n.get() + 1;
  });

  assert.equal(c.get(), 2);
  assert.equal(c.get(), 2); // cached read, no recompute
  assert.equal(runs, 1);

  n.set(5);
  assert.equal(c.get(), 6);
  assert.equal(runs, 2);

  // Setting to the same value must not invalidate.
  n.set(5);
  assert.equal(c.get(), 6);
  assert.equal(runs, 2);
});

test("computed: no recompute when result is unchanged (equality cutoff)", () => {
  const n = signal(2);
  const isEven = computed(() => n.get() % 2 === 0);
  let downstreamRuns = 0;
  const label = computed(() => {
    downstreamRuns++;
    return isEven.get() ? "even" : "odd";
  });

  assert.equal(label.get(), "even");
  assert.equal(downstreamRuns, 1);

  // 2 -> 4: isEven stays true, so `label` must not recompute.
  n.set(4);
  assert.equal(label.get(), "even");
  assert.equal(downstreamRuns, 1);

  // 4 -> 5: isEven flips, label recomputes.
  n.set(5);
  assert.equal(label.get(), "odd");
  assert.equal(downstreamRuns, 2);
});

test("effect: runs immediately and on dependency change", () => {
  const n = signal(0);
  const seen: number[] = [];
  effect(() => seen.push(n.get()));

  assert.deepEqual(seen, [0]);
  n.set(1);
  n.set(2);
  assert.deepEqual(seen, [0, 1, 2]);
});

test("effect: dispose stops further runs and runs cleanup", () => {
  const n = signal(0);
  const seen: number[] = [];
  let cleanups = 0;
  const dispose = effect(() => {
    const v = n.get();
    seen.push(v);
    return () => cleanups++;
  });

  n.set(1);
  dispose();
  n.set(2); // ignored
  assert.deepEqual(seen, [0, 1]);
  // cleanup ran twice: before the re-run at set(1), and on dispose.
  assert.equal(cleanups, 2);
});

test("effect: cleanup runs before each re-run", () => {
  const n = signal(0);
  const events: string[] = [];
  effect(() => {
    const v = n.get();
    events.push(`run:${v}`);
    return () => events.push(`cleanup:${v}`);
  });

  n.set(1);
  n.set(2);
  assert.deepEqual(events, [
    "run:0",
    "cleanup:0",
    "run:1",
    "cleanup:1",
    "run:2",
  ]);
});

test("diamond: glitch-free, derived node recomputes exactly once", () => {
  const a = signal(1);
  const b = computed(() => a.get() + 1);
  const c = computed(() => a.get() * 2);
  let dRuns = 0;
  const d = computed(() => {
    dRuns++;
    return b.get() + c.get();
  });

  let effectRuns = 0;
  let lastSeen = -1;
  effect(() => {
    effectRuns++;
    lastSeen = d.get();
  });

  assert.equal(lastSeen, 4); // (1+1) + (1*2)
  assert.equal(dRuns, 1);
  assert.equal(effectRuns, 1);

  a.set(2);
  assert.equal(lastSeen, 7); // (2+1) + (2*2)
  assert.equal(dRuns, 2); // exactly one recompute despite two paths
  assert.equal(effectRuns, 2);
});

test("dynamic dependencies: branches re-track on each run", () => {
  const useA = signal(true);
  const a = signal("a");
  const b = signal("b");
  let runs = 0;
  const out = computed(() => {
    runs++;
    return useA.get() ? a.get() : b.get();
  });

  assert.equal(out.get(), "a");
  assert.equal(runs, 1);

  // While following `a`, changes to `b` are not dependencies.
  b.set("B");
  assert.equal(out.get(), "a");
  assert.equal(runs, 1);

  // Switch the branch; now `b` matters and `a` does not.
  useA.set(false);
  assert.equal(out.get(), "B");
  assert.equal(runs, 2);

  a.set("A"); // no longer a dependency
  assert.equal(out.get(), "B");
  assert.equal(runs, 2);
});

test("batch: coalesces writes into a single effect run", () => {
  const first = signal("Ada");
  const last = signal("Lovelace");
  const seen: string[] = [];
  effect(() => seen.push(`${first.get()} ${last.get()}`));

  batch(() => {
    first.set("Grace");
    last.set("Hopper");
  });

  assert.deepEqual(seen, ["Ada Lovelace", "Grace Hopper"]);
});

test("batch: returns the callback value and nests", () => {
  const n = signal(0);
  const result = batch(() => {
    n.set(1);
    return batch(() => n.update((v) => v + 9));
  });
  assert.equal(result, 10);
  assert.equal(n.get(), 10);
});

test("untrack: reads do not create a dependency", () => {
  const tracked = signal(0);
  const hidden = signal(100);
  let runs = 0;
  const c = computed(() => {
    runs++;
    return tracked.get() + untrack(() => hidden.get());
  });

  assert.equal(c.get(), 100);
  assert.equal(runs, 1);

  hidden.set(200); // not a dependency
  assert.equal(c.get(), 100); // cached
  assert.equal(runs, 1);

  tracked.set(1); // real dependency -> recompute reads fresh hidden value
  assert.equal(c.get(), 201);
  assert.equal(runs, 2);
});

test("peek: reads value without subscribing", () => {
  const n = signal(1);
  let runs = 0;
  const c = computed(() => {
    runs++;
    return n.peek() + 1;
  });

  assert.equal(c.get(), 2);
  n.set(50);
  assert.equal(c.get(), 2); // peek did not subscribe -> still cached
  assert.equal(runs, 1);
});

test("custom equals: structural comparison short-circuits propagation", () => {
  const point = signal(
    { x: 0, y: 0 },
    { equals: (a, b) => a.x === b.x && a.y === b.y },
  );
  let runs = 0;
  const c = computed(() => {
    runs++;
    return point.get().x;
  });

  assert.equal(c.get(), 0);
  point.set({ x: 0, y: 0 }); // structurally equal -> no invalidation
  assert.equal(c.get(), 0);
  assert.equal(runs, 1);

  point.set({ x: 1, y: 0 });
  assert.equal(c.get(), 1);
  assert.equal(runs, 2);
});

test("chained computeds propagate through multiple layers", () => {
  const n = signal(1);
  const a = computed(() => n.get() + 1);
  const b = computed(() => a.get() * 2);
  const c = computed(() => b.get() - 1);
  assert.equal(c.get(), 3); // ((1+1)*2)-1
  n.set(4);
  assert.equal(c.get(), 9); // ((4+1)*2)-1
});

test("effect depending on a computed re-runs when the root changes", () => {
  const n = signal(3);
  const squared = computed(() => n.get() * n.get());
  const seen: number[] = [];
  effect(() => seen.push(squared.get()));

  n.set(4);
  n.set(5);
  assert.deepEqual(seen, [9, 16, 25]);
});
