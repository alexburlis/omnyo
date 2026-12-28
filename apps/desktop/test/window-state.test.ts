import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readPersistedWindowStateEntries,
  restoreWindowState,
  writePersistedWindowStateEntries,
} from "../src/window-state.js";
import {
  DEFAULT_WINDOW_STATE,
  type DisplayWorkArea,
  type PersistedWindowStateEntry,
  type PersistedWindowState,
} from "../src/types.js";

interface TempDir {
  path: string;
}

const displayWorkAreas: DisplayWorkArea[] = [
  {
    height: 900,
    width: 1440,
    x: 0,
    y: 0,
  },
];

const tempDirs: TempDir[] = [];

async function createTempDir(): Promise<TempDir> {
  const path = await mkdtemp(join(tmpdir(), "omnyo-desktop-window-state-"));
  const tempDir = { path };
  tempDirs.push(tempDir);

  return tempDir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const tempDir = tempDirs.pop();

    if (tempDir !== undefined) {
      await rm(tempDir.path, { force: true, recursive: true });
    }
  }
});

describe("window state helpers", () => {
  it("restores a persisted state when the bounds are visible", () => {
    const persistedState: PersistedWindowState = {
      bounds: {
        height: 700,
        width: 1024,
        x: 100,
        y: 100,
      },
      isFullScreen: false,
      isMaximized: true,
    };

    expect(
      restoreWindowState({
        displayWorkAreas,
        persistedState,
      }),
    ).toEqual(persistedState);
  });

  it("falls back when the persisted bounds are offscreen", () => {
    const persistedState: PersistedWindowState = {
      bounds: {
        height: 700,
        width: 1024,
        x: 10_000,
        y: 10_000,
      },
      isFullScreen: false,
      isMaximized: true,
    };

    expect(
      restoreWindowState({
        displayWorkAreas,
        persistedState,
      }),
    ).toEqual(DEFAULT_WINDOW_STATE);
  });

  it("requires meaningful overlap with a display work area", () => {
    expect(
      restoreWindowState({
        displayWorkAreas,
        persistedState: {
          bounds: {
            height: 400,
            width: 400,
            x: 1_435,
            y: 895,
          },
          isFullScreen: false,
          isMaximized: false,
        },
      }),
    ).toEqual(DEFAULT_WINDOW_STATE);
  });

  it("persists and reads multiple window states across restart", async () => {
    const tempDir = await createTempDir();

    const persistedStates: PersistedWindowStateEntry[] = [
      {
        bounds: {
          height: 720,
          width: 1100,
          x: 40,
          y: 60,
        },
        isFullScreen: false,
        isMaximized: true,
        stateKey: "main",
      },
      {
        bounds: {
          height: 740,
          width: 1120,
          x: 240,
          y: 160,
        },
        isFullScreen: false,
        isMaximized: false,
        stateKey: "window-2",
      },
    ];

    await writePersistedWindowStateEntries({
      entries: persistedStates,
      userDataPath: tempDir.path,
    });

    await expect(
      readPersistedWindowStateEntries({ userDataPath: tempDir.path }),
    ).resolves.toEqual(persistedStates);
  });

  it("omits vibrancy fields when undefined during persistence and restore", async () => {
    const tempDir = await createTempDir();

    const entry: PersistedWindowStateEntry = {
      bounds: {
        height: 720,
        width: 1100,
        x: 40,
        y: 60,
      },
      isFullScreen: false,
      isMaximized: false,
      stateKey: "main",
    };

    await writePersistedWindowStateEntries({
      entries: [entry],
      userDataPath: tempDir.path,
    });

    const [readEntry] = await readPersistedWindowStateEntries({
      userDataPath: tempDir.path,
    });

    expect(readEntry).toEqual(entry);
    expect("vibrancyEnabled" in (readEntry ?? {})).toBe(false);
    expect("backgroundColor" in (readEntry ?? {})).toBe(false);

    const restored = restoreWindowState({
      displayWorkAreas,
      persistedState: {
        bounds: {
          height: 700,
          width: 1024,
          x: 10_000,
          y: 10_000,
        },
        isFullScreen: false,
        isMaximized: false,
      },
    });

    expect(restored).toEqual(DEFAULT_WINDOW_STATE);
    expect("vibrancyEnabled" in restored).toBe(false);
    expect("backgroundColor" in restored).toBe(false);
  });

  it("preserves vibrancy settings when persisted bounds are offscreen", () => {
    expect(
      restoreWindowState({
        displayWorkAreas,
        persistedState: {
          backgroundColor: "#141418",
          bounds: {
            height: 700,
            width: 1024,
            x: 10_000,
            y: 10_000,
          },
          isFullScreen: false,
          isMaximized: true,
          vibrancyEnabled: false,
        },
      }),
    ).toEqual({
      ...DEFAULT_WINDOW_STATE,
      backgroundColor: "#141418",
      vibrancyEnabled: false,
    });

    expect(
      restoreWindowState({
        displayWorkAreas,
        persistedState: {
          bounds: {
            height: 700,
            width: 1024,
            x: 10_000,
            y: 10_000,
          },
          isFullScreen: false,
          isMaximized: false,
          vibrancyEnabled: true,
        },
      }),
    ).toEqual({
      ...DEFAULT_WINDOW_STATE,
      vibrancyEnabled: true,
    });

    expect(
      restoreWindowState({
        displayWorkAreas,
        persistedState: {
          backgroundColor: "#112233",
          bounds: {
            height: 700,
            width: 1024,
            x: 10_000,
            y: 10_000,
          },
          isFullScreen: false,
          isMaximized: false,
        },
      }),
    ).toEqual({
      ...DEFAULT_WINDOW_STATE,
      backgroundColor: "#112233",
    });
  });

  it("round-trips valid vibrancy fields across restart", async () => {
    const tempDir = await createTempDir();

    const persistedStates: PersistedWindowStateEntry[] = [
      {
        backgroundColor: "#0e0e10ff",
        bounds: {
          height: 720,
          width: 1100,
          x: 40,
          y: 60,
        },
        isFullScreen: false,
        isMaximized: false,
        stateKey: "main",
        vibrancyEnabled: false,
      },
    ];

    await writePersistedWindowStateEntries({
      entries: persistedStates,
      userDataPath: tempDir.path,
    });

    await expect(
      readPersistedWindowStateEntries({ userDataPath: tempDir.path }),
    ).resolves.toEqual(persistedStates);
  });
});
