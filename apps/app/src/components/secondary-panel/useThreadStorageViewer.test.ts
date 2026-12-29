import { describe, expect, it } from "vitest";
import { shouldLoadThreadStorageFileList } from "./useThreadStorageViewer";

describe("shouldLoadThreadStorageFileList", () => {
  it("does not load the storage list on a plain thread open", () => {
    expect(
      shouldLoadThreadStorageFileList({
        hasThread: true,
        isSecondaryPanelOpen: false,
        secondaryTabs: [{ kind: "terminal" }, { kind: "host-file-preview" }],
      }),
    ).toBe(false);
  });

  it("does not load merely because the secondary panel is open on non-info tabs", () => {
    for (const activeTabKind of [
      undefined,
      null,
      "git-diff",
      "terminal",
      "browser",
      "new-tab",
      "workspace-file-preview",
      "host-file-preview",
      "plugin-panel",
    ] as const) {
      expect(
        shouldLoadThreadStorageFileList({
          hasThread: true,
          isSecondaryPanelOpen: true,
          activeTabKind,
          secondaryTabs: [],
        }),
      ).toBe(false);
    }
  });

  it("loads when the info tab hosting the storage section is active", () => {
    expect(
      shouldLoadThreadStorageFileList({
        hasThread: true,
        isSecondaryPanelOpen: true,
        activeTabKind: "thread-info",
        secondaryTabs: [],
      }),
    ).toBe(true);
  });

  it("loads while a storage tab exists so tab pruning keeps working", () => {
    expect(
      shouldLoadThreadStorageFileList({
        hasThread: true,
        isSecondaryPanelOpen: false,
        secondaryTabs: [{ kind: "thread-storage-file-preview" }],
      }),
    ).toBe(true);
  });

  it("never loads without a thread", () => {
    expect(
      shouldLoadThreadStorageFileList({
        hasThread: false,
        isSecondaryPanelOpen: true,
        secondaryTabs: [{ kind: "thread-storage-file-preview" }],
      }),
    ).toBe(false);
  });
});
