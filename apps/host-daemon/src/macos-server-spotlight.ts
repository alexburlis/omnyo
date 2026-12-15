import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeAtomicJson } from "./lib/atomic-json.js";
import { consoleActive, guideSpotlight } from "./macos-worker-guidance.js";

export function createServerSpotlightOffer(
  args: {
    dataDir: string;
    hostId: string;
    fresh: boolean;
    remote: boolean;
    connected: () => boolean;
    warn: (message: string) => void;
  },
  effects = { consoleActive, guideSpotlight },
) {
  const file = join(args.dataDir, "runtime", "macos-server-spotlight.json");
  const uid = process.getuid?.();
  let state: "idle" | "running" | "done" = "idle";
  let waitForLogout = args.remote;
  let timer: NodeJS.Timeout | undefined;

  async function run() {
    const saved = await readFile(file, "utf8").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });

    const previous = saved === null ? null : JSON.parse(saved);

    const save = (phase: string) =>
      writeAtomicJson(
        file,
        { uid, hostId: args.hostId, phase },
        { ensureDir: true },
      );

    if (previous?.hostId === args.hostId && previous.uid === uid) {
      if (previous.phase !== "pending") return;
    } else {
      if (!args.fresh) return;
      await save("pending");
    }

    const active = effects.consoleActive();

    if (!active) waitForLogout = false;

    if (!active || waitForLogout || !args.connected()) {
      state = "idle";

      if (args.connected()) timer = setTimeout(start, 30_000).unref();

      return;
    }

    await save("offered");
    const result = await effects.guideSpotlight(args.dataDir);
    await save(result);

    if (result === "unverified")
      args.warn("Check the selected folders in Spotlight → Search Privacy.");
  }

  function start() {
    if (!uid || state !== "idle" || !args.connected()) return;
    clearTimeout(timer);
    state = "running";

    return run()
      .catch(() =>
        args.warn(
          "Couldn’t finish optional Spotlight setup. Review exclusions in System Settings.",
        ),
      )
      .finally(() => {
        if (state === "running") state = "done";
      });
  }

  return start;
}
