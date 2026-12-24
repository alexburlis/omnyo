import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type {
  PromptInput,
  RuntimePermissionPolicy,
} from "@omnyo/plugin-sdk/provider-bridge";
import {
  buildCodexConfig,
  codexPermissionProfileListSchema,
  codexSandboxConfigSchema,
  codexSandboxRequirementsSchema,
  codexSupportsAgentsEnabled,
  codexSupportsDeferredNamespace,
  gitWritableRootsForWorkspace,
  resolveCodexInstructionOverrides,
  resolveCodexSandboxControl,
  toCodexDynamicTools,
  toCodexPermissionSettings,
  toCodexServiceTier,
  toCodexThreadPermissionSettings,
  toCodexUserInput,
} from "./session-params.js";
import type { CodexSessionOptions } from "./session-params.js";

const WORKSPACE_ASK_OPTIONS = {
  permissionMode: "accept-edits",
  permissionScope: "workspace",
  approvalReviewer: "user",
  permissionEscalation: "ask",
} satisfies RuntimePermissionPolicy;

const WORKSPACE_DENY_OPTIONS = {
  ...WORKSPACE_ASK_OPTIONS,
  permissionEscalation: "deny",
} satisfies RuntimePermissionPolicy;

const AUTO_ASK_OPTIONS = {
  permissionMode: "auto",
  permissionScope: "workspace",
  approvalReviewer: "automatic",
  permissionEscalation: "ask",
} satisfies RuntimePermissionPolicy;

const AUTO_DENY_OPTIONS = {
  ...AUTO_ASK_OPTIONS,
  permissionEscalation: "deny",
} satisfies RuntimePermissionPolicy;

const FULL_OPTIONS = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
} satisfies RuntimePermissionPolicy;

interface LinkedWorktreeFixture {
  commonDir: string;
  gitDir: string;
  workspacePath: string;
}

const SANDBOX_CONTROL = {
  kind: "sandbox",
  workspaceNetworkAccess: true,
} as const;

const PROFILE_CONTROL = {
  kind: "profile",
  workspaceProfile: "sandboxed",
  workspaceAllowed: true,
  fullAccessAllowed: true,
} as const;

function withLinkedWorktree(fn: (f: LinkedWorktreeFixture) => void): void {
  const rootPath = realpathSync.native(
    mkdtempSync(path.join(tmpdir(), "omnyo-codex-worktree-")),
  );

  const workspacePath = path.join(rootPath, "worktree");
  const commonDir = path.join(rootPath, "repo.git");
  const gitDir = path.join(commonDir, "worktrees", "bb1");
  const headRefParent = path.join(commonDir, "refs", "heads", "omnyo");
  const headLogParent = path.join(commonDir, "logs", "refs", "heads", "omnyo");

  mkdirSync(workspacePath, { recursive: true });
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(path.join(commonDir, "objects"), { recursive: true });
  mkdirSync(headRefParent, { recursive: true });
  mkdirSync(headLogParent, { recursive: true });
  writeFileSync(path.join(workspacePath, ".git"), `gitdir: ${gitDir}\n`);
  writeFileSync(
    path.join(gitDir, "gitdir"),
    `${path.join(workspacePath, ".git")}\n`,
  );
  writeFileSync(path.join(gitDir, "commondir"), "../..\n");
  writeFileSync(path.join(gitDir, "HEAD"), "ref: refs/heads/omnyo/probe\n");

  try {
    fn({ commonDir, gitDir, workspacePath });
  } finally {
    rmSync(rootPath, { recursive: true, force: true });
  }
}

const workspaceConfigForCwd = (cwd: string) =>
  buildCodexConfig({
    supportsAgentsEnabled: true,
    sandboxControl: SANDBOX_CONTROL,
    threadId: "omnyo-thread-1",
    additionalWorkspaceWriteRoots: [],
    gitWritableRoots: gitWritableRootsForWorkspace(cwd),
    options: WORKSPACE_ASK_OPTIONS,
  });

const expectWritableRootsAbsent = (
  config: ReturnType<typeof buildCodexConfig>,
) =>
  expect(config).toEqual(
    expect.not.objectContaining({
      "sandbox_workspace_write.writable_roots": expect.anything(),
    }),
  );

const permissionSettings = (
  options: CodexSessionOptions,
  additionalWorkspaceWriteRoots: readonly string[] = [],
) =>
  toCodexPermissionSettings({
    additionalWorkspaceWriteRoots,
    gitWritableRoots: [],
    options,
    sandboxControl: SANDBOX_CONTROL,
  });

const configFor = (
  options: CodexSessionOptions,
  supportsAgentsEnabled = true,
) =>
  buildCodexConfig({
    supportsAgentsEnabled,
    sandboxControl: SANDBOX_CONTROL,
    threadId: "omnyo-thread-1",
    additionalWorkspaceWriteRoots: [],
    gitWritableRoots: [],
    options,
  });

describe("gitWritableRootsForWorkspace", () => {
  it.each([
    {
      label: "escaping canonical containment",
      mutate: (f: LinkedWorktreeFixture) =>
        writeFileSync(path.join(f.workspacePath, ".git"), "gitdir: /\n"),
    },
    {
      label: "missing commondir",
      mutate: (f: LinkedWorktreeFixture) =>
        rmSync(path.join(f.gitDir, "commondir"), { force: true }),
    },
    {
      label: "empty commondir",
      mutate: (f: LinkedWorktreeFixture) =>
        writeFileSync(path.join(f.gitDir, "commondir"), "\n"),
    },
  ])("rejects linked worktree git roots for $label", ({ mutate }) => {
    withLinkedWorktree((f) => {
      mutate(f);
      expect(gitWritableRootsForWorkspace(f.workspacePath)).toEqual([]);
      const config = workspaceConfigForCwd(f.workspacePath);
      expect(JSON.stringify(config)).not.toContain(f.commonDir);
      expectWritableRootsAbsent(config);
    });
  });

  it("rejects linked worktree git roots from a foreign workspace", () => {
    withLinkedWorktree((f) =>
      withLinkedWorktree((foreign) => {
        writeFileSync(
          path.join(f.workspacePath, ".git"),
          `gitdir: ${foreign.gitDir}\n`,
        );
        expect(gitWritableRootsForWorkspace(f.workspacePath)).toEqual([]);
        expectWritableRootsAbsent(workspaceConfigForCwd(f.workspacePath));
      }),
    );
  });

  it("rejects symlinked workspace .git files", () => {
    withLinkedWorktree((f) =>
      withLinkedWorktree((foreign) => {
        rmSync(path.join(f.workspacePath, ".git"), { force: true });
        symlinkSync(
          path.join(foreign.workspacePath, ".git"),
          path.join(f.workspacePath, ".git"),
        );
        expect(gitWritableRootsForWorkspace(f.workspacePath)).toEqual([]);
        expectWritableRootsAbsent(workspaceConfigForCwd(f.workspacePath));
      }),
    );
  });

  it("tolerates missing linked worktree ref and reflog dirs", () => {
    withLinkedWorktree((f) => {
      const expected = [f.gitDir, path.join(f.commonDir, "objects")];

      rmSync(path.join(f.commonDir, "refs"), { recursive: true, force: true });
      rmSync(path.join(f.commonDir, "logs"), { recursive: true, force: true });
      expect(gitWritableRootsForWorkspace(f.workspacePath)).toEqual(expected);
      expect(workspaceConfigForCwd(f.workspacePath)).toMatchObject({
        "sandbox_workspace_write.writable_roots": expected,
      });
    });
  });

  it.each([
    { label: "parent traversal", headContent: "ref: refs/heads/../main\n" },
    { label: "absolute path", headContent: "ref: /tmp/omnyo-main\n" },
    { label: "empty path segment", headContent: "ref: refs/heads//main\n" },
  ])(
    "skips linked worktree ref/log roots for unsafe HEAD ref: $label",
    ({ headContent }) => {
      withLinkedWorktree((f) => {
        writeFileSync(path.join(f.gitDir, "HEAD"), headContent);
        expect(gitWritableRootsForWorkspace(f.workspacePath)).toEqual([
          f.gitDir,
          path.join(f.commonDir, "objects"),
        ]);
      });
    },
  );

  it("includes branch ref roots for detached HEAD so later branch commits can update refs", () => {
    withLinkedWorktree((f) => {
      const expected = [
        f.gitDir,
        path.join(f.commonDir, "objects"),
        path.join(f.commonDir, "refs", "heads"),
        path.join(f.commonDir, "logs", "refs", "heads"),
      ];

      writeFileSync(
        path.join(f.gitDir, "HEAD"),
        "0123456789abcdef0123456789abcdef01234567\n",
      );
      expect(gitWritableRootsForWorkspace(f.workspacePath)).toEqual(expected);
      expect(workspaceConfigForCwd(f.workspacePath)).toMatchObject({
        "sandbox_workspace_write.writable_roots": expected,
      });
    });
  });

  it.each([
    {
      label: "objects",
      prefix: "omnyo-codex-objects-escape-",
      rel: "objects",
      seedGitDir: false,
    },
    {
      label: "worktrees",
      prefix: "omnyo-codex-worktrees-escape-",
      rel: "worktrees",
      seedGitDir: true,
    },
    {
      label: "refs",
      prefix: "omnyo-codex-refs-escape-",
      rel: "refs",
      seedGitDir: false,
    },
    {
      label: "logs refs",
      prefix: "omnyo-codex-logs-refs-escape-",
      rel: path.join("logs", "refs"),
      seedGitDir: false,
    },
  ])(
    "rejects linked worktree git roots when $label symlink escapes common dir",
    ({ prefix, rel, seedGitDir }) => {
      withLinkedWorktree((f) => {
        const outsidePath = realpathSync.native(
          mkdtempSync(path.join(tmpdir(), prefix)),
        );

        try {
          const target = path.join(f.commonDir, rel);

          rmSync(target, { recursive: true, force: true });

          if (seedGitDir) {
            const escaped = path.join(outsidePath, "bb1");

            mkdirSync(escaped, { recursive: true });
            writeFileSync(
              path.join(escaped, "gitdir"),
              `${path.join(f.workspacePath, ".git")}\n`,
            );
            writeFileSync(path.join(escaped, "commondir"), `${f.commonDir}\n`);
            writeFileSync(
              path.join(escaped, "HEAD"),
              "ref: refs/heads/omnyo/probe\n",
            );
          }

          symlinkSync(outsidePath, target, "dir");
          const config = workspaceConfigForCwd(f.workspacePath);
          expect(gitWritableRootsForWorkspace(f.workspacePath)).toEqual([]);
          expect(JSON.stringify(config)).not.toContain(outsidePath);
          expect(JSON.stringify(config)).not.toContain(f.gitDir);
          expectWritableRootsAbsent(config);
        } finally {
          rmSync(outsidePath, { recursive: true, force: true });
        }
      });
    },
  );
});

describe("codex permission settings", () => {
  it("defaults full permission scope to unreviewed danger-full-access", () => {
    expect(permissionSettings(FULL_OPTIONS)).toEqual({
      approvalPolicy: "never",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "dangerFullAccess" },
    });
    expect(
      resolveCodexInstructionOverrides({
        instructionMode: "append",
        options: {},
      }),
    ).toEqual({});
  });

  it("keeps automatic review on-request under deny escalation", () => {
    expect(permissionSettings(AUTO_DENY_OPTIONS)).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
    });
  });

  it("maps deny escalation to no approval prompts while staying workspace-write", () => {
    expect(
      toCodexThreadPermissionSettings(WORKSPACE_DENY_OPTIONS, SANDBOX_CONTROL),
    ).toMatchObject({
      approvalPolicy: "never",
      sandbox: "workspace-write",
    });
  });

  it("maps workspace-write to the full workspaceWrite sandbox policy", () => {
    expect(permissionSettings(WORKSPACE_ASK_OPTIONS)).toEqual({
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandboxPolicy: {
        type: "workspaceWrite",
        writableRoots: [],
        networkAccess: true,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
    });
  });

  it("passes additional workspace-write roots through in order", () => {
    const roots = [
      "/repo/.git/worktrees/omnyo13",
      "/repo/.git/objects",
      "/repo/.git/refs",
      "/repo/.git/logs",
    ];

    expect(permissionSettings(WORKSPACE_ASK_OPTIONS, roots)).toMatchObject({
      sandboxPolicy: { type: "workspaceWrite", writableRoots: roots },
    });
  });

  it("carries the resolved workspace network access into the sandbox policy", () => {
    expect(
      toCodexPermissionSettings({
        additionalWorkspaceWriteRoots: [],
        gitWritableRoots: [],
        options: WORKSPACE_ASK_OPTIONS,
        sandboxControl: { kind: "sandbox", workspaceNetworkAccess: false },
      }),
    ).toMatchObject({
      sandboxPolicy: { type: "workspaceWrite", networkAccess: false },
    });
  });

  it("selects the workspace permission profile instead of a sandbox policy", () => {
    const expected = {
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      permissions: "sandboxed",
    };

    expect(
      toCodexPermissionSettings({
        additionalWorkspaceWriteRoots: ["/repo/.git/objects"],
        gitWritableRoots: [],
        options: WORKSPACE_ASK_OPTIONS,
        sandboxControl: PROFILE_CONTROL,
      }),
    ).toEqual(expected);
    expect(
      toCodexThreadPermissionSettings(WORKSPACE_ASK_OPTIONS, PROFILE_CONTROL),
    ).toEqual(expected);
  });

  it("selects Codex's full-access profile when its requirements allow it", () => {
    expect(
      toCodexThreadPermissionSettings(FULL_OPTIONS, PROFILE_CONTROL),
    ).toMatchObject({ permissions: ":danger-full-access" });
  });

  it("refuses full access when Codex requirements do not allow it", () => {
    expect(() =>
      toCodexPermissionSettings({
        additionalWorkspaceWriteRoots: [],
        gitWritableRoots: [],
        options: FULL_OPTIONS,
        sandboxControl: { ...PROFILE_CONTROL, fullAccessAllowed: false },
      }),
    ).toThrow(
      "Codex requirements on this machine do not allow full access (:danger-full-access).",
    );
  });

  it("maps auto to automatic workspace review", () => {
    expect(permissionSettings(AUTO_ASK_OPTIONS)).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
      sandboxPolicy: { type: "workspaceWrite", networkAccess: true },
    });
  });
});

describe("buildCodexConfig", () => {
  it("disables provider user-input requests without overriding web search", () => {
    const config = configFor(FULL_OPTIONS);
    expect(config).toMatchObject({});
    expect(JSON.stringify(config)).not.toContain("tools.web_search");
  });

  it("disables Codex memory recall and generation", () => {
    expect(configFor({ ...FULL_OPTIONS, memoryEnabled: false })).toMatchObject({
      "memories.generate_memories": false,
      "memories.use_memories": false,
    });
  });

  it("disables Codex native subagents", () => {
    const config = configFor({
      ...FULL_OPTIONS,
      providerSubagentsEnabled: false,
    });

    expect(config).toMatchObject({
      "agents.enabled": false,
      "features.multi_agent_v2": false,
    });
    expect(config).not.toHaveProperty("features.multi_agent");
    expect(config).not.toHaveProperty(
      "features.multi_agent_v2.max_concurrent_threads_per_session",
    );
  });

  it("keeps the legacy subagent settings for Codex before 0.145.0", () => {
    const config = configFor(
      { ...FULL_OPTIONS, providerSubagentsEnabled: false },
      false,
    );

    expect(config).toMatchObject({
      "features.multi_agent": false,
      "features.multi_agent_v2.max_concurrent_threads_per_session": 1,
    });
    expect(config).not.toHaveProperty("agents.enabled");
    expect(config).not.toHaveProperty("features.multi_agent_v2");
  });

  it.each([true, undefined])(
    "preserves native subagent configuration when enabled is %s",
    (providerSubagentsEnabled) => {
      const config = configFor({ ...FULL_OPTIONS, providerSubagentsEnabled });
      expect(config).not.toHaveProperty("agents.enabled");
      expect(config).not.toHaveProperty("features.multi_agent_v2");
      expect(config).not.toHaveProperty("features.multi_agent");
    },
  );

  it("forces only Omnyo's context variables past Codex's shell_environment_policy", () => {
    const config = configFor({
      ...FULL_OPTIONS,
      envVars: {
        OMNYO_THREAD_ID: "spoofed-thread",
        OMNYO_PROJECT_ID: "proj_1",
        OMNYO_ENVIRONMENT_ID: "env_1",
        OMNYO_THREAD_STORAGE: "/data/thread-storage/omnyo-thread-1",
        OMNYO_CLI: "/data/bin/bb",
        OMNYO_SERVER_URL: "http://127.0.0.1:3334",
        OMNYO_HOST_DAEMON_PORT: "3335",
        QA_PROJECT_VAR: "project-value",
        CODEX_OPENAI_BASE_URL: "http://127.0.0.1:3334/pool/v1",
        CODEX_POOL_AUTH_TOKEN: "pool-hub-token",
        OMNYO_ACCOUNT_POOL_PARENT_TOKEN: "pool-hub-token",
        GH_TOKEN: "gh-token",
        PLUGIN_API_URL: "http://127.0.0.1:3334/plugins/example/auth",
      },
    });

    expect(
      Object.entries(config ?? {}).filter(([key]) =>
        key.startsWith("shell_environment_policy."),
      ),
    ).toEqual([
      ["shell_environment_policy.set.OMNYO_PROJECT_ID", "proj_1"],
      ["shell_environment_policy.set.OMNYO_ENVIRONMENT_ID", "env_1"],
      [
        "shell_environment_policy.set.OMNYO_THREAD_STORAGE",
        "/data/thread-storage/omnyo-thread-1",
      ],
      ["shell_environment_policy.set.OMNYO_CLI", "/data/bin/bb"],
      [
        "shell_environment_policy.set.OMNYO_SERVER_URL",
        "http://127.0.0.1:3334",
      ],
      ["shell_environment_policy.set.OMNYO_HOST_DAEMON_PORT", "3335"],
      ["shell_environment_policy.set.OMNYO_THREAD_ID", "omnyo-thread-1"],
    ]);
    expect(JSON.stringify(config)).not.toContain("pool-hub-token");
    expect(JSON.stringify(config)).not.toContain("gh-token");
    expect(JSON.stringify(config)).not.toContain("project-value");
  });

  it("maps the reasoning level onto model_reasoning_effort", () => {
    expect(
      configFor({ ...FULL_OPTIONS, reasoningLevel: "high" }),
    ).toMatchObject({ model_reasoning_effort: "high" });
    expect(configFor({ ...FULL_OPTIONS, reasoningLevel: "max" })).toMatchObject(
      { model_reasoning_effort: "max" },
    );
    expect(
      configFor({ ...FULL_OPTIONS, reasoningLevel: "ultra" }),
    ).toMatchObject({ model_reasoning_effort: "ultra" });
    expect(
      configFor({ ...FULL_OPTIONS, reasoningLevel: "none" }),
    ).toMatchObject({ model_reasoning_effort: "none" });

    expect(() =>
      configFor({ ...FULL_OPTIONS, reasoningLevel: "ultracode" }),
    ).toThrow("Codex does not support the ultracode reasoning level.");
  });

  it("preserves a named permission profile filesystem without adding implicit write roots", () => {
    const config = buildCodexConfig({
      supportsAgentsEnabled: true,
      sandboxControl: PROFILE_CONTROL,
      threadId: "omnyo-thread-1",
      additionalWorkspaceWriteRoots: ["/repo/.git/objects"],
      gitWritableRoots: ["/repo/.git/worktrees/omnyo13"],
      options: WORKSPACE_ASK_OPTIONS,
    });

    expect(config).not.toHaveProperty("permissions.sandboxed.filesystem");
    expectWritableRootsAbsent(config);
  });

  it("omits the writable-roots key for a full-access session", () => {
    expectWritableRootsAbsent(
      buildCodexConfig({
        supportsAgentsEnabled: true,
        sandboxControl: SANDBOX_CONTROL,
        threadId: "omnyo-thread-1",
        additionalWorkspaceWriteRoots: ["/repo/.git/objects"],
        gitWritableRoots: [],
        options: FULL_OPTIONS,
      }),
    );
  });
});

describe("codexSupportsAgentsEnabled", () => {
  it.each([
    { userAgent: "omnyo/0.136.0 (Linux; x86_64)", modern: false },
    { userAgent: "omnyo/0.144.0 (Linux; x86_64)", modern: false },
    { userAgent: "omnyo/0.145.0-alpha.1 (Linux; x86_64)", modern: false },
    { userAgent: "omnyo/0.145.0 (Linux; x86_64)", modern: true },
    { userAgent: "omnyo/0.169.0 (Mac OS 27.2.1; arm64)", modern: true },
    { userAgent: "unrecognized", modern: false },
    { userAgent: "omnyo/0.145.00 (Linux; x86_64)", modern: false },
    { userAgent: "unrecognized (OS 99.99.99)", modern: false },
    { userAgent: undefined, modern: false },
  ])("maps $userAgent to $modern", ({ userAgent, modern }) => {
    expect(codexSupportsAgentsEnabled(userAgent)).toBe(modern);
  });
});

const userNetworkOrigin = {
  "sandbox_workspace_write.network_access": {
    name: { type: "user", file: "/home/user/.codex/config.toml" },
  },
};

const BUILT_IN_PROFILES = {
  data: [
    { id: ":read-only", allowed: true },
    { id: ":workspace", allowed: true },
    { id: ":danger-full-access", allowed: false },
    { id: "sandboxed", allowed: true },
  ],
};

describe("resolveCodexSandboxControl", () => {
  it("does not grant full access to a workspace turn when full access is the machine default", () => {
    const control = resolveCodexSandboxControl({
      config: {
        config: { default_permissions: ":danger-full-access" },
        origins: {},
      },
      requirements: { requirements: null },
      profiles: {
        data: [
          { id: ":workspace", allowed: true },
          { id: ":danger-full-access", allowed: true },
        ],
      },
    });

    expect(
      toCodexThreadPermissionSettings(WORKSPACE_ASK_OPTIONS, control),
    ).toMatchObject({ permissions: ":workspace" });
  });

  it("honors Codex 0.136 allowedPermissions when profile summaries omit allowed", () => {
    const control = resolveCodexSandboxControl({
      config: { config: { default_permissions: "sandboxed" }, origins: {} },
      requirements: codexSandboxRequirementsSchema.parse({
        requirements: { allowedPermissions: ["sandboxed"] },
      }),
      profiles: codexPermissionProfileListSchema.parse({
        data: [{ id: "sandboxed" }, { id: ":danger-full-access" }],
      }),
    });

    expect(control).toEqual({
      kind: "profile",
      workspaceProfile: "sandboxed",
      workspaceAllowed: true,
      fullAccessAllowed: false,
    });
    expect(() =>
      toCodexThreadPermissionSettings(FULL_OPTIONS, control),
    ).toThrow("do not allow full access");
  });

  it.each([":read-only", ":workspace"])(
    "preserves the configured built-in profile %s",
    (profile) => {
      expect(
        resolveCodexSandboxControl({
          config: { config: { default_permissions: profile }, origins: {} },
          requirements: { requirements: null },
          profiles: {
            data: [
              { id: profile, allowed: true },
              { id: ":danger-full-access", allowed: false },
            ],
          },
        }),
      ).toEqual({
        kind: "profile",
        workspaceProfile: profile,
        workspaceAllowed: true,
        fullAccessAllowed: false,
      });
    },
  );

  it("fails visibly if a configured profile cannot be read or is denied", () => {
    const args = {
      config: { config: { default_permissions: ":read-only" }, origins: {} },
      requirements: { requirements: null },
    };

    for (const profiles of [
      null,
      { data: [{ id: ":read-only", allowed: false }] },
    ]) {
      expect(() =>
        toCodexThreadPermissionSettings(
          WORKSPACE_ASK_OPTIONS,
          resolveCodexSandboxControl({ ...args, profiles }),
        ),
      ).toThrow("unavailable or denied");
    }
  });

  it("preserves an explicit managed denial of full access", () => {
    const control = resolveCodexSandboxControl({
      config: { config: {}, origins: {} },
      requirements: {
        requirements: { allowedSandboxModes: ["workspace-write"] },
      },
      profiles: null,
    });

    const msg = 'do not allow the requested sandbox mode "danger-full-access"';

    expect(() =>
      toCodexPermissionSettings({
        additionalWorkspaceWriteRoots: [],
        gitWritableRoots: [],
        options: FULL_OPTIONS,
        sandboxControl: control,
      }),
    ).toThrow(msg);
    expect(() =>
      toCodexThreadPermissionSettings(FULL_OPTIONS, control),
    ).toThrow(msg);
  });

  it.each([
    {
      name: "defaults to network access when Codex config leaves it unset",
      config: { config: {}, origins: {} },
      requirements: { requirements: null },
      expected: { kind: "sandbox", workspaceNetworkAccess: true },
    },
    {
      name: "keeps network off when Codex config turns it off",
      config: {
        config: { sandbox_workspace_write: { network_access: false } },
        origins: userNetworkOrigin,
      },
      requirements: { requirements: null },
      expected: { kind: "sandbox", workspaceNetworkAccess: false },
    },
    {
      name: "keeps network on when Codex config turns it on",
      config: {
        config: { sandbox_workspace_write: { network_access: true } },
        origins: userNetworkOrigin,
      },
      requirements: { requirements: null },
      expected: { kind: "sandbox", workspaceNetworkAccess: true },
    },
    {
      name: "uses Codex's default when requirements manage only the network",
      config: { config: {}, origins: {} },
      requirements: { requirements: { network: { enabled: false } } },
      expected: { kind: "sandbox", workspaceNetworkAccess: false },
    },
    {
      name: "retains managed sandbox restrictions",
      config: { config: {}, origins: {} },
      requirements: {
        requirements: { allowedSandboxModes: ["workspace-write"] },
      },
      expected: {
        kind: "sandbox",
        workspaceNetworkAccess: true,
        allowedSandboxModes: ["workspace-write"],
      },
    },
  ])("$name", ({ config, requirements, expected }) => {
    expect(
      resolveCodexSandboxControl({
        config: codexSandboxConfigSchema.parse(config),
        requirements: codexSandboxRequirementsSchema.parse(requirements),
        profiles: null,
      }),
    ).toEqual(expected);
  });

  it.each([
    {
      name: "the admin's required profile",
      config: { config: { default_permissions: "personal" }, origins: {} },
      requirements: { requirements: { defaultPermissions: "sandboxed" } },
    },
    {
      name: "the user's configured profile",
      config: { config: { default_permissions: "sandboxed" }, origins: {} },
      requirements: { requirements: null },
    },
  ])("selects $name and reads whether full access is allowed", (scenario) => {
    expect(
      resolveCodexSandboxControl({
        config: codexSandboxConfigSchema.parse(scenario.config),
        requirements: codexSandboxRequirementsSchema.parse(
          scenario.requirements,
        ),
        profiles: codexPermissionProfileListSchema.parse(BUILT_IN_PROFILES),
      }),
    ).toEqual({
      kind: "profile",
      workspaceProfile: "sandboxed",
      workspaceAllowed: true,
      fullAccessAllowed: false,
    });
  });

  it("leaves full access to Codex when its profile list predates allowed (Codex 0.136-0.141)", () => {
    expect(
      resolveCodexSandboxControl({
        config: codexSandboxConfigSchema.parse({
          config: { default_permissions: "sandboxed" },
          origins: {},
        }),
        requirements: codexSandboxRequirementsSchema.parse({
          requirements: null,
        }),
        profiles: codexPermissionProfileListSchema.parse({
          data: [
            { id: ":read-only", description: null },
            { id: ":workspace", description: null },
            { id: ":danger-full-access", description: null },
            { id: "sandboxed", description: null },
          ],
          nextCursor: null,
        }),
      }),
    ).toEqual({
      kind: "profile",
      workspaceProfile: "sandboxed",
      workspaceAllowed: true,
      fullAccessAllowed: true,
    });
  });
});

describe("resolveCodexInstructionOverrides", () => {
  it("appends instructions as developer instructions", () => {
    const overrides = resolveCodexInstructionOverrides({
      instructionMode: "append",
      options: { instructions: "Focus on the failing tests first." },
    });

    expect(overrides).toEqual({
      developerInstructions: "Focus on the failing tests first.",
    });
    expect(overrides).not.toHaveProperty("baseInstructions");
  });

  it("replaces instructions as base instructions", () => {
    const overrides = resolveCodexInstructionOverrides({
      instructionMode: "replace",
      options: { instructions: "Use this as the complete base prompt." },
    });

    expect(overrides).toEqual({
      baseInstructions: "Use this as the complete base prompt.",
    });
    expect(overrides).not.toHaveProperty("developerInstructions");
  });
});

describe("toCodexServiceTier", () => {
  it("forwards every tier except default as given", () => {
    expect(toCodexServiceTier("fast")).toBe("fast");
    expect(toCodexServiceTier("ultrafast")).toBe("ultrafast");
    expect(toCodexServiceTier("default")).toBeNull();
    expect(toCodexServiceTier(undefined)).toBeUndefined();
  });
});

describe("toCodexDynamicTools", () => {
  it("passes dynamic tool specs through with their input schema intact", () => {
    const inputSchema = {
      type: "object",
      properties: { ping: { type: "boolean" } },
      required: ["ping"],
    };

    expect(
      toCodexDynamicTools([
        { name: "omnyo_test_ping", description: "Ping the host", inputSchema },
      ]),
    ).toEqual([
      {
        type: "function",
        name: "omnyo_test_ping",
        description: "Ping the host",
        inputSchema,
      },
    ]);
    expect(toCodexDynamicTools(undefined)).toBeUndefined();
  });

  it("gates deferred namespace support on Codex 0.179.0+", () => {
    expect(codexSupportsDeferredNamespace(undefined)).toBe(false);
    expect(codexSupportsDeferredNamespace("codex-app-server/0.178.9")).toBe(
      false,
    );
    expect(codexSupportsDeferredNamespace("codex-app-server/0.179.0")).toBe(
      true,
    );
    expect(codexSupportsDeferredNamespace("codex-cli/0.180.1 (darwin)")).toBe(
      true,
    );
  });

  it("wraps deferred-native tools in the omnyo namespace while keeping eager tools flat", () => {
    const inputSchema = {
      type: "object",
      properties: { query: { type: "string" } },
    };

    const wrapped = toCodexDynamicTools(
      [
        {
          name: "omnyo_lookup",
          description: "Lookup procedures.",
          inputSchema,
          exposure: "eager",
        },
        {
          name: "glance_set",
          description: "Update Glance card.",
          inputSchema,
          exposure: "deferred-native",
          searchHint: "glance status card",
        },
      ],
      { supportsDeferredNamespace: true },
    );

    expect(wrapped).toEqual([
      {
        type: "function",
        name: "omnyo_lookup",
        description: "Lookup procedures.",
        inputSchema,
      },
      {
        type: "namespace",
        name: "omnyo",
        description:
          "Omnyo tools. Search to load full schemas and instructions.",
        tools: [
          {
            type: "function",
            name: "glance_set",
            description: "Update Glance card.",
            inputSchema,
            deferLoading: true,
          },
        ],
      },
    ]);

    expect(
      toCodexDynamicTools(
        [
          {
            name: "glance_set",
            description: "Update Glance card.",
            inputSchema,
            exposure: "deferred-native",
          },
        ],
        { supportsDeferredNamespace: false },
      ),
    ).toEqual([
      {
        type: "function",
        name: "glance_set",
        description: "Update Glance card.",
        inputSchema,
      },
    ]);
  });
});

describe("toCodexUserInput", () => {
  it.each(["/", "$"] as const)(
    "delivers selected %s skills by path without interpreting unselected commands",
    (trigger) => {
      const input: PromptInput[] = [
        {
          type: "text",
          text: `${trigger}teach /plan`,
          mentions: [
            {
              start: 0,
              end: 6,
              resource: {
                kind: "command",
                trigger,
                name: "teach",
                source: "skill",
                origin: "project",
                label: "teach",
                argumentHint: null,
              },
            },
          ],
        },
      ];

      expect(
        toCodexUserInput(input, [
          { name: "teach", path: "/workspace/.agents/skills/teach/SKILL.md" },
        ]),
      ).toEqual([
        { type: "text", text: `${trigger}teach /plan`, text_elements: [] },
        {
          type: "skill",
          name: "teach",
          path: "/workspace/.agents/skills/teach/SKILL.md",
        },
      ]);
      expect(
        toCodexUserInput(input, [
          {
            name: "lesson-planner",
            path: "/workspace/.agents/skills/teach/SKILL.md",
          },
        ]),
      ).toContainEqual({
        type: "skill",
        name: "lesson-planner",
        path: "/workspace/.agents/skills/teach/SKILL.md",
      });
      expect(toCodexUserInput(input, [])).toEqual([
        { type: "text", text: `${trigger}teach /plan`, text_elements: [] },
      ]);
      expect(
        toCodexUserInput([
          { type: "text", text: "/teach /plan", mentions: [] },
        ]),
      ).toEqual([{ type: "text", text: "/teach /plan", text_elements: [] }]);
    },
  );

  it("maps every prompt input variant, rendering local files as text", () => {
    const input: PromptInput[] = [
      { type: "text", text: "hello", mentions: [] },
      { type: "image", url: "https://example.com/a.png" },
      { type: "localImage", path: "/tmp/shot.png" },
      { type: "localFile", path: "/tmp/notes.md" },
      { type: "localFile", path: "/tmp/paste.txt", name: "Pasted text 2.txt" },
    ];

    expect(toCodexUserInput(input)).toEqual([
      { type: "text", text: "hello", text_elements: [] },
      { type: "image", url: "https://example.com/a.png" },
      { type: "localImage", path: "/tmp/shot.png" },
      {
        type: "text",
        text: "[Attached file: /tmp/notes.md]",
        text_elements: [],
      },
      {
        type: "text",
        text: '[Attached file "Pasted text 2.txt": /tmp/paste.txt]',
        text_elements: [],
      },
    ]);
  });
});
