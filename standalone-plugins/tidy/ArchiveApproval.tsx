import { useEffect, useReducer, useRef, type ReactNode } from "react";
import {
  experimental_useAppNavigate,
  useRpc,
  type PluginMessageDirectiveProps,
  type PluginPendingInteractionProps,
} from "@omnyo/plugin-sdk/app";
import { z } from "zod";
import {
  INITIAL_APPROVAL_STATE,
  approvalPayloadSchema,
  chatCount,
  chatIdSchema,
  legacyProposalText,
  MAX_APPROVAL_CHATS,
  transitionApproval,
  type ApprovalChat,
  type ApprovalReview,
  type ArchiveResult,
} from "./archive-approval";
import type { rpcContract } from "./server";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";

const ACTION_CLASS = "w-full @min-[24rem]:w-auto pointer-coarse:h-11";

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

function ChatList({ chats }: { chats: ApprovalChat[] }) {
  const navigate = experimental_useAppNavigate();

  return (
    <ul className="m-0 max-h-56 list-none overflow-y-auto p-0">
      {chats.map((chat) => (
        <li
          key={chat.threadId}
          className="m-0 flex items-start gap-2 py-1.5 pointer-coarse:min-h-11"
        >
          <Icon
            name={
              chat.state === "ready"
                ? "Circle"
                : chat.state === "archived"
                  ? "Check"
                  : "AlertCircle"
            }
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <div className="min-w-0">
            {chat.state === "unavailable" ? (
              <span className="break-words">{chat.title}</span>
            ) : (
              <button
                type="button"
                className="block max-w-full break-words text-left hover:underline focus-visible:underline"
                onClick={() => navigate.toThread(chat.threadId)}
              >
                {chat.title}
              </button>
            )}
            {chat.detail === null ? null : (
              <span
                title={chat.detail}
                className="line-clamp-2 block break-words text-xs text-muted-foreground"
              >
                {chat.detail}
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Status({
  icon,
  role,
  children,
}: {
  icon: "AlertCircle" | "Spinner";
  role: "alert" | "status";
  children: ReactNode;
}) {
  return (
    <div role={role} className="flex min-w-0 items-center gap-2 text-muted-foreground">
      <Icon
        name={icon}
        className={`size-4 shrink-0 ${icon === "Spinner" ? "animate-spin" : ""}`}
        aria-hidden
      />
      <span>{children}</span>
    </div>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2 @min-[24rem]:flex-row @min-[24rem]:justify-end">
      {children}
    </div>
  );
}

function reviewedSelection(review: ApprovalReview) {
  return review.chats.flatMap(({ threadId, title, basis }) =>
    basis === null ? [] : [{ threadId, title, basis }],
  );
}

function ArchiveApproval({
  sourceThreadId,
  selection,
  submit,
  cancel,
}: {
  sourceThreadId: string;
  selection: string;
  submit: PluginPendingInteractionProps["submit"];
  cancel: PluginPendingInteractionProps["cancel"];
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [state, dispatch] = useReducer(transitionApproval, INITIAL_APPROVAL_STATE);
  const stateRef = useRef(state);
  stateRef.current = state;
  const lockingRef = useRef(false);
  const nextAttemptRef = useRef(1);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadingAttempt = state.kind === "loading" ? state.attempt : null;

  useEffect(() => {
    if (loadingAttempt === null) return;
    let active = true;

    void rpc.call("archive_review", { sourceThreadId, threadIds: selection.split("|") }).then(
      (next) => {
        if (active && mountedRef.current)
          dispatch({ type: "LOAD_OK", attempt: loadingAttempt, review: next });
      },
      () => {
        if (active && mountedRef.current) dispatch({ type: "LOAD_ERR", attempt: loadingAttempt });
      },
    );

    return () => {
      active = false;
    };
  }, [loadingAttempt, rpc, sourceThreadId, selection]);

  async function approve() {
    const current = stateRef.current;

    if (lockingRef.current || current.kind !== "reviewing") return;
    const reviewed = reviewedSelection(current.review);

    if (reviewed.length === 0) return;
    lockingRef.current = true;
    dispatch({ type: "APPROVE" });

    try {
      const outcome = await rpc.call("archive_approval", { sourceThreadId, reviewed });

      if (!mountedRef.current) return;

      const totals: ArchiveResult = {
        archived: current.totals.archived + outcome.archived,
        failures: outcome.failures,
      };

      const selectedIds = reviewed.map(({ threadId }) => threadId);

      if (outcome.failures.length === 0) {
        await submit(totals);

        if (!mountedRef.current) return;
        dispatch({ type: "ARCHIVE_OK", totals, selectedIds });

        return;
      }

      dispatch({
        type: "ARCHIVE_PARTIAL",
        totals,
        selectedIds,
        failures: outcome.failures,
      });
    } catch {
      if (!mountedRef.current) return;
      dispatch({ type: "ARCHIVE_ERR" });
    } finally {
      lockingRef.current = false;
    }
  }

  function refresh() {
    if (lockingRef.current) return;
    dispatch({ type: "RETRY", attempt: nextAttemptRef.current++ });
  }

  function dismiss() {
    if (lockingRef.current) return;
    void cancel();
  }

  const busy = state.kind === "archiving";

  const notNow = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className={ACTION_CLASS}
      disabled={busy}
      onClick={dismiss}
    >
      Not now
    </Button>
  );

  switch (state.kind) {
    case "loading":
      return (
        <div className="@container text-sm">
          <Status icon="Spinner" role="status">
            Checking chats…
          </Status>
        </div>
      );
    case "error":
      return (
        <div className="@container flex flex-col gap-3 text-sm text-foreground">
          <Status icon="AlertCircle" role="alert">
            {state.error === "load"
              ? "Couldn’t load these chats."
              : "Couldn’t confirm the archive."}
          </Status>
          <Actions>
            {notNow}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={ACTION_CLASS}
              onClick={refresh}
            >
              {state.error === "load" ? "Try again" : "Review again"}
            </Button>
          </Actions>
        </div>
      );
    case "reviewing":
    case "archiving": {
      const chats = state.review.chats;
      const reviewed = reviewedSelection(state.review);
      const ready = chats.filter(({ state: chatState }) => chatState === "ready");
      const archived = chats.filter(({ state: chatState }) => chatState === "archived");
      const failed = chats.filter(({ state: chatState }) => chatState === "failed");

      const others = chats.filter(
        ({ state: chatState }) => chatState !== "ready" && chatState !== "archived",
      );

      const settled = ready.length === 0;

      const summary =
        failed.length > 0
          ? `Couldn’t archive ${chatCount(failed.length)}.`
          : settled
            ? archived.length === chats.length
              ? "These chats are already archived."
              : "None of these chats is ready to archive now."
            : others.length > 0
              ? `${ready.length} of ${chats.length} are still ready.`
              : null;

      return (
        <div aria-busy={busy} className="@container flex flex-col gap-3 text-sm text-foreground">
          {summary === null ? null : (
            <p role="status" className="m-0 text-muted-foreground">
              {summary}
            </p>
          )}
          {ready.length > 0 ? <ChatList chats={ready} /> : null}
          {others.length > 0 ? <ChatList chats={others} /> : null}
          {archived.length > 0 && !settled ? (
            <p className="m-0 text-xs text-muted-foreground">
              {chatCount(archived.length)} already archived
            </p>
          ) : archived.length > 0 ? (
            <ChatList chats={archived} />
          ) : null}
          <Actions>
            {settled ? (
              <>
                {failed.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className={ACTION_CLASS}
                    onClick={refresh}
                  >
                    Review again
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  className={ACTION_CLASS}
                  onClick={() =>
                    void (state.totals.archived > 0 ||
                    failed.length > 0 ||
                    archived.length === chats.length
                      ? submit(state.totals)
                      : cancel())
                  }
                >
                  Done
                </Button>
              </>
            ) : (
              <>
                {notNow}
                <Button
                  type="button"
                  size="sm"
                  className={ACTION_CLASS}
                  disabled={busy}
                  onClick={() => void approve()}
                >
                  {busy ? (
                    <>
                      <Icon name="Spinner" className="animate-spin" aria-hidden />
                      Archiving…
                    </>
                  ) : (
                    `Archive ${chatCount(reviewed.length)}`
                  )}
                </Button>
              </>
            )}
          </Actions>
        </div>
      );
    }

    default:
      return assertNever(state);
  }
}

export function ArchiveApprovalForm({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const payload = approvalPayloadSchema.safeParse(interaction.payload);

  if (!payload.success)
    return (
      <div className="@container flex flex-col gap-3 text-sm text-foreground">
        <Status icon="AlertCircle" role="alert">
          This archive approval can’t be read.
        </Status>
        <Actions>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={ACTION_CLASS}
            onClick={() => void cancel()}
          >
            Dismiss
          </Button>
        </Actions>
      </div>
    );

  return (
    <ArchiveApproval
      key={interaction.id}
      sourceThreadId={interaction.threadId}
      selection={payload.data.threadIds.join("|")}
      submit={submit}
      cancel={cancel}
    />
  );
}

const legacySelectionSchema = z
  .string()
  .transform((value) => [...new Set(value.split("|"))])
  .pipe(z.array(chatIdSchema).min(1).max(MAX_APPROVAL_CHATS));

export function ArchiveProposalReceipt({ attributes, source }: PluginMessageDirectiveProps) {
  const selection = legacySelectionSchema.safeParse(attributes.chats);

  if (!selection.success) return source;

  return (
    <span className="my-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <Icon name="Archive" className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{legacyProposalText(selection.data.length)}</span>
    </span>
  );
}
