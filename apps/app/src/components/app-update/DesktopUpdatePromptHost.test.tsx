// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import type {
  OmnyoDesktopApi,
  OmnyoDesktopInfo,
} from "@omnyo/desktop-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppToasterView } from "@/components/AppToasterView";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";
import {
  DesktopUpdatePromptHost,
  hasActiveDesktopUpdatePrompt,
  relaunchIntoDesktopUpdate,
} from "./DesktopUpdatePromptHost";

const downloaded: OmnyoDesktopInfo = {
  updateImpact: "desktop-only",
  downloadState: "downloaded",
  lastCheckedAt: "2026-10-18T10:00:00.000Z",
  latestVersion: "0.46.20",
  pendingVersion: "0.46.20",
  platform: "macos",
  updateAvailable: true,
  updateDownloaded: true,
  version: "0.46.19",
};

afterEach(() => {
  vi.restoreAllMocks();
  toast.dismiss();
  cleanup();
  delete window.omnyoDesktop;
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete document.documentElement.dataset.omnyoStorageMigrationError;
});

function installDesktop(info: OmnyoDesktopInfo) {
  const listeners = new Set<(next: OmnyoDesktopInfo) => void>();
  const installUpdate = vi.fn(async () => {});

  const api: OmnyoDesktopApi = {
    ...createOmnyoDesktopApi(info),
    installUpdate,
    onChange(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };

  window.omnyoDesktop = api;

  return {
    installUpdate,
    emit(next: OmnyoDesktopInfo) {
      act(() => {
        for (const listener of listeners) listener(next);
      });
    },
  };
}

function renderWithToaster() {
  render(<AppToasterView />);

  return render(<DesktopUpdatePromptHost />);
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }
}

describe("DesktopUpdatePromptHost", () => {
  it("offers Install now and Later once the desktop update is downloaded", async () => {
    installDesktop(downloaded);
    renderWithToaster();

    expect(await screen.findByText(/^Desktop .* ready$/)).toBeDefined();
    expect(screen.getByText("Desktop 0.46.20 ready")).toBeDefined();
    expect(screen.getByText("Chats keep running.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Install now" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Later" })).toBeDefined();
  });

  it.each([
    ["server-restart", "Chats may pause during restart."],
    [undefined, "Desktop will restart."],
  ] as const)(
    "avoids promising uninterrupted chats for %s",
    async (updateImpact, copy) => {
      installDesktop({ ...downloaded, updateImpact });
      renderWithToaster();
      expect(await screen.findByText(copy)).toBeDefined();
      expect(screen.queryByText("Chats keep running.")).toBeNull();
    },
  );

  it("ignores an older initial response after a live download event", async () => {
    const initial = {
      ...downloaded,
      updateDownloaded: false,
      pendingVersion: null,
    };

    const desktop = installDesktop(initial);
    let resolve!: (value: OmnyoDesktopInfo) => void;

    const pending = new Promise<OmnyoDesktopInfo>((done) => {
      resolve = done;
    });

    vi.spyOn(window.omnyoDesktop!, "getInfo").mockReturnValue(pending);
    renderWithToaster();
    desktop.emit(downloaded);
    expect(await screen.findByText("Desktop 0.46.20 ready")).toBeDefined();
    resolve(initial);
    await settle();
    expect(screen.getByText("Desktop 0.46.20 ready")).toBeDefined();
  });

  it("blocks repeated clicks immediately and stays visible through the restart handoff", async () => {
    const desktop = installDesktop(downloaded);
    let finish!: () => void;
    desktop.installUpdate.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    renderWithToaster();
    const install = await screen.findByRole("button", { name: "Install now" });

    fireEvent.click(install);
    const overlay = screen.getByRole("dialog", { name: "Updating Omnyo" });
    expect(overlay.className).toContain("backdrop-blur");
    expect(document.activeElement).toBe(overlay);
    fireEvent.click(install);
    expect(desktop.installUpdate).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(
      screen.getByRole("dialog", { name: "Restarting Omnyo" }),
    ).toBeDefined();
  });

  it("lets a slow install be hidden and reopened without starting another install", async () => {
    const desktop = installDesktop(downloaded);
    const api = window.omnyoDesktop!;
    renderWithToaster();
    await screen.findByRole("button", { name: "Install now" });
    const timers = vi.spyOn(window, "setTimeout");
    await act(async () => relaunchIntoDesktopUpdate(api));
    expect(screen.queryByRole("button", { name: "Hide" })).toBeNull();

    const delayed = timers.mock.calls.find(
      ([, delay]) => delay === 30_000,
    )?.[0];

    if (typeof delayed !== "function")
      throw new Error("Missing slow install timer");
    act(() => {
      delayed();
    });
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => relaunchIntoDesktopUpdate(api));
    expect(
      screen.getByRole("dialog", { name: "Restarting Omnyo" }),
    ).toBeDefined();
    expect(desktop.installUpdate).toHaveBeenCalledOnce();
  });

  it("shows why the desktop app refused to relaunch", async () => {
    const desktop = installDesktop(downloaded);
    desktop.installUpdate.mockRejectedValue(
      new Error("Private update admission is already held"),
    );
    renderWithToaster();

    fireEvent.click(await screen.findByRole("button", { name: "Install now" }));

    expect(await screen.findByText("Desktop relaunch failed")).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByText("Private update admission is already held"),
    ).toBeDefined();
  });

  it("offers Force relaunch when built-in server has running chats", async () => {
    const desktop = installDesktop(downloaded);
    desktop.installUpdate
      .mockRejectedValueOnce(
        new Error("[desktop_update_busy:2] 2 chats are still running."),
      )
      .mockResolvedValueOnce(undefined);
    renderWithToaster();

    fireEvent.click(await screen.findByRole("button", { name: "Install now" }));

    expect(await screen.findByText("Desktop relaunch paused")).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("2 chats are still running.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Force relaunch" }));
    expect(desktop.installUpdate).toHaveBeenCalledTimes(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm force relaunch" }),
    );
    expect(desktop.installUpdate).toHaveBeenCalledWith({ force: true });
    expect(
      screen.getByRole("dialog", { name: "Updating Omnyo" }),
    ).toBeDefined();
  });

  it("keeps Later for that version until a newer update downloads", async () => {
    const desktop = installDesktop(downloaded);
    const host = renderWithToaster();

    fireEvent.click(await screen.findByRole("button", { name: "Later" }));
    await waitFor(() =>
      expect(screen.queryByText(/^Desktop .* ready$/)).toBeNull(),
    );
    host.unmount();
    render(<DesktopUpdatePromptHost />);
    await settle();

    expect(screen.queryByText(/^Desktop .* ready$/)).toBeNull();

    desktop.emit({
      ...downloaded,
      latestVersion: "0.46.21",
      pendingVersion: "0.46.21",
    });

    expect(await screen.findByText(/^Desktop .* ready$/)).toBeDefined();
    expect(screen.getByText(/0\.46\.21/)).toBeDefined();
  });

  it("withdraws the prompt when the downloaded update goes away", async () => {
    const desktop = installDesktop(downloaded);
    renderWithToaster();
    await screen.findByText(/^Desktop .* ready$/);

    desktop.emit({
      ...downloaded,
      downloadState: "idle",
      updateDownloaded: false,
    });

    await waitFor(() =>
      expect(screen.queryByText(/^Desktop .* ready$/)).toBeNull(),
    );
  });

  it("stays quiet outside the desktop app and before a download finishes", async () => {
    renderWithToaster();
    await settle();

    expect(screen.queryByText(/^Desktop .* ready$/)).toBeNull();

    cleanup();
    installDesktop({
      ...downloaded,
      downloadState: "downloading",
      updateDownloaded: false,
    });
    renderWithToaster();
    await settle();

    expect(screen.queryByText(/^Desktop .* ready$/)).toBeNull();
  });

  it("reports an active desktop prompt for non-deferred downloads or active installs", async () => {
    expect(hasActiveDesktopUpdatePrompt(null)).toBe(false);
    expect(
      hasActiveDesktopUpdatePrompt({
        ...downloaded,
        downloadState: "downloading",
        updateDownloaded: false,
      }),
    ).toBe(false);
    expect(hasActiveDesktopUpdatePrompt(downloaded)).toBe(true);
    expect(
      hasActiveDesktopUpdatePrompt({
        ...downloaded,
        pendingVersion: null,
      }),
    ).toBe(true);

    window.localStorage.setItem("omnyo.desktopUpdateLaterVersion", "0.46.20");
    expect(hasActiveDesktopUpdatePrompt(downloaded)).toBe(false);

    const desktop = installDesktop(downloaded);
    let rejectInstall!: (error: Error) => void;
    desktop.installUpdate.mockReturnValue(
      new Promise<void>((_, reject) => {
        rejectInstall = reject;
      }),
    );

    const api = window.omnyoDesktop!;
    act(() => relaunchIntoDesktopUpdate(api));
    expect(hasActiveDesktopUpdatePrompt(downloaded, api)).toBe(true);
    expect(hasActiveDesktopUpdatePrompt(null, api)).toBe(true);

    await act(async () => rejectInstall(new Error("cancelled")));
    expect(hasActiveDesktopUpdatePrompt(downloaded, api)).toBe(false);
  });
});

describe("Later preference finite V1 admission", () => {
  async function migration() {
    delete document.documentElement.dataset.omnyoStorageMigrationError;

    return import("@/lib/legacy-browser-storage-v1");
  }

  it("adopts the exact old Later value before prompt admission and repeats without rewriting", async () => {
    const raw = "0.46.20";
    window.localStorage.setItem("bb.desktopUpdateLaterVersion", raw);
    const owner = await migration();
    owner.assertBrowserStorageMigrationV1();
    expect(window.localStorage.getItem("omnyo.desktopUpdateLaterVersion")).toBe(
      raw,
    );
    expect(
      window.localStorage.getItem("bb.desktopUpdateLaterVersion"),
    ).toBeNull();
    const writes = vi.spyOn(Storage.prototype, "setItem");
    owner.assertBrowserStorageMigrationV1();
    expect(writes).not.toHaveBeenCalled();
    writes.mockRestore();
    installDesktop(downloaded);
    renderWithToaster();
    await settle();
    expect(screen.queryByText(/^Desktop .* ready$/)).toBeNull();
  });

  it("refuses unequal Later authorities before any mutation", async () => {
    window.localStorage.setItem("bb.desktopUpdateLaterVersion", "0.46.20");
    window.localStorage.setItem("omnyo.desktopUpdateLaterVersion", "0.46.21");
    window.localStorage.setItem(
      "opaque.plugin.workspace",
      '{"text":"bb.user bytes stay unchanged"}',
    );
    const owner = await migration();
    expect(() =>
      owner.migrateLegacyBrowserStorageV1({
        local: window.localStorage,
        session: window.sessionStorage,
      }),
    ).toThrow(/conflict/);
    expect(window.localStorage.getItem("bb.desktopUpdateLaterVersion")).toBe(
      "0.46.20",
    );
    expect(window.localStorage.getItem("omnyo.desktopUpdateLaterVersion")).toBe(
      "0.46.21",
    );
    expect(window.localStorage.getItem("opaque.plugin.workspace")).toBe(
      '{"text":"bb.user bytes stay unchanged"}',
    );
  });

  it("keeps the raw Later value when quota refuses its copy and resumes the same plan", async () => {
    const raw = "0.46.20+private.1";
    window.localStorage.setItem("bb.desktopUpdateLaterVersion", raw);
    const owner = await migration();
    const original = Storage.prototype.setItem;

    const writes = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key === "omnyo.desktopUpdateLaterVersion")
          throw new DOMException("fixture quota", "QuotaExceededError");

        return original.call(this, key, value);
      });

    expect(() =>
      owner.migrateLegacyBrowserStorageV1({
        local: window.localStorage,
        session: window.sessionStorage,
      }),
    ).toThrow(/quota/);
    expect(window.localStorage.getItem("bb.desktopUpdateLaterVersion")).toBe(
      raw,
    );
    expect(
      window.localStorage.getItem("omnyo.desktopUpdateLaterVersion"),
    ).toBeNull();
    writes.mockRestore();
    owner.migrateLegacyBrowserStorageV1({
      local: window.localStorage,
      session: window.sessionStorage,
    });
    expect(window.localStorage.getItem("omnyo.desktopUpdateLaterVersion")).toBe(
      raw,
    );
    expect(
      window.localStorage.getItem("bb.desktopUpdateLaterVersion"),
    ).toBeNull();
  });

  it("collapses equal Later copies without replacing their raw bytes", async () => {
    const raw = "0.46.20+private.1";
    window.localStorage.setItem("bb.desktopUpdateLaterVersion", raw);
    window.localStorage.setItem("omnyo.desktopUpdateLaterVersion", raw);
    const owner = await migration();
    const writes = vi.spyOn(Storage.prototype, "setItem");
    owner.migrateLegacyBrowserStorageV1({
      local: window.localStorage,
      session: window.sessionStorage,
    });
    expect(writes).not.toHaveBeenCalled();
    writes.mockRestore();
    expect(window.localStorage.getItem("omnyo.desktopUpdateLaterVersion")).toBe(
      raw,
    );
    expect(
      window.localStorage.getItem("bb.desktopUpdateLaterVersion"),
    ).toBeNull();
  });

  it("refuses an invalid empty Later value before admission", async () => {
    window.localStorage.setItem("bb.desktopUpdateLaterVersion", "");
    const owner = await migration();
    expect(() =>
      owner.migrateLegacyBrowserStorageV1({
        local: window.localStorage,
        session: window.sessionStorage,
      }),
    ).toThrow(/invalid/);
    expect(window.localStorage.getItem("bb.desktopUpdateLaterVersion")).toBe(
      "",
    );
    expect(
      window.localStorage.getItem("omnyo.desktopUpdateLaterVersion"),
    ).toBeNull();
  });

  it("keeps prompt mount reads pure and writes fresh Later only to the canonical key", async () => {
    installDesktop(downloaded);
    const sets = vi.spyOn(Storage.prototype, "setItem");
    const removes = vi.spyOn(Storage.prototype, "removeItem");
    renderWithToaster();
    const later = await screen.findByRole("button", { name: "Later" });
    expect(
      sets.mock.calls.filter(([key]) => /desktopUpdateLaterVersion$/.test(key)),
    ).toHaveLength(0);
    expect(
      removes.mock.calls.filter(([key]) =>
        /desktopUpdateLaterVersion$/.test(key),
      ),
    ).toHaveLength(0);
    fireEvent.click(later);
    await waitFor(() =>
      expect(screen.queryByText(/^Desktop .* ready$/)).toBeNull(),
    );
    expect(window.localStorage.getItem("omnyo.desktopUpdateLaterVersion")).toBe(
      "0.46.20",
    );
    expect(
      window.localStorage.getItem("bb.desktopUpdateLaterVersion"),
    ).toBeNull();
    sets.mockRestore();
    removes.mockRestore();
  });
});
