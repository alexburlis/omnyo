import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSdk } from "@omnyo/plugin-sdk/app";
import {
  decisionKey,
  exactQuestions,
  questionCommand,
  type DecisionRow,
  type Draft,
  type InboxOperation,
} from "./decision-inbox.ts";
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

export type DecisionStep =
  | { kind: "edit"; notice?: string }
  | { kind: "review"; key: string }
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

export function useDecisionReview(
  inbox: InboxSource,
  reload: () => void,
  currentKey: string | null,
) {
  const sdk = useSdk();
  const [step, setStep] = useState<DecisionStep>({ kind: "edit" });

  const [receipts, setReceipts] = useState<
    ReadonlyMap<string, Extract<DecisionStep, { kind: "outcome" }>>
  >(new Map());

  const busy = useRef(false);
  const latest = useRef(currentKey);

  useLayoutEffect(() => {
    latest.current = currentKey;

    return () => {
      latest.current = null;
    };
  }, [currentKey]);

  useEffect(() => {
    if (step.kind === "review" && currentKey !== step.key)
      setStep({ kind: "edit", notice: "This decision changed. Check the current details." });
  }, [currentKey, step]);

  async function confirm({ key, target, row, items, drafts, operation }: Submission) {
    if (
      busy.current ||
      (step.kind === "review"
        ? key !== step.key
        : step.kind !== "edit" ||
          (operation?.request.action !== "accept-proposal" &&
            operation?.request.action !== "deny-proposal")) ||
      latest.current !== key ||
      receipts.has(key)
    )
      return;

    busy.current = true;
    setStep({ kind: "sending", key });
    let sent = false;

    function finish(status: "accepted" | "unknown", message: string) {
      const result: Extract<DecisionStep, { kind: "outcome" }> = {
        kind: "outcome",
        key,
        target,
        status,
        message,
      };

      setStep(result);
      setReceipts((previous) => new Map(previous).set(key, result));
    }

    function changed() {
      setStep({ kind: "edit", notice: "This decision changed. Check the current details." });
    }

    try {
      if (operation) {
        sent = true;
        const result = await inbox.act(operation.request);

        if (result.kind === "done")
          finish(
            "accepted",
            operation.request.action === "accept-proposal"
              ? "Approved."
              : operation.request.action === "deny-proposal"
                ? "Denied."
                : operation.request.action === "archive"
                  ? "Chat archived."
                  : operation.request.action === "resume"
                    ? "Resume requested."
                    : "Result reviewed.",
          );
        else if (result.kind === "updated") changed();
        else if (result.kind === "refused") setStep({ kind: "edit", notice: result.message });
        else finish("unknown", "Couldn’t confirm the result. Check the chat before trying again.");

        return;
      }

      const command = questionCommand(items, drafts);

      if (!command) return changed();

      const fresh = await sdk.experimental_attention.snapshot();
      const open = exactQuestions(row.entry, fresh.questions);

      if (latest.current !== key || decisionKey(row.entry, open) !== key) return changed();

      sent = true;
      await sdk.experimental_attention.command({
        threadId: command.threadId,
        command: { action: "answers", answers: command.answers },
      });
      finish("accepted", "Answer sent.");
    } catch {
      if (sent) finish("unknown", "Delivery is unconfirmed. Check the chat before trying again.");
      else setStep({ kind: "edit", notice: "Couldn’t verify the question. Nothing was sent." });
    } finally {
      busy.current = false;
      reload();
      inbox.refresh();
    }
  }

  return { step, setStep, confirm, receipt: currentKey ? receipts.get(currentKey) : undefined };
}
