import { defaultAppSettings } from "@omnyo/domain";
import {
  createConnection,
  migrate,
  upsertHost,
  noopNotifier,
  getHost,
  createResourceGrant,
  setProjectGitRemoteUrlIfMissing,
  setAppSettings,
} from "@omnyo/db";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { withTestHarness } from "../../../test/helpers/test-app.js";
import {
  seedPrimaryHost,
  seedHostSession,
  seedProjectWithSource,
} from "../../../test/helpers/seed.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveHostEnvironment } from "./host-environment.js";
import * as machineEnvironment from "../machines/environment-settings.js";
import { replaceMachineEnvironment } from "../machines/environment-settings.js";
import * as gitCredentials from "../machines/git-credentials.js";
import { openSecretVault } from "../secret-storage/index.js";

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.spyOn(gitCredentials, "resolveGitCredentials").mockImplementation(
    async () => {
      throw new Error("Tests must explicitly mock Git credentials");
    },
  );
});

it("does not decrypt or merge owner settings for actorless, member, foreign-host or sandboxed runs", async () => {
  const db = createConnection(":memory:");
  const dataDir = await mkdtemp(join(tmpdir(), "omnyo-scoped-host-env-"));
  const vault = await openSecretVault(dataDir);

  try {
    migrate(db);
    upsertHost(db, noopNotifier, { id: "personal", name: "Personal" });
    upsertHost(db, noopNotifier, {
      id: "member-machine",
      name: "Member",
      ownerUserId: "member-a",
    });
    await replaceMachineEnvironment(db, vault, {
      variables: [
        { name: "GH_TOKEN", value: "fixture-owner-token", note: null },
        { name: "INNOCENT_NAME", value: "fixture-owner-secret", note: null },
      ],
    });

    const settings = vi.spyOn(
      machineEnvironment,
      "resolveUserMachineEnvironment",
    );

    const credentials = vi
      .spyOn(gitCredentials, "resolveGitCredentials")
      .mockResolvedValue([]);

    const deps = { db, vault, config: { dataDir } };
    const remote = "https://github.com/example/repo.git";

    for (const context of [
      { hostId: "personal", projectId: null },
      {
        hostId: "personal",
        projectId: null,
        run: { actorUserId: "member-a", cloneRemote: remote },
      },
      {
        hostId: "member-machine",
        projectId: null,
        run: { actorUserId: "local-owner", cloneRemote: remote },
      },
    ])
      expect(await resolveHostEnvironment(deps, context)).toEqual([]);
    expect(
      await resolveHostEnvironment(
        {
          ...deps,
          hub: {
            getDaemonSessionIdForHost: () => "session-a",
            getVerifiedDaemonIsolation: () => "sandboxed",
          },
        },
        {
          hostId: "personal",
          projectId: null,
          run: { actorUserId: "local-owner", cloneRemote: remote },
        },
      ),
    ).toEqual([]);
    expect(settings).not.toHaveBeenCalled();
    expect(credentials).not.toHaveBeenCalled();
  } finally {
    db.$client.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("limits issuance to the active owner's private clone and rechecks authorization after issuance", async () => {
  await withTestHarness(async (harness) => {
    const { db, hub, deps } = harness;
    const source = seedHostSession(deps, { id: "local" });
    const remote = seedHostSession(deps, { id: "target" });
    seedPrimaryHost(deps, source.host.id);
    const { project } = seedProjectWithSource(deps, { hostId: source.host.id });
    const cloneRemote = "https://github.com/example/repo.git";
    setProjectGitRemoteUrlIfMissing(db, hub, project.id, cloneRemote);
    setAppSettings(db, {
      ...defaultAppSettings,
      machineGitCredentialsEnabled: true,
    });
    const actorUserId = "local-owner";

    const context = {
      hostId: remote.host.id,
      projectId: project.id,
      run: { actorUserId, cloneRemote },
    };

    const resolve = vi.mocked(gitCredentials.resolveGitCredentials);

    for (const denied of [
      { ...context, hostId: source.host.id },
      { ...context, projectId: null },
      { ...context, projectId: "unknown" },
      { ...context, run: { actorUserId } },
      { ...context, run: { actorUserId: "member", cloneRemote } },
      {
        ...context,
        run: { actorUserId, cloneRemote: "git@github.com:example/other" },
      },
    ])
      expect(await resolveHostEnvironment(deps, denied)).toEqual([]);
    setAppSettings(db, {
      ...defaultAppSettings,
      machineGitCredentialsEnabled: false,
    });
    expect(await resolveHostEnvironment(deps, context)).toEqual([]);
    setAppSettings(db, {
      ...defaultAppSettings,
      machineGitCredentialsEnabled: true,
    });

    const offline = {
      ...deps,
      hub: {
        getDaemonSessionIdForHost: () => null,
        getVerifiedDaemonIsolation: () => null,
      },
    };

    expect(await resolveHostEnvironment(offline, context)).toEqual([]);
    await replaceMachineEnvironment(
      db,
      deps.vault,
      {
        variables: [
          { name: "GH_TOKEN", value: "explicit-override", note: null },
        ],
      },
      project.id,
    );
    expect(await resolveHostEnvironment(deps, context)).toContainEqual(
      expect.objectContaining({ name: "GH_TOKEN", value: "explicit-override" }),
    );
    await replaceMachineEnvironment(
      db,
      deps.vault,
      { variables: [] },
      project.id,
    );
    expect(resolve).not.toHaveBeenCalled();

    const issued = [
      {
        name: "GH_TOKEN",
        value: "test-grant",
        source: { core: "machine-git" as const },
        reason: "fixture",
      },
    ];

    resolve.mockResolvedValueOnce(issued);
    expect(await resolveHostEnvironment(deps, context)).toEqual(issued);

    const waiting = createDeferredPromise<void>();
    const grant = createDeferredPromise<typeof issued>();
    resolve.mockImplementationOnce(() => {
      waiting.resolve();

      return grant.promise;
    });
    const pending = resolveHostEnvironment(deps, context);
    await waiting.promise;
    createResourceGrant(db, {
      resourceKind: "host",
      resourceId: remote.host.id,
      subjectType: "workspace",
      subjectId: "default",
      permission: "use",
      grantedByUserId: actorUserId,
      membershipGeneration: 0,
    });
    grant.resolve(issued);
    expect(await pending).toEqual([]);
    expect(await resolveHostEnvironment(deps, context)).toEqual([]);
    expect(resolve).toHaveBeenCalledTimes(2);
  });
});

it("preserves owner settings and explicit overrides without automatic shell credentials", async () => {
  const db = createConnection(":memory:");
  const dataDir = await mkdtemp(join(tmpdir(), "omnyo-backfilled-env-"));
  const vault = await openSecretVault(dataDir);

  try {
    migrate(db);
    upsertHost(db, noopNotifier, { id: "legacy-remote", name: "Remote" });
    upsertHost(db, noopNotifier, { id: "local-daemon", name: "Local" });

    const sql = (
      await readFile(
        new URL(
          "../../../../../packages/db/drizzle/0117_machine_providers.sql",
          import.meta.url,
        ),
        "utf8",
      )
    )
      .split("--> statement-breakpoint")
      .find((statement) => statement.includes("UPDATE hosts"));

    if (sql === undefined) throw new Error("Missing manual machine backfill");
    db.$client.exec(sql);
    migrate(db);
    await writeFile(join(dataDir, "host-id"), "local-daemon");
    expect(getHost(db, "legacy-remote")?.machineProviderId).toBe("manual");
    await replaceMachineEnvironment(db, vault, {
      variables: [{ name: "MACHINE_VALUE", value: "configured", note: null }],
    });
    const deps = { db, config: { dataDir }, vault };
    expect(
      await resolveHostEnvironment(deps, {
        hostId: "legacy-remote",
        projectId: null,
        run: { actorUserId: "local-owner" },
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "MACHINE_VALUE", value: "configured" }),
      ]),
    );
    expect(
      await resolveHostEnvironment(deps, {
        hostId: "local-daemon",
        projectId: null,
        run: { actorUserId: "local-owner" },
      }),
    ).toEqual([
      expect.objectContaining({
        name: "MACHINE_VALUE",
        value: "configured",
      }),
    ]);
    upsertHost(db, noopNotifier, { id: "providerless", name: "Providerless" });
    expect(
      await resolveHostEnvironment(deps, {
        hostId: "providerless",
        projectId: null,
        run: { actorUserId: "local-owner" },
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "MACHINE_VALUE", value: "configured" }),
      ]),
    );
    setAppSettings(db, {
      ...defaultAppSettings,
      machineGitCredentialsEnabled: false,
    });

    const disabled = await resolveHostEnvironment(deps, {
      hostId: "legacy-remote",
      projectId: null,
      run: { actorUserId: "local-owner" },
    });

    expect(gitCredentials.resolveGitCredentials).not.toHaveBeenCalled();
    expect(disabled.some((row) => row.name === "GH_TOKEN")).toBe(false);
    expect(disabled.some((row) => row.name === "MACHINE_VALUE")).toBe(true);
    await replaceMachineEnvironment(db, vault, {
      variables: [
        { name: "MACHINE_VALUE", value: null, note: null },
        { name: "GH_TOKEN", value: "custom-token", note: null },
      ],
    });

    const overridden = await resolveHostEnvironment(deps, {
      hostId: "legacy-remote",
      projectId: null,
      run: { actorUserId: "local-owner" },
    });

    expect(overridden.find((row) => row.name === "GH_TOKEN")?.value).toBe(
      "custom-token",
    );

    const localOverride = await resolveHostEnvironment(deps, {
      hostId: "local-daemon",
      projectId: null,
      run: { actorUserId: "local-owner" },
    });

    expect(localOverride.find((row) => row.name === "GH_TOKEN")?.value).toBe(
      "custom-token",
    );
    expect(localOverride).toContainEqual(
      expect.objectContaining({ name: "GIT_CONFIG_COUNT" }),
    );
  } finally {
    vi.unstubAllEnvs();
    db.$client.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
