import { useEffect, useRef, useState } from "react";
import { experimental_useAppNavigate, useSdk } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { HomeTarget } from "./bot-home-contract.js";

function isAssignment(row: unknown): row is { target: HomeTarget } {
  if (!row || typeof row !== "object" || !("target" in row)) return false;
  const { target } = row;

  return (
    !!target &&
    typeof target === "object" &&
    "projectId" in target &&
    typeof target.projectId === "string" &&
    "assignmentId" in target &&
    typeof target.assignmentId === "string" &&
    "generation" in target &&
    typeof target.generation === "number" &&
    Number.isSafeInteger(target.generation) &&
    target.generation > 0
  );
}

const assignments = {
  parse(value: unknown): { target: HomeTarget }[] {
    if (!Array.isArray(value) || !value.every(isAssignment))
      throw new Error("Invalid Memory assignments.");

    return value;
  },
};

const setup = {
  missing: "Memory is not installed. Review setup to start saving facts.",
  disabled: "Memory is disabled. Enable it to review knowledge.",
  incompatible:
    "This version of Memory can’t show bot knowledge. Check for an update.",
  untrusted:
    "Omnyo can’t verify this Memory installation. Check its publisher.",
  unavailable:
    "Private knowledge is unavailable. Check Memory and your access.",
  stale:
    "This assignment changed or is no longer available. Reopen the bot to check access.",
};

export async function inspectMemory(
  sdk: ReturnType<typeof useSdk>,
  signal: AbortSignal,
  target?: HomeTarget,
) {
  try {
    const { plugins } = await sdk.plugins.list({ signal });
    const memory = plugins.find((p) => p.id === "memory");

    if (!memory || memory.status === "missing") return "missing";

    if (!memory.enabled || memory.status === "disabled") return "disabled";

    if (
      memory.isOrphanedBuiltin ||
      (!memory.official && memory.provenance !== "builtin")
    )
      return "untrusted";

    if (
      memory.status === "incompatible" ||
      !memory.app.hasApp ||
      !memory.app.bundle?.compatible
    )
      return "incompatible";

    if (memory.status !== "running" || signal.aborted) return "unavailable";

    const choices = await sdk.plugins.callRpc({
      pluginId: "memory",
      method: "botMemoryTargets",
      input: null,
      outputSchema: assignments,
      signal,
    });

    if (
      target &&
      !choices.some(
        ({ target: t }) =>
          t.projectId === target.projectId &&
          t.assignmentId === target.assignmentId &&
          t.generation === target.generation,
      )
    )
      return "stale";

    return "ready";
  } catch {
    return "unavailable";
  }
}

const action =
  "min-h-7 h-auto max-w-full whitespace-normal max-sm:min-h-11 pointer-coarse:min-h-11";

export function BotKnowledgeLink({
  target,
  turnId,
  question,
}: {
  target: HomeTarget;
  turnId?: string;
  question?: number;
}) {
  const sdk = useSdk();
  const nav = experimental_useAppNavigate();

  const [state, setState] = useState<"idle" | "checking" | keyof typeof setup>(
    "idle",
  );

  const current = useRef<AbortController | null>(null);
  useEffect(
    () => () => current.current?.abort(),
    [target.projectId, target.assignmentId, target.generation],
  );

  async function open() {
    current.current?.abort();
    const check = new AbortController();
    current.current = check;
    setState("checking");
    const result = await inspectMemory(sdk, check.signal, target);

    if (check.signal.aborted) return;
    const go = nav.experimental_navigateToPath;

    if (result !== "ready" || !go) {
      setState(result === "ready" ? "unavailable" : result);

      return;
    }

    const route = [
      target.projectId,
      target.assignmentId,
      String(target.generation),
    ]
      .map(encodeURIComponent)
      .join("/");

    setState("idle");
    go(
      "/plugins/memory/knowledge/" +
        route +
        (turnId ? "/turn/" + encodeURIComponent(turnId) : ""),
    );
  }

  return (
    <div className="space-y-2">
      <Button
        className={action}
        type="button"
        variant="outline"
        aria-label={
          turnId ? "What reached this turn? Question " + question : undefined
        }
        disabled={state === "checking"}
        onClick={open}
      >
        {state === "checking"
          ? "Checking access…"
          : turnId
            ? "What reached this turn?"
            : "Open knowledge and history"}
      </Button>
      {state !== "idle" && state !== "checking" && (
        <div>
          <p role="status">{setup[state]} No missed turns will be replayed.</p>
          {state !== "stale" && nav.experimental_navigateToPath && (
            <Button
              type="button"
              variant="link"
              className={action}
              onClick={() =>
                nav.experimental_navigateToPath?.(
                  state === "missing"
                    ? "/plugins/memory?listing=omnyo-official"
                    : "/plugins/memory?configure=memory",
                )
              }
            >
              Review Memory setup
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
