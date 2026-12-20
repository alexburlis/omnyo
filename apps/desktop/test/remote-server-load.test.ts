import { describe, expect, it, vi } from "vitest";
import {
  activateRemoteServer,
  loadRemoteServerPage,
  type LoadRemoteServerPageArgs,
} from "../src/remote-server-load.js";

type StartupErrorView = Parameters<
  LoadRemoteServerPageArgs["loadStartupError"]
>[0];

interface TestHarness extends LoadRemoteServerPageArgs {
  shownErrors: StartupErrorView[];
  warnings: string[];
}

function createElectronLoadError(url: string): Error {
  const error = new Error(`ERR_CONNECTION_REFUSED (-102) loading '${url}/'`);
  error.stack =
    `Error: ERR_CONNECTION_REFUSED (-102) loading '${url}/'\n` +
    "    at rejectAndCleanup (node:electron/js2c/browser_init:2:89743)\n" +
    "    at WebContents.finishListener (node:electron/js2c/browser_init:2:89905)\n" +
    "    at WebContents.emit (node:events:509:28)";

  return error;
}

function createHarness(
  overrides: Partial<LoadRemoteServerPageArgs> = {},
): TestHarness {
  const serverUrl =
    overrides.serverUrl ?? "http://omnyo-host.tailnet.ts.net:38886";

  const shownErrors: StartupErrorView[] = [];
  const warnings: string[] = [];

  return {
    isCurrent: () => true,
    loadStartupError: async (view) => {
      shownErrors.push(view);
    },
    loadUrl: vi.fn(async () => {
      throw createElectronLoadError(serverUrl);
    }),
    logWarning: (message) => {
      warnings.push(message);
    },
    serverUrl,
    shownErrors,
    warnings,
    ...overrides,
  };
}

describe("activateRemoteServer", () => {
  it("keeps the existing runtime when the remote page fails to load", async () => {
    const args = {
      ...createHarness(),
      onPageLoaded: vi.fn(async () => {}),
      stopOwnedRuntime: vi.fn(async () => {}),
      startRemoteSystemConfigSync: vi.fn(),
    };

    await expect(activateRemoteServer(args)).resolves.toBe(false);
    expect(args.onPageLoaded).not.toHaveBeenCalled();
    expect(args.stopOwnedRuntime).not.toHaveBeenCalled();
    expect(args.startRemoteSystemConfigSync).not.toHaveBeenCalled();
  });

  it.each(["page setup", "runtime shutdown"])(
    "does not start notifications for a server superseded during %s",
    async (stage) => {
      let current = true;

      const args = {
        ...createHarness({
          isCurrent: () => current,
          loadUrl: async () => {},
        }),
        async onPageLoaded() {
          if (stage === "page setup") current = false;
        },
        stopOwnedRuntime: vi.fn(async () => {
          current = false;
        }),
        startRemoteSystemConfigSync: vi.fn(),
      };

      await expect(activateRemoteServer(args)).resolves.toBe(false);
      expect(args.stopOwnedRuntime).toHaveBeenCalledTimes(
        stage === "page setup" ? 0 : 1,
      );
      expect(args.startRemoteSystemConfigSync).not.toHaveBeenCalled();
    },
  );
});

describe("loadRemoteServerPage", () => {
  it("turns an unreachable host into a named error view with the way out", async () => {
    const harness = createHarness();

    await expect(loadRemoteServerPage(harness)).resolves.toBe(false);

    expect(harness.shownErrors).toHaveLength(1);
    const view = harness.shownErrors[0];
    expect(view?.title).toBe("Could not reach this Omnyo server");
    expect(view?.details).toBe(
      "The Omnyo server at http://omnyo-host.tailnet.ts.net:38886 did not answer. Check that the machine is awake and reachable.",
    );
    expect(view?.actions.map((action) => action.id)).toEqual([
      "retry",
      "choose-server",
    ]);
    expect(view?.details).not.toContain("rejectAndCleanup");
    expect(view?.details).not.toContain("node:electron");

    expect(harness.warnings).toHaveLength(1);
    expect(harness.warnings[0]).toContain("ERR_CONNECTION_REFUSED (-102)");
  });

  it("keeps credentials and query tokens off the screen and out of the log", async () => {
    const harness = createHarness({
      serverUrl:
        "https://user:hunter2@omnyo.example.com:8443/app?token=s3cret#frag",
    });

    await expect(loadRemoteServerPage(harness)).resolves.toBe(false);

    expect(harness.shownErrors[0]?.details).toBe(
      "The Omnyo server at https://omnyo.example.com:8443 did not answer. Check that the machine is awake and reachable.",
    );
    const logged = harness.warnings[0] ?? "";
    expect(logged).toContain("https://omnyo.example.com:8443");
    expect(logged).not.toContain("hunter2");
    expect(logged).not.toContain("s3cret");
  });

  it("falls back to a generic label for an unparseable saved URL", async () => {
    const harness = createHarness({ serverUrl: "not a url" });

    await expect(loadRemoteServerPage(harness)).resolves.toBe(false);

    expect(harness.shownErrors[0]?.details).toBe(
      "The saved Omnyo server did not answer. Check that the machine is awake and reachable.",
    );
  });

  it("shows nothing for a load the user already superseded", async () => {
    const harness = createHarness({ isCurrent: () => false });

    await expect(loadRemoteServerPage(harness)).resolves.toBe(false);

    expect(harness.shownErrors).toHaveLength(0);
    expect(harness.warnings).toHaveLength(0);
  });

  it("reports a successful load without touching the error view", async () => {
    const harness = createHarness({ loadUrl: vi.fn(async () => {}) });

    await expect(loadRemoteServerPage(harness)).resolves.toBe(true);

    expect(harness.shownErrors).toHaveLength(0);
    expect(harness.warnings).toHaveLength(0);
  });

  it("runs beforeLoad before navigating and skips loadUrl if superseded", async () => {
    const order: string[] = [];

    const harness = createHarness({
      beforeLoad: async () => {
        order.push("cookie");
      },
      loadUrl: vi.fn(async () => {
        order.push("loadUrl");
      }),
      serverUrl: "http://127.0.0.1:38886",
    });

    await expect(loadRemoteServerPage(harness)).resolves.toBe(true);
    expect(order).toEqual(["cookie", "loadUrl"]);

    let current = true;
    const supersededLoadUrl = vi.fn(async () => {});

    const superseded = createHarness({
      beforeLoad: async () => {
        current = false;
      },
      isCurrent: () => current,
      loadUrl: supersededLoadUrl,
      serverUrl: "http://127.0.0.1:38886",
    });

    await expect(loadRemoteServerPage(superseded)).resolves.toBe(false);
    expect(supersededLoadUrl).not.toHaveBeenCalled();
  });
});
