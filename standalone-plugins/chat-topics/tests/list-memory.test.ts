import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openIntentFromClick } from "../lib/list-memory.ts";

function mouseClickEvent(
  overrides: {
    button?: number;
    shiftKey?: boolean;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
  } = {},
) {
  return {
    button: overrides.button ?? 0,
    shiftKey: overrides.shiftKey ?? false,
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    altKey: overrides.altKey ?? false,
  };
}

describe("openIntentFromClick", () => {
  it("maps click modifiers to app open intents", () => {
    assert.equal(openIntentFromClick(mouseClickEvent()), "here");
    assert.equal(openIntentFromClick(mouseClickEvent({ altKey: true })), "here");
    assert.equal(openIntentFromClick(mouseClickEvent({ metaKey: true })), "beside");
    assert.equal(openIntentFromClick(mouseClickEvent({ ctrlKey: true })), "beside");
    assert.equal(openIntentFromClick(mouseClickEvent({ shiftKey: true })), null);
    assert.equal(openIntentFromClick(mouseClickEvent({ button: 2 })), null);
  });
});
