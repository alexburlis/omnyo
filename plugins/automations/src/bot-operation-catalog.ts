import { connectorOperation } from "./bot-connector-catalog.js";

const github = { pluginId: "workspace-github", minimum: "0.2.3" };

export function draftOperation(value: string) {
  return Object.hasOwn(draftOperations, value);
}

export const draftOperations = {
  "github.branch.push": {
    ...github,
    label: "Push a new reviewed GitHub branch",
  },
  "github.draft.open": { ...github, label: "Open a reviewed draft PR" },
};

export const botOperations = {
  "github.checks.read": { ...github, label: "Read GitHub checks" },
  "github.reviews.read": { ...github, label: "Read private review comments" },
  "github.diff.read": { ...github, label: "Read GitHub changes" },
  "github.logs.read": { ...github, label: "Read GitHub logs" },
  "sentry.issues.summary": {
    pluginId: "sentry",
    minimum: "0.3.10",
    label: "Read Sentry issue summaries",
  },
  "schedule.input": {
    pluginId: "automations",
    minimum: "0.1.0",
    label: "Check one message on a schedule",
  },
  "private.ask": {
    pluginId: "automations",
    minimum: "0.1.0",
    label: "Use private Ask",
  },
  "memory.read": { pluginId: "memory", minimum: "0.2.0", label: "Read Memory" },
};

export function mapping(operation: string) {
  if (Object.hasOwn(draftOperations, operation))
    return draftOperations[operation as keyof typeof draftOperations];

  return Object.hasOwn(botOperations, operation)
    ? botOperations[operation as keyof typeof botOperations]
    : connectorOperation(operation);
}

export function watchTarget(scope: {
  unattended: boolean;
  operation: string;
  audience: string;
  resourceId: string;
}) {
  if (
    !scope.unattended ||
    scope.operation !== "github.checks.read" ||
    scope.audience !== "private"
  )
    return;

  return pullTarget(scope.resourceId);
}

export function pullTarget(resourceId: string) {
  const match =
    /^github:[1-9]\d*:([a-z0-9][a-z0-9-]{0,38}\/[\w.][\w.-]{0,99})#([1-9]\d*)$/iu.exec(
      resourceId,
    );

  if (!match) return;

  return { repo: match[1]!.toLowerCase(), number: Number(match[2]) };
}
