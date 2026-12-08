import { useDraft, useMachines } from "../data/hooks.js";
import { ErrorAlert, Skeleton } from "../primitives.js";
import { MachineTabs, Page, PublishedChip, useMachineCrumbs } from "../shell.js";

export function MachineSettings({ machineId }: { machineId: string }) {
  const draft = useDraft(machineId);
  const machines = useMachines(null);
  const machine = machines.data?.find((item) => item.machineId === machineId);
  const crumbs = useMachineCrumbs(machineId);
  const document = draft.data?.document;

  const externalWrite = (document?.states ?? []).filter(
    (state) =>
      (state.kind === "agent" || state.kind === "command") && state.effect === "external-write",
  );

  return (
    <Page
      crumbs={crumbs}
      title={machine?.name ?? "Settings"}
      titleExtra={
        machine === undefined ? undefined : (
          <PublishedChip versionNumber={machine.latestVersionNumber} />
        )
      }
      tabs={<MachineTabs machineId={machineId} active="settings" />}
      width="narrow"
    >
      {draft.error === null ? null : (
        <ErrorAlert error={draft.error} onRetry={draft.refetch} subject="machine" />
      )}
      {document === undefined && draft.error === null ? <Skeleton rows={4} height={32} /> : null}
      {document === undefined ? null : (
        <>
          <section className="stm-card" aria-labelledby="stm-settings-limits">
            <header className="stm-card-head">
              <h2 id="stm-settings-limits" className="stm-section-title">
                Limits
              </h2>
              <p className="stm-card-note">Read only. The runtime owns these limits.</p>
            </header>
            <dl className="stm-kv-list">
              <div className="stm-kv-row">
                <dt>Instant steps per wake</dt>
                <dd className="tabular-nums">{document.limits.microstepsPerWake}</dd>
              </div>
              <div className="stm-kv-row">
                <dt>Step starts per 5 minutes</dt>
                <dd className="tabular-nums">{document.limits.actionStartsPerFiveMinutes}</dd>
              </div>
              <div className="stm-kv-row">
                <dt>Repair attempts per source</dt>
                <dd className="tabular-nums">{document.limits.repairAttemptsPerSubject}</dd>
              </div>
            </dl>
          </section>
          <section className="stm-card" aria-labelledby="stm-settings-context">
            <header className="stm-card-head">
              <h2 id="stm-settings-context" className="stm-section-title">
                Context values
              </h2>
              <p className="stm-card-note">Edit context values in the draft's overview.</p>
            </header>
            {Object.keys(document.contextSchema.properties).length === 0 ? (
              <p className="m-0 text-sm text-muted-foreground">No context values.</p>
            ) : (
              <dl className="stm-kv-list">
                {Object.entries(document.contextSchema.properties).map(([key, schema]) => (
                  <div key={key} className="stm-kv-row">
                    <dt>
                      <code className="font-mono text-foreground">{key}</code>
                    </dt>
                    <dd>
                      {schema.type}
                      <span className="text-muted-foreground">
                        {schema.readOnly === true ? " · read only" : " · writable"}
                      </span>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
          <section className="stm-card" aria-labelledby="stm-settings-authority">
            <header className="stm-card-head">
              <h2 id="stm-settings-authority" className="stm-section-title">
                Authority
              </h2>
              <p className="stm-card-note">
                Omnyo records no provider permission here and changes no provider.
              </p>
            </header>
            {externalWrite.length === 0 ? (
              <p className="m-0 text-sm text-muted-foreground">
                No step changes external services.
              </p>
            ) : (
              <ul className="stm-card-list">
                {externalWrite.map((state) => (
                  <li key={state.id}>
                    <span className="font-medium">{state.title}</span>
                    {state.kind === "agent" || state.kind === "command" ? (
                      <span className="text-muted-foreground"> · {state.effectTarget}</span>
                    ) : null}
                    <p className="m-0 text-xs text-muted-foreground">
                      Needs verifiable approval (not available yet), unless an exact existing
                      standing authority covers it.
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </Page>
  );
}
