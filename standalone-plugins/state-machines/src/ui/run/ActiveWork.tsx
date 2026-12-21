import {
  experimental_copyToClipboard as copyToClipboard,
  experimental_useAppNavigate,
} from "@omnyo/plugin-sdk/app";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import { useId, useState } from "react";

import {
  formatPlainValue,
  isMeaningfulRuntimeValue,
  parseDisplayJson,
  summarizeConfigValues,
} from "../attention/plain-copy.js";
import type { InstanceView, StepView } from "../data/contract.js";
import { displayStepStatus, formatRelativeDuration, stepStatusText } from "../data/projection.js";
import { IconButton, KvGrid, KvRow } from "../inspector/fields.js";
import { Button, Dialog, ErrorAlert, formatAbsolute } from "../primitives.js";
import { activeSteps } from "./RunControls.js";
import type { ControlState } from "./useControl.js";

function stateTitle(instance: InstanceView, stateId: string): string {
  return instance.definition.states.find((state) => state.id === stateId)?.title ?? stateId;
}

type StepDialog =
  | { kind: "none" }
  | { kind: "cancel"; step: StepView }
  | { kind: "mark-unknown"; step: StepView };

export function ActiveWork({
  instance,
  control,
  now,
  frozen,
  onOpenOutput,
}: {
  instance: InstanceView;
  control: ControlState;
  now: number;
  frozen: boolean;
  onOpenOutput(step: StepView): void;
}) {
  const navigate = experimental_useAppNavigate();
  const [dialog, setDialog] = useState<StepDialog>({ kind: "none" });
  const steps = activeSteps(instance);

  return (
    <section className="stm-card" aria-labelledby="stm-active-work">
      <h2 id="stm-active-work" className="stm-card-title">
        Active work
      </h2>
      {steps.length === 0 ? <p className="stm-empty-text">No work running.</p> : null}
      {steps.length > 0 ? (
        <ul className="stm-work-list">
          {steps.map((step) => {
            const display = displayStepStatus(step);

            const title = stateTitle(instance, step.stateId);

            return (
              <ResourceContextMenu
                key={step.attemptId}
                label={title}
                items={[
                  ...(step.threadId !== null
                    ? [
                        {
                          label: "Open thread",
                          icon: "MessageSquare" as const,
                          onSelect: () =>
                            step.threadId !== null &&
                            navigate.toThread(step.threadId, { split: true }),
                        },
                      ]
                    : []),
                  ...(step.kind === "command"
                    ? [
                        {
                          label: "Output",
                          icon: "FileText" as const,
                          onSelect: () => onOpenOutput(step),
                        },
                      ]
                    : []),
                  ...(display !== "cancelling" &&
                  display !== "uncertain" &&
                  instance.lifecycle !== "stopped"
                    ? [
                        {
                          label: "Cancel step",
                          icon: "X" as const,
                          tone: "destructive" as const,
                          onSelect: () => setDialog({ kind: "cancel", step }),
                        },
                      ]
                    : []),
                  {
                    label: "Copy step title",
                    icon: "Copy",
                    onSelect: () => void copyToClipboard({ text: title }),
                  },
                  {
                    label: "Copy attempt ID",
                    icon: "Copy",
                    onSelect: () => void copyToClipboard({ text: step.attemptId }),
                  },
                ]}
                shouldOpen={(event) => isContainerContextMenuTarget(event.target, "button")}
              >
                <li className={`stm-work stm-work--${display}`}>
                  <div className="stm-work-main">
                    <span className="stm-work-dot" aria-hidden="true" />
                    <div className="stm-work-text">
                      <span className="stm-work-title">{title}</span>
                      <span className="stm-work-status">{stepStatusText(step, now, frozen)}</span>
                      <span className="stm-work-meta">
                        {step.kind === "agent" ? "Agent" : "Command"} · attempt {step.attempt}/
                        {step.maxAttempts} · {step.environmentLabel}
                        {step.deadlineAt === null ? null : (
                          <>
                            {" · "}
                            <time
                              dateTime={formatAbsolute(step.deadlineAt)}
                              title={formatAbsolute(step.deadlineAt)}
                            >
                              {step.deadlineAt > now
                                ? `deadline in ${formatRelativeDuration(step.deadlineAt - now)}`
                                : "deadline passed"}
                            </time>
                          </>
                        )}
                        {step.confirmedLive ? " · confirmed running" : ""}
                      </span>
                    </div>
                  </div>
                  <div className="stm-work-actions">
                    {step.threadId !== null ? (
                      <Button
                        icon="MessageSquare"
                        onClick={() =>
                          step.threadId !== null &&
                          navigate.toThread(step.threadId, { split: true })
                        }
                      >
                        Open thread
                      </Button>
                    ) : null}
                    {step.kind === "command" ? (
                      <Button icon="FileText" onClick={() => onOpenOutput(step)}>
                        Output
                      </Button>
                    ) : null}
                    {display !== "cancelling" &&
                    display !== "uncertain" &&
                    instance.lifecycle !== "stopped" ? (
                      <Button variant="ghost" onClick={() => setDialog({ kind: "cancel", step })}>
                        Cancel step
                      </Button>
                    ) : null}
                    {instance.lifecycle === "stopping" &&
                    step.markUnknownAllowed &&
                    !step.confirmedLive ? (
                      <Button
                        variant="ghost"
                        onClick={() => setDialog({ kind: "mark-unknown", step })}
                      >
                        Mark outcome unknown…
                      </Button>
                    ) : null}
                  </div>
                </li>
              </ResourceContextMenu>
            );
          })}
        </ul>
      ) : null}
      {dialog.kind === "cancel" ? (
        <CancelStepDialog
          instance={instance}
          step={dialog.step}
          control={control}
          onClose={() => setDialog({ kind: "none" })}
        />
      ) : null}
      {dialog.kind === "mark-unknown" ? (
        <MarkUnknownDialog
          instance={instance}
          step={dialog.step}
          control={control}
          onClose={() => setDialog({ kind: "none" })}
        />
      ) : null}
    </section>
  );
}

function CancelStepDialog({
  instance,
  step,
  control,
  onClose,
}: {
  instance: InstanceView;
  step: StepView;
  control: ControlState;
  onClose(): void;
}) {
  const title = stateTitle(instance, step.stateId);

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Cancel ${title}?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep running
          </Button>
          <Button
            variant="destructive"
            pending={control.pending === "cancel-step"}
            onClick={() =>
              void control
                .run({
                  kind: "cancel-step",
                  invocationId: step.invocationId,
                  entryId: step.entryId,
                })
                .then((ok) => ok && onClose())
            }
          >
            Cancel step
          </Button>
        </>
      }
    >
      <p className="m-0 text-sm">
        New work waits until it ends. Then it follows its cancellation route, or asks you.
      </p>
      {control.error === null ? null : <ErrorAlert error={control.error} />}
    </Dialog>
  );
}

function MarkUnknownDialog({
  instance,
  step,
  control,
  onClose,
}: {
  instance: InstanceView;
  step: StepView;
  control: ControlState;
  onClose(): void;
}) {
  const [evidence, setEvidence] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const evidenceId = useId();
  const title = stateTitle(instance, step.stateId);
  const ready = evidence.trim().length > 0 && acknowledged;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Record outcome as unknown?"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!ready}
            pending={control.pending === "mark-unknown"}
            onClick={() =>
              void control
                .run({
                  kind: "mark-unknown",
                  invocationId: step.invocationId,
                  entryId: step.entryId,
                  expectedRevision: instance.revision,
                  evidence: evidence.trim(),
                  acknowledged: true,
                })
                .then((ok) => ok && onClose())
            }
          >
            Record unknown
          </Button>
        </>
      }
    >
      <p className="m-0 text-sm">
        Omnyo can't see whether {title} is still running. Record its outcome as unknown so the
        instance can finish stopping? This doesn't stop the process or allow a retry. Check{" "}
        {step.environmentLabel} yourself.
      </p>
      <div className="stm-field">
        <label className="stm-field-label" htmlFor={evidenceId}>
          What you checked (required)
        </label>
        <textarea
          id={evidenceId}
          className="stm-input stm-textarea"
          maxLength={4000}
          value={evidence}
          onChange={(event) => setEvidence(event.target.value)}
        />
      </div>
      <label className="stm-check">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(event) => setAcknowledged(event.target.checked)}
        />
        <span>I understand the outcome stays unknown.</span>
      </label>
      {control.error === null ? null : <ErrorAlert error={control.error} />}
    </Dialog>
  );
}

export function ContextCard({ instance }: { instance: InstanceView }) {
  const props = instance.definition.contextSchema.properties;

  const settingsRows = summarizeConfigValues(instance.definition, instance.context);

  const activeRows = instance.context
    .filter((entry) => props[entry.path]?.readOnly !== true)
    .map((entry) => {
      const parsed = parseDisplayJson(entry.display);

      return {
        ...entry,
        parsed,
        plain: formatPlainValue(parsed, entry.display),
      };
    })
    .filter((entry) => isMeaningfulRuntimeValue(entry.parsed, entry.display));

  return (
    <section className="stm-card" aria-labelledby="stm-context">
      <h2 id="stm-context" className="stm-card-title">
        Context
      </h2>
      {instance.context.length === 0 && instance.budgets.length === 0 ? (
        <p className="stm-empty-text">No context values.</p>
      ) : null}
      {activeRows.length > 0 ? (
        <div className="stm-insp-group">
          <span className="stm-micro-label">Active values</span>
          <KvGrid>
            {activeRows.map((entry) => (
              <KvRow key={entry.path} label={entry.path} mono={entry.isHash}>
                <span className="stm-kv-value">{entry.plain}</span>
                {entry.isHash ? (
                  <IconButton
                    icon="Copy"
                    label={`Copy ${entry.path}`}
                    onClick={() => void copyToClipboard({ text: entry.plain })}
                  />
                ) : null}
              </KvRow>
            ))}
          </KvGrid>
        </div>
      ) : null}
      {settingsRows.length > 0 ? (
        <div className="stm-insp-group">
          <span className="stm-micro-label">Settings</span>
          <KvGrid>
            {settingsRows.map((row) => (
              <KvRow key={row.key} label={row.label}>
                <span className="stm-kv-value">{row.valueText}</span>
              </KvRow>
            ))}
          </KvGrid>
        </div>
      ) : null}
      {instance.context.length > 0 ? (
        <details className="stm-disclosure">
          <summary>All raw context ({instance.context.length})</summary>
          <div className="mt-2">
            <KvGrid>
              {instance.context.map((entry) => (
                <KvRow key={entry.path} label={entry.path} mono={entry.isHash}>
                  <span className="stm-kv-value">{entry.display}</span>
                  {entry.isHash ? (
                    <IconButton
                      icon="Copy"
                      label={`Copy ${entry.path}`}
                      onClick={() => void copyToClipboard({ text: entry.display })}
                    />
                  ) : null}
                </KvRow>
              ))}
            </KvGrid>
          </div>
        </details>
      ) : null}
      {instance.budgets.map((budget) => (
        <div key={`${budget.label}:${budget.subject}`} className="stm-meter">
          <span className="stm-meter-label">
            {budget.label}
            {budget.subject.length > 0 ? ` for ${budget.subject}` : ""}: {budget.used} of{" "}
            {budget.limit}
          </span>
          <progress
            max={budget.limit}
            value={Math.min(budget.used, budget.limit)}
            aria-label={`${budget.label}: ${budget.used} of ${budget.limit}`}
          />
        </div>
      ))}
      <p className="stm-field-hint">Cycles completed: {instance.cyclesCompleted}</p>
    </section>
  );
}
