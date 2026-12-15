import { it, expect, vi } from "vitest";
import { PendingImageIndex } from "./image-reuse.js";

it("records local tool and submitted image lead once, including a late bridge signal", () => {
  const record = vi.fn();
  const index = new PendingImageIndex(record);
  index.staged("one", {
    path: "image.png",
    bytes: Buffer.alloc(70_000),
    ticket: "a".repeat(32),
    readyAtMs: 1000,
  });
  index.toolReady("one", 1090);
  expect(index.take("other", 1100)).toEqual([]);
  expect(index.take("one", 1100)).toHaveLength(1);
  index.toolReady("one", 1098);
  expect(index.take("one", 1150)).toEqual([]);
  expect(record.mock.calls.map(([sample]) => sample)).toEqual([
    { source: "tool", leadMs: 10 },
    { source: "attachment", leadMs: 100 },
    { source: "tool", leadMs: 2 },
  ]);
  index.staged("one", {
    path: "image.png",
    bytes: Buffer.alloc(70_000),
    ticket: "a".repeat(32),
    readyAtMs: 1000,
  });
  expect(index.take("one", 281000)).toEqual([]);
  expect(record).toHaveBeenCalledTimes(3);
});
