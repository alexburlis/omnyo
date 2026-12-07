import type { ReasoningLevel } from "@omnyo/domain";
import { shortReasoningLevelLabel } from "@/lib/reasoning-labels";
import { splitModelLabelTag } from "./model-picker-menu";

export interface ModelTriggerDisplay {
  longModel: string | null;
  shortModel: string | null;
  longTag: string | null;
  isOrchestrator: boolean;
  shortReasoning: string | null;
}

interface ResolveModelTriggerDisplayArgs {
  modelValue: string;
  modelLabel: string;
  hasSelectedModel: boolean;
  isStreamerPlaceholder: boolean;
  reasoningValue: ReasoningLevel;
  reasoningLabel: string | null;
}

const ORCHESTRATOR_LEGACY_ID = "antigravity-orchestrator";

const ORCHESTRATOR_NATIVE_ID = "gemini-pro-orchestrator";

function isOrchestratorModelValue(modelValue: string): boolean {
  const lowerId = modelValue.trim().toLowerCase();

  return (
    lowerId === ORCHESTRATOR_LEGACY_ID ||
    lowerId === ORCHESTRATOR_NATIVE_ID ||
    lowerId.startsWith(`${ORCHESTRATOR_NATIVE_ID}-`)
  );
}

function shortenModelName(name: string): string {
  const trimmed = name.trim();
  const brandMatch = /^(?:gemini|claude)\s+(.+)$/iu.exec(trimmed);
  const rest = brandMatch?.[1]?.trim();

  if (rest !== undefined && /[a-z]/iu.test(rest)) {
    return rest;
  }

  return trimmed;
}

function collapseToNullIfEqual(
  candidate: string,
  baseline: string | null,
): string | null {
  return candidate === baseline ? null : candidate;
}

function resolveOrchestratorModelDisplay(
  base: string,
  tag: string | null,
): Pick<ModelTriggerDisplay, "longModel" | "shortModel" | "longTag"> {
  if (/^orchestrator$/iu.test(base)) {
    if (tag !== null) {
      const longModel = tag.trim();
      const shortCandidate = shortenModelName(longModel);

      return {
        longModel,
        shortModel: collapseToNullIfEqual(shortCandidate, longModel),
        longTag: null,
      };
    }

    return {
      longModel: null,
      shortModel: null,
      longTag: null,
    };
  }

  if (/\borchestrator\b/iu.test(base)) {
    if (tag !== null) {
      const longModel = tag.trim();
      const shortCandidate = shortenModelName(longModel);

      return {
        longModel,
        shortModel: collapseToNullIfEqual(shortCandidate, longModel),
        longTag: null,
      };
    }

    const stripped = base
      .replace(/\s*\borchestrator\b\s*/giu, " ")
      .replace(/\s+/gu, " ")
      .trim();

    if (stripped.length > 0) {
      const shortCandidate = shortenModelName(stripped);

      return {
        longModel: stripped,
        shortModel: collapseToNullIfEqual(shortCandidate, stripped),
        longTag: null,
      };
    }

    return {
      longModel: null,
      shortModel: null,
      longTag: null,
    };
  }

  const shortCandidate = shortenModelName(base);

  return {
    longModel: base,
    shortModel: collapseToNullIfEqual(shortCandidate, base),
    longTag: tag,
  };
}

export function resolveModelTriggerDisplay({
  modelValue,
  modelLabel,
  hasSelectedModel,
  isStreamerPlaceholder,
  reasoningValue,
  reasoningLabel,
}: ResolveModelTriggerDisplayArgs): ModelTriggerDisplay {
  const shortReasoning =
    reasoningLabel === null
      ? null
      : shortReasoningLevelLabel(reasoningValue, reasoningLabel);

  if (!hasSelectedModel || isStreamerPlaceholder) {
    return {
      longModel: modelLabel,
      shortModel: null,
      longTag: null,
      isOrchestrator: false,
      shortReasoning,
    };
  }

  const isOrchestrator =
    isOrchestratorModelValue(modelValue) ||
    /\borchestrator\b/iu.test(modelLabel);

  const { base: rawBase, tag } = splitModelLabelTag(modelLabel);
  const base = rawBase.trim();

  if (isOrchestrator) {
    return {
      ...resolveOrchestratorModelDisplay(base, tag),
      isOrchestrator: true,
      shortReasoning,
    };
  }

  let shortCandidate: string;

  if (base.toLowerCase() === "auto" && tag !== null) {
    const autoGeminiMatch = /^gemini\s+(.+)$/iu.exec(tag.trim());

    shortCandidate = autoGeminiMatch?.[1]
      ? `Auto ${autoGeminiMatch[1].trim()}`
      : base;
  } else {
    shortCandidate = shortenModelName(base);
  }

  return {
    longModel: base,
    shortModel: collapseToNullIfEqual(shortCandidate, base),
    longTag: tag,
    isOrchestrator: false,
    shortReasoning,
  };
}
