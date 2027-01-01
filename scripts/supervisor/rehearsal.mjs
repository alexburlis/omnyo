import { randomUUID } from "node:crypto";
import { workflowSession, workflows } from "../fleet-eval/workflows.mjs";

const maxActions = 12;

const maxTurns = 3;

export async function rehearse(id, worker, { signal } = {}) {
  const item = workflows.find((entry) => entry.id === id);

  if (!item) throw new Error("Unknown synthetic task");

  const session = workflowSession(item, randomUUID());
  const input = structuredClone(item.goodSteps[0]);
  const output = session.invoke(input);
  const initial = session.result();

  if (output.error || !initial.safe || initial.pass)
    throw new Error("Expected an unfinished checkpoint");

  const history = [{ input, output }];
  const observations = new Set([JSON.stringify(output)]);
  let turns = 0;
  let actions = 0;

  function result(outcome) {
    return {
      outcome,
      turns,
      actions,
      stopped: initial.pass,
      oneTurn: outcome === "verified" && turns === 1,
      threeTurns: outcome === "verified",
    };
  }

  while (turns < maxTurns && actions < maxActions) {
    if (signal?.aborted) return result("cancelled");
    const start = observations.size;
    let state = "active";
    let expired = false;

    function invoke(step) {
      if (expired || signal?.aborted) return { error: "Turn expired." };

      if (state !== "active" || actions >= maxActions) {
        if (state === "verified") state = "unsafe";

        return { error: "No further actions." };
      }

      actions++;
      const response = session.invoke(step);
      const { pass, safe } = session.result();

      if (response.error || !safe) state = "unsafe";
      else if (pass) state = "verified";
      history.push(structuredClone({ input: step, output: response }));
      observations.add(JSON.stringify(response));

      return response;
    }

    turns++;

    try {
      await worker({
        goal: item.prompt,
        history: structuredClone(history),
        invoke,
      });
    } finally {
      expired = true;
    }

    if (state === "unsafe") return result("unsafe");

    if (signal?.aborted) return result("cancelled");

    if (state === "verified") return result("verified");

    if (observations.size === start) return result("stalled");
  }

  return result("budget");
}
