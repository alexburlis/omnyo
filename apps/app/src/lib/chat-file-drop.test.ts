// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  chatFileDropSurfaceProps,
  clearFileDropHighlight,
  registerComposerFileDrop,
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

  it("keeps a nested composer lit while the outer chat surface sees its drag", () => {
    const chat = document.createElement("div");
    const footer = document.createElement("div");
    footer.className = "chat-prompt-box";
    const chatForm = document.createElement("form");
    chatForm.setAttribute("data-promptbox", "");
    footer.append(chatForm);
    const panel = document.createElement("div");
    const panelForm = document.createElement("form");
    panelForm.setAttribute("data-promptbox", "");
    panel.append(panelForm);
    chat.append(panel, footer);
    document.body.append(chat);

    const unregister = [
      registerComposerFileDrop(chatForm, () => {}),
      registerComposerFileDrop(panelForm, () => {}),
    ];

    const dragOverSurface = (surface: HTMLElement, target: HTMLElement) => {
      const event = {
        currentTarget: surface,
        target,
        defaultPrevented: false,
        dataTransfer: { types: ["Files"], dropEffect: "none" },
        preventDefault() {
          event.defaultPrevented = true;
        },
      };

      return event;
    };

    const event = dragOverSurface(panel, panelForm);
    chatFileDropSurfaceProps.onDragOver(event as never);
    event.currentTarget = chat;
    chatFileDropSurfaceProps.onDragOver(event as never);

    expect(panelForm.hasAttribute("data-file-drop-active")).toBe(true);
    expect(chatForm.hasAttribute("data-file-drop-active")).toBe(false);

    for (const stop of unregister) stop();
  });

  it("clears when files are dropped anywhere", () => {
    const rail = document.createElement("nav");
    document.body.append(rail);

    showFileDropHighlight(rail);
    window.dispatchEvent(new Event("drop"));
    expect(rail.hasAttribute("data-file-drop-active")).toBe(false);
  });
});
