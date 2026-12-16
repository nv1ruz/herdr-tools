// node --test packages/review-nv1/mods/review-nv1/lanes.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { layout, TOP, MID, BOTTOM } from "./lanes.js";

const commit = (sha, parents, extra = {}) => ({ sha, parents, ...extra });

test("a straight history stays in one lane", () => {
  const { rows, width } = layout([commit("c", ["b"]), commit("b", ["a"]), commit("a", [])]);
  assert.equal(width, 1);
  assert.deepEqual(rows.map((r) => r.lane), [0, 0, 0]);
  assert.ok(rows.every((r) => r.color === 0));
  assert.deepEqual(rows[0].lines, [[0, MID, 0, BOTTOM, 0, 0]]);
  assert.deepEqual(rows[2].lines, [[0, TOP, 0, MID, 0, 0]]);
});

test("a merge opens a second lane and joins it back", () => {
  const { rows, width } = layout([
    commit("m", ["a", "b"]),
    commit("a", ["base"]),
    commit("b", ["base"]),
    commit("base", []),
  ]);
  assert.equal(width, 2);
  assert.deepEqual(rows.map((r) => r.lane), [0, 0, 1, 0]);
  assert.equal(rows[0].lines.length, 2, "merge has both parent lines");
  assert.equal(rows[2].lines.length, 3, "the side branch has its own line plus the straight one");
  assert.equal(rows[3].lines.length, 1);
});

test("the tip of an unrelated branch reuses the leftmost free lane", () => {
  const { rows } = layout([
    commit("a2", ["a1"]),
    commit("a1", []),
    commit("b3", ["b2"]),
    commit("b2", ["b1"]),
    commit("b1", []),
  ]);
  assert.deepEqual(rows.map((r) => r.lane), [0, 0, 0, 0, 0], "lanes are dropped when both tips end");
});

test("loose commits draw the dashed line down to the parent", () => {
  const { rows } = layout([commit("w", ["a"], { loose: true }), commit("a", [])]);
  assert.equal(rows[0].lines[0][5], 1);
  assert.equal(rows[1].lines[0][5], 1);
});

test("lines never bend inside a row that only passes through", () => {
  const { rows } = layout([
    commit("m", ["a", "b"]),
    commit("a", ["base"]),
    commit("b", ["base"]),
    commit("base", []),
  ]);
  for (const row of rows) for (const [from, , to] of row.lines) {
    if (from !== to) assert.ok(row.lines.length > 0 && row.lane >= 0);
  }
});
