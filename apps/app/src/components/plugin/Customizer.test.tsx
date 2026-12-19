// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import type { ExperimentalProviderModelPickerProps } from "@omnyo/plugin-sdk";

vi.mock("@omnyo/plugin-sdk/app", async (original) => ({
  ...(await original<typeof import("@omnyo/plugin-sdk/app")>()),
  experimental_ProviderModelPicker: ({
    value,
    onChange,
  }: ExperimentalProviderModelPickerProps) => (
    <Popover>
      <PopoverTrigger>{value.model}</PopoverTrigger>
      <PopoverContent>
        <button
          type="button"
          onClick={() =>
            onChange({ ...value, providerId: "codex", model: "alternate" })
          }
        >
          Choose alternate
        </button>
      </PopoverContent>
    </Popover>
  ),
}));

vi.mock(
  "../../../../../standalone-plugins/self-improvement/screenshot",
  () => ({
    captureScreenshot: async () => "data:image/png;base64,SGk=",
  }),
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([false, true])(
  "keeps the Customizer draft and its model menu usable after Claude routing fails (edited: %s)",
  async (edited) => {
    const app = await loadPluginApp(
      () => import("../../../../../standalone-plugins/self-improvement/app"),
    );

    const overlay = app.appOverlays[0];
    const opener = app.sidebarFooterCards[0];

    if (!overlay || !opener) throw new Error("Missing Customizer");
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );

    const spawn = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("private diagnostic"), {
          code: "claude_profile_usage_unavailable",
          status: 503,
        }),
      )
      .mockResolvedValueOnce({ id: "created" });

    const upload = vi.fn(async () => ({
      type: "localImage" as const,
      path: "stored/capture.png",
      name: "capture.png",
      sizeBytes: 2,
    }));

    const action = renderSlot(opener, {});

    const slot = renderSlot(
      overlay,
      {},
      {
        rpc: {
          config: () => ({
            environmentId: "env1",
            providerId: "claude-code",
            model: "first",
            reasoningLevel: "medium",
          }),
          targets: () => [
            {
              id: "env1",
              projectId: "project1",
              name: "Workspace",
              path: "/workspace",
            },
          ],
          saveSnapshot: () => ({
            id: "snap_test",
            capturedAt: "2026-12-19T10:00:00.000Z",
          }),
        },
        sdk: {
          system: {
            experimental_recordTelemetryEvent: async () => ({ ok: true }),
          },
          projects: { attachments: { upload } },
          threads: { spawn },
        },
      },
    );

    const target = document.createElement("button");
    target.textContent = "Sample target";
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(
      new DOMRect(5, 6, 90, 32),
    );
    document.body.append(target);

    try {
      fireEvent.click(screen.getByRole("button", { name: "Customize Omnyo" }));
      fireEvent.click(target, { detail: 0 });
      const editor = await screen.findByLabelText("What should change?");
      fireEvent.change(editor, { target: { value: "Remove this" } });
      await screen.findByRole("button", { name: "first" });
      const submit = screen.getByRole("button", { name: "Send change" });
      fireEvent.click(submit);
      await waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("check Claude usage");
      expect(alert.textContent).toContain("choose another provider");
      expect(alert.textContent).not.toContain("private diagnostic");
      expect(editor).toHaveProperty("value", "Remove this");
      fireEvent.click(screen.getByRole("button", { name: "first" }));

      const alternate = await screen.findByRole("button", {
        name: "Choose alternate",
      });

      await waitFor(() =>
        expect(
          document.documentElement.hasAttribute(
            "data-self-improvement-picking",
          ),
        ).toBe(false),
      );
      expect(alternate.isConnected).toBe(true);
      fireEvent.click(alternate);
      fireEvent.keyDown(alternate, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.getByLabelText("What should change?")).toBe(editor);
      expect(screen.queryByRole("alert")).toBeNull();

      if (edited)
        fireEvent.change(editor, { target: { value: "Updated request" } });
      fireEvent.click(submit);
      await waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
      expect(spawn.mock.calls[1]?.[0]).toMatchObject({
        providerId: "codex",
        model: "alternate",
        input: edited
          ? expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining("Updated request"),
              }),
            ])
          : spawn.mock.calls[0]?.[0].input,
      });
      expect(upload).toHaveBeenCalledTimes(edited ? 2 : 1);
      expect(slot.navigateCalls).toContainEqual(
        expect.objectContaining({ threadId: "created" }),
      );
    } finally {
      target.remove();
      slot.unmount();
      action.unmount();
    }
  },
);
