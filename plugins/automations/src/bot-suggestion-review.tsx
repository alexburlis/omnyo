import { useLayoutEffect, useRef, useState } from "react";
import { useSdk } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type {
  Card,
  Handoff,
  SuggestionRequest,
} from "./bot-suggestion-contract.js";

export const control =
  "min-h-7 h-auto min-w-0 max-w-full whitespace-normal text-xs max-sm:min-h-11 pointer-coarse:min-h-11 focus-visible:outline-2 focus-visible:outline-foreground";

type Receipt =
  | { kind: "work"; request: string }
  | { kind: "private"; decisionId: string };

type Review =
  | { kind: "choose" }
  | { kind: "loading" }
  | { kind: "confirm"; receipt: Receipt; lines: string[] }
  | { kind: "saving"; receipt: Receipt }
  | { kind: "unknown"; receipt: Receipt }
  | { kind: "result"; lines: string[]; key?: string };

function invalid(): never {
  throw new Error("Review unavailable");
}

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();

  return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : invalid();
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value : invalid();
}

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid();
}

function investigation(value: unknown): Review {
  const v = record(value);

  switch (v.kind) {
    case "held":
      return { kind: "result", lines: [text(v.reason), text(v.recovery)] };
    case "finding": {
      const r = record(v.review);

      return {
        kind: "confirm",
        receipt: { kind: "private", decisionId: text(r.decisionId) },
        lines: [
          text(v.bot) +
            " · " +
            text(v.project) +
            " · " +
            text(v.repo) +
            " #" +
            count(v.prNumber),
          text(v.head),
          ...list(v.checks).map(
            (c) =>
              text(record(c).name) + " · attempt " + count(record(c).attempt),
          ),
          ...list(v.evidence).map(text),
          "Read-only · " + text(r.host) + " · " + text(r.model),
          "One start · Up to " +
            count(r.reads) +
            " reads · " +
            count(r.wallMs) / 1000 +
            " seconds",
          "Only you · " + text(r.destination),
        ],
      };
    }

    case "running":
      return {
        kind: "result",
        lines: ["Investigation running · " + text(v.destination)],
      };
    case "report": {
      const report = record(v.report);

      return {
        kind: "result",
        lines: [
          v.historical ? "Earlier result" : "Private result",
          text(report.observed),
          text(report.likelyCause),
          text(report.uncertainty),
          text(report.next),
        ],
      };
    }

    case "patch":
      return {
        kind: "result",
        lines: [
          "Existing private patch · " + text(v.outcome),
          text(v.retained),
        ],
      };
    default:
      return invalid();
  }
}

function publication(value: unknown): Review {
  const v = record(value);

  if (v.hold !== null) return { kind: "result", lines: [text(v.hold)] };
  const fields = list(v.fields);

  if (!fields.length || !list(v.audience).length) invalid();

  return {
    kind: "confirm",
    receipt: { kind: "work", request: text(v.request) },
    lines: [
      text(v.project) + " · " + text(v.key),
      "Visible to " + list(v.audience).map(text).join(", "),
      ...fields.map(
        (f) => text(record(f).label) + " · " + text(record(f).after),
      ),
      "No worker starts. The private conversation stays private.",
    ],
  };
}

function created(value: unknown): Review {
  const key = text(record(value).key);

  return { kind: "result", lines: ["Created " + key], key };
}

export function SuggestionReview({
  card,
  request,
  handoff,
  onWorkIssued,
  close,
}: {
  card: Card;
  request: SuggestionRequest;
  handoff: Handoff;
  onWorkIssued(): void;
  close(): void;
}) {
  const sdk = useSdk();
  const heading = useRef<HTMLHeadingElement>(null);
  const [view, set] = useState<Review>({ kind: "choose" });
  const [destination, select] = useState("");
  const publishing = handoff.action === "publish";
  const busy = view.kind === "loading" || view.kind === "saving";
  const { check } = handoff;

  useLayoutEffect(() => {
    if (!busy) heading.current?.focus();
  }, [view, busy]);

  function investigate(
    action:
      | { kind: "review" | "status" }
      | { kind: "diagnose"; decisionId: string },
  ) {
    return sdk.plugins.callRpc({
      pluginId: "workspace-github",
      method: "privateInvestigation",
      input: { ...check, home: false, action },
      outputSchema: { parse: investigation },
    });
  }

  async function review() {
    set({ kind: "loading" });

    try {
      if (!publishing) {
        set(await investigate({ kind: "review" }));

        return;
      }

      const { watchId, head, epoch, revision } = check;
      set(
        await sdk.plugins.callRpc({
          pluginId: "tasks",
          method: "workReview",
          input: {
            projectId: destination,
            appProjectId: request.target.projectId,
            action: {
              kind: "create",
              title: "Investigate " + card.title,
              owner: null,
              summary: null,
              milestone: null,
              proposal: null,
              source: {
                kind: "finding",
                watchId,
                head,
                epoch,
                selected: [revision],
                suggestion: { ...request, pin: card.pin },
              },
            },
          },
          outputSchema: { parse: publication },
        }),
      );
    } catch {
      set({
        kind: "result",
        lines: [
          "Evidence or access changed. Close and refresh to review again.",
        ],
      });
    }
  }

  async function confirm(receipt: Receipt, lookup: boolean) {
    set({ kind: "saving", receipt });

    try {
      if (receipt.kind === "private") {
        set(
          await investigate(
            lookup
              ? { kind: "status" }
              : { kind: "diagnose", decisionId: receipt.decisionId },
          ),
        );
      } else {
        if (!lookup) onWorkIssued();
        set(
          await sdk.plugins.callRpc({
            pluginId: "tasks",
            method: lookup ? "workReceipt" : "workAccept",
            input: { request: receipt.request },
            outputSchema: {
              parse(value): Review {
                if (!lookup) return created(value);
                const outcome = record(value);

                return outcome.state === "complete"
                  ? created(outcome.result)
                  : { kind: "unknown", receipt };
              },
            },
          }),
        );
      }
    } catch {
      set({ kind: "unknown", receipt });
    }
  }

  return (
    <section
      className="space-y-3 [overflow-wrap:anywhere]"
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !busy &&
          e.target instanceof HTMLElement &&
          e.target.tagName !== "SELECT"
        ) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <h3 ref={heading} tabIndex={-1} className="font-medium">
        {publishing ? "Share with Work" : "Private investigation"} ·{" "}
        {card.title}
      </h3>
      <p>{card.change}</p>
      {view.kind === "choose" && publishing && (
        <label className="block">
          Work project
          <select
            className={
              control + " block w-full rounded-md border bg-background"
            }
            value={destination}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">Select a linked project</option>
            {handoff.destinations.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {view.kind === "choose" && !publishing && (
        <p>
          Check the host, model and limits before starting. This review uses no
          model.
        </p>
      )}
      {"lines" in view &&
        view.lines.map((line, i) => (
          <p key={i} className="whitespace-pre-wrap">
            {line}
          </p>
        ))}
      {view.kind === "result" && view.key && (
        <a
          className={control + " inline-flex underline"}
          href={"/plugins/tasks/tasks/task/" + encodeURIComponent(view.key)}
        >
          Open {view.key}
        </a>
      )}
      <p role="status">
        {view.kind === "loading"
          ? "Checking access…"
          : view.kind === "saving"
            ? "Checking the result…"
            : view.kind === "unknown"
              ? "Outcome unknown. Check the original request before trying again."
              : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        {view.kind === "choose" && (
          <Button
            className={control}
            disabled={publishing && !destination}
            onClick={() => void review()}
          >
            {publishing ? "Review Work item" : "Review limits"}
          </Button>
        )}
        {view.kind === "confirm" && (
          <Button
            className={control}
            onClick={() => void confirm(view.receipt, false)}
          >
            {publishing ? "Create Work item" : "Start private investigation"}
          </Button>
        )}
        {view.kind === "unknown" && (
          <Button
            className={control}
            onClick={() => void confirm(view.receipt, true)}
          >
            Check outcome
          </Button>
        )}
        <Button
          variant="outline"
          className={control}
          disabled={busy}
          onClick={close}
        >
          {view.kind === "result" || view.kind === "unknown"
            ? "Close"
            : "Cancel"}
        </Button>
      </div>
    </section>
  );
}
