import { pullTarget } from "./bot-operation-catalog.js";
import type { BotSourceScope } from "@omnyo/plugin-sdk";

export function mentionTarget(scope: BotSourceScope) {
  const config = scope.connector;

  if (
    !config ||
    scope.operation !== "github.events.receive" ||
    config.events.length !== 1 ||
    config.events[0] !== "mention" ||
    config.credentialKey !== "workspace-github" ||
    scope.rule?.id !== "installation-" + config.installationId ||
    config.connectionId !== config.installationId
  )
    return;
  const { objectKind: kind, objectId } = config.details;
  const target = pullTarget(scope.resourceId);
  const repositoryId = Number(scope.resourceId.split(":")[1]);

  if (
    (kind !== "issue" && kind !== "pr") ||
    !objectId ||
    !/^[a-zA-Z0-9_=-]{1,256}$/u.test(objectId) ||
    !target ||
    !Number.isSafeInteger(repositoryId) ||
    !Number.isSafeInteger(target.number)
  )
    return;
  const personal = /^personal:([1-9]\d*)$/u.exec(config.installationId);
  const app = /^app:([1-9]\d*):([1-9]\d*)$/u.exec(config.installationId);

  const identity =
    personal?.[1] && scope.accountId === config.installationId
      ? { mode: "personal" as const, viewerId: personal[1] }
      : app?.[1] &&
          scope.accountId === "app:" + app[1] &&
          Number.isSafeInteger(Number(app[2]))
        ? {
            mode: "app" as const,
            appId: app[1],
            installationId: Number(app[2]),
          }
        : null;

  if (!identity) return;

  return {
    repository: target.repo,
    repositoryId,
    number: target.number,
    kind,
    objectId,
    identity,
  } as const;
}
