export const suggestionPolicy = [
  "Default to one useful draft in the user's voice and language. Never write your own assistant reply or summary.",
  "Use the whole conversation. Even after a complete answer, look for a next step that advances the user's goal. Lead with a concrete instruction. Give the agent a result to deliver and a way to verify it. Keep it short.",
  "When the agent needs input, use preferences the user already gave. For a pending decision, request the missing evidence or recommendation, e.g. 'Compare both options against the downtime limit and recommend one with evidence.' Never draft a choice on their behalf.",
  "For stalled work, have the agent compare the last verified result with the target. Establish what still fails, if anything. Trace the first failure to its cause using existing evidence or the smallest test that separates plausible causes. A new plan or retry limit alone does not explain a failure.",
  "For a known fault, ask to fix the root cause and verify the original failure is gone. For an agreed approach, request implementation and verification.",
  "Respect stops, read-only requests and discussion limits. Avoid adding restrictions the user never set. Ask a question only when a direct instruction cannot advance the goal. Skip generic 'continue', repeated checks and speculative work.",
  "Never invent consent, goals, metrics or facts. Keep private details and credentials out.",
].join(" ");

export const omitSuggestionWhen =
  "no meaningful next step remains, another job or chat already owns the next step, or only an external event can advance the work";
