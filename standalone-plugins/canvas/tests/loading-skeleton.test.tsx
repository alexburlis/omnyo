import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { CanvasLoadingSkeleton } from "../components/loading-skeleton";
import { CanvasLoadStatus } from "../components/load-status";
import { CanvasOverview } from "../components/overview";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows anonymous board and note shapes during the permission wait", () => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ workspaceName: null })));
  const pending = new Promise<never>(() => {});

  const view = renderSlot(
    { component: CanvasOverview },
    {},
    {
      pluginId: "canvas",
      rpc: { "access.viewer": () => pending, "access.list": () => pending },
    },
  );

  expect(view.getAllByRole("status")).toHaveLength(1);
  expect(view.getByRole("status", { name: "Loading canvases" })).toBeTruthy();
  expect(view.container.querySelectorAll(".cnv-loading-board-frame")).toHaveLength(2);
  expect(view.container.querySelectorAll(".cnv-loading-note")).toHaveLength(4);
  expect(view.queryByRole("button")).toBeNull();
});

it("reserves the sidebar's icon, title and metadata rows", () => {
  const view = renderSlot(
    { component: () => <CanvasLoadingSkeleton label="canvases" variant="list" /> },
    {},
  );

  expect(view.getByRole("status", { name: "Loading canvases" })).toBeTruthy();
  expect(
    view.container.querySelectorAll(".cnv-loading-list [aria-hidden] > div > div"),
  ).toHaveLength(3);
});

it("keeps section skeletons in their own slot and makes load failures retryable", () => {
  const retry = vi.fn();

  const loading = renderSlot(
    { component: () => <CanvasLoadStatus label="Section" onRetry={retry} /> },
    {},
  );

  expect(loading.getByRole("status", { name: "Loading Section" })).toBeTruthy();
  expect(loading.container.querySelectorAll(".cnv-loading-note")).toHaveLength(2);
  loading.unmount();

  const failure = renderSlot(
    {
      component: () => (
        <CanvasLoadStatus
          label="Section"
          error="Request failed · Error ID sample"
          onRetry={retry}
        />
      ),
    },
    {},
  );

  expect(failure.getByRole("alert").textContent).toContain("Error ID sample");
  fireEvent.click(failure.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledOnce();
});

it.each(["form", "change", "card"] as const)(
  "keeps %s read placeholders anonymous and accessible",
  (variant) => {
    const view = renderSlot(
      { component: () => <CanvasLoadingSkeleton label="details" variant={variant} /> },
      {},
    );

    expect(view.getByRole("status", { name: "Loading details" })).toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
    expect(view.queryByRole("textbox")).toBeNull();
  },
);

it("places overview load failures in a dedicated card stack without a pill wrapper", async () => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ workspaceName: null })));

  const view = renderSlot(
    { component: CanvasOverview },
    {},
    {
      pluginId: "canvas",
      sidebarThreads: {
        projects: [
          {
            id: "load-card-project",
            name: "Project",
            isPersonal: false,
            href: "/compose",
            settingsHref: "/settings",
          },
        ],
      },
      rpc: {
        "access.viewer": () => ({ userId: "local-owner", role: "owner" }),
        "access.list": () => [],
        "project.get": () => {
          throw new Error("Project request failed");
        },
        "project.unseen": () => ({ sectionIds: [] }),
      },
    },
  );

  const error = await view.findByRole("alert");
  expect(error.classList.contains("cnv-load-card")).toBe(true);
  expect(error.closest(".cnv-project-load-cards")).not.toBeNull();
  expect(error.closest(".cnv-project-toast")).toBeNull();
  expect(view.queryByText("No project canvases yet.")).toBeNull();
});
