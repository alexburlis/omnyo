import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { getAcpProviderHealth } from "../acp/provider-maintenance.js";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  antigravityAutoTools,
  ensureAntigravityApprovals,
  inspectAntigravityApprovals,
} from "../acp/antigravity-approvals.js";
import {
  createAcpBridgeTestEnv,
  FAKE_AGENT_PATH,
  launchProviderOptions,
  providerThreadIdOf,
  executionOptions,
} from "./bridge-test-harness.js";

const homes: string[] = [];

function host() {
  const home = mkdtempSync(join(tmpdir(), "omnyo-approval-test-"));
  homes.push(home);
  const file = join(home, ".gemini", "antigravity-cli", "settings.json");

  const save = (text: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };

  return { home, file, save, read: () => readFileSync(file, "utf8") };
}

afterEach(() => {
  vi.unstubAllEnvs();

  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});

const names = [
  "omnyo_lookup",
  "glance_show",
  "glance_set",
  "report_chat_outcome",
];

const rules = names.map((name) => `mcp(omnyo-bridge/${name})`);

const dynamicTools = [
  ...names,
  "shell",
  "check_ui",
  "glance_set_extra",
  "glance_set",
  "*",
].map((name) => ({ name, description: name, inputSchema: { type: "object" } }));

const launch = {
  dialectId: "antigravity",
  permissionMode: "auto" as const,
  agent: { command: "agy.exe", args: ["acp"] },
  dynamicTools,
};

describe("Antigravity host permissions", () => {
  it("limits provisioning to native Auto sessions and advertised tools", () => {
    expect(antigravityAutoTools(launch)).toEqual(names);
    expect(
      antigravityAutoTools({
        ...launch,
        dynamicTools: dynamicTools.slice(1, 2),
      }),
    ).toEqual(["glance_show"]);

    for (const overrides of [
      { dialectId: "cursor" },
      { agent: { command: "wrapper", args: ["acp"] } },
      { agent: { command: "agy", args: ["acp", "--app-data-dir", "other"] } },
      { permissionMode: "full" as const },
      { permissionMode: "accept-edits" as const },
      { promptMode: "plan" as const },
      { dynamicTools: [] },
    ])
      expect(antigravityAutoTools({ ...launch, ...overrides })).toEqual([]);
  });

  it("checks each host without writing and merges concurrent starts without duplicate grants", async () => {
    const source = host();
    const target = host();
    source.save('{"toolPermission":"always-proceed"}');
    expect(await inspectAntigravityApprovals(source.home)).toBeNull();
    expect(await inspectAntigravityApprovals(target.home)).toContain("missing");
    expect(existsSync(target.file)).toBe(false);

    const previous = {
      model: "keep",
      permissions: {
        allow: ["command(git status)"],
        ask: ["command(*)"],
        deny: ["write_file(*)"],
      },
    };

    target.save(JSON.stringify(previous));

    const results = await Promise.all(
      [...names, "glance_set", "*", "shell", "glance_set_extra"].map((name) =>
        ensureAntigravityApprovals([name], target.home),
      ),
    );

    expect(results.every((result) => result === null)).toBe(true);

    const saved = target.read();
    const data = JSON.parse(saved);

    expect(data.permissions.allow.sort()).toEqual(
      [...previous.permissions.allow, ...rules].sort(),
    );
    expect(data).toMatchObject({
      model: "keep",
      permissions: {
        ask: previous.permissions.ask,
        deny: previous.permissions.deny,
      },
    });
    expect(await inspectAntigravityApprovals(target.home)).toBeNull();
    expect(await ensureAntigravityApprovals(names, target.home)).toBeNull();
    expect(target.read()).toBe(saved);
    expect(source.read()).toBe('{"toolPermission":"always-proceed"}');
  });

  it("honors explicit rules, including a partial restriction", async () => {
    const target = host();

    target.save(
      JSON.stringify({ permissions: { ask: [rules[0]], deny: [rules[2]] } }),
    );
    expect(await ensureAntigravityApprovals(names, target.home)).toContain(
      "restrict",
    );
    expect(JSON.parse(target.read()).permissions).toEqual({
      ask: [rules[0]],
      deny: [rules[2]],
      allow: [rules[1], rules[3]],
    });

    for (const policy of [
      { toolPermission: "strict" },
      { permissions: { ask: ["mcp(*)"] } },
      { permissions: { deny: ["mcp(omnyo-bridge/*)"] } },
    ]) {
      const original = JSON.stringify(policy);
      target.save(original);
      expect(await ensureAntigravityApprovals(names, target.home)).toContain(
        "restrict",
      );
      expect(target.read()).toBe(original);
    }
  });

  it("keeps malformed settings intact and out of diagnostics", async () => {
    const target = host();

    for (const text of [
      '{"private":',
      "[]",
      '{"permissions":{"allow":"private"}}',
      '{"permissions":{"deny":null}}',
    ]) {
      target.save(text);

      const warning = await ensureAntigravityApprovals(names, target.home);

      expect(warning).toContain("could not verify");
      expect(warning).not.toContain("private");
      expect(target.read()).toBe(text);
    }
  });

  it.skipIf(process.platform === "win32")(
    "refuses an indirect settings file",
    async () => {
      const a = host();
      const b = host();

      a.save("{}");
      mkdirSync(dirname(b.file), { recursive: true });
      symlinkSync(a.file, b.file);
      expect(await ensureAntigravityApprovals(names, b.home)).toContain(
        "could not verify",
      );
      expect(a.read()).toBe("{}");
    },
  );

  it.skipIf(process.platform === "win32")(
    "provisions the destination before starting the ACP process on resume",
    async () => {
      const target = host();
      vi.stubEnv("HOME", target.home);
      expect(homedir()).toBe(target.home);

      const command = join(target.home, "agy");

      writeFileSync(
        command,
        `#!/bin/sh
if [ "$1" = "--version" ]; then echo 1.5.20; exit 0; fi
test -f "${target.file}" || exit 81
exec "${process.execPath}" "${FAKE_AGENT_PATH}" "$@"
`,
        { mode: 0o700 },
      );

      const env = createAcpBridgeTestEnv();

      try {
        const providerOptions = launchProviderOptions({
          dialectId: "antigravity",
          agent: { command, args: ["acp"] },
          envVars: { FAKE_ACP_LOAD_SESSION: "1" },
        });

        const health = () =>
          getAcpProviderHealth({
            command,
            dialectId: "antigravity",
            maintenance: undefined,
          });

        expect(await health()).toMatchObject({
          health: {
            status: "ready",
            statusMessage: expect.stringContaining("missing"),
          },
        });
        expect(existsSync(target.file)).toBe(false);

        const result = await env.rawRequest("thread/resume", {
          threadId: "destination",
          providerThreadId: "source",
          cwd: env.workspaceDir,
          instructionMode: "append",
          dynamicTools: dynamicTools.slice(0, 4),
          options: executionOptions({
            permissionMode: "auto",
            providerOptions,
          }),
        });

        expect(result.error).toBeUndefined();
        env.registerThread("destination", providerThreadIdOf(result));
        expect(JSON.parse(target.read())).toEqual({
          permissions: { allow: rules },
        });
        expect(await health()).toMatchObject({
          health: { status: "ready", statusMessage: null },
        });
      } finally {
        await env.cleanup();
      }
    },
  );
});
