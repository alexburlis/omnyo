import type { MachineSummary } from "../data/contract.js";
import { useVersion } from "../data/hooks.js";
import { Canvas } from "../graph/Canvas.js";
import { ErrorAlert, Skeleton } from "../primitives.js";
import { GetStarted, MachineHub } from "./MachineHub.js";

/** The machine's Graph tab: its published version, read-only, filling the page. */
export function MachineGraph({ machineId }: { machineId: string }) {
  return (
    <MachineHub flush machineId={machineId} tab="graph">
      {(machine) => <PublishedGraph machine={machine} />}
    </MachineHub>
  );
}

function PublishedGraph({ machine }: { machine: MachineSummary }) {
  const version = useVersion(machine.machineId, machine.latestVersionId);
  const published = machine.latestVersionId !== null;

  return (
    <section className="stm-overview-map" aria-label={published ? "Graph" : "Get started"}>
      {!published ? (
        <GetStarted />
      ) : version.data === undefined ? (
        <div className="stm-overview-pad">
          {version.error === null ? (
            <Skeleton rows={1} height={320} />
          ) : (
            <ErrorAlert error={version.error} onRetry={version.refetch} />
          )}
        </div>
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
  );
}
