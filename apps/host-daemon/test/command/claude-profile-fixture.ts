import fs from "node:fs/promises";
import path from "node:path";
import { manageClaudeProfiles } from "../../src/claude-profiles.js";
import { RuntimeManager } from "../../src/runtime-manager.js";
import {
  createFakeRuntime,
  createFakeWorkspace,
  makeDispatchOptions,
  makeTempDir,
} from "./dispatch-helpers.js";

export async function createClaudeProfileFixture(optionsInput?: {
  versionOutput?: string;
  extraShellEnv?: Record<string, string>;
}) {
  const dataDir = await makeTempDir("omnyo-native-claude-profiles-");
  const executable = path.join(dataDir, "claude");
  const versionOutput = optionsInput?.versionOutput ?? "2.1.331 (Claude Code)";
  await fs.writeFile(
    executable,
    `#!${process.execPath}
const slowMarker = require("node:path").join(
  require("node:path").dirname(process.argv[1]),
  process.argv[2] === "--version" ? "slow-version" : "slow-auth",
);
if (require("node:fs").existsSync(slowMarker)) {
  setTimeout(() => {}, 10_000);
} else if (process.argv[2] === "--version") {
  console.log(${JSON.stringify(versionOutput)});
} else {
  const fs = require("node:fs");
  const path = require("node:path");
  const configDirectory = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, ".claude");
  const file = path.join(configDirectory, "test-account.json");
  console.log(JSON.stringify({
    authMethod: "claude.ai",
    apiProvider: "firstParty",
    configDirectory,
    loggedIn: fs.existsSync(file),
    ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}),
  }));
}
`,
    { mode: 0o700 },
  );

  const { runtime, state: runtimeState, threadControls } = createFakeRuntime();

  const runtimeManager = new RuntimeManager({
    createRuntime: () => runtime,
    provisionWorkspace: async () => createFakeWorkspace(dataDir).workspace,
    shellEnv: {
      ...Object.fromEntries(Object.keys(process.env).map((key) => [key, ""])),
      HOME: dataDir,
      GH_CONFIG_DIR: path.join(dataDir, "gh"),
      OMNYO_CLAUDE_CODE_EXECUTABLE: executable,
      ...optionsInput?.extraShellEnv,
    },
  });

  const options = makeDispatchOptions({ dataDir, runtimeManager });

  const add = async (label: string, adoptExisting?: true) => {
    const result = await manageClaudeProfiles(
      { action: "add", label, adoptExisting },
      options,
    );

    if (result.action !== "add") throw new Error("Expected a Claude profile");

    return result.profile;
  };

  const signIn = async (directory: string, email: string, orgId: string) => {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    await fs.writeFile(
      path.join(directory, "test-account.json"),
      JSON.stringify({ email, orgId }),
      { mode: 0o600 },
    );
  };

  const slow = (check: "version" | "auth", enabled: boolean) =>
    enabled
      ? fs.writeFile(path.join(dataDir, `slow-${check}`), "")
      : fs.rm(path.join(dataDir, `slow-${check}`));

  return {
    add,
    options,
    runtime,
    runtimeState,
    threadControls,
    slow,
    profileConfig: (profileId: string) =>
      path.join(dataDir, "native-claude-profiles", profileId, "claude"),
    existingConfig: path.join(dataDir, ".claude"),
    signIn,
  };
}
