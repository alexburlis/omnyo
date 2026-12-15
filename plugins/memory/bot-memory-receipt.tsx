import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { LearningPolicy } from "./bot-memory-turn.js";
import type { TurnReceipt } from "./bot-memory-context.js";
import type { Head } from "./bot-memory-contract.js";

const controls = [
  ["automatic", "Save automatically"],
  ["recall", "Recall relevant knowledge"],
  ["remember", "Allow explicit Remember"],
  ["reflection", "Review changes with reflection"],
] as const;

export function BotLearningControls({
  project,
  value,
  allowed,
  onChange,
  disabled = false,
}: {
  project: string;
  value: LearningPolicy;
  disabled?: boolean;
  allowed: LearningPolicy;
  onChange(next: LearningPolicy): void;
}) {
  return (
    <fieldset className="min-w-0 text-sm [overflow-wrap:anywhere]">
      <legend>Learning · {project}</legend>
      {controls.map(([key, label]) => (
        <label
          key={key}
          className="flex min-h-7 items-center gap-2 max-sm:min-h-11 pointer-coarse:min-h-11"
        >
          <Checkbox
            checked={value[key] && allowed[key]}
            disabled={disabled || !allowed[key]}
            onCheckedChange={(v) => onChange({ ...value, [key]: v === true })}
          />
          {label}
          {!allowed[key] && " · Restricted by policy"}
        </label>
      ))}
      {value.automatic && allowed.automatic && (
        <p>Only verified private work can teach this bot automatically.</p>
      )}
    </fieldset>
  );
}

const action =
  "h-auto min-h-7 max-w-full whitespace-normal text-left max-sm:min-h-11 pointer-coarse:min-h-11";

type Feedback =
  | { kind: "idle" }
  | { kind: "sending"; id: string }
  | { kind: "failed" | "saved"; message: string };

export function BotMemoryReceipt({
  receipt,
  onWrong,
  onOpen,
  initiallyOpen = false,
}: {
  receipt: TurnReceipt;
  initiallyOpen?: boolean;
  onWrong(ref: Head): Promise<void>;
  onOpen(ref: Head): void;
}) {
  const panel = useId();
  const [open, setOpen] = useState(initiallyOpen);
  const [feedback, setFeedback] = useState<Feedback>({ kind: "idle" });
  const trigger = useRef<HTMLButtonElement>(null);
  const { items, project, usage, invalid, uncertain, omitted } = receipt;

  async function wrong(ref: Head) {
    if (feedback.kind === "sending") return;
    setFeedback({ kind: "sending", id: ref.id });

    try {
      await onWrong(ref);
      setFeedback({
        kind: "saved",
        message: "Excluded from this task. The fact stays in Knowledge.",
      });
    } catch {
      setFeedback({
        kind: "failed",
        message: "Feedback unconfirmed. Reopen this turn to check.",
      });
    }
  }

  return (
    <section
      className="min-w-0 text-sm [overflow-wrap:anywhere]"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      {receipt.learned.map(({ id, summary, version, deletionGeneration }) => (
        <Button
          key={id}
          type="button"
          className={action}
          variant="ghost"
          onClick={() => onOpen({ id, version, deletionGeneration })}
        >
          Learned · {summary} · v{version}
        </Button>
      ))}
      <Button
        ref={trigger}
        type="button"
        className={action}
        variant="ghost"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
      >
        What reached this turn?
      </Button>
      <div
        hidden={!open}
        id={panel}
        className={open ? "grid min-w-0 gap-2" : undefined}
      >
        <p>
          {project} ·{" "}
          {items.length
            ? "Provided to this turn"
            : invalid
              ? "Evidence changed"
              : uncertain
                ? "Delivery unconfirmed"
                : "No memory used"}
        </p>
        {invalid && (
          <p>
            Previous knowledge is unavailable. Start a clean context to
            continue.
          </p>
        )}
        {uncertain && <p>Check delivery before retrying.</p>}
        {omitted && (
          <p>
            {omitted}
            {omitted === "Conflicting knowledge withheld" &&
              ". Review the disagreement in Knowledge."}
          </p>
        )}
        {receipt.incomplete > 0 && (
          <p>Detail incomplete. Open the full entry in Knowledge.</p>
        )}
        {items.map(
          ({
            id,
            version,
            deletionGeneration,
            kind,
            reason,
            summary,
            feedback: outcome,
            source,
            revision,
          }) => {
            const ref = { id, version, deletionGeneration };

            return (
              <article key={id + version + kind} className="grid min-w-0 gap-1">
                <p>{summary}</p>
                <p>Why this memory? {reason}</p>
                <p>
                  {source} · {revision}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className={action}
                    aria-label={"Open " + summary + " " + kind + " v" + version}
                    onClick={() => onOpen(ref)}
                  >
                    View {kind} v{version}
                  </Button>
                  {kind === "summary" && (
                    <Button
                      type="button"
                      variant="ghost"
                      className={action}
                      aria-label={"Wrong for this task · " + summary + " " + id}
                      disabled={
                        outcome === "wrong" ||
                        feedback.kind === "sending" ||
                        feedback.kind === "failed"
                      }
                      onClick={() => void wrong(ref)}
                    >
                      {outcome === "wrong"
                        ? "Excluded from this task"
                        : "Wrong for this task"}
                    </Button>
                  )}
                </div>
              </article>
            );
          },
        )}
        <p className="text-muted-foreground">
          Allowance spent · {usage.summaries} summaries · {usage.characters}{" "}
          characters · {usage.detail} detail characters · {usage.bytes} bytes ·{" "}
          {Math.ceil(receipt.elapsed)} ms
        </p>
      </div>
      <span role="status">{"message" in feedback && feedback.message}</span>
    </section>
  );
}
