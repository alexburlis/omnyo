import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_useAppNavigate,
} from "@omnyo/plugin-sdk/app";
import { useMemo, useState } from "react";

import { AttentionContext } from "../attention/CauseSummary.js";
import { DecisionActions } from "../attention/DecisionActions.js";
import { explainFailureText } from "../attention/plain-copy.js";
import { errorFromCatch, newRequestId, useSmClient } from "../data/client.js";
import {
  type AttentionDecision,
  type AttentionItem,
  type CycleOverview,
  isCheckoffAttention,
} from "../data/contract.js";
import { useCycleOverview } from "../data/hooks.js";
import { formatRelativeDuration } from "../data/projection.js";
import { useQueryStore } from "../data/query.js";
import {
  Button,
  Chip,
  EmptyState,
  ErrorAlert,
  Pill,
  Skeleton,
  type Tone,
  useNow,
} from "../primitives.js";
import { Page, useAnnounce, useGo, useMachineCrumbs } from "../shell.js";
import { refreshSidebarStore } from "../sidebar/project-sidebar.js";

type BriefActionState =
  | { phase: "idle" }
  | { phase: "busy"; targetId: string }
  | { phase: "error"; targetId: string; message: string };

type CopyState = { phase: "idle" } | { phase: "copied" };

function rowStateTone(state: CycleOverview["rowState"]): Tone {
  switch (state) {
    case "checkoff":
      return "success";
    case "needs-input":
      return "warning";
    case "running":
      return "info";
    case "done":
      return "muted";
  }
}

interface StepVisual {
  name: string;
  toneClass: string;
}

function stepStateIcon(step: CycleOverview["steps"][number]): StepVisual {
  if (step.skipped && step.dismissedAt === null) {
    return { name: "AlertTriangle", toneClass: "stm-brief-step--warn" };
  }

  if (
    step.status === "pending" ||
    step.status === "dispatching" ||
    step.status === "running" ||
    step.status === "result-ready"
  ) {
    return { name: "Loading", toneClass: "stm-brief-step--running" };
  }

  if (step.status === "failed" || step.status === "timed-out" || step.status === "uncertain") {
    return { name: "CircleX", toneClass: "stm-brief-step--danger" };
  }

  return { name: "Check", toneClass: "stm-brief-step--ok" };
}

function safeHttpHref(raw: string | null): string | null {
  if (!raw) return null;

  try {
    const parsed = new URL(raw);

    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

interface ReproMeta {
  tone: Tone;
  label: string;
}

function reproTone(status: CycleOverview["reproduction"]["status"]): ReproMeta {
  switch (status) {
    case "verified":
      return { tone: "success", label: "Replicated" };
    case "not-reproducible":
      return { tone: "warning", label: "Not reproducible" };
    case "failed":
      return { tone: "danger", label: "Failed" };
    case "skipped":
      return { tone: "muted", label: "Skipped" };
    case "pending":
      return { tone: "info", label: "Running" };
  }
}

function formatStepDuration(
  dispatchedAt: number | null,
  completedAt: number | null,
): string | null {
  if (dispatchedAt === null || completedAt === null || completedAt < dispatchedAt) return null;
  const seconds = Math.round((completedAt - dispatchedAt) / 1000);

  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);

  return `${minutes}m`;
}

type GateStatus = "pass" | "pending" | "warn" | "skip";

interface GateRow {
  label: string;
  detail: string;
  state: GateStatus;
}

function computeGateChecklist(overview: CycleOverview): GateRow[] {
  const repro = overview.reproduction.status;

  const reproRow: GateRow = {
    label: "Reproduction",
    detail:
      repro === "verified"
        ? (overview.reproduction.environment ?? "Confirmed")
        : repro === "not-reproducible"
          ? "Not reproduced"
          : repro === "failed"
            ? "Failed"
            : repro === "skipped"
              ? "Skipped by workflow"
              : "In progress",
    state:
      repro === "verified"
        ? "pass"
        : repro === "skipped"
          ? "skip"
          : repro === "failed" || repro === "not-reproducible"
            ? "warn"
            : "pending",
  };

  const hasFix = overview.fix.summary !== null || overview.fix.commitSha !== null;

  const fixRow: GateRow = {
    label: "Root cause fix",
    detail: overview.fix.commitSha
      ? `Commit ${overview.fix.commitSha.slice(0, 7)}`
      : hasFix
        ? "Patch written"
        : overview.rowState === "done"
          ? "No code change"
          : "Pending",
    state: hasFix ? "pass" : overview.rowState === "done" ? "skip" : "pending",
  };

  const reviewRow: GateRow = {
    label: "Verification & review",
    detail: overview.fix.reviewSummary
      ? "Approved"
      : overview.fix.verificationReport
        ? "Verified"
        : overview.rowState === "done"
          ? "Skipped"
          : "Waiting",
    state:
      overview.fix.reviewSummary !== null || overview.fix.verificationReport !== null
        ? "pass"
        : overview.rowState === "done"
          ? "skip"
          : "pending",
  };

  const deliveryRow: GateRow = {
    label: "Delivery",
    detail: overview.fix.mergeCommit
      ? `Merged ${overview.fix.mergeCommit.slice(0, 7)}`
      : overview.fix.prNumber !== null
        ? `PR #${overview.fix.prNumber}`
        : overview.fix.commitSha
          ? "Local branch"
          : "Not delivered",
    state:
      overview.fix.mergeCommit !== null ||
      overview.fix.prNumber !== null ||
      overview.fix.commitSha !== null
        ? "pass"
        : "pending",
  };

  const ownerRow: GateRow = {
    label: "Owner gate",
    detail:
      overview.rowState === "checkoff"
        ? "Waiting for check-off"
        : overview.rowState === "needs-input"
          ? "Needs your input"
          : overview.rowState === "running"
            ? "Running checks"
            : "Cleared",
    state:
      overview.rowState === "checkoff"
        ? "pending"
        : overview.rowState === "needs-input"
          ? "warn"
          : overview.rowState === "running"
            ? "pending"
            : "pass",
  };

  return [reproRow, fixRow, reviewRow, deliveryRow, ownerRow];
}

export function RunOverviewScreen({
  machineId,
  instanceId,
  cycleKey,
}: {
  machineId: string;
  instanceId: string;
  cycleKey: string;
}) {
  const client = useSmClient();
  const store = useQueryStore();
  const announce = useAnnounce();
  const go = useGo();
  const navigate = experimental_useAppNavigate();
  const now = useNow(true, 30_000);
  const overviewQuery = useCycleOverview(instanceId, cycleKey);
  const [requestId, setRequestId] = useState(newRequestId);
  const [actionState, setActionState] = useState<BriefActionState>({ phase: "idle" });
  const [copyState, setCopyState] = useState<CopyState>({ phase: "idle" });

  const overview = overviewQuery.data;
  const crumbs = useMachineCrumbs(machineId, [{ label: overview?.label ?? "Run" }]);

  const gates = useMemo(() => (overview ? computeGateChecklist(overview) : []), [overview]);

  async function resolveGate(item: AttentionItem, decision: AttentionDecision, evidence: string) {
    setActionState({ phase: "busy", targetId: item.attentionId });

    try {
      await client.call("sm_attention_resolve", {
        instanceId: item.instanceId,
        attentionId: item.attentionId,
        entryId: item.entryId,
        expectedRevision: item.revision,
        decision: decision.name,
        evidence,
        requestId,
      });
    } catch (caught) {
      const failure = errorFromCatch(caught instanceof Error ? caught : null);

      if (failure.code === "STALE_ENTRY" || failure.code === "REVISION_CONFLICT") {
        setRequestId(newRequestId());
        store.refetchAll();
        refreshSidebarStore();
      }

      setActionState({ phase: "error", targetId: item.attentionId, message: failure.message });

      throw new Error(failure.message);
    }

    setActionState({ phase: "idle" });
    setRequestId(newRequestId());
    announce(`${decision.label} recorded.`);
    store.refetchAll();
    refreshSidebarStore();
  }

  async function dismissSkipped(invocationId: string) {
    setActionState({ phase: "busy", targetId: invocationId });

    try {
      await client.call("sm_exception_dismiss", { instanceId, invocationId });
    } catch (caught) {
      const failure = errorFromCatch(caught instanceof Error ? caught : null);
      setActionState({ phase: "error", targetId: invocationId, message: failure.message });

      return;
    }

    setActionState({ phase: "idle" });
    announce("Skipped warning dismissed.");
    store.refetchAll();
    refreshSidebarStore();
  }

  if (overview === undefined && overviewQuery.error === null) {
    return (
      <Page crumbs={crumbs} title="Loading run overview…">
        <Skeleton rows={4} height={92} />
      </Page>
    );
  }

  if (overview === undefined) {
    return (
      <Page crumbs={crumbs} title="Run overview">
        {overviewQuery.error ? (
          <ErrorAlert error={overviewQuery.error} onRetry={overviewQuery.refetch} />
        ) : (
          <EmptyState
            title="Run details unavailable"
            actions={
              <Button onClick={() => go({ screen: "machine", machineId })}>Back to triage</Button>
            }
          />
        )}
      </Page>
    );
  }

  const issueHref = safeHttpHref(overview.rootCause.issueUrl);
  const prHref = safeHttpHref(overview.fix.prUrl);
  const reproMeta = reproTone(overview.reproduction.status);
  const pendingDecisionError = actionState.phase === "error" ? actionState.message : null;

  return (
    <Page
      crumbs={crumbs}
      keepTitle
      title={overview.title ?? overview.label}
      titleExtra={
        <div className="stm-brief-pills">
          <Chip tone="muted">{overview.label}</Chip>
          <Pill tone={rowStateTone(overview.rowState)}>{overview.statusLabel}</Pill>
          {overview.regressionCount > 0 ? (
            <Pill tone="danger">Regressed · {overview.regressionCount + 1}x</Pill>
          ) : null}
        </div>
      }
      meta={
        overview.verdict !== null
          ? overview.pendingAttention.length > 0
            ? explainFailureText(overview.verdict, {
                kind: overview.pendingAttention[0]?.kind,
              }).headline
            : overview.verdict
          : `Updated ${formatRelativeDuration(now - overview.updatedAt)} ago`
      }
      actions={
        <div className="stm-brief-header-actions">
          {overview.primaryThreadId !== null ? (
            <Button
              variant="secondary"
              icon="MessageSquare"
              onClick={() => {
                if (overview.primaryThreadId !== null)
                  navigate.toThread(overview.primaryThreadId, { experimental_userInitiated: true });
              }}
            >
              Open chat
            </Button>
          ) : null}
          <Button
            variant="ghost"
            icon="Workflow"
            onClick={() =>
              go({ screen: "instance", machineId, instanceId, view: "graph", selection: null })
            }
          >
            Graph
          </Button>
          {prHref ? (
            <a href={prHref} target="_blank" rel="noreferrer" className="stm-brief-ext-link">
              PR #{overview.fix.prNumber ?? "link"}
              <Icon name="ExternalLink" fallback="ArrowUpRight" aria-hidden className="size-3" />
            </a>
          ) : null}
          {issueHref ? (
            <a href={issueHref} target="_blank" rel="noreferrer" className="stm-brief-ext-link">
              Issue
              <Icon name="ExternalLink" fallback="ArrowUpRight" aria-hidden className="size-3" />
            </a>
          ) : null}
        </div>
      }
    >
      {overview.steps.length > 0 ? (
        <nav className="stm-brief-pipeline" aria-label="Workflow steps">
          {overview.steps.map((step) => {
            const visual = stepStateIcon(step);
            const duration = formatStepDuration(step.dispatchedAt, step.completedAt);

            return (
              <button
                key={step.invocationId}
                type="button"
                className={`stm-brief-step ${visual.toneClass}`}
                disabled={step.threadId === null}
                title={
                  step.threadId === null
                    ? `${step.stateTitle} (command step)`
                    : `Open ${step.stateTitle} chat`
                }
                onClick={() => {
                  if (step.threadId !== null)
                    navigate.toThread(step.threadId, { experimental_userInitiated: true });
                }}
              >
                <Icon name={visual.name} fallback="Circle" aria-hidden className="size-3.5" />
                <span className="stm-brief-step-name">{step.stateTitle}</span>
                {step.attempt > 1 ? (
                  <span className="stm-brief-step-meta">try {step.attempt}</span>
                ) : null}
                {duration ? <span className="stm-brief-step-meta">{duration}</span> : null}
              </button>
            );
          })}
        </nav>
      ) : null}

      <div className="stm-brief-grid">
        <div className="stm-brief-main">
          {overview.pendingAttention.map((item) => {
            const checkoff = isCheckoffAttention(item);

            return (
              <section
                key={item.attentionId}
                className={`stm-brief-decision ${checkoff ? "stm-brief-decision--checkoff" : "stm-brief-decision--warning"}`}
                aria-label="Decision required"
              >
                <div className="stm-brief-card-head">
                  <Pill tone={checkoff ? "success" : "warning"}>
                    {checkoff ? "Check-off required" : "Input required"}
                  </Pill>
                  <span className="stm-brief-card-kicker">{item.title}</span>
                </div>
                <AttentionContext item={item} />
                {pendingDecisionError !== null ? (
                  <p
                    className="m-0 px-3 py-2 rounded-xl border border-surface-destructive-border bg-surface-destructive text-destructive-text text-xs"
                    role="alert"
                  >
                    {pendingDecisionError}
                  </p>
                ) : null}
                <DecisionActions
                  key={item.attentionId}
                  decisions={item.decisions}
                  attentionKind={item.kind}
                  onDecide={(decision, evidence) => resolveGate(item, decision, evidence)}
                />
              </section>
            );
          })}

          {overview.skippedSteps.map((step) => {
            const explained = explainFailureText(step.failureReason, {
              outcome: step.status,
              stateTitle: step.stateTitle,
            });

            return (
              <section
                key={step.invocationId}
                className="stm-brief-decision stm-brief-decision--warning"
                aria-label="Skipped step warning"
              >
                <div className="stm-brief-card-head">
                  <Pill tone="warning">Skipped run</Pill>
                  <span className="stm-brief-card-kicker">{step.stateTitle}</span>
                </div>
                <p className="stm-brief-lead">{explained.headline}</p>
                <p className="stm-brief-copy">{explained.summary}</p>
                {explained.nextStep === null ? null : (
                  <p className="m-0 text-xs text-foreground">{explained.nextStep}</p>
                )}
                {explained.technicalDetail === null ? null : (
                  <details className="stm-attention-details">
                    <summary>
                      <Icon
                        name="ChevronRight"
                        fallback="Circle"
                        aria-hidden
                        className="stm-disclosure-icon"
                      />
                      Technical details
                    </summary>
                    <div className="stm-attention-body">
                      <code className="font-mono text-xs">{explained.technicalDetail}</code>
                    </div>
                  </details>
                )}
                <div className="stm-brief-action-row">
                  <Button
                    variant="primary"
                    icon="Check"
                    pending={
                      actionState.phase === "busy" && actionState.targetId === step.invocationId
                    }
                    onClick={() => void dismissSkipped(step.invocationId)}
                  >
                    Dismiss warning
                  </Button>
                  {step.threadId !== null ? (
                    <Button
                      variant="ghost"
                      icon="MessageSquare"
                      onClick={() => {
                        if (step.threadId !== null)
                          navigate.toThread(step.threadId, { experimental_userInitiated: true });
                      }}
                    >
                      Inspect chat
                    </Button>
                  ) : null}
                </div>
              </section>
            );
          })}

          <section className="stm-brief-card" aria-label="Root cause">
            <div className="stm-brief-card-head">
              <span className="stm-brief-card-num">1 · Root cause</span>
              {overview.rootCause.location ? (
                <code className="stm-brief-code-chip">{overview.rootCause.location}</code>
              ) : null}
            </div>
            {overview.rootCause.summary ? (
              <p className="stm-brief-lead">{overview.rootCause.summary}</p>
            ) : (
              <p className="stm-brief-muted">
                {overview.pendingAttention.length > 0 || overview.skippedSteps.length > 0
                  ? "Not reached yet — this run stopped before identifying the bug's root cause."
                  : overview.rowState === "running"
                    ? "Investigating root cause in active agent step."
                    : "No separate root cause note recorded."}
              </p>
            )}
            {overview.rootCause.issueSummary &&
            overview.rootCause.issueSummary !== overview.rootCause.summary ? (
              <p className="stm-brief-copy">{overview.rootCause.issueSummary}</p>
            ) : null}
            {overview.rootCause.culpritExcerpt ? (
              <pre className="stm-brief-pre">{overview.rootCause.culpritExcerpt}</pre>
            ) : null}
          </section>

          <section className="stm-brief-card" aria-label="Replication strategy">
            <div className="stm-brief-card-head">
              <span className="stm-brief-card-num">2 · Replication strategy</span>
              <div className="stm-brief-card-head-right">
                {overview.reproduction.environment ? (
                  <Chip tone="muted">{overview.reproduction.environment}</Chip>
                ) : null}
                <Pill tone={reproMeta.tone}>{reproMeta.label}</Pill>
              </div>
            </div>
            {overview.reproduction.command ? (
              <div className="stm-brief-cmd-wrap">
                <pre className="stm-brief-pre">{overview.reproduction.command}</pre>
                <Button
                  variant="ghost"
                  icon={copyState.phase === "copied" ? "Check" : "Copy"}
                  ariaLabel="Copy replication command"
                  onClick={() => {
                    if (!overview.reproduction.command) return;
                    void experimental_copyToClipboard({ text: overview.reproduction.command });
                    setCopyState({ phase: "copied" });
                    window.setTimeout(() => setCopyState({ phase: "idle" }), 1800);
                  }}
                >
                  {copyState.phase === "copied" ? "Copied" : "Copy"}
                </Button>
              </div>
            ) : (
              <p className="stm-brief-muted">
                {overview.reproduction.status === "skipped"
                  ? "Dedicated replication step was skipped by workflow configuration."
                  : "Waiting for reproduction output command."}
              </p>
            )}
            {overview.reproduction.threadId !== null ? (
              <div className="stm-brief-card-foot">
                <Button
                  variant="ghost"
                  icon="MessageSquare"
                  onClick={() => {
                    if (overview.reproduction.threadId !== null)
                      navigate.toThread(overview.reproduction.threadId, {
                        experimental_userInitiated: true,
                      });
                  }}
                >
                  Open repro chat
                </Button>
              </div>
            ) : null}
          </section>

          <section className="stm-brief-card" aria-label="Root cause fix">
            <div className="stm-brief-card-head">
              <span className="stm-brief-card-num">3 · Root cause fix</span>
              {overview.fix.prNumber !== null ? (
                prHref ? (
                  <a href={prHref} target="_blank" rel="noreferrer" className="stm-brief-pr-link">
                    PR #{overview.fix.prNumber}
                  </a>
                ) : (
                  <Chip tone="muted">PR #{overview.fix.prNumber}</Chip>
                )
              ) : null}
            </div>
            {(overview.fix.summary ?? overview.fix.plan) ? (
              <p className="stm-brief-lead">{overview.fix.summary ?? overview.fix.plan}</p>
            ) : (
              <p className="stm-brief-muted">
                {overview.rowState === "running"
                  ? "Working through fix implementation and verification."
                  : "No fix patch summary recorded."}
              </p>
            )}
            {overview.fix.branch || overview.fix.commitSha || overview.fix.mergeCommit ? (
              <div className="stm-brief-git-bar">
                {overview.fix.branch ? (
                  <code className="stm-brief-code-chip">
                    {overview.fix.branch}
                    {overview.fix.baseBranch ? ` → ${overview.fix.baseBranch}` : ""}
                  </code>
                ) : null}
                {overview.fix.commitSha ? (
                  <code className="stm-brief-code-chip">{overview.fix.commitSha.slice(0, 7)}</code>
                ) : null}
                {overview.fix.mergeCommit ? (
                  <code className="stm-brief-code-chip">
                    merged {overview.fix.mergeCommit.slice(0, 7)}
                  </code>
                ) : null}
              </div>
            ) : null}
            {overview.fix.reviewSummary ? (
              <div className="stm-brief-subnote">
                <strong>Review:</strong> {overview.fix.reviewSummary}
              </div>
            ) : null}
            {overview.fix.verificationReport ? (
              <div className="stm-brief-subnote">
                <strong>Verification:</strong> {overview.fix.verificationReport}
              </div>
            ) : null}
          </section>
        </div>

        <aside className="stm-brief-rail" aria-label="Final result and telemetry">
          <section className="stm-brief-card" aria-label="Final result and gates">
            <div className="stm-brief-card-head">
              <span className="stm-brief-card-num">4 · Final result & gates</span>
            </div>
            <ul className="stm-brief-gates">
              {gates.map((gate) => (
                <li key={gate.label} className={`stm-brief-gate stm-brief-gate--${gate.state}`}>
                  <Icon
                    name={
                      gate.state === "pass"
                        ? "CircleCheck"
                        : gate.state === "warn"
                          ? "AlertTriangle"
                          : "Circle"
                    }
                    fallback="Circle"
                    aria-hidden
                    className="size-3.5 shrink-0"
                  />
                  <span className="stm-brief-gate-label">{gate.label}</span>
                  <span className="stm-brief-gate-detail">{gate.detail}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="stm-brief-card" aria-label="Run telemetry">
            <div className="stm-brief-card-head">
              <span className="stm-brief-card-num">Telemetry</span>
            </div>
            <dl className="stm-brief-kpis">
              {overview.telemetry.map((kpi) => (
                <div key={kpi.label} className="stm-brief-kpi">
                  <dt>{kpi.label}</dt>
                  <dd>{kpi.value}</dd>
                </div>
              ))}
            </dl>
          </section>

          {overview.contextPairs.length > 0 ? (
            <section className="stm-brief-card" aria-label="Run context">
              <div className="stm-brief-card-head">
                <span className="stm-brief-card-num">Context</span>
              </div>
              <dl className="stm-brief-kv">
                {overview.contextPairs.map((pair) => (
                  <div key={pair.label} className="stm-brief-kv-row">
                    <dt>{pair.label}</dt>
                    <dd title={pair.value}>{pair.value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}

          {overview.history.length > 0 ? (
            <section className="stm-brief-card" aria-label="Run history">
              <div className="stm-brief-card-head">
                <span className="stm-brief-card-num">History</span>
                <span className="stm-runs-count">{overview.history.length}</span>
              </div>
              <ul className="stm-brief-history">
                {overview.history.map((entry) => {
                  const isCurrent = entry.cycleKey === overview.cycleKey;

                  return (
                    <li
                      key={`${entry.cycleKey}:${entry.updatedAt}`}
                      className={`stm-brief-history-row${isCurrent ? " stm-brief-history-row--current" : ""}`}
                    >
                      <button
                        type="button"
                        className="stm-brief-history-btn"
                        disabled={isCurrent}
                        onClick={() =>
                          go({
                            screen: "run",
                            machineId,
                            instanceId,
                            cycleKey: entry.cycleKey,
                          })
                        }
                      >
                        <span className="stm-brief-history-label">{entry.label}</span>
                        <span className="stm-brief-history-meta">
                          {entry.outcome ?? "recorded"} ·{" "}
                          {formatRelativeDuration(now - entry.updatedAt)} ago
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </aside>
      </div>
    </Page>
  );
}
