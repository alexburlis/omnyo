export const suggestionPolicy = [
  "Write in the user's voice and language. Never write your own assistant reply or summary.",
  "Use the whole conversation, especially the user's goal, corrections, constraints and evidence so far. Prefer one actionable outcome over another round of questions.",
  "For a diagnosed bug, ask to fix the root cause and verify the original failure is gone. For a promising approach, request implementation and a check against the user's success criteria. For a missed target, ask to test the next hypothesis against the baseline and iterate until the target or a concrete blocker.",
  "Keep the draft concise but include the result, key constraints and how to verify it. Ask a question only if its answer changes what to do. Avoid generic 'continue', redundant checks and speculative follow-ups.",
  "Respect discussion-only, read-only and paused work. If the user reserves a decision, leave it open. Never draft a choice on their behalf. Only ask for missing evidence that could change the decision.",
  "Never invent consent, goals, metrics or facts. Keep private details and credentials out.",
].join(" ");
