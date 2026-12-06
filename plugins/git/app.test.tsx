// @vitest-environment jsdom
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ExperimentalThreadGit,
  ExperimentalThreadGitFile,
  ExperimentalThreadInspectorState,
} from "@omnyo/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@/components/ui/tooltip";

const app = await loadPluginApp(() => import("./app"));

afterEach(cleanup);

type ReadyGit = Extract<ExperimentalThreadGit, { status: "ready" }>;

function file(
  path: string,
  status: ExperimentalThreadGitFile["status"],
  insertions: number,
  deletions: number,
): ExperimentalThreadGitFile {
  return { path, status, insertions, deletions };
}

function readyGit(overrides: Partial<ReadyGit> = {}): ReadyGit {
  return {
    status: "ready",
    branch: "feature/x",
    defaultBranch: "main",
    workingTree: {
      fileCount: 3,
      insertions: 1219,
      deletions: 88,
      lineStatsComplete: true,
      files: [
        file("src/views/header.tsx", "M", 1200, 80),
        file("src/old.ts", "D", 0, 8),
        file("notes/todo.md", "??", 19, 0),
      ],
    },
    comparison: {
      baseBranch: "main",
      aheadCount: 1,
      behindCount: 0,
      commits: [
        {
          sha: "c".repeat(40),
          shortSha: "ccccccc",
          subject: "Wire the header",
          authorName: "Ada",
          authoredAt: 1,
        },
      ],
      changes: {
        fileCount: 1,
        insertions: 4,
        deletions: 0,
        lineStatsComplete: true,
        files: [file("src/committed.ts", "A", 4, 0)],
      },
    },
    pullRequest: null,
    pullRequestActions: null,
    commit: vi.fn(),
    openFile: vi.fn(),
    openDiffPanel: vi.fn(),
    ...overrides,
  };
}

function renderControl(
  threadGit: ExperimentalThreadGit | null,
  threadInspector?: ExperimentalThreadInspectorState,
  surface: "chip" | "tray" = "chip",
) {
  const customization = app.composerCustomizations[0]!;

  const Control =
    surface === "chip"
      ? customization.actions![0]!.component
      : customization.banners![0]!.component;

  return renderSlot(
    { component: TooltipProvider },
    {
      children: (
        <CompactViewportOverrideProvider isCompactViewport={surface === "tray"}>
          <Control />
        </CompactViewportOverrideProvider>
      ),
    },
    { threadGit, threadInspector },
  );
}

function openPopover(slot: ReturnType<typeof renderControl>) {
  fireEvent.click(slot.getByRole("button", { name: /\d+ files?/ }));
}

describe("Git changes", () => {
  it("registers a toolbar status chip and a small-screen tray for thread composers", () => {
    expect(app.threadHeaderActions).toEqual([]);
    expect(app.composerCustomizations).toMatchObject([
      {
        scopes: ["thread"],
        actions: [{ experimental_placement: "status" }],
        banners: [
          { chrome: "bare", experimental_placement: "adjacent-to-composer" },
        ],
      },
    ]);
  });

  it("shows only the chip on wide screens and only the tray on small ones", () => {
    const git = readyGit();

    const chip = renderControl(git);
    expect(chip.getByRole("button").textContent).toBe("3 files+1,219 −88");
    expect(chip.queryByRole("button", { name: "View changes" })).toBeNull();
    cleanup();

    const Chip = app.composerCustomizations[0]!.actions![0]!.component;

    const hiddenChip = renderSlot(
      { component: TooltipProvider },
      {
        children: (
          <CompactViewportOverrideProvider isCompactViewport>
            <Chip />
          </CompactViewportOverrideProvider>
        ),
      },
      { threadGit: git },
    );

    expect(hiddenChip.queryByRole("button")).toBeNull();
    cleanup();

    const Tray = app.composerCustomizations[0]!.banners![0]!.component;

    const hiddenTray = renderSlot(
      { component: TooltipProvider },
      {
        children: (
          <CompactViewportOverrideProvider isCompactViewport={false}>
            <Tray />
          </CompactViewportOverrideProvider>
        ),
      },
      { threadGit: git },
    );

    expect(hiddenTray.queryByRole("button")).toBeNull();
  });

  it("renders nothing when the thread has no git workspace", () => {
    const slot = renderControl(null);

    expect(slot.queryByRole("button")).toBeNull();
    expect(slot.queryByRole("status")).toBeNull();
  });

  it("waits for confirmed workspace changes before showing the tray", () => {
    const slot = renderControl({ status: "loading" });

    expect(slot.queryByRole("button")).toBeNull();
  });

  it("hides only while the inspector is open on Info", () => {
    const git = readyGit();
    const info = renderControl(git, { open: true, activeTab: "thread-info" });
    expect(info.queryByRole("button")).toBeNull();
    cleanup();

    const diff = renderControl(git, { open: true, activeTab: "git-diff" });
    expect(diff.getByRole("button", { name: /3 files/ })).toBeTruthy();
  });

  it("counts all uncommitted files and offers both direct actions", () => {
    const git = readyGit();
    const slot = renderControl(git, undefined, "tray");

    const trigger = slot.getByRole("button", { name: /3 files changed/ });
    expect(trigger.textContent).toBe("3 files changed+1,219 −88");

    fireEvent.click(slot.getByRole("button", { name: "View changes" }));
    expect(git.openDiffPanel).toHaveBeenCalledTimes(1);
    fireEvent.click(slot.getByRole("button", { name: "Ask chat to commit" }));
    expect(git.commit).toHaveBeenCalledTimes(1);
  });

  it("lists changes, new files, and committed work and opens each from its source", () => {
    const git = readyGit();
    const slot = renderControl(git);
    openPopover(slot);

    expect(slot.getByRole("button", { name: /^Changes/ })).toBeTruthy();
    expect(
      slot.queryByRole("button", { name: "New: notes/todo.md" }),
    ).toBeNull();

    fireEvent.click(
      slot.getByRole("button", { name: "Modified: src/views/header.tsx" }),
    );
    expect(git.openFile).toHaveBeenCalledWith({
      path: "src/views/header.tsx",
      source: "workingTree",
    });
    expect(slot.queryByRole("button", { name: /^Changes/ })).toBeNull();

    openPopover(slot);
    fireEvent.click(slot.getByRole("button", { name: /^New files/ }));
    fireEvent.click(slot.getByRole("button", { name: "New: notes/todo.md" }));
    expect(git.openFile).toHaveBeenLastCalledWith({
      path: "notes/todo.md",
      source: "workingTree",
    });

    openPopover(slot);
    fireEvent.click(
      slot.getByRole("button", { name: /^Committed.*1 commit ahead of main/ }),
    );
    expect(slot.getByText("Wire the header")).toBeTruthy();
    fireEvent.click(
      slot.getByRole("button", { name: "Added: src/committed.ts" }),
    );
    expect(git.openFile).toHaveBeenLastCalledWith({
      path: "src/committed.ts",
      source: "comparison",
    });
  });

  it("shows the merge base picker and opens the diff panel", () => {
    const git = readyGit();
    const slot = renderControl(git);
    openPopover(slot);

    expect(
      slot
        .getByTestId("omnyo-thread-merge-base-picker")
        .getAttribute("data-align"),
    ).toBe("end");

    fireEvent.click(slot.getByRole("button", { name: "Review all changes" }));
    expect(git.openDiffPanel).toHaveBeenCalledTimes(1);
  });

  it("offers more files through the diff panel when the host caps the list", () => {
    const git = readyGit({
      workingTree: {
        fileCount: 40,
        insertions: 10,
        deletions: 0,
        lineStatsComplete: true,
        files: [file("a.ts", "M", 10, 0)],
      },
    });

    const slot = renderControl(git);
    openPopover(slot);

    fireEvent.click(slot.getByRole("button", { name: "39 more files" }));
    expect(git.openDiffPanel).toHaveBeenCalledTimes(1);
  });

  it("hides for a clean branch without an open pull request", () => {
    const slot = renderControl(
      readyGit({
        workingTree: {
          fileCount: 0,
          insertions: 0,
          deletions: 0,
          lineStatsComplete: true,
          files: [],
        },
        comparison: {
          baseBranch: "main",
          aheadCount: 0,
          behindCount: 0,
          commits: [],
          changes: {
            fileCount: 0,
            insertions: 0,
            deletions: 0,
            lineStatsComplete: true,
            files: [],
          },
        },
        commit: null,
      }),
    );

    expect(slot.queryByRole("button")).toBeNull();
  });

  it("omits commit when the host cannot ask the thread to commit", () => {
    const slot = renderControl(readyGit({ commit: null }), undefined, "tray");
    expect(slot.getByRole("button", { name: "View changes" })).toBeTruthy();
    expect(
      slot.queryByRole("button", { name: "Ask chat to commit" }),
    ).toBeNull();
  });

  it("merges the pull request with the thread's merge method", () => {
    const merge = vi.fn();

    const git = readyGit({
      pullRequest: {
        experimental_autoMerge: false,
        experimental_inMergeQueue: false,
        experimental_checks: { state: "passing" },
        experimental_review: { state: "approved" },
        experimental_mergeability: { state: "mergeable" },
        number: 12,
        title: "Add the git header",
        url: "https://github.com/acme/app/pull/12",
        state: "open",
        attention: "ready_to_merge",
      },
      pullRequestActions: {
        isPending: false,
        mergeMethod: "squash",
        markReady: null,
        merge,
        convertToDraft: null,
      },
    });

    const tray = renderControl(git, undefined, "tray");

    expect(
      tray.getByRole("link", { name: "View PR #12" }).getAttribute("href"),
    ).toBe("https://github.com/acme/app/pull/12");
    expect(
      tray.queryByRole("button", { name: "Ask chat to commit" }),
    ).toBeNull();
    cleanup();

    const slot = renderControl(git);
    openPopover(slot);
    expect(slot.getByText("Ready to merge")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Squash" }));
    expect(merge).toHaveBeenCalledWith("squash");
  });

  it("keeps Mark ready and Convert to draft unlocked while merge is pending", () => {
    const markReady = vi.fn();

    const draftSlot = renderControl(
      readyGit({
        pullRequest: {
          experimental_autoMerge: false,
          experimental_inMergeQueue: false,
          experimental_checks: { state: "passing" },
          experimental_review: { state: "approved" },
          experimental_mergeability: { state: "mergeable" },
          number: 13,
          title: "Draft PR",
          url: "https://github.com/acme/app/pull/13",
          state: "draft",
          attention: "draft",
        },
        pullRequestActions: {
          isPending: true,
          mergeMethod: "squash",
          markReady,
          merge: null,
          convertToDraft: null,
        },
      }),
    );

    openPopover(draftSlot);

    const markReadyButton = draftSlot.getByRole("button", {
      name: "Mark ready",
    });

    expect(markReadyButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(markReadyButton);
    expect(markReady).toHaveBeenCalledTimes(1);
    cleanup();

    const merge = vi.fn();
    const convertToDraft = vi.fn();

    const openSlot = renderControl(
      readyGit({
        pullRequest: {
          experimental_autoMerge: false,
          experimental_inMergeQueue: false,
          experimental_checks: { state: "passing" },
          experimental_review: { state: "approved" },
          experimental_mergeability: { state: "mergeable" },
          number: 14,
          title: "Open PR",
          url: "https://github.com/acme/app/pull/14",
          state: "open",
          attention: "ready_to_merge",
        },
        pullRequestActions: {
          isPending: true,
          mergeMethod: "squash",
          markReady: null,
          merge,
          convertToDraft,
        },
      }),
    );

    openPopover(openSlot);
    expect(
      openSlot.getByRole("button", { name: "Squash" }).hasAttribute("disabled"),
    ).toBe(true);

    const moreButton = openSlot.getByRole("button", {
      name: "More pull request actions",
    });

    expect(moreButton.hasAttribute("disabled")).toBe(false);
  });
});
