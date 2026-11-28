import { afterEach, describe, expect, it, vi } from "vitest";
import { loadCliConfig } from "../src/cli.js";
import { loadHostDaemonEntrypointConfig } from "../src/host-daemon-entrypoint.js";
import { loadServerConfig } from "../src/server.js";
import {
  resolveRuntimeDataDir,
  stripThreadContextEnv,
} from "../src/runtime.js";
import { readEnvironmentValue } from "../src/omnyo-environment.js";

afterEach(() => vi.unstubAllGlobals());

describe("Omnyo config environment reader", () => {
  it("uses the same explicit profile and ports from canonical names", () => {
    const env = {
      NODE_ENV: "production",
      OMNYO_DATA_DIR: "/fixture/profile",
      OMNYO_SERVER_URL: "https://fixture.example",
      OMNYO_SERVER_PORT: "4567",
      OMNYO_HOST_DAEMON_PORT: "4568",
    };

    expect(loadCliConfig({ env })).toEqual({
      OMNYO_SERVER_URL: "https://fixture.example",
      OMNYO_HOST_DAEMON_PORT: 4568,
    });
    expect(
      resolveRuntimeDataDir({ env, homeDir: "/fixture/home", mode: "prod" }),
    ).toBe("/fixture/profile");
    expect(loadServerConfig({ env }).OMNYO_SERVER_PORT).toBe(4567);
  });

  it("reads only canonical OMNYO_* environment names at the live read path", () => {
    expect(
      resolveRuntimeDataDir({
        env: {
          OMNYO_DATA_DIR: "/current-profile",
        },
        homeDir: "/fixture/home",
        mode: "prod",
      }),
    ).toBe("/current-profile");
    expect(
      loadHostDaemonEntrypointConfig({
        env: {
          OMNYO_HOST_ENROLL_KEY: "new-enroll-fixture",
        },
      }),
    ).toMatchObject({ OMNYO_HOST_ENROLL_KEY: "new-enroll-fixture" });
  });

  it.each(["", "not-a-port", "65536"])(
    "does not replace a malformed canonical port with the default (%j)",
    (value) => {
      expect(() =>
        loadServerConfig({
          env: { NODE_ENV: "production", OMNYO_SERVER_PORT: value },
          homeDir: "/fixture/home",
        }),
      ).toThrow(/valid TCP port/);
    },
  );

  it("refuses Windows case aliases with differing values and strips thread context case-insensitively", () => {
    vi.stubGlobal(
      "process",
      Object.create(process, { platform: { value: "win32" } }),
    );
    expect(() =>
      readEnvironmentValue({
        env: {
          omnyo_host_enroll_key: "first-enroll-fixture",
          OMNYO_HOST_ENROLL_KEY: "second-enroll-fixture",
        },
        name: "OMNYO_HOST_ENROLL_KEY",
      }),
    ).toThrow(/Conflicting environment values/);
    expect(
      readEnvironmentValue({
        env: { omnyo_host_id: "host-fixture" },
        name: "OMNYO_HOST_ID",
      }),
    ).toBe("host-fixture");
    expect(
      stripThreadContextEnv({
        omnyo_thread_id: "new-thread-fixture",
        OMNYO_ENVIRONMENT_ID: "environment-fixture",
        PATH: "/bin",
      }),
    ).toEqual({
      PATH: "/bin",
    });
  });
});
