import { describe, expect, it, vi } from "vitest";
import { ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED } from "@omnyo/domain";
import type { ProviderHealth } from "@omnyo/host-daemon-contract";
import {
  NEGATIVE_READINESS_TTL_MS,
  PROVISIONING_READINESS_TTL_MS,
  READY_READINESS_TTL_MS,
  UNVERIFIED_HEALTH_TTL_MS,
  checkMachineReadinessForPreflight,
  createMachineReadinessService,
  getMachineReadinessService,
  initialMachineReadinessState,
  invalidateReadiness,
  mapProviderHealthToReadinessEvent,
  recordProviderAuthFailure,
  toMachineReadinessApiError,
  transitionMachineReadiness,
  type MachineReadinessEvent,
} from "./machine-readiness.js";

const BASE_HEALTH: ProviderHealth = {
  status: "ready",
  statusMessage: null,
  accountEmail: "dev@example.com",
  planLabel: null,
  installedVersion: "1.5.28",
  minimumSupportedVersion: "1.5.1",
  canInstall: true,
  canUpdate: true,
  loginCommand: "agy acp --login",
  localLoginCommand: null,
};

describe("MachineReadinessService state machine", () => {
  it("keeps negative readiness TTL at zero to prevent stale 5-minute auth failures", () => {
    expect(NEGATIVE_READINESS_TTL_MS).toBe(0);
    expect(READY_READINESS_TTL_MS).toBeGreaterThan(0);
  });

  it("transitions exhaustively across every readiness phase", () => {
    const s0 = initialMachineReadinessState(0);
    expect(s0).toEqual({
      phase: "unknown",
      invalidationEpoch: 0,
      reason: null,
    });

    const s1 = transitionMachineReadiness(s0, {
      type: "probe_started",
      at: 100,
    });

    expect(s1).toEqual({
      phase: "probing",
      invalidationEpoch: 0,
      startedAt: 100,
    });

    const s2 = transitionMachineReadiness(s1, {
      type: "probe_succeeded",
      epoch: 0,
      at: 120,
      readyTtlMs: 60_000,
    });

    expect(s2).toEqual({
      phase: "ready",
      invalidationEpoch: 0,
      checkedAt: 120,
      expiresAt: 60_120,
    });

    const s3 = transitionMachineReadiness(s2, {
      type: "invalidated",
      reason: "ui_login",
    });

    expect(s3).toEqual({
      phase: "unknown",
      invalidationEpoch: 1,
      reason: "ui_login",
    });

    const s4 = transitionMachineReadiness(s3, {
      type: "provisioning_started",
      epoch: 1,
      at: 200,
      reason: "CLI missing",
      actionableNextStep: "Wait for install.",
    });

    expect(s4.phase).toBe("provisioning");

    const s5 = transitionMachineReadiness(s4, {
      type: "provisioning_completed",
      epoch: 1,
      at: 300,
      readyTtlMs: 60_000,
    });

    expect(s5.phase).toBe("ready");

    const s6 = transitionMachineReadiness(s5, {
      type: "probe_blocked",
      epoch: 1,
      at: 400,
      code: "auth_expired",
      reason: "Expired",
      actionableNextStep: "Run login.",
    });

    expect(s6).toEqual({
      phase: "blocked_actionable",
      invalidationEpoch: 1,
      checkedAt: 400,
      code: "auth_expired",
      reason: "Expired",
      actionableNextStep: "Run login.",
    });

    const s7 = transitionMachineReadiness(s6, {
      type: "provisioning_failed",
      epoch: 1,
      at: 500,
      reason: "Install crashed",
      actionableNextStep: "Retry manually.",
    });

    expect(s7.phase).toBe("unhealthy");
  });

  it("drops stale in-flight probe results after an invalidation epoch bump", async () => {
    let now = 1_000;

    const service = createMachineReadinessService({
      now: () => now,
      readyTtlMs: 60_000,
    });

    const key = { hostId: "host-a", providerId: "agy" };

    let resolveStaleProbe!: (event: MachineReadinessEvent) => void;

    const staleProbe = service.probe(
      key,
      () =>
        new Promise<MachineReadinessEvent>((resolve) => {
          resolveStaleProbe = resolve;
        }),
    );

    now = 2_000;
    service.invalidate({
      hostId: "host-a",
      providerId: "agy",
      reason: "user_signed_in",
    });

    const freshProbe = service.probe(key, async (epoch) => ({
      type: "probe_succeeded",
      epoch,
      at: now,
      readyTtlMs: 60_000,
    }));

    expect((await freshProbe).phase).toBe("ready");

    resolveStaleProbe({
      type: "probe_blocked",
      epoch: 0,
      at: 1_500,
      code: "auth_missing",
      reason: "Not signed in at 10:12",
      actionableNextStep: "Run agy acp --login",
    });
    await staleProbe;

    expect(service.get(key)).toMatchObject({
      phase: "ready",
      invalidationEpoch: 1,
    });
  });

  it("immediately invalidates auth failures and notifies listeners", () => {
    let now = 1_000;

    const service = createMachineReadinessService({
      now: () => now,
      readyTtlMs: 60_000,
    });

    const listener = vi.fn();
    service.onInvalidate(listener);

    const key = { hostId: "host-a", providerId: "agy" };
    service.recordHealth(key, BASE_HEALTH);
    expect(service.isFreshReady(key)).toBe(true);

    now = 1_500;
    const failed = service.recordProviderAuthFailure(key, "401 unauthorized");
    expect(failed).toMatchObject({
      phase: "blocked_actionable",
      code: "auth_expired",
      invalidationEpoch: 1,
      reason: "401 unauthorized",
    });
    expect(service.isFreshReady(key)).toBe(false);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "host-a",
        providerId: "agy",
        reason: "401 unauthorized",
      }),
    );
  });

  it("maps health statuses into actionable blocked or provisioning events", () => {
    const authMissing = mapProviderHealthToReadinessEvent({
      providerId: "agy",
      health: { ...BASE_HEALTH, status: "unauthenticated" },
      epoch: 0,
      at: 100,
      readyTtlMs: 60_000,
    });

    expect(authMissing).toMatchObject({
      type: "probe_blocked",
      code: "auth_missing",
      actionableNextStep: expect.stringContaining("agy acp --login"),
    });

    const missingWithAutoInstall = mapProviderHealthToReadinessEvent({
      providerId: "agy",
      health: { ...BASE_HEALTH, status: "not_installed" },
      epoch: 0,
      at: 100,
      readyTtlMs: 60_000,
      autoInstallEnabled: true,
    });

    expect(missingWithAutoInstall).toMatchObject({
      type: "provisioning_started",
    });

    const missingWithoutAutoInstall = mapProviderHealthToReadinessEvent({
      providerId: "agy",
      health: { ...BASE_HEALTH, status: "not_installed" },
      epoch: 0,
      at: 100,
      readyTtlMs: 60_000,
      autoInstallEnabled: false,
    });

    expect(missingWithoutAutoInstall).toMatchObject({
      type: "probe_blocked",
      code: "cli_missing",
    });
  });

  it.each(["unknown", "not_installed"] as const)(
    "blocks noninteractive AGY without login advice for %s",
    (status) => {
      const service = createMachineReadinessService();
      const key = { hostId: "host-win", providerId: "acp-antigravity" };

      const state = service.recordHealth(
        key,
        {
          ...BASE_HEALTH,
          status,
          statusMessage: `Worker: ${ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED}`,
        },
        { autoInstallEnabled: true },
      );

      expect(state).toMatchObject({
        phase: "blocked_actionable",
        code: "prerequisite_failed",
        reason: ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED,
      });

      if (state.phase !== "blocked_actionable") return;

      const error = toMachineReadinessApiError(
        { kind: "blocked_actionable", state },
        key,
      );

      expect(error.body.code).toBe("machine_readiness_blocked");
      expect(error.body.message).toContain("interactive Windows session");
      expect(error.body.message).not.toContain("agy acp --login");
      expect(service.recordHealth(key, BASE_HEALTH).phase).toBe("ready");
    },
  );

  it("memoizes warm ready hosts and re-probes negative states immediately on preflight", async () => {
    const db = {};

    const deps = {
      db,
      hub: { hasDaemonForHost: () => true },
      pluginHostArtifacts: new Map(),
      providerRegistry: {
        get: () => ({
          pluginId: "provider-agy",
          info: { maintenance: { health: true } },
        }),
        disabledProviderIds: () => new Set<string>(),
      },
      logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
    } as unknown as Parameters<typeof checkMachineReadinessForPreflight>[0];

    let signedIn = false;

    const probeHealth = vi.fn(async () => ({
      supported: true as const,
      health: {
        ...BASE_HEALTH,
        status: signedIn ? ("ready" as const) : ("unauthenticated" as const),
      },
    }));

    const first = await checkMachineReadinessForPreflight(deps, {
      hostId: "host-a",
      providerId: "agy",
      projectId: "proj-1",
      autoInstallEnabled: false,
      probeHealth,
    });

    expect(first.kind).toBe("blocked_actionable");

    if (first.kind === "blocked_actionable") {
      const apiError = toMachineReadinessApiError(first, {
        hostId: "host-a",
        providerId: "agy",
        projectId: "proj-1",
      });

      expect(apiError.status).toBe(409);
      expect(apiError.body.code).toBe("provider_auth_required");
      expect(apiError.body.message).toContain("agy acp --login");
    }

    signedIn = true;

    const second = await checkMachineReadinessForPreflight(deps, {
      hostId: "host-a",
      providerId: "agy",
      projectId: "proj-1",
      autoInstallEnabled: false,
      probeHealth,
    });

    expect(second.kind).toBe("ready");
    expect(probeHealth).toHaveBeenCalledTimes(2);

    const third = await checkMachineReadinessForPreflight(deps, {
      hostId: "host-a",
      providerId: "agy",
      projectId: "proj-1",
      autoInstallEnabled: false,
      probeHealth,
    });

    expect(third.kind).toBe("ready");
    expect(probeHealth).toHaveBeenCalledTimes(2);

    recordProviderAuthFailure(
      deps,
      { hostId: "host-a", providerId: "agy", projectId: "proj-1" },
      "token revoked",
    );
    expect(
      getMachineReadinessService(db).isFreshReady({
        hostId: "host-a",
        providerId: "agy",
        projectId: "proj-1",
      }),
    ).toBe(false);

    invalidateReadiness(deps, { hostId: "host-a", reason: "manual_retry" });
    expect(
      getMachineReadinessService(db).get({
        hostId: "host-a",
        providerId: "agy",
        projectId: "proj-1",
      }).phase,
    ).toBe("unknown");
  });

  it("triggers provisioning callback when CLI is missing and auto-install is enabled", async () => {
    const db = {};

    const deps = {
      db,
      hub: { hasDaemonForHost: () => true },
      pluginHostArtifacts: new Map(),
      providerRegistry: {
        get: () => ({
          pluginId: "provider-agy",
          info: { maintenance: { health: true } },
        }),
        disabledProviderIds: () => new Set<string>(),
      },
      logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
    } as unknown as Parameters<typeof checkMachineReadinessForPreflight>[0];

    const onProvisioningStarted = vi.fn();

    const result = await checkMachineReadinessForPreflight(deps, {
      hostId: "host-b",
      providerId: "agy",
      autoInstallEnabled: true,
      onProvisioningStarted,
      probeHealth: async () => ({
        supported: true,
        health: { ...BASE_HEALTH, status: "not_installed" },
      }),
    });

    expect(result.kind).toBe("provisioning");
    expect(onProvisioningStarted).toHaveBeenCalledTimes(1);

    if (result.kind === "provisioning") {
      const apiError = toMachineReadinessApiError(result, {
        hostId: "host-b",
        providerId: "agy",
      });

      expect(apiError.status).toBe(503);
      expect(apiError.body.code).toBe("provider_provisioning");
    }
  });

  it("memoizes unverifiable unknown health briefly without blocking every turn, while clearing on invalidate", async () => {
    expect(UNVERIFIED_HEALTH_TTL_MS).toBeGreaterThan(0);

    const db = {};

    const deps = {
      db,
      hub: { hasDaemonForHost: () => true },
      pluginHostArtifacts: new Map(),
      providerRegistry: {
        get: () => ({
          pluginId: "provider-agy",
          info: { maintenance: { health: true } },
        }),
        disabledProviderIds: () => new Set<string>(),
      },
      logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
    } as unknown as Parameters<typeof checkMachineReadinessForPreflight>[0];

    const probeHealth = vi.fn(async () => ({
      supported: true as const,
      health: {
        ...BASE_HEALTH,
        status: "unknown" as const,
        statusMessage:
          "Provider binary is installed, but authentication status cannot be verified for this ACP provider.",
      },
    }));

    const key = { hostId: "host-c", providerId: "cursor" };

    const first = await checkMachineReadinessForPreflight(deps, {
      ...key,
      autoInstallEnabled: false,
      probeHealth,
    });

    expect(first.kind).toBe("unhealthy");
    expect(probeHealth).toHaveBeenCalledTimes(1);

    const second = await checkMachineReadinessForPreflight(deps, {
      ...key,
      autoInstallEnabled: false,
      probeHealth,
    });

    expect(second.kind).toBe("unhealthy");
    expect(probeHealth).toHaveBeenCalledTimes(1);

    invalidateReadiness(deps, { ...key, reason: "settings_updated" });

    const third = await checkMachineReadinessForPreflight(deps, {
      ...key,
      autoInstallEnabled: false,
      probeHealth,
    });

    expect(third.kind).toBe("unhealthy");
    expect(probeHealth).toHaveBeenCalledTimes(2);

    const authKey = { hostId: "host-c", providerId: "agy" };
    let authStatus: "unauthenticated" | "expired" | "ready" = "unauthenticated";

    const authProbe = vi.fn(async () => ({
      supported: true as const,
      health: { ...BASE_HEALTH, status: authStatus },
    }));

    const authFirst = await checkMachineReadinessForPreflight(deps, {
      ...authKey,
      autoInstallEnabled: false,
      probeHealth: authProbe,
    });

    expect(authFirst.kind).toBe("blocked_actionable");
    expect(authProbe).toHaveBeenCalledTimes(1);

    authStatus = "expired";

    const authSecond = await checkMachineReadinessForPreflight(deps, {
      ...authKey,
      autoInstallEnabled: false,
      probeHealth: authProbe,
    });

    expect(authSecond.kind).toBe("blocked_actionable");
    expect(authProbe).toHaveBeenCalledTimes(2);

    authStatus = "ready";

    const authThird = await checkMachineReadinessForPreflight(deps, {
      ...authKey,
      autoInstallEnabled: false,
      probeHealth: authProbe,
    });

    expect(authThird.kind).toBe("ready");
    expect(authProbe).toHaveBeenCalledTimes(3);
  });

  it("isolates readiness cache per claudeProfileBinding and actorUserId", async () => {
    const db = {};
    const service = getMachineReadinessService(db);

    const profileA = "00000000-0000-4000-8000-00000000000a";
    const profileB = "00000000-0000-4000-8000-00000000000b";

    service.recordHealth(
      {
        hostId: "host-p",
        providerId: "claude-code",
        actorUserId: "user-1",
        claudeProfileId: profileA,
      },
      BASE_HEALTH,
    );
    service.recordHealth(
      {
        hostId: "host-p",
        providerId: "claude-code",
        actorUserId: "user-1",
        claudeProfileId: profileB,
      },
      { ...BASE_HEALTH, status: "unauthenticated" },
    );

    expect(
      service.isFreshReady({
        hostId: "host-p",
        providerId: "claude-code",
        actorUserId: "user-1",
        claudeProfileId: profileA,
      }),
    ).toBe(true);
    expect(
      service.isFreshReady({
        hostId: "host-p",
        providerId: "claude-code",
        actorUserId: "user-1",
        claudeProfileId: profileB,
      }),
    ).toBe(false);
    expect(
      service.get({
        hostId: "host-p",
        providerId: "claude-code",
        actorUserId: "user-1",
        claudeProfileId: profileB,
      }),
    ).toMatchObject({ phase: "blocked_actionable", code: "auth_missing" });

    service.invalidate({ hostId: "host-p", providerId: "claude-code" });
    expect(
      service.get({
        hostId: "host-p",
        providerId: "claude-code",
        actorUserId: "user-1",
        claudeProfileId: profileA,
      }).phase,
    ).toBe("unknown");
  });

  it("falls back from project-scoped lookups to host+provider entries", () => {
    const service = createMachineReadinessService();

    service.recordHealth(
      { hostId: "host-f", providerId: "agy", actorUserId: "user-1" },
      { ...BASE_HEALTH, status: "unauthenticated" },
    );

    expect(
      service.get({
        hostId: "host-f",
        providerId: "agy",
        projectId: "proj-42",
        actorUserId: "user-1",
      }),
    ).toMatchObject({ phase: "blocked_actionable", code: "auth_missing" });

    service.recordHealth({ hostId: "host-g", providerId: "agy" }, BASE_HEALTH);
    expect(
      service.isFreshReady({
        hostId: "host-g",
        providerId: "agy",
        projectId: "proj-99",
        actorUserId: "user-2",
      }),
    ).toBe(true);
  });

  it("blocks with cli_missing when autoInstallEnabled is true without an install runner, and expires provisioning TTL", async () => {
    const db = {};

    const deps = {
      db,
      hub: { hasDaemonForHost: () => true },
      pluginHostArtifacts: new Map(),
      providerRegistry: {
        get: () => ({
          pluginId: "provider-agy",
          info: { maintenance: { health: true } },
        }),
        disabledProviderIds: () => new Set<string>(),
      },
      logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
    } as unknown as Parameters<typeof checkMachineReadinessForPreflight>[0];

    const withoutRunner = await checkMachineReadinessForPreflight(deps, {
      hostId: "host-m",
      providerId: "agy",
      autoInstallEnabled: true,
      probeHealth: async () => ({
        supported: true,
        health: { ...BASE_HEALTH, status: "not_installed" },
      }),
    });

    expect(withoutRunner.kind).toBe("blocked_actionable");

    if (withoutRunner.kind === "blocked_actionable") {
      expect(withoutRunner.state.code).toBe("cli_missing");
    }

    let now = 1_000;
    const service = createMachineReadinessService({ now: () => now });
    const key = { hostId: "host-ttl", providerId: "agy" };

    service.applyEvent(key, {
      type: "provisioning_started",
      epoch: 0,
      at: now,
      reason: "installing",
      actionableNextStep: null,
    });
    expect(service.isFreshProvisioning(key)).toBe(true);

    now += PROVISIONING_READINESS_TTL_MS + 1;
    expect(service.isFreshProvisioning(key)).toBe(false);
  });

  it("bypasses probeOnUnknown when forceRefresh is true", async () => {
    const db = {};

    const deps = {
      db,
      hub: { hasDaemonForHost: () => true },
      pluginHostArtifacts: new Map(),
      providerRegistry: {
        get: () => ({
          pluginId: "provider-agy",
          info: { maintenance: { health: true } },
        }),
        disabledProviderIds: () => new Set<string>(),
      },
      logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
    } as unknown as Parameters<typeof checkMachineReadinessForPreflight>[0];

    const skipped = await checkMachineReadinessForPreflight(deps, {
      hostId: "host-u",
      providerId: "agy",
    });

    expect(skipped).toEqual({
      kind: "skipped",
      reason: "health_unsupported",
    });

    const refreshed = await checkMachineReadinessForPreflight(deps, {
      hostId: "host-u",
      providerId: "agy",
      forceRefresh: true,
    });

    expect(refreshed).toEqual({
      kind: "skipped",
      reason: "bridge_unavailable",
    });
  });

  it("returns expired ready state immediately and refreshes in the background", async () => {
    const db = {};
    const key = { hostId: "host-swr", providerId: "agy" };

    const deps = {
      db,
      hub: { hasDaemonForHost: () => true },
      pluginHostArtifacts: new Map(),
      providerRegistry: {
        get: () => ({
          pluginId: "provider-agy",
          info: { maintenance: { health: true } },
        }),
        disabledProviderIds: () => new Set<string>(),
      },
      logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
    } as unknown as Parameters<typeof checkMachineReadinessForPreflight>[0];

    const realService = getMachineReadinessService(db);
    realService.applyEvent(key, {
      type: "probe_succeeded",
      epoch: 0,
      at: Date.now() - READY_READINESS_TTL_MS - 10_000,
      readyTtlMs: READY_READINESS_TTL_MS,
    });
    expect(realService.isFreshReady(key)).toBe(false);

    let resolveProbe!: (value: {
      supported: true;
      health: ProviderHealth;
    }) => void;

    const probeHealth = vi.fn(
      () =>
        new Promise<{ supported: true; health: ProviderHealth }>((resolve) => {
          resolveProbe = resolve;
        }),
    );

    const result = await checkMachineReadinessForPreflight(deps, {
      ...key,
      autoInstallEnabled: false,
      probeHealth,
    });

    expect(result.kind).toBe("ready");
    expect(probeHealth).toHaveBeenCalledTimes(1);

    resolveProbe({
      supported: true,
      health: { ...BASE_HEALTH, status: "expired" },
    });
    await vi.waitFor(() =>
      expect(realService.get(key).phase).toBe("blocked_actionable"),
    );
  });
});
