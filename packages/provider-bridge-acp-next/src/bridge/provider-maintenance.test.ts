import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseAntigravityUsage } from "../acp/antigravity-usage.js";
import {
  CURSOR_ACP_MAINTENANCE,
  __testing,
  getAcpProviderHealth,
  getAcpProviderInstallationRun,
  getAcpProviderInstallationStatus,
  getAcpProviderUsage,
} from "../acp/provider-maintenance.js";

function cursorMissingInstallationStatus() {
  return {
    executableName: "cursor-agent",
    executablePath: null,
    installed: false,
    installSource: "notInstalled" as const,
    currentVersion: null,
    latestVersion: null,
    minimumSupportedVersion: null,
    npmPackageName: null,
    npmGlobalPackageVersion: null,
    installAction: {
      kind: "install" as const,
      label: "Install" as const,
      command: "install Cursor",
    },
    needsUpdate: false,
    versionUnsupported: false,
  };
}

describe("ACP provider maintenance", () => {
  it("normalizes Cursor plan and spend limits without reading daemon state", () => {
    expect(
      __testing.normalizeUsage(
        {
          billingCycleEnd: "1767225600000",
          planUsage: { totalPercentUsed: 72.2 },
          spendLimitUsage: {
            overallUsed: "1250",
            overallLimit: "5000",
          },
        },
        { planInfo: { planName: "Pro" } },
        "cursor@example.com",
      ),
    ).toEqual({
      status: "ok",
      accountEmail: "cursor@example.com",
      planLabel: "Pro",
      windows: [
        {
          label: "Plan usage",
          usedPercent: 72,
          resetsAt: "2026-01-01T00:00:00.000Z",
        },
        {
          label: "On-demand spend",
          usedPercent: 25,
          resetsAt: "2026-01-01T00:00:00.000Z",
          cost: { usedUsdCents: 1250, limitUsdCents: 5000 },
        },
      ],
    });
  });

  it("offers the installer only through a fresh matching action", () => {
    expect(
      __testing.buildProviderInstallationRun(
        cursorMissingInstallationStatus(),
        {
          maintenance: CURSOR_ACP_MAINTENANCE,
          command: "cursor-agent",
          action: "install",
        },
      ),
    ).toMatchObject({
      available: true,
      command: { command: "sh" },
      verification: { kind: "installed" },
    });
    expect(
      __testing.buildProviderInstallationRun(
        { ...cursorMissingInstallationStatus(), installAction: null },
        { maintenance: undefined, command: "opencode", action: "install" },
      ),
    ).toEqual({
      available: false,
      message: "opencode install is not available on this host.",
    });
    expect(
      __testing.buildProviderInstallationRun(
        cursorMissingInstallationStatus(),
        {
          maintenance: undefined,
          command: "opencode",
          action: "install",
        },
      ),
    ).toEqual({
      available: false,
      message: "opencode install is not available on this host.",
    });
  });

  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createFakeAgyBinary(versionOutput: string): {
    command: string;
    env: NodeJS.ProcessEnv;
  } {
    const dir = mkdtempSync(path.join(tmpdir(), "omnyo-agy-maint-"));
    tempDirs.push(dir);
    const binPath = path.join(dir, "agy");
    writeFileSync(binPath, `#!/bin/sh\necho "${versionOutput}"\n`, "utf8");
    chmodSync(binPath, 0o755);

    return {
      command: binPath,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` },
    };
  }

  it("flags Antigravity versions older than 1.5.1 as unsupported_version and reports unsupported usage", async () => {
    const { command, env } = createFakeAgyBinary("antigravity 1.5.0");

    const health = await getAcpProviderHealth({
      maintenance: undefined,
      command,
      dialectId: "antigravity",
      env,
    });

    expect(health).toMatchObject({
      supported: true,
      health: {
        status: "unsupported_version",
        installedVersion: "1.5.0",
        minimumSupportedVersion: "1.5.1",
        loginCommand: "agy acp --login",
      },
    });
    expect(health.supported ? health.health.statusMessage : null).toContain(
      "1.5.1",
    );

    const installation = await getAcpProviderInstallationStatus({
      maintenance: undefined,
      command,
      dialectId: "antigravity",
      env,
    });

    expect(installation).toMatchObject({
      installed: true,
      currentVersion: "1.5.0",
      minimumSupportedVersion: "1.5.1",
      versionUnsupported: true,
      needsUpdate: true,
      installAction: {
        kind: "update",
        label: "Update",
      },
    });

    const usage = await getAcpProviderUsage({
      maintenance: undefined,
      command,
      dialectId: "antigravity",
      env,
    });

    expect(usage).toEqual({ supported: false });
  });

  it("reads official quota windows without reading credentials or invoking a prompt", async () => {
    const { command, env } = createFakeAgyBinary("1.5.28");

    const output = JSON.stringify({
      status: "SUCCESS",
      response:
        "Gemini Models\tWeekly Limit Remaining\t27%\t2026-01-01T00:00:00Z\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t\n",
    });

    writeFileSync(
      command,
      '#!/bin/sh\ncase "$*" in\n--version) echo 1.5.28;;\n"login --status") exit 0;;\n"usage --json") echo stderr >&2; printf "%s" \'' +
        output +
        "';;\n*) exit 7;;\nesac\n",
    );

    const target = {
      maintenance: undefined,
      dialectId: "antigravity",
      command,
      env,
    };

    expect(await getAcpProviderHealth(target)).toMatchObject({
      health: { status: "ready" },
    });
    expect(await getAcpProviderUsage(target)).toMatchObject({
      supported: true,
      usage: {
        status: "ok",
        windows: [
          {
            label: "Gemini Models · Weekly",
            usedPercent: 73,
            resetsAt: "2026-01-01T00:00:00Z",
          },
          {
            label: "Claude and GPT models · Five Hour",
            usedPercent: 0,
            resetsAt: null,
          },
        ],
      },
    });
  });

  it.each([
    "",
    "private diagnostic",
    "Gemini\tWeekly Limit Remaining\t105%\t",
    "Gemini\tWeekly Limit Remaining\t3\t",
    "Gemini\tWeekly Limit Remaining\t7%\tinvalid",
  ])(
    "rejects malformed or count-only output without disclosing it",
    (response) => {
      const usage = parseAntigravityUsage(
        JSON.stringify({ status: "SUCCESS", response }),
      );

      expect(usage.status).toBe("error");
      expect(JSON.stringify(usage)).not.toContain("private diagnostic");
    },
  );

  it("preserves verified sign-in when quota output is unavailable", async () => {
    const { command, env } = createFakeAgyBinary("1.5.28");
    writeFileSync(
      command,
      '#!/bin/sh\ncase "$*" in\n--version) echo 1.5.28;;\n"login --status") exit 0;;\n"usage --json") echo private;;\n*) exit 7;;\nesac\n',
    );

    const result = await getAcpProviderUsage({
      maintenance: undefined,
      dialectId: "antigravity",
      command,
      env,
    });

    expect(result).toMatchObject({
      usage: { status: "error", signedIn: true },
    });
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("reports signed out and suppresses raw errors", async () => {
    const { command, env } = createFakeAgyBinary("1.5.28");
    writeFileSync(
      command,
      '#!/bin/sh\ncase "$*" in\n--version) echo 1.5.28;;\n"login --status") exit 1;;\n*) echo private >&2; exit 7;;\nesac\n',
    );

    const target = {
      maintenance: undefined,
      dialectId: "antigravity",
      command,
      env,
    };

    expect(await getAcpProviderHealth(target)).toMatchObject({
      health: { status: "unauthenticated" },
    });
    expect(await getAcpProviderUsage(target)).toMatchObject({
      usage: { status: "unauthenticated" },
    });
  });

  it("offers only the official installer for a missing AGY binary", async () => {
    const { command, env } = createFakeAgyBinary("1.5.28");

    const target = {
      maintenance: undefined,
      dialectId: "antigravity",
      command: path.join(command, "missing", "agy"),
      env,
    };

    expect(await getAcpProviderInstallationStatus(target)).toMatchObject({
      installed: false,
      installAction: {
        kind: "install",
        command: expect.stringContaining(
          "https://antigravity.google/cli/install.",
        ),
      },
    });
    expect(
      await getAcpProviderInstallationRun({ ...target, action: "install" }),
    ).toMatchObject({ available: true, verification: { kind: "installed" } });
    expect(
      await getAcpProviderInstallationRun({
        ...target,
        command,
        action: "install",
      }),
    ).toMatchObject({ available: false });
  });

  it("reports Antigravity 1.5.20 as ready and version-supported", async () => {
    const { command, env } = createFakeAgyBinary("antigravity 1.5.20");

    const health = await getAcpProviderHealth({
      maintenance: undefined,
      command,
      dialectId: "antigravity",
      env,
    });

    expect(health).toMatchObject({
      supported: true,
      health: {
        status: "ready",
        installedVersion: "1.5.20",
        minimumSupportedVersion: "1.5.1",
        loginCommand: "agy acp --login",
      },
    });

    const installation = await getAcpProviderInstallationStatus({
      maintenance: undefined,
      command,
      dialectId: "antigravity",
      env,
    });

    expect(installation).toMatchObject({
      installed: true,
      currentVersion: "1.5.20",
      minimumSupportedVersion: "1.5.1",
      versionUnsupported: false,
      needsUpdate: false,
      installAction: null,
    });
  });

  it("uses PowerShell installer URL for Cursor on Windows", () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      process,
      "platform",
    );

    if (!originalDescriptor) throw new Error("Missing platform descriptor");

    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "win32",
    });

    try {
      expect(CURSOR_ACP_MAINTENANCE.installer()).toEqual({
        command: "powershell.exe",
        args: [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          "irm 'https://cursor.com/install?win32=true' | iex",
        ],
        displayCommand: "irm 'https://cursor.com/install?win32=true' | iex",
      });
    } finally {
      Object.defineProperty(process, "platform", originalDescriptor);
    }
  });

  it("does not assume generic ACP binary existence means ready without auth verification", async () => {
    const { command, env } = createFakeAgyBinary("generic-acp 1.0.0");

    const withoutProbe = await getAcpProviderHealth({
      maintenance: undefined,
      command,
      dialectId: "generic-acp",
      env,
    });

    expect(withoutProbe).toMatchObject({
      supported: true,
      health: {
        status: "unknown",
        installedVersion: "1.0.0",
      },
    });

    const unauthenticated = await getAcpProviderHealth({
      maintenance: undefined,
      command,
      dialectId: "generic-acp",
      env,
      checkAuthStatus: async () => "unauthenticated",
    });

    expect(unauthenticated).toMatchObject({
      supported: true,
      health: {
        status: "unauthenticated",
        installedVersion: "1.0.0",
      },
    });

    const authenticated = await getAcpProviderHealth({
      maintenance: undefined,
      command,
      dialectId: "generic-acp",
      env,
      checkAuthStatus: async () => "ready",
    });

    expect(authenticated).toMatchObject({
      supported: true,
      health: {
        status: "ready",
        installedVersion: "1.0.0",
      },
    });
  });
});
