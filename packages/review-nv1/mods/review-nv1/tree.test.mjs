// node --test packages/review-nv1/mods/review-nv1/tree.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { buildFileTree } from "./tree.js";

const names = (nodes) => nodes.map((n) => (n.dir ? `${n.name}/[${names(n.children)}]` : `${n.name}#${n.index}`));

test("buildFileTree groups files by folder, folders first and sorted", () => {
  const files = [
    { path: "src/b.ts" },
    { path: "README.md" },
    { path: "src/a.ts" },
    { path: "src/lib/z.ts" },
  ];
  const tree = buildFileTree(files);
  assert.deepEqual(names(tree), [
    "src/[lib/[z.ts#3],a.ts#2,b.ts#0]",
    "README.md#1",
  ]);
});

test("buildFileTree keeps the index of each file in the original list", () => {
  const files = [{ path: "x/y.txt" }, { path: "x/a/b/c.txt" }];
  const tree = buildFileTree(files);
  const flat = [];
  const walk = (nodes) => { for (const n of nodes) n.dir ? walk(n.children) : flat.push([n.path, n.index]); };
  walk(tree);
  assert.deepEqual(flat.sort(), [["x/a/b/c.txt", 1], ["x/y.txt", 0]]);
});
