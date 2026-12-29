// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearMermaidHeightMemoryForTest,
  recallMermaidDiagramHeight,
  rememberMermaidDiagramHeight,
} from "./markdown-mermaid-render-cache";

afterEach(() => {
  clearMermaidHeightMemoryForTest();
  vi.restoreAllMocks();
});

describe("markdown-mermaid-render-cache height memory", () => {
  it("caps in-memory heights at 256 entries using LRU eviction", () => {
    for (let index = 0; index < 256; index += 1) {
      rememberMermaidDiagramHeight(
        `graph TD; A${index}-->B${index};`,
        400,
        120 + index,
      );
    }

    const getItemSpy = vi.spyOn(Storage.prototype, "getItem");

    expect(recallMermaidDiagramHeight("graph TD; A0-->B0;", 400)).toBe(120);
    expect(getItemSpy).not.toHaveBeenCalled();

    rememberMermaidDiagramHeight("graph TD; A256-->B256;", 400, 376);

    getItemSpy.mockClear();
    expect(recallMermaidDiagramHeight("graph TD; A0-->B0;", 400)).toBe(120);
    expect(getItemSpy).not.toHaveBeenCalled();

    expect(recallMermaidDiagramHeight("graph TD; A1-->B1;", 400)).toBe(121);
    expect(getItemSpy).toHaveBeenCalled();
  });
});
