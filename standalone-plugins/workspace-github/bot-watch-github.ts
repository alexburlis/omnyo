import { z } from "zod";
import type { GitHubAppAccess } from "./github-app.js";
import type { Connect } from "./bot-watch-access.js";
import { WatchHold } from "./bot-checks.js";

interface Dependencies {
  app: GitHubAppAccess;
  mode: () => Promise<"app" | "personal">;
  primary: () => Promise<string | null>;
  personal: (hostId: string, args: string[], signal: AbortSignal) => Promise<string>;
  attached: (
    projectId: string,
    repo: string,
    hostId: string,
    signal: AbortSignal,
  ) => Promise<boolean>;
  retryAt: (repo: string) => number | undefined;
}

const account = z.object({ id: z.int().positive(), login: z.string().min(1) });

const repository = z.object({
  id: z.int().positive(),
  owner: z.object({ id: z.int().positive() }),
  full_name: z.string(),
});

export function githubWatchConnection(deps: Dependencies): Connect {
  return async (scope, target, signal) => {
    const { repo } = target;
    const until = deps.retryAt(repo);

    if (until && until > Date.now()) throw new WatchHold("Repository refresh paused.", until);

    const [attached, mode] = await Promise.all([
      deps.attached(scope.projectId, repo, scope.hostId, signal),
      deps.mode(),
    ]);

    const primary = mode === "personal" ? await deps.primary() : scope.hostId;

    if (
      !attached ||
      !primary ||
      primary !== scope.hostId ||
      !scope.accountId.startsWith(mode + ":")
    )
      throw new WatchHold("Check the project, host and selected GitHub account.");

    async function personal(path: string) {
      try {
        return z.json().parse(JSON.parse(await deps.personal(scope.hostId, ["api", path], signal)));
      } catch (error) {
        if (error instanceof Error && /rate limit/i.test(error.message))
          throw new WatchHold("GitHub rate limit reached.", Date.now() + 3_600_000);

        if (
          error instanceof Error &&
          /authentication|permission|cannot access/i.test(error.message)
        )
          throw new WatchHold("Check your GitHub sign-in and repository permissions.");
        throw error;
      }
    }

    async function personalReader() {
      const user = account.parse(await personal("user"));

      return {
        accountId: `personal:${user.id}`,
        accountLabel: user.login,
        get: async (path: string) => personal(path ? `repos/${repo}/${path}` : `repos/${repo}`),
      };
    }

    const reader =
      mode === "app" ? await deps.app.checkReader(repo, signal) : await personalReader();

    if (
      scope.operation === "github.events.receive" &&
      scope.connector &&
      scope.connector.installationId !==
        (mode === "app" && "installationId" in reader && reader.installationId
          ? reader.accountId + ":" + reader.installationId
          : reader.accountId)
    )
      throw new WatchHold("Review the connected GitHub installation.");

    if (reader.accountId !== scope.accountId)
      throw new WatchHold("Review the connected GitHub account.");
    const meta = repository.parse(await reader.get(""));

    if (
      meta.id !== target.repositoryId ||
      meta.full_name.toLowerCase() !== repo.toLowerCase() ||
      String(meta.owner.id) !== scope.organizationId
    )
      throw new WatchHold("The repository identity changed. Review access in Bots.");

    const installation =
      mode === "app" && "installationId" in reader ? reader.installationId : undefined;

    return {
      ...reader,
      organizationId: String(meta.owner.id),
      connectionRevision:
        `${reader.accountId}:${meta.owner.id}:${meta.id}:${primary}` +
        (installation ? ":" + installation : ""),
      ...(scope.operation === "github.reviews.read" && {
        async review(args: string[], abort: AbortSignal) {
          abort.throwIfAborted();

          const response =
            mode === "app"
              ? await deps.app.readGh(args, "private-review", abort, reader.accountId)
              : await deps.personal(scope.hostId, args, abort);

          abort.throwIfAborted();

          if (
            mode !== (await deps.mode()) ||
            (mode === "personal" &&
              ((await deps.primary()) !== scope.hostId ||
                (await personalReader()).accountId !== reader.accountId))
          )
            throw new WatchHold("Review the connected GitHub account.");

          return response;
        },
      }),
      async get(path) {
        signal.throwIfAborted();
        const result = await reader.get(path);

        if (path.startsWith("pulls/")) {
          const [liveMode, host] = await Promise.all([
            deps.mode(),
            mode === "personal" ? deps.primary() : scope.hostId,
          ]);

          if (
            liveMode !== mode ||
            host !== scope.hostId ||
            (liveMode === "personal" && (await personalReader()).accountId !== reader.accountId)
          )
            throw new WatchHold("The GitHub connection changed. Review access in Bots.");
        }

        return result;
      },
    };
  };
}
