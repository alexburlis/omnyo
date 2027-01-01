import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

// SAFETY: Check a child inheriting the launcher's logon token, never the active desktop or a provider-supplied environment.
const script = [
  "$ErrorActionPreference = 'Stop'",
  "$session = [Diagnostics.Process]::GetCurrentProcess().SessionId",
  "$identity = [Security.Principal.WindowsIdentity]::GetCurrent()",
  "$principal = [Security.Principal.WindowsPrincipal]::new($identity)",
  "$interactive = [Security.Principal.SecurityIdentifier]::new('S-1-5-4')",
  "if ($session -gt 0 -and $principal.IsInRole($interactive)) { [Console]::Write('interactive') } else { [Console]::Write('background') }",
].join("; ");

let pending;

async function checkSession() {
  const root = process.env.SystemRoot;

  if (!root || !/^[a-z]:\\/iu.test(root)) return null;

  try {
    const { stdout } = await exec(
      win32.join(
        root,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      {
        cwd: root,
        env: { SystemRoot: root, WINDIR: root },
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 4096,
      },
    );

    if (stdout === "interactive") return true;

    if (stdout === "background") return false;
  } catch {
    // SAFETY: Unknown is unsafe. A later request can retry a failed helper.
  }

  return null;
}

/** The process logon is stable for its lifetime. Share simultaneous probes. */
export async function hasInteractiveWindowsSession() {
  if (process.platform !== "win32") return true;
  pending ??= checkSession().then((result) => {
    if (result === null) pending = undefined;

    return result === true;
  });

  return pending;
}
