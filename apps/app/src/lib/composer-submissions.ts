import type {
  ComposerDraftSnapshot,
  PluginComposerScope,
} from "@omnyo/plugin-sdk";
import { composerScopeIdentity } from "@/components/plugin/plugin-composer-host";

const recentMentions = new Set<string>();

export function wasMentionSubmitted(
  threadId: string,
  pluginId: string,
  provider: string,
  id: string,
): boolean {
  return recentMentions.has(JSON.stringify([threadId, pluginId, provider, id]));
}

const listeners = new Map<
  string,
  Set<(draft?: ComposerDraftSnapshot) => void>
>();

export function subscribeComposerSubmitted(
  scope: PluginComposerScope,
  listener: (draft?: ComposerDraftSnapshot) => void,
): () => void {
  const key = composerScopeIdentity(scope);
  const entries = listeners.get(key) ?? new Set();
  entries.add(listener);
  listeners.set(key, entries);

  return () => {
    entries.delete(listener);

    if (entries.size === 0) listeners.delete(key);
  };
}

export function notifyComposerSubmitted(
  scope: PluginComposerScope,
  draft?: ComposerDraftSnapshot,
): void {
  if (scope.kind === "thread" && draft) {
    for (const mention of draft.mentions) {
      if (mention.kind !== "plugin") continue;

      const key = JSON.stringify([
        scope.threadId,
        mention.pluginId,
        mention.provider,
        mention.id,
      ]);

      if (key.length > 512) continue;
      recentMentions.delete(key);
      recentMentions.add(key);

      if (recentMentions.size > 2048)
        recentMentions.delete(recentMentions.values().next().value!);
    }
  }

  for (const listener of [
    ...(listeners.get(composerScopeIdentity(scope)) ?? []),
  ]) {
    try {
      listener(draft);
    } catch (error) {
      console.error("Composer submission listener failed", error);
    }
  }
}
