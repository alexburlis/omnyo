import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { resolveAutomationScriptPath } from "./script-files.js";
import {
  reviewedCheckSchema,
  type ReviewedCheck,
} from "./script-host-contract.js";
import { reviewedArguments, executeReviewedCheck } from "./script-runner.js";
import type { PluginApi } from "@omnyo/plugin-sdk";
import type { AutomationScriptWorkingDirectory } from "./rpc-types.js";
import type { AutomationRow } from "./data.js";
import {
  ScriptMachineUnavailable,
  type ScriptMachines,
} from "./script-machine.js";
import type { ScriptWorkingDirectoryResolver } from "./working-directory.js";
import {
  readAutomationScript,
  resolveDefaultInterpreter,
} from "./script-files.js";
import { automationScriptHostContract } from "./script-host-contract.js";
import {
  executeStoredScript,
  type ScriptRunResult,
  type StoredScriptRunArgs,
} from "./script-runner.js";

export interface ScriptHostRouting {
  hostId(serverHostId: string | null, automationId?: string): string | null;
  invalidate?: ScriptMachines["invalidate"];
  requireUnmanaged?: ScriptMachines["requireUnmanaged"];
  execute(
    args: Omit<StoredScriptRunArgs, "workingDir">,
    workingDirectory: AutomationScriptWorkingDirectory,
    resolveDefault: ScriptWorkingDirectoryResolver,
    automation: AutomationRow,
  ): Promise<ScriptRunResult>;
}

export function createScriptHostRouting(
  api: PluginApi,
  scriptHostId: string,
  machines: ScriptMachines,
): ScriptHostRouting {
  const client = api.hosts.experimental_client({
    contract: automationScriptHostContract,
  });

  return {
    invalidate: machines.invalidate,
    requireUnmanaged: machines.requireUnmanaged,
    hostId(serverHostId, automationId) {
      return (
        (automationId && machines.latest(automationId)?.hostId) ||
        scriptHostId ||
        serverHostId
      );
    },
    async execute(args, workingDirectory, resolveDefault, automation) {
      const current = machines.latest(args.automationId);

      const target = current
        ? await machines.approved(current, args, workingDirectory, automation)
        : null;

      let hostId: string;
      let content: string;
      let serverUrl: string;
      let path: string | null;

      if (target) {
        ({ hostId, content, serverUrl, directory: path } = target);
      } else {
        const [config, workingDir] = await Promise.all([
          api.sdk.system.config(),
          resolveDefault(args.projectId, workingDirectory),
        ]);

        if (workingDir === null)
          throw new Error(
            `Project ${args.projectId} has no source on the Omnyo server host`,
          );

        if (machines.latest(args.automationId))
          throw new ScriptMachineUnavailable(
            "Script machine approval changed before dispatch.",
          );

        machines.requireUnmanaged(args.automationId);

        if (scriptHostId === "" || scriptHostId === config.primaryHostId)
          return executeStoredScript({ ...args, workingDir });

        if (api.server.experimental_appUrl === null)
          throw new Error(
            "Remote automation scripts require the Omnyo app URL",
          );
        hostId = scriptHostId;
        serverUrl = api.server.experimental_appUrl;
        path = workingDir;
        content = await readAutomationScript({
          dataDir: args.pluginDataDir,
          automationId: args.automationId,
          scriptFile: args.scriptFile,
        });
      }

      if (machines.latest(args.automationId)?.revision !== current?.revision)
        throw new ScriptMachineUnavailable(
          "Script machine approval changed before dispatch.",
        );

      if (workingDirectory.type !== "automation-storage" && !path)
        throw new ScriptMachineUnavailable(
          "Script working directory unavailable on the selected machine.",
        );

      return client.call(
        "executeStoredScript",
        {
          automationId: args.automationId,
          runId: args.runId,
          projectId: args.projectId,
          scriptFile: args.scriptFile,
          content,
          interpreter:
            args.interpreter ?? resolveDefaultInterpreter(args.scriptFile),
          timeoutMs: args.timeoutMs,
          env: args.env ?? {},
          serverUrl,
          workingDirectory:
            workingDirectory.type === "automation-storage"
              ? workingDirectory
              : { type: "path", path: path! },
        },
        { hostId, timeoutMs: args.timeoutMs + 5_000 },
      );
    },
  };
}

const systemGrep = "/usr/bin/grep";

const digest = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");

export function createReviewedScriptHost(
  dataDir: string,
  primaryHost: () => Promise<string | null>,
  configured: string,
) {
  async function pin(args: {
    hostId: string;
    automationId: string;
    scriptFile: string;
    inputId: string;
    timeoutMs: number;
  }) {
    if (process.platform !== "darwin" && process.platform !== "linux")
      throw new Error("This host has no confined check runner.");
    const primary = await primaryHost();

    if (
      !primary ||
      primary !== args.hostId ||
      (configured && configured !== primary)
    )
      throw new Error("Select the verified coordinator host for checks.");

    const path = await resolveAutomationScriptPath({
      dataDir,
      automationId: args.automationId,
      scriptFile: args.scriptFile,
    });

    const [script, executable, info] = await Promise.all([
      readFile(path),
      readFile(systemGrep),
      stat(systemGrep),
    ]);

    if (!info.isFile() || info.uid !== 0 || (info.mode & 0o022) !== 0)
      throw new Error("The system check runner is unavailable.");

    return reviewedCheckSchema.parse({
      hostId: primary,
      policy: "fixed-stdin-v1",
      cwd: "/",
      executable: systemGrep,
      executableDigest: digest(executable),
      args: reviewedArguments(
        new TextDecoder("utf-8", { fatal: true }).decode(script),
      ),
      inputId: args.inputId,
      scriptFile: args.scriptFile,
      automationId: args.automationId,
      timeoutMs: Math.min(args.timeoutMs, 10000),
      maxOutputBytes: 4096,
      scriptDigest: digest(script),
    });
  }

  return {
    pin,
    async execute(
      review: ReviewedCheck,
      input: Uint8Array,
      verify: () => void,
    ) {
      const current = await pin(review);

      if (!isDeepStrictEqual(review, current))
        throw new Error("The script or runner changed. Review it again.");
      verify();

      return executeReviewedCheck(current, input);
    },
  };
}

export type ReviewedScriptHost = ReturnType<typeof createReviewedScriptHost>;
