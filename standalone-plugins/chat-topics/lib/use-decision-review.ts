import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSdk } from "@omnyo/plugin-sdk/app";
import {
  decisionKey,
  exactQuestions,
  questionCommand,
  type DecisionRow,
  type Draft,
  type InboxOperation,
} from "./decision-inbox.ts";
import { offersUndo, UNDO_TOAST_MS } from "./inbox.ts";
import type { ThreadQuestion } from "./questions.ts";
import type { InboxSource } from "./use-inbox.ts";

type Attention = { status: "ready"; questions: readonly ThreadQuestion[] } | { status: "error" };

const EMPTY: readonly ThreadQuestion[] = [];

export function useDecisionQuestions(token: string) {
  const sdk = useSdk();
  const [read, setRead] = useState<{ token: string; data: Attention } | null>(null);
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (!token) {
      setRead(null);

      return;
    }

    const controller = new AbortController();
    const { signal } = controller;

    void sdk.experimental_attention.snapshot({ signal }).then(
      ({ questions }) => {
        if (!signal.aborted) setRead({ token, data: { status: "ready", questions } });
      },
      () => {
        if (!signal.aborted) setRead({ token, data: { status: "error" } });
      },
    );

    return () => controller.abort();
  }, [token, sdk, generation]);

  return {
    data:
      token === ""
        ? { status: "ready" as const, questions: EMPTY }
        : read?.token === token
          ? read.data
          : null,
    refresh: () => {
      setRead(null);
      setGeneration((value) => value + 1);
    },
  };
}

export type UndoTarget = { kind: "move"; moveId: string } | { kind: "unread"; threadId: string };

export interface DecisionToast {
  message: string;
  threadId: string;
  undo: UndoTarget | null;
}

export type DecisionStep =
  | { kind: "edit"; notice?: string }
  | { kind: "sending"; key: string }
  | {
      kind: "outcome";
      key: string;
      target: string;
      status: "accepted" | "unknown";
      message: string;
    };

interface Submission {
  row: DecisionRow;
  key: string;
  target: string;
  items: readonly ThreadQuestion[];
  drafts: ReadonlyMap<string, Draft>;
  operation: InboxOperation | null;
}

function actionMessage(operation: InboxOperation): string {
  switch (operation.kind) {
    case "retry":
      return "Retry requested.";
    case "mark-read":
      return "Marked read.";
    case "act":
      switch (operation.request.action) {
        case "accept-proposal":
          return "Approved.";
        case "deny-proposal":
          return "Denied.";
        case "archive":
        case "archive-runs":
          return "Archived.";
        case "resume":
        case "resume-all-at-reset":
          return "Retry requested.";
        case "wait":
        case "wait-report":
        case "keep-waiting":
        case "remind-later":
          return "Snoozed.";
        case "shelf":
          return operation.request.shelved ? "Moved to Shelf." : "Removed from Shelf.";
        case "happened":
        case "continue-with-result":
          return "Sent.";
        case "ok":
          return "Marked reviewed.";
        case "snooze-question":
          return "Question snoozed.";
        case "cancel-wait":
          return "Stopped waiting.";
      }
  }
}

export function useDecisionReview(
  inbox: InboxSource,
  reload: () => void,
  currentKey: string | null,
) {
  const sdk = useSdk();
  const [step, setStep] = useState<DecisionStep>({ kind: "edit" });
  const [toast, setToast] = useState<DecisionToast | null>(null);

  const [receipts, setReceipts] = useState<
    ReadonlyMap<string, Extract<DecisionStep, { kind: "outcome" }>>
  >(new Map());

  const busy = useRef(false);
  const latest = useRef(currentKey);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    latest.current = currentKey;

    return () => {
      latest.current = null;
    };
  }, [currentKey]);

  const clearToast = useCallback(() => {
    if (toastTimer.current !== null) {
      clearTimeout(toastTimer.current);
      toastTimer.current = null;
    }

    setToast(null);
  }, []);

  const showToast = useCallback((next: DecisionToast) => {
    if (toastTimer.current !== null) clearTimeout(toastTimer.current);

    setToast(next);
    toastTimer.current = setTimeout(() => {
      toastTimer.current = null;
      setToast(null);
    }, UNDO_TOAST_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) clearTimeout(toastTimer.current);
    };
  }, []);

  const confirm = useCallback(
    async ({ key, target, row, items, drafts, operation }: Submission): Promise<boolean> => {
      if (busy.current || step.kind !== "edit" || latest.current !== key || receipts.has(key)) {
        return false;
      }

      busy.current = true;
      clearToast();
      setStep({ kind: "sending", key });
      let sent = false;

      function finish(
        status: "accepted" | "unknown",
        message: string,
        undoTarget: UndoTarget | null = null,
      ) {
        const result: Extract<DecisionStep, { kind: "outcome" }> = {
          kind: "outcome",
          key,
          target,
          status,
          message,
        };

        setReceipts((previous) => new Map(previous).set(key, result));

        if (status === "unknown") {
          setStep(result);

          return;
        }

        setStep({ kind: "edit" });
        showToast({ message, threadId: row.entry.threadId, undo: undoTarget });
      }

      function changed() {
        setStep({ kind: "edit", notice: "This decision changed. Check the current details." });
      }

      try {
        if (operation) {
          if (operation.kind === "act") {
            sent = true;
            const result = await inbox.act(operation.request);

            if (result.kind === "done") {
              const undoTarget =
                offersUndo(operation.request) && result.moveId
                  ? ({ kind: "move", moveId: result.moveId } as const)
                  : null;

              finish("accepted", actionMessage(operation), undoTarget);

              return true;
            }

            if (result.kind === "updated") {
              changed();

              return false;
            }

            if (result.kind === "refused") {
              setStep({ kind: "edit", notice: result.message });

              return false;
            }

            finish("unknown", "Couldn’t confirm the result. Check the chat before trying again.");

            return false;
          }

          if (operation.kind === "retry") {
            sent = true;
            const result = await inbox.retry(operation.targetThreadId);

            if (result.kind === "done") {
              finish("accepted", actionMessage(operation), null);

              return true;
            }

            if (result.kind === "updated") {
              changed();

              return false;
            }

            if (result.kind === "refused") {
              setStep({ kind: "edit", notice: result.message });

              return false;
            }

            finish("unknown", "Couldn’t confirm the retry. Check the chat before trying again.");

            return false;
          }

          sent = true;
          await sdk.threads.markRead({ threadId: operation.threadId });
          finish("accepted", actionMessage(operation), {
            kind: "unread",
            threadId: operation.threadId,
          });

          return true;
        }

        const command = questionCommand(items, drafts);

        if (!command) {
          changed();

          return false;
        }

        const fresh = await sdk.experimental_attention.snapshot();
        const open = exactQuestions(row.entry, fresh.questions);

        if (latest.current !== key || decisionKey(row.entry, open) !== key) {
          changed();

          return false;
        }

        sent = true;
        await sdk.experimental_attention.command({
          threadId: command.threadId,
          command: { action: "answers", answers: command.answers },
        });
        finish("accepted", "Answer sent.", null);

        return true;
      } catch {
        if (sent) {
          finish("unknown", "Delivery is unconfirmed. Check the chat before trying again.");
        } else {
          setStep({ kind: "edit", notice: "Couldn’t verify the question. Nothing was sent." });
        }

        return false;
      } finally {
        busy.current = false;
        reload();
        inbox.refresh();
      }
    },
    [clearToast, inbox, receipts, reload, sdk, showToast, step.kind],
  );

  const undo = useCallback(
    async (target: UndoTarget, restoredThreadId: string): Promise<boolean> => {
      if (busy.current) return false;
      busy.current = true;
      clearToast();

      try {
        if (target.kind === "move") {
          const result = await inbox.undo(target.moveId);

          if (result.kind !== "done") {
            setStep({
              kind: "edit",
              notice: result.kind === "refused" ? result.message : "Couldn’t undo that move.",
            });

            return false;
          }
        } else {
          await sdk.threads.markUnread({ threadId: target.threadId });
        }

        setReceipts((previous) => {
          const next = new Map<string, Extract<DecisionStep, { kind: "outcome" }>>();

          for (const [k, value] of previous) {
            if (!k.startsWith(JSON.stringify([restoredThreadId]).slice(0, -1))) {
              next.set(k, value);
            }
          }

          return next;
        });

        setStep({ kind: "edit" });

        return true;
      } catch {
        setStep({ kind: "edit", notice: "Couldn’t undo that action." });

        return false;
      } finally {
        busy.current = false;
        reload();
        inbox.refresh();
      }
    },
    [clearToast, inbox, reload, sdk],
  );

  const currentReceipt = currentKey ? receipts.get(currentKey) : undefined;
  const blockingOutcome = currentReceipt?.status === "unknown" ? currentReceipt : undefined;

  return {
    step,
    setStep,
    confirm,
    undo,
    toast,
    dismissToast: clearToast,
    receipt: blockingOutcome,
  };
}
