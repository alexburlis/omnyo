import { experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { useEffect, useMemo, useRef, useState } from "react";

import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import type { InstanceView, StepView } from "../data/contract.js";
import { useAttention, useInstance, useMachines } from "../data/hooks.js";
import { lifecyclePresentation, phaseText, statusSummary } from "../data/projection.js";
import { Canvas } from "../graph/Canvas.js";
import { InstanceLog, OutputDialog } from "../log/InstanceLog.js";
import { Outline } from "../outline/Outline.js";
import {
  Alert,
  Button,
  EmptyState,
  ErrorAlert,
  Pill,
  Sheet,
  Skeleton,
  TimeAgo,
  useNow,
} from "../primitives.js";
import type { InstanceTab, Selection } from "../routes.js";
import { ActiveWork, ContextCard } from "../run/ActiveWork.js";
import { ControlError, PauseAfterStepNotice, RunControls } from "../run/RunControls.js";
import { useControl } from "../run/useControl.js";
import {
  type Crumb,
  DetailsToggle,
  FloatingPanel,
  Page,
  shortId,
  useAnnounce,
  useConnectionFrozen,
  useGo,
  useMachineCrumbs,
  ViewSwitch,
} from "../shell.js";
import { parseDisplayJson } from "../attention/plain-copy.js";
import { LiveInspector } from "./LiveInspector.js";
import { StartInstanceDialog } from "./StartInstanceDialog.js";
import { UpgradeInstanceDialog } from "./UpgradeInstanceDialog.js";

export function InstanceScreen({
  machineId,
  instanceId,
  view,
  selection,
}: {
  machineId: string;
  instanceId: string;
  view: InstanceTab;
  selection: Selection;
}) {
  const instance = useInstance(instanceId);

  const crumbs = useMachineCrumbs(machineId, [{ label: `Run ${shortId(instanceId)}` }]);

  if (instance.data === undefined && instance.error !== null)
    return (
      <Page crumbs={crumbs} title={`Run ${shortId(instanceId)}`}>
        {instance.error.code === "NOT_FOUND" ? (
          <EmptyState title="This instance doesn't exist." />
        ) : (
          <ErrorAlert error={instance.error} onRetry={instance.refetch} subject="instance" />
        )}
      </Page>
    );

  if (instance.data === undefined)
    return (
      <Page crumbs={crumbs} title={`Run ${shortId(instanceId)}`}>
        <Skeleton rows={1} height={24} />
        <Skeleton rows={1} height={360} />
      </Page>
    );

  return (
    <InstanceLoaded
      instance={instance.data}
      view={view}
      selection={selection}
      crumbs={crumbs}
      refreshError={instance.error}
      onRetry={instance.refetch}
    />
  );
}

type InstanceDialog =
  | { kind: "none" }
  | { kind: "start" }
  | { kind: "upgrade" }
  | { kind: "output"; step: StepView };

function InstanceLoaded({
  instance,
  view,
  selection,
  crumbs,
  refreshError,
  onRetry,
}: {
  instance: InstanceView;
  view: InstanceTab;
  selection: Selection;
  crumbs: readonly Crumb[] | null;
  refreshError: ReturnType<typeof useInstance>["error"];
  onRetry(): void;
}) {
  const go = useGo();
  const announce = useAnnounce();
  const compact = useIsCompactViewport();
  const frozen = useConnectionFrozen();

  const live =
    instance.lifecycle === "running" ||
    instance.lifecycle === "paused" ||
    instance.lifecycle === "stopping";

  const now = useNow(live && !frozen);
  const control = useControl(instance);
  const attention = useAttention(null, instance.instanceId);
  const machines = useMachines(null);

  const machineSummary = machines.data?.find((item) => item.machineId === instance.machineId);
  const projectId = machineSummary?.projectId ?? null;
  const latestVersionId = machineSummary?.latestVersionId ?? null;

  const initialEnvironmentId = useMemo(() => {
    const fromStep = instance.steps[0]?.environmentId;

    if (fromStep) return fromStep;

    for (const state of instance.definition.states) {
      if ((state.kind === "agent" || state.kind === "command") && state.action.environmentId) {
        return state.action.environmentId;
      }
    }

    return null;
  }, [instance.definition.states, instance.steps]);

  const initialOverrides = useMemo(() => {
    const overrides: Record<string, string> = {};
    const props = instance.definition.contextSchema.properties;

    for (const entry of instance.context) {
      const schema = props[entry.path];

      if (schema?.readOnly !== true) continue;

      const parsed = parseDisplayJson(entry.display);

      if (parsed === undefined || parsed === null) continue;

      overrides[entry.path] = String(parsed);
    }

    return overrides;
  }, [instance.context, instance.definition.contextSchema.properties]);

  const [dialog, setDialog] = useState<InstanceDialog>({ kind: "none" });
  const [follow, setFollow] = useState(true);
  const [graphChosen, setGraphChosen] = useState(false);
  const [detailsChoice, setDetailsChoice] = useState<boolean | null>(null);
  const detailsOpen = detailsChoice ?? (attention.data?.length ?? 0) > 0;
  const panelOpen = selection !== null || detailsOpen;

  const effectiveView: InstanceTab =
    compact && view === "graph" && selection === null && !graphChosen ? "outline" : view;

  const stateTitle =
    instance.definition.states.find((state) => state.id === instance.stateId)?.title ??
    instance.stateId;

  const presentation = lifecyclePresentation(
    instance.lifecycle,
    instance.unknownOutcomes.length > 0,
    instance.phase,
  );

  const previous = useRef({
    stateId: instance.stateId,
    lifecycle: instance.lifecycle,
    attention: 0,
  });

  useEffect(() => {
    const before = previous.current;
    const attentionCount = attention.data?.length ?? 0;

    if (before.stateId !== instance.stateId) announce(`Moved to ${stateTitle}.`);
    else if (before.lifecycle !== instance.lifecycle)
      announce(`${instance.machineName} is ${presentation.label.toLowerCase()}.`);

    if (attentionCount > before.attention) announce(`${instance.machineName} needs you.`);

    previous.current = {
      stateId: instance.stateId,
      lifecycle: instance.lifecycle,
      attention: attentionCount,
    };
  }, [
    announce,
    attention.data,
    instance.lifecycle,
    instance.machineName,
    instance.stateId,
    presentation.label,
    stateTitle,
  ]);

  const setView = (next: InstanceTab) => {
    setGraphChosen(next === "graph");
    go(
      {
        screen: "instance",
        machineId: instance.machineId,
        instanceId: instance.instanceId,
        view: next,
        selection,
      },
      { replace: true },
    );
  };

  const select = (next: Selection) =>
    go(
      {
        screen: "instance",
        machineId: instance.machineId,
        instanceId: instance.instanceId,
        view: effectiveView,
        selection: next,
      },
      { replace: true },
    );

  const closePanel = () => {
    setDetailsChoice(false);

    if (selection !== null) select(null);
  };

  const liveOverlay = useMemo(() => ({ instance, now, frozen }), [frozen, instance, now]);

  const summary = statusSummary(stateTitle, instance.summary);

  const startedAt = machines.data
    ?.find((item) => item.machineId === instance.machineId)
    ?.instances.find((item) => item.instanceId === instance.instanceId)?.startedAt;

  // The pill already names the lifecycle, so the sentence only adds where and what.
  const statusLead = !live
    ? "Ended at"
    : instance.lifecycle !== "running" || instance.phase === null
      ? "At"
      : `${phaseText(instance.phase)} in`;

  const status = (
    <span className="stm-page-status" title={summary ?? undefined}>
      {statusLead} <strong>{stateTitle}</strong>
      {summary === null ? null : <span className="text-muted-foreground"> · {summary}</span>}
    </span>
  );

  const meta = (
    <span className="stm-meta-row">
      <span>
        Run{" "}
        <span className="font-mono" title={instance.instanceId}>
          {shortId(instance.instanceId)}
        </span>
      </span>
      <span aria-hidden="true">·</span>
      <span>v{instance.versionNumber}</span>
      {startedAt === undefined ? null : (
        <>
          <span aria-hidden="true">·</span>
          <span>
            started <TimeAgo at={startedAt} now={now} />
          </span>
        </>
      )}
    </span>
  );

  const lowerCards = (
    <>
      <ActiveWork
        instance={instance}
        control={control}
        now={now}
        frozen={frozen}
        onOpenOutput={(step) => setDialog({ kind: "output", step })}
      />
      <ContextCard instance={instance} />
    </>
  );

  const inspector = (
    <LiveInspector
      instance={instance}
      selection={selection}
      attention={attention.data ?? []}
      control={control}
      now={now}
      frozen={frozen}
      onSelect={select}
      onViewLog={() => setView("log")}
      lowerCards={compact ? null : lowerCards}
    />
  );

  const viewSwitch = (
    <>
      <ViewSwitch
        value={effectiveView}
        onChange={setView}
        options={[
          { value: "graph", label: "Graph" },
          { value: "outline", label: "Outline" },
          { value: "log", label: "Activity", ariaLabel: "Activity log" },
        ]}
      />
      <DetailsToggle
        label="Details"
        pressed={panelOpen}
        onToggle={() => {
          if (panelOpen) closePanel();
          else setDetailsChoice(true);
        }}
      />
    </>
  );

  return (
    <Page
      flush
      crumbs={crumbs}
      title={instance.machineName}
      titleExtra={
        <>
          <Pill tone={presentation.tone}>
            {instance.lifecycle === "running" && instance.pauseAfterStep
              ? "Running · pausing after this step"
              : presentation.label}
          </Pill>
          {status}
        </>
      }
      meta={meta}
      views={viewSwitch}
      actions={
        <>
          {instance.homeThreadId === null ? null : (
            <HomeChatLink threadId={instance.homeThreadId} />
          )}
          <RunControls
            instance={instance}
            control={control}
            onStartNew={() => setDialog({ kind: "start" })}
          />
        </>
      }
      banner={
        <>
          {refreshError === null ? null : <ErrorAlert error={refreshError} onRetry={onRetry} />}
          <ControlError control={control} />
          <PauseAfterStepNotice instance={instance} />
          {instance.versionNumber < instance.latestVersionNumber ? (
            <Alert
              tone="info"
              actions={
                <>
                  {latestVersionId === null ? null : (
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => setDialog({ kind: "upgrade" })}
                    >
                      Switch to v{instance.latestVersionNumber}…
                    </Button>
                  )}
                  <Button
                    size="xs"
                    onClick={() =>
                      go({
                        screen: "version",
                        machineId: instance.machineId,
                        versionId: instance.versionId,
                        compareWith: null,
                        selection: null,
                      })
                    }
                  >
                    Compare
                  </Button>
                </>
              }
            >
              This run is on v{instance.versionNumber}. Version v{instance.latestVersionNumber} is
              published and won't apply until you switch.
            </Alert>
          ) : null}
          {instance.quarantined === null ? null : (
            <Alert
              tone="danger"
              title="This instance is held because its stored data didn't validate."
            >
              <span>
                Code {instance.quarantined.code} · reference{" "}
                <code className="font-mono">{instance.quarantined.reference}</code>
              </span>
            </Alert>
          )}
          {instance.unknownOutcomes.length > 0 && instance.lifecycle === "stopped" ? (
            <Alert tone="warning" title="Stopped with an unknown outcome.">
              Check the attention card before starting again.
            </Alert>
          ) : null}
        </>
      }
    >
      <div className="stm-stage">
        {effectiveView === "graph" && !compact ? (
          <Canvas
            definition={instance.definition}
            mode="inspect"
            label={instance.machineName}
            selection={selection}
            onSelect={select}
            live={liveOverlay}
            followCurrent={follow}
            onFollowCurrentChange={setFollow}
            occludeRight={panelOpen}
          />
        ) : (
          <div className="stm-scroll-host">
            <div className="stm-scroll-column">
              {effectiveView === "graph" ? (
                <Canvas
                  definition={instance.definition}
                  mode="inspect"
                  label={instance.machineName}
                  selection={selection}
                  onSelect={select}
                  live={liveOverlay}
                  followCurrent={follow}
                  onFollowCurrentChange={setFollow}
                  occludeRight={false}
                />
              ) : null}
              {effectiveView === "outline" ? (
                <Outline
                  definition={instance.definition}
                  label={instance.machineName}
                  selection={selection}
                  onSelect={select}
                  live={liveOverlay}
                />
              ) : null}
              {effectiveView === "log" ? <InstanceLog instanceId={instance.instanceId} /> : null}
              {effectiveView !== "log" && compact ? (
                <div className="stm-lower-cards">{lowerCards}</div>
              ) : null}
            </div>
          </div>
        )}
        {compact ? (
          <Sheet open={panelOpen} onOpenChange={(open) => !open && closePanel()} label="Inspector">
            {inspector}
          </Sheet>
        ) : panelOpen ? (
          <FloatingPanel label="Inspector" onClose={closePanel}>
            {inspector}
          </FloatingPanel>
        ) : null}
      </div>
      {dialog.kind === "start" ? (
        <StartInstanceDialog
          machineId={instance.machineId}
          projectId={projectId}
          initialVersionId={latestVersionId ?? instance.versionId}
          initialEnvironmentId={initialEnvironmentId}
          initialOverrides={initialOverrides}
          onClose={() => setDialog({ kind: "none" })}
        />
      ) : null}
      {dialog.kind === "upgrade" && latestVersionId !== null ? (
        <UpgradeInstanceDialog
          instance={instance}
          latestVersionId={latestVersionId}
          latestVersionNumber={instance.latestVersionNumber}
          onClose={() => setDialog({ kind: "none" })}
        />
      ) : null}
      {dialog.kind === "output" ? (
        <OutputDialog
          invocationId={dialog.step.invocationId}
          onClose={() => setDialog({ kind: "none" })}
        />
      ) : null}
    </Page>
  );
}

/** The run's home chat, opened beside the panel. */
function HomeChatLink({ threadId }: { threadId: string }) {
  const navigate = experimental_useAppNavigate();

  return (
    <Button
      variant="secondary"
      icon="MessageSquare"
      ariaLabel="Open home chat"
      onClick={() => navigate.toThread(threadId, { split: true })}
    >
      Home chat
    </Button>
  );
}
