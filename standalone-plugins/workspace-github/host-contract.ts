import { experimental_investigationHostContract } from "@omnyo/plugin-sdk/host";
import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { branchListArgs } from "./git-retention.js";
import { draftJob, draftReply, patchSchema } from "./bot-draft-contract.js";

function allowedGhArgs(args: string[]): boolean {
  const branches =
    /^repos\/([a-z\d][a-z\d-]{0,38}\/(?!\.{1,2}\/)[\w.][\w.-]{0,99})\/branches\?per_page=100$/iu.exec(
      args[1] ?? "",
    );

  if (branches) {
    const expected = branchListArgs(branches[1]);

    return args.length === expected.length && expected.every((value, i) => args[i] === value);
  }

  if (
    args[0] === "pr" &&
    (args[1] === "ready" ||
      (args[1] === "edit" && ["--add-reviewer", "--remove-reviewer"].includes(args[5])))
  ) {
    if (
      !/^[1-9]\d*$/.test(args[2] ?? "") ||
      args[3] !== "-R" ||
      !/^[\w.-]+\/[\w.-]+$/.test(args[4] ?? "")
    )
      return false;

    return args[1] === "ready"
      ? args.length === 5 || (args.length === 6 && args[5] === "--undo")
      : args.length === 7 && /^[a-z\d][a-z\d-]{0,38}$/i.test(args[6]);
  }

  if (args[0] === "api" && args[1] === "--method" && args[2] === "POST") {
    if (
      /^repos\/[\w.-]+\/[\w.-]+\/pulls\/[1-9]\d*\/comments\/[1-9]\d*\/replies$/.test(args[3] ?? "")
    )
      return args.length === 6 && args[4] === "-f" && args[5].startsWith("body=");

    if (
      !/^repos\/[\w.-]+\/[\w.-]+\/pulls\/[1-9]\d*\/reviews$/.test(args[3] ?? "") ||
      args[4] !== "-f" ||
      !/^commit_id=[a-f0-9]{40}$/.test(args[5] ?? "") ||
      args[6] !== "-f" ||
      !/^event=(APPROVE|REQUEST_CHANGES|COMMENT)$/.test(args[7] ?? "")
    )
      return false;

    return (
      (args.length === 8 && args[7] === "event=APPROVE") ||
      (args.length === 10 && args[8] === "-f" && args[9].startsWith("body=")) ||
      (args.length === 16 &&
        args[7] === "event=COMMENT" &&
        args[8] === "-f" &&
        args[9].startsWith("comments[][path]=") &&
        args[10] === "-F" &&
        /^comments\[\]\[line\]=[1-9]\d*$/.test(args[11]) &&
        args[12] === "-f" &&
        /^comments\[\]\[side\]=(LEFT|RIGHT)$/.test(args[13]) &&
        args[14] === "-f" &&
        args[15].startsWith("comments[][body]="))
    );
  }

  if (args[0] === "api" && args[1] === "--method") {
    if (args[2] === "PATCH") {
      return args.length === 4 && /^notifications\/threads\/\d+$/.test(args[3] ?? "");
    }

    return (
      args.length === 8 &&
      args[2] === "PUT" &&
      /^repos\/[\w.-]+\/[\w.-]+\/pulls\/\d+\/merge$/.test(args[3]) &&
      args[4] === "-f" &&
      /^sha=[a-f0-9]{40}$/.test(args[5]) &&
      args[6] === "-f" &&
      /^merge_method=(merge|squash|rebase)$/.test(args[7])
    );
  }

  if (args[0] === "api" && args[1] === "graphql" && args[2] === "--include") {
    return (
      args.length === 5 &&
      args[3] === "-f" &&
      args[4].startsWith("query=query GitHubMentions {") &&
      !/\bmutation\b/iu.test(args[4])
    );
  }

  if (args[0] === "api") {
    let endpoint: string | undefined;

    for (let index = 1; index < args.length; index++) {
      const arg = args[index];

      if (arg === "--paginate" || arg === "--slurp") continue;

      if (arg === "--hostname") {
        if (args[++index] !== "github.com") return false;
        continue;
      }

      if (arg === "-f") {
        if (!args[++index]?.includes("=")) return false;
        continue;
      }

      if (arg.startsWith("-") || endpoint !== undefined) return false;
      endpoint = arg;
    }

    return (
      endpoint === "user" ||
      (args.length === 2 &&
        /^repos\/[\w.-]+\/[\w.-]+\/compare\/[a-f0-9]{40}\.\.\.[a-f0-9]{40}\?per_page=1$/.test(
          endpoint ?? "",
        )) ||
      endpoint === "graphql" ||
      (args.length === 2 &&
        /^repos\/[\w.-]+\/[\w.-]+\/check-runs\/[1-9]\d*\/annotations\?per_page=100$/.test(
          endpoint ?? "",
        )) ||
      /^notifications(?:\?[^\s]*)?$/.test(endpoint ?? "") ||
      (args.length === 2 &&
        /^repos\/[\w.-]+\/[\w.-]+\/commits\/[a-f0-9]{40}\/(?:check-runs\?filter=latest&per_page=100|statuses\?per_page=100)$/.test(
          endpoint ?? "",
        )) ||
      /^repos\/[\w.-]+\/[\w.-]+(?:\?[^\s]*)?$/.test(endpoint ?? "") ||
      /^repos\/[\w.-]+\/[\w.-]+\/(?:assignees|labels|actions\/runs(?:\/\d+(?:\/jobs)?)?|issues\/\d+(?:\/comments)?|issues\/comments\/\d+|pulls(?:\/\d+(?:\/(?:comments|files))?)?)(?:\?[^\s]*)?$/.test(
        endpoint ?? "",
      )
    );
  }

  if (
    (args[0] !== "issue" && args[0] !== "pr") ||
    !["view", "comment", "create", "close", "reopen", "edit"].includes(args[1])
  )
    return false;
  let repository = false;
  let number = false;

  for (let index = 2; index < args.length; index++) {
    const arg = args[index];

    if (arg === "-R") {
      if (repository || !/^[\w.-]+\/[\w.-]+$/.test(args[++index] ?? "")) return false;
      repository = true;
    } else if (
      [
        "--json",
        "--body",
        "--title",
        "--add-assignee",
        "--remove-assignee",
        "--add-label",
        "--remove-label",
      ].includes(arg)
    ) {
      if (args[++index] === undefined) return false;
    } else {
      if (number || !/^\d+$/.test(arg)) return false;
      number = true;
    }
  }

  return repository && (args[1] === "create" ? !number : number);
}

export const draftSignals = { draftReady: { payload: z.strictObject({ nonce: z.uuid() }) } };

export const discoveryContract = defineRpcContract({
  ...experimental_investigationHostContract,
  personalBotDraft: {
    input: z.strictObject({ nonce: z.uuid(), job: draftJob }),
    output: draftReply,
  },
  confirmBotHandoff: {
    input: z.strictObject({ nonce: z.uuid(), allow: z.boolean() }),
    output: z.null(),
  },
  authStatus: {
    input: z.null(),
    output: z
      .object({
        state: z.enum(["ready", "needs_configuration", "unavailable"]),
        error: z.string().nullable(),
      })
      .strict(),
  },
  gh: {
    input: z
      .object({
        args: z.array(z.string()).min(1).refine(allowedGhArgs, "Unsupported GitHub capability"),
        timeoutMs: z.number().int().min(1).max(120_000),
      })
      .strict(),
    output: z.object({ stdout: z.string() }).strict(),
  },
  discover: {
    input: z.object({ roots: z.array(z.string().min(1)).max(100) }).strict(),
    output: z
      .object({
        repos: z.array(z.object({ repo: z.string(), path: z.string() }).strict()),
        problems: z.array(z.string()),
      })
      .strict(),
  },
  autoSolveWorktreePath: {
    input: z.object({ pathKey: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) }).strict(),
    output: z.object({ path: z.string() }).strict(),
  },
  prepareInvestigationHead: {
    input: z.strictObject({
      sourcePath: z.string().min(1),
      path: z.string().min(1),
      identity: z.string().min(1),
      placementId: z.string().min(1),
      repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
      head: z.string().regex(/^[a-f0-9]{40}$/),
      setup: z.array(z.never()).max(0),
    }),
    output: z.strictObject({
      path: z.string(),
      head: z.string(),
      identity: z.string(),
      placementId: z.string(),
    }),
  },
  autoSolvePrepareWorktree: {
    input: z
      .object({
        sourcePath: z.string().min(1),
        worktreePath: z.string().min(1),
        branch: z.string().min(1),
        baseBranch: z.string(),
        expectedRepository: z.string().min(1),
        expectedBaseSha: z
          .string()
          .regex(/^[a-f0-9]{40}$/)
          .optional(),
      })
      .strict(),
    output: z
      .object({
        path: z.string(),
        branch: z.string(),
        baseBranch: z.string(),
        baseSha: z.string().regex(/^[a-f0-9]{40}$/),
      })
      .strict(),
  },
  autoSolvePublishPr: {
    input: z
      .object({
        path: z.string().min(1),
        repository: z.string().min(1),
        baseSha: z.string().regex(/^[a-f0-9]{40}$/),
        head: z.string().regex(/^[a-f0-9]{40}$/),
        branch: z.string().min(1),
        baseBranch: z.string().min(1),
        runId: z.string().min(1),
        title: z.string().min(1),
        body: z.string().min(1),
        draft: z.boolean(),
        allowWorkflowEdits: z.boolean(),
      })
      .strict(),
    output: z
      .object({
        url: z.string(),
        number: z.number().int().positive(),
        head: z.string(),
        branch: z.string(),
        baseBranch: z.string(),
        draft: z.boolean(),
      })
      .strict(),
  },
  autoSolveExportPatch: {
    input: z
      .object({
        path: z.string().min(1),
        repository: z.string().min(1),
        baseSha: z.string().regex(/^[a-f0-9]{40}$/),
        head: z.string().regex(/^[a-f0-9]{40}$/),
        branch: z.string().min(1),
        allowWorkflowEdits: z.boolean(),
      })
      .strict(),
    output: patchSchema,
  },
  autoSolveMergePr: {
    input: z
      .object({
        runId: z.string().min(1),
        path: z.string().min(1),
        repository: z.string().min(1),
        prNumber: z.number().int().positive(),
        head: z.string().regex(/^[a-f0-9]{40}$/),
        branch: z.string().min(1),
        baseBranch: z.string().min(1),
        mergeMethod: z.enum(["squash", "merge", "rebase"]),
      })
      .strict(),
    output: z
      .object({
        status: z.enum(["merged", "pending", "checks-failed", "blocked"]),
        head: z.string(),
        mergeCommit: z.string().nullable(),
        prUrl: z.string(),
        reason: z.string().nullable(),
      })
      .strict(),
  },
  autoSolveCleanupWorktree: {
    input: z
      .object({
        sourcePath: z.string().min(1),
        path: z.string().min(1),
        branch: z.string().min(1),
        runId: z.string().regex(/^(?:ghas|ghrun)_[A-Za-z0-9_-]+$/u),
        baseSha: z.string().regex(/^[a-f0-9]{40}$/u),
        protectedPaths: z.array(z.string().min(1)).max(5000),
      })
      .strict(),
    output: z.object({ removed: z.literal(true), preservedSha: z.string().nullable() }).strict(),
  },
});
