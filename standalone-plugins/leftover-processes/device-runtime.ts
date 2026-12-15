import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, writeFile, realpath, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { Launch, Owned, Boot } from "./device-contract";
import { appleTarget, androidTarget } from "./device-identity";

export { appleTarget, androidTarget } from "./device-identity";

const sdk = join(homedir(), "Library/Android/sdk");

const adb = join(sdk, "platform-tools/adb");

const emulator = join(sdk, "emulator/emulator");

const slim = "/opt/homebrew/bin/simslim";

const execute = promisify(execFile);

async function invoke(file: string, args: string[], signal: AbortSignal, timeout = 10000) {
  try {
    const { stdout } = await execute(file, args, {
      encoding: "utf8",
      signal,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, LC_ALL: "C", ANDROID_HOME: sdk },
    });

    return stdout.trim();
  } catch {
    throw Error("Device tool did not confirm success");
  }
}

async function processes(signal: AbortSignal) {
  const output = await invoke(
    "/bin/ps",
    ["-axww", "-o", "pid=", "-o", "lstart=", "-o", "command="],
    signal,
  );

  const rows = output.split("\n").flatMap((line) => {
    const match =
      /^\s*(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d+)\s+(.+)$/.exec(line);

    return match?.[2] && match[3]
      ? [{ pid: Number(match[1]), startedAt: match[2].replace(/\s+/g, " "), command: match[3] }]
      : [];
  });

  if (!rows.length) throw Error("Process inspection unavailable");

  return rows;
}

function findBoot(rows: Awaited<ReturnType<typeof processes>>, target: Launch) {
  return rows.filter((r) =>
    target.backend === "apple"
      ? r.command.startsWith("launchd_sim ") && appleTarget(r.command) === target.deviceId
      : r.command.startsWith(sdk + "/emulator/") && androidTarget(r.command) === target.deviceId,
  );
}

const appleList = z.object({
  devices: z.record(
    z.string(),
    z.array(
      z.object({
        name: z.string(),
        udid: z.string(),
        dataPath: z.string(),
        state: z.string(),
        isAvailable: z.boolean(),
      }),
    ),
  ),
  pairs: z.record(
    z.string(),
    z.object({ watch: z.object({ udid: z.string() }), phone: z.object({ udid: z.string() }) }),
  ),
});

async function simulator(target: Launch, signal: AbortSignal) {
  const result = appleList.parse(
    JSON.parse(await invoke("/usr/bin/xcrun", ["simctl", "list", "-j"], signal, 20000)),
  );

  const d = Object.values(result.devices)
    .flat()
    .find((item) => item.udid === target.deviceId);

  if (
    !d?.isAvailable ||
    d.dataPath !==
      join(homedir(), "Library/Developer/CoreSimulator/Devices", target.deviceId, "data") ||
    !d.name.startsWith("Omnyo-")
  )
    throw Error("Dedicated simulator required");

  const paired = Object.values(result.pairs).some((p) =>
    [p.watch.udid, p.phone.udid].includes(d.udid),
  );

  return { ...d, paired };
}

async function transport(port: number, signal: AbortSignal) {
  const device = "emulator-" + port;
  const list = await invoke(adb, ["devices", "-l"], signal);
  const match = list.split("\n").find((l) => l.split(/\s+/)[0] === device && /\sdevice\s/.test(l));
  const id = /transport_id:(\d+)/.exec(match ?? "")?.[1];

  if (!id) throw Error("Android transport missing");

  return id;
}

async function listener(pid: number, port: number, signal: AbortSignal) {
  const pids = await invoke(
    "/usr/sbin/lsof",
    ["-nP", "-t", "-iTCP:" + port, "-sTCP:LISTEN"],
    signal,
  );

  return pids === String(pid);
}

async function fingerprint(r: Launch, signal: AbortSignal, port: number | null): Promise<Boot> {
  const found = findBoot(await processes(signal), r);
  const row = found[0];

  if (found.length !== 1 || !row) throw Error("Ambiguous boot");
  const { pid, startedAt } = row;

  if (r.backend === "apple") {
    const dev = await simulator(r, signal);

    if (dev.paired || dev.state !== "Booted") throw Error("Not an isolated boot");

    const file = await stat(join(dev.dataPath, "var/run/launchd_bootstrap.plist"), {
      bigint: true,
    });

    return {
      pid,
      startedAt,
      port: null,
      generation: String(file.ino) + "-" + String(file.birthtimeNs),
    };
  }

  if (
    port === null ||
    !row.command.split(/\s+/).includes("-no-window") ||
    !(await listener(pid, port, signal))
  )
    throw Error("Unverified Android instance");
  const id = await transport(port, signal);

  const bootId = await invoke(
    adb,
    ["-t", id, "shell", "cat", "/proc/sys/kernel/random/boot_id"],
    signal,
  );

  if (!/^[a-f0-9-]{36}$/.test(bootId)) throw Error("Android boot unknown");

  return { pid, startedAt, port, generation: id + "-" + bootId };
}

function sameBoot(a: Boot, b: Boot) {
  return (
    a.pid === b.pid &&
    a.startedAt === b.startedAt &&
    a.generation === b.generation &&
    a.port === b.port
  );
}

export function hasViewer(command: string, backend: Launch["backend"]) {
  if (/(?:^|\/)(?:maestro|lldb|debugserver)(?:\s|$)/.test(command)) return true;

  return backend === "apple"
    ? /(?:^|\/)(?:DeviceHub|Simulator|xcodebuild|xctest|Xcode(?! Service))(?:\s|$)/.test(command)
    : /(?:^|\/)(?:scrcpy|studio)(?:\s|$)/.test(command);
}

export async function guardedStop(
  check: () => Promise<string | null>,
  issue: () => Promise<void>,
  confirmed: () => Promise<boolean>,
) {
  if ((await check()) !== null) return "uncertain" as const;
  await issue();

  return (await confirmed()) ? ("stopped" as const) : ("uncertain" as const);
}

// Persist a host receipt only after observing the off -> on transition.
// Keep a single-use dispatch marker across crashes and plugin reloads.
export function nativeDevices(root: string, signal: AbortSignal) {
  const directory = join(root, "device-receipts");

  function encode(r: Owned) {
    return JSON.stringify([
      r.hostId,
      r.backend,
      r.deviceId,
      r.id,
      r.boot.pid,
      r.boot.startedAt,
      r.boot.generation,
      r.boot.port,
    ]);
  }

  function receipt(r: Launch) {
    return join(directory, r.id + ".json");
  }

  async function start(r: Launch): Promise<Boot> {
    if (process.platform !== "darwin") throw Error("macOS required");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(receipt(r) + ".intent", JSON.stringify(r), { flag: "wx", mode: 0o600 });

    if (findBoot(await processes(signal), r).length) throw Error("Existing boot is protected");
    let port: number | null = null;
    let childPid: number | undefined;

    if (r.backend === "apple") {
      const dev = await simulator(r, signal);

      if (dev.paired || dev.state !== "Shutdown")
        throw Error("Only an off, unpaired device may start");
      await invoke(slim, ["--boot-timeout", "2m", "boot", r.deviceId], signal, 130000);
    } else {
      if (!/^Omnyo_[A-Za-z0-9_-]+$/.test(r.deviceId)) throw Error("Dedicated AVD required");
      const avdHome = join(homedir(), ".android/avd");
      const avdDir = join(avdHome, r.deviceId + ".avd");

      if (
        (await realpath(avdDir)) !== avdDir ||
        !(await readFile(join(avdHome, r.deviceId + ".ini"), "utf8"))
          .split("\n")
          .includes("path=" + avdDir)
      )
        throw Error("Unverified AVD");
      const list = await invoke(adb, ["devices"], signal);
      const ports = Array.from({ length: 64 }, (_, i) => 5554 + i * 2);
      port = ports.find((p) => !list.includes("emulator-" + p)) ?? null;

      if (port === null) throw Error("No port available");

      const child = spawn(
        emulator,
        [
          "-avd",
          r.deviceId,
          "-port",
          String(port),
          "-no-window",
          "-no-audio",
          "-no-boot-anim",
          "-no-snapshot",
          "-gpu",
          "swiftshader_indirect",
        ],
        {
          detached: true,
          stdio: "ignore",
          env: { ...process.env, ANDROID_HOME: sdk, ANDROID_AVD_HOME: avdHome },
        },
      );

      let failed = false;
      child.once("error", () => {
        failed = true;
      });
      child.unref();
      childPid = child.pid;

      for (let i = 0; i < 60; i++) {
        await delay(1500, undefined, { signal });

        if (failed || child.exitCode !== null || !childPid) throw Error("Emulator exited");
        const id = await transport(port, signal).catch(() => null);

        if (
          id &&
          (await invoke(adb, ["-t", id, "shell", "getprop", "sys.boot_completed"], signal).catch(
            () => "",
          )) === "1"
        )
          break;

        if (i === 59) throw Error("Emulator boot timeout");
      }
    }

    const boot = await fingerprint(r, signal, port);

    if (childPid !== undefined && childPid !== boot.pid)
      throw Error("Android launch identity changed");
    await writeFile(receipt(r), encode({ ...r, boot }), { flag: "wx", mode: 0o600 });

    return boot;
  }

  async function off(r: Launch) {
    if (findBoot(await processes(signal), r).length) return false;

    return r.backend === "android" || (await simulator(r, signal)).state === "Shutdown";
  }

  async function check(r: Owned) {
    if (process.platform !== "darwin") return "unsupported";
    const record = await readFile(receipt(r), "utf8");

    if (record !== encode(r)) return "foreign";
    const rows = await processes(signal);

    if (!findBoot(rows, r).length) return (await off(r)) ? "gone" : "unknown";

    if (!sameBoot(r.boot, await fingerprint(r, signal, r.boot.port))) return "changed";

    if (rows.some((p) => hasViewer(p.command, r.backend))) return "viewer-or-test";

    if (r.backend === "apple") {
      const clients = await invoke(
        "/usr/bin/xcrun",
        ["simctl", "spawn", r.deviceId, "launchctl", "list"],
        signal,
      );

      if (
        !clients.includes("SpringBoard") ||
        clients
          .split("\n")
          .some((l) =>
            /^\d+\s+.*(?:UIKitApplication:(?!com\.apple\.(?:Spotlight|chrono\.WidgetRenderer-Default)\[)|xctest|testmanagerd\.runner|debugserver|application\.)/i.test(
              l,
            ),
          )
      )
        return "guest-busy";

      if (
        rows.some(
          (p) =>
            p.command.includes(r.deviceId) &&
            p.pid !== r.boot.pid &&
            /(?:simctl|xctrace|recordVideo|\.app\/)/.test(p.command),
        )
      )
        return "client";
    } else {
      const id = await transport(r.boot.port!, signal);

      if (rows.some((p) => /(?:^|\/)adb\s+(?!.*fork-server)/.test(p.command))) return "client";
      const shell = (...args: string[]) => invoke(adb, ["-t", id, "shell", ...args], signal);

      if ((await shell("getprop", "sys.boot_completed")) !== "1") return "booting";

      const packages = (await shell("pm", "list", "packages", "-3"))
        .split("\n")
        .filter(Boolean)
        .map((l) => l.replace(/^package:/, ""));

      const tasks = await shell("ps", "-A", "-o", "NAME");

      if (
        !tasks.includes("system_server") ||
        packages.some((p) => tasks.includes(p)) ||
        tasks
          .split("\n")
          .some((l) => /^(?:sh|su|screenrecord|monkey|uiautomator|gdbserver)$/.test(l))
      )
        return "guest-busy";
      const forwarded = await invoke(adb, ["forward", "--list"], signal);

      if (
        forwarded.includes("emulator-" + r.boot.port) ||
        (await invoke(adb, ["-t", id, "reverse", "--list"], signal))
      )
        return "client";
    }

    return null;
  }

  async function stop(r: Owned) {
    return guardedStop(
      () => check(r),
      async () => {
        await writeFile(receipt(r) + ".dispatch", "1", { flag: "wx", mode: 0o600 });

        if (!sameBoot(r.boot, await fingerprint(r, signal, r.boot.port)))
          throw Error("Replaced boot");

        if (r.backend === "apple") await invoke(slim, ["shutdown", r.deviceId], signal, 30000);
        else await invoke(adb, ["-s", "emulator-" + r.boot.port, "emu", "kill"], signal);
      },
      async () => {
        for (let i = 0; i < 30; i++) {
          if (await off(r)) return true;
          await delay(1000, undefined, { signal });
        }

        return false;
      },
    );
  }

  return { start, check, stop, off };
}
