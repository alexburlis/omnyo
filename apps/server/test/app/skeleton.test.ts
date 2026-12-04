import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getPersonalProject,
  getProjectExecutionDefaults,
  type DbConnection,
} from "@omnyo/db";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";
import { initDb } from "../../src/db.js";
import { createApp } from "../../src/server.js";
import { readJson } from "../helpers/json.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { createTestAppHarness, withTestHarness } from "../helpers/test-app.js";

type InsertMigrationParameters = [string, number];

interface LatestMigrationCreatedAtRow {
  createdAt: number | null;
}

function readLatestAppliedMigrationCreatedAt(db: DbConnection): number {
  const row = db.$client
    .prepare<[], LatestMigrationCreatedAtRow>(
      `
        SELECT MAX(created_at) AS createdAt
        FROM __drizzle_migrations
      `,
    )
    .get();

  const createdAt = row?.createdAt;

  if (typeof createdAt !== "number") {
    throw new Error("Expected at least one applied migration timestamp");
  }

  return createdAt;
}

describe("server skeleton", () => {
  it("serves the machine install script bytes without auth", async () => {
    await withTestHarness(async (harness) => {
      const expected = readFileSync(
        new URL("../../src/assets/install-machine.sh", import.meta.url),
      );

      const response = await harness.app.request("/install.sh");

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(
        "text/x-shellscript; charset=utf-8",
      );
      expect(Buffer.from(await response.arrayBuffer())).toEqual(expected);
    });
  });

  it("serves install version metadata without auth", async () => {
    const harness = await createTestAppHarness();

    const { app } = createApp(harness.deps, {
      appArtifactService: {
        getArtifact: async () => ({
          digest: "a".repeat(64),
          path: "/unused",
          size: 0,
        }),
        getVersion: async () => "3.2.1-test",
      },
    });

    try {
      const response = await app.request("/install/version");
      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toEqual({
        version: "3.2.1-test",
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        artifactDigest: "a".repeat(64),
        artifactSignature: null,
        artifactSignatureKeyId: null,
      });
    } finally {
      await harness.cleanup();
    }
  });

  it("answers unregistered install paths with a JSON 410 instead of the web shell", async () => {
    const harness = await createTestAppHarness();
    const staticDir = mkdtempSync(join(tmpdir(), "omnyo-install-shell-"));
    writeFileSync(join(staticDir, "index.html"), "web shell");

    const { app } = createApp(harness.deps, {
      appArtifactService: {
        getArtifact: async () => ({
          digest: "a".repeat(64),
          path: "/unused",
          size: 0,
        }),
        getVersion: async () => "test",
      },
      staticDir,
    });

    try {
      for (const path of [
        "/install/bb-app.tgz",
        "/install/unknown.tgz",
        "/install/",
      ]) {
        const response = await app.request(path);
        expect(response.status).toBe(410);
        expect(response.headers.get("content-type")).toMatch(
          /^application\/json/u,
        );
        expect(response.headers.get("cache-control")).toBe("no-store");
        await expect(readJson(response)).resolves.toMatchObject({
          code: "install_route_not_served",
        });
      }

      const head = await app.request("/install/bb-app.tgz", {
        method: "HEAD",
      });

      expect(head.status).toBe(410);
    } finally {
      rmSync(staticDir, { force: true, recursive: true });
      await harness.cleanup();
    }
  });

  it("keeps registered install routes and the web shell beside the install catch-all", async () => {
    const harness = await createTestAppHarness();
    const staticDir = mkdtempSync(join(tmpdir(), "omnyo-install-shell-"));
    writeFileSync(join(staticDir, "index.html"), "web shell");
    const tarballPath = join(harness.config.dataDir, "fixture.tgz");
    writeFileSync(tarballPath, "tarball-bytes");

    const { app } = createApp(harness.deps, {
      appArtifactService: {
        getArtifact: async () => ({
          digest: "b".repeat(64),
          path: tarballPath,
          size: 13,
        }),
        getVersion: async () => "test",
      },
      staticDir,
    });

    try {
      const version = await app.request("/install/version");
      expect(version.status).toBe(200);
      await expect(readJson(version)).resolves.toMatchObject({
        artifactDigest: "b".repeat(64),
      });

      const tarball = await app.request("/install/omnyo-app.tgz");
      expect(tarball.status).toBe(200);
      expect(tarball.headers.get("x-omnyo-artifact-sha256")).toBe(
        "b".repeat(64),
      );
      expect(await tarball.text()).toBe("tarball-bytes");

      const script = await app.request("/install.sh");
      expect(script.status).toBe(200);
      expect(script.headers.get("content-type")).toBe(
        "text/x-shellscript; charset=utf-8",
      );

      const shell = await app.request("/settings");
      expect(shell.status).toBe(200);
      expect(await shell.text()).toBe("web shell");
    } finally {
      rmSync(staticDir, { force: true, recursive: true });
      await harness.cleanup();
    }
  });

  it("serves the cached server omnyo-app tarball without auth", async () => {
    const harness = await createTestAppHarness();
    const tarballPath = join(harness.config.dataDir, "fixture.tgz");
    writeFileSync(tarballPath, "tarball-bytes");
    const digest = "b".repeat(64);

    const getArtifact = vi.fn(async () => ({
      digest,
      path: tarballPath,
      size: 13,
    }));

    const { app } = createApp(harness.deps, {
      appArtifactService: { getArtifact, getVersion: async () => "test" },
    });

    try {
      const response = await app.request("/install/omnyo-app.tgz");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/gzip");
      expect(response.headers.get("etag")).toBe(`"sha256-${digest}"`);
      expect(response.headers.get("x-omnyo-artifact-sha256")).toBe(digest);
      expect(await response.text()).toBe("tarball-bytes");

      const unchanged = await app.request("/install/omnyo-app.tgz", {
        headers: { "if-none-match": `"sha256-${digest}"` },
      });

      expect(unchanged.status).toBe(304);
      expect(await unchanged.text()).toBe("");
      expect(getArtifact).toHaveBeenCalledTimes(2);
    } finally {
      await harness.cleanup();
    }
  });

  it.each([
    ["ENOENT", "required server package file or packaging tool is missing"],
    ["EACCES", "lacks permission"],
    ["ENOSPC", "ran out of disk space"],
    ["OTHER", "could not build or read"],
  ])("reports safe host package diagnostics for %s", async (code, message) => {
    const harness = await createTestAppHarness();

    const error = Object.assign(
      new Error("private server path and credentials"),
      { code },
    );

    const log = vi.spyOn(harness.deps.logger, "error");

    const { app } = createApp(harness.deps, {
      appArtifactService: {
        getArtifact: async () => {
          throw error;
        },
        getVersion: async () => "test",
      },
    });

    try {
      const response = await app.request("/install/omnyo-app.tgz");
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await readJson(response);
      expect(body).toMatchObject({
        code: "host_package_unavailable",
        message: expect.stringContaining(message),
        diagnosticId: expect.any(String),
      });

      if (
        body === null ||
        typeof body !== "object" ||
        !("diagnosticId" in body)
      ) {
        throw new Error("Missing diagnostic ID");
      }

      expect(JSON.stringify(body)).not.toContain("private server path");
      expect(log).toHaveBeenCalledWith(
        { err: error, diagnosticId: body.diagnosticId },
        "Host package download failed",
      );
    } finally {
      log.mockRestore();
      await harness.cleanup();
    }
  });

  it("echoes the launcher's launch id on /health only when one was given", async () => {
    await withTestHarness({ launchId: "launch-123" }, async (harness) => {
      const response = await harness.app.request("/health");
      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toEqual({
        ok: true,
        launchId: "launch-123",
      });
    });
    await withTestHarness(async (harness) => {
      await expect(
        readJson(await harness.app.request("/health")),
      ).resolves.toEqual({ ok: true });
    });
  });

  it("rejects internal routes without a bearer token", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request("/internal/session/open", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          hostId: "host-1",
          instanceId: "instance-1",
          hostName: "Host",
          hasMachineCredential: false,
          platform: "darwin",
          dataDir: "/tmp/host-data",
          localApiPort: null,
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          activeThreads: [],
        }),
      });

      expect(response.status).toBe(401);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "unauthorized",
      });
    });
  });

  it("returns structured invalid_request errors for malformed JSON", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request("/api/v1/projects", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: "{",
      });

      expect(response.status).toBe(400);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
      });
    });
  });

  it("logs public API requests that exceed the slow request threshold", async () => {
    const harness = await createTestAppHarness();

    const logger = {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    };

    const serverApp = createApp(
      {
        ...harness.deps,
        logger,
      },
      {
        slowApiRequestLogThresholdMs: 0,
      },
    );

    try {
      const response = await serverApp.app.request("/api/v1/hosts", {
        headers: { "x-omnyo-local-token": serverApp.localAuthToken },
      });

      expect(response.status).toBe(200);
      expect(logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({
          durationMs: expect.any(Number),
          method: "GET",
          path: "/api/v1/hosts",
          status: 200,
        }),
        "Slow API request",
      );
    } finally {
      await serverApp.closeWebSockets();
      await harness.cleanup();
    }
  });

  it("does not log slow API requests for thread event long-poll waits", async () => {
    const harness = await createTestAppHarness();

    const logger = {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    };

    const serverApp = createApp(
      {
        ...harness.deps,
        logger,
      },
      {
        slowApiRequestLogThresholdMs: 0,
      },
    );

    try {
      const { host } = seedHostSession(harness.deps, {
        id: "host-slow-api-events-wait",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const thread = seedThread(harness.deps, { projectId: project.id });

      const response = await serverApp.app.request(
        `/api/v1/threads/${thread.id}/events/wait?type=turn%2Fstarted&waitMs=0`,
        {
          headers: { "x-omnyo-local-token": serverApp.localAuthToken },
        },
      );

      expect(response.status).toBe(204);
      expect(logger.debug).not.toHaveBeenCalled();
    } finally {
      await serverApp.closeWebSockets();
      await harness.cleanup();
    }
  });

  it("ensures the personal project without pinning execution defaults", () => {
    const db = initDb(":memory:");

    try {
      expect(getPersonalProject(db)).toMatchObject({
        id: PERSONAL_PROJECT_ID,
        kind: "personal",
        name: "Personal",
      });

      expect(
        getProjectExecutionDefaults(db, {
          projectId: PERSONAL_PROJECT_ID,
        }),
      ).toBeNull();
    } finally {
      db.$client.close();
    }
  });

  it("warns when startup finds future-dated applied migrations", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omnyo-server-db-startup-"));

    try {
      const dbPath = join(dataDir, "app.db");
      const seedDb = initDb(dbPath);
      let futureCreatedAt: number;

      try {
        const latestMigrationCreatedAt =
          readLatestAppliedMigrationCreatedAt(seedDb);

        vi.useFakeTimers();
        vi.setSystemTime(latestMigrationCreatedAt + 10_000);
        futureCreatedAt = Date.now() + 60_000;
        seedDb.$client
          .prepare<InsertMigrationParameters>(
            `
              INSERT INTO __drizzle_migrations (hash, created_at)
              VALUES (?, ?)
            `,
          )
          .run("future-migration-hash", futureCreatedAt);
      } finally {
        seedDb.$client.close();
      }

      const logger = {
        debug: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
      };

      const db = initDb(dbPath, { logger });

      try {
        expect(logger.warn).toHaveBeenCalledWith(
          {
            migrations: [
              {
                createdAt: futureCreatedAt,
                hash: "future-migration-hash",
              },
            ],
            now: expect.any(Number),
          },
          "Applied database migrations have future timestamps",
        );
      } finally {
        db.$client.close();
      }
    } finally {
      rmSync(dataDir, { force: true, recursive: true });
      vi.useRealTimers();
    }
  });
});
