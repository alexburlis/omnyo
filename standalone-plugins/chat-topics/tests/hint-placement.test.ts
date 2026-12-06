import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { placeHint } from "../lib/hint-placement.ts";

const row = { left: 80, top: 200, bottom: 240, width: 260 };

describe("placeHint", () => {
  it("opens beside the sidebar when the window has room", () => {
    assert.deepEqual(placeHint(row, { right: 360, bottom: 900 }, 1400), {
      left: 368,
      top: 200,
      width: 320,
      side: "right",
    });
  });

  it("narrows to the room left beside the sidebar", () => {
    assert.equal(placeHint(row, { right: 360, bottom: 900 }, 620).width, 244);
  });

  it("falls back over the list when the sidebar fills the window", () => {
    assert.deepEqual(placeHint(row, { right: 360, bottom: 900 }, 400), {
      left: 80,
      top: 244,
      width: 260,
      side: "below",
    });
    assert.equal(placeHint(row, { right: 360, bottom: 300 }, 400).side, "above");
  });
});
