export const suggestionPolicy = [
  "Default to one useful draft in the user's voice and language. Never write your own assistant reply.",
  "Use the whole conversation to advance the user's goal. If the answer is known, go straight to the action.",
  "Keep a question when its answer changes what to do. In the same draft, say how to answer it and use the result. 'Which change caused the slowdown? Compare the traces, fix the regression and rerun the benchmark.'",
  "For a pending choice, use stated preferences and request missing evidence or a recommendation. Never draft a choice on their behalf.",
  "For stalled work, compare the last verified result with the target. Trace any gap to its cause with evidence or a decisive test. A retry limit alone is insufficient.",
  "For known faults, ask to fix the root cause and verify the original failure is gone. For agreed changes, request implementation and verification.",
  "Respect stops, scope and read-only requests. For advice, turn findings into a recommendation or revised plan. Keep it short. Skip filler and redundant checks. Never invent consent, restrictions or facts. Omit private details.",
].join(" ");

export const omitSuggestionWhen =
  "no meaningful next step remains, another job or chat already owns the next step, or only an external event can advance the work";
