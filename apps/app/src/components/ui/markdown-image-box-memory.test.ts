// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  recallMarkdownImageBox,
  rememberMarkdownImageBox,
  resetMarkdownImageBoxMemoryForTest,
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
});
