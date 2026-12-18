import assert from "node:assert/strict";
import test from "node:test";
import { rankBetween, spreadRanks } from "../src/core/rank.ts";

test("a key sorts strictly between its neighbours", () => {
  const cases: Array<[string | null, string | null]> = [[null, null], [null, "i"], ["i", null], ["a", "b"], ["a", "a1"], ["az", "b"], ["0", "01"], ["zz", null]];
  for (const [before, after] of cases) {
    const key = rankBetween(before, after);
    if (before !== null) assert.ok(key > before, `${key} > ${before}`);
    if (after !== null) assert.ok(key < after, `${key} < ${after}`);
  }
});

test("repeated inserts at the same place keep working", () => {
  let low: string | null = "a";
  const high = "b";
  for (let index = 0; index < 200; index += 1) {
    const key = rankBetween(low, high);
    assert.ok(key > low! && key < high);
    low = key;
  }
  let first = null as string | null;
  for (let index = 0; index < 200; index += 1) {
    const key = rankBetween(null, first);
    if (first) assert.ok(key < first);
    first = key;
  }
});

test("spread keys are in order", () => {
  const keys = spreadRanks(50);
  assert.deepEqual([...keys].sort(), keys);
  assert.equal(new Set(keys).size, 50);
});
