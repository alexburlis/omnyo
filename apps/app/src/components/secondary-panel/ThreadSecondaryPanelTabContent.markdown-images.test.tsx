// @vitest-environment jsdom

import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilePreviewTabContent } from "./ThreadSecondaryPanelTabContent";
import type { FilePreview } from "@omnyo/client-core";

const projectPreviewQuery = vi.hoisted(() =>
  vi.fn<
    (_projectId: string, path: string) => ReturnType<typeof previewQuery>
  >(),
);

function markdownPreview(path: string, url = `/content/${path}`): FilePreview {
  return {
    kind: "text",
    content: [
      "![absolute](/workspace/generated.png)",
      "![relative](images/chart.png)",
      "![escape](../../outside.png)",
    ].join("\n\n"),
    mimeType: "text/markdown",
    name: path.split("/").at(-1),
    path,
    url,
  };
}

function previewQuery(path: string, url?: string) {
  return {
    data: markdownPreview(path, url),
    error: null,
    isFetching: false,
    isLoading: false,
    refetch: vi.fn(),
  };
}

vi.mock("@/hooks/queries/environment-queries", () => ({
  useEnvironment: () => ({
    data: { path: "/workspace", projectId: "proj_preview" },
  }),
  useEnvironmentDiffFiles: vi.fn(),
  useEnvironmentFilePreview: (_environmentId: string, path: string) =>
    previewQuery(path),
}));

vi.mock("@/hooks/queries/project-queries", () => ({
  useProjectFilePreview: projectPreviewQuery.mockImplementation(
    (_projectId, path) => previewQuery(path),
  ),
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  useThreadHostFilePreview: (
    _threadId: string,
    _environmentId: string,
    path: string,
  ) => previewQuery(path),
  useThreadStorageFilePreview: (_threadId: string, path: string) =>
    previewQuery(path),
}));

vi.mock("@/hooks/queries/host-file-preview-query", () => ({
  useHostFilePreview: (_hostId: string, path: string) =>
    previewQuery(
      path,
      "/api/v1/hosts/host_preview/files/workspace/docs/readme.md",
    ),
}));

afterEach(cleanup);

function imageSrc(name: string): string | null {
  return screen.getByRole("img", { name }).getAttribute("src");
}

it("renders project HTML through the selected host's file route", () => {
  projectPreviewQuery.mockReturnValueOnce({
    ...previewQuery("docs/report.html"),
    data: {
      kind: "text",
      content: "<!doctype html><h1>Report</h1>",
      mimeType: "text/html",
      path: "docs/report.html",
      url: "/content/docs/report.html",
    },
  });

  const view = render(
    <FilePreviewTabContent
      variant="project"
      activePath="docs/report.html"
      environmentId={null}
      hostId="host_preview"
      isPanelOpen
      lineRange={null}
      projectId="proj_preview"
      rootPath="/workspace"
    />,
    { wrapper: TooltipProvider },
  );

  expect(view.container.querySelector("iframe")?.getAttribute("src")).toBe(
    "/api/v1/projects/proj_preview/hosts/host_preview/files/docs/report.html",
  );
});

describe("secondary-panel Markdown image routing", () => {
  it("routes workspace images when the preview caller supplies no routing", () => {
    render(
      <FilePreviewTabContent
        variant="workspace"
        activePath="docs/readme.md"
        environmentId="env_preview"
        isPanelOpen
        lineRange={null}
        source={{ kind: "working-tree" }}
        statusLabel={null}
        threadId="thr_preview"
      />,
      { wrapper: TooltipProvider },
    );

    expect(imageSrc("absolute")).toBe(
      "/api/v1/threads/thr_preview/host-files/workspace/generated.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(imageSrc("relative")).toBe(
      "/api/v1/environments/env_preview/files/docs/images/chart.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(imageSrc("escape")).toBe("../../outside.png");
  });

  it("routes project images through the selected project source", () => {
    render(
      <FilePreviewTabContent
        variant="project"
        activePath="docs/readme.md"
        environmentId={null}
        hostId="host_preview"
        isPanelOpen
        lineRange={null}
        projectId="proj_preview"
        rootPath="/workspace"
      />,
      { wrapper: TooltipProvider },
    );

    expect(imageSrc("absolute")).toBe(
      "/api/v1/projects/proj_preview/hosts/host_preview/files/generated.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(imageSrc("relative")).toBe(
      "/api/v1/projects/proj_preview/hosts/host_preview/files/docs/images/chart.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(imageSrc("escape")).toBe("../../outside.png");
  });

  it("routes thread host-file images through the host content endpoint", () => {
    render(
      <FilePreviewTabContent
        variant="host"
        activePath="/workspace/docs/readme.md"
        copyPath="/workspace/docs/readme.md"
        environmentId="env_preview"
        isPanelOpen
        lineRange={null}
        threadId="thr_preview"
      />,
      { wrapper: TooltipProvider },
    );

    expect(imageSrc("absolute")).toBe(
      "/api/v1/threads/thr_preview/host-files/workspace/generated.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(imageSrc("relative")).toBe(
      "/api/v1/threads/thr_preview/host-files/workspace/docs/images/chart.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(imageSrc("escape")).toBe("../../outside.png");
  });

  it("confines host-scoped relative images to the previewed folder", () => {
    render(
      <FilePreviewTabContent
        variant="host-scoped"
        activePath="/workspace/docs/readme.md"
        hostId="host_preview"
        isPanelOpen
        lineRange={null}
      />,
      { wrapper: TooltipProvider },
    );

    expect(imageSrc("absolute")).toBe("/workspace/generated.png");
    expect(imageSrc("relative")).toBe(
      "/api/v1/hosts/host_preview/files/workspace/docs/images/chart.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(imageSrc("escape")).toBe("../../outside.png");
  });

  it("routes thread-storage images when the preview caller supplies no routing", () => {
    render(
      <FilePreviewTabContent
        variant="thread-storage"
        activePath="docs/readme.md"
        isPanelOpen
        lineRange={null}
        threadId="thr_preview"
      />,
      { wrapper: TooltipProvider },
    );

    expect(imageSrc("absolute")).toBe(
      "/api/v1/threads/thr_preview/host-files/workspace/generated.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(imageSrc("relative")).toBe(
      "/api/v1/threads/thr_preview/thread-storage/files/docs/images/chart.png?thumbnailWidth=640&thumbnailMode=fast",
    );
    expect(imageSrc("escape")).toBe("../../outside.png");
  });
});
