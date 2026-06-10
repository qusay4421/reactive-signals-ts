/**
 * Fine-grained reactive primitives: signals, computeds, and effects.
 *
 * The model is a directed graph of reactive nodes. Edges are discovered
 * automatically while a derivation runs: whenever a node's value is read
 * inside a running computed/effect, a source <-> observer link is created.
 *
 * Updates are **pull-based and glitch-free**. Writing a signal does not
 * eagerly recompute the graph; it only marks downstream nodes stale. Values
 * are recomputed lazily on read, and a node only recomputes when one of its
 * sources actually changed value (not merely "might have changed"). This is
 * the colouring scheme popularised by Reactively/Solid: nodes are CLEAN,
 * CHECK ("a transitive source changed, verify"), or DIRTY ("recompute me").
 *
 * The payoff is correctness on diamond dependencies: a node reachable by two
 * paths from the same signal recomputes exactly once, and never observes a
 * half-updated ("glitchy") intermediate state.
 */

// ---------------------------------------------------------------------------
// Node colouring
// ---------------------------------------------------------------------------

const CLEAN = 0;
const CHECK = 1;
const DIRTY = 2;
type State = typeof CLEAN | typeof CHECK | typeof DIRTY;

/** Sentinel for a computed/effect that has never produced a value. */
const UNINITIALIZED = Symbol("uninitialized");

export type EqualsFn<T> = (a: T, b: T) => boolean;
export interface Options<T> {
  /** Custom equality used to short-circuit propagation. Defaults to Object.is. */
  equals?: EqualsFn<T>;
}

// ---------------------------------------------------------------------------
// Module-global reactive context
// ---------------------------------------------------------------------------

/** The derivation currently executing, or null at the top level. */
let currentObserver: Derivation<unknown> | null = null;
/** Depth of nested batch() calls. Effects flush when this returns to 0. */
let batchDepth = 0;
/** Effects marked stale during the current batch, awaiting a flush. */
const pendingEffects: Effect[] = [];
/** Guards against re-entrant flushes. */
let flushing = false;

/**
 * The base of every reactive node. `sources` are the nodes this node read on
 * its last run; `observers` are the nodes that read this one.
 */
abstract class ReactiveNode {
  state: State = CLEAN;
  sources: ReactiveNode[] = [];
  observers: ReactiveNode[] = [];

  /** Recompute this node's value. Signals are leaves and never recompute. */
  abstract recompute(): void;
  /** Whether this node should be scheduled to run when it becomes stale. */
  isEffect = false;
}

/**
 * Record that `currentObserver` depends on `node`. Called from every read.
 * Deduplicated so a derivation that reads the same source twice (the common
 * diamond case) only links it once.
 */
function track(node: ReactiveNode): void {
  const observer = currentObserver as unknown as ReactiveNode | null;
  if (observer === null || observer === node) return;
  if (!observer.sources.includes(node)) {
    observer.sources.push(node);
    node.observers.push(observer);
  }
}

/** Detach a node from all of its current sources before it re-tracks. */
function unlinkSources(node: ReactiveNode): void {
  for (const source of node.sources) {
    const obs = source.observers;
    const i = obs.indexOf(node);
    if (i !== -1) obs[i] = obs[obs.length - 1], obs.pop();
  }
  node.sources.length = 0;
}

/**
 * Propagate staleness downstream. A node moving *off* CLEAN for the first time
 * notifies its observers with CHECK and, if it is an effect, schedules it.
 * Subsequent escalations (CHECK -> DIRTY) only bump the local state; observers
 * were already told to verify, so we never double-propagate.
 */
function markStale(node: ReactiveNode, state: State): void {
  if (node.state < state) {
    const wasClean = node.state === CLEAN;
    node.state = state;
    if (wasClean) {
      for (const observer of node.observers) markStale(observer, CHECK);
      if (node.isEffect) scheduleEffect(node as Effect);
    }
  }
}

/**
 * Bring a node up to date if needed. For a CHECK node we walk its sources:
 * the moment one of them recomputes to a new value it will have flipped us to
 * DIRTY (via markStale from recompute), at which point we recompute too.
 */
function updateIfNecessary(node: ReactiveNode): void {
  if (node.state === CLEAN) return;
  if (node.state === CHECK) {
    for (const source of node.sources) {
      updateIfNecessary(source);
      if ((node.state as State) === DIRTY) break;
    }
  }
  if (node.state === DIRTY) node.recompute();
  node.state = CLEAN;
}

// ---------------------------------------------------------------------------
// Effect scheduling
// ---------------------------------------------------------------------------

/**
 * Enqueue an effect to run. We only *mark* it here — flushing is driven by the
 * writer (Signal.set / batch) once it has finished marking the whole graph
 * stale. Flushing mid-propagation would let an effect observe a half-updated
 * graph. The `scheduled` flag dedupes effects touched by multiple writes.
 */
function scheduleEffect(effect: Effect): void {
  if (effect.disposed || effect.scheduled) return;
  effect.scheduled = true;
  pendingEffects.push(effect);
}

function flushEffects(): void {
  if (flushing) return;
  flushing = true;
  try {
    // Index-based loop: effects scheduled *during* a flush are picked up too.
    for (let i = 0; i < pendingEffects.length; i++) {
      const effect = pendingEffects[i];
      effect.scheduled = false;
      if (!effect.disposed) updateIfNecessary(effect);
    }
  } finally {
    pendingEffects.length = 0;
    flushing = false;
  }
}

// ---------------------------------------------------------------------------
// Signal: a writable leaf node
// ---------------------------------------------------------------------------

export class Signal<T> extends ReactiveNode {
  private value: T;
  private readonly equals: EqualsFn<T>;

  constructor(initial: T, options: Options<T> = {}) {
    super();
    this.value = initial;
    this.equals = options.equals ?? Object.is;
  }

  recompute(): void {
    /* leaf node: nothing to recompute */
  }

  /** Read the value and subscribe the current derivation to it. */
  get(): T {
    track(this);
    return this.value;
  }

  /** Read without subscribing — useful inside effects that should not re-run. */
  peek(): T {
    return this.value;
  }

  /** Write a new value; downstream nodes are marked stale if it changed. */
  set(next: T): T {
    if (!this.equals(this.value, next)) {
      this.value = next;
      for (const observer of this.observers) markStale(observer, DIRTY);
      if (batchDepth === 0) flushEffects();
    }
    return next;
  }

  /** Functional update: signal.update(n => n + 1). */
  update(fn: (prev: T) => T): T {
    return this.set(fn(this.value));
  }
}

// ---------------------------------------------------------------------------
// Derivation: shared machinery for computeds and effects
// ---------------------------------------------------------------------------

abstract class Derivation<T> extends ReactiveNode {
  protected fn: () => T;

  constructor(fn: () => T) {
    super();
    this.fn = fn;
    this.state = DIRTY; // never run yet
  }

  /** Run `fn` with dependency tracking, rebuilding this node's source set. */
  protected runTracked(): T {
    unlinkSources(this);
    const prev = currentObserver;
    currentObserver = this as unknown as Derivation<unknown>;
    try {
      return this.fn();
    } finally {
      currentObserver = prev;
    }
  }
}

// ---------------------------------------------------------------------------
// Computed: a lazily-evaluated, memoized derived value
// ---------------------------------------------------------------------------

export class Computed<T> extends Derivation<T> {
  private value: T | typeof UNINITIALIZED = UNINITIALIZED;
  private readonly equals: EqualsFn<T>;

  constructor(fn: () => T, options: Options<T> = {}) {
    super(fn);
    this.equals = options.equals ?? Object.is;
  }

  recompute(): void {
    const next = this.runTracked();
    const changed =
      this.value === UNINITIALIZED || !this.equals(this.value as T, next);
    this.value = next;
    if (changed) {
      // Observers were CHECK (or already DIRTY); confirm they must recompute.
      for (const observer of this.observers) markStale(observer, DIRTY);
    }
  }

  get(): T {
    track(this);
    updateIfNecessary(this);
    return this.value as T;
  }

  peek(): T {
    updateIfNecessary(this);
    return this.value as T;
  }
}

// ---------------------------------------------------------------------------
// Effect: an eagerly-scheduled side effect
// ---------------------------------------------------------------------------

export type Cleanup = () => void;
export type EffectFn = () => void | Cleanup;

export class Effect extends Derivation<void | Cleanup> {
  isEffect = true;
  disposed = false;
  scheduled = false;
  private cleanup: Cleanup | undefined;

  constructor(fn: EffectFn) {
    super(fn);
    // Run once synchronously to establish initial dependencies.
    updateIfNecessary(this);
  }

  recompute(): void {
    if (this.disposed) return;
    if (this.cleanup) {
      const c = this.cleanup;
      this.cleanup = undefined;
      c();
    }
    const result = this.runTracked();
    if (typeof result === "function") this.cleanup = result;
  }

  /** Tear down: run cleanup and detach from the graph permanently. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.cleanup) {
      this.cleanup();
      this.cleanup = undefined;
    }
    unlinkSources(this);
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Create a writable signal. */
export function signal<T>(initial: T, options?: Options<T>): Signal<T> {
  return new Signal(initial, options);
}

/** Create a lazily-memoized derived value. */
export function computed<T>(fn: () => T, options?: Options<T>): Computed<T> {
  return new Computed(fn, options);
}

/** Register a side effect. Returns a disposer. */
export function effect(fn: EffectFn): () => void {
  const e = new Effect(fn);
  return () => e.dispose();
}

/**
 * Group multiple writes so that effects run once, after the callback. Nestable.
 */
export function batch<T>(fn: () => T): T {
  batchDepth++;
  try {
    return fn();
  } finally {
    batchDepth--;
    if (batchDepth === 0) flushEffects();
  }
}

/** Run `fn` without subscribing the current derivation to anything it reads. */
export function untrack<T>(fn: () => T): T {
  const prev = currentObserver;
  currentObserver = null;
  try {
    return fn();
  } finally {
    currentObserver = prev;
  }
}
