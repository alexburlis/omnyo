// @vitest-environment jsdom
import { createDeferredPromise } from "@omnyo/test-helpers";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, it, vi, expect } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import {
  interfaceDetailAtom,
  interfaceOptionAtom,
} from "@/lib/interface-detail";
import { openPaneContentInSplit } from "@/lib/split-layout/openPaneContentInSplit";
import { UrlOpenRoutingProvider } from "@/lib/url-open-routing";
import { FolderPreview } from "@/components/secondary-panel/FolderPreview";
import { sdk } from "@/lib/sdk";
import { RouteNavigationProvider } from "./app-route-anchor";
import { MarkdownPreview } from "./markdown-preview";
import { buildMarkdownMessageLinkRouting } from "./markdown-link-routing";
import { MessageReferences } from "./message-reference-menu";

vi.mock("@/lib/split-layout/openPaneContentInSplit", () => ({
  openPaneContentInSplit: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  window.localStorage.clear();
});

function show(content: string, incrementalBlocks = true) {
  const store = createStore();
  const client = new QueryClient();
  const open = vi.fn(() => true);
  const beside = vi.fn();
  const file = vi.fn(() => true);

  const linkRouting = buildMarkdownMessageLinkRouting({
    threadId: "thr_parent",
    workspaceRootPath: "/workspace",
    onOpenLink: open,
    onOpenLocalFileLink: file,
  });

  const result = render(
    <Provider store={store}>
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/threads/thr_parent"]}>
            <RouteNavigationProvider>
              <UrlOpenRoutingProvider openInAppBrowser={beside}>
                <ThreadTitleMentionResourcesProvider
                  sectionNamesById={new Map()}
                  projectNamesById={new Map()}
                  threadById={
                    new Map([
                      [
                        "thr_child",
                        {
                          id: "thr_child",
                          projectId: "other",
                          title: "Release notes",
                          titleFallback: "",
                        },
                      ],
                    ])
                  }
                  repositoryByProjectId={
                    new Map([
                      ["here", "demo/client"],
                      ["other", "demo/server"],
                      ["one", "one/shared"],
                      ["two", "two/shared"],
                    ])
                  }
                >
                  <MessageReferences projectId="here">
                    <MarkdownPreview
                      content={content}
                      incrementalBlocks={incrementalBlocks}
                      threadMentions={{
                        mentions: [],
                        preserveSoftBreaks: false,
                      }}
                      linkRouting={linkRouting}
                    />
                  </MessageReferences>
                </ThreadTitleMentionResourcesProvider>
              </UrlOpenRoutingProvider>
            </RouteNavigationProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </CompactViewportOverrideProvider>
    </Provider>,
  );

  return { ...result, store, open, beside, file };
}

function refs(kind: string) {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-message-reference="' + kind + '"]',
    ),
  );
}

function middleClick(target: HTMLElement) {
  return fireEvent(
    target,
    new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
  );
}

describe("timeline references", () => {
  it.each([true, false])(
    "keeps the repo per row and folds only reference runs, incremental %s",
    (incremental) => {
      const { store } = show(
        [
          "| Repo | PR | Branch → Base | Summary |",
          "|---|---|---|---|",
          "| `server` | **`#47`** | `thr_2222222222/stable-prep` → `main` | Jan 2, 2027 · `a2bc1234` |",
          "| `one/tool` | `#47` | `origin/feature/fast-sync` → `2.0` | `#24, #22, #21, #17, #12` |",
          "| `shared` | `#13` | `renovate/tools` | 0 dirty |",
          "| `unknown` | `#50` | `codex/more` | 2027-02-29 |",
        ].join("\n"),
        incremental,
      );

      expect(refs("pr").map((element) => element.getAttribute("href"))).toEqual(
        [
          "https://github.com/demo/server/pull/47",
          ...[47, 24, 22, 21, 17, 12].map(
            (id) => "https://github.com/one/tool/pull/" + id,
          ),
          null,
          null,
        ],
      );
      const branch = refs("branch")[0]!;
      expect(branch.textContent).toBe("Stable prep");
      expect(branch.getAttribute("href")).toBe(
        "https://github.com/demo/server/tree/thr_2222222222/stable-prep",
      );
      expect(refs("branch")[2]?.getAttribute("href")).toBe(
        "https://github.com/one/tool/tree/feature/fast-sync",
      );
      expect(refs("branch")[3]?.getAttribute("href")).toBe(
        "https://github.com/one/tool/tree/2.0",
      );
      expect(refs("commit")[0]?.getAttribute("href")).toBe(
        "https://github.com/demo/server/commit/a2bc1234",
      );
      expect(refs("date")).toHaveLength(1);
      act(() => store.set(interfaceDetailAtom, "minimalist"));
      expect(refs("branch")[0]).toBe(branch);
      expect(refs("pr")).toHaveLength(6);
      fireEvent.click(
        screen.getByRole("button", { name: "Show 3 more references" }),
      );
      expect(refs("pr")).toHaveLength(9);
      fireEvent.click(
        screen.getByRole("button", { name: "Collapse references" }),
      );
      act(() => store.set(interfaceOptionAtom("referenceDetails"), true));
      expect(refs("pr")).toHaveLength(9);
      expect(refs("pr")[0]?.textContent).toBe("server#47");
    },
  );

  it("uses the current pane and preserves file lines, custom labels and thread targets", () => {
    const { open, beside, file, store } = show(
      "See @thread:thr_child#msg=7 and #83, other/repo#51, `codex/show-links`, `src/index.ts:24`, `docs/` and [release notes](https://github.com/demo/docs/pull/14).",
    );

    const pr = refs("pr")[0]!;
    expect(fireEvent.click(pr)).toBe(false);
    expect(open).toHaveBeenCalledWith({
      href: "https://github.com/demo/client/pull/83",
    });
    expect(middleClick(refs("pr")[1]!)).toBe(false);
    expect(middleClick(refs("branch")[0]!)).toBe(false);
    expect(beside.mock.calls).toEqual([
      ["https://github.com/other/repo/pull/51"],
      ["https://github.com/demo/client/tree/codex/show-links"],
    ]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(refs("pr")[2]?.textContent).toBe("release notes");
    const fileRef = refs("file")[0]!;
    expect(fileRef.textContent).toBe("src/index.ts:24");
    act(() => store.set(interfaceDetailAtom, "minimalist"));
    expect(fileRef.textContent).toBe("index.ts:24");
    expect(middleClick(fileRef)).toBe(false);
    expect(file).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/workspace/src/index.ts",
        lineRange: { startLineNumber: 24, endLineNumber: 24 },
      }),
      { viewer: "builtin" },
    );
    fireEvent.click(refs("folder")[0]!);
    expect(file).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "directory", path: "/workspace/docs" }),
    );
    expect(middleClick(refs("folder")[0]!)).toBe(false);
    expect(file).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "directory", path: "/workspace/docs" }),
      { viewer: "builtin" },
    );
    const thread = refs("thread")[0]!;
    expect(thread.textContent).toContain("Release notes");
    expect(middleClick(thread)).toBe(false);
    expect(openPaneContentInSplit).toHaveBeenCalledWith(
      expect.objectContaining({
        route: "/projects/other/threads/thr_child#msg=7",
        enabled: true,
      }),
    );
  });

  it("preserves authored anchors and resolves ordinary text inside a table", () => {
    const { container } = show(
      [
        "| Repo | PR | Branch | Worktree |",
        "|---|---|---|---|",
        "| [Server](https://github.com/team/server) | #24 | main | [thr_2222222222--new-build](file:///workspace/new-build) |",
        "| client | #47 | 2.0 | [thr_2222222222--outside-build](file:///outside/project) |",
        "",
        "[`README.md`](https://example.test/guide) and README.md. `src/components`",
      ].join("\n"),
    );

    expect(refs("pr").map((element) => element.getAttribute("href"))).toEqual([
      "https://github.com/team/server/pull/24",
      "https://github.com/demo/client/pull/47",
    ]);
    expect(refs("branch").map((element) => element.textContent)).toEqual([
      "Main",
      "2.0",
    ]);
    expect(refs("folder")[0]?.textContent).toBe("New build");
    expect(refs("folder")[1]?.textContent).toBe("Outside build");
    expect(refs("folder")[1]?.getAttribute("href")).toBeNull();
    expect(refs("repo")).toHaveLength(2);
    expect(refs("file")).toHaveLength(1);
    expect(container.querySelector("a a,a button,button a")).toBeNull();
  });

  it("does not send references from mixed reports to the chat repository", () => {
    show(
      [
        "Heads include #12 and `b1b2b3c4`.",
        "",
        "| Repo | PR |",
        "|---|---|",
        "| server | #47 |",
        "| unknown | #47 |",
        "",
        "#### `server` (`origin/main` = `900fff1`)",
        "",
        "- `feature/new-panel` and #12",
        "",
        "#### Other work",
        "",
        "Review #42 or team/repo#51.",
      ].join("\n"),
    );
    expect(refs("pr").map((element) => element.getAttribute("href"))).toEqual([
      null,
      "https://github.com/demo/server/pull/47",
      null,
      "https://github.com/demo/server/pull/12",
      null,
      "https://github.com/team/repo/pull/51",
    ]);
    expect(
      refs("branch").map((element) => element.getAttribute("href")),
    ).toEqual([
      "https://github.com/demo/server/tree/main",
      "https://github.com/demo/server/tree/feature/new-panel",
    ]);
    expect(
      refs("commit").map((element) => element.getAttribute("href")),
    ).toEqual([null, "https://github.com/demo/server/commit/900fff1"]);
  });

  it("loads folder entries only on demand and keeps navigation in the workspace", async () => {
    const pending = createDeferredPromise<{
      directory: string;
      parent: string;
      entries: { kind: "directory" | "file"; name: string; path: string }[];
    }>();

    const lookup = vi
      .spyOn(sdk.hosts, "directory")
      .mockReturnValue(pending.promise);

    const { file } = show("See `docs/`.");
    expect(lookup).not.toHaveBeenCalled();
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <FolderPreview
          hostId="here"
          path="/workspace/docs"
          rootPath="/workspace"
          onOpen={file}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("status").textContent).toContain("Loading folder");
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "here", path: "/workspace/docs" }),
    );
    pending.resolve({
      directory: "/workspace/docs",
      parent: "/workspace",
      entries: [
        { kind: "file", name: "guide.md", path: "/workspace/docs/guide.md" },
        { kind: "directory", name: "design", path: "/workspace/docs/design" },
        { kind: "directory", name: "elsewhere", path: "/elsewhere" },
      ],
    });
    const folder = await screen.findByRole("button", { name: "design" });
    expect(folder.dataset.readingRow).toBe("/workspace/docs/design");
    fireEvent.click(folder);
    fireEvent.click(screen.getByRole("button", { name: "guide.md" }));
    fireEvent.click(screen.getByRole("button", { name: "elsewhere" }));
    expect(file.mock.calls).toEqual([
      [
        expect.objectContaining({
          kind: "directory",
          path: "/workspace/docs/design",
        }),
        { viewer: "builtin" },
      ],
      [
        expect.objectContaining({
          kind: "file",
          path: "/workspace/docs/guide.md",
        }),
        { viewer: "builtin" },
      ],
    ]);
  });

  it("keeps only one hover menu and routes the exact action", async () => {
    const { beside } = show("Check `feature/small-panels` and #31.");
    const branch = refs("branch")[0]!;
    expect(screen.queryByRole("dialog")).toBeNull();

    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
      1024,
    );
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
      768,
    );

    for (const element of [branch, refs("pr")[0]!])
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
        new DOMRect(30, 200, 100, 24),
      );
    fireEvent.pointerEnter(branch, { pointerType: "mouse" });

    const menu = await screen.findByRole("dialog", {
      name: "Reference details",
    });

    expect(menu.textContent).toContain("feature/small-panels");
    fireEvent.pointerLeave(branch);
    fireEvent.pointerEnter(menu);
    fireEvent.click(screen.getByRole("button", { name: "Open beside" }));
    expect(beside).toHaveBeenCalledWith(
      "https://github.com/demo/client/tree/feature/small-panels",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    const pr = refs("pr")[0]!;
    fireEvent.keyDown(pr, { key: "ArrowDown" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Open" }),
      ),
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(pr);
  });

  it("keeps commands, fences, dates inside paths, invalid paths and authored link targets intact", () => {
    const { container } = show(
      [
        "`git show 82aaf12`, `1.52.0`, `../secret.ts`, [#13](https://example.test/other)",
        "",
        "```sh",
        "echo #23 && cat src/app.ts",
        "```",
        "",
        "`research/compact-2026-12-29` · [guide](file:///workspace/docs/guide.md)",
      ].join("\n"),
    );

    expect(refs("pr")).toHaveLength(0);
    expect(refs("date")).toHaveLength(0);
    expect(refs("branch")).toHaveLength(1);
    expect(refs("file")).toHaveLength(1);
    expect(refs("commit")).toHaveLength(0);
    expect(container.querySelector("a a")).toBeNull();
    expect(container.textContent).toContain("git show 82aaf12");
    expect(screen.getByRole("link", { name: "#13" }).getAttribute("href")).toBe(
      "https://example.test/other",
    );
  });

  it("batches repeated thread ids and replaces the temporary label when the title arrives", async () => {
    const id = "thr_2222222222";

    const pending =
      createDeferredPromise<
        { threadId: string; projectId: string; label: string }[]
      >();

    const lookup = vi
      .spyOn(sdk.threads, "resolveMentions")
      .mockReturnValue(pending.promise);

    show("@thread:" + id + " and `" + id + "`");
    await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
    expect(refs("thread").map((ref) => ref.textContent)).toEqual([
      "Chat",
      "Chat",
    ]);
    await act(async () =>
      pending.resolve([
        { threadId: id, projectId: "there", label: "Fix sidebar" },
      ]),
    );
    expect(screen.getAllByRole("link", { name: "Fix sidebar" })).toHaveLength(
      2,
    );
  });
});
