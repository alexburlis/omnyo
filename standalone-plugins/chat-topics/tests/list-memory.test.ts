import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openIntentFromClick } from "../lib/list-memory.ts";

function mouseClickEvent(overrides: Partial<Parameters<typeof openIntentFromClick>[0]> = {}) {
  return {
    button: 0,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...overrides,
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
