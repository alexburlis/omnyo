import { createInterface } from "node:readline/promises";
import {
  getErrorMessage,
  reasoningLevelSchema,
  reasoningLevelValues,
  type ReasoningLevel,
} from "@omnyo/domain";
import type { OmnyoSdk } from "@omnyo/sdk/node";
import { noteJsonPayloadWritten } from "../cli-error-output.js";
import type { ResolvedId } from "../context-env.js";

export {
  type ResolvedId,
  requireThreadId,
  requireThreadIdOrSelf,
} from "../context-env.js";

const REASONING_LEVELS: readonly ReasoningLevel[] = reasoningLevelValues;

export interface JsonOutputOptions {
  json?: boolean;
}

export function outputJson(opts: JsonOutputOptions, data: unknown): boolean {
  if (!opts.json) return false;
  console.log(JSON.stringify(data, null, 2));
  noteJsonPayloadWritten();

  return true;
}

export function renderResult<T>(
  opts: JsonOutputOptions,
  data: T,
  renderText: (data: T) => void = (value) => {
    console.log(JSON.stringify(value, null, 2));
  },
): void {
  if (!outputJson(opts, data)) renderText(data);
}

export function sdkAction<TArgs extends readonly unknown[]>(
  getUrl: () => string,
  fn: (sdk: OmnyoSdk, ...args: TArgs) => Promise<void>,
): (...args: TArgs) => Promise<void> {
  return async (...args) => {
    const [{ action }, { createCliOmnyoSdk }] = await Promise.all([
      import("../action.js"),
      import("../client.js"),
    ]);

    return action((...innerArgs: TArgs) =>
      fn(createCliOmnyoSdk(getUrl()), ...innerArgs),
    )(...args);
  };
}

export function validateDigitsOnly(
  value: string | undefined,
  optionName: string,
): void {
  if (value !== undefined && !/^\d+$/u.test(value)) {
    throw new Error(`${optionName} must contain only digits.`);
  }
}

export function parseNonNegativeIntegerOption(
  value: string | undefined,
  optionName: string,
): number | undefined;
export function parseNonNegativeIntegerOption(
  value: string | undefined,
  optionName: string,
  fallback: number,
): number;
export function parseNonNegativeIntegerOption(
  value: string | undefined,
  optionName: string,
  fallback?: number,
): number | undefined {
  if (value === undefined) return fallback;

  if (!/^\d+$/u.test(value)) {
    throw new Error(`${optionName} must be a non-negative integer.`);
  }

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${optionName} must be a non-negative integer.`);
  }

  return parsed;
}

export function booleanQueryValue(value: boolean): "true" | "false" {
  return value ? "true" : "false";
}

export function collectOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function printThreadContextLabel(resolved: ResolvedId): void {
  if (resolved.source === "env") {
    console.error(`Thread ${resolved.id} (from OMNYO_THREAD_ID)`);
  }
}

export async function confirmDestructiveAction(
  message: string,
): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      "Refusing destructive action without an interactive terminal. Re-run with --yes to confirm.",
    );
  }

  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    const answer = await readline.question(`${message} [y/N] `);
    const normalized = answer.trim().toLowerCase();

    return normalized === "y" || normalized === "yes";
  } finally {
    readline.close();
  }
}

export function parseReasoningLevel(
  value: string | undefined,
): ReasoningLevel | undefined {
  if (value === undefined) return undefined;
  const parsed = reasoningLevelSchema.safeParse(value);

  if (parsed.success) {
    return parsed.data;
  }

  throw new Error(
    `Invalid reasoning level '${value}'. Expected a level id the model lists, such as ${joinValues(REASONING_LEVELS)}.`,
  );
}

export function prependErrorContext(context: string, err: unknown): Error {
  return new Error(`${context}: ${getErrorMessage(err)}`);
}

export function joinValues(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(" or ");
}

export const LIST_COMMAND_DEFAULT_LIMIT = 200;

interface PrintListPageNoticeArgs {
  count: number;
  limit: number;
  noun: string;
  offset: number | undefined;
}

export function printListPageNotice(args: PrintListPageNoticeArgs): void {
  if (args.count < args.limit) return;
  const offset = args.offset ?? 0;
  console.error(
    `(Showing ${args.count} ${args.noun} from offset ${offset}; more may follow. Use --offset ${offset + args.count} for the next page.)`,
  );
}
