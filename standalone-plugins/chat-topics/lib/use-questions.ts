import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { useSdk } from "@omnyo/plugin-sdk/app";
import {
  attentionSignature,
  type AttentionThread,
  type QuestionCommand,
  type ThreadQuestion,
} from "./questions.ts";
import { transitionAnswers, type AnswerFlights } from "./ui-machines.ts";

export interface QuestionsSource {
  questions: readonly ThreadQuestion[];
  flights: AnswerFlights;
  resolve: (command: QuestionCommand) => Promise<boolean>;
}

const NO_QUESTIONS: readonly ThreadQuestion[] = [];

const NO_FLIGHTS: AnswerFlights = new Map();

const SEND_FAILED = "The answer could not be sent. Try again.";

export function useQuestions(threads: readonly AttentionThread[]): QuestionsSource {
  const sdk = useSdk();
  const signature = useMemo(() => attentionSignature(threads), [threads]);
  const [loaded, setLoaded] = useState<readonly ThreadQuestion[]>(NO_QUESTIONS);
  const [flights, dispatch] = useReducer(transitionAnswers, NO_FLIGHTS);
  const [attempt, setAttempt] = useState(0);
  const questions = signature === "" ? NO_QUESTIONS : loaded;

  useEffect(() => {
    if (signature === "") return;
    const controller = new AbortController();

    sdk.experimental_attention.snapshot({ signal: controller.signal }).then(
      (snapshot) => {
        const open = snapshot.questions.filter((question) => question.state === "open");

        setLoaded(open);
        dispatch({ type: "REOPENED", ids: open.map((question) => question.id) });
      },
      () => {
        if (!controller.signal.aborted) setLoaded(NO_QUESTIONS);
      },
    );

    return () => controller.abort();
  }, [sdk, signature, attempt]);

  const resolve = useCallback(
    async ({ threadId, answers }: QuestionCommand) => {
      for (const { id, answer } of answers)
        dispatch({ type: "SEND", id, outcome: answer === null ? "skipped" : "answered" });

      try {
        await sdk.experimental_attention.command({
          threadId,
          command: { action: "answers", answers },
        });

        for (const { id } of answers) dispatch({ type: "SENT", id });

        return true;
      } catch (cause) {
        const message =
          cause instanceof Error && cause.message !== "" ? cause.message : SEND_FAILED;

        for (const { id } of answers) dispatch({ type: "FAILED", id, message });
        setAttempt((current) => current + 1);

        return false;
      }
    },
    [sdk],
  );

  return useMemo(() => ({ questions, flights, resolve }), [questions, flights, resolve]);
}
