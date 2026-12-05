import { defaultAppSettings } from "@omnyo/domain";
import {
  createConnection,
  migrate,
  upsertHost,
  noopNotifier,
  getHost,
  setAppSettings,
} from "@omnyo/db";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { beforeEach, expect, it, vi } from "vitest";
import {
  resolveHostEnvironment,
  hostEnvironmentRun,
} from "./host-environment.js";
import { replaceMachineEnvironment } from "../machines/environment-settings.js";
import * as machineEnvironment from "../machines/environment-settings.js";
import * as gitCredentials from "../machines/git-credentials.js";
import { openSecretVault } from "../secret-storage/index.js";

beforeEach(() => {
  vi.spyOn(gitCredentials, "resolveGitCredentials").mockImplementation(
    async () => {
      throw new Error("Tests must explicitly mock Git credentials");
    },
  );
});

function mockGitCredentials(): void {
  vi.spyOn(gitCredentials, "resolveGitCredentials").mockResolvedValue([
    ...gitCredentials.githubGitConfiguration(),
    {
      name: "GH_TOKEN",
      value: "test-gh-secret",
      source: { core: "machine-git" },
      reason: "Synthetic fixture",
    },
  ]);
}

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
        run: hostEnvironmentRun("member-a", remote),
      },
      {
        hostId: "member-machine",
        projectId: null,
        run: hostEnvironmentRun("local-owner", remote),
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
          run: hostEnvironmentRun("local-owner", remote),
        },
      ),
    ).toEqual([]);
    expect(settings).not.toHaveBeenCalled();
    expect(credentials).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    db.$client.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("starts user environment reads while the independent Git lookup is pending", async () => {
  const db = createConnection(":memory:");
  const dataDir = await mkdtemp(join(tmpdir(), "omnyo-parallel-host-env-"));
  const vault = await openSecretVault(dataDir);

  const credentials =
    createDeferredPromise<
      Awaited<ReturnType<typeof gitCredentials.resolveGitCredentials>>
    >();

  try {
    migrate(db);
    upsertHost(db, noopNotifier, { id: "remote", name: "Remote" });
    vi.spyOn(gitCredentials, "resolveGitCredentials").mockReturnValue(
      credentials.promise,
    );

    const environment = vi.spyOn(
      machineEnvironment,
      "resolveUserMachineEnvironment",
    );

    const pending = resolveHostEnvironment(
      { db, config: { dataDir }, vault },
      {
        hostId: "remote",
        projectId: "project",
        run: hostEnvironmentRun(
          "local-owner",
          "https://github.com/example/repo.git",
        ),
      },
    );

    try {
      expect(environment.mock.calls.map((args) => args[2] ?? null)).toEqual([
        null,
        "project",
      ]);
    } finally {
      credentials.resolve([]);
      await pending;
    }

    expect(await pending).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    db.$client.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("gives every host user environment while forwarding automatic gh credentials only to non-primary hosts", async () => {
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
    mockGitCredentials();
    const deps = { db, config: { dataDir }, vault };
    expect(
      await resolveHostEnvironment(deps, {
        hostId: "legacy-remote",
        projectId: null,
        run: hostEnvironmentRun(
          "local-owner",
          "https://github.com/example/repo.git",
        ),
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "MACHINE_VALUE", value: "configured" }),
        expect.objectContaining({
          name: "GH_TOKEN",
          value: "test-gh-secret",
        }),
      ]),
    );
    expect(
      await resolveHostEnvironment(deps, {
        hostId: "local-daemon",
        projectId: null,
        run: hostEnvironmentRun(
          "local-owner",
          "https://github.com/example/repo.git",
        ),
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
        run: hostEnvironmentRun(
          "local-owner",
          "https://github.com/example/repo.git",
        ),
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "MACHINE_VALUE", value: "configured" }),
        expect.objectContaining({ name: "GH_TOKEN", value: "test-gh-secret" }),
      ]),
    );
    setAppSettings(db, {
      ...defaultAppSettings,
      machineGitCredentialsEnabled: false,
    });

    const disabled = await resolveHostEnvironment(deps, {
      hostId: "legacy-remote",
      projectId: null,
      run: hostEnvironmentRun(
        "local-owner",
        "https://github.com/example/repo.git",
      ),
    });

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
      run: hostEnvironmentRun(
        "local-owner",
        "https://github.com/example/repo.git",
      ),
    });

    expect(overridden.find((row) => row.name === "GH_TOKEN")?.value).toBe(
      "custom-token",
    );

    const localOverride = await resolveHostEnvironment(deps, {
      hostId: "local-daemon",
      projectId: null,
      run: hostEnvironmentRun(
        "local-owner",
        "https://github.com/example/repo.git",
      ),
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

it("forwards automatic gh credentials to every machine when the server has no local host daemon", async () => {
  const db = createConnection(":memory:");
  const dataDir = await mkdtemp(join(tmpdir(), "omnyo-serverless-env-"));
  const vault = await openSecretVault(dataDir);

  try {
    migrate(db);
    upsertHost(db, noopNotifier, { id: "remote", name: "Remote" });
    mockGitCredentials();
    const deps = { db, config: { dataDir }, vault };
    expect(
      await resolveHostEnvironment(deps, {
        hostId: "remote",
        projectId: null,
        run: hostEnvironmentRun(
          "local-owner",
          "https://github.com/example/repo.git",
        ),
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "GH_TOKEN", value: "test-gh-secret" }),
        expect.objectContaining({ name: "GIT_CONFIG_COUNT" }),
      ]),
    );
    setAppSettings(db, {
      ...defaultAppSettings,
      machineGitCredentialsEnabled: false,
    });
    expect(
      await resolveHostEnvironment(deps, {
        hostId: "remote",
        projectId: null,
        run: hostEnvironmentRun(
          "local-owner",
          "https://github.com/example/repo.git",
        ),
      }),
    ).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    db.$client.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
