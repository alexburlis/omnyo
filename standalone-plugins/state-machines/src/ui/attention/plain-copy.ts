import { z } from "zod";
import {
  GITHUB_AUTO_SOLVE_CONFIG_META,
  GITHUB_WATCHER_CONFIG_META,
} from "../../../templates/github-auto-solve.js";
import { SENTRY_AUTO_SOLVE_CONFIG_META } from "../../../templates/sentry-auto-solve.js";
import { jsonValueSchema } from "../../contracts/definition.js";
import type {
  AttentionDecision,
  AttentionKind,
  ContextSchema,
  DraftState,
  JsonObject,
  JsonValue,
  StateDefinition,
} from "../data/contract.js";

const CONFIG_META_MAP = new Map<
  string,
  { label: string; hint: string; options?: Record<string, string> }
>(
  Object.entries({
    ...GITHUB_WATCHER_CONFIG_META,
    ...GITHUB_AUTO_SOLVE_CONFIG_META,
    ...SENTRY_AUTO_SOLVE_CONFIG_META,
  }),
);

export interface FailureExplanation {
  headline: string;
  summary: string;
  nextStep: string | null;
  technicalDetail: string | null;
}

function cleanText(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim();
}

function detailIfDistinct(raw: string, summary: string): string | null {
  if (raw.length === 0 || raw === summary) return null;

  return raw;
}

export function explainFailureText(
  raw: string | null | undefined,
  context: { kind?: string; outcome?: string; stateTitle?: string } = {},
): FailureExplanation {
  const cleaned = cleanText(raw);
  const uncertain = context.kind === "uncertain" || context.outcome === "uncertain";

  if (/CAPABILITY_UNAVAILABLE/i.test(cleaned)) {
    const modelIssue = /model|reasoning/i.test(cleaned);

    const headline = modelIssue
      ? "Selected AI model isn't available"
      : "Required capability isn't available";

    const summary = modelIssue
      ? "This step couldn't launch with its configured model or reasoning level."
      : "This step couldn't launch because a required provider or capability is unavailable.";

    const nextStep = uncertain
      ? "Click Check outcome to clear the lock, or switch to a version using an available model."
      : "Choose an available model in Edit draft and publish a new version.";

    return {
      headline,
      summary,
      nextStep,
      technicalDetail: detailIfDistinct(cleaned, summary),
    };
  }

  if (/not authenticated with .*hardware keys?/i.test(cleaned)) {
    const summary =
      "Codex blocked this step because the session isn't authenticated with an authorized hardware key.";

    return {
      headline: "Provider needs hardware-key sign-in",
      summary,
      nextStep: "Re-authenticate your Codex session with your hardware key, then retry or dismiss.",
      technicalDetail: detailIfDistinct(cleaned, summary),
    };
  }

  if (/flagged for possible cybersecurity risk/i.test(cleaned)) {
    const summary = "The provider refused this step's content under its cybersecurity filter.";

    return {
      headline: "Blocked by provider safety filter",
      summary,
      nextStep: "Inspect the step chat to see what triggered the filter, or dismiss to skip.",
      technicalDetail: detailIfDistinct(cleaned, summary),
    };
  }

  if (/hit your usage limit|usage limit reached/i.test(cleaned)) {
    const resetMatch = /try again at\s+([^.]+)/i.exec(cleaned);
    const resetAt = resetMatch?.[1]?.replace(/\s+/g, " ").trim() ?? "";

    const summary = resetAt
      ? `The provider quota limit was reached. It resets at ${resetAt}.`
      : "The provider quota limit was reached for this step.";

    return {
      headline: "Provider usage limit reached",
      summary,
      nextStep:
        "Wait for the quota window to reset (or switch models in Edit draft), then retry or dismiss.",
      technicalDetail: detailIfDistinct(cleaned, summary),
    };
  }

  if (context.outcome === "timed-out" || /\btimed out\b/i.test(cleaned)) {
    const summary = "This step didn't finish before its time limit.";

    return {
      headline: "Step timed out",
      summary,
      nextStep: "Open the step chat to see where it stalled, then retry or dismiss.",
      technicalDetail: detailIfDistinct(cleaned, summary),
    };
  }

  if (uncertain && cleaned.length === 0) {
    return {
      headline: "Couldn't confirm whether this step ran",
      summary:
        "Omnyo paused this run so it doesn't duplicate work. Check outcome verifies whether a worker started and clears the lock if none ran.",
      nextStep: null,
      technicalDetail: null,
    };
  }

  if (uncertain) {
    const nextStep =
      "Check outcome verifies whether a worker started and clears the lock if none ran.";

    return {
      headline: "Couldn't confirm whether this step ran",
      summary: cleaned,
      nextStep,
      technicalDetail: null,
    };
  }

  if (cleaned.length > 0) {
    return {
      headline: context.stateTitle ? `${context.stateTitle} stopped` : "Step stopped",
      summary: cleaned,
      nextStep: null,
      technicalDetail: null,
    };
  }

  return {
    headline: context.stateTitle ? `${context.stateTitle} stopped` : "Step stopped",
    summary: "This step ended without a detailed error message.",
    nextStep: "Open the step chat or activity log for more details.",
    technicalDetail: null,
  };
}

export function decisionHint(
  decision: Pick<AttentionDecision, "name" | "targetTitle">,
  kind?: AttentionKind,
): string | null {
  if (decision.name === "reconcile" || kind === "uncertain") {
    return "Verifies whether a worker started and clears the lock if none ran.";
  }

  if (decision.targetTitle !== null && decision.targetTitle.length > 0) {
    return `Moves to ${decision.targetTitle}`;
  }

  return null;
}

export function delegatedExternalWriteOwner(
  state: StateDefinition | DraftState,
): "sentry" | "github" | null {
  if (state.kind !== "command") return null;

  const [a, b, c] = state.action.argv;

  if (a === undefined || !("literal" in a) || a.literal !== "omnyo") return null;

  if (b === undefined || !("literal" in b)) return null;

  if (c === undefined || !("literal" in c)) return null;

  if (b.literal === "sentry" && (c.literal === "auto-solve" || c.literal === "workflow-step")) {
    return "sentry";
  }

  if (b.literal === "workspace-github" && c.literal === "auto-solve") {
    return "github";
  }

  return null;
}

export function parseDisplayJson(display: string): JsonValue | undefined {
  try {
    return jsonValueSchema.parse(JSON.parse(display));
  } catch {
    return undefined;
  }
}

export function formatConfigValue(key: string, value: JsonValue | undefined): string {
  const meta = CONFIG_META_MAP.get(key);
  const boolParsed = z.boolean().safeParse(value);

  if (boolParsed.success) return boolParsed.data ? "Enabled" : "Disabled";

  const strParsed = z.string().safeParse(value);

  if (strParsed.success) {
    if (strParsed.data.length === 0) return "Default";

    return meta?.options?.[strParsed.data] ?? strParsed.data;
  }

  const numParsed = z.number().safeParse(value);

  if (numParsed.success) return String(numParsed.data);

  if (value === null || value === undefined) return "Not set";

  return JSON.stringify(value);
}

export function formatPlainValue(value: JsonValue | undefined, displayFallback: string): string {
  const strParsed = z.string().safeParse(value);

  if (strParsed.success) return strParsed.data;

  const scalarParsed = z.union([z.number(), z.boolean()]).safeParse(value);

  if (scalarParsed.success) return String(scalarParsed.data);

  if (value === null || value === undefined) return displayFallback;

  return JSON.stringify(value);
}

export function isMeaningfulRuntimeValue(value: JsonValue | undefined, display: string): boolean {
  if (value === undefined) return display.trim().length > 0 && display !== '""';

  if (value === null) return false;

  const strParsed = z.string().safeParse(value);

  if (strParsed.success) return strParsed.data.trim().length > 0;

  const numParsed = z.number().safeParse(value);

  if (numParsed.success) return numParsed.data !== 0;

  const boolParsed = z.boolean().safeParse(value);

  if (boolParsed.success) return boolParsed.data;

  if (Array.isArray(value)) return value.length > 0;

  return Object.keys(value).length > 0;
}

export interface ConfigSummaryRow {
  key: string;
  label: string;
  valueText: string;
  hint: string | null;
}

export function summarizeConfigValues(
  definition: { contextSchema: ContextSchema; initialContext: JsonObject },
  overrideContext?: readonly { path: string; display: string }[],
): ConfigSummaryRow[] {
  const overrides = new Map<string, JsonValue>();

  for (const entry of overrideContext ?? []) {
    const parsed = parseDisplayJson(entry.display);

    if (parsed !== undefined) overrides.set(entry.path, parsed);
  }

  return Object.entries(definition.contextSchema.properties)
    .filter(([, schema]) => schema.readOnly === true)
    .map(([key]) => {
      const meta = CONFIG_META_MAP.get(key);
      const value = overrides.has(key) ? overrides.get(key) : definition.initialContext[key];

      return {
        key,
        label: meta?.label ?? key,
        valueText: formatConfigValue(key, value),
        hint: meta?.hint ?? null,
      };
    });
}

export interface AgentModelSummary {
  stateId: string;
  stateTitle: string;
  providerId: string;
  model: string;
  reasoningLevel: string;
  permissionMode: string;
}

export function summarizeAgentModels(
  states: readonly (StateDefinition | DraftState)[],
): AgentModelSummary[] {
  const rows: AgentModelSummary[] = [];

  for (const state of states) {
    if (state.kind !== "agent") continue;

    const execution = state.action.execution;

    if (!execution) continue;

    rows.push({
      stateId: state.id,
      stateTitle: state.title,
      providerId: execution.providerId,
      model: execution.model,
      reasoningLevel: execution.reasoningLevel,
      permissionMode: state.action.permissionMode,
    });
  }

  return rows;
}
