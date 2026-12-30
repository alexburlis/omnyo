import assert from "node:assert/strict";
import { test } from "node:test";
import { ANSWER_TEXT_MAX, answerText } from "../lib/questions.ts";

test("trims and caps reply text", () => {
  assert.equal(answerText("   "), null);
  assert.equal(answerText("  yes  "), "yes");
  assert.equal(answerText("x".repeat(ANSWER_TEXT_MAX + 10))?.length, ANSWER_TEXT_MAX);
});
