import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  CodexAppServerTransport,
  isolatedEnvironment,
} from "./codex-app-server-transport.js";
import {
  CLAUDE_WORKFLOW_UNAVAILABLE,
  type WorkflowModelCapabilities,
} from "./workflow-contract.js";

type NativeInput = { providerId: "codex" | "claude-code"; model: string };

const unavailable =
  "The native CLI account does not have verified included-only workflow allowance.";

const personalPlan = z.enum(["free", "go", "plus", "pro", "promax", "prolite"]);

const authSchema = z.object({
  auth_mode: z.enum(["chatgpt"]).nullish(),
  OPENAI_API_KEY: z.null().optional(),
  tokens: z.object({
    access_token: z.string().min(1),
    account_id: z.string().min(1),
  }),
});

const windowSchema = z.object({
  usedPercent: z.number().min(0).lt(100),
  resetsAt: z.number().positive(),
  windowDurationMins: z.number().positive(),
});

const limitsSchema = z.object({
  planType: personalPlan,
  primary: windowSchema.nullable(),
  secondary: windowSchema.nullable(),
  credits: z.object({
    hasCredits: z.literal(false),
    unlimited: z.literal(false),
    balance: z.string().regex(/^0(?:\.0+)?$/u),
  }),
  spendControlReached: z.literal(false).nullable(),
  rateLimitReachedType: z.null(),
});

const snapshotSchema = z.object({
  account: z.object({
    account: z.object({ type: z.literal("chatgpt"), planType: personalPlan }),
  }),
  quota: z.object({
    ordinaryUsageAllowed: z.literal(true),
    accountId: z.string().min(1),
    rateLimits: limitsSchema,
    rateLimitsByLimitId: z.record(z.string(), limitsSchema).nullish(),
  }),
});

export function validateNativeCodexAllowance(
  raw: unknown,
  accountId: string,
  now = Date.now(),
): void {
  const parsed = snapshotSchema.safeParse(raw);

  if (!parsed.success) throw new Error(unavailable);
  const { account, quota } = parsed.data;

  if (
    quota.accountId !== accountId ||
    account.account.planType !== quota.rateLimits.planType
  )
    throw new Error(unavailable);

  for (const limits of [
    quota.rateLimits,
    ...Object.values(quota.rateLimitsByLimitId ?? {}),
  ]) {
    const windows = [limits.primary, limits.secondary].filter(
      (window) => window !== null,
    );

    if (
      windows.length === 0 ||
      windows.some((window) => window.resetsAt * 1000 <= now)
    )
      throw new Error(unavailable);
  }
}

async function readAuth() {
  try {
    const home = path.resolve(
      process.env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex"),
    );

    return authSchema.parse(
      JSON.parse(await readFile(path.join(home, "auth.json"), "utf8")),
    );
  } catch {
    throw new Error(unavailable);
  }
}

function nativeCodexEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = isolatedEnvironment();

  for (const name of [
    "CODEX_HOME",
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
  ]) {
    const value = process.env[name];

    if (value !== undefined) env[name] = value;
  }

  return env;
}

async function nativeCodexSnapshot(signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();

  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);

  let transport: CodexAppServerTransport | null = null;

  try {
    transport = await CodexAppServerTransport.start({
      command:
        process.env.OMNYO_CODEX_BRIDGE_APP_SERVER_COMMAND?.trim() || "codex",
      args: ["app-server"],
      cwd: os.tmpdir(),
      env: nativeCodexEnvironment(),
      signal: requestSignal,
      clientName: "omnyo_workflow_allowance",
      clientVersion: "1",
      maxMessageBytes: 256 * 1024,
      cancelMessage: unavailable,
    });

    const account = await transport.request(
      "account/read",
      { refreshToken: false },
      z.json(),
    );

    const quota = await transport.request(
      "account/rateLimits/read",
      {},
      z.json(),
    );

    return { account, quota };
  } catch {
    throw new Error(unavailable);
  } finally {
    await transport?.close();
  }
}

export async function withNativeWorkflowAccount<T>(
  signal: AbortSignal,
  consume: (account: {
    headers: Headers;
    accountId: string;
    url: string;
  }) => Promise<T>,
): Promise<T> {
  const before = await readAuth();
  const snapshot = await nativeCodexSnapshot(signal);
  validateNativeCodexAllowance(snapshot, before.tokens.account_id);
  const after = await readAuth();

  if (
    after.tokens.account_id !== before.tokens.account_id ||
    after.tokens.access_token !== before.tokens.access_token
  )
    throw new Error(unavailable);
  signal.throwIfAborted();

  return consume({
    accountId: after.tokens.account_id,
    url: "https://chatgpt.com/backend-api/codex/responses",
    headers: new Headers({
      Authorization: `Bearer ${after.tokens.access_token}`,
      "ChatGPT-Account-Id": after.tokens.account_id,
    }),
  });
}

export async function nativeWorkflowEligibility(
  input: NativeInput,
  signal: AbortSignal,
): Promise<WorkflowModelCapabilities> {
  if (input.providerId === "claude-code")
    return {
      available: false,
      code: "allowance_unavailable",
      message: CLAUDE_WORKFLOW_UNAVAILABLE,
    };

  try {
    await withNativeWorkflowAccount(signal, async () => undefined);

    return { available: true };
  } catch {
    return {
      available: false,
      code: "allowance_unavailable",
      message: unavailable,
    };
  }
}
