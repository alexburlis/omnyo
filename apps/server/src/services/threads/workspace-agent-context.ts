import { DEFAULT_PATH_LIST_EXCLUDE_NAMES } from "../../routes/route-helpers.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import type { LoggedWorkSessionDeps } from "../../types.js";
import type { HostDaemonOnlineRpcResult } from "@omnyo/host-daemon-contract";
import { callHostRetryableOnlineRpc } from "../hosts/online-rpc.js";
import { createAsyncTtlMemo } from "../lib/async-ttl-memo.js";
import { joinHostPathSegments } from "../lib/host-path.js";
import {
  resolveProjectSkillSourceFromContent,
  type ProjectInjectedSkillSource,
} from "../skills/injected-skills.js";
import {
  sharedSkillNativeRoots,
  toResolvedSharedSkills,
  type ResolvedSharedSkills,
} from "../skills/shared-skills.js";

export interface WorkspaceAgentContext {
  agentInstructions: string | null;
  projectSkillSources: ProjectInjectedSkillSource[];
  sharedSkills: ResolvedSharedSkills;
}

export function workspaceProjectSkillReadPolicy() {
  return {
    limit: 1000,
    maxFileBytes: 10 * 1024 * 1024,
    maxContentBytes: 32 * 1024 * 1024,
    excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
  };
}

const WORKSPACE_AGENT_CONTEXT_CACHE_TTL_MS = 60_000;

const workspaceAgentContextMemos = new WeakMap<
  LoggedWorkSessionDeps["db"],
  ReturnType<typeof newWorkspaceAgentContextMemo>
>();

function newWorkspaceAgentContextMemo() {
  return createAsyncTtlMemo<
    string,
    HostDaemonOnlineRpcResult<"host.read_workspace_agent_context">
  >({
    ttlMs: WORKSPACE_AGENT_CONTEXT_CACHE_TTL_MS,
    maxEntries: 64,
    staleWhileRevalidate: true,
  });
}

export async function readWorkspaceAgentContext(
  deps: LoggedWorkSessionDeps,
  args: {
    hostId: string;
    workspacePath: string;
    includeAgentInstructions: boolean;
  },
): Promise<WorkspaceAgentContext> {
  const sharedSkillRoots = sharedSkillNativeRoots(deps);
  const sessionId = deps.hub.getDaemonSessionIdForHost(args.hostId);

  const load = () =>
    callHostRetryableOnlineRpc(deps, {
      hostId: args.hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.read_workspace_agent_context",
        rootPath: args.workspacePath,
        includeAgentInstructions: args.includeAgentInstructions,
        projectSkillRead: workspaceProjectSkillReadPolicy(),
        sharedSkillRoots,
      },
    });

  let result: Awaited<ReturnType<typeof load>>;

  if (sessionId !== null) {
    let memo = workspaceAgentContextMemos.get(deps.db);

    if (memo === undefined) {
      memo = newWorkspaceAgentContextMemo();
      workspaceAgentContextMemos.set(deps.db, memo);
    }

    const cacheKey = JSON.stringify([
      args.hostId,
      sessionId,
      args.workspacePath,
      args.includeAgentInstructions,
      sharedSkillRoots,
    ]);

    result = await memo.run(cacheKey, load);
  } else {
    result = await load();
  }

  const skillsRootPath = joinHostPathSegments(
    args.workspacePath,
    ".omnyo",
    "skills",
  );

  if (result.projectSkillsTruncated) {
    deps.logger.warn(
      { skillsRootPath, limit: result.projectSkills.length },
      "Project skill enumeration reached the skill count limit",
    );
  }

  const projectSkillSources: ProjectInjectedSkillSource[] = [];

  for (const skill of result.projectSkills) {
    const candidatePath = joinHostPathSegments(
      skillsRootPath,
      skill.directoryName,
    );

    if (skill.kind !== "file") {
      deps.logger.warn(
        {
          candidatePath,
          reason:
            skill.kind === "oversized"
              ? `SKILL.md is ${skill.sizeBytes} bytes, over the project skill size limit`
              : "SKILL.md exceeds the remaining project skill encoded-content budget",
          sourceType: "project",
        },
        "Skipping invalid injected skill",
      );
      continue;
    }

    const source = resolveProjectSkillSourceFromContent(deps.logger, {
      candidatePath,
      content: skill.content,
      directoryName: skill.directoryName,
    });

    if (source) {
      projectSkillSources.push(source);
    }
  }

  return {
    agentInstructions: result.agentInstructions,
    projectSkillSources,
    sharedSkills: toResolvedSharedSkills(deps, result.sharedSkills),
  };
}
