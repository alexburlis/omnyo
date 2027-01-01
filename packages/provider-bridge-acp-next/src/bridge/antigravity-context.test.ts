import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED as reason } from "@omnyo/domain";
import * as host from "@omnyo/process-utils";
import * as kit from "@omnyo/provider-bridge-protocol/bridge-kit";
import { probeAcpAgent } from "../probe.js";
import { checkAcpLaunch } from "../acp/antigravity-context.js";
import * as approval from "../acp/antigravity-approvals.js";
import * as usage from "../acp/antigravity-usage.js";
import { getAcpProviderHealth } from "../acp/provider-maintenance.js";
import {
  createAcpBridgeTestEnv,
  executionOptions,
  launchProviderOptions,
} from "./bridge-test-harness.js";

let env: ReturnType<typeof createAcpBridgeTestEnv>;

beforeEach(() => {
  env = createAcpBridgeTestEnv();
});

afterEach(async () => {
  await env.cleanup();
  vi.restoreAllMocks();
});

function fixture() {
  return {
    dialectId: "antigravity",
    envVars: {
      FAKE_ACP_LAUNCH_LOG: join(env.workspaceDir, "launch.log"),
      FAKE_ACP_AGENT_VERSION: "1.5.28",
      FAKE_ACP_AUTH_METHODS: "cached_token",
      FAKE_ACP_MODEL_CONFIG: "1",
    },
  };
}

async function verifyBlocked() {
  const args = fixture();
  const providerOptions = launchProviderOptions(args);
  const version = vi.spyOn(kit, "readCliVersion");

  for (const response of [
    await env.sendModelList(args),
    await env.sendModelList({ ...args, modelLines: "model - Model" }),
  ]) {
    expect(response.error?.message).toContain(reason);
    expect(response.error?.data).not.toMatchObject({
      recovery: { kind: "authRequired" },
    });
  }

  await expect(env.startThread(args)).rejects.toThrow(reason);

  const resume = await env.rawRequest("thread/resume", {
    threadId: "destination",
    providerThreadId: "source",
    cwd: env.workspaceDir,
    instructionMode: "append",
    options: executionOptions({ providerOptions }),
  });

  expect(resume.error?.message).toContain(reason);

  const request = (method: string, extra = {}) =>
    env.rawRequest(method, {
      providerId: "acp-antigravity",
      providerOptions,
      ...extra,
    });

  expect((await request("provider/health")).result).toMatchObject({
    health: {
      status: "unknown",
      statusMessage: reason,
      loginCommand: null,
      canUpdate: false,
    },
  });

  const missing = await request("provider/health", {
    providerOptions: launchProviderOptions({
      agent: {
        command: join(env.workspaceDir, "missing", "AgY.exe"),
        args: ["acp"],
      },
    }),
  });

  expect(missing.result).toMatchObject({
    health: {
      status: "not_installed",
      statusMessage: reason,
      canInstall: false,
      loginCommand: null,
    },
  });
  expect((await request("provider/usage")).result).toMatchObject({
    usage: {
      status: "error",
      reason: "interactive_session_required",
      message: reason,
    },
  });
  expect((await request("provider/installation/status")).result).toMatchObject({
    installed: true,
    currentVersion: null,
    installAction: null,
  });
  expect(
    (await request("provider/installation/run", { action: "update" })).result,
  ).toEqual({
    available: false,
    message: reason,
  });
  expect(version).not.toHaveBeenCalled();
  expect(existsSync(args.envVars.FAKE_ACP_LAUNCH_LOG)).toBe(false);
}

it("prevents CLI checks, ACP discovery, installation and execution in the background", async () => {
  vi.spyOn(host, "hasInteractiveWindowsSession").mockResolvedValue(false);
  await verifyBlocked();
  const { providerThreadId } = await env.startThread();
  await env.completeTurnWith(providerThreadId, "echo-auth-method");
  expect(env.agentMessageTexts()).toContain("auth-method:none");
}, 20000);

it.runIf(process.platform === "win32")(
  "checks the actual Windows launcher against a fake ACP agent",
  async () => {
    if (await host.hasInteractiveWindowsSession()) {
      expect((await env.sendModelList(fixture())).error).toBeUndefined();
    } else {
      await verifyBlocked();
    }
  },
  20000,
);

it("recognizes AGY paths without a dialect, including the capability probe", async () => {
  vi.spyOn(host, "hasInteractiveWindowsSession").mockResolvedValue(false);

  for (const name of ["agy", "C:\\bin\\AGY.EXE", "bin/agy.CMD", "agy.bat"])
    await expect(checkAcpLaunch(name, "generic")).rejects.toThrow(reason);
  expect(
    await probeAcpAgent({
      command: join(env.workspaceDir, "AgY.exe"),
      args: [],
      cwd: env.workspaceDir,
    }),
  ).toEqual({ reachable: false, reason });
});

it("guards registered Antigravity wrappers with an unrelated executable and dialect", async () => {
  vi.spyOn(host, "hasInteractiveWindowsSession").mockResolvedValue(false);
  const { envVars } = fixture();
  const providerId = "acp-antigravity";

  const providerOptions = {
    ...launchProviderOptions({ envVars, dialectId: "generic" }),
    acpProviderId: providerId,
  };

  const models = await env.rawRequest("model/list", { providerOptions });

  const start = await env.rawRequest("thread/start", {
    threadId: "wrapper",
    instructionMode: "append",
    cwd: env.workspaceDir,
    options: executionOptions({ providerOptions }),
  });

  const health = await env.rawRequest("provider/health", {
    providerId,
    providerOptions,
  });

  expect(models.error?.message).toContain(reason);
  expect(start.error?.message).toContain(reason);
  expect(health.result).toMatchObject({ health: { statusMessage: reason } });
  expect(existsSync(envVars.FAKE_ACP_LAUNCH_LOG)).toBe(false);
});

it("keeps interactive discovery and turns working and refuses cached models on a blocked worker", async () => {
  const allowed = vi
    .spyOn(host, "hasInteractiveWindowsSession")
    .mockResolvedValue(true);

  const args = fixture();

  expect((await env.sendModelList(args)).error).toBeUndefined();
  const { providerThreadId } = await env.startThread(args);
  await env.completeTurnWith(providerThreadId, "echo-auth-method");
  expect(env.agentMessageTexts()).toContain("auth-method:cached_token");
  const log = args.envVars.FAKE_ACP_LAUNCH_LOG;
  const launches = readFileSync(log, "utf8");
  expect(launches.trim().split("\n")).toHaveLength(2);
  allowed.mockResolvedValue(false);
  expect((await env.sendModelList(args)).error?.message).toContain(reason);
  expect(readFileSync(log, "utf8")).toBe(launches);
}, 20000);

it("reports verified sign-in only after a positive interactive login status", async () => {
  vi.spyOn(host, "hasInteractiveWindowsSession").mockResolvedValue(true);
  vi.spyOn(kit, "readCliVersion").mockResolvedValue("1.5.28");
  vi.spyOn(approval, "inspectAntigravityApprovals").mockResolvedValue(null);

  const status = vi
    .spyOn(usage, "antigravityLoginStatus")
    .mockResolvedValue(null);

  const command = join(
    env.workspaceDir,
    process.platform === "win32" ? "agy.exe" : "agy",
  );

  writeFileSync(command, "inert fixture", { mode: 0o700, flag: "wx" });
  const args = { command, dialectId: "antigravity", maintenance: undefined };
  expect(await getAcpProviderHealth(args)).not.toHaveProperty(
    "health.signedIn",
  );
  status.mockResolvedValue("ready");
  expect(await getAcpProviderHealth(args)).toMatchObject({
    health: { status: "ready", signedIn: true },
  });
});

it("does not turn a failed ACP transport into a login prompt", async () => {
  vi.spyOn(host, "hasInteractiveWindowsSession").mockResolvedValue(true);
  const args = fixture();

  const response = await env.sendModelList({
    ...args,
    envVars: { ...args.envVars, FAKE_ACP_AUTH_TRANSPORT_ERROR: "1" },
  });

  expect(response.error?.message).toContain("Transport disconnected");
  expect(JSON.stringify(response.error)).not.toMatch(/authRequired|sign in/iu);
}, 20000);
