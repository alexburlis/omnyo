import { type ReactNode, useState } from "react";

import type { MachineSummary } from "../data/contract.js";
import { useMachines } from "../data/hooks.js";
import { StartInstanceDialog } from "../instance/StartInstanceDialog.js";
import { Button, EmptyState, ErrorAlert, Skeleton } from "../primitives.js";
import { type MachineTab, MachineTabs, Page, PublishedChip, useGo } from "../shell.js";

const BACK = { label: "All state machines", route: { screen: "list" as const } };

/**
 * The shared frame of a machine's Activity and Graph tabs: the header, the
 * section tabs and the one primary action (start a run, or edit an
 * unpublished draft).
 */
export function MachineHub({
  machineId,
  tab,
  flush = false,
  children,
}: {
  machineId: string;
  tab: Extract<MachineTab, "activity" | "graph">;
  flush?: boolean;
  children(machine: MachineSummary): ReactNode;
}) {
  const machines = useMachines(null);
  const go = useGo();
  const [startOpen, setStartOpen] = useState(false);
  const machine = machines.data?.find((item) => item.machineId === machineId);

  if (machines.data !== undefined && machine === undefined)
    return (
      <Page back={BACK} title="Machine">
        <EmptyState
          title="This machine doesn't exist or was removed."
          actions={<Button onClick={() => go({ screen: "list" })}>Back to State machines</Button>}
        />
      </Page>
    );

  if (machine === undefined)
    return (
      <Page back={BACK} title="Machine">
        {machines.error === null ? (
          <Skeleton rows={3} height={44} />
        ) : (
          <ErrorAlert error={machines.error} onRetry={machines.refetch} />
        )}
      </Page>
    );

  const published = machine.latestVersionId !== null;
  const openDraft = () => go({ screen: "draft", machineId, selection: null });

  return (
    <Page
      flush={flush}
      back={BACK}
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
      tabs={<MachineTabs machineId={machineId} active={tab} />}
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
      {children(machine)}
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

/** What an unpublished machine shows instead of runs or a graph. */
export function GetStarted() {
  return (
    <div className="stm-get-started">
      <h2 className="stm-section-title">Get started</h2>
      <ol className="stm-steps">
        <li>
          <span className="font-medium">Build the steps.</span> Add states and connect them in the
          draft editor.
        </li>
        <li>
          <span className="font-medium">Publish.</span> Publishing saves an unchangeable version,
          v1.
        </li>
        <li>
          <span className="font-medium">Start an instance.</span> An instance runs one version until
          you stop it or it ends.
        </li>
      </ol>
    </div>
  );
}
