/** A JSON-safe path segment reported by a Standard Schema validation issue. */
export type PluginRpcIssuePathSegment = string | number;

/** Validator-neutral validation detail carried by an RPC error envelope. */
export interface PluginRpcValidationIssue {
  message: string;
  path?: PluginRpcIssuePathSegment[];
}

/** Stable wire error categories for plugin RPC. */
export type PluginRpcErrorCode =
  | "invalid_json"
  | "invalid_input"
  | "handler_error"
  | "invalid_output"
  | "non_json_result"
  | "unknown_method";

/** Browser failure reference shared with the eligible crash report. */
export interface PluginRequestError extends Error {
  readonly errorId: string;
  readonly pluginId: string;
  readonly operation: string;
  readonly stage:
    | "input"
    | "transport"
    | "http"
    | "response"
    | "resource"
    | "stylesheet"
    | "render"
    | "frontend";
  readonly status: number | null;
  readonly code?: string;
  readonly issues?: PluginRpcValidationIssue[];
}

/** Structured RPC failure returned as `{ ok: false, error }`. */
export interface PluginRpcError {
  code: PluginRpcErrorCode;
  message: string;
  issues?: PluginRpcValidationIssue[];
}

/**
 * The validator-neutral subset of Standard Schema v1 used by plugin contracts.
 * Zod 4 schemas implement this interface directly; other validators can do
 * the same without becoming part of Omnyo's public protocol.
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) =>
      | StandardSchemaV1Result<Output>
      | Promise<StandardSchemaV1Result<Output>>;
    readonly jsonSchema?: {
      readonly input: (options: { target: string }) => Record<string, unknown>;
      readonly output: (options: { target: string }) => Record<string, unknown>;
    };
    readonly types?:
      | {
          readonly input: Input;
          readonly output: Output;
        }
      | undefined;
  };
}

export type StandardSchemaV1Result<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: readonly StandardSchemaV1Issue[] };

export interface StandardSchemaV1Issue {
  readonly message: string;
  readonly path?:
    | PropertyKey
    | readonly (PropertyKey | { readonly key: PropertyKey })[]
    | undefined;
}

export type StandardSchemaV1InferInput<Schema extends StandardSchemaV1> =
  NonNullable<Schema["~standard"]["types"]>["input"];

export type StandardSchemaV1InferOutput<Schema extends StandardSchemaV1> =
  NonNullable<Schema["~standard"]["types"]>["output"];

export interface PluginRpcMethodContract<
  InputSchema extends StandardSchemaV1 = StandardSchemaV1,
  OutputSchema extends StandardSchemaV1 = StandardSchemaV1,
> {
  readonly experimental_description?: string;
  /** Include this fast local read in threads.get with experimental_pluginData; input is {threadId}. */
  readonly experimental_threadBootstrap?: true;
  /** Include a side-effect-free local admission read in the thread bootstrap; input is {thread:{id,status},host:{id,name}|null}, output is {action:"proceed"}|{action:"wait",reason:string}. Core uses this hint without executing dispatch hooks. */
  readonly experimental_dispatchReadiness?: true;
  /** Stable host-control contract shared by caller and retiring worker; change the key when input, output or meaning becomes incompatible. */
  readonly experimental_hostReplacementKey?: string;
  readonly input: InputSchema;
  readonly output: OutputSchema;
}

export type PluginRpcContract = Readonly<
  Record<string, PluginRpcMethodContract>
>;

/** Define a shared RPC contract while preserving exact method/schema types. */
export function defineRpcContract<const Contract extends PluginRpcContract>(
  contract: Contract,
): Contract {
  return contract;
}

/**
 * Who invoked an rpc method. `plugin` means another loaded plugin (or this
 * one) called through its own `api.sdk.plugins.callRpc`; the host verifies
 * that with a per-load token only the server knows. Every other caller — the
 * app, the `omnyo` CLI, agents, and Omnyo itself — is `client`.
 */
export type ExperimentalPluginRpcCaller =
  | { readonly kind: "plugin"; readonly pluginId: string }
  | { readonly kind: "client" };

/** Authenticated user principal resolved for an incoming plugin RPC call. */
export interface ExperimentalPluginRpcCallerUser {
  readonly userId: string;
  readonly role: "owner" | "admin" | "member";
}

export type ExperimentalPluginCallerSurface =
  | "app"
  | "cli"
  | "agent"
  | "plugin";

/** Read immediately before a protected effect. A session is not approval for any individual action. */
export interface ExperimentalHumanActionContext {
  readonly sessionId: string;
  readonly expiresAt: number;
  /** Stable across verified devices for this installation and owner only. */
  readonly ownerKey: string;
  readonly ownerInteractive: true;
  readonly ownerAdminInteractive: boolean;
  /** Only on direct owner app calls to the three script approval methods. */
  readonly scriptApprovalInteractive?: "desktop" | "session";
}

export const OMNYO_HTTP_HUMAN_ACTION_CONTEXT_KEY = "omnyoHumanActionContext";

export function experimental_getHttpHumanActionContext(context: {
  get?(name: string): unknown;
}): ExperimentalHumanActionContext | null {
  const resolve = context.get?.(OMNYO_HTTP_HUMAN_ACTION_CONTEXT_KEY);

  return typeof resolve === "function"
    ? (resolve() as ExperimentalHumanActionContext | null)
    : null;
}

/** Second argument of every rpc handler. */
export interface ExperimentalPluginRpcHandlerContext {
  readonly experimental_caller: ExperimentalPluginRpcCaller;
  /** Live only for an unattended, owner-authenticated call over the verified maintenance route to Account Pool. */
  readonly experimental_maintenanceCaller?:
    | "automations"
    | "provider-codex"
    | null;
  /** Live for this direct invocation only. Re-read after awaiting other work. */
  readonly experimental_humanActionContext?: ExperimentalHumanActionContext | null;
  readonly callerSurface: ExperimentalPluginCallerSurface;
  /** Resolved caller user principal for client/team calls, or null for plugin-to-plugin calls without a user session. */
  readonly experimental_callerUser?: ExperimentalPluginRpcCallerUser | null;
  /**
   * Aborts when the caller stops waiting (its HTTP request disconnects) or
   * when this plugin instance is reloaded, disabled or removed. A disposing
   * instance's callers still waiting when the dispose drain ends are
   * released with an error, so work finished after that reaches nobody.
   */
  readonly experimental_signal: AbortSignal;
}

export type PluginRpcHandlers<Contract extends PluginRpcContract> = {
  [Method in keyof Contract]: (
    input: StandardSchemaV1InferOutput<Contract[Method]["input"]>,
  ) =>
    | StandardSchemaV1InferInput<Contract[Method]["output"]>
    | Promise<StandardSchemaV1InferInput<Contract[Method]["output"]>>;
};

/**
 * Handlers as `api.rpc.register` calls them: the validated input, then the
 * call's context. A `PluginRpcHandlers` map is assignable to this type, so
 * handlers that ignore the context keep their one-argument signature.
 */
export type ExperimentalPluginRpcHandlersWithContext<
  Contract extends PluginRpcContract,
> = {
  [Method in keyof Contract]: (
    input: StandardSchemaV1InferOutput<Contract[Method]["input"]>,
    context: ExperimentalPluginRpcHandlerContext,
  ) =>
    | StandardSchemaV1InferInput<Contract[Method]["output"]>
    | Promise<StandardSchemaV1InferInput<Contract[Method]["output"]>>;
};

type PluginRpcCallInput<Method extends PluginRpcMethodContract> =
  StandardSchemaV1InferInput<Method["input"]>;

export interface PluginRpcPageLoadOptions {
  readonly pageLoad: true;
  readonly timeoutMs?: 5_000 | 10_000;
  /** Retry a safe read once with a fresh deadline if the first attempt times out before headers. */
  readonly retryOnHeaderTimeout?: true;
  /** Retry a safe read once if the deadline expires while reading a successful HTTP response. */
  readonly retryOnBodyTimeout?: true;
  /** Retry a safe read once with a fresh deadline if fetch fails before headers. */
  readonly retryOnConnectionError?: true;
  /**
   * Retry a safe read once after HTTP 503, or up to three times during startup.
   * In a resource loader, "resource" lets the query retry continued startup with backoff.
   */
  readonly retryOnServiceUnavailable?: true | "resource";
}

export type PluginRpcCallOptions =
  | PluginRpcPageLoadOptions
  | {
      readonly pageLoad?: false;
      /** The caller handles a disconnect locally. The RPC still rejects. */
      readonly handlesConnectionFailure: true;
    }
  | {
      readonly pageLoad?: false;
      /** The caller automatically retries a disconnected read. Omit on the final attempt.
       * Intermediate fetch failures reject with the transport error and no incident ID. */
      readonly willRetryOnDisconnect: true;
    };

export type PluginRpcCallArgs<Method extends PluginRpcMethodContract> =
  null extends PluginRpcCallInput<Method>
    ? [input?: PluginRpcCallInput<Method>, options?: PluginRpcCallOptions]
    : [input: PluginRpcCallInput<Method>, options?: PluginRpcCallOptions];

export type PluginRpcResult<Method extends PluginRpcMethodContract> =
  StandardSchemaV1InferOutput<Method["output"]>;
