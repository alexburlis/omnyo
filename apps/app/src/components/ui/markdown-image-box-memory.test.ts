// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  recallMarkdownImageBox,
  rememberMarkdownImageBox,
  resetMarkdownImageBoxMemoryForTest,
  seedMarkdownImageBoxes,
} from "./markdown-image-box-memory";

afterEach(() => {
  resetMarkdownImageBoxMemoryForTest();
});

describe("markdown-image-box-memory", () => {
  it("normalizes thumbnail query parameters so fast previews share one entry", () => {
    rememberMarkdownImageBox(
      "/api/v1/projects/p1/attachments/content?path=shot.png&thumbnailWidth=640&thumbnailMode=fast",
      640,
      420,
    );

    expect(
      recallMarkdownImageBox(
        "/api/v1/projects/p1/attachments/content?path=shot.png",
      ),
    ).toEqual({ width: 640, height: 420 });
  });

  it("ignores empty URLs and non-positive dimensions", () => {
    rememberMarkdownImageBox("", 100, 100);
    rememberMarkdownImageBox("/img.png", 0, 100);
    rememberMarkdownImageBox("/img.png", 100, -10);

    expect(recallMarkdownImageBox("/img.png")).toBeNull();
  });

  it("seeds canonical dimensions into memory without writing localStorage", () => {
    seedMarkdownImageBoxes({
      "/api/v1/projects/p1/attachments/content?path=cold.png&thumbnailWidth=640&thumbnailMode=fast":
        { width: 640, height: 420 },
      "/bad.png": { width: 0, height: 10 },
    });

    expect(
      recallMarkdownImageBox(
        "/api/v1/projects/p1/attachments/content?path=cold.png",
      ),
    ).toEqual({ width: 640, height: 420 });
    expect(recallMarkdownImageBox("/bad.png")).toBeNull();
    expect(
      Object.keys(window.localStorage).filter((key) =>
        key.includes("markdown-image-boxes"),
      ),
    ).toHaveLength(0);
  });

  it("evicts the least recently recalled in-memory entry past 512 entries", () => {
    const entries: Record<string, { width: number; height: number }> = {};

    for (let index = 0; index < 512; index += 1) {
      entries[`/img-${index}.png`] = { width: 100 + index, height: 100 };
    }

    seedMarkdownImageBoxes(entries);

    expect(recallMarkdownImageBox("/img-0.png")).toEqual({
      width: 100,
      height: 100,
    });

    seedMarkdownImageBoxes({ "/img-512.png": { width: 612, height: 100 } });

    expect(recallMarkdownImageBox("/img-0.png")).toEqual({
      width: 100,
      height: 100,
    });
    expect(recallMarkdownImageBox("/img-1.png")).toBeNull();
    expect(recallMarkdownImageBox("/img-512.png")).toEqual({
      width: 612,
      height: 100,
    });
  });
});
