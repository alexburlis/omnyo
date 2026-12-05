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
  DetailsToggle,
  FloatingPanel,
  Page,
  shortId,
  useAnnounce,
  useConnectionFrozen,
  useGo,
  ViewSwitch,
} from "../shell.js";
import { LiveInspector } from "./LiveInspector.js";
import { StartInstanceDialog } from "./StartInstanceDialog.js";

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

  const machineName = instance.data?.machineName ?? null;

  const back = {
    label: machineName === null ? "Back to the machine" : `Back to ${machineName}`,
    route: { screen: "machine" as const, machineId },
  };

  if (instance.data === undefined && instance.error !== null)
    return (
      <Page back={back} title={`Run ${shortId(instanceId)}`}>
        {instance.error.code === "NOT_FOUND" ? (
          <EmptyState title="This instance doesn't exist." />
        ) : (
          <ErrorAlert error={instance.error} onRetry={instance.refetch} subject="instance" />
        )}
      </Page>
    );

  if (instance.data === undefined)
    return (
      <Page back={back} title={`Run ${shortId(instanceId)}`}>
        <Skeleton rows={1} height={24} />
        <Skeleton rows={1} height={360} />
      </Page>
    );

  return (
    <InstanceLoaded
      instance={instance.data}
      view={view}
      selection={selection}
      refreshError={instance.error}
      onRetry={instance.refetch}
    />
  );
}

type InstanceDialog = { kind: "none" } | { kind: "start" } | { kind: "output"; step: StepView };

function InstanceLoaded({
  instance,
  view,
  selection,
  refreshError,
  onRetry,
}: {
  instance: InstanceView;
  view: InstanceTab;
  selection: Selection;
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

  const projectId =
    machines.data?.find((item) => item.machineId === instance.machineId)?.projectId ?? null;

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
      back={{
        label: `Back to ${instance.machineName}`,
        route: { screen: "machine", machineId: instance.machineId },
      }}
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
                <Button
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
              }
            >
              Runs v{instance.versionNumber}. v{instance.latestVersionNumber} is published.
            </Alert>
          ) : null}
          {instance.quarantined === null ? null : (
            <Alert
              tone="danger"
              title="This instance is held because its stored data didn't validate."
            >
              <p className="m-0 text-sm">
                Code {instance.quarantined.code} · reference{" "}
                <code className="font-mono">{instance.quarantined.reference}</code>
              </p>
            </Alert>
          )}
          {instance.unknownOutcomes.length > 0 && instance.lifecycle === "stopped" ? (
            <Alert tone="warning" title="Stopped with an unknown outcome.">
              <p className="m-0 text-sm">Check the attention card before starting again.</p>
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
          initialVersionId={instance.versionId}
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
