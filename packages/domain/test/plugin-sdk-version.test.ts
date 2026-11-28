import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PLUGIN_SDK_MAJOR,
  PLUGIN_SDK_VERSION,
} from "../src/plugin-sdk-version.js";

describe("plugin-sdk-version lockstep", () => {
  it("matches packages/plugin-sdk/package.json version and major", () => {
    const manifest: unknown = JSON.parse(
      readFileSync(
        new URL("../../plugin-sdk/package.json", import.meta.url),
        "utf8",
      ),
    );

    expect(manifest).toMatchObject({
      name: "@omnyo/plugin-sdk",
      version: PLUGIN_SDK_VERSION,
    });
    expect(PLUGIN_SDK_MAJOR).toBe(Number(PLUGIN_SDK_VERSION.split(".", 1)[0]));
  });
});
