Built a small fine-grained reactivity library in TypeScript from scratch — signals, computeds, and effects — the same model that powers SolidJS and Preact Signals, but written so the algorithm is actually visible.

The interesting part is staying glitch-free on diamond dependencies: each node is coloured CLEAN / CHECK / DIRTY, a write only marks the graph stale (it doesn't eagerly recompute), and values are pulled lazily on read so a node reachable by two paths from the same source recomputes exactly once — never on a half-updated value. The subtle bug to avoid: effects must be flushed *after* the whole graph is marked, not mid-propagation.

Zero dependencies, 16 tests via Node's built-in test runner.

https://github.com/qusay4421/reactive-signals-ts
