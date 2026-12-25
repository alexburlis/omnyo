import { useCallback, useEffect, useRef, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  useRpc,
  useSdk,
} from "@omnyo/plugin-sdk/app";
import type {
  AccountRow,
  SignInResult,
  SignInStart,
  rpcContract,
} from "../contract.ts";
import { accountProblem, rpcErrorText } from "../lib/account-problem.ts";
import {
  ROW_ACTION_CLASS as BUTTON_CLASS,
  ROW_PRIMARY_ACTION_CLASS,
  ROW_QUIET_ACTION_CLASS as QUIET_BUTTON_CLASS,
} from "./action-classes.ts";

const DONE_VISIBLE_MS = 6_000;

type ClaudeTarget = NonNullable<AccountRow["claudeTarget"]>;

type ClaudeLogin = Awaited<
  ReturnType<
    ReturnType<typeof useSdk>["providers"]["claudeProfiles"]["loginStart"]
  >
>;

type SignInStep =
  | { step: "browser"; target: ClaudeTarget }
  | { step: "local"; target: ClaudeTarget; command: string }
  | { step: "checking"; target: ClaudeTarget; command: string }
  | { step: "starting" }
  | { step: "refreshing" }
  | ({ step: "codex" } & SignInStart)
  | { step: "done"; usageRefreshError: string | null }
  | { step: "failed"; message: string };

export type SignInState = { accountId: string } & SignInStep;

export interface AccountSignIn {
  state: SignInState | null;
  start: (accountId: string, target?: ClaudeTarget) => void;
  check: () => void;
  cancel: () => void;
  openPage: () => void;
}

export function useAccountSignIn(
  onUsageChanged: () => Promise<void>,
): AccountSignIn {
  const rpc = useRpc<typeof rpcContract>();
  const profiles = useSdk().providers.claudeProfiles;
  const navigate = experimental_useAppNavigate();
  const [state, setState] = useState<SignInState | null>(null);
  const attempt = useRef(0);
  const current = useRef<SignInState | null>(null);

  const update = useCallback((next: SignInState | null) => {
    current.current = next;
    setState(next);
  }, []);

  const settle = useCallback(
    (id: number, accountId: string, result: SignInResult) => {
      if (attempt.current !== id) return;

      if (result.status === "complete") {
        update({
          accountId,
          step: "done",
          usageRefreshError: result.usageRefreshError,
        });
        void onUsageChanged();
      } else if (result.status === "error") {
        update({ accountId, step: "failed", message: result.message });
      }
    },
    [onUsageChanged, update],
  );

  const refreshClaude = useCallback(
    async (accountId: string) => {
      const id = attempt.current;

      try {
        await rpc.call("refreshClaude", null);
        await onUsageChanged();

        if (id === attempt.current) update(null);
      } catch {
        if (id === attempt.current)
          update({
            accountId,
            step: "done",
            usageRefreshError: "Refresh Claude usage to check access.",
          });
      }
    },
    [rpc, onUsageChanged, update],
  );

  const cancel = useCallback(() => {
    const active = current.current;
    attempt.current += 1;

    if (active?.step === "browser")
      void profiles.loginCancel(active.target).catch(() => {
        if (current.current === null)
          update({
            accountId: active.accountId,
            step: "failed",
            message: "Couldn’t cancel Claude sign-in.",
          });
      });

    if (active?.step === "codex")
      void rpc
        .call("signInCancel", { sessionId: active.sessionId })
        .catch(() => undefined);
    update(null);
  }, [rpc, update, profiles]);

  const acceptClaude = useCallback(
    (
      id: number,
      accountId: string,
      target: ClaudeTarget,
      result: ClaudeLogin,
    ) => {
      if (attempt.current !== id) return;

      if (
        result.profile.id !== target.profileId ||
        result.loginState === "failed"
      ) {
        update({
          accountId,
          step: "failed",
          message: "Claude sign-in did not finish.",
        });
      } else if (result.localSignInCommand) {
        update({
          accountId,
          step: "local",
          target,
          command: result.localSignInCommand,
        });
      } else if (result.loginState === "running") {
        update({ accountId, step: "browser", target });
      } else if (
        result.loginState === "finished" &&
        result.profile.status === "ready"
      ) {
        update({ accountId, step: "refreshing" });
        void refreshClaude(accountId);
      } else {
        update({
          accountId,
          step: "failed",
          message: "Sign in with the original Claude account.",
        });
      }
    },
    [update, refreshClaude],
  );

  const check = useCallback(() => {
    const active = current.current;

    if (active?.step !== "local") return;
    const id = attempt.current;
    update({ ...active, step: "checking" });
    void profiles.status(active.target).then(
      ({ profile }) => {
        if (id !== attempt.current) return;

        if (
          profile.id === active.target.profileId &&
          profile.status === "ready"
        ) {
          void refreshClaude(active.accountId);
        } else
          update({
            accountId: active.accountId,
            step: "failed",
            message: "Claude could not verify this account.",
          });
      },
      () => {
        if (id === attempt.current)
          update({
            accountId: active.accountId,
            step: "failed",
            message: "Couldn’t check Claude sign-in.",
          });
      },
    );
  }, [profiles, refreshClaude, update]);

  useEffect(() => {
    if (state?.step !== "browser") return;
    const id = attempt.current;
    let cancelled = false;

    const timer = setTimeout(() => {
      void profiles.loginGet(state.target).then(
        (result) => {
          if (!cancelled)
            acceptClaude(id, state.accountId, state.target, result);
        },
        () => {
          if (!cancelled && attempt.current === id)
            update({
              accountId: state.accountId,
              step: "failed",
              message: "Couldn’t check Claude sign-in.",
            });
        },
      );
    }, 1000);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [state, profiles, acceptClaude, update]);

  const start = useCallback(
    (accountId: string, target?: ClaudeTarget) => {
      cancel();
      const id = attempt.current;
      update({ accountId, step: "starting" });

      if (target) {
        void profiles.loginStart(target).then(
          (result) => acceptClaude(id, accountId, target, result),
          (error: unknown) => {
            if (attempt.current === id)
              update({
                accountId,
                step: "failed",
                message: rpcErrorText(error).includes(
                  "this Claude account's chats to finish",
                )
                  ? "Wait for chats using this Claude account to finish, then try again."
                  : rpcErrorText(error).includes("chats to finish")
                    ? "Wait for chats on this machine to finish, then try again."
                    : "Couldn’t open Claude sign-in on this machine.",
              });
          },
        );

        return;
      }

      void rpc.call("signInStart", { accountId }).then(
        (started) => {
          if (attempt.current !== id) return;

          update({ accountId, step: "codex", ...started });
        },
        (error: unknown) => {
          if (attempt.current === id)
            update({ accountId, step: "failed", message: rpcErrorText(error) });
        },
      );
    },
    [cancel, rpc, update, profiles, acceptClaude],
  );

  const openPage = useCallback(() => {
    const active = current.current;

    if (active?.step === "codex") {
      void experimental_copyToClipboard({ text: active.userCode });
      navigate.openUrl(active.verificationUri);
    }
  }, [navigate]);

  const codex = state?.step === "codex" ? state : null;
  const codexAccountId = codex?.accountId ?? null;
  const codexSessionId = codex?.sessionId ?? null;
  const codexIntervalMs = codex?.intervalMs ?? null;

  useEffect(() => {
    if (
      codexAccountId === null ||
      codexSessionId === null ||
      codexIntervalMs === null
    )
      return;
    const id = attempt.current;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      let result: SignInResult;

      try {
        result = await rpc.call("signInPoll", {
          accountId: codexAccountId,
          sessionId: codexSessionId,
        });
      } catch (error) {
        result = { status: "error", message: rpcErrorText(error) };
      }

      if (attempt.current !== id) return;

      if (result.status === "pending")
        timer = setTimeout(() => void poll(), codexIntervalMs);
      else settle(id, codexAccountId, result);
    };

    timer = setTimeout(() => void poll(), codexIntervalMs);

    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [codexAccountId, codexIntervalMs, codexSessionId, rpc, settle]);

  const doneAccountId = state?.step === "done" ? state.accountId : null;

  useEffect(() => {
    if (doneAccountId === null) return;
    const id = attempt.current;

    const timer = setTimeout(() => {
      if (attempt.current === id) update(null);
    }, DONE_VISIBLE_MS);

    return () => clearTimeout(timer);
  }, [doneAccountId, update]);

  const cancelOnUnmount = useRef(cancel);

  useEffect(() => {
    cancelOnUnmount.current = cancel;
  }, [cancel]);

  useEffect(() => () => cancelOnUnmount.current(), []);

  return { state, start, cancel, openPage, check };
}

function SignInFlow({
  target,
  state,
  accountName,
  signIn,
}: {
  target?: ClaudeTarget;
  state: SignInState;
  accountName: string;
  signIn: AccountSignIn;
}): React.ReactElement {
  if (state.step === "starting" || state.step === "refreshing") {
    return (
      <span role="status" className="text-subtle-foreground">
        {state.step === "refreshing"
          ? "Checking Claude usage…"
          : "Opening sign-in…"}
      </span>
    );
  }

  if (
    state.step === "browser" ||
    state.step === "local" ||
    state.step === "checking"
  ) {
    return (
      <span className="flex flex-col gap-1">
        <span role="status">
          {state.step === "browser"
            ? "Finish signing in with Claude in your browser."
            : "Run this command in a private terminal on that machine."}
        </span>
        {state.step !== "browser" && (
          <code className="break-all select-all">{state.command}</code>
        )}
        <span className="flex gap-1">
          {state.step !== "browser" && (
            <button
              type="button"
              className={BUTTON_CLASS}
              disabled={state.step === "checking"}
              onClick={signIn.check}
            >
              Check sign-in
            </button>
          )}
          <button
            type="button"
            className={QUIET_BUTTON_CLASS}
            onClick={signIn.cancel}
          >
            Cancel
          </button>
        </span>
      </span>
    );
  }

  if (state.step === "done") {
    return (
      <span role="status" className="flex flex-col gap-0.5">
        <span className="text-success-foreground">Signed in again.</span>
        {state.usageRefreshError === null ? null : (
          <span className="text-warning-text">
            Usage refresh failed: {state.usageRefreshError}
          </span>
        )}
      </span>
    );
  }

  if (state.step === "failed") {
    return (
      <span className="flex items-center gap-1.5">
        <span
          role="alert"
          className="min-w-0 flex-1 break-words text-destructive-text"
          title={state.message}
        >
          Sign-in failed · {state.message}
        </span>
        <button
          type="button"
          className={BUTTON_CLASS}
          onClick={() => signIn.start(state.accountId, target)}
        >
          Try again
        </button>
        <button
          type="button"
          className={QUIET_BUTTON_CLASS}
          onClick={signIn.cancel}
        >
          Dismiss
        </button>
      </span>
    );
  }

  return (
    <span className="flex flex-col gap-1">
      <span className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 text-sidebar-foreground">
          Enter{" "}
          <span className="font-mono font-semibold tracking-wider select-all">
            {state.userCode}
          </span>{" "}
          on the OpenAI page
        </span>
        <button
          type="button"
          className={ROW_PRIMARY_ACTION_CLASS}
          onClick={signIn.openPage}
        >
          Copy &amp; open
        </button>
      </span>
      <span className="flex items-center gap-1.5">
        <span
          role="status"
          className="min-w-0 flex-1 truncate text-subtle-foreground"
        >
          Waiting for {accountName}…
        </span>
        <button
          type="button"
          className={QUIET_BUTTON_CLASS}
          onClick={signIn.cancel}
        >
          Cancel
        </button>
      </span>
    </span>
  );
}

function RetryButton({
  accountId,
  onUsageChanged,
}: {
  accountId: string;
  onUsageChanged: () => Promise<void>;
}): React.ReactElement {
  const rpc = useRpc<typeof rpcContract>();
  const [retrying, setRetrying] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const retry = async () => {
    setRetrying(true);
    setFailure(null);

    try {
      await rpc.call("refreshAccount", { accountId });
      await onUsageChanged();
    } catch (error) {
      if (mounted.current) setFailure(rpcErrorText(error));
    } finally {
      if (mounted.current) setRetrying(false);
    }
  };

  return (
    <>
      {failure === null ? null : (
        <span role="alert" className="sr-only">
          Retry failed: {failure}
        </span>
      )}
      <button
        type="button"
        className={BUTTON_CLASS}
        disabled={retrying}
        title={failure === null ? undefined : `Retry failed: ${failure}`}
        onClick={() => void retry()}
      >
        {retrying ? "Retrying…" : "Retry"}
      </button>
    </>
  );
}

export function signedOut(row: AccountRow): boolean {
  return (
    row.status === "error" &&
    row.error !== null &&
    accountProblem(row.error, row.canSignInAgain).kind === "signed-out"
  );
}

export function AccountRepair({
  row,
  accountName,
  signIn,
  onUsageChanged,
}: {
  row: AccountRow;
  accountName: string;
  signIn: AccountSignIn;
  onUsageChanged: () => Promise<void>;
}): React.ReactElement | null {
  const flow = signIn.state?.accountId === row.id ? signIn.state : null;

  if (flow !== null) {
    return (
      <div
        role="group"
        aria-label={`Sign in again to ${accountName}`}
        className="mt-1 flex flex-col text-2xs leading-tight"
      >
        <SignInFlow
          target={row.claudeTarget}
          state={flow}
          accountName={accountName}
          signIn={signIn}
        />
      </div>
    );
  }

  const error =
    row.status === "no-access" && row.claudeTarget
      ? "This plan does not include Claude Code."
      : row.status === "error"
        ? row.error
        : null;

  if (!error) return null;
  const problem = accountProblem(error, row.canSignInAgain);

  return (
    <div className="mt-1 flex items-start gap-1.5 rounded-md border border-surface-destructive-border bg-surface-destructive px-2 py-1.5 text-2xs leading-4">
      <Icon
        name="AlertCircle"
        aria-hidden="true"
        className="mt-px size-3 shrink-0 text-destructive-text"
      />
      <span className="min-w-0 flex-1 break-words" title={problem.raw}>
        <span className="font-medium text-destructive-text">
          {problem.title}
        </span>
        <span className="text-muted-foreground"> · {problem.detail}</span>
      </span>
      {row.claudeTarget ||
      (problem.kind === "signed-out" &&
        row.canSignInAgain &&
        !row.nativeProfile) ? (
        <button
          type="button"
          className={ROW_PRIMARY_ACTION_CLASS}
          disabled={signIn.state?.step === "starting"}
          onClick={() => signIn.start(row.id, row.claudeTarget)}
        >
          Sign in again
        </button>
      ) : row.nativeProfile ? null : (
        <RetryButton accountId={row.id} onUsageChanged={onUsageChanged} />
      )}
    </div>
  );
}
