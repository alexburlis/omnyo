import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/server.js";
import { readJson } from "../helpers/json.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("health QoS telemetry and install-machine ProcessType", () => {
  it("reports processQos on /health when wired and leaves /health unchanged when omitted", async () => {
    await withTestHarness(async (harness) => {
      await expect(
        readJson(await harness.app.request("/health")),
      ).resolves.toEqual({ ok: true });

      await harness.pluginService.stop();

      const withQos = createApp(harness.deps, {
        readProcessQos: () => ({
          tier: "clamped",
          interactiveQosMs: 0,
          clampedQosMs: 120,
        }),
      });

      try {
        await expect(
          readJson(await withQos.app.request("/health")),
        ).resolves.toEqual({
          ok: true,
          processQos: {
            tier: "clamped",
            interactiveQosMs: 0,
            clampedQosMs: 120,
          },
        });
      } finally {
        await withQos.pluginService.stop();
      }
    });
  });

  it("sets ProcessType Interactive in generated darwin launchd plist", () => {
    const script = readFileSync(
      resolve(import.meta.dirname, "../../src/assets/install-machine.sh"),
      "utf8",
    );

    expect(script).toContain(
      "<key>ProcessType</key><string>Interactive</string>",
    );
  });
});
