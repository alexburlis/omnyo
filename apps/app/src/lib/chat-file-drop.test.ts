// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  clearFileDropHighlight,
  showFileDropHighlight,
} from "./chat-file-drop";

function dragOver(target: Element) {
  target.dispatchEvent(new Event("dragover", { bubbles: true }));
}

afterEach(() => {
  clearFileDropHighlight();
  document.body.replaceChildren();
});

describe("file drop highlight", () => {
  it("lights one target and clears it when the drag leaves its region", () => {
    const surface = document.createElement("div");
    const composer = document.createElement("form");
    const timeline = document.createElement("div");
    const rail = document.createElement("nav");
    surface.append(timeline, composer);
    document.body.append(surface, rail);

    showFileDropHighlight(composer, surface);
    dragOver(timeline);
    expect(composer.hasAttribute("data-file-drop-active")).toBe(true);

    showFileDropHighlight(rail);
    expect(composer.hasAttribute("data-file-drop-active")).toBe(false);
    expect(rail.hasAttribute("data-file-drop-active")).toBe(true);

    dragOver(timeline);
    expect(rail.hasAttribute("data-file-drop-active")).toBe(false);
  });

  it("clears when files are dropped anywhere", () => {
    const rail = document.createElement("nav");
    document.body.append(rail);

    showFileDropHighlight(rail);
    window.dispatchEvent(new Event("drop"));
    expect(rail.hasAttribute("data-file-drop-active")).toBe(false);
  });
});
