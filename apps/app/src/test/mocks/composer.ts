import { vi } from "vitest";
import {
  emptyPromptDraftState,
  type PromptDraftAttachment,
  type PromptDraftState,
  type ProviderCommandSuggestion,
} from "@omnyo/client-core";
import type {
  PromptMentionCommandTrigger,
  PromptTextMention,
} from "@omnyo/domain";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import type {
  PromptBoxHandle,
  PromptVoiceConfig,
  TypeaheadConfig,
} from "@/components/promptbox/PromptBoxInternal";

export function createVoiceConfigMock(
  overrides: Partial<PromptVoiceConfig> = {},
): PromptVoiceConfig {
  return {
    state: "idle",
    microphoneWarning: null,
    isSupported: true,
    stream: null,
    start: vi.fn(),
    stop: vi.fn(),
    send: vi.fn(),
    cancel: vi.fn(),
    pendingTranscriptions: [],
    canSend: true,
    canPromoteOnSubmit: false,
    ...overrides,
  };
}

export type MockPromptBoxHandle = Partial<PromptBoxHandle>;

export function createPromptDraftMock(storageKey = "omnyo.promptbox.test") {
  return {
    addAttachment: vi.fn(),
    attachments: [] as PromptDraftAttachment[],
    clearIfCurrentMatches: vi.fn(),
    getCurrent: vi.fn(),
    mentions: [] as PromptTextMention[],
    updateAttachments: vi.fn(),
    restoreIfEmpty: vi.fn(),
    restoreFailedDraft: vi.fn(),
    setDraft: vi.fn(),
    setTextAndMentions: vi.fn(),
    storageKey,
    subscribe: vi.fn(() => () => {}),
    text: "",
  };
}

export function createEmptyTypeaheadConfig(): TypeaheadConfig {
  return {
    mention: {
      triggers: ["@"],
      results: {
        kind: "empty",
        groups: [],
        suggestions: [],
      } as TypeaheadConfig["mention"]["results"],
      isLoading: false,
      isRefreshing: false,
      isError: false,
      onQueryChange: vi.fn(),
    },
    command: {
      triggers: [],
      suggestions: [],
      isLoading: false,
      isError: false,
      hasMore: false,
      isLoadingMore: false,
      loadMore: vi.fn(),
      onQueryChange: vi.fn(),
    },
  };
}

export function createComposerHostMock(
  scope: PluginComposerHost["scope"],
  overrides: Partial<PluginComposerHost> = {},
): PluginComposerHost {
  const draft: PromptDraftState = emptyPromptDraftState();

  return {
    scope,
    textEffectKey:
      scope.kind === "thread"
        ? `thread:${scope.threadId}`
        : scope.kind === "queued-message"
          ? `queued-message:${scope.queuedMessageId}`
          : "new-thread",
    getCurrent: () => draft,
    subscribeDraft: () => () => {},
    setDraft: vi.fn(),
    focus: vi.fn(),
    ...overrides,
  };
}

export function createCommandSuggestion(
  name: string,
  overrides: Partial<ProviderCommandSuggestion> = {},
): ProviderCommandSuggestion {
  return {
    kind: "command",
    name,
    source: "command",
    origin: "user",
    description: null,
    argumentHint: null,
    ...overrides,
  };
}

export function createCommandMention(
  name: string,
  {
    start = 0,
    trigger = "/",
    source = "command",
    origin = "user",
  }: {
    start?: number;
    trigger?: PromptMentionCommandTrigger;
    source?: "command" | "skill";
    origin?: "builtin" | "project" | "user";
  } = {},
): PromptTextMention {
  return {
    start,
    end: start + trigger.length + name.length,
    resource: {
      kind: "command",
      trigger,
      name,
      source,
      origin,
      label: name,
      argumentHint: null,
    },
  };
}
