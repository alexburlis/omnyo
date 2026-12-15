import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type {
  ExperimentalHostClient,
  ExperimentalPluginRpcHandlerContext as Context,
  PluginApi,
} from "@omnyo/plugin-sdk";
import type { DraftCommand, DraftJob } from "./bot-draft-contract.js";
import { BotDrafts, type DraftAuthority, type DraftGate } from "./bot-draft-publication.js";
import type { discoveryContract, draftSignals } from "./host-contract.js";
import type { GitHubAppAccess } from "./github-app.js";

type Discovery = ExperimentalHostClient<typeof discoveryContract, typeof draftSignals>;

async function personalHandoff(
  host: Discovery,
  hostId: string,
  job: DraftJob,
  gate: DraftGate,
  signal: AbortSignal,
) {
  const nonce = randomUUID();
  const options = { hostId, signal, timeoutMs: 180000 };
  let consumed = false;

  const unsubscribe = host.experimental_onSignal("draftReady", async (event) => {
    if (event.hostId !== hostId || event.payload.nonce !== nonce || consumed) return;
    consumed = true;

    const allow = await gate().then(
      () => true,
      () => false,
    );

    await host.call("confirmBotHandoff", { nonce, allow }, options);
  });

  try {
    return await host.call("personalBotDraft", { nonce, job }, options);
  } finally {
    unsubscribe();
  }
}

export function createDraftHandlers({
  api,
  authority,
  db,
  discovery,
  githubApp,
  selectedConnection,
  isExcludedRepo,
}: {
  api: PluginApi & { experimental_connectorReady?: () => boolean };
  authority?: DraftAuthority | undefined;
  db: Database.Database;
  discovery: Discovery;
  githubApp: GitHubAppAccess;
  selectedConnection: () => Promise<"app" | "personal">;
  isExcludedRepo: (repo: string) => boolean;
}) {
  const ready = () => api.experimental_connectorReady?.() === true;

  const drafts =
    authority &&
    new BotDrafts(db, authority, {
      ready,
      async exportPatch(binding, signal) {
        const { source, baseSha, head, repo } = binding;

        if ("kind" in source || isExcludedRepo(repo)) throw new Error("Repository excluded.");

        return discovery.call(
          "autoSolveExportPatch",
          {
            repository: repo,
            path: source.path,
            branch: source.branch,
            baseSha,
            head,
            allowWorkflowEdits: false,
          },
          { hostId: source.hostId, signal, timeoutMs: 120000 },
        );
      },
      async publish(job, gate, signal) {
        const { identity, repo } = job.kind === "preview" ? job.seed : job.intent;

        const checkRoute = async () => {
          if (isExcludedRepo(repo) || identity.mode !== (await selectedConnection()) || !ready())
            throw new Error("The GitHub connection changed.");
          signal.throwIfAborted();
        };

        await checkRoute();

        if (identity.mode === "app")
          return githubApp.botDraft(
            job,
            async () => {
              await checkRoute();
              await gate();
            },
            signal,
          );
        const { primaryHostId } = await api.sdk.system.config();

        if (!primaryHostId) throw new Error("The personal publisher is unavailable.");

        return personalHandoff(
          discovery,
          primaryHostId,
          job,
          async () => {
            await checkRoute();

            if ((await api.sdk.system.config()).primaryHostId !== primaryHostId)
              throw new Error("The primary host changed.");
            await gate();
          },
          signal,
        );
      },
    });

  return {
    enabled: Boolean(drafts && api.experimental_connectorReady),
    rpc: {
      async draftRequests(target: { repo: string; number: number }, context: Context) {
        if (
          !drafts ||
          isExcludedRepo(target.repo) ||
          !context?.experimental_humanActionContext?.ownerInteractive
        )
          return [];

        return drafts.list(target, context);
      },
      async botDraft(input: DraftCommand, context: Context) {
        if (!drafts || isExcludedRepo(input.repo))
          throw new Error("Draft publication is unavailable.");

        return drafts.run(input, context);
      },
    },
  };
}
