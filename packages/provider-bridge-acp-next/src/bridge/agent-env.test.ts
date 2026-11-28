import { describe, expect, it } from "vitest";
import { buildAcpAgentEnv, isBlockedAcpAgentEnvName } from "./agent-env.js";

describe("buildAcpAgentEnv", () => {
  it("filters dangerous loader, shell startup, proxy, and process-control overrides", () => {
    const blocked = [
      "PATH",
      "HOME",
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
      expect(isBlockedAcpAgentEnvName(key), key).toBe(true);
    }

    const env = buildAcpAgentEnv({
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
