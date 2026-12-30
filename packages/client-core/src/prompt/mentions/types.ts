import type {
  ProviderCommand,
  ProviderCommandOrigin,
  ProviderCommandSource,
} from "@omnyo/server-contract";
import type { PromptMentionCommandTrigger } from "@omnyo/domain";
import type { PluginMentionTrigger } from "@omnyo/domain/plugin-mention-triggers";
import type { OrderedMentionSuggestions } from "./mention-candidates.js";

export {
  filterCommandSuggestions,
  matchedCommandAuthor,
  orderCommandSuggestions,
} from "./command-search.js";

type PromptPathMentionSource = "workspace" | "thread-storage";

type PromptPathMentionEntryKind = "file" | "directory";

export const threadMentionRelationValues = [
  "parent",
  "child",
  "same-parent",
  "same-environment",
] as const;

export type ThreadMentionRelation =
  (typeof threadMentionRelationValues)[number];

export type PromptMentionSuggestion =
  | {
      kind: "path";
      source: PromptPathMentionSource;
      entryKind: PromptPathMentionEntryKind;
      path: string;
      name: string;
      replacement: string;
    }
  | {
      kind: "thread";
      path: string;
      replacement: string;
      projectId: string;
      projectName?: string;
      threadId: string;
      title?: string;
      relation: ThreadMentionRelation | null;
    }
  | {
      kind: "project";
      path: string;
      replacement: string;
      projectId: string;
      name: string;
    }
  | {
      kind: "section";
      path: string;
      replacement: string;
      sectionId: string;
      name: string;
    }
  | {
      kind: "attachment";
      path: string;
      name: string;
      replacement: string;
    }
  | {
      kind: "plugin";
      pluginId: string;
      providerId: string;
      itemId: string;
      providerLabel: string;
      title: string;
      subtitle: string | null;
      icon: string | null;
      replacement: string;
    };

export interface ProviderCommandSuggestion {
  equivalent?: boolean;
  skillChoices?: ProviderCommand["skillChoices"];
  skillSelection?: Extract<
    import("@omnyo/domain").PromptMentionResource,
    { kind: "command" }
  >["skillSelection"];
  kind: "command";
  name: string;
  source: ProviderCommandSource;
  origin: ProviderCommandOrigin;
  description: string | null;
  argumentHint: string | null;
  pluginId?: string;
  authors?: readonly string[];
  installedAt?: number;
}

export function toProviderCommandSuggestion(
  command: ProviderCommand,
): ProviderCommandSuggestion {
  return {
    kind: "command",
    ...(command.skillChoices ? { skillChoices: command.skillChoices } : {}),
    name: command.name,
    source: command.source,
    origin: command.origin,
    description: command.description,
    argumentHint: command.argumentHint,
    ...(command.pluginId !== undefined ? { pluginId: command.pluginId } : {}),
    ...(command.authors !== undefined && command.authors.length > 0
      ? { authors: command.authors }
      : {}),
    ...(command.installedAt !== undefined
      ? { installedAt: command.installedAt }
      : {}),
  };
}

export type TypeaheadTrigger =
  | { char: PluginMentionTrigger; kind: "mention" }
  | { char: PromptMentionCommandTrigger; kind: "command" };

export type ActiveTrigger =
  | {
      char: PluginMentionTrigger;
      kind: "mention";
      query: string;
      from: number;
      to: number;
    }
  | {
      char: PromptMentionCommandTrigger;
      kind: "command";
      query: string;
      from: number;
      to: number;
    };

export type MentionMenuState =
  | { kind: "hint" }
  | { kind: "loading" }
  | { kind: "error" }
  | {
      kind: "results";
      results: OrderedMentionSuggestions;
      refreshing: boolean;
    };

export type CommandMenuState =
  | { kind: "loading" }
  | { kind: "error" }
  | {
      kind: "results";
      suggestions: readonly ProviderCommandSuggestion[];
      isUpdating?: boolean;
    };

export type TypeaheadMenuState =
  | { trigger: "mention"; state: MentionMenuState }
  | { trigger: "command"; state: CommandMenuState };
