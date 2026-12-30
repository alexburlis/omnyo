// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadPluginApp,
  renderSlot,
  type CapturedPluginApp,
  type PluginRpcTestHandlers,
} from "@omnyo/plugin-sdk/testing/app";
import type { PluginSettingsSectionProps } from "@omnyo/plugin-sdk/app";
import type { rpcContract, SubmitBugReportInput } from "../src/contract.ts";

let captured: CapturedPluginApp;

beforeAll(async () => {
  captured = await loadPluginApp(() => import("../app.tsx"));
});

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    media: "",
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeDefaultHandlers(
  onSubmit?: (input: SubmitBugReportInput) => Promise<void> | void,
): PluginRpcTestHandlers<typeof rpcContract> {
  return {
    status: () => ({
      configured: true,
      disabledBySetting: false,
      source: "default",
      defaultEmail: "alex@example.com",
      includeAutoScreenshotByDefault: true,
      recentReports: [],
    }),
    submit: async (input) => {
      await onSubmit?.(input);

      return {
        status: "sent",
        reportId: input.eventId ?? "00000000000000000000000000000000",
        sentAt: "2026-12-04T15:10:00.000Z",
        attachmentCount: input.attachments.length,
      };
    },
    saveEmail: ({ email }) => ({ email }),
    clearHistory: () => ({ cleared: true }),
  };
}

describe("report-bug UI and optimistic submission", () => {
  it("keeps receipts visible while clearing, blocks repeats and recovers after failure", async () => {
    let reject!: (reason: Error) => void;

    const clearHistory = vi.fn(
      () =>
        new Promise<{ cleared: true }>((_, fail) => {
          reject = fail;
        }),
    );

    const rpc = makeDefaultHandlers();

    const slot = renderSlot<PluginSettingsSectionProps, typeof rpcContract>(
      captured.settingsSections[0]!,
      {},
      {
        rpc: {
          ...rpc,
          status: () => ({
            configured: true,
            disabledBySetting: false,
            source: "default",
            defaultEmail: "",
            includeAutoScreenshotByDefault: false,
            recentReports: [
              {
                id: "00000000000000000000000000000000",
                sentAt: "2026-12-04T15:10:00.000Z",
                view: "settings",
                routePattern: "/settings",
                screenshotCount: 0,
                summary: "Old report",
                status: "sent",
              },
            ],
          }),
          clearHistory,
        },
      },
    );

    const clear = await slot.findByRole("button", { name: "Clear history" });
    fireEvent.click(clear);
    fireEvent.click(clear);
    expect(clear.getAttribute("aria-busy")).toBe("true");
    expect(clearHistory).toHaveBeenCalledTimes(1);
    expect(slot.getByText("Old report")).toBeTruthy();
    await act(async () => reject(new Error("Offline")));
    expect(slot.getByRole("alert").textContent).toMatch(/Offline/);
    expect(slot.getByText("Old report")).toBeTruthy();
    expect(clear.hasAttribute("disabled")).toBe(false);
  });

  it("registers footer action, command, app overlay, and settings section", () => {
    expect(captured.experimentalSidebarFooterItems.map((item) => item.id)).toContain("report-bug");
    expect(captured.commandPaletteActions.map((cmd) => cmd.id)).toContain("open");
    expect(captured.appOverlays.map((slot) => slot.id)).toContain("dialog");
    expect(captured.settingsSections.map((slot) => slot.id)).toContain("recent-reports");
  });

  it("opens instantly on trigger, shows context & redacted view, and transitions optimistically to thank-you", async () => {
    let resolveSubmit: (() => void) | null = null;
    const submittedPayloads: SubmitBugReportInput[] = [];

    const overlay = captured.appOverlays[0]!;
    const footerItem = captured.experimentalSidebarFooterItems[0]!;

    renderSlot<Record<string, never>, typeof rpcContract>(
      overlay,
      {},
      {
        rpc: makeDefaultHandlers(
          (input) =>
            new Promise<void>((resolve) => {
              submittedPayloads.push(input);
              resolveSubmit = resolve;
            }),
        ),
        settings: {
          sentryDsn: "",
          defaultEmail: "alex@example.com",
          includeAutoScreenshotByDefault: true,
        },
        visibleContext: {
          view: "settings",
          projectId: null,
          threadId: null,
          panel: null,
        },
      },
    );

    await act(async () => {
      if (footerItem.kind === "action") {
        await footerItem.onActivate({ openPluginDetails: () => {} });
      }
    });

    const notes = await screen.findByLabelText(/What happened\?/i);
    expect(notes).toBeDefined();

    // Context accordion expands on click
    const contextToggle = screen.getByRole("button", {
      name: /settings ·/i,
    });

    expect(contextToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(contextToggle);
    expect(contextToggle.getAttribute("aria-expanded")).toBe("true");

    fireEvent.change(notes, {
      target: { value: "Sidebar toggle clipped on resize" },
    });

    const submitButton = screen.getByRole("button", { name: /Send report/i });
    fireEvent.click(submitButton);

    // Optimistic UI: Thank-you celebration appears immediately even before RPC resolves!
    expect(await screen.findByTestId("report-bug-thank-you")).toBeDefined();
    expect(screen.getByText(/Thanks for the report/i)).toBeDefined();
    expect(submittedPayloads).toHaveLength(1);
    expect(submittedPayloads[0]?.message).toBe("Sidebar toggle clipped on resize");

    // Resolve background RPC and wait for auto-close
    await act(async () => {
      resolveSubmit?.();
    });

    await waitFor(() => expect(screen.queryByTestId("report-bug-thank-you")).toBeNull(), {
      timeout: 3000,
    });
  });

  it("restores draft inline with error message if background send rejects while celebration is open", async () => {
    const overlay = captured.appOverlays[0]!;
    const footerItem = captured.experimentalSidebarFooterItems[0]!;

    renderSlot<Record<string, never>, typeof rpcContract>(
      overlay,
      {},
      {
        rpc: makeDefaultHandlers(async () => {
          throw new Error("Sentry HTTP 503");
        }),
        settings: {
          sentryDsn: "",
          defaultEmail: "",
          includeAutoScreenshotByDefault: false,
        },
      },
    );

    await act(async () => {
      if (footerItem.kind === "action") {
        await footerItem.onActivate({ openPluginDetails: () => {} });
      }
    });

    const notes = await screen.findByLabelText(/What happened\?/i);
    fireEvent.change(notes, {
      target: { value: "Preserved draft note on network error" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Send report/i }));

    // Restores form automatically with the error and preserved draft text
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Sentry HTTP 503");
    const restoredTextarea = screen.getByLabelText(/What happened\?/i);

    if (!(restoredTextarea instanceof HTMLTextAreaElement)) {
      throw new Error("Expected restored textarea.");
    }

    expect(restoredTextarea.value).toBe("Preserved draft note on network error");
  });

  it("shows disabled-by-setting state with Settings shortcut when sentryDsn is off", async () => {
    const overlay = captured.appOverlays[0]!;
    const footerItem = captured.experimentalSidebarFooterItems[0]!;

    const openPluginDetails = vi.fn();

    const disabledRpc: PluginRpcTestHandlers<typeof rpcContract> = {
      status: () => ({
        configured: false,
        disabledBySetting: true,
        source: "disabled",
        defaultEmail: "",
        includeAutoScreenshotByDefault: true,
        recentReports: [],
      }),
      submit: () => ({ status: "disabled", reason: "disabled-by-setting" }),
      saveEmail: ({ email }) => ({ email }),
      clearHistory: () => ({ cleared: true }),
    };

    renderSlot<Record<string, never>, typeof rpcContract>(
      overlay,
      {},
      {
        rpc: disabledRpc,
        settings: {
          sentryDsn: "off",
          defaultEmail: "",
          includeAutoScreenshotByDefault: true,
        },
      },
    );

    await act(async () => {
      if (footerItem.kind === "action") {
        await footerItem.onActivate({ openPluginDetails });
      }
    });

    expect(await screen.findByText(/Bug reporting is turned off/i)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /Open plugin settings/i }));
    expect(openPluginDetails).toHaveBeenCalledTimes(1);
  });

  it("hydrates KV-remembered email on first open and transitions cleanly when enabling redacted capture", async () => {
    const overlay = captured.appOverlays[0]!;
    const footerItem = captured.experimentalSidebarFooterItems[0]!;

    renderSlot<Record<string, never>, typeof rpcContract>(
      overlay,
      {},
      {
        rpc: {
          ...makeDefaultHandlers(),
          status: () => ({
            configured: true,
            disabledBySetting: false,
            source: "default",
            defaultEmail: "remembered@example.com",
            includeAutoScreenshotByDefault: false,
            recentReports: [],
          }),
        },
        settings: {
          sentryDsn: "",
          defaultEmail: "",
          includeAutoScreenshotByDefault: false,
        },
      },
    );

    await act(async () => {
      if (footerItem.kind === "action") {
        await footerItem.onActivate({ openPluginDetails: () => {} });
      }
    });

    const emailInput = await screen.findByLabelText(/Follow-up email/i);

    if (!(emailInput instanceof HTMLInputElement)) {
      throw new Error("Expected follow-up email input.");
    }

    expect(emailInput.value).toBe("remembered@example.com");

    const addRedacted = screen.getByRole("button", { name: /\+ Redacted view/i });
    fireEvent.click(addRedacted);

    await waitFor(() => {
      const hasPreviewOrRetry =
        screen.queryByText(/Capturing view/i) !== null ||
        screen.queryByRole("button", { name: /Preview redacted viewport screenshot/i }) !== null ||
        screen.queryByRole("button", { name: /Retry capture/i }) !== null;

      expect(hasPreviewOrRetry).toBe(true);
    });
  });
});
