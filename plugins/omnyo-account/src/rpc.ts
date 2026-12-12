import type { PluginApi } from "@omnyo/plugin-sdk";
import { AccountError, type AccountService } from "./account.js";
import { normalizeOrigin, type BaseUrlAllowed } from "@omnyo/connect-client";
import {
  ADOPT_CONNECT_CREDENTIAL_METHOD,
  CONFIRM_REFUSED_CREDENTIAL_METHOD,
  CONNECT_CREDENTIAL_METHOD,
  FETCH_METHOD,
  STATUS_METHOD,
  WAIT_FOR_STATUS_CHANGE_METHOD,
  accountPrivateRpcContract,
  accountRpcContract,
} from "./contract.js";
import { isConnectPlugin } from "./fetch-path.js";
import { HostedRequestError, RedeemError } from "./hosted.js";
import type { LinkLogins } from "./login.js";

export interface BaseUrlPolicy {
  defaultBaseUrl: string;
  allowed: BaseUrlAllowed;
}

export function resolveBaseUrl(
  override: string | null,
  policy: BaseUrlPolicy,
): string {
  if (override === null) return policy.defaultBaseUrl;
  const origin = normalizeOrigin(override, "baseUrl");

  if (!policy.allowed(origin)) {
    throw new Error(
      `Omnyo can't sign in to ${origin}; use https://omnyo.link or https://stg.omnyo.link (a development build also accepts http://omnyo.localhost:<port>)`,
    );
  }

  return origin;
}

export function toCodedError(error: unknown): Error {
  if (error instanceof RedeemError || error instanceof AccountError) {
    return new Error(error.code);
  }

  if (error instanceof HostedRequestError) return new Error(error.code);

  return error instanceof Error ? error : new Error(String(error));
}

async function rethrowCoded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toCodedError(error);
  }
}

function assertClientCaller(caller: { kind: string }, method: string): void {
  if (caller.kind !== "client") {
    throw new Error(`omnyo-account/${method} can only be called by a client`);
  }
}

function assertOwnerClientCaller(
  caller: { kind: string },
  callerUser:
    | { userId: string; role: "owner" | "admin" | "member" }
    | null
    | undefined,
  method: string,
): void {
  assertClientCaller(caller, method);

  if (callerUser != null && callerUser.role !== "owner") {
    throw new Error(`omnyo-account/${method} requires owner privileges`);
  }
}

export function registerAccountRpc(args: {
  api: Pick<PluginApi, "rpc">;
  account: AccountService;
  logins: LinkLogins;
  baseUrls: BaseUrlPolicy;
}): void {
  const { api, account, logins, baseUrls } = args;
  api.rpc.register(
    accountRpcContract,
    {
      [STATUS_METHOD]: () => account.status(),
      [WAIT_FOR_STATUS_CHANGE_METHOD]: (input, context) =>
        account.waitForStatusChange(
          input.afterRevision,
          context.experimental_signal,
        ),
      [FETCH_METHOD]: (input, context) =>
        account.fetch(input, context.experimental_caller),
    },
    {
      experimental_discoverable: true,
      experimental_description:
        "Sign-in state for this Omnyo's omnyo.link account, and authenticated requests to omnyo.link made as this server.",
    },
  );
  api.rpc.register(accountPrivateRpcContract, {
    [ADOPT_CONNECT_CREDENTIAL_METHOD]: (input, context) => {
      if (!isConnectPlugin(context.experimental_caller)) {
        throw new Error("only the connect plugin can hand over its pairing");
      }

      return account.adoptConnectCredential(input);
    },
    [CONNECT_CREDENTIAL_METHOD]: (_input, context) => {
      if (!isConnectPlugin(context.experimental_caller)) {
        throw new Error(
          "only the connect plugin can read the server credential",
        );
      }

      return { credential: account.connectCredential() };
    },
    [CONFIRM_REFUSED_CREDENTIAL_METHOD]: (input, context) => {
      if (!isConnectPlugin(context.experimental_caller)) {
        throw new Error(
          "only the connect plugin can report a refused server credential",
        );
      }

      return account.confirmRefusedCredential(input.credential);
    },
    "login.start": (input, context) => {
      assertOwnerClientCaller(
        context.experimental_caller,
        context.experimental_callerUser,
        "login.start",
      );

      return rethrowCoded(() =>
        logins.start(resolveBaseUrl(input.baseUrl, baseUrls)),
      );
    },
    "login.poll": (input, context) => {
      assertOwnerClientCaller(
        context.experimental_caller,
        context.experimental_callerUser,
        "login.poll",
      );

      return {
        login: logins.view(input.loginId),
        status: account.status(),
      };
    },
    "login.cancel": (input, context) => {
      assertOwnerClientCaller(
        context.experimental_caller,
        context.experimental_callerUser,
        "login.cancel",
      );

      return { login: logins.cancel(input.loginId) };
    },
    redeemCode: (input, context) => {
      if (
        context.experimental_callerUser != null &&
        context.experimental_callerUser.role !== "owner"
      ) {
        throw new Error("omnyo-account/redeemCode requires owner privileges");
      }

      if (
        context.experimental_caller.kind !== "client" &&
        !isConnectPlugin(context.experimental_caller)
      ) {
        assertClientCaller(context.experimental_caller, "redeemCode");
      }

      return rethrowCoded(() =>
        logins.redeemCode(input.code, resolveBaseUrl(input.baseUrl, baseUrls)),
      );
    },
    signOut: (_input, context) => {
      assertOwnerClientCaller(
        context.experimental_caller,
        context.experimental_callerUser,
        "signOut",
      );

      return logins.signOut();
    },
  });
}
