# reactive-signals-ts

A small, **glitch-free** fine-grained reactivity library in TypeScript — `signal`,
`computed`, and `effect` — with automatic dependency tracking and **zero
dependencies**. It's the model behind SolidJS, Vue's reactivity, and Preact
Signals, implemented from scratch so the algorithm is visible rather than hidden
behind a framework.

```ts
import { signal, computed, effect } from "./src/index.ts";

const price = signal(10);
const qty = signal(2);
const total = computed(() => price.get() * qty.get());

effect(() => console.log("total:", total.get())); // logs "total: 20"

qty.set(3); // logs "total: 30"
```

## Why

Most "observable" implementations are either eager (recompute everything on every
write — wasteful) or naive about diamonds (recompute a shared node twice and
briefly expose an inconsistent "glitch" value). This library is **pull-based,
memoized, and glitch-free**: a write only marks the graph stale, values are
recomputed lazily on read, and a node reachable by two paths from the same source
recomputes **exactly once** with no intermediate inconsistent state.

## API

| Function | Description |
| --- | --- |
| `signal(initial, opts?)` | Writable value. `.get()` (tracks), `.peek()` (no track), `.set(v)`, `.update(fn)`. |
| `computed(fn, opts?)` | Lazily-memoized derived value. `.get()`, `.peek()`. |
| `effect(fn)` | Side effect that re-runs when its dependencies change. Returns a disposer. `fn` may return a cleanup function. |
| `batch(fn)` | Group writes so dependent effects run once, after the batch. Nestable. |
| `untrack(fn)` | Read values without subscribing the current derivation to them. |

`opts` accepts `{ equals }` — a custom equality used to short-circuit
propagation (defaults to `Object.is`).

```ts
// Effect cleanup (e.g. clearing a timer) runs before each re-run and on dispose.
const dispose = effect(() => {
  const id = setInterval(tick, 1000);
  return () => clearInterval(id);
});
dispose();

// Batch: two writes, one effect run.
batch(() => { price.set(12); qty.set(5); });
```

## How to run

Requires **Node 22.6+** (uses native TypeScript execution and the built-in test
runner — no build step, no dependencies).

```bash
node examples/demo.ts   # run the worked "spreadsheet" example
npm run demo            # same thing
```

## How to test

```bash
npm test                # node --test test/
# or directly:
node --test test/reactive.test.ts
```

16 tests cover memoization, equality cutoffs, dynamic dependencies, batching,
`untrack`/`peek`, effect cleanup/disposal, and the glitch-free diamond case.

Optional static type check (needs `npm i` for the TypeScript compiler):

```bash
npm run typecheck
```

## The interesting technical bit

Each node carries a colour: **CLEAN**, **CHECK** ("a transitive source *might*
have changed — verify"), or **DIRTY** ("a direct source definitely changed —
recompute"). This is the colouring scheme from
[Reactively](https://github.com/modderme123/reactively)/SolidJS.

A write does **two things**:

1. **Mark stale (push, downstream).** Direct observers become `DIRTY`; everything
   further downstream becomes `CHECK`. Effects encountered are queued. Crucially,
   effects are only *queued* here — the flush happens **after** the writer has
   finished marking the whole graph. Flushing mid-propagation was the subtle bug
   this code is written to avoid: an effect would otherwise run while one branch
   of a diamond was still holding its old value.

2. **Update if necessary (pull, on read).** A `CHECK` node walks its sources; the
   moment a source recomputes to a genuinely new value it flips this node to
   `DIRTY`, and only then does it recompute. A `CHECK` node whose sources all come
   back unchanged stays cached without re-running `fn` — that's the equality
   cutoff that stops updates from rippling further than they need to.

Dependencies are tracked automatically: while a derivation runs it becomes the
"current observer", and every `.get()` links source ↔ observer. Because the
source set is rebuilt on each run, **conditional dependencies are exact** — a
computed that takes a different branch this run unsubscribes from the values it no
longer reads.

## License

MIT
