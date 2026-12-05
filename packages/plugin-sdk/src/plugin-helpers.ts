import { threadEventTypeValues, type ThreadEventType } from "@omnyo/domain";
import type { PluginCliResult } from "./backend-contract.js";
import { PluginCliError, type PluginCliBooleanOption } from "./cli-spec.js";
import type {
  ExperimentalPluginCallerSurface,
  ExperimentalPluginRpcCallerUser,
  ExperimentalPluginRpcHandlerContext,
  ExperimentalPluginRpcHandlersWithContext,
  PluginRpcContract,
} from "./rpc-contract.js";

/** Standard `--json` option descriptor for plugin CLI commands. */
export const experimental_cliJsonOption: PluginCliBooleanOption = {
  type: "boolean",
  description: "Emit machine-readable JSON output.",
};

/** Format a CLI command result as JSON (when requested) or human text. */
export function experimental_cliOutput(
  data: unknown,
  options: { json?: boolean; text: () => string; exitCode?: number },
): PluginCliResult {
  const exitCode = options.exitCode ?? 0;

  if (options.json) {
    return {
      exitCode,
      stdout: `${JSON.stringify(data, null, 2)}\n`,
    };
  }

  const rendered = options.text();

  const stdout =
    rendered.length === 0 || rendered.endsWith("\n")
      ? rendered
      : `${rendered}\n`;

  return { exitCode, stdout };
}

/** Run a CLI handler body, converting non-CLI errors into `PluginCliError`. */
export async function experimental_withCliError<T>(
  fn: () => T | Promise<T>,
  options?: { code?: string; hint?: string; exitCode?: number },
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof PluginCliError) throw error;

    throw new PluginCliError(experimental_errorMessage(error), options);
  }
}

/** Require that an RPC call originated from another plugin (optionally allowlisted). */
export function experimental_requirePluginCaller(
  ctx: ExperimentalPluginRpcHandlerContext,
  allowedPluginIds?: readonly string[],
): string {
  if (ctx.experimental_caller.kind !== "plugin") {
    throw new Error("RPC method may only be called by another plugin");
  }

  const { pluginId } = ctx.experimental_caller;

  if (allowedPluginIds !== undefined && !allowedPluginIds.includes(pluginId)) {
    throw new Error(
      `plugin "${pluginId}" is not permitted to call this method`,
    );
  }

  return pluginId;
}

/** Wrap every handler in an RPC map with a pre-invocation guard. */
export function experimental_guardRpcHandlers<
  Contract extends PluginRpcContract,
>(
  handlers: ExperimentalPluginRpcHandlersWithContext<Contract>,
  guard: (
    method: keyof Contract,
    ctx: ExperimentalPluginRpcHandlerContext,
  ) => void | Promise<void>,
): ExperimentalPluginRpcHandlersWithContext<Contract> {
  const wrapped: Partial<ExperimentalPluginRpcHandlersWithContext<Contract>> =
    {};

  for (const method of Object.keys(handlers) as Array<keyof Contract>) {
    const handler = handlers[method];

    if (typeof handler !== "function") continue;

    wrapped[method] = (async (input, ctx) => {
      await guard(method, ctx);

      return handler(input, ctx);
    }) as ExperimentalPluginRpcHandlersWithContext<Contract>[typeof method];
  }

  return wrapped as ExperimentalPluginRpcHandlersWithContext<Contract>;
}

/** Convert an unknown thrown value into a concise message string. */
export function experimental_errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;

  return String(error);
}

/** Narrow an unknown value to a non-null, non-array plain object record. */
export function experimental_isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const WIDE_SCRIPT_PATTERN =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Yi}\u2e80-\u303e\u3200-\u33ff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/u;

const EMOJI_PATTERN =
  /^(?:\p{Emoji_Presentation}|\p{Emoji}\uFE0F|[#*0-9]\uFE0F?\u20E3)/u;

const graphemeSegmenter = new Intl.Segmenter("en", {
  granularity: "grapheme",
});

function graphemeWidth(grapheme: string): number {
  if (grapheme.length === 0) return 0;

  if (EMOJI_PATTERN.test(grapheme)) return 2;

  return WIDE_SCRIPT_PATTERN.test(grapheme) ? 2 : 1;
}

/** Terminal display width of `text`, counting wide CJK/emoji graphemes as 2. */
export function experimental_displayWidth(text: string): number {
  let width = 0;

  for (const segment of graphemeSegmenter.segment(text)) {
    width += graphemeWidth(segment.segment);
  }

  return width;
}

/** Truncate `text` so its display width never exceeds `maxWidth`. */
export function experimental_truncateToWidth(
  text: string,
  maxWidth: number,
  ellipsis?: string,
): string {
  if (maxWidth <= 0) return "";

  if (ellipsis === undefined || experimental_displayWidth(text) <= maxWidth) {
    let width = 0;
    let end = 0;

    for (const segment of graphemeSegmenter.segment(text)) {
      const next = width + graphemeWidth(segment.segment);

      if (next > maxWidth) break;

      width = next;
      end = segment.index + segment.segment.length;
    }

    return text.slice(0, end);
  }

  const ellipsisWidth = experimental_displayWidth(ellipsis);

  if (ellipsisWidth >= maxWidth) {
    return experimental_truncateToWidth(ellipsis, maxWidth);
  }

  return `${experimental_truncateToWidth(text, maxWidth - ellipsisWidth)}${ellipsis}`;
}

/** Complete canonical list of thread history event types from `@omnyo/domain`. */
export const experimental_ALL_THREAD_EVENT_TYPES: readonly ThreadEventType[] =
  threadEventTypeValues;

export const OMNYO_HTTP_CALLER_USER_CONTEXT_KEY = "omnyoPluginCallerUser";

/** Read the host-injected authenticated principal from a plugin HTTP handler context. */
export function experimental_getHttpCallerUser(context: {
  get?(key: string): unknown;
}): ExperimentalPluginRpcCallerUser | null {
  const value = context.get?.(OMNYO_HTTP_CALLER_USER_CONTEXT_KEY);

  if (
    value !== null &&
    typeof value === "object" &&
    "userId" in value &&
    "role" in value &&
    typeof value.userId === "string" &&
    (value.role === "owner" ||
      value.role === "admin" ||
      value.role === "member")
  ) {
    return { userId: value.userId, role: value.role };
  }

  return null;
}

export const OMNYO_HTTP_CALLER_SURFACE_CONTEXT_KEY = "omnyoPluginCallerSurface";

export function experimental_getHttpCallerSurface(context: {
  get?(key: string): unknown;
}): ExperimentalPluginCallerSurface {
  const surface = context.get?.(OMNYO_HTTP_CALLER_SURFACE_CONTEXT_KEY);

  return surface === "app" || surface === "agent" || surface === "plugin"
    ? surface
    : "cli";
}
