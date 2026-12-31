import { experimental_copyToClipboard, experimental_useAppContext } from "@omnyo/plugin-sdk/app";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";

import { AttentionCard } from "../attention/AttentionCard.js";
import type { MachineSummary } from "../data/contract.js";
import { useAttention, useMachines } from "../data/hooks.js";
import {
  LIFECYCLE_URGENCY,
  lifecyclePresentation,
  phaseText,
  phaseUrgency,
} from "../data/projection.js";
import {
  Button,
  Chip,
  EmptyState,
  ErrorAlert,
  Pill,
  Skeleton,
  TimeAgo,
  useNow,
} from "../primitives.js";
import { Page, useGo } from "../shell.js";

function mostUrgent(machine: MachineSummary) {
  return [...machine.instances].sort(
    (a, b) =>
      phaseUrgency(a.phase) - phaseUrgency(b.phase) ||
      LIFECYCLE_URGENCY[a.lifecycle] - LIFECYCLE_URGENCY[b.lifecycle],
  )[0];
}

export function MachineList() {
  const { projectId } = experimental_useAppContext();
  const machines = useMachines(projectId);
  const attention = useAttention(null, null);
  const go = useGo();
  const now = useNow(true, 30_000);
  const openAttention = attention.data ?? [];

  const sorted = [...(machines.data ?? [])].sort(
    (a, b) =>
      Number(b.openAttentionCount > 0) - Number(a.openAttentionCount > 0) ||
      b.updatedAt - a.updatedAt,
  );

  return (
    <Page
      title="State machines"
      meta="Repeatable workflows of steps, checks and approvals that keep running in the background."
      actions={
        <Button variant="primary" icon="Plus" onClick={() => go({ screen: "new" })}>
          New machine
        </Button>
      }
    >
      {openAttention.length > 0 ? (
        <section className="stm-page-section" aria-labelledby="stm-needs-you">
          <div className="stm-page-section-head">
            <h2 id="stm-needs-you" className="stm-section-title">
              Needs you
            </h2>
            <Button variant="ghost" onClick={() => go({ screen: "attention" })}>
              {openAttention.length > 3 ? `See all ${openAttention.length}` : "See all"}
            </Button>
          </div>
          <div className="flex flex-col gap-3">
            {openAttention.slice(0, 3).map((item) => (
              <AttentionCard key={item.attentionId} item={item} compact />
            ))}
          </div>
        </section>
      ) : null}
      {machines.error !== null ? (
        <ErrorAlert error={machines.error} onRetry={machines.refetch} subject="list" />
      ) : null}
      {machines.data === undefined && machines.error === null ? (
        <Skeleton rows={4} height={56} />
      ) : null}
      {machines.data !== undefined && machines.data.length === 0 ? (
        <EmptyState
          title="No state machines yet"
          description="Build a loop of steps, checks and approvals that keeps running."
          actions={
            <>
              <Button variant="primary" onClick={() => go({ screen: "new" })}>
                New machine
              </Button>
              <Button onClick={() => go({ screen: "new" })}>
                Start from Release loop template
              </Button>
            </>
          }
        />
      ) : null}
      {sorted.length > 0 ? (
        <div className="stm-table-frame">
          <table className="stm-table">
            <thead>
              <tr>
                <th scope="col">Machine</th>
                <th scope="col">Status</th>
                <th scope="col" className="stm-hide-compact">
                  Version
                </th>
                <th scope="col" className="stm-hide-compact stm-table-end">
                  Updated
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((machine) => {
                const urgent = mostUrgent(machine);

                const presentation =
                  urgent === undefined ? null : lifecyclePresentation(urgent.lifecycle, false);

                const phase =
                  urgent === undefined || urgent.phase === null ? "" : phaseText(urgent.phase);

                const more = machine.instances.length - 1;

                return (
                  <ResourceContextMenu
                    key={machine.machineId}
                    label={machine.name}
                    items={[
                      {
                        label: "Open machine",
                        icon: "ArrowUpRight",
                        onSelect: () => go({ screen: "machine", machineId: machine.machineId }),
                      },
                      ...(urgent === undefined
                        ? []
                        : [
                            {
                              label: "Open latest instance",
                              icon: "Workflow" as const,
                              onSelect: () =>
                                go({
                                  screen: "instance",
                                  machineId: machine.machineId,
                                  instanceId: urgent.instanceId,
                                  view: "graph",
                                  selection: null,
                                }),
                            },
                          ]),
                      { kind: "separator" },
                      {
                        label: "Copy machine name",
                        icon: "Copy",
                        onSelect: () => void experimental_copyToClipboard({ text: machine.name }),
                      },
                      {
                        label: "Copy machine ID",
                        icon: "Copy",
                        onSelect: () =>
                          void experimental_copyToClipboard({ text: machine.machineId }),
                      },
                    ]}
                  >
                    <tr className="stm-table-row">
                      <td className="stm-table-primary">
                        <button
                          type="button"
                          className="stm-row-link"
                          title={machine.description || undefined}
                          onClick={() => go({ screen: "machine", machineId: machine.machineId })}
                        >
                          <span className="stm-row-title">{machine.name}</span>
                          {machine.description.length > 0 ? (
                            <span className="stm-row-sub" title={machine.description}>
                              {machine.description}
                            </span>
                          ) : null}
                        </button>
                      </td>
                      <td>
                        <span className="stm-row-status">
                          {machine.openAttentionCount > 0 ? (
                            <Pill tone="attention">Needs you</Pill>
                          ) : presentation === null ? (
                            <span className="text-muted-foreground">No instances</span>
                          ) : (
                            <Pill tone={presentation.tone}>{presentation.label}</Pill>
                          )}
                          {urgent === undefined ? null : (
                            <span
                              className="stm-row-state"
                              title={
                                phase.length > 0
                                  ? `${urgent.stateTitle} · ${phase}`
                                  : urgent.stateTitle
                              }
                            >
                              {urgent.stateTitle}
                              {phase.length > 0 && phase !== presentation?.label ? (
                                <span className="text-muted-foreground"> · {phase}</span>
                              ) : null}
                            </span>
                          )}
                          {more > 0 ? (
                            <span className="stm-row-more">
                              +{more} more {more === 1 ? "instance" : "instances"}
                            </span>
                          ) : null}
                        </span>
                      </td>
                      <td className="stm-hide-compact">
                        <span className="flex flex-wrap items-center gap-1">
                          {machine.latestVersionNumber === null ? (
                            <Chip>Not published</Chip>
                          ) : (
                            <Chip>v{machine.latestVersionNumber}</Chip>
                          )}
                          {machine.draftChangeCount > 0 ? (
                            <Chip tone="selected">
                              {machine.draftChangeCount} unpublished change
                              {machine.draftChangeCount === 1 ? "" : "s"}
                            </Chip>
                          ) : null}
                        </span>
                      </td>
                      <td className="stm-hide-compact stm-table-end text-muted-foreground">
                        <TimeAgo at={machine.updatedAt} now={now} />
                      </td>
                    </tr>
                  </ResourceContextMenu>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </Page>
  );
}
