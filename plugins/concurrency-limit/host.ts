import { execFile } from "node:child_process";
import { arch, availableParallelism, loadavg, totalmem } from "node:os";
import { promisify } from "node:util";
import { experimental_defineHostEntry } from "@omnyo/plugin-sdk/host";
import {
  concurrencyLimitHostContract,
  type MachineFacts,
  type MachineOs,
} from "./contract.js";

const run = promisify(execFile);

const PROBE_TIMEOUT_MS = 5_000;

function machineOs(platform: NodeJS.Platform): MachineOs {
  if (platform === "darwin") return "macos";

  if (platform === "win32") return "windows";

  return "linux";
}

async function probe(command: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run(command, args, {
      timeout: PROBE_TIMEOUT_MS,
      windowsHide: true,
    });

    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function hasFullXcode(os: MachineOs): Promise<boolean> {
  if (os !== "macos") return false;
  const developerDirectory = await probe("xcode-select", ["-p"]);

  return (
    developerDirectory !== null &&
    !developerDirectory.includes("CommandLineTools")
  );
}

export function hasIosRuntime(output: string | null): boolean {
  if (!output) return false;

  try {
    const data: unknown = JSON.parse(output);

    return (
      typeof data === "object" &&
      data !== null &&
      "runtimes" in data &&
      Array.isArray(data.runtimes) &&
      data.runtimes.some(
        (runtime: unknown) =>
          typeof runtime === "object" &&
          runtime !== null &&
          "isAvailable" in runtime &&
          runtime.isAvailable === true &&
          "identifier" in runtime &&
          typeof runtime.identifier === "string" &&
          runtime.identifier.startsWith(
            "com.apple.CoreSimulator.SimRuntime.iOS-",
          ),
      )
    );
  } catch {
    return false;
  }
}

export async function readMachineFacts(): Promise<MachineFacts> {
  const os = machineOs(process.platform);

  const [xcode, gpuNames, runtimes] = await Promise.all([
    hasFullXcode(os),
    probe("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"]),
    os === "macos"
      ? probe("xcrun", ["simctl", "list", "runtimes", "--json"])
      : null,
  ]);

  return {
    availableParallelism: availableParallelism(),
    totalMemoryBytes: totalmem(),
    os,
    arch: arch(),
    tools: {
      xcode,
      nvidiaGpu: gpuNames?.split(/\r?\n/u)[0]?.trim() || null,
      iosSimulator: xcode && hasIosRuntime(runtimes),
    },
  };
}

export default experimental_defineHostEntry({
  contract: concurrencyLimitHostContract,
  handlers: {
    getCapacity() {
      return { availableParallelism: availableParallelism() };
    },
    getLoadAverage() {
      return {
        loadavg1m: loadavg()[0] ?? 0,
        availableParallelism: availableParallelism(),
      };
    },
    getMachineFacts() {
      return readMachineFacts();
    },
  },
});
