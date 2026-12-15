// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  installTestPluginRuntime,
  loadPluginApp,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import type { ComponentProps } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AutomationDetailResponse,
  AutomationsOverviewResponse,
} from "./rpc-types.js";

const toastSpies = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastSpies,
}));

installTestPluginRuntime();

const app = await loadPluginApp(() => import("../app.js"));

afterEach(() => {
  cleanup();
  toastSpies.success.mockClear();
  toastSpies.error.mockClear();
});

function makeSummary(
  id: string,
  name: string,
  enabled = true,
): AutomationsOverviewResponse["automations"][number] {
  return {
    automation: {
      id,
      projectId: "proj_1",
      name,
      enabled,
      trigger: {
        triggerType: "schedule",
        cron: "0 9 * * *",
        timezone: "UTC",
      },
      execution: {
        mode: "agent",
        providerId: "claude",
        model: "claude-opus-5",
        reasoningLevel: "medium",
        permissionMode: "auto",
        environment: { type: "host", workspace: { type: "personal" } },
      },
      origin: "human",
      createdByThreadId: null,
      nextRunAt: enabled ? 1_800_000_000_000 : null,
      lastRunAt: null,
      runCount: 0,
      lastRunStatus: null,
      lastRunThreadId: null,
      lastError: null,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
    project: { id: "proj_1", name: "omnyo" },
  };
}

function makeDetail(id: string, name: string): AutomationDetailResponse {
  return {
    id,
    projectId: "proj_1",
    name,
    enabled: true,
    trigger: {
      triggerType: "schedule",
      cron: "0 9 * * *",
      timezone: "UTC",
    },
    execution: {
      mode: "agent",
      providerId: "claude",
      model: "claude-opus-5",
      reasoningLevel: "medium",
      permissionMode: "auto",
      prompt: "Original prompt body",
      environment: { type: "host", workspace: { type: "personal" } },
    },
    origin: "human",
    createdByThreadId: null,
    nextRunAt: 1_800_000_000_000,
    lastRunAt: null,
    runCount: 0,
    lastRunStatus: null,
    lastRunThreadId: null,
    lastError: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

const AutomationPanel = app.navPanels[0]!.component;

function AutomationPanelWithProviders(
  props: ComponentProps<typeof AutomationPanel>,
) {
  return (
    <TooltipProvider>
      <AutomationPanel {...props} />
    </TooltipProvider>
  );
}

describe("AutomationsPanel optimistic actions", () => {
  it("optimistically pauses an automation and rolls back on failure", async () => {
    let rejectPause: ((reason?: unknown) => void) | undefined;

    renderSlot(
      { component: AutomationPanelWithProviders },
      { subPath: "installed" },
      {
        rpc: {
          automations_overview: () => ({
            automations: [makeSummary("auto_opt_1", "Morning check", true)],
          }),
          automations_pause: () =>
            new Promise((_, reject) => {
              rejectPause = reject;
            }),
        },
      },
    );

    await screen.findByText("Morning check");

    const toggle = screen.getByRole("switch", {
      name: "Disable Morning check",
    });

    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle).toHaveProperty("disabled", false);

    await waitFor(() => expect(rejectPause).toBeTypeOf("function"));
    rejectPause?.(new Error("pause failed"));

    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "Disable Morning check" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(toastSpies.error).toHaveBeenCalledWith(
      "Failed to pause automation: pause failed",
    );
  });

  it("optimistically runs an automation from the overview row and rolls back on failure", async () => {
    let rejectRun: ((reason?: unknown) => void) | undefined;

    renderSlot(
      { component: AutomationPanelWithProviders },
      { subPath: "installed" },
      {
        rpc: {
          automations_overview: () => ({
            automations: [makeSummary("auto_opt_2", "Digest runner", true)],
          }),
          automations_run: () =>
            new Promise((_, reject) => {
              rejectRun = reject;
            }),
        },
      },
    );

    await screen.findByText("Digest runner");

    const actionsButton = screen.getByRole("button", {
      name: "Digest runner actions",
    });

    fireEvent.pointerDown(actionsButton);
    const runNowItem = await screen.findByRole("menuitem", { name: "Run now" });
    fireEvent.click(runNowItem);

    expect(actionsButton).toHaveProperty("disabled", false);
    expect(screen.queryByRole("menuitem", { name: "Run now" })).toBeNull();

    await waitFor(() => expect(rejectRun).toBeTypeOf("function"));
    rejectRun?.(new Error("runner offline"));

    await waitFor(() =>
      expect(toastSpies.error).toHaveBeenCalledWith(
        "Failed to run automation: runner offline",
      ),
    );
  });

  it("closes delete confirmation and removes row immediately, restoring on failure", async () => {
    let rejectDelete: ((reason?: unknown) => void) | undefined;

    renderSlot(
      { component: AutomationPanelWithProviders },
      { subPath: "installed" },
      {
        rpc: {
          automations_overview: () => ({
            automations: [makeSummary("auto_opt_3", "Cleanup job", true)],
          }),
          automations_delete: () =>
            new Promise((_, reject) => {
              rejectDelete = reject;
            }),
        },
      },
    );

    await screen.findByText("Cleanup job");

    const actionsButton = screen.getByRole("button", {
      name: "Cleanup job actions",
    });

    fireEvent.pointerDown(actionsButton);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Cleanup job")).toBeNull();

    await waitFor(() => expect(rejectDelete).toBeTypeOf("function"));
    rejectDelete?.(new Error("delete blocked"));

    await screen.findByText("Cleanup job");
    expect(toastSpies.error).toHaveBeenCalledWith(
      "Failed to delete automation: delete blocked",
    );
  });

  it("optimistically applies inline prompt updates and run-now in detail view, rolling back on failure", async () => {
    let rejectUpdate: ((reason?: unknown) => void) | undefined;
    let rejectRun: ((reason?: unknown) => void) | undefined;

    renderSlot(
      { component: AutomationPanelWithProviders },
      { subPath: "proj_1/auto_opt_4" },
      {
        rpc: {
          automations_get: () => makeDetail("auto_opt_4", "Detail audit"),
          automations_runs: () => ({ runs: [], nextCursor: null }),
          automations_update: () =>
            new Promise((_, reject) => {
              rejectUpdate = reject;
            }),
          automations_run: () =>
            new Promise((_, reject) => {
              rejectRun = reject;
            }),
        },
      },
    );

    await screen.findByText("Detail audit");

    const savedPrompt = await screen.findByRole("textbox", {
      name: "Saved prompt",
    });

    expect(savedPrompt.textContent).toBe("Original prompt body");

    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    await screen.findByText("Running…");
    await waitFor(() => expect(rejectRun).toBeTypeOf("function"));
    rejectRun?.(new Error("worker down"));

    await waitFor(() =>
      expect(toastSpies.error).toHaveBeenCalledWith(
        "Failed to run automation: worker down",
      ),
    );
    await waitFor(() => expect(screen.queryByText("Running…")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Edit prompt" }));

    const promptInput = await screen.findByRole("textbox", {
      name: "Automation prompt",
    });

    fireEvent.change(promptInput, {
      target: { value: "Updated optimistic prompt" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Prompt" }));

    const nextSaved = await screen.findByRole("textbox", {
      name: "Saved prompt",
    });

    expect(nextSaved.textContent).toBe("Updated optimistic prompt");
    expect(screen.queryByRole("button", { name: "Save Prompt" })).toBeNull();

    await waitFor(() => expect(rejectUpdate).toBeTypeOf("function"));
    rejectUpdate?.(new Error("save conflict"));

    await waitFor(() => {
      const rolledBack = screen.getByRole("textbox", {
        name: "Saved prompt",
      });

      expect(rolledBack.textContent).toBe("Original prompt body");
    });
    expect(toastSpies.error).toHaveBeenCalledWith(
      "Failed to update automation: save conflict",
    );
  });
});
