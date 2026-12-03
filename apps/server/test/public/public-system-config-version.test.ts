import { describe, expect, it } from "vitest";
import type { SystemVersionResponse } from "@omnyo/server-contract";
import { readJson } from "../helpers/json.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("GET /api/v1/system/config runtime identity", () => {
  it("reports the exact running version without requesting registry update metadata", async () => {
    await withTestHarness(
      {
        appVersion: "0.46.0+private.1",
        appVersionService: {
          async getSystemVersion(): Promise<SystemVersionResponse> {
            throw new Error("config must not request update metadata");
          },
        },
      },
      async (harness) => {
        const response = await harness.app.request("/api/v1/system/config");
        expect(response.status).toBe(200);
        expect(await readJson(response)).toMatchObject({
          appVersion: "0.46.0+private.1",
          dataDir: harness.deps.config.dataDir,
        });
      },
    );
  });

  it("omits default and resolved keybindings for compact or mobile boot while preserving overrides", async () => {
    await withTestHarness(async (harness) => {
      const save = await harness.app.request("/api/v1/settings/keyboard", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          {
            command: "palette.open",
            shortcut: {
              key: "k",
              mod: true,
              meta: false,
              control: false,
              alt: false,
              shift: true,
            },
          },
        ]),
      });

      expect(save.status).toBe(200);

      const compact = await harness.app.request("/api/v1/system/config", {
        headers: { "x-omnyo-boot-compact": "1" },
      });

      expect(compact.status).toBe(200);
      expect(await readJson(compact)).toMatchObject({
        defaultKeybindings: [],
        keybindings: [],
        keybindingOverrides: [
          expect.objectContaining({ command: "palette.open" }),
        ],
      });

      const mobile = await harness.app.request("/api/v1/system/config", {
        headers: { "x-omnyo-app-surface": "mobile" },
      });

      expect(mobile.status).toBe(200);
      expect(await readJson(mobile)).toMatchObject({
        defaultKeybindings: [],
        keybindings: [],
        keybindingOverrides: [
          expect.objectContaining({ command: "palette.open" }),
        ],
      });

      const legacy = await harness.app.request("/api/v1/system/config");
      expect(legacy.status).toBe(200);

      const legacyBody = (await readJson(legacy)) as {
        defaultKeybindings: unknown[];
        keybindings: unknown[];
      };

      expect(legacyBody.defaultKeybindings.length).toBeGreaterThan(0);
      expect(legacyBody.keybindings.length).toBeGreaterThan(0);
    });
  });
});
