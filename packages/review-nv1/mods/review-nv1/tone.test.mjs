// node --test packages/review-nv1/mods/review-nv1/tone.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { langOf, tonesFor, stylePieces } from "./tone.js";

test("langOf reads the extension", () => {
  assert.equal(langOf("src/app/auth.ts"), "c");
  assert.equal(langOf("README.md"), "plain");
  assert.equal(langOf("script.py"), "py");
});

test("tonesFor finds comments, strings, numbers and keywords", () => {
  const tones = tonesFor('const n = "hi" + 42; // done', "c");
  assert.deepEqual(tones, [
    { start: 0, end: 5, tone: "keyword" },
    { start: 10, end: 14, tone: "string" },
    { start: 17, end: 19, tone: "number" },
    { start: 21, end: 28, tone: "comment" },
  ]);
});

test("stylePieces splits at tone and mark boundaries", () => {
  const text = "const oldValue = 1;";
  const pieces = stylePieces(text, "c", [[6, 14]]);
  assert.deepEqual(pieces, [
    { text: "const", tone: "keyword", marked: false },
    { text: " ", tone: null, marked: false },
    { text: "oldValue", tone: null, marked: true },
    { text: " = ", tone: null, marked: false },
    { text: "1", tone: "number", marked: false },
    { text: ";", tone: null, marked: false },
  ]);
  assert.equal(stylePieces("plain words", "plain", null), null);
});
