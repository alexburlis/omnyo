// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { resetAudioPlaybackForTests } from "./client-audio";
import { DEFAULT_CONFIG, SOUND_IDS } from "./domain";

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
          updateConfig: (config) => ({ config }),
          previewServer: () => ({ ok: true, error: null }),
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
    const started: number[] = [];
    const gains: number[] = [];
    const fetched: string[] = [];
    class MockAudioContext {
      state: AudioContextState = "suspended";
      destination = {};
      resume = vi.fn(async () => {
        this.state = "running";
      });
      suspend = vi.fn(async () => {
        this.state = "suspended";
      });
      close = vi.fn(async () => {
        this.state = "closed";
      });
      addEventListener() {}
      decodeAudioData = vi.fn(async (raw: ArrayBuffer) => ({ raw }) as unknown as AudioBuffer);
      createGain = vi.fn(() => {
        const gainNode = {
          gain: {
            set value(next: number) {
              gains.push(next);
            },
            get value() {
              return gains.at(-1) ?? 0;
            },
          },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        return gainNode as unknown as GainNode;
      });
      createBufferSource = vi.fn(() => {
        const source = {
          buffer: null as AudioBuffer | null,
          onended: null as (() => void) | null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn((when = 0) => {
            started.push(when);
            source.onended?.();
          }),
        };
        return source as unknown as AudioBufferSourceNode;
      });
    }
    vi.stubGlobal("AudioContext", MockAudioContext);
    vi.stubGlobal("Audio", audioCtor);
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200 });
    });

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
    try {
      fireEvent.click(await slot.findByRole("button", { name: "Preview completion" }));
      await waitFor(() => expect(started).toEqual([0]));
      expect(fetched).toEqual(["/api/v1/plugins/chime-local/http/sound-omnyo-resolve"]);
      expect(gains).toEqual([DEFAULT_CONFIG.volume]);
      expect(audioCtor).not.toHaveBeenCalled();
      expect(await slot.findByText("Client audio enabled")).toBeTruthy();
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("preserves newer draft edits when SAVE_SUCCEEDED resolves for an older revision", async () => {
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

    fireEvent.click(await slot.findByRole("button", { name: "Save settings" }));
    expect(await slot.findByText("Saving…")).toBeTruthy();
    slot.lifecycle.unmount();
    resolveSave({ config: DEFAULT_CONFIG });
    await Promise.resolve();
  });
});
