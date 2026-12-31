// @vitest-environment jsdom

import {
  act,
  cleanup,
  render as renderBase,
  screen,
  waitFor,
  type RenderOptions,
} from "@testing-library/react";
import type { WorkspaceDiffTarget } from "@omnyo/domain";
import type { EnvironmentDiffFilesResponse } from "@omnyo/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  environmentDiffFilesQueryKeyPrefix,
  environmentFilePreviewQueryKeyPrefix,
  hostFilePreviewQueryKey,
} from "@/hooks/queries/query-keys";
import { PierreWorkerPoolGateContext } from "@/lib/pierre-worker-pool-gate";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  FilePreviewTabContent,
  GitDiffTabContent,
} from "./ThreadSecondaryPanelTabContent";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";

function render(ui: Parameters<typeof renderBase>[0], options?: RenderOptions) {
  const Inner = options?.wrapper;

  return renderBase(ui, {
    ...options,
    wrapper: ({ children }) => (
      <TooltipProvider>
        {Inner ? <Inner>{children}</Inner> : children}
      </TooltipProvider>
    ),
  });
}

vi.mock("@/lib/sdk", () => ({
  sdk: {
    environments: { diffFiles: vi.fn() },
  },
}));

vi.mock("@pierre/diffs/react", async () => {
  const React = await import("react");

  return {
    File: () => null,
    VirtualizerContext: React.createContext(undefined),
    useWorkerPool: () => null,
  };
});

const ENVIRONMENT_ID = "env-1";

const TARGET: WorkspaceDiffTarget = { type: "all", mergeBaseBranch: "main" };

const emptyDiff: EnvironmentDiffFilesResponse = {
  outcome: "available",
  files: [],
  truncated: false,
  shortstat: "",
  mergeBaseRef: null,
  initialPatches: [],
};

const PREVIEW_PATH = "src/index.ts";

const fetchMock = vi.fn(
  async () =>
    new Response("export const answer = 42;\n", {
      headers: { "content-type": "text/plain" },
    }),
);

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("GitDiffTabContent panel gating", () => {
  it("fetches the diff TOC only while the panel is open, and refetches once on reopen", async () => {
    vi.mocked(sdk.environments.diffFiles).mockResolvedValue(emptyDiff);
    const { queryClient, wrapper: Wrapper } = createQueryClientTestHarness();

    const renderTab = (isPanelOpen: boolean) => (
      <Wrapper>
        <GitDiffTabContent
          environmentId={ENVIRONMENT_ID}
          target={TARGET}
          isPanelOpen={isPanelOpen}
          gitDiffPresentation={{
            view: "unified",
            overflow: "scroll",
            showLineNumbers: true,
          }}
          fileFilter=""
        />
      </Wrapper>
    );

    const view = render(renderTab(false));
    expect(sdk.environments.diffFiles).not.toHaveBeenCalled();

    view.rerender(renderTab(true));
    await waitFor(() => {
      expect(sdk.environments.diffFiles).toHaveBeenCalledTimes(1);
    });

    view.rerender(renderTab(false));
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: environmentDiffFilesQueryKeyPrefix(ENVIRONMENT_ID),
      });
    });
    expect(sdk.environments.diffFiles).toHaveBeenCalledTimes(1);

    view.rerender(renderTab(true));
    await waitFor(() => {
      expect(sdk.environments.diffFiles).toHaveBeenCalledTimes(2);
    });
  });
});

describe("GitDiffTabContent truncated diff notice", () => {
  it("shows a compact status notice that keeps the full explanation", async () => {
    vi.mocked(sdk.environments.diffFiles).mockResolvedValue({
      ...emptyDiff,
      truncated: true,
      files: [
        {
          path: "src/index.ts",
          previousPath: null,
          changeKind: "modified",
          additions: 1,
          deletions: 0,
          binary: false,
          origin: "tracked",
          loadMode: "on_demand",
        },
      ],
    });
    const { wrapper: Wrapper } = createQueryClientTestHarness();

    render(
      <Wrapper>
        <GitDiffTabContent
          environmentId={ENVIRONMENT_ID}
          target={TARGET}
          isPanelOpen
          gitDiffPresentation={{
            view: "unified",
            overflow: "scroll",
            showLineNumbers: true,
          }}
          fileFilter=""
        />
      </Wrapper>,
    );

    const notice = (
      await screen.findByText("Showing the first 1 changed files")
    ).closest("section")!;

    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.getAttribute("data-notice-tone")).toBe("neutral");
    expect(notice.classList.contains("@container")).toBe(true);
    expect(notice.textContent).toContain("Showing the first 1 changed files");

    const explanation = screen.getByText(
      "There are more changes than this panel can list.",
    );

    expect(explanation.classList.contains("@max-[20rem]:sr-only")).toBe(true);
    expect(notice.getAttribute("title")).toBe(
      "Showing the first 1 changed files. There are more changes than this panel can list.",
    );
  });
});

describe("PDF preview lifetime", () => {
  function renderAttachment() {
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    const request = vi.fn();
    const terminate = vi.fn();
    const postMessage = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        postMessage = postMessage;
        terminate = terminate;
      },
    );
    fetchMock.mockResolvedValueOnce(
      new Response("%PDF-1.7\n%%EOF", {
        headers: { "content-type": "application/pdf" },
      }),
    );

    const tab = (isPanelOpen: boolean) => (
      <Wrapper>
        <PierreWorkerPoolGateContext.Provider
          value={{ request, ready: false, pool: undefined }}
        >
          <FilePreviewTabContent
            variant="attachment"
            isPanelOpen={isPanelOpen}
            name="report.pdf"
            path="files/report.pdf"
            projectId="proj-1"
          />
        </PierreWorkerPoolGateContext.Provider>
      </Wrapper>
    );

    const view = render(tab(true));

    return { view, tab, request, postMessage, terminate };
  }

  it("releases the worker even when closing only hides the retained panel", async () => {
    const { view, tab, postMessage, terminate } = renderAttachment();
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    view.rerender(tab(false));
    expect(terminate).toHaveBeenCalledTimes(1);
    view.rerender(tab(true));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
    view.unmount();
    expect(terminate).toHaveBeenCalledTimes(2);
  });
  it("does not start the code worker pool for PDF previews", async () => {
    const { postMessage, request } = renderAttachment();
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(request).not.toHaveBeenCalled();
  });
});

describe("WorkspaceFilePreviewTabContent panel gating", () => {
  it("does not refetch an invalidated preview while the panel is closed", async () => {
    const { queryClient, wrapper: Wrapper } = createQueryClientTestHarness();

    const renderTab = (isPanelOpen: boolean) => (
      <Wrapper>
        <FilePreviewTabContent
          variant="workspace"
          activePath={PREVIEW_PATH}
          environmentId={ENVIRONMENT_ID}
          isPanelOpen={isPanelOpen}
          lineRange={null}
          source={{ kind: "working-tree" }}
          statusLabel={null}
          threadId="thr-1"
        />
      </Wrapper>
    );

    const view = render(renderTab(true));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    view.rerender(renderTab(false));
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: environmentFilePreviewQueryKeyPrefix(ENVIRONMENT_ID),
      });
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    view.rerender(renderTab(true));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});

describe("HostScopedFilePreviewTabContent panel gating", () => {
  it("does not start or refetch a host read while the retained panel is closed", async () => {
    const { queryClient, wrapper: Wrapper } = createQueryClientTestHarness();

    const renderTab = (isPanelOpen: boolean) => (
      <Wrapper>
        <FilePreviewTabContent
          variant="host-scoped"
          activePath="/tmp/example.txt"
          hostId="host-1"
          isPanelOpen={isPanelOpen}
          lineRange={null}
        />
      </Wrapper>
    );

    const view = render(renderTab(false));
    expect(fetchMock).not.toHaveBeenCalled();

    view.rerender(renderTab(true));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    view.rerender(renderTab(false));
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: hostFilePreviewQueryKey("host-1", "/tmp/example.txt"),
      });
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    view.rerender(renderTab(true));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
