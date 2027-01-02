// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { PluginComposerScope } from "@omnyo/plugin-sdk/app";
import type {
  promptLibraryRpcContract,
  RecentPromptRow,
  SavedPromptRow,
  StarredPromptRow,
  SearchPromptsInput,
} from "./contract.js";

let pickerWidth = 728;

const originalScroll = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollIntoView",
);

class TestResizeObserver {
  constructor(private readonly callback: () => void) {}
  observe() {
    this.callback();
  }
  disconnect() {}
  unobserve() {}
}

beforeEach(() => {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: pickerWidth,
      bottom: 320,
      width: pickerWidth,
      height: 320,
      toJSON: () => ({}),
    }),
  );
});

const app = await loadPluginApp(() => import("./app"));

const popup = app.composerCustomizations[0]!.experimental_popups![0]!;

function draft(value: string) {
  return { text: value, mentions: [] };
}

function starredRow(id: string, value: string): StarredPromptRow {
  return {
    kind: "starred",
    id,
    prompt: draft(value),
    snippet: { text: value, highlights: [] },
    createdAt: 1,
    lastUsedAt: null,
  };
}

function recentRow(
  id: string,
  value: string,
  starredId: string | null = null,
): RecentPromptRow {
  return {
    kind: "recent",
    id,
    prompt: draft(value),
    snippet: { text: value, highlights: [] },
    createdAt: 1,
    projectId: "proj_a",
    projectName: "Alpha",
    threadId: "thr_1",
    starredId,
  };
}

function savedRow(id: string, title: string, value: string): SavedPromptRow {
  return {
    kind: "saved",
    id,
    title,
    prompt: draft(value),
    snippet: { text: value, highlights: [] },
    projectId: "proj_a",
    environmentId: null,
    starredId: null,
  };
}

function render(
  options: {
    scope?: PluginComposerScope;
    draft?: string;
    starred?: StarredPromptRow[];
    saved?: SavedPromptRow[];
    recent?: RecentPromptRow[];
  } = {},
) {
  const search = vi.fn(async (_input: SearchPromptsInput) => ({
    prompts: [
      ...(options.starred ?? [starredRow("prompt_1", "starred prompt")]),
      ...(options.saved ?? []),
      ...(options.recent ?? [recentRow("h1", "recent prompt")]),
    ],
  }));

  const star = vi.fn(async () => ({ id: "prompt_new" }));
  const unstar = vi.fn(async () => ({ unstarred: true }));
  const markUsed = vi.fn(() => null);

  const slot = renderSlot<object, typeof promptLibraryRpcContract>(
    popup,
    {},
    {
      pluginId: "prompt-library",
      context: { projectId: "proj_a", threadId: "thr_1" },
      composer: {
        scope: options.scope ?? { kind: "thread", threadId: "thr_1" },
        text: options.draft ?? "",
      },
      rpc: { search, star, unstar, markUsed, listStarred: () => [] },
    },
  );

  return { slot, search, star, unstar, markUsed };
}

function searchBox(slot: ReturnType<typeof renderSlot>) {
  return slot.getByRole("textbox", { name: "Search prompts" });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function previewButton(slot: ReturnType<typeof renderSlot>, name: string) {
  return within(slot.getByRole("region", { name: "Prompt preview" })).getByRole(
    "button",
    { name },
  );
}

afterEach(() => {
  cleanup();

  if (originalScroll)
    Object.defineProperty(Element.prototype, "scrollIntoView", originalScroll);
  else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  pickerWidth = 728;
  window.localStorage.clear();
});

describe("prompt library popup", () => {
  it("renders saved prompt rows under the Saved section with their title", async () => {
    const { slot } = render({
      saved: [savedRow("saved_1", "Release Checklist", "Check release build")],
    });

    const option = await slot.findByRole("option", {
      name: /Check release build/,
    });

    expect(option.textContent).toContain("Release Checklist");
    expect(slot.getByText("Saved")).toBeTruthy();
  });

  it("inserts the highlighted prompt and records use of a starred one", async () => {
    const { slot, markUsed } = render();
    await slot.findByRole("option", { name: /starred prompt/ });

    fireEvent.keyDown(searchBox(slot), { key: "Enter" });

    expect(slot.composer.draft.text).toBe("starred prompt");
    await waitFor(() =>
      expect(markUsed).toHaveBeenCalledWith({ id: "prompt_1" }),
    );
  });

  it.each(["", "Existing draft: "])(
    "preserves cross-project mentions and restores history attachments only into an empty draft (%s)",
    async (existing) => {
      const row = recentRow("rich", "Review @project:proj_b");
      row.projectId = "proj_b";

      const mention = {
        from: 7,
        to: 22,
        kind: "project" as const,
        projectId: "proj_b",
        label: "Beta",
      };

      const attachment = {
        type: "localFile" as const,
        path: ".omnyo/attachments/notes.txt",
        name: "notes.txt",
        sizeBytes: 42,
      };

      row.prompt = {
        text: row.prompt.text,
        mentions: [mention],
        attachments: [attachment],
      };
      const { slot } = render({ draft: existing, starred: [], recent: [row] });

      const choice = await slot.findByRole("button", {
        name: /Review @project:proj_b/,
      });

      fireEvent.click(choice);
      fireEvent.click(slot.getByRole("button", { name: "Insert" }));
      expect(slot.composer.draft.text).toBe(
        `${existing}Review @project:proj_b`,
      );
      expect(slot.composer.draft.mentions).toEqual([
        { ...mention, from: 7 + existing.length, to: 22 + existing.length },
      ]);
      expect(slot.composer.draft.attachments).toEqual(
        existing === "" ? [attachment] : [],
      );
    },
  );

  it("moves through starred and recent rows with the arrow keys", async () => {
    const { slot, markUsed } = render();
    await slot.findByText("recent prompt");

    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });
    fireEvent.keyDown(searchBox(slot), { key: "Enter" });

    expect(slot.composer.draft.text).toBe("recent prompt");
    expect(markUsed).not.toHaveBeenCalled();
  });

  it("searches as you type and remembers the scope per composer kind", async () => {
    const first = render();
    await first.slot.findByRole("option", { name: /starred prompt/ });
    expect(first.search).toHaveBeenLastCalledWith({
      query: "",
      scope: "global",
      projectId: "proj_a",
      threadId: "thr_1",
      composer: "follow-up",
    });

    fireEvent.keyDown(searchBox(first.slot), { key: "Tab" });
    await waitFor(() =>
      expect(first.search).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: "thread" }),
      ),
    );
    fireEvent.change(searchBox(first.slot), { target: { value: "deploy" } });
    await waitFor(() =>
      expect(first.search).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: "deploy", scope: "thread" }),
      ),
    );
    cleanup();

    const again = render();
    await again.slot.findByRole("option", { name: /starred prompt/ });
    expect(again.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: "thread" }),
    );
    cleanup();

    const newThread = render({
      scope: { kind: "new-thread", projectId: "proj_a" },
    });

    await newThread.slot.findByRole("option", { name: /starred prompt/ });
    expect(newThread.search).toHaveBeenLastCalledWith({
      query: "",
      scope: "global",
      projectId: "proj_a",
      threadId: null,
      composer: "new-thread",
    });
    expect(
      within(newThread.slot.getByRole("radiogroup", { name: "Search scope" }))
        .getAllByRole("radio")
        .map((radio) => radio.textContent),
    ).toEqual(["Project", "All"]);
  });

  it("recovers a stuck search in place and ignores its late response", async () => {
    vi.useFakeTimers();
    const { slot, search } = render();
    let resolveStale!: (value: Awaited<ReturnType<typeof search>>) => void;

    const stale = new Promise<Awaited<ReturnType<typeof search>>>((resolve) => {
      resolveStale = resolve;
    });

    search.mockImplementationOnce(() => stale);

    await advance(1);
    expect(slot.getByText("Loading prompts…")).toBeTruthy();
    await advance(5_000);
    expect(slot.getByRole("alert").textContent).toContain("timed out");
    fireEvent.click(slot.getByRole("button", { name: "Retry" }));
    await advance(1);
    expect(slot.getByRole("option", { name: /recent prompt/ })).toBeTruthy();
    expect(slot.queryByRole("alert")).toBeNull();

    await act(async () =>
      resolveStale({
        prompts: [recentRow("stale", "obsolete response")],
      }),
    );
    expect(slot.queryByText("obsolete response")).toBeNull();
    expect(slot.getByRole("option", { name: /recent prompt/ })).toBeTruthy();
    fireEvent.change(searchBox(slot), { target: { value: "another" } });
    await advance(61);
    fireEvent.change(searchBox(slot), { target: { value: "" } });
    await advance(1);
    expect(slot.queryByText("obsolete response")).toBeNull();
    expect(slot.getByRole("option", { name: /recent prompt/ })).toBeTruthy();
  });

  it("keeps results in place while a search is pending and marks only a slow one", async () => {
    vi.useFakeTimers();
    const { slot, search } = render();
    await advance(1);
    const before = slot.getAllByRole("option").map((row) => row.textContent);
    search.mockImplementationOnce(() => new Promise(() => {}));

    fireEvent.change(searchBox(slot), { target: { value: "recent" } });
    await advance(100);
    expect(slot.queryByRole("status")).toBeNull();
    expect(slot.queryByLabelText("Searching prompts")).toBeNull();
    expect(slot.getAllByRole("option").map((row) => row.textContent)).toEqual(
      before,
    );

    await advance(300);
    expect(slot.getByLabelText("Searching prompts")).toBeTruthy();
    expect(slot.getAllByRole("option").map((row) => row.textContent)).toEqual(
      before,
    );
  });

  it("retries a failed search without changing the query or losing loaded prompts", async () => {
    const { slot, search } = render();
    await slot.findByRole("option", { name: /recent prompt/ });
    search.mockRejectedValueOnce(new Error("Connection interrupted"));
    fireEvent.change(searchBox(slot), { target: { value: "recent" } });
    expect(await slot.findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringContaining("Connection interrupted"),
    );
    expect(slot.getByRole("option", { name: /recent prompt/ })).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(slot.queryByRole("alert")).toBeNull());
    await waitFor(() => expect(search).toHaveBeenCalledTimes(3));
    expect(search).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "recent", scope: "global" }),
    );
  });

  it("keeps saved stars visible when keyboard selection moves to another prompt", async () => {
    const { slot } = render({
      recent: [
        recentRow("h1", "saved history prompt", "prompt_2"),
        recentRow("h2", "ordinary history prompt"),
      ],
    });

    const saved = await slot.findByRole("option", { name: /starred prompt/ });
    const history = slot.getByRole("option", { name: /saved history prompt/ });
    const savedStar = within(saved).getByRole("button", { name: "Unstar" });
    const historyStar = within(history).getByRole("button", { name: "Unstar" });

    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });
    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });

    expect(saved.getAttribute("aria-selected")).toBe("false");
    expect(history.getAttribute("aria-selected")).toBe("false");

    for (const button of [savedStar, historyStar]) {
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(button.classList.contains("opacity-0")).toBe(false);
    }
  });

  it("stars and unstars prompts with Mod+S", async () => {
    const { slot, star, unstar } = render({
      recent: [
        recentRow("h1", "recent prompt"),
        recentRow("h2", "already starred", "prompt_2"),
      ],
    });

    await slot.findByText("recent prompt");

    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });
    fireEvent.keyDown(searchBox(slot), { key: "s", metaKey: true });
    await waitFor(() =>
      expect(star).toHaveBeenCalledWith({ prompt: draft("recent prompt") }),
    );

    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });
    fireEvent.keyDown(searchBox(slot), { key: "s", ctrlKey: true });
    await waitFor(() =>
      expect(unstar).toHaveBeenCalledWith({ id: "prompt_2" }),
    );
  });

  it("offers to star a non-empty draft that is not starred yet", async () => {
    const { slot, star } = render({ draft: "draft to keep" });
    await slot.findByText("Star current draft");

    fireEvent.keyDown(searchBox(slot), { key: "Enter" });

    await waitFor(() =>
      expect(star).toHaveBeenCalledWith({ prompt: draft("draft to keep") }),
    );
    expect(slot.composer.draft.text).toBe("draft to keep");
  });

  it("inserts into a non-empty draft instead of replacing it", async () => {
    const { slot } = render({ draft: "Before merging, " });
    await slot.findByText("recent prompt");

    fireEvent.click(slot.getByText("recent prompt"));
    expect(slot.composer.draft.text).toBe("Before merging, ");
    fireEvent.click(slot.getByRole("button", { name: "Insert" }));

    expect(slot.composer.draft.text).toBe("Before merging, recent prompt");
  });

  it("previews the highlighted prompt in full beside the list", async () => {
    const long = `${"Please start a worktree server. ".repeat(20)}\n\nThen share the link.`;
    const { slot } = render({ recent: [recentRow("h1", long)] });
    await slot.findByRole("option", { name: /starred prompt/ });
    const preview = slot.getByRole("region", { name: "Prompt preview" });
    expect(preview.textContent).toContain("starred prompt");

    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });

    await waitFor(() =>
      expect(
        slot.getByRole("region", { name: "Prompt preview" }).textContent,
      ).toContain("Then share the link."),
    );
    fireEvent.click(previewButton(slot, "Insert"));
    expect(slot.composer.draft.text).toBe(long);
  });

  it("keeps the preview selected while moving the mouse to its star action", async () => {
    const { slot, star } = render({
      recent: [
        recentRow("h1", "recent prompt"),
        recentRow("h2", "other prompt"),
      ],
    });

    await slot.findByText("recent prompt");
    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });
    fireEvent.mouseEnter(slot.getByRole("option", { name: /other prompt/ }));
    fireEvent.mouseMove(slot.getByRole("option", { name: /other prompt/ }));

    const preview = slot.getByRole("region", { name: "Prompt preview" });
    expect(preview.textContent).toContain("recent prompt");
    fireEvent.click(within(preview).getByRole("button", { name: "Star" }));
    await waitFor(() =>
      expect(star).toHaveBeenCalledWith({ prompt: draft("recent prompt") }),
    );
  });

  it("keeps the same recent prompt selected when starring changes row positions", async () => {
    const { slot, search } = render();
    await slot.findByText("recent prompt");
    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });
    search.mockResolvedValue({
      prompts: [
        starredRow("prompt_new", "recent prompt"),
        starredRow("prompt_1", "starred prompt"),
        recentRow("h1", "recent prompt", "prompt_new"),
      ],
    });
    fireEvent.click(previewButton(slot, "Star"));
    await waitFor(() => expect(slot.getAllByRole("option")).toHaveLength(3));
    expect(slot.getByRole("option", { selected: true }).textContent).toContain(
      "recent prompt",
    );
    expect(
      slot.getByRole("option", { selected: true }).textContent,
    ).not.toContain("Starred ");
    const preview = slot.getByRole("region", { name: "Prompt preview" });
    expect(preview.textContent).toContain("recent prompt");
    expect(
      within(preview)
        .getByRole("button", { name: "Starred" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("shows a search as one ranked list and keeps a prompt selected when it is unstarred", async () => {
    const { slot, search, unstar } = render();
    const listbox = await slot.findByRole("listbox", { name: "Prompts" });
    expect(await within(listbox).findByText("Recent")).toBeTruthy();
    search.mockResolvedValue({
      prompts: [
        recentRow("h2", "deploy later"),
        starredRow("prompt_1", "please deploy the docs"),
      ],
    });
    fireEvent.change(searchBox(slot), { target: { value: "deploy" } });
    await within(listbox).findByText("deploy later");
    expect(within(listbox).queryByText("Starred")).toBeNull();
    expect(within(listbox).queryByText("Recent")).toBeNull();

    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });
    search.mockResolvedValue({
      prompts: [
        recentRow("h2", "deploy later"),
        recentRow("h4", "please deploy the docs"),
      ],
    });
    fireEvent.keyDown(searchBox(slot), { key: "s", metaKey: true });
    await waitFor(() =>
      expect(unstar).toHaveBeenCalledWith({ id: "prompt_1" }),
    );
    await waitFor(() =>
      expect(previewButton(slot, "Star").getAttribute("aria-pressed")).toBe(
        "false",
      ),
    );
    expect(slot.getByRole("option", { selected: true }).textContent).toContain(
      "please deploy the docs",
    );
  });

  it("serializes star, cancel and star again through the assigned ID", async () => {
    const { slot, star, unstar, search } = render({ starred: [] });
    let resolveStar!: (value: { id: string }) => void;
    star.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStar = resolve;
        }),
    );
    await slot.findByRole("option", { name: /recent prompt/, selected: true });

    const toggle = () =>
      fireEvent.keyDown(searchBox(slot), { key: "s", metaKey: true });

    toggle();
    toggle();
    toggle();
    expect(star).toHaveBeenCalledTimes(1);
    expect(unstar).not.toHaveBeenCalled();
    resolveStar({ id: "actual" });
    await waitFor(() => expect(star).toHaveBeenCalledTimes(2));
    expect(unstar).toHaveBeenCalledWith({ id: "actual" });
    expect(unstar.mock.invocationCallOrder[0]).toBeLessThan(
      star.mock.invocationCallOrder[1]!,
    );
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2));
  });
  it("marks a pending star used under its assigned ID", async () => {
    const { slot, star, markUsed } = render({ starred: [] });
    let resolveStar!: (value: { id: string }) => void;
    star.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStar = resolve;
        }),
    );
    await slot.findByRole("option", { name: /recent prompt/, selected: true });
    fireEvent.keyDown(searchBox(slot), { key: "s", metaKey: true });
    fireEvent.keyDown(searchBox(slot), { key: "ArrowUp" });
    fireEvent.keyDown(searchBox(slot), { key: "Enter" });
    expect(markUsed).not.toHaveBeenCalled();
    resolveStar({ id: "actual" });
    await waitFor(() =>
      expect(markUsed).toHaveBeenCalledWith({ id: "actual" }),
    );
  });
  it("inserts only the visible preview after narrow keyboard navigation", async () => {
    pickerWidth = 390;
    const { slot } = render();
    fireEvent.click(await slot.findByText("recent prompt"));
    expect(searchBox(slot).hasAttribute("aria-controls")).toBe(false);
    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });
    expect(
      slot.getByRole("region", { name: "Prompt preview" }).textContent,
    ).toContain("recent prompt");
    fireEvent.keyDown(searchBox(slot), { key: "Enter" });
    expect(slot.composer.draft.text).toBe("recent prompt");
  });
  it("does not insert while composing or during a change of scope", async () => {
    const { slot, search } = render();
    await slot.findByText("recent prompt");
    fireEvent.keyDown(searchBox(slot), { key: "Enter", isComposing: true });
    expect(slot.composer.draft.text).toBe("");
    search.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.keyDown(searchBox(slot), { key: "Tab" });
    fireEvent.keyDown(searchBox(slot), { key: "Enter" });
    expect(slot.composer.draft.text).toBe("");
  });
  it("opens a preview on tap when there is no room for two panes", async () => {
    pickerWidth = 390;
    const { slot } = render();
    await slot.findByText("recent prompt");
    expect(slot.queryByRole("region", { name: "Prompt preview" })).toBeNull();

    fireEvent.click(slot.getByText("recent prompt"));

    const preview = await slot.findByRole("region", { name: "Prompt preview" });
    expect(slot.queryByRole("listbox", { name: "Prompts" })).toBeNull();
    expect(slot.composer.draft.text).toBe("");

    fireEvent.click(within(preview).getByRole("button", { name: "Back" }));
    expect(await slot.findByRole("listbox", { name: "Prompts" })).toBeTruthy();

    fireEvent.click(slot.getByText("recent prompt"));
    fireEvent.click(
      within(
        await slot.findByRole("region", { name: "Prompt preview" }),
      ).getByRole("button", { name: "Insert" }),
    );
    expect(slot.composer.draft.text).toBe("recent prompt");
  });

  it("renders saved project prompts, inserts them, and handles empty results", async () => {
    const { slot } = render({
      starred: [],
      saved: [savedRow("saved_1", "Release check", "Run pnpm release:check")],
      recent: [],
    });

    await slot.findAllByText("Release check");
    expect(slot.getByRole("region", { name: "Prompt preview" })).toBeTruthy();

    fireEvent.click(slot.getByRole("button", { name: "Insert" }));
    expect(slot.composer.draft.text).toBe("Run pnpm release:check");

    cleanup();

    const empty = render({ starred: [], saved: [], recent: [] });

    await empty.slot.findByText("No prompts found");
    expect(empty.slot.queryByRole("status")).toBeNull();
    expect(empty.slot.queryAllByRole("option")).toEqual([]);
  });

  it("stars and unstars optimistically before the RPC settles and rolls back on failure", async () => {
    let rejectStar!: (error: Error) => void;
    let rejectUnstar!: (error: Error) => void;

    const { slot, star, unstar } = render();

    await slot.findByText("recent prompt");
    star.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectStar = reject;
        }),
    );

    fireEvent.keyDown(searchBox(slot), { key: "ArrowDown" });
    const preview = slot.getByRole("region", { name: "Prompt preview" });
    fireEvent.click(within(preview).getByRole("button", { name: "Star" }));

    expect(previewButton(slot, "Starred").getAttribute("aria-pressed")).toBe(
      "true",
    );

    rejectStar(new Error("Could not star"));

    await waitFor(() => {
      expect(slot.getByRole("alert").textContent).toContain("Could not star");
      expect(previewButton(slot, "Star").getAttribute("aria-pressed")).toBe(
        "false",
      );
    });

    unstar.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectUnstar = reject;
        }),
    );

    fireEvent.keyDown(searchBox(slot), { key: "ArrowUp" });
    const starredOption = slot.getByRole("option", { name: /starred prompt/ });
    fireEvent.click(
      within(starredOption).getByRole("button", { name: "Unstar" }),
    );

    expect(slot.queryByRole("option", { name: /starred prompt/ })).toBeNull();

    rejectUnstar(new Error("Could not unstar"));

    await waitFor(() => {
      expect(slot.getByRole("alert").textContent).toContain("Could not unstar");
      expect(slot.getByRole("option", { name: /starred prompt/ })).toBeTruthy();
    });
  });
});
