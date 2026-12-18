import assert from "node:assert/strict";
import { it } from "node:test";
import { replacesAge } from "../lib/inbox.ts";

it("shows a state mark in place of the age only while a row needs watching", () => {
  for (const mark of ["need", "failed", "blk", "run", "stop", "wait", "que"])
    assert.ok(replacesAge(mark), mark);

  for (const mark of [null, "idle", "done", "ready", "ext"])
    assert.equal(replacesAge(mark), false, String(mark));
});
