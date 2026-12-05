import { useState } from "react";

import { AttentionCard } from "../attention/AttentionCard.js";
import type { InstanceSummary } from "../data/contract.js";
import { useAttention, useInstances, useMachines, useVersion } from "../data/hooks.js";
import { lifecyclePresentation, phaseText } from "../data/projection.js";
import { Canvas } from "../graph/Canvas.js";
import { StartInstanceDialog } from "../instance/StartInstanceDialog.js";
import {
  Button,
  EmptyState,
  ErrorAlert,
  formatRelative,
  Skeleton,
  StatusDot,
  useNow,
} from "../primitives.js";
import { MachineTabs, Page, PublishedChip, runTone, shortId, useGo } from "../shell.js";

function isActive(item: InstanceSummary): boolean {
  return (
    item.lifecycle === "running" || item.lifecycle === "paused" || item.lifecycle === "stopping"
  );
}

const ENDED_CAP = 4;

const ACTIVE_CAP = 5;

export function MachinePage({ machineId }: { machineId: string }) {
  const machines = useMachines(null);
  const instances = useInstances(machineId);
  const attention = useAttention(machineId, null);
  const go = useGo();
  const now = useNow(true, 30_000);
  const [startOpen, setStartOpen] = useState(false);
  const [showAllEnded, setShowAllEnded] = useState(false);
  const [showAllActive, setShowAllActive] = useState(false);
  const machine = machines.data?.find((item) => item.machineId === machineId);
  const version = useVersion(machineId, machine?.latestVersionId ?? null);
  const back = { label: "All state machines", route: { screen: "list" as const } };

  if (machines.data !== undefined && machine === undefined)
    return (
      <Page back={back} title="Machine">
        <EmptyState
          title="This machine doesn't exist or was removed."
          actions={<Button onClick={() => go({ screen: "list" })}>Back to State machines</Button>}
        />
      </Page>
    );

  if (machine === undefined)
    return (
      <Page back={back} title="Machine">
        {machines.error === null ? (
          <Skeleton rows={3} height={44} />
        ) : (
          <ErrorAlert error={machines.error} onRetry={machines.refetch} />
        )}
      </Page>
    );

  const published = machine.latestVersionId !== null;
  const all = [...(instances.data ?? [])].sort((a, b) => b.updatedAt - a.updatedAt);
  const active = all.filter(isActive);
  const finished = all.filter((item) => !isActive(item));
  const shownActive = showAllActive ? active : active.slice(0, ACTIVE_CAP);
  const hiddenActive = active.length - shownActive.length;
  const shownEnded = showAllEnded ? finished : finished.slice(0, ENDED_CAP);
  const hiddenEnded = finished.length - shownEnded.length;
  const openDraft = () => go({ screen: "draft", machineId, selection: null });
  const needsYou = attention.data ?? [];

  const openInstance = (instanceId: string) =>
    go({ screen: "instance", machineId, instanceId, view: "graph", selection: null });

  return (
    <Page
      flush
      back={back}
      title={machine.name}
      titleExtra={<PublishedChip versionNumber={machine.latestVersionNumber} />}
      meta={
        machine.draftChangeCount > 0 && published ? (
          <button type="button" className="stm-meta-link" onClick={openDraft}>
            {machine.draftChangeCount} unpublished change
            {machine.draftChangeCount === 1 ? "" : "s"}
          </button>
        ) : undefined
      }
      tabs={<MachineTabs machineId={machineId} active="overview" />}
      actions={
        published ? (
          <Button variant="primary" icon="Play" onClick={() => setStartOpen(true)}>
            Start instance
          </Button>
        ) : (
          <Button variant="primary" icon="Edit" onClick={openDraft}>
            Edit draft
          </Button>
        )
      }
    >
      <div className="stm-overview-strip">
        {machine.description.length > 0 ? (
          <p className="stm-overview-description" title={machine.description}>
            {machine.description}
          </p>
        ) : null}
        <section className="stm-overview-runs" aria-labelledby="stm-overview-runs">
          <h2 id="stm-overview-runs" className="stm-micro-label">
            Runs
          </h2>
          {instances.data === undefined && instances.error === null ? (
            <span className="stm-overview-runs-loading">
              <Skeleton rows={1} height={24} />
            </span>
          ) : null}
          {instances.data !== undefined && all.length === 0 ? (
            <p className="stm-overview-runs-empty">
              {published
                ? `None yet. Start one to run v${machine.latestVersionNumber ?? ""}.`
                : "Publish the draft before starting an instance."}
            </p>
          ) : null}
          {active.length > 0 ? (
            <RunChips
              items={shownActive}
              latest={machine.latestVersionNumber}
              now={now}
              onOpen={openInstance}
            />
          ) : null}
          {hiddenActive > 0 || (showAllActive && active.length > ACTIVE_CAP) ? (
            <button
              type="button"
              className="stm-meta-link"
              aria-expanded={showAllActive}
              onClick={() => setShowAllActive((value) => !value)}
            >
              {showAllActive ? "Show fewer" : `+${hiddenActive} more`}
            </button>
          ) : null}
          {active.length > 0 && finished.length > 0 ? (
            <span className="stm-overview-divider" aria-hidden="true" />
          ) : null}
          {finished.length > 0 ? (
            <RunChips
              ended
              items={shownEnded}
              latest={machine.latestVersionNumber}
              now={now}
              onOpen={openInstance}
            />
          ) : null}
          {hiddenEnded > 0 || (showAllEnded && finished.length > ENDED_CAP) ? (
            <button
              type="button"
              className="stm-meta-link"
              aria-expanded={showAllEnded}
              onClick={() => setShowAllEnded((value) => !value)}
            >
              {showAllEnded ? "Show fewer" : `+${hiddenEnded} earlier`}
            </button>
          ) : null}
        </section>
      </div>
      {instances.error === null ? null : (
        <div className="stm-overview-notice">
          <ErrorAlert error={instances.error} onRetry={instances.refetch} />
        </div>
      )}
      {needsYou.length > 0 ? (
        <section className="stm-overview-notice" aria-label="Needs you">
          {needsYou.map((item) => (
            <AttentionCard key={item.attentionId} item={item} />
          ))}
        </section>
      ) : null}
      <section className="stm-overview-map" aria-label={published ? "Graph" : "Get started"}>
        {!published ? (
          <div className="stm-get-started">
            <h2 className="stm-section-title">Get started</h2>
            <ol className="stm-steps">
              <li>
                <span className="font-medium">Build the steps.</span> Add states and connect them in
                the draft editor.
              </li>
              <li>
                <span className="font-medium">Publish.</span> Publishing saves an unchangeable
                version, v1.
              </li>
              <li>
                <span className="font-medium">Start an instance.</span> An instance runs one version
                until you stop it or it ends.
              </li>
            </ol>
          </div>
        ) : version.data === undefined ? (
          version.error === null ? (
            <div className="stm-overview-pad">
              <Skeleton rows={1} height={320} />
            </div>
          ) : (
            <div className="stm-overview-pad">
              <ErrorAlert error={version.error} onRetry={version.refetch} />
            </div>
          )
        ) : (
          <Canvas
            definition={version.data.definition}
            mode="readonly"
            label={`${machine.name} v${version.data.number}`}
            selection={null}
            onSelect={() => undefined}
          />
        )}
      </section>
      {startOpen ? (
        <StartInstanceDialog
          machineId={machineId}
          projectId={machine.projectId}
          initialVersionId={machine.latestVersionId}
          onClose={() => setStartOpen(false)}
        />
      ) : null}
    </Page>
  );
}

function RunChips({
  items,
  latest,
  now,
  onOpen,
  ended = false,
}: {
  items: readonly InstanceSummary[];
  latest: number | null;
  now: number;
  onOpen(instanceId: string): void;
  ended?: boolean;
}) {
  return (
    <ul className={`stm-run-chips${ended ? " stm-run-chips--ended" : ""}`}>
      {items.map((item) => {
        const presentation = lifecyclePresentation(item.lifecycle, false);
        const phaseLabel = item.phase === null ? "" : phaseText(item.phase);
        const phase = phaseLabel === presentation.label ? "" : phaseLabel;
        const tone = runTone(item.lifecycle, item.phase);
        const needsPerson = item.phase === "needs-person" || item.phase === "uncertain";
        const statusWord = needsPerson ? phaseLabel : presentation.label;
        const showStatus = item.lifecycle !== "running" || needsPerson;
        const older = latest !== null && item.versionNumber < latest;
        const at = ended ? item.updatedAt : item.startedAt;

        const tooltip = [
          presentation.label,
          phase,
          `in ${item.stateTitle}`,
          `v${item.versionNumber}${older ? " (older version)" : ""}`,
          `${ended ? "updated" : "started"} ${formatRelative(at, now)}`,
          `#${shortId(item.instanceId)}`,
        ]
          .filter((part) => part.length > 0)
          .join(" · ");

        return (
          <li key={item.instanceId}>
            <button
              type="button"
              className="stm-run-chip"
              title={tooltip}
              aria-label={`Open instance ${shortId(item.instanceId)}, ${statusWord}, in ${item.stateTitle}`}
              onClick={() => onOpen(item.instanceId)}
            >
              <StatusDot tone={tone} />
              <span className="stm-run-chip-state">{item.stateTitle}</span>
              {showStatus ? (
                <>
                  <ChipSeparator />
                  <span className={`stm-run-chip-status stm-run-chip-status--${tone}`}>
                    {statusWord}
                  </span>
                </>
              ) : null}
              {older ? (
                <>
                  <ChipSeparator />
                  <span className="stm-run-chip-version">v{item.versionNumber}</span>
                </>
              ) : null}
              <ChipSeparator />
              <span className="stm-run-chip-time">{formatRelative(at, now)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The quiet dot between a run chip's state, status, version and time. */
function ChipSeparator() {
  return (
    <span className="stm-run-chip-sep" aria-hidden="true">
      ·
    </span>
  );
}
