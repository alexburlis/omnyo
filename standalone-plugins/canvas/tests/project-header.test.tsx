import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderSlot, type PluginRpcTestHandlers } from "@omnyo/plugin-sdk/testing/app";
import type { CanvasRpcContract } from "../contract.ts";
import { ProjectCanvasHeader } from "../components/project-header.tsx";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { team } from "./caller.ts";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ workspaceName: "Northwind Studio", members: team })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Header({ compact }: { compact: boolean }) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={compact}>
      <ProjectCanvasHeader subPath="proj_header/s/sec_live" />
    </CompactViewportOverrideProvider>
  );
}

function render(compact: boolean, level: "owner" | "edit" | "view" = "owner") {
  const actions: string[] = [];

  const listen = (event: Event) => {
    if (event instanceof CustomEvent) actions.push(String(event.detail?.action));
  };

  window.addEventListener("canvas-project-action", listen);

  type HeaderContract = Pick<CanvasRpcContract, "project.info" | "access.viewer" | "access.get">;

  const rpc: PluginRpcTestHandlers<HeaderContract> = {
    "project.info": () => ({ name: "Acme" }),
    "access.viewer": () =>
      level === "owner"
        ? { userId: "local-owner", role: "owner" }
        : { userId: "u_priya", role: "member" },
    "access.get": () => ({
      projectId: "proj_header",
      ownerUserId: "local-owner",
      ownerName: "Riley Chen",
      visibility: level === "owner" ? "private" : "team",
      teamLevel: level === "view" ? "view" : "edit",
      people: [],
      peopleCount: level === "owner" ? 1 : 3,
      level,
      roster: level === "owner" ? team : null,
    }),
  };

  const view = renderSlot<{ compact: boolean }, HeaderContract>(
    { component: Header },
    { compact },
    { pluginId: "canvas", rpc },
  );

  return { view, actions, stop: () => window.removeEventListener("canvas-project-action", listen) };
}

it.each([
  [
    true,
    ["Audience: only you", "Contents", "Project changes", "Sources"],
    ["jump", "contents", "changes", "sources"],
  ],
  [
    false,
    [
      "Audience: only you",
      "Contents",
      "Save view",
      "Project changes",
      "Sources",
      "Full screen",
      "Share Acme",
    ],
    ["jump", "contents", "save", "changes", "sources", "fullscreen"],
  ],
])(
  "keeps the owner's header actions in keyboard order when compact is %s",
  async (compact, names, dispatched) => {
    const test = render(compact);

    try {
      const toolbar = test.view.getByRole("toolbar", { name: "Canvas tools" });
      expect(toolbar.dataset.compact).toBe(String(compact));
      await waitFor(() =>
        expect(
          within(toolbar)
            .getAllByRole("button")
            .slice(2)
            .map((button) => button.getAttribute("aria-label")),
        ).toEqual(names),
      );
      const buttons = within(toolbar).getAllByRole("button");
      expect(buttons[0]?.getAttribute("aria-label")).toBe("Canvas overview");
      expect(buttons[1]?.getAttribute("aria-label")).toBe("Acme canvas. Jump to a section or view");

      for (const button of buttons) {
        expect(button.hasAttribute("disabled")).toBe(false);
        expect(button.tabIndex).toBe(0);

        if (
          button.getAttribute("aria-label")?.startsWith("Audience:") ||
          button.getAttribute("aria-label") === "Share Acme"
        )
          continue;
        fireEvent.click(button);
      }

      expect(test.actions).toEqual(dispatched);
      expect(test.view.navigateCalls).toContainEqual({ method: "toPluginPanel", path: "p" });
    } finally {
      test.stop();
    }
  },
);

it.each([true, false])(
  "hides Save view, Sources and Share for a viewer when compact is %s",
  async (compact) => {
    const test = render(compact, "view");

    try {
      const toolbar = test.view.getByRole("toolbar", { name: "Canvas tools" });
      await within(toolbar).findByRole("button", {
        name: "Audience: everyone in Northwind Studio",
      });
      expect(within(toolbar).queryByRole("button", { name: "Save view" })).toBeNull();
      expect(within(toolbar).queryByRole("button", { name: "Sources" })).toBeNull();
      expect(within(toolbar).queryByRole("button", { name: "Share Acme" })).toBeNull();
      expect(within(toolbar).getByRole("button", { name: "Contents" })).toBeTruthy();
    } finally {
      test.stop();
    }
  },
);

it("allows an editor to save a view without exposing the owner's Share action", async () => {
  const test = render(false, "edit");

  try {
    const toolbar = test.view.getByRole("toolbar", { name: "Canvas tools" });
    await within(toolbar).findByRole("button", { name: "Audience: everyone in Northwind Studio" });
    expect(within(toolbar).getByRole("button", { name: "Save view" })).toBeTruthy();
    expect(within(toolbar).queryByRole("button", { name: "Share Acme" })).toBeNull();
  } finally {
    test.stop();
  }
});
