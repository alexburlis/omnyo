import { vi } from "vitest";
import type { PromptDraftAttachment } from "@omnyo/client-core";
import type { PromptTextMention } from "@omnyo/domain";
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
