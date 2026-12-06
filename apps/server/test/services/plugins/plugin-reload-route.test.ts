import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

import { setServerUpdateDraining } from "../../../src/services/system/server-update-drain.js";

const BASE = "http://127.0.0.1:3334";

const HEALTHY_SOURCE = `export default function plugin(api: any) {
  api.cli.register({ name: "keeper", summary: "keeper", run() { return { exitCode: 0, stdout: "ok" }; } });
}
`;

const BROKEN_SOURCE = `export default function plugin() { throw new Error("boom on load"); }
`;

describe("POST /plugins/reload outcome", () => {
  let harness: TestAppHarness;
  let rootDir: string;

  beforeEach(async () => {
    harness = await createTestAppHarness();
    rootDir = join(harness.config.dataDir, "fixtures", "omnyo-plugin-keeper");
    await mkdir(rootDir, { recursive: true });
    await writeFile(
      join(rootDir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-keeper",
        version: "0.1.0",
        omnyo: {
          name: "Keeper",
          description: "Reload outcome fixture.",
          branding: { icon: "Zap" },
          server: "./server.ts",
        },
      }),
    );
    await writeFile(join(rootDir, "server.ts"), HEALTHY_SOURCE);
    const entry = await harness.pluginService.installPath(rootDir);
    expect(entry.status).toBe("running");
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it("keeps the loaded plugin when reload or update is requested during a runtime drain", async () => {
    await writeFile(join(rootDir, "server.ts"), BROKEN_SOURCE);
    setServerUpdateDraining(harness.db, true);

    try {
      await expect(
        harness.pluginService.reload("keeper"),
      ).rejects.toMatchObject({
        status: 409,
        body: { code: "app_update_in_progress" },
      });

      for (const path of ["reload?id=keeper", "keeper/update", "install"]) {
        const response = await harness.app.request(
          BASE + "/api/v1/plugins/" + path,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-omnyo-local-token": harness.localAuthToken,
            },
            body: "{}",
          },
        );

        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          code: "app_update_in_progress",
        });
      }

      const plugin = harness.pluginService
        .list()
        .find((entry) => entry.id === "keeper");

      expect(plugin?.status).toBe("running");
      expect(plugin?.statusDetail ?? "").not.toContain("boom on load");
    } finally {
      setServerUpdateDraining(harness.db, false);
    }
  });

  it("answers ok with the plugin list when the reload applied", async () => {
    const response = await harness.app.request(
      `${BASE}/api/v1/plugins/reload?id=keeper`,
      { method: "POST" },
    );

    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toMatchObject({ ok: true });
    expect(body).toMatchObject({
      plugins: expect.arrayContaining([
        expect.objectContaining({ id: "keeper", status: "running" }),
      ]),
    });
  });

  it("answers ok:false with the load problem when the new sources did not load (#2029)", async () => {
    await writeFile(join(rootDir, "server.ts"), BROKEN_SOURCE);

    const response = await harness.app.request(
      `${BASE}/api/v1/plugins/reload?id=keeper`,
      { method: "POST" },
    );

    expect(response.status).toBe(422);
    const body: unknown = await response.json();
    expect(body).toMatchObject({
      ok: false,
      error:
        'plugin "keeper" reload failed: boom on load (the previous instance is still running)',
      plugins: expect.arrayContaining([
        expect.objectContaining({
          id: "keeper",
          status: "running",
          statusDetail: "reload failed: boom on load",
        }),
      ]),
    });
  });
});
