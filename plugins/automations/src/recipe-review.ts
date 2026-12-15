import type { PluginApi } from "@omnyo/plugin-sdk";
import type { createBotAccess } from "./bot-access.js";
import type { Check } from "./bot-suggestion-sources.js";
import { digest, type RecipeRequest } from "./recipe-service.js";
import type { Evidence } from "./recipe-source.js";

type Access = Pick<ReturnType<typeof createBotAccess>, "reviewAccess">;

type Selected = { check: Check; subject: string; link: string };

export function reviewInput(
  api: PluginApi,
  access: Access,
  request: RecipeRequest,
  selected: () => Selected | undefined,
) {
  const { scope } = request;

  if (![116, 119].includes(request.recipeId) || scope.audience !== "private")
    return null;

  function current() {
    const item = selected();

    if (!item) return;
    const { check } = item;

    const watch = api.experimental_investigations
      ?.watches?.(scope.ownerId)
      .find((w) => w.watchId === check.watchId);

    if (
      !watch?.ready ||
      !watch.complete ||
      watch.epoch !== check.epoch ||
      watch.head !== check.head ||
      watch.target.number !== check.prNumber ||
      watch.target.repo !== check.repo ||
      watch.target.repositoryId !== check.repositoryId ||
      !watch.checks.some((c) => c.revision === check.revision)
    )
      return;
    const s = watch.scope;

    if (
      s.principalId !== scope.ownerId ||
      s.workspaceId !== scope.workspaceId ||
      s.projectId !== scope.projectId ||
      s.assignmentId !== scope.assignmentId ||
      s.generation !== scope.generation ||
      s.assignmentRevision !== scope.assignmentRevision ||
      s.profileId !== scope.profileId ||
      s.audience !== scope.audience ||
      s.operation !== "github.checks.read"
    )
      return;
    const permission = access.reviewAccess(s, watch.connectionRevision);

    if (
      !permission ||
      !watch.streams.length ||
      watch.streams.length > 500 ||
      !watch.streams.some(
        (stream) => stream.latest?.revision === check.revision,
      )
    )
      return null;
    const checks: Evidence[] = [];

    for (const { key, name, provider, latest } of watch.streams) {
      if (!latest) return null;
      const { pending, conclusion, attempt, revision, completedAt } = latest;

      const status = pending
        ? "pending"
        : conclusion === "success"
          ? "passed"
          : ["failure", "timed_out", "error"].includes(conclusion)
            ? "failed"
            : "unknown";

      checks.push({
        source: "github.checks.read",
        projectId: scope.projectId,
        assignmentId: scope.assignmentId,
        generation: scope.generation,
        id: digest([item.subject, provider, key, revision]),
        revision,
        subject: item.subject,
        head: check.head,
        name,
        attempt,
        status,
        at: completedAt ?? watch.observedAt ?? check.changedAt,
        link: item.link,
        detail: provider + " · " + conclusion,
      });
    }

    return {
      item,
      checks,
      permission,
      connection: watch.connectionRevision,
      grant: digest([
        item.subject,
        checks,
        watch.grantId,
        watch.grantRevision,
        watch.connectionRevision,
        permission.id,
        permission.revision,
        permission.registration,
      ]),
    };
  }

  const initial = current();

  if (!initial) return null;
  const { grant, item, permission, connection } = initial;

  function recheck() {
    const live = current();

    if (live?.grant !== grant || live.permission.read !== permission.read)
      throw new Error("Review access or the selected pull request changed.");
  }

  return {
    grant,
    checks: initial.checks,
    async read() {
      recheck();
      const { watchId, head, epoch, revision } = item.check;

      const diff = await permission.read(
        permission.scope,
        connection,
        { watchId, head, epoch, revision },
        recheck,
      );

      recheck();

      const rows: Evidence[] = diff.files.map(({ file, line }) => ({
        source: "github.diff.read",
        projectId: scope.projectId,
        assignmentId: scope.assignmentId,
        generation: scope.generation,
        id: digest([item.subject, file]),
        revision: diff.revision,
        subject: item.subject,
        head,
        file,
        at: item.check.changedAt,
        link: item.link,
        line,
        finding: line === null ? null : "Unresolved merge markers",
        excerpt:
          line === null
            ? "No line finding"
            : "The added lines include opening, separator and closing markers.",
      }));

      return {
        source: "github.diff.read",
        scope,
        grant,
        rows,
        omitted: [
          "Only newly added merge markers were checked. Other changes need manual review.",
        ],
      };
    },
  };
}
