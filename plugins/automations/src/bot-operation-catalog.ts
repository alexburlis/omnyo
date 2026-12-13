const github = { pluginId: "workspace-github", minimum: "0.2.3" };

export const botOperations = {
  "github.checks.read": { ...github, label: "Read GitHub checks" },
  "github.diff.read": { ...github, label: "Read GitHub changes" },
  "github.logs.read": { ...github, label: "Read GitHub logs" },
  "sentry.issues.summary": {
    pluginId: "sentry",
    minimum: "0.3.10",
    label: "Read Sentry issue summaries",
  },
  "private.ask": {
    pluginId: "automations",
    minimum: "0.1.0",
    label: "Use private Ask",
  },
  "memory.read": { pluginId: "memory", minimum: "0.2.0", label: "Read Memory" },
};

export function mapping(operation: string) {
  return Object.hasOwn(botOperations, operation)
    ? botOperations[operation as keyof typeof botOperations]
    : null;
}
