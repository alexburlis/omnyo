import { ipcRenderer } from "electron";
import {
  OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL,
  OMNYO_DESKTOP_MACOS_GUIDANCE_REVEAL_IN_FINDER_CHANNEL,
  OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
} from "./macos-permission-guidance-ipc.js";

window.addEventListener("dragover", (event) => {
  event.preventDefault();
});

window.addEventListener("drop", (event) => {
  event.preventDefault();
});

window.addEventListener("DOMContentLoaded", () => {
  const dragTile = document.querySelector<HTMLElement>("[data-drag-app-tile]");

  dragTile?.addEventListener("dragstart", (event) => {
    event.preventDefault();
    ipcRenderer.send(OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL);
  });

  const revealButton = document.querySelector<HTMLButtonElement>(
    'button[data-action="reveal"]',
  );

  revealButton?.addEventListener("click", () => {
    ipcRenderer.send(OMNYO_DESKTOP_MACOS_GUIDANCE_REVEAL_IN_FINDER_CHANNEL);
  });

  document
    .querySelector('button[data-action="check"]')
    ?.addEventListener("click", () => {
      ipcRenderer.send(OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL, "check");
    });

  const dismissButton = document.querySelector<HTMLButtonElement>(
    'button[data-action="dismiss"]',
  );

  dismissButton?.addEventListener("click", () => {
    ipcRenderer.send(OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL);
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      ipcRenderer.send(OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL);
    }
  });
});
