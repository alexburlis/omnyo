import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { useId, useState } from "react";

import type { InstanceView, StepView } from "../data/contract.js";
import { ACTIVE_STEP_STATUSES, displayStepStatus, stepStatusText } from "../data/projection.js";
import { Alert, Button, Dialog, ErrorAlert } from "../primitives.js";
import type { ControlState } from "./useControl.js";

const PENDING_LABEL = {
  pause: "Pausing…",
  "pause-after-step": "Pausing after this step…",
  resume: "Resuming…",
  stop: "Stopping…",
  "cancel-step": "Cancelling…",
  "mark-unknown": "Recording…",
} as const;

export function activeSteps(instance: InstanceView): StepView[] {
  return instance.steps.filter((step) => ACTIVE_STEP_STATUSES.includes(displayStepStatus(step)));
}

function stateTitle(instance: InstanceView, stateId: string): string {
  return instance.definition.states.find((state) => state.id === stateId)?.title ?? stateId;
}

type RunControlOverlay =
  | { kind: "none" }
  | { kind: "menu" }
  | { kind: "stop" }
  | { kind: "resume" };

export function RunControls({
  instance,
  control,
  onStartNew,
}: {
  instance: InstanceView;
  control: ControlState;
  onStartNew(): void;
}) {
  const [overlay, setOverlay] = useState<RunControlOverlay>({ kind: "none" });
  const menuId = useId();
  const pendingLabel = control.pending === null ? null : PENDING_LABEL[control.pending];
  const busy = control.pending !== null;
  const running = activeSteps(instance);

  const resume = async () => {
    if (await control.run({ kind: "resume" })) setOverlay({ kind: "none" });
  };

  return (
    <>
      {instance.lifecycle === "running" ? (
        <>
          <Button
            variant="primary"
            icon="Pause"
            pending={control.pending === "pause"}
            disabled={busy}
            onClick={() => void control.run({ kind: "pause" })}
          >
            {control.pending === "pause" ? pendingLabel : "Pause"}
          </Button>
          <div className="relative">
            <Button
              icon="MoreHorizontal"
              ariaLabel="More run controls"
              disabled={busy}
              onClick={() =>
                setOverlay((current) =>
                  current.kind === "menu" ? { kind: "none" } : { kind: "menu" },
                )
              }
            />
            {overlay.kind === "menu" ? (
              <div
                id={menuId}
                className="stm-menu stm-menu--end absolute top-[calc(100%+4px)] left-0 z-20 min-w-[220px] flex flex-col p-1 rounded-lg border border-border bg-popover text-popover-foreground"
                role="menu"
                aria-label="Run controls"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="stm-menu-item"
                  disabled={instance.pauseAfterStep}
                  onClick={() => {
                    setOverlay({ kind: "none" });
                    void control.run({ kind: "pause-after-step" });
                  }}
                >
                  <Icon name="Pause" aria-hidden />
                  <span>
                    {instance.pauseAfterStep
                      ? "Pausing after this step"
                      : "Pause after current step"}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="stm-menu-item stm-menu-item--danger"
                  onClick={() => setOverlay({ kind: "stop" })}
                >
                  <Icon name="Square" aria-hidden />
                  <span>Stop…</span>
                </button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
      {instance.lifecycle === "paused" ? (
        <>
          <Button
            variant="primary"
            icon="Play"
            pending={control.pending === "resume"}
            disabled={busy}
            onClick={() =>
              instance.expiredWhilePaused.length > 0
                ? setOverlay({ kind: "resume" })
                : void control.run({ kind: "resume" })
            }
          >
            {control.pending === "resume" ? pendingLabel : "Resume"}
          </Button>
          <Button icon="Square" disabled={busy} onClick={() => setOverlay({ kind: "stop" })}>
            Stop…
          </Button>
        </>
      ) : null}
      {instance.lifecycle === "stopping" ? (
        <span className="m-0 text-sm text-muted-foreground" role="status">
          Stopping… {running.length} step{running.length === 1 ? "" : "s"} ending
        </span>
      ) : null}
      {instance.lifecycle === "stopped" ||
      instance.lifecycle === "completed" ||
      instance.lifecycle === "failed" ? (
        <Button
          variant="primary"
          icon="Play"
          onClick={onStartNew}
          disabled={instance.unknownOutcomes.some((outcome) => outcome.blocksRestartIn !== null)}
          disabledReason={blockedReason(instance)}
        >
          Start new instance
        </Button>
      ) : null}
      <Dialog
        open={overlay.kind === "stop"}
        onOpenChange={(open) => setOverlay(open ? { kind: "stop" } : { kind: "none" })}
        title={`Stop this ${instance.machineName} instance?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOverlay({ kind: "none" })}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              pending={control.pending === "stop"}
              onClick={() =>
                void control.run({ kind: "stop" }).then((ok) => ok && setOverlay({ kind: "none" }))
              }
            >
              Stop instance
            </Button>
          </>
        }
      >
        <p className="m-0 text-sm">
          Running steps are cancelled. The instance can't be resumed; start a new one to run again.
        </p>
        {running.length > 0 ? (
          <ul className="m-0 pl-4 flex flex-col gap-1">
            {running.map((step) => (
              <li key={step.invocationId}>
                {stateTitle(instance, step.stateId)} · {stepStatusText(step, Date.now(), false)}
              </li>
            ))}
          </ul>
        ) : null}
        {control.error !== null && control.pending === null && overlay.kind === "stop" ? (
          <ErrorAlert error={control.error} />
        ) : null}
      </Dialog>
      <Dialog
        open={overlay.kind === "resume"}
        onOpenChange={(open) => setOverlay(open ? { kind: "resume" } : { kind: "none" })}
        title="Resume this instance?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOverlay({ kind: "none" })}>
              Cancel
            </Button>
            <Button
              variant="primary"
              pending={control.pending === "resume"}
              onClick={() => void resume()}
            >
              Resume
            </Button>
          </>
        }
      >
        <p className="m-0 text-sm">
          {instance.expiredWhilePaused.length} deadline
          {instance.expiredWhilePaused.length === 1 ? "" : "s"} passed while paused. Results that
          arrived before their deadline still count; the others time out and follow their timeout
          routes.
        </p>
        <ul className="m-0 pl-4 flex flex-col gap-1">
          {instance.expiredWhilePaused.map((stateId) => (
            <li key={stateId}>{stateTitle(instance, stateId)}</li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}

function blockedReason(instance: InstanceView): string | undefined {
  const blocking = instance.unknownOutcomes.find((outcome) => outcome.blocksRestartIn !== null);

  if (blocking === undefined) return undefined;

  return `Reconcile ${stateTitle(instance, blocking.stateId)} before starting again in ${blocking.blocksRestartIn ?? "this environment"}.`;
}

export function ControlError({ control }: { control: ControlState }) {
  if (control.error === null) return null;

  return <ErrorAlert error={control.error} onRetry={undefined} />;
}

export function PauseAfterStepNotice({ instance }: { instance: InstanceView }) {
  if (instance.lifecycle === "paused" && instance.pendingResultCount > 0)
    return (
      <Alert tone="info">
        Paused. {instance.pendingResultCount} result waiting; it's applied when you resume.
      </Alert>
    );

  return null;
}
