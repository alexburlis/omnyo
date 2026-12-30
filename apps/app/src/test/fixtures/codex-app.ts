export const [loadCodexApp] = Object.values(
  import.meta.glob<{ default: unknown }>(
    "../../../../../plugins/provider-codex/app.tsx",
  ),
);
