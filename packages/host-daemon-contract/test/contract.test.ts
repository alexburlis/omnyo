import { threadCpuUsage } from "node:process";
import { collectOptionalFieldPaths } from "@omnyo/test-helpers";
import {
  TERMINAL_COLS_MAX,
  TERMINAL_DATA_MAX_BASE64_LENGTH,
  TERMINAL_DATA_MAX_BYTES,
  TERMINAL_ROWS_MAX,
  threadScope,
  turnScope,
  type JsonObject,
} from "@omnyo/domain";
import { describe, expect, it } from "vitest";
import * as contract from "../src/index.js";
import {
  HOST_ARTIFACT_MAX_BYTES,
  HOST_DAEMON_PROTOCOL_VERSION,
  HOST_DAEMON_ONLINE_RPC_COMMAND_TYPES,
  HOST_DAEMON_SETTLED_COMMAND_TYPES,
  hostDaemonEnrollRequestSchema,
  hostDaemonEnrollResponseSchema,
  hostDaemonCommandResultSchemaByType,
  hostDaemonCommandSchema,
  hostDaemonDaemonWsMessageSchema,
  hostDaemonEventBatchRequestSchema,
  hostDaemonEventBatchResponseSchema,
  hostDaemonInteractiveInterruptRequestSchema,
  hostDaemonInteractiveInterruptResponseSchema,
  hostDaemonInjectedSkillSourceSchema,
  hostDaemonInteractiveRequestResponseSchema,
  hostDaemonInteractiveRequestSchema,
  hostDaemonOnlineRpcCommandSchema,
  type HostDaemonOnlineRpcCommandType,
  type HostDaemonRpcCommandType,
  hostDaemonOnlineRpcResponseMessageSchema,
  hostDaemonServerWsMessageSchema,
  hostDaemonSessionOpenRequestSchema,
  hostDaemonSessionOpenResponseSchema,
  hostDaemonTerminalOutputChunkSchema,
  threadStopCommandSchema,
  type HostDaemonSettledCommandType,
} from "../src/index.js";

const CLIENT_REQUEST_ID = "creq_23456789ab";

const WORKSPACE_CONTEXT = { workspacePath: "/tmp/workspace" };

const DEFAULT_THREAD_OPTIONS = {
  model: "gpt-5",
  serviceTier: "default" as const,
  reasoningLevel: "medium" as const,
  providerOptions: {},
  permissionMode: "full" as const,
  permissionScope: "full" as const,
  approvalReviewer: null,
  permissionEscalation: null,
};

const TEXT_HELLO_INPUT = { type: "text" as const, text: "hello", mentions: [] };

const ACP_LAUNCH_SPEC = {
  displayName: "Local ACP",
  command: "local-acp",
  args: ["serve"],
  env: {
    LOCAL_ACP_MODE: "test",
  },
  cwd: "/tmp/local-acp",
  modelCli: {
    listArgs: ["models", "list"],
    selectFlag: "--model",
    primaryModels: ["local-default"],
  },
  reasoningCli: {
    flag: "--reasoning-effort",
    supportedLevels: ["low", "medium", "high"],
    levelValues: {
      max: "high",
    },
    defaultLevel: "high",
  },
  nativeReasoning: {
    configId: "reasoning_effort",
    supportedLevels: ["none", "low", "medium", "high", "xhigh", "max"],
    defaultLevel: "medium",
  },
  nativeSkillRoots: {
    user: [".agents/skills"],
    project: [".agents/skills"],
  },
  permissionCli: {
    full: ["--always-approve"],
    insertAfterArgs: 1,
  },
};

type RpcResultFixture =
  | JsonObject
  | contract.HostDaemonOnlineRpcResult<"host.read_file_chunk">
  | contract.HostDaemonOnlineRpcResult<"host.read_image_thumbnail">;

type OnlineRpcResponseResultFixtures = Record<
  HostDaemonOnlineRpcCommandType,
  RpcResultFixture
>;

type SettledResponseResultFixtures = Record<
  HostDaemonSettledCommandType,
  JsonObject
>;

interface OnlineRpcResponseMismatchCase {
  commandType: HostDaemonOnlineRpcCommandType;
  name: string;
  result: JsonObject;
}

interface OnlineRpcResponseRoundTripCase {
  commandType: HostDaemonOnlineRpcCommandType;
  name: string;
  result: JsonObject;
}

const WORKSPACE_UNAVAILABLE_RESULT: JsonObject = {
  outcome: "unavailable",
  failure: {
    code: "path_not_found",
    workspacePath: "/tmp/missing-workspace",
    message: "Workspace path is missing",
  },
};

const WORKSPACE_STATUS_AVAILABLE_RESULT: JsonObject = {
  outcome: "available",
  workspaceStatus: {
    workingTree: {
      insertions: 3,
      deletions: 1,
      lineStatsComplete: true,
      fileCount: 1,
      files: [
        {
          path: "src/index.ts",
          status: "M",
          insertions: 3,
          deletions: 1,
        },
      ],
      hasUncommittedChanges: true,
      state: "dirty_and_committed_unmerged",
    },
    branch: {
      currentBranch: "feature/host-rpc",
      defaultBranch: "main",
    },
    checkout: {
      kind: "branch",
      branchName: "feature/host-rpc",
      headSha: null,
    },
    mergeBase: {
      insertions: 5,
      deletions: 0,
      lineStatsComplete: true,
      fileCount: 1,
      files: [
        {
          path: "README.md",
          status: "A",
          insertions: 5,
          deletions: 0,
        },
      ],
      mergeBaseBranch: "main",
      baseRef: "abc123",
      aheadCount: 1,
      behindCount: 0,
      squashMergeCheckComplete: true,
      hasCommittedUnmergedChanges: true,
      commits: [
        {
          sha: "abcdef123456",
          shortSha: "abcdef1",
          subject: "Add host RPC guard",
          authorName: "Test User",
          authoredAt: 1_700_000_000_000,
        },
      ],
    },
  },
};

const WORKSPACE_DIFF_AVAILABLE_RESULT: JsonObject = {
  outcome: "available",
  diff: {
    diff: "diff --git a/src/index.ts b/src/index.ts\n",
    truncated: false,
    shortstat: "1 file changed, 3 insertions(+), 1 deletion(-)",
    files: "src/index.ts\n",
    mergeBaseRef: "abc123",
  },
};

const DIRECT_PROBE_INSPECTION_RESULT = {
  hostId: "host-primary",
  workerInstanceId: "worker-current",
  sessionId: "session-current",
  probe: null,
};

const DIRECT_PROBE_OWNER = {
  phase: "uncommitted",
  ownerFingerprint: "a".repeat(64),
  coordinatorInstanceId: "coordinator-owner",
  sessionId: "session-owner",
};

const ONLINE_RPC_RESPONSE_RESULT_FIXTURES: OnlineRpcResponseResultFixtures = {
  "shared.run.prepare": {
    workspacePath: "/workspace/shared",
    runId: "run-shared",
    expiresAt: 1700000000000,
  },
  "claude-profile/manage": { action: "list", supported: true, profiles: [] },
  "host.housekeeping.status": {
    status: "complete",
    checkedAt: 1700000000000,
    memoryPressure: { status: "observed", level: "normal" },
    idleGraceMs: 120000,
    reapedSessions: [
      {
        environmentId: "environment-idle",
        threadId: "thread-idle",
        providerId: "codex",
        idleForMs: 180000,
      },
    ],
    retainedSessions: [],
  },
  "host.prepare_workspace_identity_v1": {
    status: "current",
    rootPath: "/workspace/.omnyo",
  },
  "host.preview.status": {
    state: "stopped",
    checkedAt: 0,
    detail: null,
    runId: null,
  },
  "host.preview.ensure": {
    state: "online",
    checkedAt: 0,
    detail: null,
    runId: "preview-run",
  },
  "terminal.foreground": { state: "busy", command: "npm run dev" },
  "preview.http": {
    status: 200,
    headers: [["content-type", "text/plain"]],
    bodyBase64: "",
  },
  "preview.socket.open": { protocol: "" },
  "preview.socket.read": { messages: [], closed: false },
  "preview.socket.write": {},
  "preview.socket.close": {},
  "runtime_update.acquire": { held: true },
  "runtime_update.release": { released: true },
  "server_access.probe_direct": { ok: true },
  "server_access.prove_current_primary": { ok: true },
  "server_access.release_direct_probe": { ok: true },
  "server_access.inspect_direct_probe": DIRECT_PROBE_INSPECTION_RESULT,
  "environment.hook.run": {},
  "environment.hook.cancel": { status: "terminated" },
  "desktop.browser.list_instances": { instances: [] },
  "desktop.browser.profile_renderer": {
    requestedDurationMs: 200,
    actualDurationMs: 201,
    sampleIntervalUs: 1000,
    totalSamples: 4,
    omittedSamples: 1,
    hotspots: [{ assetPath: "/assets/app.js", line: 1, column: 2, hits: 2 }],
    builtinSamples: { idle: 1, program: 0, garbageCollection: 0 },
    truncated: false,
  },
  "desktop.browser.list_tabs": { tabs: [] },
  "desktop.browser.create_tab": {
    tab: {
      tabId: "tab",
      threadId: "thread",
      title: "",
      url: "about:blank",
      presentation: "hidden",
      control: null,
    },
  },
  "desktop.browser.reveal_tab": { ok: true },
  "desktop.browser.close_tab": { ok: true },
  "desktop.browser.capture_tab": {
    mimeType: "image/jpeg",
    width: 800,
    height: 600,
    base64: "",
  },
  "desktop.browser.acquire_control": {
    lease: {
      leaseId: "lease",
      controllerLabel: "Agent",
      expiresAt: 1700000000000,
    },
  },
  "desktop.browser.open_connection": {
    wsEndpoint: "ws://127.0.0.1:1234/scoped",
    expiresAt: 1700000000000,
  },
  "desktop.browser.release_control": { ok: true },
  "desktop.browser.list_import_sources": {
    sources: [
      {
        id: "chrome",
        name: "Google Chrome",
        profiles: [{ directory: "Default", name: "Person 1", cookieCount: 12 }],
      },
      {
        id: "safari",
        name: "Safari",
        profiles: [],
        unavailable: "notInstalled",
      },
    ],
  },
  "desktop.browser.import_cookies": {
    ok: true,
    imported: 12,
    skipped: 1,
    skippedDomains: ["example.com"],
  },
  "desktop.browser.cookie_sync_status": {
    source: null,
    running: false,
    lastRun: null,
    nextRunAt: null,
  },
  "desktop.browser.cookie_sync_configure": {
    source: { sourceId: "dia", sourceProfileDirectory: "Profile 7" },
    running: false,
    lastRun: {
      ok: true,
      at: 1700000000000,
      imported: 4,
      removed: 1,
      skipped: 0,
    },
    nextRunAt: 1700000900000,
  },
  "desktop.browser.cookie_sync_run": {
    source: { sourceId: "dia", sourceProfileDirectory: "Profile 7" },
    running: false,
    lastRun: { ok: false, at: 1700000000000, reason: "needsKeychainApproval" },
    nextRunAt: 1700000900000,
  },
  "plugin.host.call": { output: { ok: true } },
  "plugin.host.cancel": { cancelled: true },
  "plugin.host.dispose": { disposed: true },
  "connect-tunnel.ensure-identity": {
    label: "sawyer-air",
    baseDomain: "example.test",
  },
  "host.content_search_v1": { kind: "cancelled" },
  "host.list_files": {
    files: [
      {
        path: "src/index.ts",
        name: "index.ts",
      },
    ],
    truncated: false,
  },
  "host.list_paths": {
    paths: [
      {
        kind: "directory",
        path: "src",
        name: "src",
        score: 0,
        positions: [],
      },
      {
        kind: "file",
        path: "src/index.ts",
        name: "index.ts",
        score: 1,
        positions: [0, 4],
      },
    ],
    truncated: false,
  },
  "host.mkdir": { ok: true },
  "host.move_path": { ok: true },
  "host.delete_thread_storage": { ok: true },
  "host.remove_path": { ok: true },
  "host.browse_directory": {
    directory: "/home/me/project",
    parent: "/home/me",
    entries: [
      { kind: "directory", name: "src", path: "/home/me/project/src" },
      { kind: "file", name: "README.md", path: "/home/me/project/README.md" },
    ],
  },
  "host.agent_processes.terminate": {
    contained: true,
    terminatedProcessCount: 3,
  },
  "host.paths_exist": {
    existence: {
      "/home/me/project": true,
      "/home/me/missing": false,
    },
  },
  "host.rtk_status": { installed: false },
  "host.rtk_install": {
    installed: true,
    version: "rtk 1.0.0",
    binaryPath: "/usr/local/bin/rtk",
    hooksConfigured: false,
    method: "homebrew",
    output: "ok",
  },
  "host.macos_permissions": {
    platform: "darwin",
    checkedAt: "2026-12-09T15:00:00.000Z",
    overall: "ready",
    fullDiskAccess: { status: "granted" },
    screenRecording: { status: "granted" },
    launchAgentAttribution: {
      status: "appBundle",
      plistPath:
        "/Users/me/Library/LaunchAgents/app.omnyo.private-coordinator.plist",
      label: "app.omnyo.private-coordinator",
      currentProgram: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      appBundleInstalled: true,
      plistUpdatedPendingRestart: false,
      canRepairInApp: false,
    },
  },
  "host.macos_permissions.repair_launch_agent": {
    status: "restarting",
    plistPath:
      "/Users/me/Library/LaunchAgents/app.omnyo.private-coordinator.plist",
    label: "app.omnyo.private-coordinator",
    appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    supervisorPath: "/Users/me/.omnyo/bin/launchd-supervisor.mjs",
    backupPath:
      "/Users/me/Library/LaunchAgents/app.omnyo.private-coordinator.plist.bak",
  },
  "host.macos_permissions.open_settings": {
    opened: true,
  },
  "host.macos_spotlight": {
    platform: "darwin",
    checkedAt: "2026-12-09T15:00:00.000Z",
    indexingState: "enabled",
    exclusionsReadable: false,
    existingExclusions: ["/Users/me/projects"],
    recommendedFolders: [
      {
        path: "/Users/me/projects",
        label: "~/projects",
        category: "code",
        reason: "Code repositories, node_modules, and build outputs",
        excluded: true,
      },
    ],
    pendingCount: 0,
    latestBackup: {
      backupPath:
        "/Users/me/.omnyo/backups/spotlight/VolumeConfiguration.2026-12-09T15-00-00-000Z.plist",
      createdAt: "2026-12-09T15:00:00.000Z",
      excludedCount: 1,
    },
    canApplyInApp: true,
  },
  "host.macos_spotlight.apply": {
    status: "applied",
    indexingEnabled: true,
    addedPaths: ["/Users/me/projects"],
    alreadyExcludedPaths: [],
    totalExclusions: 1,
    backupPath:
      "/Users/me/.omnyo/backups/spotlight/VolumeConfiguration.2026-12-09T15-00-00-000Z.plist",
    restartedMds: true,
  },
  "host.macos_spotlight.restore": {
    status: "restored",
    restoredFromBackupPath:
      "/Users/me/.omnyo/backups/spotlight/VolumeConfiguration.2026-12-09T15-00-00-000Z.plist",
    restartedMds: true,
  },
  "host.macos_spotlight.open_settings": {
    opened: true,
  },
  "host.capabilities_v1": {
    providers: [],
    acp: [],
    profiles: null,
    mcp: [],
    unreadable: [],
  },
  "host.detect_provider_clis": { providers: [] },
  "project.inspect": {
    path: "/home/me/project",
    gitRemoteUrl: "git@example.com:me/project.git",
  },
  "project.inspect_checkout": {
    generation: "probe-1",
    directoryIdentity: "1:123",
    path: "/home/me/project",
    state: "ready",
    head: "a".repeat(40),
    branch: "main",
    fingerprint: "b".repeat(64),
    staged: 0,
    unstaged: 1,
    untracked: 0,
  },
  "project.checkout_claim": { ok: true },
  "project.clone_default_path": {
    path: "/home/me/.omnyo/checkouts/project",
  },
  "host.pick_folder": {
    path: "/home/me/project",
  },
  "host.list_commands": {
    commands: [
      {
        name: "review",
        source: "skill",
        origin: "project",
        description: "Review the current diff",
        argumentHint: null,
      },
    ],
  },
  "host.list_command_metadata": {
    commands: [],
    projectSkills: [],
    sharedSkills: [],
  },
  "host.device_skills": { skills: [] },
  "host.export_device_skill": { treeHash: "0".repeat(64), entries: [] },
  "host.stage_managed_file": { path: "/tmp/attachment.txt" },
  "host.attach_device_skill": {
    basePath: "/runtime/skill-store/example/content",
  },
  "host.list_skills": {
    skills: [
      {
        id: `skill_${"a".repeat(64)}`,
        name: "review",
        description: "Review the current diff",
        filePath: "/home/user/.omnyo/skills/review/SKILL.md",
        rootKind: "omnyo-data-dir",
        linked: false,
      },
    ],
  },
  "host.read_workspace_agent_context": {
    agentInstructions: "Prefer small commits.",
    projectSkills: [
      {
        kind: "file",
        directoryName: "review",
        content: "---\nname: review\ndescription: Review\n---\n",
      },
      { kind: "oversized", directoryName: "huge", sizeBytes: 11_000_000 },
      { kind: "budget-exceeded", directoryName: "later" },
    ],
    projectSkillsTruncated: false,
    sharedSkills: [],
  },
  "host.delete_skill": {
    deletedPath: "/home/user/.omnyo/skills/review",
  },
  "host.write_skill": {
    outcome: "written",
    filePath: "/home/user/.omnyo/skills/review/SKILL.md",
    sha256: "b".repeat(64),
  },
  "host.global_skills_status": {
    entries: [
      {
        name: "omnyo-cli",
        path: "/home/user/.agents/skills/omnyo-cli",
        treeHash: "c".repeat(64),
      },
    ],
  },
  "host.install_global_skills": {
    installations: [
      { name: "omnyo-cli", path: "/home/user/.agents/skills/omnyo-cli" },
    ],
  },
  "host.inspect_git_source": {
    checkout: {
      kind: "branch",
      branchName: "main",
      headSha: "abc123",
    },
    defaultBranch: "main",
    defaultBranchRelation: "equal",
    isWorktree: false,
    hasUncommittedChanges: false,
    operation: {
      kind: "none",
    },
    originDefaultBranch: "origin/main",
  },
  "host.list_branch_options": {
    branches: ["main"],
    branchesTruncated: false,
    remoteBranches: ["origin/main"],
    remoteBranchesTruncated: false,
    selectedBranch: {
      name: "main",
      kind: "local",
    },
  },
  "host.read_file": {
    path: "/tmp/report.html",
    content: "<!doctype html>",
    contentEncoding: "utf8",
    mimeType: "text/html",
    sizeBytes: 15,
    sha256: "a".repeat(64),
  },
  "host.read_file_chunk": {
    path: "/tmp/clip.mp4",
    content: new Uint8Array([0, 1, 2]),
    offset: 0,
    sizeBytes: 3,
    modifiedAtMs: 1234,
    mimeType: "video/mp4",
    revision: "a".repeat(64),
  },
  "host.read_image_thumbnail": {
    path: "/tmp/shot.png",
    sizeBytes: 1200,
    modifiedAtMs: 1234,
    mimeType: "image/png",
    revision: "a".repeat(64),
    outcome: "thumbnail",
    thumbnailMimeType: "image/webp",
    content: new Uint8Array([1, 2, 3]),
  },
  "host.read_file_relative": {
    path: "assets/logo.png",
    content: "iVBORw0KGgo=",
    contentEncoding: "base64",
    mimeType: "image/png",
    sizeBytes: 8,
    sha256: "b".repeat(64),
  },
  "host.write_file": {
    outcome: "written",
    sha256: "c".repeat(64),
    sizeBytes: 12,
  },
  "provider.list_models": {
    models: [
      {
        id: "codex/gpt-5",
        model: "gpt-5",
        displayName: "GPT-5",
        routeProviderId: "openai-codex",
        description: "Test model",
        supportedReasoningEfforts: [
          {
            reasoningEffort: "medium",
            description: "Balanced",
          },
        ],
        defaultReasoningEffort: "medium",
        isDefault: true,
      },
    ],
    selectedOnlyModels: [],
  },
  "provider.health": {
    supported: true,
    health: {
      status: "ready",
      statusMessage: null,
      accountEmail: "agent@example.com",
      planLabel: "Pro",
      installedVersion: "1.2.3",
      minimumSupportedVersion: "1.0.0",
      canInstall: true,
      canUpdate: true,
      loginCommand: "agent login",
    },
  },
  "provider.usage": {
    supported: true,
    usage: {
      status: "ok",
      accountEmail: "codex@example.com",
      planLabel: "Pro",
      windows: [
        {
          label: "Current session",
          usedPercent: 6,
          resetsAt: "2026-06-20T05:28:16.000Z",
        },
      ],
    },
  },
  "host.discover_repos": {
    repos: [
      {
        path: "/home/user/projects/omnyo",
        name: "omnyo",
        lastActivityAt: "2026-08-05T00:00:00.000Z",
        originUrl: "https://github.com/example/omnyo",
      },
    ],
    truncated: false,
  },
  "provider.antigravity_login": { status: "ready" },
  "provider.installation.status": {
    executableName: "codex",
    executablePath: null,
    installed: false,
    installSource: "notInstalled",
    currentVersion: null,
    latestVersion: "0.136.0",
    minimumSupportedVersion: "0.136.0",
    npmPackageName: "@openai/codex",
    npmGlobalPackageVersion: null,
    installAction: {
      kind: "install",
      label: "Install",
      command: "npm install -g @openai/codex@latest",
    },
    needsUpdate: false,
    versionUnsupported: false,
  },
  "provider.installation.run": {
    events: [
      {
        type: "started",
        provider: "codex",
        command: "npm install -g @openai/codex@latest",
      },
      {
        type: "completed",
        provider: "codex",
        exitCode: 0,
        signal: null,
        success: true,
      },
    ],
  },
  "provider.installation.start": {
    operationId: "installation-one",
    providerId: "codex",
    action: "update",
    state: "installing",
    events: [],
  },
  "provider.installation.get": {
    operation: null,
    held: false,
    holdOwner: null,
  },
  "workspace.status": WORKSPACE_UNAVAILABLE_RESULT,
  "workspace.diff": {
    outcome: "unavailable",
    failure: {
      code: "not_git_repo",
      workspacePath: "/tmp/workspace",
      message: "Path is not a git repository: /tmp/workspace",
    },
  },
  "workspace.diffFiles": WORKSPACE_UNAVAILABLE_RESULT,
  "workspace.diffPatch": WORKSPACE_UNAVAILABLE_RESULT,
  "workspace.gitActivity": WORKSPACE_UNAVAILABLE_RESULT,
  "workspace.pull_request": {
    outcome: "available",
    pullRequest: {
      number: 42,
      title: "Add host RPC guard",
      state: "OPEN",
      url: "https://github.com/acme/omnyo/pull/42",
      isDraft: false,
      baseRefName: "main",
      headRefName: "feature/host-rpc",
      updatedAt: "2026-06-16T12:30:00Z",
      autoMerge: false,
      inMergeQueue: false,
      checks: [
        {
          name: "test",
          status: "completed",
          conclusion: "success",
          url: null,
          startedAt: "2026-06-16T12:25:00Z",
        },
      ],
      reviewDecision: "APPROVED",
      reviewRequestCount: 0,
      mergeStateStatus: "CLEAN",
      mergeable: "MERGEABLE",
    },
  },
  "server_move.inspect": {
    dataDir: "/home/me/.omnyo-machines/omnyo.example.com",
    platform: "linux",
    timeZone: "America/Los_Angeles",
    coreVersion: "0.0.5",
    serverEntryAvailable: false,
    existingServerData: null,
    dataDirHasServerData: false,
    portAvailable: true,
    ghAuthenticated: null,
    codexCredentialsPresent: false,
    pathsExist: { "/home/me/plugins/local": false },
    diskFreeBytes: 1_000_000,
  },
  "server_move.probe": { reachable: true, message: null, state: "ready" },
  "server_move.prepare": {
    localServerUrl: "http://127.0.0.1:38886",
    pid: 4242,
  },
  "server_move.activate": { ok: true },
  "server_move.abort": { ok: true, moveId: "move", fenced: true },
  "server_move.delete_old_copy": { deleted: true },
};

const SETTLED_RESPONSE_RESULT_FIXTURES: SettledResponseResultFixtures = {
  "thread.rewind.discard": {},
  "thread.rewind.prepare": {
    providerThreadId: "provider-thread-rewind",
  },
  "thread.start": {
    providerThreadId: "provider-thread-123",
  },
  "turn.submit": {
    trace: { spans: [{ name: "bridge.turnStarted", atMs: 4.2 }] },
  },
  "thread.stop": { providerCheckpointId: null },
  "thread.storage.delete": { providerCheckpointId: null },
  "thread.goal.clear": { cleared: true },
  "thread.speed.set": { ok: true },
  "thread.plan.cancel": { cancelled: true },
  "thread.rename": {},
  "thread.archive": {},
  "thread.unarchive": {},
  "interactive.resolve": {},
  "environment.attach": {
    path: "/tmp/env",
    isGitRepo: true,
    isWorktree: false,
    branchName: "omnyo/env-123",
    defaultBranch: "main",
  },
  "environment.attach.cancel": {
    aborted: true,
  },
  "project.clone": {
    path: "/home/me/.omnyo/checkouts/project",
    gitRemoteUrl: "git@example.com:me/project.git",
  },
  "workspace.commit": {
    commitSha: "abcdef123456",
    commitSubject: "Checkpoint work",
  },
  "workspace.pull_request_action": {},
};

const WORKSPACE_DIFF_FILES_AVAILABLE_RESULT: JsonObject = {
  outcome: "available",
  files: [
    {
      path: "src/renamed.ts",
      previousPath: "src/original.ts",
      statusLetter: "R",
      additions: 3,
      deletions: 1,
      binary: false,
      origin: "tracked",
    },
  ],
  shortstat: "1 file changed, 3 insertions(+), 1 deletion(-)",
  mergeBaseRef: "abc123",
  truncated: false,
};

const WORKSPACE_DIFF_PATCH_AVAILABLE_RESULT: JsonObject = {
  outcome: "available",
  patches: [
    {
      path: "src/renamed.ts",
      patch: "diff --git a/src/original.ts b/src/renamed.ts\n",
      truncated: true,
    },
  ],
};

const ADDITIONAL_ONLINE_RPC_RESPONSE_ROUND_TRIP_CASES: OnlineRpcResponseRoundTripCase[] =
  [
    {
      name: "workspace identity explicit preparation",
      commandType: "host.prepare_workspace_identity_v1",
      result: { status: "adopted", rootPath: "/workspace/.omnyo" },
    },
    {
      name: "server_access.inspect_direct_probe uncommitted ownership",
      commandType: "server_access.inspect_direct_probe",
      result: {
        ...DIRECT_PROBE_INSPECTION_RESULT,
        probe: DIRECT_PROBE_OWNER,
      },
    },
    {
      name: "server_access.inspect_direct_probe committed ownership without a session",
      commandType: "server_access.inspect_direct_probe",
      result: {
        ...DIRECT_PROBE_INSPECTION_RESULT,
        sessionId: null,
        probe: {
          ...DIRECT_PROBE_OWNER,
          phase: "committed",
          sessionId: null,
        },
      },
    },
    {
      name: "host.read_file not-modified result",
      commandType: "host.read_file",
      result: {
        path: "/tmp/preview.png",
        contentEncoding: "base64",
        mimeType: "image/png",
        sizeBytes: 1024,
        sha256: "a".repeat(64),
        notModified: true,
      },
    },
    {
      name: "host.inspect_git_source mid-merge result",
      commandType: "host.inspect_git_source",
      result: {
        checkout: {
          kind: "branch",
          branchName: "feature/test",
          headSha: "abc123",
        },
        defaultBranch: "main",
        defaultBranchRelation: "equal",
        isWorktree: false,
        hasUncommittedChanges: true,
        operation: { kind: "merge", hasConflicts: true },
        originDefaultBranch: "origin/main",
      },
    },
    {
      name: "workspace.status available result",
      commandType: "workspace.status",
      result: WORKSPACE_STATUS_AVAILABLE_RESULT,
    },
    {
      name: "workspace.status clean result without a merge base",
      commandType: "workspace.status",
      result: {
        outcome: "available",
        workspaceStatus: {
          workingTree: {
            insertions: 0,
            deletions: 0,
            lineStatsComplete: true,
            fileCount: 0,
            files: [],
            hasUncommittedChanges: false,
            state: "clean",
          },
          branch: {
            currentBranch: "omnyo/env-123",
            defaultBranch: "main",
          },
          checkout: {
            kind: "branch",
            branchName: "omnyo/env-123",
            headSha: null,
          },
          mergeBase: null,
        },
      },
    },
    {
      name: "workspace.diff available result",
      commandType: "workspace.diff",
      result: WORKSPACE_DIFF_AVAILABLE_RESULT,
    },
    {
      name: "workspace.diffFiles available result",
      commandType: "workspace.diffFiles",
      result: WORKSPACE_DIFF_FILES_AVAILABLE_RESULT,
    },
    {
      name: "workspace.diffPatch available result",
      commandType: "workspace.diffPatch",
      result: WORKSPACE_DIFF_PATCH_AVAILABLE_RESULT,
    },
    {
      name: "workspace.gitActivity available result",
      commandType: "workspace.gitActivity",
      result: {
        outcome: "available",
        activity: {
          commits: [
            {
              sha: "a".repeat(40),
              subject: "Read turn git activity",
              kind: "amend",
              branch: "main",
              replacedSha: "b".repeat(40),
              committedAt: 1_700_000_100_000,
              remoteRefs: ["origin/main"],
            },
            {
              sha: "c".repeat(64),
              subject: "Detached work",
              kind: "commit",
              branch: null,
              replacedSha: null,
              committedAt: 1_700_000_101_000,
              remoteRefs: [],
            },
          ],
          pushes: [
            {
              remote: "origin",
              branch: "main",
              oldSha: null,
              newSha: "a".repeat(40),
              forced: false,
              pushedAt: 1_700_000_102_000,
              commitCount: null,
            },
          ],
          remotes: [
            { name: "origin", url: "https://github.com/acme/omnyo.git" },
          ],
        },
      },
    },
    {
      name: "workspace.pull_request no-PR result",
      commandType: "workspace.pull_request",
      result: { outcome: "absent" },
    },
    {
      name: "workspace.pull_request unavailable result",
      commandType: "workspace.pull_request",
      result: {
        outcome: "unavailable",
        message: "GitHub CLI is not available",
      },
    },
  ];

const ONLINE_RPC_RESPONSE_MISMATCH_CASES: OnlineRpcResponseMismatchCase[] = [
  {
    name: "inspection result with an extra bearer challenge",
    commandType: "server_access.inspect_direct_probe",
    result: {
      ...DIRECT_PROBE_INSPECTION_RESULT,
      challenge: "synthetic-probe-challenge",
    },
  },
  {
    name: "inspection ownership with an extra bearer challenge",
    commandType: "server_access.inspect_direct_probe",
    result: {
      ...DIRECT_PROBE_INSPECTION_RESULT,
      probe: {
        ...DIRECT_PROBE_OWNER,
        challenge: "synthetic-probe-challenge",
      },
    },
  },
  ...[
    "A".repeat(64),
    "a".repeat(63),
    "g".repeat(64),
  ].map<OnlineRpcResponseMismatchCase>((ownerFingerprint, index) => ({
    name: `inspection ownership with invalid fingerprint case ${index}`,
    commandType: "server_access.inspect_direct_probe",
    result: {
      ...DIRECT_PROBE_INSPECTION_RESULT,
      probe: { ...DIRECT_PROBE_OWNER, ownerFingerprint },
    },
  })),
  {
    name: "inspection ownership with an unknown phase",
    commandType: "server_access.inspect_direct_probe",
    result: {
      ...DIRECT_PROBE_INSPECTION_RESULT,
      probe: { ...DIRECT_PROBE_OWNER, phase: "idle" },
    },
  },
  {
    name: "inspection result without current session linkage",
    commandType: "server_access.inspect_direct_probe",
    result: {
      hostId: "host-primary",
      workerInstanceId: "worker-current",
      probe: null,
    },
  },
  {
    name: "host.list_files command with a read-file result",
    commandType: "host.list_files",
    result: {
      path: "/tmp/report.html",
      content: "<!doctype html>",
      contentEncoding: "utf8",
      mimeType: "text/html",
      sizeBytes: 15,
    },
  },
  {
    name: "host.read_file command with a list-files result",
    commandType: "host.read_file",
    result: {
      files: [],
      truncated: false,
    },
  },
  {
    name: "provider.list_models command with a provider-list result",
    commandType: "provider.list_models",
    result: {
      providers: [],
    },
  },
  {
    name: "provider.list_models command with unrelated collection result",
    commandType: "provider.list_models",
    result: {
      captures: [],
    },
  },
];

function buildHostRpcResponseMessage(
  commandType: HostDaemonRpcCommandType,
  result: RpcResultFixture,
) {
  return {
    type: "host-rpc.response",
    requestId: `rpc-${commandType}`,
    commandType,
    ok: true,
    result,
  };
}

function expectHostRpcResponseRoundTrip(
  commandType: HostDaemonRpcCommandType,
  result: RpcResultFixture,
  name: string,
): void {
  const message = buildHostRpcResponseMessage(commandType, result);
  const parsed = hostDaemonOnlineRpcResponseMessageSchema.parse(message);
  expect(parsed.commandType, name).toBe(commandType);
  expect(parsed.ok, name).toBe(true);
  const wire = contract.encodeDaemonWirePayload(parsed);
  expect(wire.length, name).toBeGreaterThan(0);
  expect(contract.decodeDaemonWirePayload(wire)?.message, name).toEqual(
    message,
  );
}

function terminalDataBase64(byteLength: number): string {
  return Buffer.alloc(byteLength, "a").toString("base64");
}

it("does not allow a legacy storage command decoder to drop the idle requirement", () => {
  const command = {
    type: "thread.storage.delete",
    threadId: "t",
    environmentId: "e",
    processPolicy: "wait-for-idle",
  };

  const schema =
    contract.hostDaemonCommandRegistry["thread.storage.delete"].schema;

  const orphan = {
    type: "host.delete_thread_storage",
    threadId: "t",
    processPolicy: "wait-for-idle",
  };

  const orphanSchema =
    contract.hostDaemonCommandRegistry["host.delete_thread_storage"].schema;

  expect(orphanSchema.parse(orphan)).toEqual(orphan);
  expect(
    orphanSchema.omit({ processPolicy: true }).safeParse(orphan).success,
  ).toBe(false);
  expect(hostDaemonCommandSchema.parse(command)).toMatchObject(command);
  expect(schema.omit({ processPolicy: true }).safeParse(command).success).toBe(
    false,
  );
});

it("requires host launch proof for Antigravity and keeps unrelated Gemini stores out", () => {
  const sessionId = "44ebed1a-83e4-4401-92cf-4042efbcf84d";

  const nativeSessions = {
    providerId: "acp-antigravity",
    sessionIds: [sessionId],
    requireLaunchReceipt: true,
  };

  const command = {
    type: "thread.storage.delete",
    threadId: "t",
    environmentId: "e",
    processPolicy: "wait-for-idle",
    nativeSessions,
  };

  expect(hostDaemonCommandSchema.parse(command)).toMatchObject(command);

  for (const invalid of [
    { requireLaunchReceipt: false },
    { requireLaunchReceipt: undefined },
    { providerId: "acp-gemini" },
    { claudeProfileId: sessionId },
    { sessionIds: ["../../escape"] },
  ]) {
    expect(
      hostDaemonCommandSchema.safeParse({
        ...command,
        nativeSessions: { ...nativeSessions, ...invalid },
      }).success,
    ).toBe(false);
  }
});

const INTENTIONAL_OPTIONAL_HOST_DAEMON_FIELDS: Record<string, string> = {
  "hostDaemonCommandSchema.forceForUpdate":
    "Only confirmed server updates can escalate a failed stop on workers that advertise support.",
  "hostDaemonCommandSchema.catalogRevision":
    "A worker can reuse an advertised tool catalog revision when it supports that protocol.",
  "hostDaemonCommandSchema.resumeContext.catalogRevision":
    "Resumed turns can reuse the catalog revision on workers that support it.",
  "hostDaemonCommandSchema.dynamicTools.exposure":
    "A tool may specify how the provider discovers it.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.exposure":
    "A resumed tool keeps its discovery setting if one was specified.",
  "hostDaemonCommandSchema.dynamicTools.searchHint":
    "Only tools with additional search terms need a hint.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.searchHint":
    "Resume carries search terms only for tools that supply them.",
  "hostDaemonCommandSchema.injectedSkillSources.visibility":
    "Skills can request eager or deferred loading.",
  "hostDaemonCommandSchema.resumeContext.injectedSkillSources.visibility":
    "Resume preserves an explicit skill loading preference.",
  "hostDaemonCommandSchema.processPolicy":
    "Deferred cleanup requires an idle thread. Older requests lack the policy.",
  "hostDaemonOnlineRpcCommandSchema.joinOperationId":
    "Only a bounded wait for an already active checkout needs an operation ID.",
  "hostDaemonOnlineRpcCommandSchema.processPolicy":
    "Reject orphan cleanup on legacy hosts that could stop a process.",
  "hostDaemonCommandSchema.nativeSessions":
    "Thread storage cleanup includes native provider sessions only when explicitly selected.",
  "hostDaemonCommandSchema.nativeSessions.claudeProfileId":
    "Only a native Claude session associated with a specific profile needs a profile identifier.",
  "hostDaemonOnlineRpcCommandSchema.onboarding":
    "Only Spotlight checks during onboarding use the setup path. Regular status requests omit this flag.",
  "hostDaemonCommandSchema.executionContext":
    "Shared starts require a verified actor and daemon session. Personal starts omit the run context.",
  "hostDaemonCommandSchema.resumeContext.executionContext":
    "Shared turns resume inside their verified run. Personal turns omit the run context.",
  "hostDaemonCommandSchema.claudeProfileBinding":
    "a selected native Claude profile pins this runtime to its host-owned account; absence keeps the ordinary provider authentication path.",
  "hostDaemonCommandSchema.resumeContext.claudeProfileBinding":
    "a profiled thread resumes through its saved native account; absence keeps the ordinary provider authentication path.",
  "hostDaemonOnlineRpcCommandSchema.claudeProfileBinding":
    "a model catalog request selects a native Claude account only when the caller has a profile binding; absence uses ordinary provider authentication.",
  "hostDaemonOnlineRpcCommandSchema.selectedModel":
    "provider.list_models passes selectedModel only when discovering capabilities for a caller's chosen model; absence lists models without probing a specific selection.",
  "hostDaemonOnlineRpcCommandSchema.request.adoptExisting":
    "profile creation sets true only to adopt the current native sign-in; absence creates a separate native configuration.",
  "hostDaemonInteractiveRequestSchema.eventsThrough":
    "an older admitted daemon may omit the event receipt watermark; presence orders approval registration after those events, while absence preserves that daemon's unstamped request semantics.",
  "hostDaemonCommandSchema.resolution.description":
    "the interaction.resolve command's resolution is the persisted union, so it also admits the plugin_submitted arm and the description a plugin's describeSubmission returned. It never reaches the wire: a plugin interaction is settled in the server against its waiting requestInput promise and never queues a daemon command, so an older daemon never sees the field.",
  "hostDaemonCommandSchema.resolution.description.detail":
    "a described submission carries Markdown detail only when the plugin returned some; absence means the row title is the whole row.",
  "hostDaemonCommandSchema.resolution.description.payload":
    "a described submission carries a payload only when the plugin has something for its own timeline renderer; absence means the row renders from title and detail alone.",
  "hostDaemonCommandSchema.resolution.description.title":
    "a described submission overrides the row title only when the plugin returned one; absence means the presentation's completed label stands.",
  "hostDaemonOnlineRpcCommandSchema.nativeRoots.resolved.watchPaths":
    "a resolver declares watchPaths only when it knows which host paths its roots depend on; omission keeps the older plugin parent-watch semantics, an explicit [] means watch nothing, and a declared list is at most 256 host-absolute inputs.",
  "hostDaemonCommandSchema.dynamicTools.presentation":
    "a dynamic tool declares a row presentation only when its plugin wrote one; absence means Omnyo renders the call with the standard tool name and the plugin's branding glyph.",
  "hostDaemonCommandSchema.dynamicTools.presentation.badge":
    "a dynamic tool's presentation carries a badge only when there is something to flag about how the call will run; absence means the ordinary case, not a blank badge.",
  "hostDaemonCommandSchema.dynamicTools.presentation.detail":
    "a dynamic tool's presentation has a detail only when the plugin summarized the call; a missing detail means the label and title are the whole summary, not an empty string.",
  "hostDaemonCommandSchema.dynamicTools.presentation.suppress":
    "a dynamic tool's presentation marks suppress only for low-value rows the plugin wants collapsed; absence means render normally.",
  "hostDaemonCommandSchema.dynamicTools.presentation.tint":
    "a dynamic tool's presentation carries a tint only when the plugin wants an accent colour; absence means the neutral row tint, which is not a colour value.",
  "hostDaemonCommandSchema.dynamicTools.presentation.title":
    "a dynamic tool's presentation has a title only when the call has a headline (a path, a query); absence means the label stands alone.",
  "hostDaemonCommandSchema.steerSource":
    "a turn submission records user or non-user origin so a non-user steer preserves the active turn's permission policy. Older submissions keep their original behavior when the field is absent.",
  "hostDaemonCommandSchema.input.sourceProjectId":
    "a source project exists only on a portable server-facing attachment reference; the server copies it into the destination and strips this field before sending a daemon command.",
  "hostDaemonCommandSchema.input.submissionId":
    "the submission ID is present only when the caller associates the input with a known submission.",
  "hostDaemonCommandSchema.input.hostId":
    "a machine exists only on a server-facing absolute-path reference; the server checks it against the thread's machine and strips this field before sending a daemon command.",
  "hostDaemonCommandSchema.input.mimeType":
    "a localFile prompt input carries a mime type only when the uploader determined one; absence means the daemon must sniff or fall back, not that the file is untyped.",
  "hostDaemonCommandSchema.input.name":
    "a localFile prompt input names itself only when the uploader knew a name; absence means the path is the file's only identity, not that it is unnamed.",
  "hostDaemonCommandSchema.input.sizeBytes":
    "a localFile prompt input carries a size only when the uploader measured one; absence means unknown, and no reader may read it as zero.",
  "hostDaemonCommandSchema.input.visibility":
    "a prompt input declares visibility only to hide itself from the person: the single value agent-only marks an input the transcript does not show, so absence is the ordinary visible input.",
  "hostDaemonCommandSchema.inputGroups.sourceProjectId":
    "a source project exists only on a portable server-facing attachment reference; the server copies it into the destination and strips this field before sending grouped input to the daemon.",
  "hostDaemonCommandSchema.inputGroups.submissionId":
    "the submission ID is present only when the caller associates a grouped input with a known submission.",
  "hostDaemonCommandSchema.inputGroups.hostId":
    "a machine exists only on a server-facing absolute-path reference; the server checks it against the thread's machine and strips this field before sending a daemon command.",
  "hostDaemonCommandSchema.inputGroups.mimeType":
    "a localFile prompt input carries a mime type only when the uploader determined one; absence means the daemon must sniff or fall back, not that the file is untyped.",
  "hostDaemonCommandSchema.inputGroups.name":
    "a localFile prompt input names itself only when the uploader knew a name; absence means the path is the file's only identity, not that it is unnamed.",
  "hostDaemonCommandSchema.inputGroups.sizeBytes":
    "a localFile prompt input carries a size only when the uploader measured one; absence means unknown, and no reader may read it as zero.",
  "hostDaemonCommandSchema.inputGroups.visibility":
    "a prompt input declares visibility only to hide itself from the person: the single value agent-only marks an input the transcript does not show, so absence is the ordinary visible input.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation":
    "a dynamic tool declares a row presentation only when its plugin wrote one; absence means Omnyo renders the call with the standard tool name and the plugin's branding glyph.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation.badge":
    "a dynamic tool's presentation carries a badge only when there is something to flag about how the call will run; absence means the ordinary case, not a blank badge.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation.detail":
    "a dynamic tool's presentation has a detail only when the plugin summarized the call; a missing detail means the label and title are the whole summary, not an empty string.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation.suppress":
    "a dynamic tool's presentation marks suppress only for low-value rows the plugin wants collapsed; absence means render normally.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation.tint":
    "a dynamic tool's presentation carries a tint only when the plugin wants an accent colour; absence means the neutral row tint, which is not a colour value.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation.title":
    "a dynamic tool's presentation has a title only when the call has a headline (a path, a query); absence means the label stands alone.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.questions.options":
    "a user question omits options when it takes free text only; absence is the question's shape, not missing choices.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.questions.options.description":
    "a question option carries a description only when its label needs a gloss; absence means the label stands alone.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.questions.shortLabel":
    "a user question omits shortLabel when its prompt is short enough to title the row itself.",
  "hostDaemonOnlineRpcCommandSchema.nativeRoots.commands.project.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.nativeRoots.commands.user.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.nativeRoots.resolved.commands.fallbackName":
    "a resolved skill-file root carries a fallback name only when the file's frontmatter names none and something else supplies it; absence means the parent directory's name is used.",
  "hostDaemonOnlineRpcCommandSchema.nativeRoots.resolved.commands.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.nativeRoots.resolved.skills.fallbackName":
    "a resolved skill-file root carries a fallback name only when the file's frontmatter names none and something else supplies it; absence means the parent directory's name is used.",
  "hostDaemonOnlineRpcCommandSchema.nativeRoots.resolved.skills.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.nativeRoots.skills.project.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.nativeRoots.skills.user.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.sharedSkillRoots.project.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.sharedSkillRoots.user.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.inputs":
    "project.inspect_checkout checks only explicitly selected checkout-relative inputs during recovery.",
  "hostDaemonOnlineRpcCommandSchema.inputs.sizeBytes":
    "an input size is checked only when the original reference recorded one.",
  "hostDaemonOnlineRpcCommandSchema.inputs.sha256":
    "only references with a known content digest request comparison against it.",
  "hostDaemonCommandSchema.directoryIdentity":
    "environment.attach binds a confirmed checkout to its verified native directory. Unrelated environment providers have no checkout proof.",
  "hostDaemonCommandSchema.checkout":
    "project.clone supplies a reservation for managed checkout setup. Legacy callers can only create an unclaimed clone without a recovery receipt.",
  "hostDaemonCommandSchema.targetPath":
    "project.clone omits targetPath when the daemon should derive its default checkout location for the project.",
  "hostDaemonOnlineRpcCommandSchema.configureHooks":
    "host.rtk_install omits configureHooks to use default hook configuration; false skips running rtk init -g.",
  "hostDaemonOnlineRpcCommandSchema.expectedSha256":
    "host.write_file may omit expectedSha256 for unconditional writes; a hash is the compare-and-swap guard and null means create-only.",
  "hostDaemonOnlineRpcCommandSchema.force":
    "host.preview.ensure omits force for normal ensure calls; true forces a restart.",
  "hostDaemonOnlineRpcCommandSchema.ifNoneMatch":
    "host.read_file omits ifNoneMatch for unconditional reads; when present the daemon may omit unchanged file content.",
  "hostDaemonOnlineRpcCommandSchema.ifNoneMatchRevision":
    "host.read_image_thumbnail omits ifNoneMatchRevision when no cached revision is known; when present the daemon may return not_modified without reading or encoding.",
  "hostDaemonOnlineRpcCommandSchema.lineRange":
    "host.read_file returns the full file by default. A range selects inclusive UTF-8 lines and preserves the full digest.",
  "hostDaemonOnlineRpcCommandSchema.mode":
    "host.write_file may omit mode to preserve existing permissions; when present it only controls newly created files.",
  "hostDaemonOnlineRpcCommandSchema.mergeBaseBranch":
    "workspace.status may omit mergeBaseBranch when the caller only needs working-tree state.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.subject.presentation.badge":
    "a tool_use approval's presentation carries a badge only when the bridge has something to flag about how the call will run, such as a command opting out of the session sandbox; absence means the ordinary case, not a blank badge.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.subject.presentation.detail":
    "a tool_use approval's presentation has a detail only when the bridge summarized the call; a missing detail means the label and title are the whole summary, not an empty string.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.subject.presentation.suppress":
    "a tool_use approval's presentation marks suppress only for low-value rows the bridge wants collapsed; absence means render normally.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.subject.presentation.tint":
    "a tool_use approval's presentation carries a tint only when the bridge wants an accent colour; absence means the neutral row tint, which is not a colour value.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.subject.presentation.title":
    "a tool_use approval's presentation has a title only when the call has a headline (a path, a query); absence means the label stands alone.",
  "hostDaemonOnlineRpcCommandSchema.cwd":
    "provider.list_models may omit cwd when only user-level provider configuration applies.",
  "hostDaemonOnlineRpcCommandSchema.acp.cwd":
    "ACP executable discovery uses a declared working directory when available. Otherwise the daemon resolves the command from its own directory.",
  "hostDaemonOnlineRpcCommandSchema.customAgents.cwd":
    "A configured ACP executable uses the host working directory unless its configuration specifies a working directory.",
  "hostDaemonOnlineRpcCommandSchema.discovery":
    "host.list_files requests icon discovery only when needed; omission preserves ordinary file search.",
  "hostDaemonOnlineRpcCommandSchema.query":
    "host.list_files may omit a search string to list files without filtering.",
  "hostDaemonOnlineRpcCommandSchema.path":
    "host.browse_directory may omit path to list the host's home directory, which a remote caller cannot resolve.",
  "hostDaemonOnlineRpcCommandSchema.repositoryPath":
    "workspace Git activity targets the primary workspace unless a confined nested repository was selected.",
  "hostDaemonOnlineRpcCommandSchema.ref":
    "host.read_file may omit ref to read from disk; setting ref switches to git history at that ref.",
  "hostDaemonOnlineRpcCommandSchema.rootPath":
    "host.read_file may omit rootPath only for explicit absolute disk reads; ref-based reads still require it.",
  "hostDaemonOnlineRpcCommandSchema.selectedBranch":
    "host.list_branch_options may omit exact selected-branch classification when the caller only needs a branch option page.",
  "hostDaemonCommandSchema.threadStoragePath":
    "thread.start may include a storage path so the daemon creates the directory before the agent starts.",
  "hostDaemonCommandSchema.fork":
    "thread.start omits fork unless the new thread should clone an existing provider session; absent means a normal start.",
  "hostDaemonCommandSchema.fork.sourceProviderCheckpointId":
    "thread.start.fork names a checkpoint only when the clone should stop at an earlier source turn; absent means clone the session tip.",
  "hostDaemonCommandSchema.fork.restoreArchivedSource":
    "thread.start.fork sets restoreArchivedSource to false when the source session belongs to the user and must stay archived; absent means servers that predate the choice, which restore an archived source.",
  "hostDaemonCommandSchema.inputGroups":
    "thread.start and turn.submit omit inputGroups for ordinary single user-message turns; presence preserves grouped user messages within one turn.",
  "hostDaemonCommandSchema.options.promptMode":
    "thread runtime options carry a prompt mode only when the prompt entered one through the provider's declared composer action.",
  "hostDaemonCommandSchema.options.sessionOptions":
    "thread runtime options carry session option choices only while a user's choice differs from the value the provider last reported; absent means nothing to apply.",
};

describe("cache usage wire compatibility", () => {
  it.each([
    [{}, {}],
    [{ cacheReadInputTokens: 31, cacheWriteInputTokens: 9 }, {}],
    [{ cacheWriteInputTokens: 0 }, {}],
    [{ cacheWriteInputTokens: 9 }, { promptCacheTtlMs: 3_600_000 }],
  ])("preserves legacy and reported cache fields %j %j", (counts, cache) => {
    const usage = {
      totalTokens: 140,
      inputTokens: 80,
      cachedInputTokens: 40,
      outputTokens: 20,
      reasoningOutputTokens: 0,
      ...counts,
    };

    const batch = {
      sessionId: "session-usage",
      eventGroups: [
        {
          threadId: "thread-usage",
          events: [
            {
              type: "thread/tokenUsage/updated",
              threadId: "thread-usage",
              providerThreadId: "provider-usage",
              scope: turnScope("turn-usage"),
              tokenUsage: {
                total: usage,
                last: usage,
                modelContextWindow: null,
                ...cache,
              },
            },
          ],
        },
      ],
    };

    expect(hostDaemonEventBatchRequestSchema.parse(batch)).toEqual(batch);
  });
});

describe("host-daemon local schemas", () => {
  it("parses workspace open target routes", () => {
    const customTarget = {
      id: "custom:my-editor",
      label: "My Editor",
      kind: "editor",
      icon: { kind: "builtin", name: "vscode" },
      capabilities: {
        openDirectory: true,
        openFile: true,
        openFileAtColumn: true,
        openFileAtLine: true,
      },
      remoteSshCapabilities: {
        openDirectory: true,
        openFile: true,
        openFileAtColumn: true,
        openFileAtLine: true,
      },
    };

    expect(contract.workspaceOpenTargetSchema.parse(customTarget)).toEqual(
      customTarget,
    );

    const targetsResponse = {
      targets: [
        {
          id: "default-app",
          label: "Default App",
          capabilities: {
            openDirectory: true,
            openFile: true,
            openFileAtLine: false,
          },
        },
        {
          id: "finder",
          label: "Finder",
          capabilities: {
            openDirectory: true,
            openFile: false,
            openFileAtLine: false,
          },
        },
        {
          id: "terminal",
          label: "Terminal",
          capabilities: {
            openDirectory: true,
            openFile: false,
            openFileAtLine: false,
          },
        },
      ],
    };

    expect(
      contract.workspaceOpenTargetsResponseSchema.parse(targetsResponse),
    ).toEqual(targetsResponse);

    expect(
      contract.openInTargetRequestSchema.parse({
        lineNumber: 12,
        path: "/tmp/workspace",
        targetId: "zed",
      }),
    ).toEqual({
      context: { kind: "local" },
      columnNumber: null,
      lineNumber: 12,
      path: "/tmp/workspace",
      targetId: "zed",
    });

    const remoteContext = {
      kind: "remote-ssh" as const,
      serverOrigin: "https://omnyo.example.test",
      hostId: "host_remote",
    };

    expect(
      contract.openInTargetRequestSchema.parse({
        context: remoteContext,
        lineNumber: 12,
        path: "/home/me/project/file.ts",
        targetId: "vscode",
      }),
    ).toEqual({
      context: remoteContext,
      columnNumber: null,
      lineNumber: 12,
      path: "/home/me/project/file.ts",
      targetId: "vscode",
    });
  });

  it("rejects malformed workspace open payloads", () => {
    for (const payload of [
      {
        id: "",
        label: "Unknown",
        capabilities: {
          openDirectory: true,
          openFile: true,
          openFileAtLine: true,
        },
      },
      {
        id: "custom:bad-icon",
        label: "Bad Icon",
        icon: { kind: "data-url", dataUrl: "https://example.test/icon.png" },
        capabilities: {
          openDirectory: true,
          openFile: true,
          openFileAtLine: true,
        },
      },
      { id: "vscode", label: "VS Code" },
    ]) {
      const parsed = contract.workspaceOpenTargetSchema.safeParse(payload);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.length).toBeGreaterThan(0);
    }

    const emptyTargets = contract.workspaceOpenTargetsResponseSchema.safeParse({
      targets: [{ id: "vscode", label: "" }],
    });

    expect(emptyTargets.success).toBe(false);
    expect(emptyTargets.error?.issues.length).toBeGreaterThan(0);

    for (const payload of [
      { path: "/tmp/workspace" },
      { lineNumber: 0, path: "/tmp/workspace", targetId: "zed" },
      {
        columnNumber: 0,
        lineNumber: 1,
        path: "/tmp/workspace",
        targetId: "zed",
      },
      {
        context: {
          kind: "remote-ssh",
          serverOrigin: "not a url",
          hostId: "host_remote",
        },
        lineNumber: 1,
        path: "/tmp/workspace",
        targetId: "vscode",
      },
    ]) {
      const parsed = contract.openInTargetRequestSchema.safeParse(payload);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.length).toBeGreaterThan(0);
    }
  });
});

const BRIDGE_LAUNCH = {
  pluginId: "provider-pi",
  source: { kind: "artifact", digest: "a".repeat(64), byteLength: 4096 },
  providerOptions: {},
  envPassthrough: [],
  capabilities: {
    providerInstallation: false,
    supportsServiceTier: false,
    permissionModes: ["full"],
    supportsThreadArchive: false,
    supportsThreadRename: false,
    fork: "none",
  },
} as const;

const ACP_BRIDGE_LAUNCH = {
  ...BRIDGE_LAUNCH,
  pluginId: "provider-acp",
  providerOptions: { acpLaunchSpec: ACP_LAUNCH_SPEC },
} as const;

const CONTRIBUTED_ENV = [
  {
    name: "PLUGIN_API_URL",
    value: { serverPath: "/plugins/auth-proxy/api" },
    source: { plugin: "auth-proxy" },
    reason: "Route provider traffic through the plugin",
  },
] as const;

function makeThreadStartCommand(overrides: Record<string, unknown> = {}) {
  return {
    type: "thread.start" as const,
    bridgeLaunch: BRIDGE_LAUNCH,
    environmentId: "env_123",
    threadId: "thr_123",
    workspaceContext: WORKSPACE_CONTEXT,
    projectId: "proj_123",
    providerId: "codex",
    requestId: CLIENT_REQUEST_ID,
    input: [TEXT_HELLO_INPUT],
    options: DEFAULT_THREAD_OPTIONS,
    instructions: "Be concise.",
    dynamicTools: [],
    contributedEnv: [],
    injectedSkillSources: [],
    instructionMode: "append" as const,
    ...overrides,
  };
}

function makeResumeContext(overrides: Record<string, unknown> = {}) {
  return {
    bridgeLaunch: BRIDGE_LAUNCH,
    workspaceContext: WORKSPACE_CONTEXT,
    projectId: "proj_123",
    providerId: "codex",
    providerThreadId: "provider_123",
    instructions: "Be a helpful coding agent.",
    dynamicTools: [],
    contributedEnv: [],
    injectedSkillSources: [],
    instructionMode: "append" as const,
    ...overrides,
  };
}

function makeTurnSubmitCommand(overrides: Record<string, unknown> = {}) {
  return {
    type: "turn.submit" as const,
    bridgeLaunch: BRIDGE_LAUNCH,
    environmentId: "env_123",
    threadId: "thr_123",
    requestId: CLIENT_REQUEST_ID,
    input: [TEXT_HELLO_INPUT],
    options: DEFAULT_THREAD_OPTIONS,
    resumeContext: makeResumeContext(),
    target: { mode: "start" as const },
    ...overrides,
  };
}

function makeSessionOpenRequest(overrides: Record<string, unknown> = {}) {
  return {
    hostId: "host_123",
    instanceId: "instance_1",
    hostName: "Michael's MacBook",
    hasMachineCredential: true,
    platform: "darwin",
    dataDir: "/tmp/omnyo-data",
    localApiPort: 38_887,
    protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
    activeThreads: [],
    openThreadWork: [],
    ...overrides,
  };
}

function makeSessionOpenResponse(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: "session_123",
    machineEnvironment: { revision: 0, entries: [] },
    diagnosticsPolicy: { revision: 0, crashReportsEnabled: false },
    heartbeatIntervalMs: 5_000,
    leaseTimeoutMs: 30_000,
    endedInteractiveRequests: [],
    ...overrides,
  };
}

function makeEventBatchRequest(events: unknown[]) {
  return {
    sessionId: "session_123",
    eventGroups: [{ threadId: "thr_123", events }],
  };
}

describe("host-daemon command schemas", () => {
  it("only sends Antigravity login over non-retryable online RPC", () => {
    const command = {
      type: "provider.antigravity_login",
      request: {
        action: "submit",
        attemptId: "829a6edd-38d1-401a-8c3d-ecbd1c28437f",
        code: "fixture-code",
      },
    } as const;

    expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toEqual(command);
    expect(hostDaemonCommandSchema.safeParse(command).success).toBe(false);
    expect(contract.hostDaemonCommandRegistry[command.type].retryable).toBe(
      false,
    );
  });

  it("keeps thread storage deletion host-owned without caller paths", () => {
    const command = {
      type: "host.delete_thread_storage",
      threadId: "thr_fixture",
    };

    expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toEqual(command);

    for (const field of ["rootPath", "path"])
      expect(
        hostDaemonOnlineRpcCommandSchema.safeParse({
          ...command,
          [field]: "/outside",
        }).success,
      ).toBe(false);
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        type: command.type,
        threadId: "",
      }).success,
    ).toBe(false);
  });

  it("uses the current host-daemon protocol version", () => {
    expect(HOST_DAEMON_PROTOCOL_VERSION).toBe(277);
    expect(HOST_ARTIFACT_MAX_BYTES).toBe(256 * 1024 * 1024);
  });

  it("validates terminal.retain messages within the ID limit", () => {
    expect(
      hostDaemonServerWsMessageSchema.parse({
        type: "terminal.retain",
        terminalIds: ["term-1", "term-2"],
      }),
    ).toEqual({
      type: "terminal.retain",
      terminalIds: ["term-1", "term-2"],
    });
    expect(
      hostDaemonServerWsMessageSchema.parse({
        type: "terminal.retain",
        terminalIds: [],
      }),
    ).toEqual({
      type: "terminal.retain",
      terminalIds: [],
    });
    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "terminal.retain",
        terminalIds: Array.from({ length: 257 }, (_, i) => `term-${i}`),
      }).success,
    ).toBe(false);
  });

  it("requires runtime update acquisition to name the plugin leases it may close", () => {
    const command = {
      type: "runtime_update.acquire",
      ownerId: "update-owner",
      closePluginLeases: ["browser-automation"],
    };

    expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toEqual(command);
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        type: "runtime_update.acquire",
        ownerId: "update-owner",
      }).success,
    ).toBe(false);
  });

  it("accepts direct-probe inspection only without an action payload", () => {
    const command = { type: "server_access.inspect_direct_probe" };

    expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toEqual(command);

    for (const payload of [
      { challenge: "synthetic-probe-challenge" },
      { payload: {} },
      { instanceId: "coordinator-requester" },
    ]) {
      expect(
        hostDaemonOnlineRpcCommandSchema.safeParse({ ...command, ...payload })
          .success,
      ).toBe(false);
    }
  });

  it("reads workspace status from daemons that predate squash-check completeness", () => {
    const legacyResult: unknown = JSON.parse(
      JSON.stringify(WORKSPACE_STATUS_AVAILABLE_RESULT, (key, value) =>
        key === "squashMergeCheckComplete" ? undefined : value,
      ),
    );

    expect(
      contract.hostDaemonOnlineRpcResultSchemaByType["workspace.status"].parse(
        legacyResult,
      ),
    ).toMatchObject({
      outcome: "available",
      workspaceStatus: { mergeBase: { squashMergeCheckComplete: true } },
    });
  });

  it.each([
    [256, true],
    [257, false],
  ])(
    "validates controller labels with %i Unicode code points",
    (length, valid) => {
      const command = {
        type: "desktop.browser.acquire_control",
        instanceId: "instance",
        generation: "generation",
        threadId: "thread",
        leaseId: "lease",
        tabIds: ["tab"],
        controllerLabel: "😀".repeat(length),
        expiresAt: 1700000000000,
      };

      expect(hostDaemonOnlineRpcCommandSchema.safeParse(command).success).toBe(
        valid,
      );
    },
  );

  it("uses relative host-plugin timeouts and bounds artifact declarations", () => {
    const command = {
      type: "plugin.host.call" as const,
      pluginId: "fixture",
      generation: "generation-1",
      artifact: {
        digest: "a".repeat(64),
        byteLength: 1,
      },
      callId: "call-1",
      method: "echo",
      input: { conversationContext: "Synthetic accepted conversation" },
      timeoutMs: 10_000,
    };

    expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toMatchObject({
      type: "plugin.host.call",
      input: { conversationContext: "Synthetic accepted conversation" },
    });
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...command,
        timeoutMs: undefined,
        deadlineUnixMs: Date.now() + 10_000,
      }).success,
    ).toBe(false);
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...command,
        artifact: {
          ...command.artifact,
          byteLength: HOST_ARTIFACT_MAX_BYTES + 1,
        },
      }).success,
    ).toBe(false);
  });

  it("requires an explicit intent on a thread stop command", () => {
    const base = {
      environmentId: "env_1",
      threadId: "thr_1",
      type: "thread.stop" as const,
    };

    expect(threadStopCommandSchema.safeParse(base).success).toBe(false);
    const forced = { ...base, intent: "interrupt", forceForUpdate: true };
    expect(hostDaemonCommandSchema.parse(forced)).toEqual(forced);
    expect(
      threadStopCommandSchema.safeParse({ ...forced, forceForUpdate: "yes" })
        .success,
    ).toBe(false);
    expect(
      threadStopCommandSchema.safeParse({ ...base, intent: "release" }).success,
    ).toBe(true);
    expect(
      threadStopCommandSchema.safeParse({ ...base, intent: "pause" }).success,
    ).toBe(false);
  });

  it("binds Plan cancellation to a required turn id and typed result", () => {
    expect(
      hostDaemonCommandSchema.parse({
        type: "thread.plan.cancel",
        environmentId: "env_123",
        threadId: "thr_123",
        expectedTurnId: "turn-plan-123",
      }),
    ).toMatchObject({
      type: "thread.plan.cancel",
      expectedTurnId: "turn-plan-123",
    });
    expect(
      hostDaemonCommandSchema.safeParse({
        type: "thread.plan.cancel",
        environmentId: "env_123",
        threadId: "thr_123",
      }).success,
    ).toBe(false);
    expect(
      hostDaemonCommandResultSchemaByType["thread.plan.cancel"].parse({
        cancelled: true,
      }),
    ).toEqual({ cancelled: true });
    expect(
      hostDaemonCommandResultSchemaByType["thread.plan.cancel"].safeParse({})
        .success,
    ).toBe(false);
  });

  it("preserves optional USD spend amounts on usage windows", () => {
    expect(
      contract.providerUsageWindowSchema.parse({
        label: "On-demand spend",
        usedPercent: 10,
        resetsAt: null,
        cost: { usedUsdCents: 500, limitUsdCents: 5_000 },
      }),
    ).toEqual({
      label: "On-demand spend",
      usedPercent: 10,
      resetsAt: null,
      cost: { usedUsdCents: 500, limitUsdCents: 5_000 },
    });
  });

  it("parses valid workspace and provisioning commands", () => {
    expect(
      hostDaemonEnrollRequestSchema.parse({
        hostId: "host_123",
        hostName: "test-host",
      }),
    ).toMatchObject({ hostId: "host_123" });

    expect(
      hostDaemonEnrollResponseSchema.parse({
        hostId: "host_123",
        hostKey: "bbdh_example",
      }),
    ).toMatchObject({ hostId: "host_123" });

    expect(
      hostDaemonCommandSchema.parse({
        type: "workspace.commit",
        environmentId: "env_123",
        workspaceContext: WORKSPACE_CONTEXT,
        message: "Checkpoint work",
      }),
    ).toMatchObject({
      type: "workspace.commit",
      environmentId: "env_123",
      message: "Checkpoint work",
    });

    for (const invalidAttach of [
      {
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: { threadId: "thr_123", provisioningId: "tpv_123" },
        workspaceProvisionType: "managed-worktree",
        sourcePath: "/tmp/project",
        targetPath: "/tmp/project/.omnyo/env",
        branchName: "omnyo/env-123",
        baseBranch: null,
        setupTimeoutMs: 900000,
      },
      {
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_personal",
        initiator: null,
        workspaceProvisionType: "personal",
        targetPath: "/tmp/omnyo/personal-workspaces/env_personal",
      },
    ]) {
      const parsed = hostDaemonCommandSchema.safeParse(invalidAttach);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.length).toBeGreaterThan(0);
    }

    expect(
      hostDaemonCommandSchema.parse({
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: null,
        path: "/tmp/project",
        setupScriptTimeoutMs: null,
      }),
    ).toMatchObject({
      type: "environment.attach",
      contributedEnv: [],
      path: "/tmp/project",
    });

    for (const operation of ["ready", "draft"] as const) {
      expect(
        hostDaemonCommandSchema.parse({
          type: "workspace.pull_request_action",
          operation,
          environmentId: "env_123",
          workspaceContext: WORKSPACE_CONTEXT,
        }),
      ).toMatchObject({ type: "workspace.pull_request_action", operation });
    }

    expect(
      hostDaemonCommandSchema.parse({
        type: "workspace.pull_request_action",
        operation: "merge",
        method: "squash",
        environmentId: "env_123",
        workspaceContext: WORKSPACE_CONTEXT,
      }),
    ).toMatchObject({
      type: "workspace.pull_request_action",
      operation: "merge",
      method: "squash",
    });

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "workspace.pull_request_action",
        operation: "merge",
        environmentId: "env_123",
        workspaceContext: WORKSPACE_CONTEXT,
      }),
    ).toThrow();

    const listFilesCommand = {
      type: "host.list_files",
      followRootSymlink: false,
      path: "/tmp/workspace",
      limit: 1000,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: [],
    };

    expect(hostDaemonOnlineRpcCommandSchema.parse(listFilesCommand)).toEqual(
      listFilesCommand,
    );

    const listPathsCommand = {
      type: "host.list_paths",
      path: "/tmp/workspace",
      limit: 1000,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: [],
      includeFiles: true,
      includeDirectories: true,
    };

    expect(hostDaemonOnlineRpcCommandSchema.parse(listPathsCommand)).toEqual(
      listPathsCommand,
    );

    const root = (
      path: string,
      options: Partial<{
        recursive: boolean;
        ancestors: boolean;
        namePrefix: string;
      }> = {},
    ) => ({
      path,
      recursive: false,
      ancestors: false,
      namePrefix: "",
      ...options,
    });

    const emptyRoots = { user: [], project: [] };
    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_commands",
        providerId: "acp-amp",
        cwd: "/tmp/workspace",
        nativeRoots: {
          skills: {
            user: [root(".agents/skills")],
            project: [
              root(".amp/skills", { recursive: true, ancestors: true }),
            ],
          },
          commands: { ...emptyRoots, project: [root(".amp/commands")] },
          resolved: {
            skills: [
              {
                path: "/home/dev/.amp/plugins/one/skills",
                origin: "user",
                recursive: false,
                ancestors: false,
                namePrefix: "one:",
                shape: "skills",
              },
            ],
            commands: [],
          },
        },
      }),
    ).toMatchObject({
      type: "host.list_commands",
      providerId: "acp-amp",
      nativeRoots: {
        skills: {
          project: [{ path: ".amp/skills", recursive: true, ancestors: true }],
        },
        resolved: { skills: [{ namePrefix: "one:", shape: "skills" }] },
      },
    });

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_skills",
        providerId: "omnyo-shared",
        cwd: "/tmp/workspace",
        nativeRoots: {
          skills: { ...emptyRoots, user: [root(".agents/skills")] },
          commands: emptyRoots,
          resolved: { skills: [], commands: [] },
        },
      }),
    ).toMatchObject({
      type: "host.list_skills",
      nativeRoots: { skills: { user: [{ path: ".agents/skills" }] } },
    });

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_commands",
        providerId: "pi",
        cwd: "/tmp/workspace",
        nativeSkillRoots: { user: [".pi/agent/skills"], project: [] },
      }),
    ).toThrow();

    const withRoots = (skills: Record<string, unknown>) => ({
      type: "host.list_commands",
      providerId: "pi",
      cwd: "/tmp/workspace",
      nativeRoots: {
        skills: { ...emptyRoots, ...skills },
        commands: emptyRoots,
        resolved: { skills: [], commands: [] },
      },
    });

    for (const [skills, errorPattern] of [
      [
        { absolute: [root("/home/dev/.pi/agent/skills")] },
        /Unrecognized key[^\n]*absolute/u,
      ],
      [
        { user: [root("/home/dev/.pi/agent/skills")] },
        /relative paths without dot segments/u,
      ],
      [
        { user: [root(".pi/skills", { ancestors: true })] },
        /Only project roots may walk ancestors/u,
      ],
      [
        { user: [root(".pi/skills"), root(".pi/skills")] },
        /must not repeat a path/u,
      ],
      [
        { user: [root(".pi/skills", { namePrefix: "bad prefix" })] },
        /ending in ':'/u,
      ],
    ] as const) {
      expect(() =>
        hostDaemonOnlineRpcCommandSchema.parse(withRoots(skills)),
      ).toThrow(errorPattern);
    }

    const listBranchOptionsCommand = {
      type: "host.list_branch_options",
      path: "/tmp/workspace",
      query: "release",
      selectedBranch: "origin/main",
      limit: 50,
      remoteRefresh: "background",
    };

    expect(
      hostDaemonOnlineRpcCommandSchema.parse(listBranchOptionsCommand),
    ).toEqual(listBranchOptionsCommand);

    const inspectGitSourceCommand = {
      type: "host.inspect_git_source",
      path: "/tmp/workspace",
      remoteRefresh: "background",
    };

    expect(
      hostDaemonOnlineRpcCommandSchema.parse(inspectGitSourceCommand),
    ).toEqual(inspectGitSourceCommand);

    for (const readFileCommand of [
      {
        type: "host.read_file",
        path: "/tmp/omnyo-data/thread-storage/thread-123/notes.md",
        rootPath: "/tmp/omnyo-data/thread-storage/thread-123",
        ifNoneMatch: { kind: "sha256", values: ["a".repeat(64)] },
      },
      {
        type: "host.read_file",
        path: "/tmp/omnyo-data/thread-storage/thread-123/notes.md",
      },
      {
        type: "host.read_file",
        path: "/tmp/omnyo-data/thread-storage/thread-123/notes.md",
        rootPath: "/tmp/omnyo-data/thread-storage/thread-123",
        ref: "HEAD",
      },
    ]) {
      const parsed = hostDaemonOnlineRpcCommandSchema.parse(readFileCommand);
      expect(parsed).toEqual(readFileCommand);
      expect(parsed.type).toBe("host.read_file");
    }

    const readFileRelativeCommand = {
      type: "host.read_file_relative",
      followRootSymlink: false,
      rootPath: "/tmp/omnyo-data/apps/demo/assets",
      path: "logo.png",
      dotfiles: "deny",
    };

    expect(
      hostDaemonOnlineRpcCommandSchema.parse(readFileRelativeCommand),
    ).toEqual(readFileRelativeCommand);

    expect(
      hostDaemonCommandSchema.parse({
        type: "interactive.resolve",
        environmentId: "env_123",
        threadId: "thr_123",
        interactionId: "pint_123",
        providerId: "codex",
        providerThreadId: "provider-thread-123",
        providerRequestId: "request-123",
        resolution: {
          decision: "allow_for_session",
          grantedPermissions: null,
        },
      }),
    ).toMatchObject({
      type: "interactive.resolve",
      interactionId: "pint_123",
      resolution: { decision: "allow_for_session" },
    });
  });

  it("rejects online-RPC-only read commands from the settled command schema", () => {
    const onlineReadCommands = [
      {
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/workspace",
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      },
      {
        type: "host.list_paths",
        path: "/tmp/workspace",
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
        includeFiles: true,
        includeDirectories: true,
      },
      {
        type: "host.list_branch_options",
        path: "/tmp/workspace",
        limit: 50,
        remoteRefresh: "none",
      },
      {
        type: "host.inspect_git_source",
        path: "/tmp/workspace",
        remoteRefresh: "blocking",
      },
      {
        type: "host.read_file",
        path: "/tmp/workspace/README.md",
        rootPath: "/tmp/workspace",
      },
      {
        type: "host.read_file_relative",
        followRootSymlink: false,
        rootPath: "/tmp/workspace",
        path: "README.md",
        dotfiles: "deny",
      },
      {
        type: "provider.list_models",
        providerId: "codex",
        bridgeLaunch: BRIDGE_LAUNCH,
      },
      {
        type: "workspace.status",
        environmentId: "env_123",
        maxFiles: 200,
        maxUntrackedLineStatFiles: 50,
        maxUntrackedLineStatBytes: 8 * 1024 * 1024,
        workspaceContext: WORKSPACE_CONTEXT,
      },
      {
        type: "workspace.diff",
        environmentId: "env_123",
        workspaceContext: WORKSPACE_CONTEXT,
        target: { type: "uncommitted" },
        maxDiffBytes: 1000,
        maxFileListBytes: 1000,
        maxUntrackedFiles: 5000,
      },
    ];

    for (const command of onlineReadCommands) {
      expect(() => hostDaemonCommandSchema.parse(command)).toThrow();
      expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toMatchObject({
        type: command.type,
      });
    }
  });

  it("rejects malformed environment.attach commands at parse time", () => {
    for (const command of [
      {
        type: "environment.provision",
        environmentId: "env_123",
        initiator: null,
        path: "/tmp/project",
        checkout: null,
      },
      {
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: null,
        workspaceProvisionType: "managed-worktree",
        sourcePath: "/tmp/project",
        targetPath: "/tmp/project/.omnyo/env",
      },
      {
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: null,
      },
      {
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: null,
        path: "/tmp/project",
        checkout: { kind: "new", name: "omnyo/env-123" },
      },
      {
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: null,
        path: "/tmp/project",
        checkout: { kind: "existing" },
      },
    ]) {
      const parsed = hostDaemonCommandSchema.safeParse(command);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.length).toBeGreaterThan(0);
    }

    for (const rpcCommand of [
      {
        type: "host.read_file",
        path: "/tmp/omnyo-data/thread-storage/thread-123/notes.md",
        ref: "HEAD",
      },
      {
        type: "host.read_file_relative",
        followRootSymlink: false,
        rootPath: "/tmp/omnyo-data/apps/demo/assets",
        path: "logo.png",
      },
    ]) {
      const parsed = hostDaemonOnlineRpcCommandSchema.safeParse(rpcCommand);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.length).toBeGreaterThan(0);
    }
  });

  it("requires environmentId on thread and turn commands", () => {
    const startWithoutEnvironment = {
      ...makeThreadStartCommand(),
      environmentId: undefined,
    };

    const submitWithoutEnvironment = {
      ...makeTurnSubmitCommand({
        input: [{ type: "text", text: "follow up", mentions: [] }],
      }),
      environmentId: undefined,
    };

    expect(() =>
      hostDaemonCommandSchema.parse(startWithoutEnvironment),
    ).toThrow(/environmentId/u);
    expect(() =>
      hostDaemonCommandSchema.parse(submitWithoutEnvironment),
    ).toThrow(/environmentId/u);
    expect(
      hostDaemonCommandSchema.safeParse(startWithoutEnvironment).error?.issues
        .length,
    ).toBeGreaterThan(0);
    expect(
      hostDaemonCommandSchema.safeParse(submitWithoutEnvironment).error?.issues
        .length,
    ).toBeGreaterThan(0);
  });

  it("parses section mentions in thread.start", () => {
    expect(
      hostDaemonCommandSchema.parse(
        makeThreadStartCommand({
          instructionMode: "replace",
          instructions: "Be a helpful thread.",
          dynamicTools: [
            {
              name: "notify_user",
              description: "Send a thread-visible update",
              inputSchema: { type: "object" },
            },
          ],
          input: [
            {
              type: "text",
              text: "@release",
              mentions: [
                {
                  start: 0,
                  end: 8,
                  resource: {
                    kind: "section",
                    sectionId: "sec_release",
                    label: "Release QA",
                  },
                },
              ],
            },
          ],
        }),
      ),
    ).toMatchObject({
      type: "thread.start",
      bridgeLaunch: BRIDGE_LAUNCH,
      input: [
        {
          mentions: [
            {
              resource: {
                kind: "section",
                sectionId: "sec_release",
                label: "Release QA",
              },
            },
          ],
        },
      ],
      workspaceContext: WORKSPACE_CONTEXT,
    });
  });

  it.each([
    {
      permissionMode: "accept-edits" as const,
      permissionScope: "workspace" as const,
      approvalReviewer: "user" as const,
    },
    {
      permissionMode: "auto" as const,
      permissionScope: "workspace" as const,
      approvalReviewer: "automatic" as const,
    },
  ])(
    "parses explicit $permissionMode runtime enforcement",
    ({ permissionMode, permissionScope, approvalReviewer }) => {
      const command = makeThreadStartCommand({
        options: {
          ...DEFAULT_THREAD_OPTIONS,
          permissionMode,
          permissionScope,
          approvalReviewer,
          permissionEscalation: "ask" as const,
        },
      });

      expect(hostDaemonCommandSchema.parse(command)).toMatchObject({
        options: { permissionMode, permissionScope, approvalReviewer },
      });
      expect(
        hostDaemonCommandSchema.safeParse({
          ...command,
          options: { ...command.options, permissionScope: "full" },
        }).success,
      ).toBe(false);
    },
  );

  it("parses fork commands with and without the archived-source restore choice", () => {
    const forkStartCommand = makeThreadStartCommand({
      input: [{ type: "text", text: "continue", mentions: [] }],
      instructions: "Be a helpful thread.",
      instructionMode: "replace",
    });

    const withChoice = hostDaemonCommandSchema.parse({
      ...forkStartCommand,
      fork: {
        sourceProviderThreadId: "provider-native",
        restoreArchivedSource: false,
      },
    });

    const withoutChoice = hostDaemonCommandSchema.parse({
      ...forkStartCommand,
      fork: { sourceProviderThreadId: "provider-source" },
    });

    expect(withChoice.type === "thread.start" && withChoice.fork).toEqual({
      sourceProviderThreadId: "provider-native",
      restoreArchivedSource: false,
    });
    expect(withoutChoice.type === "thread.start" && withoutChoice.fork).toEqual(
      { sourceProviderThreadId: "provider-source" },
    );
  });

  it("rejects grouped commands whose flat input disagrees with inputGroups", () => {
    const mismatchInput = {
      input: [{ type: "text", text: "different", mentions: [] }],
      inputGroups: [[{ type: "text", text: "grouped", mentions: [] }]],
    };

    const threadStartCommand = makeThreadStartCommand({
      ...mismatchInput,
      instructions: "Be a helpful thread.",
      instructionMode: "replace",
    });

    expect(() => hostDaemonCommandSchema.parse(threadStartCommand)).toThrow(
      /flattened inputGroups/u,
    );
    expect(() =>
      hostDaemonCommandSchema.parse({
        ...threadStartCommand,
        fork: { sourceProviderThreadId: "provider-source" },
        input: [],
      }),
    ).toThrow(/flattened inputGroups/u);
    expect(() =>
      hostDaemonCommandSchema.parse(makeTurnSubmitCommand(mismatchInput)),
    ).toThrow(/flattened inputGroups/u);
  });

  it("lists models with contributed provider environment and accepts older servers that omit it", () => {
    const poolEntry = {
      name: "CODEX_OPENAI_BASE_URL",
      value: { serverPath: "/api/v1/plugins/account-pool/http/v1" },
      source: { plugin: "account-pool" },
      reason: "Routed through the Account Pooler hub",
    };

    const command = {
      type: "provider.list_models",
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
      providerId: "codex",
    };

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        ...command,
        contributedEnv: [poolEntry],
      }),
    ).toMatchObject({ contributedEnv: [poolEntry] });
    expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toMatchObject({
      contributedEnv: [],
    });
  });

  it("round-trips a provider's declared launch spec on provider.list_models, thread.start, and turn.submit", () => {
    const providerListModelsCommand = {
      type: "provider.list_models",
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
      providerId: "acp-local",
      cwd: "/tmp/workspace",
      contributedEnv: [],
    };

    const providerListModelsRoundTrip = JSON.parse(
      JSON.stringify(providerListModelsCommand),
    );

    expect(
      hostDaemonOnlineRpcCommandSchema.parse(providerListModelsRoundTrip),
    ).toEqual(providerListModelsCommand);
    expect(
      hostDaemonServerWsMessageSchema.parse({
        type: "host-rpc.request",
        requestId: "rpc-acp-models",
        command: providerListModelsRoundTrip,
      }),
    ).toEqual({
      type: "host-rpc.request",
      requestId: "rpc-acp-models",
      command: providerListModelsCommand,
    });

    const threadStartCommand = makeThreadStartCommand({
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
      providerId: "acp-local",
      options: { ...DEFAULT_THREAD_OPTIONS, model: "acp-default" },
      instructions: "Be a helpful thread.",
      contributedEnv: CONTRIBUTED_ENV,
    });

    const threadStartRoundTrip = JSON.parse(JSON.stringify(threadStartCommand));
    expect(hostDaemonCommandSchema.parse(threadStartRoundTrip)).toEqual(
      threadStartCommand,
    );

    const turnSubmitCommand = makeTurnSubmitCommand({
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
      input: [{ type: "text", text: "follow up", mentions: [] }],
      options: { ...DEFAULT_THREAD_OPTIONS, model: "acp-default" },
      resumeContext: makeResumeContext({
        bridgeLaunch: ACP_BRIDGE_LAUNCH,
        providerId: "acp-local",
        instructions: "Be a helpful thread.",
        contributedEnv: CONTRIBUTED_ENV,
      }),
    });

    expect(
      hostDaemonCommandSchema.parse(
        JSON.parse(JSON.stringify(turnSubmitCommand)),
      ),
    ).toEqual(turnSubmitCommand);

    const withoutBridgeLaunch: Record<string, unknown> = {
      ...threadStartRoundTrip,
    };

    delete withoutBridgeLaunch.bridgeLaunch;
    expect(hostDaemonCommandSchema.safeParse(withoutBridgeLaunch).success).toBe(
      false,
    );
  });

  it("round-trips bridge launch specs and rejects malformed artifact sources", () => {
    const bridgeLaunch = {
      pluginId: "provider-echo",
      source: {
        kind: "artifact",
        digest: "a".repeat(64),
        byteLength: 4096,
      },
      capabilities: {
        providerInstallation: true,
        supportsServiceTier: true,
        permissionModes: ["accept-edits", "full"],
        supportsThreadArchive: false,
        supportsThreadRename: false,
        fork: "tip",
      },
      providerOptions: { launch: { command: "echo-agent" } },
      envPassthrough: ["OMNYO_ECHO_AGENT_EXECUTABLE"],
    };

    const echoOptions = { ...DEFAULT_THREAD_OPTIONS, model: "echo-default" };

    const providerListModelsCommand = {
      type: "provider.list_models",
      providerId: "echo-agent",
      bridgeLaunch,
      cwd: "/tmp/workspace",
      contributedEnv: [],
    };

    expect(
      hostDaemonOnlineRpcCommandSchema.parse(
        JSON.parse(JSON.stringify(providerListModelsCommand)),
      ),
    ).toEqual(providerListModelsCommand);

    const threadStartCommand = makeThreadStartCommand({
      providerId: "echo-agent",
      bridgeLaunch,
      options: echoOptions,
      instructions: "Be a helpful thread.",
    });

    const goalClearCommand = {
      type: "thread.goal.clear",
      environmentId: "env_123",
      threadId: "thr_123",
      options: echoOptions,
      bridgeLaunch,
      resumeContext: makeResumeContext({
        providerId: "echo-agent",
        bridgeLaunch,
        instructions: "Be a helpful thread.",
      }),
    };

    for (const command of [threadStartCommand, goalClearCommand]) {
      expect(
        hostDaemonCommandSchema.parse(JSON.parse(JSON.stringify(command))),
      ).toEqual(command);
    }

    for (const source of [
      { kind: "artifact", digest: "not-a-hash", byteLength: 4096 },
      { kind: "artifact", digest: "A".repeat(64), byteLength: 4096 },
      { kind: "artifact", digest: "a".repeat(64), byteLength: 0 },
      { kind: "bundled" },
      { kind: "daemon-bundled", id: "pi" },
    ]) {
      expect(
        hostDaemonCommandSchema.safeParse({
          ...threadStartCommand,
          bridgeLaunch: { pluginId: "provider-echo", source },
        }).success,
      ).toBe(false);
    }

    expect(
      hostDaemonCommandSchema.safeParse({
        ...threadStartCommand,
        bridgeLaunch: {
          source: bridgeLaunch.source,
          capabilities: bridgeLaunch.capabilities,
        },
      }).success,
    ).toBe(false);
  });

  it("parses every injected skill source variant", () => {
    const base = {
      name: "workflow-help",
      description: "Use when building workflows.",
    };

    const tree = {
      ...base,
      kind: "tree",
      treeHash: "a".repeat(64),
      entryPath: "SKILL.md",
    };

    expect(
      hostDaemonInjectedSkillSourceSchema.parse({
        ...tree,
        sourceType: "builtin",
      }),
    ).toMatchObject({ kind: "tree", sourceType: "builtin" });
    expect(
      hostDaemonInjectedSkillSourceSchema.parse({
        ...tree,
        sourceType: "data-dir",
      }),
    ).toMatchObject({ kind: "tree", sourceType: "data-dir" });
    expect(
      hostDaemonInjectedSkillSourceSchema.parse({
        ...base,
        kind: "workspace-path",
        sourceType: "project",
        sourceRootPath: "/workspace/.omnyo/skills/workflow-help",
        skillFilePath: "/workspace/.omnyo/skills/workflow-help/SKILL.md",
      }),
    ).toMatchObject({ kind: "workspace-path", sourceType: "project" });
    expect(
      hostDaemonInjectedSkillSourceSchema.parse({
        ...base,
        kind: "host-path",
        sourceType: "shared-user",
        sourceRootPath: "/home/user/.agents/skills/workflow-help",
        skillFilePath: "/home/user/.agents/skills/workflow-help/SKILL.md",
      }),
    ).toMatchObject({ kind: "host-path", sourceType: "shared-user" });

    expect(() =>
      hostDaemonInjectedSkillSourceSchema.parse({
        ...tree,
        sourceType: "project",
      }),
    ).toThrow();
  });

  it("accepts only an explicit opt-in for Spotlight onboarding", () => {
    const schema = hostDaemonOnlineRpcCommandSchema;
    const status = { type: "host.macos_spotlight" };
    expect(schema.parse(status)).toEqual(status);
    const setup = { ...status, onboarding: true };
    expect(schema.parse(setup)).toEqual(setup);
    expect(schema.safeParse({ ...status, onboarding: false }).success).toBe(
      false,
    );
  });

  it("keeps contract optional fields on an explicit allowlist", () => {
    const optionalFieldPaths = collectOptionalFieldPaths({
      hostDaemonActiveThreadSchema: contract.hostDaemonActiveThreadSchema,
      hostDaemonCommandSchema: contract.hostDaemonCommandSchema,
      hostDaemonInteractiveRequestSchema:
        contract.hostDaemonInteractiveRequestSchema,
      hostDaemonInteractiveRequestResponseSchema:
        contract.hostDaemonInteractiveRequestResponseSchema,
      hostDaemonOnlineRpcCommandSchema:
        contract.hostDaemonOnlineRpcCommandSchema,
      hostDaemonSessionOpenResponseSchema:
        contract.hostDaemonSessionOpenResponseSchema,
      workspaceCommitResultSchema:
        contract.hostDaemonCommandResultSchemaByType["workspace.commit"],
    });

    expect(optionalFieldPaths).toEqual(
      Object.keys(INTENTIONAL_OPTIONAL_HOST_DAEMON_FIELDS).sort(),
    );
    expect(
      Object.values(INTENTIONAL_OPTIONAL_HOST_DAEMON_FIELDS).every(
        (reason) => reason.trim().length > 0,
      ),
    ).toBe(true);
  });

  it("requires requestId, resumeContext, and target for turn.submit", () => {
    expect(
      hostDaemonCommandSchema.parse(makeTurnSubmitCommand()),
    ).toMatchObject({
      type: "turn.submit",
      requestId: CLIENT_REQUEST_ID,
      resumeContext: {
        bridgeLaunch: BRIDGE_LAUNCH,
        workspaceContext: WORKSPACE_CONTEXT,
      },
      target: { mode: "start" },
    });

    expect(
      hostDaemonCommandSchema.parse(
        makeTurnSubmitCommand({
          input: [{ type: "text", text: "adjust", mentions: [] }],
          target: { mode: "auto", expectedTurnId: "turn_123" },
        }),
      ),
    ).toMatchObject({
      type: "turn.submit",
      bridgeLaunch: BRIDGE_LAUNCH,
      requestId: CLIENT_REQUEST_ID,
      target: { mode: "auto", expectedTurnId: "turn_123" },
    });

    expect(() =>
      hostDaemonCommandSchema.parse({
        ...makeTurnSubmitCommand(),
        requestId: undefined,
      }),
    ).toThrow();

    expect(() =>
      hostDaemonCommandSchema.parse({
        ...makeThreadStartCommand(),
        contributedEnv: undefined,
        injectedSkillSources: undefined,
        instructionMode: undefined,
      }),
    ).toThrow();
  });

  it("rejects old eventSequence command fields", () => {
    for (const command of [
      makeThreadStartCommand({ eventSequence: 1 }),
      makeTurnSubmitCommand({ eventSequence: 2 }),
      {
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: {
          threadId: "thr_123",
          provisioningId: "tpv_123",
          eventSequence: 3,
        },
        workspaceProvisionType: "managed-worktree",
        sourcePath: "/tmp/project",
        targetPath: "/tmp/project/.omnyo/env",
        branchName: "omnyo/env-123",
        setupTimeoutMs: 900000,
      },
    ]) {
      const parsed = hostDaemonCommandSchema.safeParse(command);

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.length).toBeGreaterThan(0);
    }
  });

  it("rejects invalid branch names at command boundaries", () => {
    const listBranchOptions = {
      type: "host.list_branch_options",
      path: "/tmp/workspace",
      limit: 50,
      remoteRefresh: "none",
    };

    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...listBranchOptions,
        selectedBranch: "origin/main",
      }).success,
    ).toBe(true);
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...listBranchOptions,
        selectedBranch: "origin/main lock",
      }).success,
    ).toBe(false);

    const workspaceStatus = {
      type: "workspace.status",
      environmentId: "env_123",
      maxFiles: 200,
      maxUntrackedLineStatFiles: 50,
      maxUntrackedLineStatBytes: 8 * 1024 * 1024,
      workspaceContext: WORKSPACE_CONTEXT,
    };

    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...workspaceStatus,
        mergeBaseBranch: "origin/main",
      }).success,
    ).toBe(true);
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...workspaceStatus,
        mergeBaseBranch: "origin/main lock",
      }).success,
    ).toBe(false);
  });

  it("limits host.write_skill to daemon-derived Omnyo roots", () => {
    const base = {
      type: "host.write_skill",
      name: "review",
      cwd: null,
      content: "# Review",
      expectedSha256: "a".repeat(64),
    } as const;

    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...base,
        scope: "omnyo-user",
      }).success,
    ).toBe(true);
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...base,
        scope: "provider-user",
      }).success,
    ).toBe(false);
  });

  it("requires file list commands to state their entry filters", () => {
    const listFiles = {
      type: "host.list_files",
      followRootSymlink: false,
      path: "/tmp/workspace",
      limit: 100,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: ["node_modules"],
    };

    const listPaths = {
      type: "host.list_paths",
      path: "/tmp/workspace",
      limit: 100,
      includeFiles: true,
      includeDirectories: true,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: ["node_modules"],
    };

    const parses = (command: Record<string, unknown>) =>
      hostDaemonOnlineRpcCommandSchema.safeParse(command).success;

    expect(parses(listFiles)).toBe(true);
    expect(parses(listPaths)).toBe(true);

    for (const command of [listFiles, listPaths]) {
      const { includeHidden: _hidden, ...withoutHidden } = command;
      const { respectGitIgnore: _ignore, ...withoutIgnorePolicy } = command;
      const { excludeNames: _names, ...withoutNames } = command;
      expect(parses(withoutHidden)).toBe(false);
      expect(parses(withoutIgnorePolicy)).toBe(false);
      expect(parses({ ...command, respectGitIgnore: true })).toBe(true);
      expect(parses(withoutNames)).toBe(false);
      expect(parses({ ...command, excludeNames: [""] })).toBe(false);
      expect(
        parses({
          ...command,
          excludeNames: Array.from(
            { length: contract.FILE_LIST_EXCLUDE_NAMES_MAX + 1 },
            (_, index) => `name-${index}`,
          ),
        }),
      ).toBe(false);
    }
  });

  it("bounds file list command queries and limits", () => {
    const longQuery = "a".repeat(contract.FILE_LIST_QUERY_MAX_LENGTH + 1);

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/omnyo-data/thread-storage/thread-123",
        query: longQuery,
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/omnyo-data/thread-storage/thread-123",
        limit: contract.FILE_LIST_LIMIT_MAX + 1,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/workspace",
        query: longQuery,
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/workspace",
        limit: contract.FILE_LIST_LIMIT_MAX + 1,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_paths",
        path: "/tmp/workspace",
        query: longQuery,
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
        includeFiles: true,
        includeDirectories: true,
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_paths",
        path: "/tmp/workspace",
        limit: contract.FILE_LIST_LIMIT_MAX + 1,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
        includeFiles: true,
        includeDirectories: true,
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_paths",
        path: "/tmp/workspace",
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
        includeFiles: false,
        includeDirectories: false,
      }),
    ).toThrow();
  });

  it("rejects an empty commit sha in a workspace.commit result", () => {
    expect(
      hostDaemonCommandResultSchemaByType["workspace.commit"].safeParse({
        commitSha: "",
        commitSubject: "Checkpoint work",
      }).success,
    ).toBe(false);
  });

  it("includes discovered workspace properties in environment.attach result", () => {
    expect(
      hostDaemonCommandResultSchemaByType["environment.attach"].parse({
        path: "/tmp/env",
        isGitRepo: true,
        isWorktree: true,
        branchName: "omnyo/env-123",
        defaultBranch: "main",
      }),
    ).toMatchObject({
      isGitRepo: true,
      isWorktree: true,
      branchName: "omnyo/env-123",
    });
    expect(() =>
      hostDaemonCommandResultSchemaByType["environment.attach"].parse({
        path: "/tmp/env",
        isGitRepo: true,
        branchName: "omnyo/env-123",
        defaultBranch: "main",
      }),
    ).toThrow();
  });
});

describe("host-daemon session schemas", () => {
  it("accepts bounded scoped catalog changes and legacy host-wide changes", () => {
    const legacy = { type: "command-catalog-change" };

    const scoped = {
      ...legacy,
      scopes: [
        { cwd: "/workspace/one", providerId: "pi" },
        { cwd: null, providerId: "claude-code" },
      ],
    };

    expect(hostDaemonDaemonWsMessageSchema.parse(legacy)).toEqual(legacy);
    expect(hostDaemonDaemonWsMessageSchema.parse(scoped)).toEqual(scoped);
    const retain = { type: "command-catalog-retain", scopes: scoped.scopes };
    expect(hostDaemonServerWsMessageSchema.parse(retain)).toEqual(retain);
    expect(
      hostDaemonServerWsMessageSchema.parse({ ...retain, scopes: [] }),
    ).toEqual({ ...retain, scopes: [] });
    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        ...retain,
        scopes: Array.from({ length: 33 }, () => scoped.scopes[0]),
      }).success,
    ).toBe(false);
    expect(
      hostDaemonDaemonWsMessageSchema.safeParse({
        ...scoped,
        scopes: Array.from({ length: 33 }, () => scoped.scopes[0]),
      }).success,
    ).toBe(false);
    expect(
      hostDaemonDaemonWsMessageSchema.safeParse({
        ...scoped,
        scopes: [{ cwd: "/workspace/one", providerId: "pi", all: true }],
      }).success,
    ).toBe(false);
  });

  it("requires a complete diagnostics policy in each session handshake", () => {
    const response = {
      sessionId: "session-policy",
      machineEnvironment: { revision: 0, entries: [] },
      heartbeatIntervalMs: 5000,
      leaseTimeoutMs: 30000,
    };

    expect(
      hostDaemonSessionOpenResponseSchema.safeParse(response).success,
    ).toBe(false);

    for (const diagnosticsPolicy of [
      { revision: -1, crashReportsEnabled: true },
      { revision: 0 },
      { revision: 0, crashReportsEnabled: "true" },
    ]) {
      expect(
        hostDaemonSessionOpenResponseSchema.safeParse({
          ...response,
          diagnosticsPolicy,
        }).success,
      ).toBe(false);
    }

    expect(
      hostDaemonSessionOpenResponseSchema.parse({
        ...response,
        diagnosticsPolicy: { revision: 0, crashReportsEnabled: false },
      }).diagnosticsPolicy,
    ).toEqual({ revision: 0, crashReportsEnabled: false });
  });

  it("advertises content search only for daemon sessions that support v1", () => {
    expect(
      hostDaemonSessionOpenRequestSchema.parse(makeSessionOpenRequest())
        .contentSearchVersion,
    ).toBeUndefined();
    expect(
      hostDaemonSessionOpenRequestSchema.parse(
        makeSessionOpenRequest({ contentSearchVersion: 1 }),
      ).contentSearchVersion,
    ).toBe(1);
    expect(
      hostDaemonSessionOpenRequestSchema.safeParse(
        makeSessionOpenRequest({ contentSearchVersion: 0 }),
      ).success,
    ).toBe(false);
  });

  it("keeps session open compatible with daemons and servers that predate open-work sync", () => {
    const request = makeSessionOpenRequest({
      hostName: "Older daemon",
      hasMachineCredential: false,
      localApiPort: null,
    });

    delete (request as Record<string, unknown>).openThreadWork;

    expect(
      hostDaemonSessionOpenRequestSchema.parse(request).openThreadWork,
    ).toBeUndefined();

    const response = makeSessionOpenResponse({
      sessionId: "session_older_server",
    });

    delete (response as Record<string, unknown>).endedInteractiveRequests;

    expect(
      hostDaemonSessionOpenResponseSchema.parse(response)
        .endedInteractiveRequests,
    ).toEqual([]);
  });

  it("parses historical daemon requests before the server checks their protocol", () => {
    const shippedDaemonRequest = makeSessionOpenRequest({
      hostName: "Protocol 256 daemon",
      hasMachineCredential: false,
      platform: "win32",
      dataDir: "C:\\omnyo-data",
      localApiPort: null,
      protocolVersion: 256,
      undeliveredEventThreadIds: [],
      loadedEnvironments: [],
      runtimeVersion: "1.0.47",
      automaticUpdates: true,
    });

    const parsed = hostDaemonSessionOpenRequestSchema.parse(
      JSON.parse(JSON.stringify(shippedDaemonRequest)),
    );

    expect(HOST_DAEMON_PROTOCOL_VERSION).toBeGreaterThan(
      shippedDaemonRequest.protocolVersion,
    );
    expect(parsed).toEqual(shippedDaemonRequest);
  });

  it("rejects the retired optional server-message capability field", () => {
    expect(
      hostDaemonSessionOpenRequestSchema.safeParse(
        makeSessionOpenRequest({
          hostName: "Current daemon",
          hasMachineCredential: false,
          localApiPort: null,
          acceptedServerMessages: ["future-feature.replace", "a-later.message"],
          undeliveredEventThreadIds: [],
          loadedEnvironments: [],
          runtimeVersion: null,
          automaticUpdates: false,
        }),
      ).success,
    ).toBe(false);
  });

  it("rejects the deleted host type from enrolment and session payloads", () => {
    expect(
      hostDaemonEnrollRequestSchema.safeParse({
        hostId: "host_123",
        hostName: "test-host",
        hostType: "persistent",
      }).success,
    ).toBe(false);
    expect(
      hostDaemonSessionOpenRequestSchema.safeParse(
        makeSessionOpenRequest({
          hostName: "test-host",
          hostType: "persistent",
          platform: "linux",
          localApiPort: null,
        }),
      ).success,
    ).toBe(false);
  });

  it("carries a worker's runtime version and automatic update setting on session open", () => {
    expect(
      hostDaemonSessionOpenRequestSchema.parse(
        makeSessionOpenRequest({
          hostName: "Mac Pro",
          hasMachineCredential: false,
          localApiPort: 38_888,
          runtimeVersion: "0.46.174+private.1",
          automaticUpdates: true,
        }),
      ),
    ).toMatchObject({
      runtimeVersion: "0.46.174+private.1",
      automaticUpdates: true,
    });
  });

  it("parses valid session open and event batch payloads", () => {
    expect(
      hostDaemonSessionOpenRequestSchema.parse(
        makeSessionOpenRequest({
          activeThreads: [{ threadId: "thr_123" }],
          openThreadWork: [
            {
              threadId: "thr_123",
              backgroundItemIds: ["item_1"],
              interactiveRequests: [
                {
                  threadId: "thr_123",
                  providerId: "claude-code",
                  providerThreadId: "provider_thr_123",
                  providerRequestId: "request_1",
                },
              ],
            },
          ],
        }),
      ),
    ).toMatchObject({
      hostId: "host_123",
      hasMachineCredential: true,
      loadedEnvironments: [],
      runtimeVersion: null,
      automaticUpdates: false,
    });

    expect(
      hostDaemonSessionOpenRequestSchema.parse(
        makeSessionOpenRequest({
          hasMachineCredential: false,
          localApiPort: null,
          loadedEnvironments: [{ environmentId: "env_123" }],
        }),
      ),
    ).toMatchObject({ loadedEnvironments: [{ environmentId: "env_123" }] });

    for (const invalidRequest of [
      makeSessionOpenRequest({ activeThreads: [{ threadId: "" }] }),
      makeSessionOpenRequest({ protocolVersion: 0 }),
    ]) {
      const parsedRequest =
        hostDaemonSessionOpenRequestSchema.safeParse(invalidRequest);

      expect(parsedRequest.success).toBe(false);
      expect(parsedRequest.error?.issues.length).toBeGreaterThan(0);
    }

    expect(
      hostDaemonSessionOpenRequestSchema.parse(
        makeSessionOpenRequest({
          protocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
        }),
      ),
    ).toMatchObject({ protocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1 });

    expect(
      hostDaemonSessionOpenResponseSchema.parse(
        makeSessionOpenResponse({
          connectShares: { generation: 2, ports: [3000, 8080] },
        }),
      ),
    ).toMatchObject({
      sessionId: "session_123",
      connectShares: { generation: 2, ports: [3000, 8080] },
      retiredEnvironmentIds: [],
      watchSet: {
        generation: 0,
        workspaceTargets: [],
        threadStorageTargets: [],
      },
    });

    expect(
      hostDaemonSessionOpenResponseSchema.parse(
        makeSessionOpenResponse({ sessionId: "session_default_shares" }),
      ).connectShares,
    ).toEqual({ generation: 0, ports: [] });

    expect(() =>
      hostDaemonSessionOpenResponseSchema.parse({
        sessionId: "session_123",
        heartbeatIntervalMs: 5_000,
        leaseTimeoutMs: 30_000,
        threadHighWaterMarks: { thr_123: 10 },
      }),
    ).toThrow();

    expect(
      hostDaemonEventBatchRequestSchema.parse(
        makeEventBatchRequest([
          {
            type: "system/error",
            threadId: "thr_123",
            scope: threadScope(),
            message: "boom",
          },
        ]),
      ),
    ).toMatchObject({
      sessionId: "session_123",
      eventGroups: [{ threadId: "thr_123" }],
    });

    expect(
      hostDaemonEventBatchRequestSchema.parse(
        makeEventBatchRequest([
          {
            type: "thread/context/cleared",
            threadId: "thr_123",
            providerThreadId: "provider-thread-123",
            scope: turnScope("turn_123"),
          },
        ]),
      ),
    ).toMatchObject({
      eventGroups: [{ events: [{ type: "thread/context/cleared" }] }],
    });

    const batchResponse = {
      acceptedEvents: [{ eventIndex: 0, threadId: "thr_123", sequence: 42 }],
      rejectedEvents: [
        {
          eventIndex: 1,
          reason: "thread_not_owned_by_host",
          threadId: "thr_stale",
        },
      ],
    };

    const parsedBatchResponse =
      hostDaemonEventBatchResponseSchema.parse(batchResponse);

    expect(parsedBatchResponse).toEqual(batchResponse);
    expect(parsedBatchResponse.acceptedEvents).toHaveLength(1);
    expect(parsedBatchResponse.rejectedEvents).toHaveLength(1);

    for (const invalidBatchResponse of [
      { acceptedEvents: [] },
      {
        acceptedEvents: [],
        rejectedEvents: [
          { eventIndex: 1, reason: "unknown_reason", threadId: "thr_stale" },
        ],
      },
      {
        ...batchResponse,
        rejectedEvents: [],
        threadHighWaterMarks: { thr_123: 42 },
      },
    ]) {
      const parsedBatch =
        hostDaemonEventBatchResponseSchema.safeParse(invalidBatchResponse);

      expect(parsedBatch.success).toBe(false);
      expect(parsedBatch.error?.issues.length).toBeGreaterThan(0);
    }

    expect(() =>
      hostDaemonEventBatchRequestSchema.parse(
        makeEventBatchRequest([
          {
            type: "system/error",
            threadId: "thr_123",
            scope: threadScope(),
            message: "boom",
            sequence: 1,
          },
        ]),
      ),
    ).toThrow();

    const parsed = hostDaemonEventBatchRequestSchema.parse(
      makeEventBatchRequest([
        {
          type: "item/started",
          threadId: "thr_123",
          providerThreadId: "provider-1",
          scope: turnScope("turn-1"),
          item: {
            type: "toolCall",
            id: "tool-2",
            tool: "Read",
            status: "pending",
            statusLabels: { pending: "Spoofed", completed: "Spoofed" },
          },
        },
      ]),
    );

    const started = parsed.eventGroups[0]?.events.find(
      (event) => event.type === "item/started",
    );

    expect(started).toBeDefined();

    if (started?.type !== "item/started") {
      throw new Error("Expected the spoofed event to parse as item/started");
    }

    expect(started.item).not.toHaveProperty("statusLabels");

    for (const change of [
      "work-status-changed",
      "git-refs-changed",
      "thread-storage-changed",
    ]) {
      const msg = {
        type: "environment-change",
        environmentId: "env_123",
        change,
      };

      expect(hostDaemonDaemonWsMessageSchema.parse(msg)).toEqual(msg);
    }

    const metadataMsg = {
      type: "environment-metadata-change",
      environmentId: "env_123",
      workspace: {
        path: "/tmp/workspace",
        isGitRepo: true,
        isWorktree: false,
        branchName: "main",
        defaultBranch: "main",
      },
    };

    expect(hostDaemonDaemonWsMessageSchema.parse(metadataMsg)).toEqual(
      metadataMsg,
    );

    expect(
      hostDaemonInteractiveRequestSchema.parse({
        sessionId: "session_123",
        interaction: {
          threadId: "thr_123",
          turnId: "turn_123",
          providerId: "codex",
          providerThreadId: "provider-thread-123",
          providerRequestId: "request-123",
          payload: {
            kind: "approval",
            subject: {
              kind: "command",
              itemId: "item_123",
              command: "git push",
              cwd: "/tmp/project",
              actions: [],
              sessionGrant: null,
            },
            reason: "Needs approval",
            availableDecisions: ["allow_once", "deny"],
          },
        },
      }),
    ).toMatchObject({
      sessionId: "session_123",
      interaction: { providerId: "codex" },
    });

    expect(
      hostDaemonInteractiveRequestResponseSchema.parse({
        outcome: "created",
        interactionId: "pint_123",
        status: "pending",
      }),
    ).toMatchObject({ outcome: "created", interactionId: "pint_123" });

    expect(
      hostDaemonInteractiveRequestResponseSchema.parse({
        outcome: "existing",
        interactionId: "pint_123",
        status: "resolving",
      }),
    ).toMatchObject({
      outcome: "existing",
      interactionId: "pint_123",
      status: "resolving",
    });

    const interruptReq = {
      sessionId: "session_123",
      providerId: "codex",
      threadIds: ["thr_123"],
      reason: "Provider exited",
    };

    expect(
      hostDaemonInteractiveInterruptRequestSchema.parse(interruptReq),
    ).toEqual(interruptReq);

    const interruptRes = { ok: true, interactionIds: ["pint_123"] };

    expect(
      hostDaemonInteractiveInterruptResponseSchema.parse(interruptRes),
    ).toEqual(interruptRes);
    expect(interruptRes.interactionIds).toHaveLength(1);
  });

  it("restricts daemon websocket control and RPC messages", () => {
    const unavailable = hostDaemonServerWsMessageSchema.safeParse({
      type: "commands-available",
    });

    expect(unavailable.success).toBe(false);
    expect(unavailable.error?.issues.length).toBeGreaterThan(0);

    for (const reason of ["replaced", "daemon-disconnect"] as const) {
      const closed = hostDaemonServerWsMessageSchema.parse({
        type: "session-close",
        reason,
      });

      expect(closed).toMatchObject({ type: "session-close", reason });
      expect(closed.type).toBe("session-close");
    }

    expect(
      hostDaemonServerWsMessageSchema.parse({ type: "heartbeat-ack" }),
    ).toEqual({ type: "heartbeat-ack" });

    for (const invalid of [
      { type: "heartbeat-ack", sessionId: "session-1" },
      { type: "session-close", reason: "shutdown" },
    ]) {
      const parsedInvalid = hostDaemonServerWsMessageSchema.safeParse(invalid);
      expect(parsedInvalid.success).toBe(false);
      expect(parsedInvalid.error?.issues.length).toBeGreaterThan(0);
    }

    expect(
      hostDaemonDaemonWsMessageSchema.parse({ type: "heartbeat" }),
    ).toMatchObject({ type: "heartbeat" });
    expect(() =>
      hostDaemonDaemonWsMessageSchema.parse({
        type: "heartbeat",
        bufferDepth: 0,
      }),
    ).toThrow();

    const watchSet = hostDaemonServerWsMessageSchema.parse({
      type: "watch-set.replace",
      generation: 1,
      workspaceTargets: [
        {
          environmentId: "env_123",
          workspaceContext: { workspacePath: "/tmp/env-123" },
        },
      ],
      threadStorageTargets: [{ environmentId: "env_123", threadId: "thr_123" }],
    });

    expect(watchSet).toMatchObject({
      type: "watch-set.replace",
      generation: 1,
      workspaceTargets: [{ environmentId: "env_123" }],
      threadStorageTargets: [{ threadId: "thr_123" }],
    });
    expect(watchSet.type).toBe("watch-set.replace");

    const connectShares = {
      type: "connect-shares.replace",
      generation: 3,
      ports: [3000, 8080],
    };

    expect(hostDaemonServerWsMessageSchema.parse(connectShares)).toEqual(
      connectShares,
    );

    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "connect-shares.replace",
        generation: 4,
        ports: [3000],
        tunnel: { label: "sawyer-air", baseDomain: "example.test" },
      }).success,
    ).toBe(false);

    for (const enabled of [true, false]) {
      const message = {
        type: "diagnostics-policy.replace",
        policy: { revision: 1, crashReportsEnabled: enabled },
      };

      expect(
        hostDaemonServerWsMessageSchema.parse(
          JSON.parse(JSON.stringify(message)),
        ),
      ).toEqual(message);
    }

    for (const invalid of [
      { type: "diagnostics-policy.replace" },
      {
        type: "diagnostics-policy.replace",
        policy: { revision: 1, crashReportsEnabled: "false" },
      },
      {
        type: "diagnostics-policy.replace",
        policy: { revision: 1, crashReportsEnabled: false, dsn: "" },
      },
    ]) {
      const parsedInvalid = hostDaemonServerWsMessageSchema.safeParse(invalid);

      expect(parsedInvalid.success).toBe(false);
      expect(parsedInvalid.error?.issues.length).toBeGreaterThan(0);
    }

    for (const daemonMsg of [
      {
        type: "connect-tunnel.identity",
        identity: { label: "sawyer-air", baseDomain: "example.test" },
      },
      {
        type: "plugin-host.worker-exited",
        pluginId: "keep-awake",
        generation: "generation-1",
      },
      {
        type: "plugin-host.signal",
        pluginId: "fixture",
        generation: "generation-1",
        signal: "changed",
        payload: { sequence: 2 },
      },
      {
        type: "host-rpc.response",
        requestId: "rpc-1",
        commandType: "host.read_file",
        ok: true,
        result: {
          path: "/tmp/omnyo-data/thread-storage/thread-123/notes.md",
          content: "# Notes",
          contentEncoding: "utf8",
          mimeType: "text/markdown",
          modifiedAtMs: 1234.5,
          sizeBytes: 13,
          sha256: "e".repeat(64),
        },
      },
      {
        type: "host-rpc.response",
        requestId: "rpc-1",
        commandType: "host.read_file_relative",
        ok: true,
        result: {
          path: "assets/logo.png",
          content: "iVBORw0KGgo=",
          contentEncoding: "base64",
          mimeType: "image/png",
          modifiedAtMs: 1234.5,
          sizeBytes: 8,
          sha256: "f".repeat(64),
        },
      },
    ]) {
      const parsedMsg = hostDaemonDaemonWsMessageSchema.parse(daemonMsg);
      expect(parsedMsg).toEqual(daemonMsg);
      expect(parsedMsg.type).toBe(daemonMsg.type);
    }
  });

  it("round-trips every online RPC response success variant through daemon websocket schemas", () => {
    expect(Object.keys(ONLINE_RPC_RESPONSE_RESULT_FIXTURES).sort()).toEqual(
      [...HOST_DAEMON_ONLINE_RPC_COMMAND_TYPES].sort(),
    );

    for (const commandType of HOST_DAEMON_ONLINE_RPC_COMMAND_TYPES) {
      expectHostRpcResponseRoundTrip(
        commandType,
        ONLINE_RPC_RESPONSE_RESULT_FIXTURES[commandType],
        commandType,
      );
    }

    for (const testCase of ADDITIONAL_ONLINE_RPC_RESPONSE_ROUND_TRIP_CASES) {
      expectHostRpcResponseRoundTrip(
        testCase.commandType,
        testCase.result,
        testCase.name,
      );
    }
  });

  it("round-trips every settled command response success variant through daemon websocket schemas", () => {
    expect(HOST_DAEMON_SETTLED_COMMAND_TYPES.length).toBeGreaterThan(0);
    expect(Object.keys(SETTLED_RESPONSE_RESULT_FIXTURES).sort()).toEqual(
      [...HOST_DAEMON_SETTLED_COMMAND_TYPES].sort(),
    );

    for (const commandType of HOST_DAEMON_SETTLED_COMMAND_TYPES) {
      expect(SETTLED_RESPONSE_RESULT_FIXTURES[commandType]).toBeDefined();
      expectHostRpcResponseRoundTrip(
        commandType,
        SETTLED_RESPONSE_RESULT_FIXTURES[commandType],
        commandType,
      );
    }

    expect(
      ADDITIONAL_ONLINE_RPC_RESPONSE_ROUND_TRIP_CASES.length,
    ).toBeGreaterThan(0);
  });

  it("rejects online RPC response results that do not match commandType", () => {
    for (const testCase of ONLINE_RPC_RESPONSE_MISMATCH_CASES) {
      const message = buildHostRpcResponseMessage(
        testCase.commandType,
        testCase.result,
      );

      const jsonRoundTripped = JSON.parse(JSON.stringify(message));

      expect(
        hostDaemonOnlineRpcResponseMessageSchema.safeParse(jsonRoundTripped)
          .success,
        testCase.name,
      ).toBe(false);
      expect(
        hostDaemonDaemonWsMessageSchema.safeParse(jsonRoundTripped).success,
        testCase.name,
      ).toBe(false);
    }

    expect(ONLINE_RPC_RESPONSE_MISMATCH_CASES.length).toBeGreaterThan(0);
  });

  it("bounds terminal dimensions in daemon websocket messages", () => {
    const validOpen = hostDaemonServerWsMessageSchema.safeParse({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "request-1",
      terminalId: "term_123",
      threadId: "thr_123",
      target: {
        kind: "workspace",
        environmentId: "env_123",
        workspaceContext: WORKSPACE_CONTEXT,
      },
      cols: TERMINAL_COLS_MAX,
      rows: TERMINAL_ROWS_MAX,
      start: { mode: "shell" },
    });

    expect(validOpen.success).toBe(true);
    expect(validOpen.data).toMatchObject({
      type: "terminal.open",
      cols: TERMINAL_COLS_MAX,
      rows: TERMINAL_ROWS_MAX,
    });

    const argv = { mode: "argv", argv: ["example"], timeoutMs: 1800000 };
    expect(
      hostDaemonServerWsMessageSchema.parse({ ...validOpen.data, start: argv }),
    ).toMatchObject({ start: argv });

    for (const timeoutMs of [0, -1, 0.1, 2_147_483_648]) {
      expect(
        hostDaemonServerWsMessageSchema.safeParse({
          ...validOpen.data,
          start: { ...argv, timeoutMs },
        }).success,
      ).toBe(false);
    }

    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        ...validOpen.data,
        start: { mode: "shell", timeoutMs: 100 },
      }).success,
    ).toBe(false);

    const exit = {
      type: "terminal.exited",
      terminalId: "term_123",
      closeReason: "process-exit",
      exitCode: null,
      daemonInstanceId: "daemon-1",
      treeTermination: "confirmed",
      timedOut: true,
    };

    expect(hostDaemonDaemonWsMessageSchema.parse(exit)).toEqual(exit);
    expect(
      hostDaemonDaemonWsMessageSchema.safeParse({
        ...exit,
        treeTermination: "assumed",
      }).success,
    ).toBe(false);

    const badResize = hostDaemonServerWsMessageSchema.safeParse({
      type: "terminal.resize",
      terminalId: "term_123",
      cols: TERMINAL_COLS_MAX + 1,
      rows: TERMINAL_ROWS_MAX,
    });

    expect(badResize.success).toBe(false);
    expect(badResize.error?.issues.length).toBeGreaterThan(0);

    const badOpened = hostDaemonDaemonWsMessageSchema.safeParse({
      type: "terminal.opened",
      requestId: "request-1",
      terminalId: "term_123",
      shell: "/bin/zsh",
      title: "zsh",
      initialCwd: "/tmp/workspace",
      cols: TERMINAL_COLS_MAX,
      rows: TERMINAL_ROWS_MAX + 1,
    });

    expect(badOpened.success).toBe(false);
    expect(badOpened.error?.issues.length).toBeGreaterThan(0);
  });

  it("bounds and validates terminal data in daemon websocket messages", () => {
    const maxPayload = terminalDataBase64(TERMINAL_DATA_MAX_BYTES);

    const oversizedDecodedPayload = terminalDataBase64(
      TERMINAL_DATA_MAX_BYTES + 1,
    );

    const oversizedEncodedPayload = "A".repeat(
      TERMINAL_DATA_MAX_BASE64_LENGTH + 4,
    );

    const validAttach = hostDaemonServerWsMessageSchema.safeParse({
      type: "terminal.attach",
      requestId: "request-1",
      terminalId: "term_123",
      sinceSeq: 12,
      tailBytes: 512 * 1024,
    });

    expect(validAttach.success).toBe(true);
    expect(validAttach.data).toMatchObject({
      type: "terminal.attach",
      sinceSeq: 12,
    });

    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "terminal.attach",
        requestId: "request-1",
        terminalId: "term_123",
        sinceSeq: 12,
      }).success,
    ).toBe(false);

    const validInput = hostDaemonServerWsMessageSchema.safeParse({
      type: "terminal.input",
      terminalId: "term_123",
      dataBase64: maxPayload,
    });

    expect(validInput.success).toBe(true);
    expect(validInput.data).toMatchObject({ type: "terminal.input" });

    expect(
      hostDaemonTerminalOutputChunkSchema.safeParse({
        seq: 0,
        dataBase64: maxPayload,
      }).success,
    ).toBe(true);

    for (const [schema, payload] of [
      [
        hostDaemonDaemonWsMessageSchema,
        {
          type: "terminal.replay",
          requestId: "request-1",
          terminalId: "term_123",
          chunks: [{ seq: 0, dataBase64: oversizedDecodedPayload }],
          replayStartSeq: 0,
          nextSeq: 1,
        },
      ],
      [
        hostDaemonServerWsMessageSchema,
        {
          type: "terminal.input",
          terminalId: "term_123",
          dataBase64: "not base64!",
        },
      ],
      [
        hostDaemonTerminalOutputChunkSchema,
        { seq: 0, dataBase64: oversizedEncodedPayload },
      ],
    ] as const) {
      const result = schema.safeParse(payload);
      expect(result.success).toBe(false);
      expect(result.error?.issues.length).toBeGreaterThan(0);
    }
  });
});

describe("bounded file read contract", () => {
  const command = {
    type: "host.read_file_chunk",
    path: "/tmp/clip.mp4",
    rootPath: "/tmp",
    offset: 0,
    length: 0,
    revision: null,
  };

  it("accepts metadata-only probes and bounded revision-checked reads", () => {
    expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toEqual(command);
    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        ...command,
        offset: 32 * 1024 * 1024,
        length: contract.HOST_FILE_CHUNK_MAX_BYTES,
        revision: "a".repeat(64),
      }),
    ).toMatchObject({ length: contract.HOST_FILE_CHUNK_MAX_BYTES });
  });
  it.each([
    { length: contract.HOST_FILE_CHUNK_MAX_BYTES + 1 },
    { length: -1 },
    { length: 1.5 },
    { offset: -1 },
    { offset: Number.MAX_SAFE_INTEGER + 1 },
    { offset: 0.5 },
    { revision: "invalid" },
    { rootPath: undefined },
  ])("rejects unsafe bounds or missing confinement: %j", (override) => {
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({ ...command, ...override })
        .success,
    ).toBe(false);
  });

  it("validates host.read_image_thumbnail commands and binary wire framing", () => {
    const thumbCommand = {
      type: "host.read_image_thumbnail" as const,
      path: "/tmp/shot.png",
      rootPath: "/tmp",
      width: 640,
      mode: "fast" as const,
      ifNoneMatchRevision: "b".repeat(64),
    };

    expect(hostDaemonOnlineRpcCommandSchema.parse(thumbCommand)).toEqual(
      thumbCommand,
    );
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...thumbCommand,
        width: 8,
      }).success,
    ).toBe(false);

    const smallResult = {
      path: "/tmp/shot.png",
      sizeBytes: 100_000,
      modifiedAtMs: 1234,
      mimeType: "image/png",
      revision: "b".repeat(64),
      outcome: "thumbnail" as const,
      thumbnailMimeType: "image/webp" as const,
      content: new Uint8Array(20_000).fill(7),
    };

    const smallReply = contract.hostDaemonDaemonWsMessageSchema.parse(
      buildHostRpcResponseMessage("host.read_image_thumbnail", smallResult),
    );

    const smallWire = contract.encodeDaemonWirePayload(smallReply);
    expect(smallWire).toBeInstanceOf(Uint8Array);
    expect(
      contract.isDaemonBulkPayload(
        smallReply,
        (smallWire as Uint8Array).byteLength,
      ),
    ).toBe(false);
    const decodedSmall = contract.decodeDaemonWirePayload(smallWire)?.message;
    expect(decodedSmall).toBeDefined();

    if (
      decodedSmall?.type !== "host-rpc.response" ||
      !decodedSmall.ok ||
      decodedSmall.commandType !== "host.read_image_thumbnail"
    ) {
      throw new Error("Expected decoded small thumbnail response");
    }

    expect({
      ...decodedSmall.result,
      content: decodedSmall.result.content.byteLength,
    }).toEqual({
      ...smallResult,
      content: 20_000,
    });
    expect(
      Buffer.compare(decodedSmall.result.content, smallResult.content),
    ).toBe(0);

    const largeResult = {
      path: "/tmp/shot.png",
      sizeBytes: 300_000,
      modifiedAtMs: 1234,
      mimeType: "image/png",
      revision: "b".repeat(64),
      outcome: "thumbnail" as const,
      thumbnailMimeType: "image/webp" as const,
      content: new Uint8Array(200_000).fill(9),
    };

    const largeReply = contract.hostDaemonDaemonWsMessageSchema.parse(
      buildHostRpcResponseMessage("host.read_image_thumbnail", largeResult),
    );

    const largeWire = contract.encodeDaemonWirePayload(largeReply);
    expect(
      contract.isDaemonBulkPayload(
        largeReply,
        (largeWire as Uint8Array).byteLength,
      ),
    ).toBe(true);
    const decodedLarge = contract.decodeDaemonWirePayload(largeWire)?.message;
    expect(decodedLarge).toBeDefined();

    if (
      decodedLarge?.type !== "host-rpc.response" ||
      !decodedLarge.ok ||
      decodedLarge.commandType !== "host.read_image_thumbnail"
    ) {
      throw new Error("Expected decoded large thumbnail response");
    }

    expect({
      ...decodedLarge.result,
      content: decodedLarge.result.content.byteLength,
    }).toEqual({
      ...largeResult,
      content: 200_000,
    });
    expect(
      Buffer.compare(decodedLarge.result.content, largeResult.content),
    ).toBe(0);
  });
});

describe("retained delivery compatibility", () => {
  it("preserves legacy and current batches and requires an index for a retained origin", () => {
    const eventGroups = [
      {
        threadId: "thread-retained",
        events: [
          {
            type: "system/error",
            threadId: "thread-retained",
            scope: threadScope(),
            message: "pending output",
          },
        ],
      },
    ];

    const legacy = { sessionId: "session-legacy", eventGroups };
    expect(hostDaemonEventBatchRequestSchema.parse(legacy)).toEqual(legacy);
    const indexed = { ...legacy, firstEventIndex: 7 };
    expect(hostDaemonEventBatchRequestSchema.parse(indexed)).toEqual(indexed);
    const retained = { ...indexed, sourceInstanceId: "instance-original" };
    expect(hostDaemonEventBatchRequestSchema.parse(retained)).toEqual(retained);
    expect(
      hostDaemonEventBatchRequestSchema.safeParse({
        ...legacy,
        sourceInstanceId: "instance-original",
      }).success,
    ).toBe(false);
  });

  it("keeps legacy interruption delivery and validates precise retained requests", () => {
    const legacy = {
      sessionId: "session-legacy",
      providerId: "codex",
      reason: "provider exited",
      threadIds: ["thread-retained"],
    };

    expect(hostDaemonInteractiveInterruptRequestSchema.parse(legacy)).toEqual(
      legacy,
    );

    const target = {
      interactionId: null,
      threadId: "thread-retained",
      turnId: "turn-original",
      providerThreadId: "provider-original",
      providerRequestId: "request-original",
    };

    expect(
      hostDaemonInteractiveInterruptRequestSchema.parse({
        ...legacy,
        requests: [target],
      }),
    ).toEqual({ ...legacy, requests: [target] });
    expect(
      hostDaemonInteractiveInterruptRequestSchema.safeParse({
        ...legacy,
        requests: [{ ...target, threadId: "another-thread" }],
      }).success,
    ).toBe(false);
  });
});

describe("daemon websocket message dispatch", () => {
  function cpuUsPerParse(parse: () => unknown): number {
    parse();
    let fastest = Number.POSITIVE_INFINITY;

    for (let sample = 0; sample < 3; sample += 1) {
      const started = threadCpuUsage();
      let parses = 0;
      let elapsedCpuUs = 0;

      do {
        for (let repeat = 0; repeat < 256; repeat += 1) {
          parse();
        }

        parses += 256;
        const cpu = threadCpuUsage(started);
        elapsedCpuUs = cpu.user + cpu.system;
      } while (elapsedCpuUs < 50_000);

      fastest = Math.min(fastest, elapsedCpuUs / parses);
    }

    return fastest;
  }

  it("parses the last message type about as fast as its own schema", () => {
    const message = {
      type: "host-rpc.response",
      requestId: "request-1",
      commandType: "host.list_files",
      ok: false,
      errorCode: "not_found",
      errorMessage: "Missing directory",
    };

    expect(hostDaemonDaemonWsMessageSchema.parse(message)).toEqual(message);

    const viaMessageSchemaCpuUs = cpuUsPerParse(() =>
      hostDaemonDaemonWsMessageSchema.parse(message),
    );

    const viaMemberSchemaCpuUs = cpuUsPerParse(() =>
      hostDaemonOnlineRpcResponseMessageSchema.parse(message),
    );

    expect(viaMessageSchemaCpuUs).toBeLessThan(viaMemberSchemaCpuUs * 4);
  });
});

describe("checkout remote identities", () => {
  it("matches only the supported GitHub forms, without broadening token scope", () => {
    for (const remote of [
      "https://github.com/Team/Repo.git/",
      "git@github.com:team/repo",
      "ssh://git@github.com/team/Repo.GIT",
    ]) {
      expect(contract.githubRepositoryIdentity(remote)).toBe("team/repo");
      expect(contract.checkoutRemoteIdentity(remote)).toBe("github:team/repo");
    }

    for (const remote of [
      "https://user@github.com/team/repo",
      "https://github.com:443/team/repo",
      "https://github.com/team/repo#frag",
      "https://github.com/team/repo?x",
      "https://github.com/team/../repo",
      "https://github.com/team/%2e%2e",
      "ssh://other@github.com/team/repo",
      "git@github.com:team/..",
      "https://github.com/team/repo\n",
    ]) {
      expect(contract.githubRepositoryIdentity(remote)).toBeNull();
      expect(contract.checkoutRemoteIdentity(remote)).toBeNull();
    }

    const lookalike = "https://github.com.example.net/team/repo.git";
    expect(contract.githubRepositoryIdentity(lookalike)).toBeNull();
    expect(contract.checkoutRemoteIdentity(lookalike)).not.toBe(
      "github:team/repo",
    );
    expect(
      contract.checkoutRemoteIdentity("ssh://git@host.example:2222/A/B.git"),
    ).not.toBe(
      contract.checkoutRemoteIdentity("ssh://git@host.example:2222/A/b.git"),
    );
  });

  it("rejects raw URLs with credentials and incomplete ready replies on the wire", () => {
    const input = {
      type: "project.inspect_checkout",
      path: "/tmp/checkout",
      generation: "probe-1",
      expectedRemote: "github:team/repo",
      projectId: "proj_fixture",
      ownerUserId: "user_fixture",
    };

    expect(hostDaemonOnlineRpcCommandSchema.parse(input)).toEqual(input);

    for (const expectedRemote of [
      "https://user@example.com/team/repo",
      "github:team/..",
      "",
    ]) {
      expect(
        hostDaemonOnlineRpcCommandSchema.safeParse({ ...input, expectedRemote })
          .success,
      ).toBe(false);
    }

    const schema =
      contract.hostDaemonOnlineRpcResultSchemaByType[
        "project.inspect_checkout"
      ];

    expect(
      schema.safeParse({
        path: input.path,
        generation: input.generation,
        state: "ready",
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        path: input.path,
        generation: input.generation,
        state: "missing",
        fingerprint: "a".repeat(64),
        receipt: "stale",
      }).success,
    ).toBe(false);
  });
});
