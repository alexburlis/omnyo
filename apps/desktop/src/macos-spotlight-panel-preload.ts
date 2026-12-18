import { ipcRenderer } from "electron";
import {
  OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
  OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_ACTION_CHANNEL,
  OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_PROCEED_CHANNEL,
} from "./macos-permission-guidance-ipc.js";

window.addEventListener("dragover", (event) => {
  event.preventDefault();
});

window.addEventListener("drop", (event) => {
  event.preventDefault();
});

function setupChoosePhase(): boolean {
  const proceedButton = document.querySelector<HTMLButtonElement>(
    'button[data-action="proceed"]',
  );

  if (!proceedButton) {
    return false;
  }

  const folderCheckboxes = [
    ...document.querySelectorAll<HTMLInputElement>(
      "input[data-folder-checkbox]",
    ),
  ];

  const groupCheckboxes = [
    ...document.querySelectorAll<HTMLInputElement>(
      "input[data-group-checkbox]",
    ),
  ];

  const syncGroupCheckbox = (groupId: string) => {
    const groupCheckbox = document.querySelector<HTMLInputElement>(
      `input[data-group-checkbox="${groupId}"]`,
    );

    if (!groupCheckbox) return;

    const members = folderCheckboxes.filter(
      (input) => input.dataset.group === groupId,
    );

    const checkedCount = members.filter((input) => input.checked).length;

    groupCheckbox.checked =
      members.length > 0 && checkedCount === members.length;
    groupCheckbox.indeterminate =
      checkedCount > 0 && checkedCount < members.length;
  };

  const syncProceedButton = () => {
    const count = folderCheckboxes.filter((input) => input.checked).length;

    proceedButton.disabled = count === 0;
    proceedButton.textContent =
      count === 1 ? "Exclude 1 folder" : `Exclude ${count} folders`;
  };

  for (const groupCheckbox of groupCheckboxes) {
    const groupId = groupCheckbox.dataset.groupCheckbox;

    if (!groupId) continue;

    syncGroupCheckbox(groupId);
    groupCheckbox.addEventListener("change", () => {
      for (const input of folderCheckboxes) {
        if (input.dataset.group === groupId) {
          input.checked = groupCheckbox.checked;
        }
      }

      syncGroupCheckbox(groupId);
      syncProceedButton();
    });
  }

  for (const folderCheckbox of folderCheckboxes) {
    folderCheckbox.addEventListener("change", () => {
      const groupId = folderCheckbox.dataset.group;

      if (groupId) syncGroupCheckbox(groupId);
      syncProceedButton();
    });
  }

  syncProceedButton();

  for (const toggleButton of document.querySelectorAll<HTMLButtonElement>(
    "button[data-toggle-group]",
  )) {
    toggleButton.addEventListener("click", () => {
      const groupId = toggleButton.dataset.toggleGroup;

      if (!groupId) return;

      const list = document.querySelector<HTMLElement>(
        `[data-group-folders="${groupId}"]`,
      );

      if (!list) return;

      const expanded = list.hasAttribute("hidden");

      if (expanded) {
        list.removeAttribute("hidden");
      } else {
        list.setAttribute("hidden", "");
      }

      toggleButton.setAttribute("aria-expanded", String(expanded));
      toggleButton.dataset.expanded = String(expanded);
    });
  }

  proceedButton.addEventListener("click", () => {
    const selectedPaths = folderCheckboxes
      .filter((input) => input.checked)
      .map((input) => input.dataset.folderPath)
      .filter((value): value is string => Boolean(value));

    if (selectedPaths.length === 0) return;

    proceedButton.disabled = true;
    ipcRenderer.send(
      OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_PROCEED_CHANNEL,
      selectedPaths,
    );
  });

  for (const skipButton of document.querySelectorAll<HTMLButtonElement>(
    'button[data-action="skip"]',
  )) {
    skipButton.addEventListener("click", () => {
      ipcRenderer.send(
        OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_ACTION_CHANNEL,
        "skip",
      );
    });
  }

  return true;
}

function setupDragPhase() {
  const dragTile = document.querySelector<HTMLElement>("[data-drag-app-tile]");

  dragTile?.addEventListener("dragstart", (event) => {
    event.preventDefault();
    ipcRenderer.send(OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL);
  });

  for (const action of ["done", "verify"] as const) {
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      `button[data-action="${action}"]`,
    )) {
      button.addEventListener("click", () => {
        ipcRenderer.send(
          OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_ACTION_CHANNEL,
          action,
        );
      });
    }
  }
}

window.addEventListener("DOMContentLoaded", () => {
  const isChoose = setupChoosePhase();

  if (!isChoose) {
    setupDragPhase();
  }

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      ipcRenderer.send(
        OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_ACTION_CHANNEL,
        isChoose ? "skip" : "done",
      );
    }
  });
});
