import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Finding } from "./bot-maintenance-proposals.js";
import type { Review, Status } from "./bot-maintenance.js";

const hit = "min-h-7 pointer-coarse:min-h-11 whitespace-normal";

export const messages: Record<Status, string> = {
  disabled: "Off. Previous decisions are saved.",
  checking: "Checking the selected sources.",
  prepared: "Checking included usage before sending.",
  sent: "One call was admitted. Awaiting confirmation.",
  unresolved:
    "One call was counted. The result is unknown. Check the receipt before retrying.",
  withdrawn: "Access changed after sending. The result was withheld.",
  invalid: "The result did not match the reviewed evidence.",
  unavailable: "Skipped. Check the host, source and State Machines connection.",
  quota:
    "Skipped. Included usage could not be verified. Check the selected subscription.",
  manual: "Skipped so manual work could run first.",
  paused: "Skipped while paused.",
  busy: "Skipped because the host was busy.",
  revoked: "Access changed. Review the assignment before resuming.",
  oversize: "Review this group manually. It exceeds the input limit.",
  unchanged: "No new changes to review.",
  review: "Check the flagged evidence. No model call was made.",
  staged: "Review each proposed change in Knowledge.",
  suppressed: "Previously rejected changes stayed hidden.",
  ranked: "Suggestions were reordered.",
  "no-change": "No edits were proposed.",
  conflict: "The evidence changed. Review the current version.",
};

export type SchedulePreview = {
  review: Review;
  accountName: string;
  next: [number, number, number];
};

export function Schedule({ value }: { value: SchedulePreview }) {
  const { review, next, accountName } = value;

  const formatter = new Intl.DateTimeFormat(undefined, {
    timeZone: review.timezone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "shortOffset",
  });

  return (
    <>
      <p>
        Codex · {accountName} · {review.model} on {review.hostId}
      </p>
      <p>
        Weekly at {review.time} · {review.timezone}
      </p>
      <ol aria-label="Next three checks">
        {next.map((time) => (
          <li key={time}>{formatter.format(time)}</li>
        ))}
      </ol>
      <p>
        Up to one included call per check. Unknown allowance skips the check.
      </p>
    </>
  );
}

type Settings = {
  project: string;
  recipient: string;
  proposed: SchedulePreview;
  current: SchedulePreview | null;
  status: Status;
  findings?: Finding[];
  onReview: () => void;
  onStop: () => void;
};

export function MaintenanceSetting({
  project,
  recipient,
  proposed,
  current,
  status,
  findings,
  onReview,
  onStop,
}: Settings) {
  const [open, setOpen] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const name =
    proposed.review.action === "cleanup"
      ? "Memory cleanup"
      : "Suggestion ranking";

  useLayoutEffect(() => {
    if (open) title.current?.focus();
  }, [open]);

  function close() {
    setOpen(false);
    button.current?.focus();
  }

  return (
    <section
      className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <h3 className="font-semibold">
        {name} · {current ? "On" : "Off"}
      </h3>
      <p>
        {project} · Private to {recipient}
      </p>
      <p>
        {proposed.review.action === "cleanup"
          ? "Propose edits to changed memories. Each needs your approval."
          : "Reorder the same suggestions. Memory stays unchanged."}
      </p>
      {current && <Schedule value={current} />}
      {proposed.review.action === "ranking" && (
        <details>
          <summary className={hit}>How suggestions are ordered</summary>
          <p>
            Ranking weighs urgency and impact. If it fails, you see the original
            order.
          </p>
        </details>
      )}
      {proposed.review.action === "cleanup" && !!findings?.length && (
        <ul aria-label="Evidence to review">
          {findings.map((f) => (
            <li key={JSON.stringify(f)}>
              {f.id} · {f.issue}
            </li>
          ))}
        </ul>
      )}
      <p role="status">
        {messages[status]}
        {status === "invalid" && proposed.review.action === "ranking"
          ? " Showing the original deterministic order."
          : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          ref={button}
          className={hit}
          variant="outline"
          aria-expanded={open}
          onClick={() => {
            if (open) close();
            else setOpen(true);
          }}
        >
          Review {name.toLowerCase()}
        </Button>
        {current && (
          <Button className={hit} variant="ghost" onClick={onStop}>
            Turn off {name.toLowerCase()}
          </Button>
        )}
      </div>
      {open && (
        <div className="space-y-2">
          <h4 ref={title} tabIndex={-1}>
            Proposed {name.toLowerCase()}
          </h4>
          <Schedule value={proposed} />
          <div className="flex flex-wrap gap-2">
            <Button className={hit} onClick={onReview}>
              {current ? "Update" : "Enable"} {name.toLowerCase()}
            </Button>
            <Button className={hit} variant="ghost" onClick={close}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
