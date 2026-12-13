import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";

import type { InvestigationView } from "@omnyo/plugin-sdk";

export type { InvestigationView } from "@omnyo/plugin-sdk";

type Scope = Extract<InvestigationView, { kind: "finding" }>["review"];

type Report = Extract<InvestigationView, { kind: "report" }>["report"];

type Action =
  | { kind: "diagnose" | "fix"; decisionId: string; head: string }
  | { kind: "preview"; head: string }
  | { kind: "refresh" };

type Props = { view: InvestigationView; onAction(action: Action): Promise<void> };

const button =
  "min-h-7 h-auto max-w-full whitespace-normal text-xs max-sm:min-h-11 pointer-coarse:min-h-11";

function Limits({ scope }: { scope: Scope }) {
  return (
    <div>
      <p>Private result in {scope.destination}</p>
      <p>
        {scope.model} on {scope.host} · One start · Up to {scope.reads} reads and{" "}
        {scope.wallMs / 1000} seconds
      </p>
    </div>
  );
}

function Diagnosis({ report }: { report: Report }) {
  const proof = report.reproduction;

  return (
    <div className="space-y-1">
      <h3 className="font-semibold">Private report</h3>
      <p>Observed failure · {report.observed}</p>
      <p>
        Likely cause · {report.classification} · {report.likelyCause}
      </p>
      <p>Uncertainty · {report.uncertainty}</p>
      {proof.kind === "skipped" ? (
        <p>Reproduction skipped · {proof.reason}</p>
      ) : (
        <p>
          {proof.kind === "reproduced" ? "Reproduced" : "Not reproduced"} ·{" "}
          {JSON.stringify(proof.command.argv)} · {proof.command.outcome} at {proof.command.tree}
        </p>
      )}
      <p>Next step · {report.next}</p>
    </div>
  );
}

export function InvestigationPanel({ view, onAction }: Props) {
  const key =
    view.kind === "held"
      ? "held"
      : JSON.stringify([
          view.repo,
          view.prNumber,
          view.head,
          view.kind,
          view.checks.map((check) => check.revision),
          view.kind === "report" && view.edit?.decisionId,
          view.kind === "finding" && view.review.decisionId,
          "historical" in view && view.historical,
        ]);

  return <InvestigationBody key={key} view={view} onAction={onAction} />;
}

function InvestigationBody({ view, onAction }: Props) {
  const [review, setReview] = useState(false);
  const title = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const busy = useRef(false);
  const [phase, setPhase] = useState<"ready" | "pending" | "unknown" | "sent">("ready");
  useLayoutEffect(() => {
    if (review) heading.current?.focus();
  }, [review]);

  function close() {
    setReview(false);
    opener.current?.focus();
  }

  async function send(action: Action) {
    if (busy.current) return;
    busy.current = true;
    setPhase("pending");

    try {
      await onAction(action);
      setPhase(action.kind === "preview" || action.kind === "refresh" ? phase : "sent");
    } catch {
      setPhase("unknown");
    } finally {
      busy.current = false;
    }
  }

  const disabled = phase !== "ready";
  const historical = "historical" in view && view.historical;
  const fix = view.kind === "report" && !historical ? view.edit : null;

  return (
    <section
      className="min-w-0 space-y-2 text-xs text-foreground [overflow-wrap:anywhere]"
      aria-label="Private investigation"
    >
      {view.kind === "held" ? (
        <p>
          {view.reason} {view.recovery}
        </p>
      ) : (
        <>
          <p className="font-medium">
            {view.bot} · {view.project} · {view.repo} #{view.prNumber}
          </p>
          {historical && (
            <p>Historical result. Refresh the checks to review a new investigation.</p>
          )}
          <p>
            Commit <code>{view.head}</code>
          </p>
          {view.checks.map((check) => (
            <a
              key={check.revision}
              className="flex min-h-7 items-center underline pointer-coarse:min-h-11"
              href={check.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {check.name} · Attempt {check.attempt} · View evidence
            </a>
          ))}
        </>
      )}
      {view.kind === "finding" && (
        <>
          <h3 className="font-semibold">Investigate this failure?</h3>
          <p>Read-only access verified · {view.evidence.join(", ")}</p>
          <p>{view.checkout ?? "No checkout needed"}. No edits or sharing.</p>
          <Limits scope={view.review} />
          <Button
            className={button}
            disabled={disabled}
            onClick={() =>
              send({ kind: "diagnose", decisionId: view.review.decisionId, head: view.head })
            }
          >
            Investigate once
          </Button>
        </>
      )}
      {view.kind === "running" && (
        <p>
          {view.mode === "fix" ? "Preparing a local fix" : "Investigating"} · Private result in{" "}
          {view.destination}
        </p>
      )}
      {view.kind === "report" && (
        <>
          <Diagnosis report={view.report} />
          {!historical && view.editHold && <p>{view.editHold}</p>}
          {!historical && (
            <div className="flex flex-wrap gap-2">
              {fix && (
                <Button
                  ref={opener}
                  className={button}
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setReview(true)}
                >
                  Request a local fix
                </Button>
              )}
              {view.canShare && (
                <Button
                  className={button}
                  variant="outline"
                  disabled={disabled || review}
                  onClick={() => send({ kind: "preview", head: view.head })}
                >
                  Share with Work
                </Button>
              )}
            </div>
          )}
          {review && fix && (
            <section
              aria-labelledby={title}
              className="space-y-2 border-t pt-2"
              onKeyDown={(event) => {
                if (event.key === "Escape" && phase === "ready") {
                  event.stopPropagation();
                  close();
                }
              }}
            >
              <h3 id={title} ref={heading} tabIndex={-1} className="font-semibold">
                Allow a local fix?
              </h3>
              <p>
                Isolated checkout · {fix.checkout} at {view.head}
              </p>
              <p>Only these files may change · {fix.files.join(", ")}</p>
              {fix.tests.map((argv) => (
                <p key={JSON.stringify(argv)}>
                  Run <code>{JSON.stringify(argv)}</code>
                </p>
              ))}
              <Limits scope={fix} />
              <p>Keep the patch privately in {fix.retain}. Nothing will be pushed.</p>
              <div className="flex flex-wrap gap-2">
                <Button className={button} variant="outline" disabled={disabled} onClick={close}>
                  Keep report only
                </Button>
                <Button
                  className={button}
                  disabled={disabled}
                  onClick={() => send({ kind: "fix", decisionId: fix.decisionId, head: view.head })}
                >
                  Allow local fix
                </Button>
              </div>
            </section>
          )}
        </>
      )}
      {view.kind === "patch" && (
        <>
          <h3 className="font-semibold">Private patch · {view.outcome}</h3>
          <p>
            Retained in {view.retained} · {view.files.join(", ")}
          </p>
          <p>
            Diff digest <code>{view.diffDigest}</code>
          </p>
          <p>
            Resulting tree <code>{view.tree}</code>
          </p>
          {view.tests.map((test) => (
            <p key={JSON.stringify(test.argv)}>
              {JSON.stringify(test.argv)} · {test.outcome} at {test.tree}
            </p>
          ))}
          {view.publication ? (
            <a
              href={"https://github.com/" + view.repo + "/pull/" + view.publication.number}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open draft PR #{view.publication.number}
            </a>
          ) : (
            <p>Publishing requires a separate review.</p>
          )}
        </>
      )}
      <p role="status">
        {phase === "pending"
          ? "Checking the request…"
          : phase === "unknown"
            ? "Outcome unknown. Refresh before trying again."
            : phase === "sent"
              ? "Request recorded. Check its progress."
              : ""}
      </p>
      {(view.kind === "held" ||
        historical ||
        phase === "unknown" ||
        phase === "sent" ||
        view.kind === "running") && (
        <Button
          className={button}
          disabled={phase === "pending"}
          variant="outline"
          onClick={() => send({ kind: "refresh" })}
        >
          Refresh status
        </Button>
      )}
    </section>
  );
}
