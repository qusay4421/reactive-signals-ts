/**
 * A tiny "spreadsheet" to see the reactive graph in action.
 * Run with: node examples/demo.ts
 */
import { signal, computed, effect, batch } from "../src/index.ts";

const price = signal(10);
const quantity = signal(2);
const taxRate = signal(0.13);

const subtotal = computed(() => price.get() * quantity.get());
const total = computed(() => subtotal.get() * (1 + taxRate.get()));

// This effect re-runs only when `total` actually changes.
effect(() => {
  console.log(`total = $${total.get().toFixed(2)}`);
});

console.log("-- raise quantity to 3 --");
quantity.set(3);

console.log("-- batch a price + tax change (one recompute) --");
batch(() => {
  price.set(12);
  taxRate.set(0.15);
});

console.log("-- set quantity to the same value (no recompute) --");
quantity.set(3);
