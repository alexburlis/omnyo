import { useDraft, useMachines } from "../data/hooks.js";
import { ErrorAlert, Skeleton } from "../primitives.js";
import { MachineTabs, Page } from "../shell.js";

export function MachineSettings({ machineId }: { machineId: string }) {
  const draft = useDraft(machineId);
  const machines = useMachines(null);
  const machine = machines.data?.find((item) => item.machineId === machineId);
  const document = draft.data?.document;

  const externalWrite = (document?.states ?? []).filter(
    (state) =>
      (state.kind === "agent" || state.kind === "command") && state.effect === "external-write",
  );

  return (
    <Page
      crumbs={[
        { label: "State machines", route: { screen: "list" } },
        { label: machine?.name ?? "Machine", route: { screen: "machine", machineId } },
        { label: "Settings", route: null },
      ]}
      title={machine?.name ?? "Settings"}
      tabs={<MachineTabs machineId={machineId} active="settings" />}
    >
      {draft.error === null ? null : (
        <ErrorAlert error={draft.error} onRetry={draft.refetch} subject="machine" />
      )}
      {document === undefined && draft.error === null ? <Skeleton rows={4} height={32} /> : null}
      {document === undefined ? null : (
        <>
          <section
            className="flex flex-col gap-2 p-4 rounded-[10px] border border-border bg-card min-w-0"
            aria-labelledby="stm-settings-limits"
          >
            <h2 id="stm-settings-limits" className="m-0 text-sm font-semibold">
              Limits
            </h2>
            <dl className="flex flex-col gap-1 m-0">
              <div className="stm-kv-row">
                <dt className="text-muted-foreground">Instant steps per wake</dt>
                <dd>{document.limits.microstepsPerWake}</dd>
              </div>
              <div className="stm-kv-row">
                <dt className="text-muted-foreground">Step starts per 5 minutes</dt>
                <dd>{document.limits.actionStartsPerFiveMinutes}</dd>
              </div>
              <div className="stm-kv-row">
                <dt className="text-muted-foreground">Repair attempts per source</dt>
                <dd>{document.limits.repairAttemptsPerSubject}</dd>
              </div>
            </dl>
            <p className="m-0 text-xs text-muted-foreground">
              Read only. The runtime owns these limits.
            </p>
          </section>
          <section
            className="flex flex-col gap-2 p-4 rounded-[10px] border border-border bg-card min-w-0"
            aria-labelledby="stm-settings-context"
          >
            <h2 id="stm-settings-context" className="m-0 text-sm font-semibold">
              Context values
            </h2>
            <ul className="m-0 pl-4 flex flex-col gap-1">
              {Object.entries(document.contextSchema.properties).map(([key, schema]) => (
                <li key={key} className="m-0 text-sm">
                  <code className="font-mono">{key}</code> · {schema.type}
                  {schema.readOnly === true ? " · read only" : " · writable"}
                </li>
              ))}
            </ul>
            <p className="m-0 text-xs text-muted-foreground">
              Edit context values in the draft's overview.
            </p>
          </section>
          <section
            className="flex flex-col gap-2 p-4 rounded-[10px] border border-border bg-card min-w-0"
            aria-labelledby="stm-settings-authority"
          >
            <h2 id="stm-settings-authority" className="m-0 text-sm font-semibold">
              Authority
            </h2>
            {externalWrite.length === 0 ? (
              <p className="m-0 text-sm text-muted-foreground">
                No step changes external services.
              </p>
            ) : null}
            <ul className="m-0 pl-4 flex flex-col gap-1">
              {externalWrite.map((state) => (
                <li key={state.id} className="m-0 text-sm">
                  {state.title} ·{" "}
                  {state.kind === "agent" || state.kind === "command" ? state.effectTarget : ""} ·
                  Needs verifiable approval (not available yet), unless an exact existing standing
                  authority covers it.
                </li>
              ))}
            </ul>
            <p className="m-0 text-xs text-muted-foreground">
              Omnyo records no provider permission here and changes no provider.
            </p>
          </section>
        </>
      )}
    </Page>
  );
}
