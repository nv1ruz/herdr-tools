// node --test packages/review-nv1/mods/review-nv1/diff.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { parsePatch, toSplit, wholeFileRows, wordMarks, markWords } from "./diff.js";

const PATCH = `diff --git a/a.txt b/a.txt
index 814f4a4..ddc897f 100644
--- a/a.txt
+++ b/a.txt
@@ -1,2 +1,3 @@ export function f
 one
-two
+TWO
+++ plus
`;

test("parsePatch numbers old and new lines and keeps hunk context", () => {
  const rows = parsePatch(PATCH);
  assert.deepEqual(rows, [
    { type: "hunk", text: "@@ export function f", oldLine: null, newLine: null },
    { type: "ctx", text: "one", oldLine: 1, newLine: 1 },
    { type: "del", text: "two", oldLine: 2, newLine: null },
    { type: "add", text: "TWO", oldLine: null, newLine: 2 },
    { type: "add", text: "++ plus", oldLine: null, newLine: 3 },
  ]);
});

test("parsePatch marks binary patches and ignores file headers after a hunk", () => {
  const rows = parsePatch("diff --git a/x b/x\n--- a/x\n+++ b/x\nBinary files a/x and b/x differ\n");
  assert.deepEqual(rows, [{ type: "meta", text: "Binary file — no text diff", oldLine: null, newLine: null }]);
});

test("parsePatch skips a second file header once the first hunk ended", () => {
  const rows = parsePatch(
    "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1 +1 @@\n-p\n+q\n",
  );
  assert.deepEqual(rows.map((r) => r.type), ["hunk", "del", "add", "hunk", "del", "add"]);
  assert.deepEqual(rows.filter((r) => r.type === "del").map((r) => r.text), ["x", "p"]);
});

test("toSplit pairs deletions and additions between context rows", () => {
  const rows = [
    { type: "hunk", text: "@@" },
    { type: "ctx", text: "keep", oldLine: 1, newLine: 1 },
    { type: "del", text: "d1", oldLine: 2, newLine: null },
    { type: "del", text: "d2", oldLine: 3, newLine: null },
    { type: "add", text: "a1", oldLine: null, newLine: 2 },
    { type: "ctx", text: "end", oldLine: 4, newLine: 3 },
  ];
  const split = toSplit(rows);
  assert.deepEqual(split.map((r) => r.type), ["wide", "same", "pair", "pair", "same"]);
  assert.equal(split[2].left.text, "d1");
  assert.equal(split[2].right.text, "a1");
  assert.equal(split[3].left.text, "d2");
  assert.equal(split[3].right, null);
});

test("wholeFileRows turns a file into numbered additions", () => {
  const rows = wholeFileRows("a\nb\n");
  assert.equal(rows[0].type, "hunk");
  assert.deepEqual(rows.slice(1), [
    { type: "add", text: "a", oldLine: null, newLine: 1 },
    { type: "add", text: "b", oldLine: null, newLine: 2 },
  ]);
});

test("wordMarks marks the changed tokens of a line", () => {
  const marks = wordMarks("const value = oldCall(a);", "const value = newCall(a);");
  assert.ok(Array.isArray(marks));
  const marked = marks.map(([s, e]) => "const value = oldCall(a);".slice(s, e));
  assert.deepEqual(marked, ["oldCall"]);
  assert.equal(wordMarks("same line", "same line"), null);
  assert.equal(wordMarks("totally different", "xyz qrs"), null);
});

test("markWords pairs deletions and additions of each run", () => {
  const rows = [
    { type: "hunk", text: "@@" },
    { type: "del", text: "let a = 1;" },
    { type: "add", text: "let a = 2;" },
    { type: "ctx", text: "keep" },
    { type: "del", text: "gone line" },
    { type: "add", text: "fresh line" },
  ];
  markWords(rows);
  assert.ok(Array.isArray(rows[1].marks));
  assert.ok(Array.isArray(rows[2].marks));
  assert.equal(rows[3].marks, undefined);
});
