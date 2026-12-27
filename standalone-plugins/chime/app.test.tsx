// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { resetAudioPlaybackForTests } from "./client-audio";
import { DEFAULT_CONFIG, SOUND_IDS } from "./domain";
import { createMockAudioContextClass, MockAudioContext } from "./mock-audio-context";

async function previewSettings() {
  const app = await loadPluginApp(() => import("./app"));
  const slot = renderSlot(
    app.settingsSections[0]!,
    {},
    {
      pluginId: "chime-local",
      rpc: {
        getConfig: () => ({
          config: DEFAULT_CONFIG,
          projects: [],
          serverPlaybackAvailable: false,
        }),
      },
    },
  );
  return slot;
}

async function deferredSettings() {
  let resolveSave!: (value: { config: typeof DEFAULT_CONFIG }) => void;
  const savePromise = new Promise<{ config: typeof DEFAULT_CONFIG }>((resolve) => {
    resolveSave = resolve;
  });
  const app = await loadPluginApp(() => import("./app"));
  const slot = renderSlot(
    app.settingsSections[0]!,
    {},
    {
      rpc: {
        getConfig: () => ({
          config: DEFAULT_CONFIG,
          projects: [],
          serverPlaybackAvailable: false,
        }),
        updateConfig: () => savePromise,
      },
    },
  );
  return { slot, resolveSave };
}

describe("Chime settings UI", () => {
  afterEach(() => {
    resetAudioPlaybackForTests();
    vi.unstubAllGlobals();
  });
  it("renders playback, events, and project muting", async () => {
    const app = await loadPluginApp(() => import("./app"));
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          getConfig: () => ({
            config: DEFAULT_CONFIG,
            projects: [{ id: "project-1", name: "Example project" }],
            serverPlaybackAvailable: true,
          }),
        },
      },
    );

    expect(await slot.findByText("Playback")).toBeTruthy();
    expect(await slot.findByText("Turn completed")).toBeTruthy();
    expect(await slot.findByText("Example project")).toBeTruthy();

    const themeSelect = slot.getByLabelText("Sound theme") as HTMLSelectElement;
    expect(themeSelect.value).toBe("omnyo");
    fireEvent.change(themeSelect, { target: { value: "glass" } });
    expect(themeSelect.value).toBe("glass");

    const completedSound = slot.getByLabelText("Turn completed sound") as HTMLSelectElement;
    expect(Array.from(completedSound.options, (option) => option.value).sort()).toEqual(
      [...SOUND_IDS].sort(),
    );
    fireEvent.change(completedSound, { target: { value: "wood-resolve" } });
    expect(themeSelect.value).toBe("custom");
    slot.lifecycle.unmount();
  });

  it("previews its own sound without depending on external Chime", async () => {
    const played: string[] = [];
    vi.stubGlobal(
      "Audio",
      class {
        volume = 0;
        constructor(private readonly url: string) {}
        async play() {
          played.push(this.url);
        }
      },
    );
    const slot = await previewSettings();
    try {
      fireEvent.click(await slot.findByRole("button", { name: "Preview completion" }));
      await waitFor(() =>
        expect(played).toEqual(["/api/v1/plugins/chime-local/http/sound-omnyo-resolve"]),
      );
      expect(await slot.findByText("Client audio enabled")).toBeTruthy();
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("previews through Web Audio without creating an HTMLAudioElement when AudioContext is available", async () => {
    const audioCtor = vi.fn(() => {
      throw new Error("HTMLAudioElement should not be used");
    });
    const fetched: string[] = [];
    vi.stubGlobal("AudioContext", createMockAudioContextClass());
    vi.stubGlobal("Audio", audioCtor);
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200 });
    });

    const slot = await previewSettings();
    try {
      fireEvent.click(await slot.findByRole("button", { name: "Preview completion" }));
      await waitFor(() =>
        expect(
          MockAudioContext.instances.flatMap((ctx) =>
            ctx.sources.flatMap((source) => source.start.mock.calls),
          ),
        ).toEqual([[0]]),
      );
      expect(fetched).toEqual(["/api/v1/plugins/chime-local/http/sound-omnyo-resolve"]);
      expect(MockAudioContext.instances.flatMap((ctx) => ctx.gainWrites)).toEqual([
        DEFAULT_CONFIG.volume,
      ]);
      expect(audioCtor).not.toHaveBeenCalled();
      expect(await slot.findByText("Client audio enabled")).toBeTruthy();
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("preserves newer draft edits when SAVE_SUCCEEDED resolves for an older revision", async () => {
    const { slot, resolveSave } = await deferredSettings();

    try {
      const enableCheckbox = (await slot.findByLabelText("Enable Chime")) as HTMLInputElement;
      expect(enableCheckbox.checked).toBe(true);

      fireEvent.click(enableCheckbox);
      expect(enableCheckbox.checked).toBe(false);

      fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
      expect(await slot.findByText("Saving…")).toBeTruthy();

      fireEvent.click(enableCheckbox);
      expect(enableCheckbox.checked).toBe(true);

      resolveSave({ config: { ...DEFAULT_CONFIG, enabled: false } });
      await waitFor(() => {
        expect(slot.queryByText("Saving…")).toBeNull();
      });

      expect(enableCheckbox.checked).toBe(true);
      expect(slot.queryByText("Saved")).toBeNull();
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("handles previewServer rejections without crashing", async () => {
    const app = await loadPluginApp(() => import("./app"));
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          getConfig: () => ({
            config: { ...DEFAULT_CONFIG, deliveryMode: "server" },
            projects: [],
            serverPlaybackAvailable: true,
          }),
          previewServer: async () => {
            throw new Error("afplay failed");
          },
        },
      },
    );

    try {
      fireEvent.click(await slot.findByRole("button", { name: "Preview completion" }));
      expect(await slot.findByText("afplay failed")).toBeTruthy();
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("ignores async save completion after unmount", async () => {
    const { slot, resolveSave } = await deferredSettings();

    fireEvent.click(await slot.findByRole("button", { name: "Save settings" }));
    expect(await slot.findByText("Saving…")).toBeTruthy();
    slot.lifecycle.unmount();
    resolveSave({ config: DEFAULT_CONFIG });
    await Promise.resolve();
  });
});
