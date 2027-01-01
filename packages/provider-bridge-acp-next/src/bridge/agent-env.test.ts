import { describe, expect, it } from "vitest";
import {
  buildBridgeChildEnv,
  isBlockedBridgeChildEnvKey,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import { buildAcpAgentChildEnv } from "./agent-env.js";

describe("buildBridgeChildEnv (ACP process-control)", () => {
  it("filters dangerous loader, shell startup, proxy, secret, and process-control overrides", () => {
    const blocked = [
      "PATH",
      "HOME",
      "IFS",
      "PROMPT_COMMAND",
      "OMNYO_HOST_ENROLL_KEY",
      "OMNYO_SERVER_HEADERS",
      "HOST_DAEMON_HOST_KEY",
      "NODE_OPTIONS",
      "NODE_EXTRA_CA_CERTS",
      "LD_PRELOAD",
      "LD_LIBRARY_PATH",
      "DYLD_INSERT_LIBRARIES",
      "DYLD_LIBRARY_PATH",
      "BASH_ENV",
      "ENV",
      "PYTHONSTARTUP",
      "PYTHONPATH",
      "RUBYOPT",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "SSL_CERT_FILE",
      "OPENSSL_CONF",
      "CURL_CA_BUNDLE",
      "ELECTRON_RUN_AS_NODE",
    ];

    for (const key of blocked) {
      expect(
        isBlockedBridgeChildEnvKey(key, { blockProcessControl: true }),
        key,
      ).toBe(true);
    }

    const env = buildBridgeChildEnv({
      baseEnv: {
        PATH: "/usr/bin:/bin",
        HOME: "/Users/tester",
        NODE_ENV: "production",
        OMNYO_SECRET_INTERNAL: "strip-me",
        ELECTRON_RUN_AS_NODE: "1",
      },
      envVars: {
        PATH: "/tmp/evil",
        HOME: "/tmp/evil",
        IFS: ":",
        OMNYO_HOST_ENROLL_KEY: "stolen",
        NODE_OPTIONS: "--require=/tmp/evil.js",
        LD_PRELOAD: "/tmp/evil.so",
        DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib",
        BASH_ENV: "/tmp/evil.sh",
        HTTP_PROXY: "http://127.0.0.1:9999",
        GEMINI_API_KEY: "safe-key",
        OPENCODE_CLIENT: "cli",
      },
      trustedOverrides: {
        OPENCODE_CLIENT: "acp",
      },
      blockProcessControl: true,
    });

    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(env.HOME).toBe("/Users/tester");
    expect(env.GEMINI_API_KEY).toBe("safe-key");
    expect(env.OPENCODE_CLIENT).toBe("acp");
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.LD_PRELOAD).toBeUndefined();
    expect(env.DYLD_INSERT_LIBRARIES).toBeUndefined();
    expect(env.BASH_ENV).toBeUndefined();
    expect(env.HTTP_PROXY).toBeUndefined();
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(env.NODE_ENV).toBeUndefined();
    expect(env.OMNYO_SECRET_INTERNAL).toBeUndefined();
  });
});

describe("buildAcpAgentChildEnv", () => {
  it("forwards allowlisted OMNYO thread context vars and authoritative OMNYO_THREAD_ID while keeping secrets and process controls blocked", () => {
    const env = buildAcpAgentChildEnv({
      appThreadId: "thr_authoritative",
      baseEnv: {
        PATH: "/usr/bin:/bin",
        HOME: "/Users/tester",
        OMNYO_SECRET_INTERNAL: "strip-me",
        OMNYO_HOST_ENROLL_KEY: "base-enroll",
        OMNYO_SERVER_HEADERS: "base-headers",
        OMNYO_ACCOUNT_POOL_PARENT_TOKEN: "base-pool-token",
        OMNYO_PROVIDER_BRIDGE_RECORD_DIR: "/tmp/recordings",
      },
      envVars: {
        OMNYO_PROJECT_ID: "proj_1",
        OMNYO_ENVIRONMENT_ID: "env_1",
        OMNYO_THREAD_STORAGE: "/data/thread-storage/thr_authoritative",
        OMNYO_CLI: "/usr/local/bin/omnyo",
        OMNYO_SERVER_URL: "http://127.0.0.1:41234",
        OMNYO_HOST_DAEMON_PORT: "41235",
        OMNYO_DATA_DIR: "/data",
        OMNYO_THREAD_ID: "thr_spoofed",
        OMNYO_SECRET_INTERNAL: "env-strip-me",
        OMNYO_HOST_ENROLL_KEY: "env-enroll",
        OMNYO_SERVER_HEADERS: "env-headers",
        OMNYO_ACCOUNT_POOL_PARENT_TOKEN: "env-pool-token",
        OMNYO_PROVIDER_BRIDGE_RECORD_DIR: "/tmp/env-recordings",
        PATH: "/tmp/evil",
        NODE_OPTIONS: "--require=/tmp/evil.js",
        HTTP_PROXY: "http://127.0.0.1:9999",
        GEMINI_API_KEY: "safe-key",
        OPENCODE_CLIENT: "cli",
      },
      trustedOverrides: {
        OPENCODE_CLIENT: "acp",
      },
    });

    expect(env.OMNYO_PROJECT_ID).toBe("proj_1");
    expect(env.OMNYO_ENVIRONMENT_ID).toBe("env_1");
    expect(env.OMNYO_THREAD_STORAGE).toBe(
      "/data/thread-storage/thr_authoritative",
    );
    expect(env.OMNYO_CLI).toBe("/usr/local/bin/omnyo");
    expect(env.OMNYO_SERVER_URL).toBe("http://127.0.0.1:41234");
    expect(env.OMNYO_HOST_DAEMON_PORT).toBe("41235");
    expect(env.OMNYO_DATA_DIR).toBe("/data");
    expect(env.OMNYO_THREAD_ID).toBe("thr_authoritative");

    expect(env.OMNYO_SECRET_INTERNAL).toBeUndefined();
    expect(env.OMNYO_HOST_ENROLL_KEY).toBeUndefined();
    expect(env.OMNYO_SERVER_HEADERS).toBeUndefined();
    expect(env.OMNYO_ACCOUNT_POOL_PARENT_TOKEN).toBeUndefined();
    expect(env.OMNYO_PROVIDER_BRIDGE_RECORD_DIR).toBeUndefined();

    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(env.HOME).toBe("/Users/tester");
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.HTTP_PROXY).toBeUndefined();
    expect(env.GEMINI_API_KEY).toBe("safe-key");
    expect(env.OPENCODE_CLIENT).toBe("acp");
  });
});
