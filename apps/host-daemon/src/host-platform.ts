import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { HostPlatform } from "@omnyo/host-daemon-contract";
import { shouldCreateProcessGroup } from "@omnyo/process-utils";
import { z } from "zod";

export function supportsManagedCommands(): boolean {
  return (
    process.platform === "win32" ||
    ((process.platform === "linux" || process.platform === "darwin") &&
      shouldCreateProcessGroup())
  );
}

const windowsBootProbe = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OmnyoBoot {
    [DllImport("ntdll.dll")]
    private static extern int NtQuerySystemInformation(int kind, [Out] byte[] data, int length, out int returned);
    public static Guid Read() {
        var data = new byte[32];
        int returned;
        if (NtQuerySystemInformation(90, data, data.Length, out returned) != 0 || returned != data.Length)
            throw new InvalidOperationException("SystemBootEnvironmentInformation unavailable");
        Array.Resize(ref data, 16);
        return new Guid(data);
    }
}
'@
[OmnyoBoot]::Read().ToString("D")
`;

async function windowsBootId() {
  const { stdout } = await promisify(execFile)(
    join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    ["-NoLogo", "-NonInteractive", "-NoProfile", "-Command", windowsBootProbe],
    { timeout: 4_000, windowsHide: true, maxBuffer: 8_192 },
  );

  return stdout;
}

export async function managedCommandBootId(): Promise<string | undefined> {
  if (
    process.platform !== "linux" &&
    process.platform !== "darwin" &&
    process.platform !== "win32"
  )
    return undefined;

  const raw =
    process.platform === "win32"
      ? await windowsBootId()
      : process.platform === "linux"
        ? await readFile("/proc/sys/kernel/random/boot_id", "utf8")
        : (
            await promisify(execFile)(
              "/usr/sbin/sysctl",
              ["-n", "kern.bootsessionuuid"],
              {
                timeout: 2_000,
              },
            )
          ).stdout;

  const bootId = z.uuid().parse(raw.trim().toLowerCase());

  if (/^[0-]+$|^[f-]+$/u.test(bootId)) throw new Error("Missing boot identity");

  return bootId;
}

export function resolveHostPlatform(
  nodePlatform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): HostPlatform {
  if (nodePlatform === "darwin") return "darwin";

  if (nodePlatform === "linux") {
    const isWsl = env.WSL_DISTRO_NAME != null || env.WSL_INTEROP != null;

    return isWsl ? "wsl" : "linux";
  }

  if (nodePlatform === "win32") return "win32";

  return "unknown";
}
